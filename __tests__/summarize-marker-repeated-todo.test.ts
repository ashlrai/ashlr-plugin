import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PROMPTS } from "../servers/_summarize";

// Isolate the implementation from mock.module patches in other test files.
const IMPL_SPEC: string = "../servers/_llm-providers/index.ts?unmocked";
const { summarizeIfLarge } = (await import(IMPL_SPEC)) as typeof import(
  "../servers/_llm-providers/index.ts"
);

test("read summary preserves repeated identical TODO markers on separate lines", async () => {
  const source = ["export function work() {", "  // TODO: finish this", "  // TODO: finish this", "}"].join("\n");
  let messages: Array<{ role: string; content: string }> = [];
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      const body = (await request.json()) as { messages: typeof messages };
      messages = body.messages;
      const clause = messages[0].content.match(/every ([A-Z-]+(?:\|[A-Z-]+)*) marker;/);
      const lines = clause?.[1].split("|").includes("TODO")
        ? messages[1].content.split("\n").flatMap((line, index) =>
            /\bTODO\b/.test(line) ? [`${index + 1}: ${line}`] : [],
          )
        : [];
      return Response.json({ choices: [{ message: { content: lines.join("\n") } }] });
    },
  });

  // A summary persisted by an earlier run under the same HOME would be
  // returned before the provider stub sees the prompt.
  const originalHome = process.env.HOME;
  const testHome = mkdtempSync(join(tmpdir(), "ashlr-repeated-todo-"));
  process.env.HOME = testHome;
  try {
    const result = await summarizeIfLarge(source, {
      toolName: "ashlr__read",
      systemPrompt: PROMPTS.read,
      thresholdBytes: 1,
      endpointOverride: `http://127.0.0.1:${server.port}/v1`,
    });
    expect(messages).toEqual([
      { role: "system", content: PROMPTS.read },
      { role: "user", content: source },
    ]);
    expect(result.summarized).toBe(true);
    expect(result.fellBack).toBe(false);
    expect(result.text).toStartWith(
      "2:   // TODO: finish this\n3:   // TODO: finish this\n[ashlr summary ·",
    );
  } finally {
    if (originalHome === undefined) delete process.env.HOME;
    else process.env.HOME = originalHome;
    rmSync(testHome, { recursive: true, force: true });
    server.stop();
  }
});
