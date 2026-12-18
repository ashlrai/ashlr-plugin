import assert from "node:assert/strict";
import { PROMPTS, summarizeIfLarge } from "../../servers/_summarize";

const [source, retainedLine] = process.argv.slice(2);
assert.ok(source && retainedLine);

const contract =
  /Preserve VERBATIM with line numbers:\s*(?:[^;]*;\s*)?every (?:[A-Z-]+\|)*DEPRECATED(?:\|[A-Z-]+)* marker;/;
type Message = { role: string; content: string };
const requests: Message[][] = [];
globalThis.fetch = Object.assign(
  async (_input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const { messages } = JSON.parse(String(init?.body)) as { messages: Message[] };
    requests.push(messages);
    // Echo the delivered source line only when the prompt requires preserving it.
    const markerLines = contract.test(messages[0].content)
      ? messages[1].content.split("\n").flatMap((line, index) =>
          /\bDEPRECATED(?::|\s*$)/.test(line) ? [`${index + 1}: ${line}`] : [],
        )
      : [];
    const content = ["Loads data.", ...markerLines].join("\n");
    return Response.json({ choices: [{ message: { content } }] });
  },
  { preconnect: fetch.preconnect },
);

const result = await summarizeIfLarge(source, {
  toolName: "ashlr__read",
  systemPrompt: PROMPTS.read,
  thresholdBytes: 1,
  endpointOverride: "http://127.0.0.1:1234/v1",
});

assert.deepEqual(requests, [[
  { role: "system", content: PROMPTS.read },
  { role: "user", content: source },
]]);
assert.equal(result.wasCached, false);
assert.equal(result.summarized, true);
assert.equal(result.fellBack, false);
assert.deepEqual(result.text.split("\n").slice(0, 2), ["Loads data.", retainedLine]);
