import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";

import { DEFAULT_THRESHOLD_BYTES, PROMPTS, summarizeIfLarge } from "../servers/_summarize";

let tmp: string;
let stubServer: { stop(): void; port: number; lastBody: any };
// A developer/CI ANTHROPIC_API_KEY would make "auto" routing pick Anthropic
// before the stubbed endpoints; isolate it per test.
let savedAnthropicKey: string | undefined;

beforeEach(async () => {
  savedAnthropicKey = process.env.ANTHROPIC_API_KEY;
  delete process.env.ANTHROPIC_API_KEY;
  tmp = await mkdtemp(join(tmpdir(), "ashlr-summ-"));
  process.env.HOME = tmp;
  // Tests inspect on-disk stats.json directly after bumpStat; force sync
  // writes so the assertion doesn't race the 250ms debounce timer.
  process.env.ASHLR_STATS_SYNC = "1";
  await mkdir(join(tmp, ".ashlr"), { recursive: true });
});

afterEach(async () => {
  if (savedAnthropicKey !== undefined) process.env.ANTHROPIC_API_KEY = savedAnthropicKey;
  if (stubServer) stubServer.stop();
  await rm(tmp, { recursive: true, force: true });
});

function startStubLLM(opts: { reply?: string; status?: number; delayMs?: number } = {}): { url: string; lastBody: () => any } {
  let lastBody: any = null;
  const srv = Bun.serve({
    port: 0,
    async fetch(req) {
      lastBody = await req.json();
      if (opts.delayMs) await new Promise((r) => setTimeout(r, opts.delayMs));
      if (opts.status && opts.status !== 200) return new Response("err", { status: opts.status });
      return Response.json({
        choices: [{ message: { content: opts.reply ?? "[stub] summary of provided text" } }],
      });
    },
  });
  const port = srv.port ?? 0;
  stubServer = { stop: () => srv.stop(), port, lastBody: () => lastBody };
  return { url: `http://127.0.0.1:${port}/v1`, lastBody: () => lastBody };
}

