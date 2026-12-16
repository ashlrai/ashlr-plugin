import { expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PROMPTS } from "../servers/_summarize";

// Avoid the module mock installed by tuner-read-callsite.test.ts.
const IMPL_SPEC: string = "../servers/_llm-providers/index.ts?unmocked";
const { summarizeIfLarge } = (await import(IMPL_SPEC)) as typeof import(
  "../servers/_llm-providers/index.ts"
);

test("read summaries retain an ordinary source line marked HACK", async () => {
  const markedLine = "  const timeout = 1000; // HACK: temporary workaround";
  const source = `export function load() {\n${markedLine}\n  return timeout;\n}`;
  const contract = /Preserve VERBATIM with line numbers:[^;]*;\s*every (?:[A-Z-]+\|)*HACK(?:\|[A-Z-]+)* marker;/;
  let receivedSource = "";
  let receivedPrompt = "";
  const originalHome = process.env.HOME;
  const testHome = mkdtempSync(join(tmpdir(), "summarize-marker-hack-"));
  const fetchStub = spyOn(globalThis, "fetch").mockImplementation((async (_url, init) => {
    const { messages } = JSON.parse(String(init?.body)) as { messages: Array<{ content: string }> };
    receivedPrompt = messages[0]!.content;
    receivedSource = messages[1]!.content;
    const lines = receivedSource.split("\n");
    const index = lines.findIndex((line) => /\/\/\s*HACK:/.test(line));
    const summary = contract.test(receivedPrompt) && index >= 0
      ? `Loads data.\n${index + 1}: ${lines[index]}`
      : "Loads data.";
    return Response.json({ choices: [{ message: { content: summary } }] });
  }) as typeof fetch);

  try {
    process.env.HOME = testHome;
    const result = await summarizeIfLarge(source, {
      toolName: "ashlr__read",
      systemPrompt: PROMPTS.read,
      thresholdBytes: 1,
      endpointOverride: "http://127.0.0.1:1234/v1",
    });

    expect(fetchStub).toHaveBeenCalledTimes(1);
    expect(receivedPrompt).toMatch(contract);
    expect(receivedSource).toBe(source);
    expect(result.summarized).toBe(true);
    expect(result.wasCached).toBe(false);
    expect(result.fellBack).toBe(false);
    expect(result.text).toStartWith(`Loads data.\n2: ${markedLine}\n[ashlr summary ·`);
  } finally {
    fetchStub.mockRestore();
    if (originalHome === undefined) delete process.env.HOME;
    else process.env.HOME = originalHome;
    rmSync(testHome, { recursive: true, force: true });
  }
});
