import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { PROMPTS, summarizeIfLarge } from "../../servers/_summarize";

const sourcePath = process.argv[2];
assert.ok(sourcePath, "expected a temporary source fixture");
const fixme = `  // FIXME: preserve the original record ID when retrying (${basename(sourcePath, ".ts")}).`;
const source = readFileSync(sourcePath, "utf8");

const preservationClause =
  /Preserve VERBATIM with line numbers:\s*(?:[^;]*;\s*)?every (?:[A-Z-]+\|)*FIXME(?:\|[A-Z-]+)* marker;/;
type Message = { role: string; content: string };
const requests: Array<{ url: string; messages: Message[] }> = [];
const endpoint = "http://127.0.0.1:1234/v1";

globalThis.fetch = Object.assign(
  async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const { messages } = JSON.parse(String(init?.body)) as { messages: Message[] };
    requests.push({ url: String(input), messages });
    const kept = preservationClause.test(messages[0].content)
      ? messages[1].content.split("\n").flatMap((line, index) =>
          /^\s*\/\/ FIXME:/.test(line) ? [`${index + 1}: ${line}`] : [],
        )
      : [];
    return Response.json({
      choices: [{ message: { content: ["Saves a record.", ...kept].join("\n") } }],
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
assert.deepEqual(fresh.text.split("\n").slice(0, 2), ["Saves a record.", `2: ${fixme}`]);

const cached = await summarizeIfLarge(source, options);
assert.deepEqual(cached, { ...fresh, wasCached: true });
assert.equal(requests.length, 1);
