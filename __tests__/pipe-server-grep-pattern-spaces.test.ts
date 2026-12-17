import { expect, test } from "bun:test";
import {
  __restoreRegistryForTests,
  __snapshotRegistryForTests,
  registerTool,
} from "../servers/_tool-base";
import { ashlrPipe } from "../servers/pipe-server";

test("ctx.grep forwards the entire spaced pattern and returns the matching text", async () => {
  const pattern = "fix  this issue";
  const matchingText = "notes.txt:2:TODO fix  this issue";
  const calls: unknown[] = [];
  const registry = __snapshotRegistryForTests();
  try {
    registerTool({
      name: "ashlr__grep",
      description: "fixture",
      inputSchema: {},
      handler: async ({ pattern: receivedPattern }) => {
        calls.push(receivedPattern);
        return { content: [{ type: "text", text: matchingText }] };
      },
    });

    const result = await ashlrPipe(
      { expr: `return await ctx.grep({ pattern: ${JSON.stringify(pattern)} });` },
      { sessionId: "pipe-grep-pattern-spaces", env: {} },
    );

    expect(calls).toEqual([pattern]);
    expect(JSON.parse(result.text)).toBe(matchingText);
  } finally {
    __restoreRegistryForTests(registry);
  }
});
