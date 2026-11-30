import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PROMPTS } from "../servers/_summarize";

// Isolate the implementation from mock.module replacements of the facade.
const implementation: string = "../servers/_llm-providers/index.ts?crlf-marker-test";
const { summarizeIfLarge } = (await import(implementation)) as typeof import("../servers/_llm-providers/index.ts");

test("read summary retains a marker line from CRLF input without stray carriage returns", async () => {
  const originalHome = process.env.HOME;
  const originalFetch = globalThis.fetch;
  const testHome = mkdtempSync(join(tmpdir(), "summarize-crlf-"));
  process.env.HOME = testHome;
  const source = ["export function load() {", "  // TODO: validate input", "  return value;", "}"].join("\r\n");
  let receivedSource = "";

  globalThis.fetch = Object.assign(async (_input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const body = JSON.parse(String(init?.body)) as { messages: Array<{ content: string }> };
    receivedSource = body.messages[1]!.content;
    const retainsMarkers = /Preserve VERBATIM with line numbers:[\s\S]*?every (?:[A-Z-]+\|)*TODO(?:\|[A-Z-]+)* marker;/.test(body.messages[0]!.content);
    const lines = receivedSource.split(/\r?\n/);
    const retained = retainsMarkers
      ? lines.flatMap((line, index) => /\bTODO\b/.test(line) ? [`${index + 1}: ${line}`] : [])
      : [];
    return Response.json({ choices: [{ message: { content: ["Loads a value.", ...retained].join("\n") } }] });
  }, { preconnect: originalFetch.preconnect });

  try {
    const result = await summarizeIfLarge(source, {
      toolName: "ashlr__read",
      systemPrompt: PROMPTS.read,
      thresholdBytes: 1,
      endpointOverride: "http://127.0.0.1:1234/v1",
    });
    expect(receivedSource).toBe(source);
    expect(result.summarized).toBe(true);
    expect(result.fellBack).toBe(false);
    expect(result.wasCached).toBe(false);
    expect(result.text).toStartWith("Loads a value.\n2:   // TODO: validate input\n[ashlr summary ·");
    expect(result.text).not.toContain("\r");
  } finally {
    globalThis.fetch = originalFetch;
    if (originalHome === undefined) delete process.env.HOME;
    else process.env.HOME = originalHome;
    rmSync(testHome, { recursive: true, force: true });
  }
});
