import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PROMPTS, summarizeIfLarge } from "../../servers/_summarize";

const [sourcePath] = process.argv.slice(2);
assert.ok(sourcePath, "expected a temporary source file path");
const source = readFileSync(sourcePath, "utf8");

type Message = { role: string; content: string };
const requests: Array<{ url: string; messages: Message[] }> = [];
const endpoint = "http://127.0.0.1:1234/v1";
const markerPattern = /\b(?:TODO|FIXME|XXX|HACK|WARNING|THREAD-UNSAFE|DEPRECATED|NOTE|SAFETY)\b/;

globalThis.fetch = Object.assign(
  async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const { messages } = JSON.parse(String(init?.body)) as { messages: Message[] };
    requests.push({ url: String(input), messages });
    return Response.json({
      choices: [{ message: { content: "Adds two numbers. Export: add." } }],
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
assert.equal(fresh.summarized, true);
assert.equal(fresh.wasCached, false);
assert.equal(fresh.fellBack, false);
assert.ok(fresh.text.includes("Adds two numbers. Export: add."), fresh.text);
assert.ok(!markerPattern.test(fresh.text), fresh.text);
assert.match(PROMPTS.read, /Do not invent markers that are absent from the source\./);

const cached = await summarizeIfLarge(source, options);
assert.deepEqual(cached, { ...fresh, wasCached: true });
assert.equal(requests.length, 1);
assert.ok(!markerPattern.test(cached.text), cached.text);