describe("summarizeIfLarge", () => {
  test("empty input returns an empty result without calling the provider", async () => {
    const stub = startStubLLM();
    for (const thresholdBytes of [undefined, 0]) {
      const result = await summarizeIfLarge("", {
        toolName: "ashlr__read",
        systemPrompt: PROMPTS.read,
        thresholdBytes,
        endpointOverride: stub.url,
      });
      expect(result).toEqual({
        text: "",
        summarized: false,
        wasCached: false,
        fellBack: false,
        outputBytes: 0,
      });
    }
    expect(stub.lastBody()).toBeNull();
  });

  test("under threshold: returns raw text unchanged", async () => {
    const small = "hello world";
    const r = await summarizeIfLarge(small, { toolName: "ashlr__read", systemPrompt: PROMPTS.read });
    expect(r.summarized).toBe(false);
    expect(r.text).toBe(small);
    expect(r.fellBack).toBe(false);
  });

  test("over threshold: calls LLM and returns summary + hint", async () => {
    const stub = startStubLLM({ reply: "concise summary" });
    const big = "x".repeat(DEFAULT_THRESHOLD_BYTES + 100);
    const r = await summarizeIfLarge(big, {
      toolName: "ashlr__read",
      systemPrompt: PROMPTS.read,
      endpointOverride: stub.url,
    });
    expect(r.summarized).toBe(true);
    expect(r.fellBack).toBe(false);
    expect(r.text).toContain("concise summary");
    expect(r.text).toContain("ashlr summary");
    expect(r.text).toContain("bypassSummary:true");
    expect(stub.lastBody().messages[0].content).toBe(PROMPTS.read);
  });

  test("source without marker comments: summary does not invent a marker", async () => {
    const source = "export function add(a: number, b: number) { return a + b; }\n";
    const stub = startStubLLM({ reply: "Adds two numbers. Export: add." });
    const r = await summarizeIfLarge(source, {
      toolName: "ashlr__read",
      systemPrompt: PROMPTS.read,
      thresholdBytes: 1,
      endpointOverride: stub.url,
    });

    expect(r.summarized).toBe(true);
    expect(r.fellBack).toBe(false);
    expect(stub.lastBody().messages[1].content).toBe(source);
    expect(stub.lastBody().messages[0].content).toContain("Do not invent markers that are absent from the source.");
    expect(r.text).toContain("Adds two numbers. Export: add.");
    expect(r.text).not.toMatch(/\b(?:TODO|FIXME|XXX|HACK|WARNING|THREAD-UNSAFE|DEPRECATED|NOTE|SAFETY)\b/);
  });

  test("read summary fallback does not add markers to ordinary comments", async () => {
    const firstLine = "// Load the saved preferences.";
    const lastLine = "// Return the preferences to the caller.";
    const source = [firstLine, "// Read another entry from disk.\n".repeat(100), lastLine].join("\n");

    const result = await summarizeIfLarge(source, {
      toolName: "ashlr__read",
      systemPrompt: PROMPTS.read,
      thresholdBytes: 1,
      providerOverride: "off",
    });

    expect(result.fellBack).toBe(true);
    expect(result.text).toContain("bytes elided");
    expect(result.text.split("\n")).toContain(firstLine);
    expect(result.text.split("\n")).toContain(lastLine);
    expect(result.text).not.toMatch(/\b(?:TODO|FIXME|XXX|HACK|WARNING|THREAD-UNSAFE|DEPRECATED|NOTE|SAFETY)\b/);
  });

  test("read summary fallback retains the final marked line without a trailing newline", async () => {
    const markedLine = "  // TODO: Make the retry limit configurable.";
    const source = "// Retry configuration.\n".repeat(100) + markedLine;

    const result = await summarizeIfLarge(source, {
      toolName: "ashlr__read",
      systemPrompt: PROMPTS.read,
      thresholdBytes: 1,
      providerOverride: "off",
    });

    expect(result.fellBack).toBe(true);
    expect(result.text).toContain("bytes elided");
    expect(result.text.split("\n")).toContain(markedLine);
  });

  test("provider-backed read summary retains a final TODO without a trailing newline", async () => {
    const markedLine = "// TODO: Handle an empty configuration.";
    const source = ["export const retries = 3;", markedLine].join("\n");
    const numberedLine = `2: ${markedLine}`;
    const fetchStub = spyOn(globalThis, "fetch").mockResolvedValueOnce(
      Response.json({ choices: [{ message: { content: `Configures retries.\n${numberedLine}` } }] }),
    );

    try {
      const result = await summarizeIfLarge(source, {
        toolName: "ashlr__read",
        systemPrompt: PROMPTS.read,
        thresholdBytes: 1,
        endpointOverride: "http://127.0.0.1:1/v1",
      });

      expect(fetchStub).toHaveBeenCalledTimes(1);
      const { messages } = JSON.parse(String(fetchStub.mock.calls[0]?.[1]?.body)) as {
        messages: Array<{ content: string }>;
      };
      expect(messages[1]?.content).toBe(source);
      expect(result).toMatchObject({ summarized: true, fellBack: false, wasCached: false });
      expect(result.text.split("\n")).toContain(numberedLine);
    } finally {
      fetchStub.mockRestore();
    }
  });

  test("a read summary retains the full source line with an inline WARNING marker", async () => {
    const ordinaryLine = "  updateCache(primary);";
    const markedLine = "  updateCache(replica); // WARNING caller must hold the replica lock";
    const source = ["export function refresh() {", ordinaryLine, markedLine, "}"].join("\n");
    const originalFetch = globalThis.fetch;

    try {
      globalThis.fetch = (async (_input, init) => {
        const { messages: [system, user] } = JSON.parse(String(init?.body)) as {
          messages: [{ content: string }, { content: string }];
        };
        const markers = system.content.match(
          /Preserve VERBATIM with line numbers:\s*(?:[^;]*;\s*)?every ([A-Z|\-]+) marker;/,
        )?.[1].split("|");
        const retained = markers?.includes("WARNING")
          ? user.content.split("\n").flatMap((line, index) => /\bWARNING\b/.test(line) ? [`${index + 1}: ${line}`] : [])
          : [];
        const summary = ["Refreshes both caches.", ...retained].join("\n");
        return Response.json({ choices: [{ message: { content: summary } }] });
      }) as typeof fetch;

      const result = await summarizeIfLarge(source, {
        toolName: "ashlr__read",
        systemPrompt: PROMPTS.read,
        thresholdBytes: 1,
        endpointOverride: "http://127.0.0.1:1/v1",
      });

      expect(result.summarized).toBe(true);
      expect(result.fellBack).toBe(false);
      expect(result.text.split("\n")).toContain(`3: ${markedLine}`);
      expect(result.text).not.toContain(ordinaryLine);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("read prompt requests verbatim SAFETY markers with line numbers", async () => {
    const source = "// SAFETY: The caller holds the lock.\nexport function update() {}\n";
    const stub = startStubLLM();
    const result = await summarizeIfLarge(source, {
      toolName: "ashlr__read",
      systemPrompt: PROMPTS.read,
      thresholdBytes: 1,
      endpointOverride: stub.url,
    });

    expect(result.summarized).toBe(true);
    expect(result.fellBack).toBe(false);
    const messages = stub.lastBody().messages;
    expect(messages[1].content).toBe(source);
    const markers = messages[0].content.match(
      /Preserve VERBATIM with line numbers:.*?every ([A-Z|\-]+) marker;/,
    )?.[1].split("|");
    expect(markers).toContain("SAFETY");
  });

  test("read summary fallback retains the first FIXME line verbatim", async () => {
    const markedLine = "// FIXME: Handle empty input.";
    const source = `${markedLine}\n${"export function parse() {}\n".repeat(100)}`;

    const result = await summarizeIfLarge(source, {
      toolName: "ashlr__read",
      systemPrompt: PROMPTS.read,
      thresholdBytes: 1,
      providerOverride: "off",
    });

    expect(result.fellBack).toBe(true);
    expect(result.text).toContain("bytes elided");
    expect(result.text.split("\n")[0]).toBe(markedLine);
  });

  test("read summary guidance preserves FIXME markers with line numbers", async () => {
    const source = "// FIXME: Handle empty input.\nexport function parse() {}\n";
    const stub = startStubLLM({ reply: "1: // FIXME: Handle empty input." });
    const result = await summarizeIfLarge(source, {
      toolName: "ashlr__read",
      systemPrompt: PROMPTS.read,
      thresholdBytes: 1,
      endpointOverride: stub.url,
    });

    expect(result.summarized).toBe(true);
    expect(result.fellBack).toBe(false);
    const messages = stub.lastBody().messages;
    expect(messages[1].content).toBe(source);
    expect(messages[0].content).toMatch(
      /Preserve VERBATIM with line numbers:\s*(?:[^;]*;\s*)?every (?:[A-Z-]+\|)*FIXME(?:\|[A-Z-]+)* marker;/,
    );
    expect(result.text).toContain("1: // FIXME: Handle empty input.");
  });

  test("read summarization receives source containing both TODO and FIXME markers", async () => {
    const source = [
      "// TODO: Validate the input.",
      "export function parse(input: string) {",
      "  // FIXME: Handle empty input.",
      "  return input.trim();",
      "}",
      "",
    ].join("\n");
    const originalFetch = globalThis.fetch;
    let messages: Array<{ role: string; content: string }> = [];
    try {
      globalThis.fetch = (async (_input, init) => {
        messages = JSON.parse(init!.body as string).messages;
        return Response.json({ choices: [{ message: { content: "summary" } }] });
      }) as typeof fetch;
      const result = await summarizeIfLarge(source, {
        toolName: "ashlr__read",
        systemPrompt: PROMPTS.read,
        thresholdBytes: 1,
        endpointOverride: "http://127.0.0.1:1/v1",
      });

      expect(result.summarized).toBe(true);
      expect(result.fellBack).toBe(false);
      expect(messages[1].content).toBe(source);
      const markers = messages[0].content.match(
        /Preserve VERBATIM with line numbers:.*?every ([A-Z|\-]+) marker;/,
      )?.[1].split("|");
      expect(markers).toContain("TODO");
      expect(markers).toContain("FIXME");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("read summary keeps repeated and mixed markers on distinct numbered lines", async () => {
    const source = [
      "export function refresh() {",
      "  // TODO: Validate the source snapshot.",
      "  loadSnapshot();",
      "  // TODO: Validate the stored snapshot.",
      "  // FIXME: Handle an empty snapshot.",
      "  saveSnapshot(); // WARNING: This replaces the stored snapshot.",
      "}",
    ].join("\n");
    const markedLines = [
      "2:   // TODO: Validate the source snapshot.",
      "4:   // TODO: Validate the stored snapshot.",
      "5:   // FIXME: Handle an empty snapshot.",
      "6:   saveSnapshot(); // WARNING: This replaces the stored snapshot.",
    ];
    const summary = ["Refreshes the stored snapshot.", ...markedLines].join("\n");
    const fetchStub = spyOn(globalThis, "fetch").mockResolvedValueOnce(
      Response.json({ choices: [{ message: { content: summary } }] }),
    );

    try {
      const result = await summarizeIfLarge(source, {
        toolName: "ashlr__read",
        systemPrompt: PROMPTS.read,
        thresholdBytes: 1,
        endpointOverride: "http://127.0.0.1:1/v1",
      });

      expect(fetchStub).toHaveBeenCalledTimes(1);
      const { messages } = JSON.parse(String(fetchStub.mock.calls[0]?.[1]?.body)) as {
        messages: Array<{ role: string; content: string }>;
      };
      expect(messages).toEqual([
        { role: "system", content: PROMPTS.read },
        { role: "user", content: source },
      ]);
      const markers = messages[0]!.content.match(
        /Preserve VERBATIM with line numbers:\s*(?:[^;]*;\s*)*every ([A-Z-]+(?:\|[A-Z-]+)*) marker;/,
      )?.[1].split("|");
      expect(markers).toEqual(expect.arrayContaining(["TODO", "FIXME", "WARNING"]));
      expect(result.summarized).toBe(true);
      expect(result.fellBack).toBe(false);
      expect(result.text.split("\n").filter((line) => /^\d+:/.test(line))).toEqual(markedLines);
    } finally {
      fetchStub.mockRestore();
    }
  });

  test("read summary retains a DEPRECATED annotation at end of file", async () => {
    const annotation = "  // DEPRECATED: Use parseV2 instead.";
    const source = `export function parse() {}\n\n${annotation}`;
    const sources = [source, `${source}\n`];
    const contract = /Preserve VERBATIM with line numbers:\s*(?:[^;]*;\s*)?every (?:[A-Z-]+\|)*DEPRECATED(?:\|[A-Z-]+)* marker;/;
    const fetchStub = spyOn(globalThis, "fetch").mockImplementation((async (_input, init) => {
      const { messages } = JSON.parse(String(init?.body)) as { messages: Array<{ content: string }> };
      const lines = messages[1].content.replace(/\n$/, "").split("\n");
      const lastLine = lines.at(-1);
      const summary = ["Legacy parser."];

      if (contract.test(messages[0].content) && lastLine?.includes("DEPRECATED:")) {
        summary.push(`${lines.length}: ${lastLine}`);
      }

      return Response.json({ choices: [{ message: { content: summary.join("\n") } }] });
    }) as typeof fetch);

    try {
      for (const input of sources) {
        const result = await summarizeIfLarge(input, {
          toolName: "ashlr__read",
          systemPrompt: PROMPTS.read,
          thresholdBytes: 1,
          endpointOverride: "http://127.0.0.1:1/v1",
        });

        expect(result.summarized).toBe(true);
        expect(result.fellBack).toBe(false);
        expect(result.wasCached).toBe(false);
        expect(result.text.split("\n").slice(0, 2)).toEqual(["Legacy parser.", `3: ${annotation}`]);
      }
      expect(fetchStub).toHaveBeenCalledTimes(2);
      const sentSources = fetchStub.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).messages[1].content);
      expect(sentSources).toEqual(sources);
    } finally {
      fetchStub.mockRestore();
    }
  });

  test("standalone FIXME marker is retained in summary", async () => {
    const source = "// FIXME: this entire file is a placeholder and needs to be rewritten\n";
    const stub = startStubLLM({ reply: "1: // FIXME: this entire file is a placeholder and needs to be rewritten" });
    const result = await summarizeIfLarge(source, {
      toolName: "ashlr__read",
      systemPrompt: PROMPTS.read,
      thresholdBytes: 1,
      endpointOverride: stub.url,
    });

    expect(result.summarized).toBe(true);
    expect(result.fellBack).toBe(false);
    const messages = stub.lastBody().messages;
    expect(messages[1].content).toBe(source);
    expect(messages[0].content).toMatch(
      /Preserve VERBATIM with line numbers:\s*(?:[^;]*;\s*)?every (?:[A-Z-]+\|)*FIXME(?:\|[A-Z-]+)* marker;/,
    );
    expect(result.text).toContain("// FIXME: this entire file is a placeholder and needs to be rewritten");
  });

  test("read summary retains an ordinary code line with an inline FIXME", async () => {
    const markedLine = "  return input.trim(); // FIXME: Preserve whitespace inside quoted values.";
    const source = `function normalize(input: string) {\n${markedLine}\n}\n`;
    const stub = startStubLLM({ reply: `2: ${markedLine}` });
    const result = await summarizeIfLarge(source, {
      toolName: "ashlr__read",
      systemPrompt: PROMPTS.read,
      thresholdBytes: 1,
      endpointOverride: stub.url,
    });

    expect(result.summarized).toBe(true);
    expect(result.fellBack).toBe(false);
    const messages = stub.lastBody().messages;
    expect(messages[1].content).toBe(source);
    expect(messages[0].content).toMatch(
      /Preserve VERBATIM with line numbers:\s*(?:[^;]*;\s*)?every (?:[A-Z-]+\|)*FIXME(?:\|[A-Z-]+)* marker;/,
    );
    expect(result.text).toContain(`2: ${markedLine}`);
  });

  test("read summary retains a FIXME block comment and its continuation", async () => {
    const source = [
      "export function save() {",
      "  /* FIXME: Retry transient write failures.",
      "   * Keep the original record ID on each attempt.",
      "   */",
      "  return write();",
      "}",
    ].join("\n");
    const numberedComment = [
      "2:   /* FIXME: Retry transient write failures.",
      "3:    * Keep the original record ID on each attempt.",
      "4:    */",
    ];
    const summary = ["Saves a record.", ...numberedComment].join("\n");
    const fetchStub = spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({ choices: [{ message: { content: summary } }] }),
    );

    try {
      const result = await summarizeIfLarge(source, {
        toolName: "ashlr__read",
        systemPrompt: PROMPTS.read,
        thresholdBytes: 1,
        endpointOverride: "http://127.0.0.1:1/v1",
      });

      expect(fetchStub).toHaveBeenCalledTimes(1);
      const { messages } = JSON.parse(String(fetchStub.mock.calls[0]?.[1]?.body)) as {
        messages: Array<{ role: string; content: string }>;
      };
      expect(messages[1]).toEqual({ role: "user", content: source });
      const markers = messages[0]?.content.match(
        /Preserve VERBATIM with line numbers:\s*(?:[^;]*;\s*)*every ([A-Z-]+(?:\|[A-Z-]+)*) marker;/,
      )?.[1].split("|");
      expect(markers).toContain("FIXME");
      expect(result.summarized).toBe(true);
      expect(result.fellBack).toBe(false);
      expect(result.text).toStartWith(summary + "\n[ashlr summary ·");
    } finally {
      fetchStub.mockRestore();
    }
  });

  test("read summary detects FIXME despite a cached summary from another prompt", async () => {
    const markerLine = "  // FIXME: Preserve the original record ID when retrying.";
    const source = ["export function save() {", markerLine, "  return write();", "}"].join("\n");
    const options = {
      toolName: "ashlr__read",
      systemPrompt: PROMPTS.read,
      thresholdBytes: 1,
      endpointOverride: "http://127.0.0.1:1/v1",
    };
    const withoutFixme = { ...options, systemPrompt: "Summarize the function in one sentence." };
    const fetchStub = spyOn(globalThis, "fetch").mockImplementation((async (_input, init) => {
      const { messages } = JSON.parse(String(init?.body)) as {
        messages: Array<{ content: string }>;
      };
      const markers = messages[0]!.content.match(
        /Preserve VERBATIM with line numbers:\s*(?:[^;]*;\s*)*every ([A-Z-]+(?:\|[A-Z-]+)*) marker;/,
      )?.[1].split("|");
      const lines = messages[1]!.content.split("\n");
      const markerIndex = lines.findIndex((line) => /^\s*\/\/ FIXME:/.test(line));
      const summary = ["Saves a record."];
      if (markers?.includes("FIXME") && markerIndex >= 0) {
        summary.push(`${markerIndex + 1}: ${lines[markerIndex]}`);
      }
      return Response.json({ choices: [{ message: { content: summary.join("\n") } }] });
    }) as typeof fetch);

    try {
      await summarizeIfLarge(source, withoutFixme);
      const cached = await summarizeIfLarge(source, withoutFixme);
      expect(cached.wasCached).toBe(true);
      expect(cached.text).not.toContain("FIXME");
      expect(fetchStub).toHaveBeenCalledTimes(1);

      const result = await summarizeIfLarge(source, options);
      expect(fetchStub).toHaveBeenCalledTimes(2);
      expect(result).toMatchObject({ summarized: true, wasCached: false, fellBack: false });
      expect(result.text.split("\n")).toContain(`2: ${markerLine}`);
    } finally {
      fetchStub.mockRestore();
    }
  });

  test("cache hit: second call returns cached without calling LLM", async () => {
    const stub = startStubLLM({ reply: "first call summary" });
    const big = "y".repeat(DEFAULT_THRESHOLD_BYTES + 100);
    const r1 = await summarizeIfLarge(big, { toolName: "ashlr__read", systemPrompt: PROMPTS.read, endpointOverride: stub.url });
    expect(r1.wasCached).toBe(false);
    expect(r1.text).toContain("first call summary");

    // Stop the LLM — second call must serve from cache
    stub && stubServer.stop();
    const r2 = await summarizeIfLarge(big, { toolName: "ashlr__read", systemPrompt: PROMPTS.read, endpointOverride: "http://127.0.0.1:1/v1" });
    expect(r2.wasCached).toBe(true);
    expect(r2.text).toContain("first call summary");
    expect(r2.fellBack).toBe(false);
  });

  test("cached read summary retains the verbatim numbered SAFETY line", async () => {
    const markedLine = "  writeSnapshot(); // SAFETY: the caller holds the write lock.";
    const source = ["function save() {", markedLine, "}"].join("\n");
    const numberedLine = `2: ${markedLine}`;
    const fetchStub = spyOn(globalThis, "fetch").mockResolvedValueOnce(
      Response.json({ choices: [{ message: { content: `Saves a snapshot.\n${numberedLine}` } }] }),
    );
    const options = {
      toolName: "ashlr__read",
      systemPrompt: PROMPTS.read,
      thresholdBytes: 1,
      endpointOverride: "http://127.0.0.1:1/v1",
    };

    try {
      const fresh = await summarizeIfLarge(source, options);
      const cached = await summarizeIfLarge(source, options);

      expect(fresh).toMatchObject({ summarized: true, wasCached: false, fellBack: false });
      expect(cached).toMatchObject({ summarized: true, wasCached: true, fellBack: false });
      expect(fetchStub).toHaveBeenCalledTimes(1);
      expect(cached.text.split("\n")).toContain(numberedLine);
      expect(cached.text).toBe(fresh.text);
    } finally {
      fetchStub.mockRestore();
    }
  });

  test("configured local provider returns the numbered SAFETY line in a read summary", async () => {
    const markedLine = "  // SAFETY: the buffer stays pinned until the write completes.";
    const source = [
      "export function writeFrame(buffer: Uint8Array) {",
      "  const frame = pin(buffer);",
      markedLine,
      "  return write(frame);",
      "}",
    ].join("\n");
    const numberedLine = `3: ${markedLine}`;
    const originalUrl = process.env.ASHLR_LLM_URL;
    const endpoint = "http://127.0.0.1:1/v1";
    process.env.ASHLR_LLM_URL = endpoint;
    const fetchStub = spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({ choices: [{ message: { content: `Writes a pinned frame.\n${numberedLine}` } }] }),
    );

    try {
      const result = await summarizeIfLarge(source, {
        toolName: "ashlr__read",
        systemPrompt: PROMPTS.read,
        thresholdBytes: 1,
        providerOverride: "local",
      });

      expect(result).toMatchObject({ summarized: true, wasCached: false, fellBack: false });
      expect(result.text.split("\n").slice(0, 2)).toEqual(["Writes a pinned frame.", numberedLine]);
      expect(fetchStub).toHaveBeenCalledTimes(1);
      const [url, request] = fetchStub.mock.calls[0]!;
      expect(String(url)).toBe(`${endpoint}/chat/completions`);
      const { messages } = JSON.parse(String(request?.body)) as {
        messages: Array<{ role: string; content: string }>;
      };
      expect(messages).toEqual([
        { role: "system", content: expect.stringMatching(/Preserve VERBATIM with line numbers:.*\bSAFETY\b.*marker;/) },
        { role: "user", content: source },
      ]);
    } finally {
      fetchStub.mockRestore();
      if (originalUrl === undefined) delete process.env.ASHLR_LLM_URL;
      else process.env.ASHLR_LLM_URL = originalUrl;
    }
  });

  test("fresh read summary retains an inline FIXME and its Unicode text", async () => {
    const markedLine = "  return label.normalize(); // FIXME: Keep ‘café’ unchanged in legacy exports.";
    const source = ["export function exportLabel(label: string) {", markedLine, "}"].join("\n");
    const summary = `Exports a label.\n2: ${markedLine}`;
    const originalUrl = process.env.ASHLR_LLM_URL;
    const endpoint = "http://127.0.0.1:1/v1";
    process.env.ASHLR_LLM_URL = endpoint;
    const fetchStub = spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({ choices: [{ message: { content: summary } }] }),
    );

    try {
      const result = await summarizeIfLarge(source, {
        toolName: "ashlr__read",
        systemPrompt: PROMPTS.read,
        thresholdBytes: 1,
        providerOverride: "local",
      });

      expect(fetchStub.mock.calls.length).toBe(1);
      const [url, request] = fetchStub.mock.calls[0]!;
      expect(String(url)).toBe(`${endpoint}/chat/completions`);
      const { messages } = JSON.parse(String(request?.body)) as {
        messages: Array<{ role: string; content: string }>;
      };
      expect(messages).toEqual([
        { role: "system", content: expect.stringMatching(/Preserve VERBATIM with line numbers:.*every (?:[A-Z-]+\|)*FIXME(?:\|[A-Z-]+)* marker;/) },
        { role: "user", content: source },
      ]);
      expect(result).toMatchObject({ summarized: true, wasCached: false, fellBack: false });
      expect(result.text).toStartWith(`${summary}\n[ashlr summary ·`);
    } finally {
      fetchStub.mockRestore();
      if (originalUrl === undefined) delete process.env.ASHLR_LLM_URL;
      else process.env.ASHLR_LLM_URL = originalUrl;
    }
  });

  test("LLM unreachable: graceful fallback to snipCompact + note", async () => {
    const big = "z".repeat(DEFAULT_THRESHOLD_BYTES + 100);
    const r = await summarizeIfLarge(big, {
      toolName: "ashlr__read",
      systemPrompt: PROMPTS.read,
      endpointOverride: "http://127.0.0.1:1/v1", // intentionally invalid
      timeoutMs: 500,
    });
    expect(r.summarized).toBe(false);
    expect(r.fellBack).toBe(true);
    expect(r.text).toContain("no LLM provider");
    // Fallback uses snipCompact head + tail
    expect(r.text.startsWith("z")).toBe(true);
    expect(r.text).toContain("elided");
  });

  test("malformed LLM response: falls back gracefully", async () => {
    const stub = startStubLLM({ reply: "" }); // empty content
    const big = "q".repeat(DEFAULT_THRESHOLD_BYTES + 100);
    const r = await summarizeIfLarge(big, {
      toolName: "ashlr__read",
      systemPrompt: PROMPTS.read,
      endpointOverride: stub.url,
    });
    expect(r.fellBack).toBe(true);
    expect(r.text).toContain("no LLM provider");
  });

  test("bypass=true: returns raw text + bypass note even when over threshold", async () => {
    const big = "p".repeat(DEFAULT_THRESHOLD_BYTES + 100);
    const r = await summarizeIfLarge(big, {
      toolName: "ashlr__read",
      systemPrompt: PROMPTS.read,
      bypass: true,
    });
    expect(r.summarized).toBe(false);
    expect(r.fellBack).toBe(false);
    expect(r.text).toContain("summarization bypassed");
    expect(r.text.length).toBeGreaterThan(DEFAULT_THRESHOLD_BYTES);
  });

  test("stats.json: bumps summarization.calls and cacheHits", async () => {
    const stub = startStubLLM({ reply: "summary" });
    const big = "k".repeat(DEFAULT_THRESHOLD_BYTES + 100);
    await summarizeIfLarge(big, { toolName: "ashlr__read", systemPrompt: PROMPTS.read, endpointOverride: stub.url });
    await summarizeIfLarge(big, { toolName: "ashlr__read", systemPrompt: PROMPTS.read, endpointOverride: stub.url });
    const stats = JSON.parse(await readFile(join(tmp, ".ashlr", "stats.json"), "utf-8"));
    expect(stats.summarization.calls).toBe(1);
    expect(stats.summarization.cacheHits).toBe(1);
  });

  test("PROMPTS exports cover all 6 wired tools", () => {
    expect(typeof PROMPTS.read).toBe("string");
    expect(typeof PROMPTS.diff).toBe("string");
    expect(typeof PROMPTS.logs).toBe("string");
    expect(typeof PROMPTS.grep).toBe("string");
    expect(typeof PROMPTS.bash).toBe("string");
    expect(typeof PROMPTS.sql).toBe("string");
  });

  test("pro-token routing: ASHLR_PRO_TOKEN without ASHLR_LLM_URL routes to hosted summarizer", async () => {
    // Arrange: set pro token, clear any manual LLM URL override
    const savedProToken = process.env.ASHLR_PRO_TOKEN;
    const savedLlmUrl   = process.env.ASHLR_LLM_URL;
    const savedApiUrl   = process.env.ASHLR_API_URL;
    delete process.env.ASHLR_LLM_URL;
    process.env.ASHLR_PRO_TOKEN = "pro-test-token-abc";

    // Start a stub that captures the Authorization header and the URL path
    let capturedAuth = "";
    let capturedPath = "";
    const srv = Bun.serve({
      port: 0,
      async fetch(req) {
        capturedAuth = req.headers.get("authorization") ?? "";
        capturedPath = new URL(req.url).pathname;
        return Response.json({
          choices: [{ message: { content: "cloud summary" } }],
        });
      },
    });
    process.env.ASHLR_API_URL = `http://127.0.0.1:${srv.port}`;

    try {
      const big = "a".repeat(DEFAULT_THRESHOLD_BYTES + 100);
      const r = await summarizeIfLarge(big, {
        toolName: "ashlr__read",
        systemPrompt: PROMPTS.read,
      });

      // The call must have reached our stub (not fallen back)
      expect(r.fellBack).toBe(false);
      expect(r.text).toContain("cloud summary");

      // URL should point at /llm/chat/completions (base = ASHLR_API_URL + "/llm")
      expect(capturedPath).toBe("/llm/chat/completions");

      // Bearer token must be the pro token
      expect(capturedAuth).toBe("Bearer pro-test-token-abc");
    } finally {
      srv.stop();
      // Restore env
      if (savedProToken !== undefined) process.env.ASHLR_PRO_TOKEN = savedProToken;
      else delete process.env.ASHLR_PRO_TOKEN;
      if (savedLlmUrl !== undefined) process.env.ASHLR_LLM_URL = savedLlmUrl;
      else delete process.env.ASHLR_LLM_URL;
      if (savedApiUrl !== undefined) process.env.ASHLR_API_URL = savedApiUrl;
      else delete process.env.ASHLR_API_URL;
    }
  });
});
