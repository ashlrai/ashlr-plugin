import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PROMPTS, summarizeIfLarge } from "../../servers/_summarize";

const [sourcePath, ...retainedLines] = process.argv.slice(2);
const source = readFileSync(sourcePath, "utf8");
assert.ok(source && retainedLines.length > 0);

const contract =
  /Preserve VERBATIM with line numbers:\s*(?:[^;]*;\s*)?every (?:[A-Z-]+\|)*DEPRECATED(?:\|[A-Z-]+)* marker;/;
type Message = { role: string; content: string };
const requests: Message[][] = [];
globalThis.fetch = Object.assign(
  async (_input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const { messages } = JSON.parse(String(init?.body)) as { messages: Message[] };
    requests.push(messages);
    // Echo the delivered marker and its continuation only when the prompt requires preservation.
    const markerLines = contract.test(messages[0].content)
      ? messages[1].content.split("\n").flatMap((line, index, lines) => {
          if (!/\bDEPRECATED(?::|\s*$)/.test(line)) return [];
          const kept = [`${index + 1}: ${line}`];
          const next = lines[index + 1];
          if (/^\s*\/\/ DEPRECATED\s*$/.test(line) && next && /^\s*\/\/ /.test(next)) {
            kept.push(`${index + 2}: ${next}`);
          }
          return kept;
        })
      : [];
    const content = ["Loads data.", ...markerLines].join("\n");
    return Response.json({ choices: [{ message: { content } }] });
  },
  { preconnect: fetch.preconnect },
);

const options = {
  toolName: "ashlr__read",
  systemPrompt: PROMPTS.read,
  thresholdBytes: 1,
  endpointOverride: "http://127.0.0.1:1234/v1",
};
const result = await summarizeIfLarge(source, options);

assert.deepEqual(requests, [[
  { role: "system", content: PROMPTS.read },
  { role: "user", content: source },
]]);
assert.equal(result.wasCached, false);
assert.equal(result.summarized, true);
assert.equal(result.fellBack, false);
assert.deepEqual(result.text.split("\n").slice(0, retainedLines.length + 1), ["Loads data.", ...retainedLines]);

const cached = await summarizeIfLarge(source, options);
assert.deepEqual(cached, { ...result, wasCached: true });
assert.equal(requests.length, 1);
