import { expect, test } from "bun:test";
import { PROMPTS } from "../servers/_summarize";

// Avoid cross-file mock.module overrides of the public re-export.
const impl: string = "../servers/_llm-providers/index.ts?unmocked";
const { summarizeIfLarge } = (await import(impl)) as typeof import("../servers/_llm-providers/index.ts");

test("a marker on the final input line is retained without a following line", async () => {
  const source = "export const ready = true;\n// FIXME";
  const contract = /Preserve VERBATIM with line numbers:[\s\S]*?every (?:[A-Z-]+\|)*FIXME(?:\|[A-Z-]+)* marker;/;
  let receivedSource: string | undefined;
  let receivedPrompt: string | undefined;
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      const body = (await request.json()) as { messages: Array<{ content: string }> };
      receivedPrompt = body.messages[0].content;
      receivedSource = body.messages[1].content;
      const lines = receivedSource.split("\n");
      const kept = contract.test(receivedPrompt)
        ? lines.flatMap((line, i) => /\bFIXME\b/.test(line) ? [`${i + 1}: ${line}`] : [])
        : [];
      return Response.json({ choices: [{ message: { content: kept.join("\n") } }] });
    },
  });

  try {
    const result = await summarizeIfLarge(source, {
      toolName: "ashlr__read",
      systemPrompt: PROMPTS.read,
      thresholdBytes: 1,
      endpointOverride: `http://127.0.0.1:${server.port}/v1`,
    });
    expect(receivedPrompt).toBe(PROMPTS.read);
    expect(receivedSource).toBe(source);
    expect(result.summarized).toBe(true);
    expect(result.fellBack).toBe(false);
    expect(result.text).toStartWith("2: // FIXME\n[ashlr summary ·");
    expect(result.text).not.toMatch(/^3:/m);
  } finally {
    server.stop();
  }
});
