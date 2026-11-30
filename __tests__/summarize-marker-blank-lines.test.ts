import { expect, spyOn, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { PROMPTS, summarizeIfLarge } from "../servers/_summarize";

test("read summaries preserve a marked line surrounded by blank lines", async () => {
  const markedLine = "  // TODO: Keep the retry delay configurable.";
  const source = ["function retry() {", "", " \t", markedLine, "", " \t", "}"].join("\n");
  const summary = `4: ${markedLine}`;
  const originalHome = process.env.HOME;
  const testHome = await mkdtemp(join(tmpdir(), "ashlr-blank-lines-"));
  process.env.HOME = testHome;
  const provider = spyOn(globalThis, "fetch").mockResolvedValue(
    Response.json({ choices: [{ message: { content: summary } }] }),
  );

  try {
    const result = await summarizeIfLarge(source, {
      toolName: "ashlr__read",
      systemPrompt: PROMPTS.read,
      thresholdBytes: 1,
      endpointOverride: "http://127.0.0.1:1/v1",
    });

    expect(provider).toHaveBeenCalledTimes(1);
    const requestBody = JSON.parse(String(provider.mock.calls[0]?.[1]?.body));
    expect(requestBody.messages).toEqual([
      { role: "system", content: PROMPTS.read },
      { role: "user", content: source },
    ]);
    expect(PROMPTS.read).toContain("Do not invent markers that are absent from the source.");
    expect(result.summarized).toBe(true);
    const lines = result.text.split("\n");
    expect(lines.pop()).toStartWith("[ashlr summary ·");
    expect(lines).toEqual([summary]);
  } finally {
    provider.mockRestore();
    if (originalHome === undefined) delete process.env.HOME;
    else process.env.HOME = originalHome;
    await rm(testHome, { recursive: true, force: true });
  }
});
