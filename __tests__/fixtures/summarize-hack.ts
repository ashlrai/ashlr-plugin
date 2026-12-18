import assert from "node:assert/strict";
import { PROMPTS, summarizeIfLarge } from "../../servers/_summarize";

const source = [
  "export function decodeLegacy(bytes: Uint8Array) {",
  "  // HACK",
  "  // Older devices send a trailing null byte; strip it before decoding.",
  "  return decode(bytes.subarray(0, -1));",
  "}",
].join("\n");
const preservationClause =
  /Preserve VERBATIM with line numbers:\s*(?:[^;]*;\s*)?every (?:[A-Z-]+\|)*HACK(?:\|[A-Z-]+)* marker;/;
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
    // Model preservation of the standalone marker and its explanatory comment
    // only when the delivered prompt requires HACK markers verbatim.
    const lines = messages[1].content.split("\n");
    const markerIndex = lines.findIndex((line) => /^\s*\/\/ HACK\s*$/.test(line));
    const kept = preservationClause.test(messages[0].content) && markerIndex >= 0
      ? lines.slice(markerIndex, markerIndex + 2).map((line, index) => `${markerIndex + index + 1}: ${line}`)
      : [];
    return Response.json({
      choices: [{ message: { content: ["Decodes legacy device data.", ...kept].join("\n") } }],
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
assert.equal(requests, 1);
assert.equal(fresh.wasCached, false);
assert.equal(fresh.summarized, true);
assert.equal(fresh.fellBack, false);
assert.deepEqual(fresh.text.split("\n").slice(0, 3), [
  "Decodes legacy device data.",
  "2:   // HACK",
  "3:   // Older devices send a trailing null byte; strip it before decoding.",
]);

const cached = await summarizeIfLarge(source, options);
assert.deepEqual(cached, { ...fresh, wasCached: true });
assert.equal(requests, 1);
