import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { PROMPTS } from "../servers/_summarize";

// See summarize-marker-safety.test.ts: a query-suffixed specifier avoids
// mock.module patches from other test files leaking into this import.
const IMPL_SPEC: string = "../servers/_llm-providers/index.ts?unmocked";
const { summarizeIfLarge } = (await import(IMPL_SPEC)) as typeof import(
  "../servers/_llm-providers/index.ts"
);

// The read prompt must instruct the summarizer to preserve SAFETY markers
// verbatim (with line numbers) alongside the other marker classes. This file
// pins that contract with a fresh HOME per test so the on-disk summary cache
// can never satisfy the assertion, and with globalThis.fetch stubbed so the
// whole run is offline.
const SAFETY_MARKER_CLAUSE =
  /Preserve VERBATIM with line numbers:\s*(?:[^;]*;\s*)?every (?:[A-Z-]+\|)*SAFETY(?:\|[A-Z-]+)* marker;/;

describe("read summary prompt SAFETY marker request", () => {
  let testHome: string;
  let originalHome: string | undefined;

  beforeEach(() => {
    originalHome = process.env.HOME;
    testHome = mkdtempSync(join(tmpdir(), "summarize-prompt-safety-"));
    process.env.HOME = testHome;
  });

  afterEach(() => {
    if (originalHome === undefined) delete process.env.HOME;
    else process.env.HOME = originalHome;
    rmSync(testHome, { recursive: true, force: true });
  });

  test("PROMPTS.read lists SAFETY among the verbatim markers", () => {
    const clause = PROMPTS.read.match(
      /Preserve VERBATIM with line numbers:\s*(?:[^;]*;\s*)?every ([A-Z|-]+) marker;/,
    )?.[1]
      .split("|")
      .filter(Boolean);
    expect(clause).toEqual(expect.arrayContaining(["SAFETY"]));
    expect(PROMPTS.read).toMatch(SAFETY_MARKER_CLAUSE);
  });

  test("the provider receives the SAFETY prompt and cache reuse requires the same instructions", async () => {
    const source = [
      "// SAFETY: caller holds the replica lock.",
      "export function refresh() { return load(); }",
    ].join("\n");
    let systemPrompt: string | undefined;
    const fetchStub = spyOn(globalThis, "fetch").mockImplementationOnce(
      (async (_input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
        const body = JSON.parse(String(init?.body)) as {
          messages: Array<{ role: string; content: string }>;
        };
        systemPrompt = body.messages[0]?.content;
        return Response.json({
          choices: [{ message: { content: "Refreshes the replica." } }],
        });
      }) as typeof fetch,
    );

    try {
      const opts = {
        toolName: "ashlr__read",
        systemPrompt: PROMPTS.read,
        thresholdBytes: 1,
        endpointOverride: "http://127.0.0.1:1/v1",
      };
      const result = await summarizeIfLarge(source, opts);

      // Fresh HOME means an empty summary cache: the prompt assertion below
      // can only hold because the provider call actually happened.
      expect(result.wasCached).toBe(false);
      expect(result.summarized).toBe(true);
      expect(result.fellBack).toBe(false);
      expect(fetchStub).toHaveBeenCalledTimes(1);
      expect(systemPrompt).toBe(PROMPTS.read);
      expect(systemPrompt).toMatch(SAFETY_MARKER_CLAUSE);
      expect(systemPrompt).toContain("SAFETY");

      const revised = { ...opts, systemPrompt: PROMPTS.read + " Include the module name." };
      fetchStub.mockResolvedValueOnce(Response.json({
        choices: [{ message: { content: "Replica module: refreshes the replica." } }],
      }));
      const fresh = await summarizeIfLarge(source, revised);
      expect(fresh.wasCached).toBe(false);
      expect(fresh.text).toContain("Replica module:");
      const replay = await summarizeIfLarge(source, revised);
      expect(replay.wasCached).toBe(true);
      expect(replay.text).toBe(fresh.text);
      expect(fetchStub).toHaveBeenCalledTimes(2);
    } finally {
      fetchStub.mockRestore();
    }
  });
});
