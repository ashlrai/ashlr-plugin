import assert from "node:assert/strict";
import { PROMPTS, summarizeIfLarge } from "../../servers/_summarize";

const source = [
  "export function useBuffer() {",
  "  // SAFETY: Keep the buffer pinned",
  "  // until the write callback completes.",
  "  return writePinnedBuffer();",
  "}",
].join("\n");
const preservationClause =
  /Preserve VERBATIM with line numbers:\s*(?:[^;]*;\s*)?every (?:[A-Z-]+\|)*SAFETY(?:\|[A-Z-]+)* marker;/;
const endpoint = "http://127.0.0.1:1234/v1";
let requests = 0;

globalThis.fetch = Object.assign(
  async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    requests++;
    assert.equal(String(input), `${endpoint}/chat/completions`);
    const { messages } = JSON.parse(String(init?.body)) as {
      messages: Array<{ role: string; content: string }>;
    };
    assert.deepEqual(messages, [
      { role: "system", content: PROMPTS.read },
      { role: "user", content: source },
    ]);
    const lines = messages[1]!.content.split("\n");
    const markerIndex = lines.findIndex((line) => /^\s*\/\/ SAFETY:/.test(line));
    const kept = preservationClause.test(messages[0]!.content) && markerIndex >= 0
      ? lines.slice(markerIndex, markerIndex + 2).map((line, index) => `${markerIndex + index + 1}: ${line}`)
      : [];
    return Response.json({
      choices: [{ message: { content: ["Writes a pinned buffer.", ...kept].join("\n") } }],
    });
  },
  { preconnect: fetch.preconnect },
);

const result = await summarizeIfLarge(source, {
  toolName: "ashlr__read",
  systemPrompt: PROMPTS.read,
  thresholdBytes: 1,
  ...(process.argv[2] === "legacy" ? { endpointOverride: endpoint } : {}),
});

assert.equal(requests, 1);
assert.equal(result.wasCached, false);
assert.equal(result.summarized, true);
assert.equal(result.fellBack, false);
assert.deepEqual(result.text.split("\n").slice(0, 3), [
  "Writes a pinned buffer.",
  "2:   // SAFETY: Keep the buffer pinned",
  "3:   // until the write callback completes.",
]);
