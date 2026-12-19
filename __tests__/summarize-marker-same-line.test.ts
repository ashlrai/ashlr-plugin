import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PROMPTS } from "../servers/_summarize";

// Keep this instance independent of mock.module patches in other tests.
const implementation: string = "../servers/_llm-providers/index.ts?unmocked";
const { summarizeIfLarge } = (await import(implementation)) as typeof import(
  "../servers/_llm-providers/index.ts"
);

test("read summary preserves NOTE and WARNING on the same line", async () => {
  const source = [
    "export function drain() {",
    "  // NOTE: drains the queue; WARNING: callers must hold the lock.",
    "}",
  ].join("\n");
  let messages: Array<{ role: string; content: string }> = [];
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      const body = (await request.json()) as { messages: typeof messages };
      messages = body.messages;
      const clause = messages[0].content.match(
        /Preserve VERBATIM with line numbers:[\s\S]*?every ([A-Z-]+(?:\|[A-Z-]+)*) marker;/,
      );
      const markers = clause?.[1].split("|") ?? [];
      const lines = messages[1].content.split("\n").flatMap((line, index) =>
        markers.includes("NOTE") && markers.includes("WARNING") &&
        /\bNOTE:/.test(line) && /\bWARNING:/.test(line)
          ? [`${index + 1}: ${line}`]
          : [],
      );
      return Response.json({ choices: [{ message: { content: lines.join("\n") } }] });
    },
  });

  // A summary persisted by an earlier run under the same HOME would be
  // returned before the provider stub sees the prompt.
  const originalHome = process.env.HOME;
  const testHome = mkdtempSync(join(tmpdir(), "ashlr-same-line-"));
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
      "2:   // NOTE: drains the queue; WARNING: callers must hold the lock.\n[ashlr summary ·",
    );
  } finally {
    if (originalHome === undefined) delete process.env.HOME;
    else process.env.HOME = originalHome;
    rmSync(testHome, { recursive: true, force: true });
    server.stop();
  }
});
