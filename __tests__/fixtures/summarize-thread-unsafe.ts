import assert from "node:assert/strict";
import { PROMPTS, summarizeIfLarge } from "../../servers/_summarize";

const marker = "  // THREAD-UNSAFE: mutates the shared ring buffer without coordination.";
const context = "  pushFrame(sharedRingBuffer, frame);";
const source = [
  "export function enqueueFrame(frame: Uint8Array) {",
  marker,
  context,
  "  return sharedRingBuffer.length;",
  "}",
].join("\n");

const preservationClause =
  /Preserve VERBATIM with line numbers:\s*(?:[^;]*;\s*)?every (?:[A-Z-]+\|)*THREAD-UNSAFE(?:\|[A-Z-]+)* marker;/;
type Message = { role: string; content: string };
const requests: Array<{ url: string; messages: Message[] }> = [];
const endpoint = "http://127.0.0.1:1234/v1";

globalThis.fetch = Object.assign(
  async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const { messages } = JSON.parse(String(init?.body)) as { messages: Message[] };
    requests.push({ url: String(input), messages });
    const lines = messages[1].content.split("\n");
    const markerIndex = lines.findIndex((line) => /^\s*\/\/ THREAD-UNSAFE:/.test(line));
    const kept = preservationClause.test(messages[0].content) && markerIndex >= 0
      ? [`${markerIndex + 1}: ${lines[markerIndex]}`, `${markerIndex + 2}: ${lines[markerIndex + 1]}`]
      : [];
    return Response.json({
      choices: [{ message: { content: ["Enqueues a frame into the shared buffer.", ...kept].join("\n") } }],
    });
  },
  { preconnect: fetch.preconnect },
);

const options = {
  toolName: "ashlr__read",
  systemPrompt: PROMPTS.read,
  thresholdBytes: 1,
  endpointOverride: endpoint,
};
const fresh = await summarizeIfLarge(source, options);
assert.deepEqual(requests, [{
  url: `${endpoint}/chat/completions`,
  messages: [
    { role: "system", content: PROMPTS.read },
    { role: "user", content: source },
  ],
}]);
assert.equal(fresh.wasCached, false);
assert.equal(fresh.summarized, true);
assert.equal(fresh.fellBack, false);
assert.deepEqual(fresh.text.split("\n").slice(0, 3), [
  "Enqueues a frame into the shared buffer.",
  `2: ${marker}`,
  `3: ${context}`,
]);
assert.match(fresh.text, /THREAD-UNSAFE:/);

const cached = await summarizeIfLarge(source, options);
assert.deepEqual(cached, { ...fresh, wasCached: true });
assert.equal(requests.length, 1);
assert.match(cached.text, /THREAD-UNSAFE:/);
