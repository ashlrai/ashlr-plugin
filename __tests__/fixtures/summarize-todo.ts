import assert from "node:assert/strict";
import { PROMPTS, summarizeIfLarge } from "../../servers/_summarize";

const marker = process.argv[2];
assert.ok(marker);
const source = [
  "export function load() {",
  `  // ${marker}`,
  "  return 1;",
  "}",
].join("\n");
const todoContract =
  /Preserve VERBATIM with line numbers:[^;]*;\s*every (?:[A-Z-]+\|)*TODO(?:\|[A-Z-]+)* marker;/;
type Message = { role: string; content: string };
const requests: Message[][] = [];

globalThis.fetch = Object.assign(
  async (_input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const { messages } = JSON.parse(String(init?.body)) as { messages: Message[] };
    requests.push(messages);
    // Retain numbered source lines only when the delivered prompt requests TODO.
    const retained = todoContract.test(messages[0]!.content)
      ? messages[1]!.content.split("\n").flatMap((line, index) =>
          /\bTODO\b/.test(line) ? [`${index + 1}: ${line}`] : [],
        )
      : [];
    return Response.json({
      choices: [{ message: { content: ["Loads a value.", ...retained].join("\n") } }],
    });
  },
  { preconnect: fetch.preconnect },
);

const options = {
  toolName: "ashlr__read",
  systemPrompt: PROMPTS.read,
  thresholdBytes: 1,
  endpointOverride: "http://127.0.0.1:1234/v1",
};
const fresh = await summarizeIfLarge(source, options);
assert.deepEqual(requests, [[
  { role: "system", content: PROMPTS.read },
  { role: "user", content: source },
]]);
assert.equal(fresh.summarized, true);
assert.equal(fresh.fellBack, false);
assert.equal(fresh.wasCached, false);
assert.ok(fresh.text.startsWith(`Loads a value.\n2:   // ${marker}\n[ashlr summary ·`), fresh.text);

const cached = await summarizeIfLarge(source, options);
assert.deepEqual(cached, { ...fresh, wasCached: true });
assert.equal(requests.length, 1);
