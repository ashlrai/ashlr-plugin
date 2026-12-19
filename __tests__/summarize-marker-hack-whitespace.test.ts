import { expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PROMPTS } from "../servers/_summarize";

// Avoid the facade mock installed by other test files.
const implementation: string = "../servers/_llm-providers/index.ts?hack-whitespace";
const { summarizeIfLarge } = (await import(implementation)) as typeof import(
  "../servers/_llm-providers/index.ts"
);

test("read summary retains a whitespace-surrounded HACK line verbatim", async () => {
  const markedLine = "\t HACK  ";
  const source = ["before", markedLine, "after"].join("\n");
  const contract = /Preserve VERBATIM with line numbers:[^;]*;\s*every (?:[A-Z-]+\|)*HACK(?:\|[A-Z-]+)* marker;/;
  let receivedSource = "";
  const provider = spyOn(globalThis, "fetch").mockImplementation((async (_url, init) => {
    const body = JSON.parse(String(init?.body)) as { messages: Array<{ content: string }> };
    receivedSource = body.messages[1]!.content;
    const retained = contract.test(body.messages[0]!.content)
      ? receivedSource.split("\n").flatMap((line, index) =>
          /\bHACK\b/.test(line) ? [`${index + 1}: ${line}`] : [])
      : [];
    return Response.json({ choices: [{ message: { content: ["Summary.", ...retained, "End."].join("\n") } }] });
  }) as typeof fetch);

  // A summary persisted by an earlier run under the same HOME would be
  // returned before the provider stub sees the prompt.
  const originalHome = process.env.HOME;
  const testHome = mkdtempSync(join(tmpdir(), "ashlr-hack-whitespace-"));
  process.env.HOME = testHome;
  try {
    const result = await summarizeIfLarge(source, {
      toolName: "ashlr__read",
      systemPrompt: PROMPTS.read,
      thresholdBytes: 1,
      endpointOverride: "http://127.0.0.1:1234/v1",
    });
    expect(provider).toHaveBeenCalledTimes(1);
    expect(receivedSource).toBe(source);
    expect(result.summarized).toBe(true);
    expect(result.fellBack).toBe(false);
    expect(result.wasCached).toBe(false);
    expect(result.text).toStartWith(`Summary.\n2: ${markedLine}\nEnd.\n[ashlr summary ·`);
  } finally {
    if (originalHome === undefined) delete process.env.HOME;
    else process.env.HOME = originalHome;
    rmSync(testHome, { recursive: true, force: true });
    provider.mockRestore();
  }
});
