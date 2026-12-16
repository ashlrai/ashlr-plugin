import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { PROMPTS, summarizeIfLarge } from "../../servers/_summarize";

const marker = process.argv[2];
assert.ok(marker, "Pass an XXX marker to the fixture");
const markerLine = `  // ${marker}`;
const source = [
  "export function restoreSnapshot(snapshot: Snapshot) {",
  "  validateSnapshot(snapshot);",
  markerLine,
  "  return snapshot.entries;",
  "}",
  // The cache hashes the source, so give each fixture run its own key.
  `// Fixture run ${randomUUID()}`,
].join("\n");

const contract = /Preserve VERBATIM with line numbers:[^;]*;\s*every (?:[A-Z-]+\|)*XXX(?:\|[A-Z-]+)* marker;/;
type Message = { role: string; content: string };
const requests: Message[][] = [];
globalThis.fetch = Object.assign(
  async (_input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const { messages } = JSON.parse(String(init?.body)) as { messages: Message[] };
    requests.push(messages);
    const lines = messages[1].content.split("\n");
    const index = lines.findIndex((line) => line === markerLine);
    // The stub keeps the source line only when the delivered prompt requires it.
    const summary = contract.test(messages[0].content) && index >= 0
      ? `Restores a snapshot.\n${index + 1}: ${lines[index]}`
      : "Restores a snapshot.";
    return Response.json({ choices: [{ message: { content: summary } }] });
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
assert.equal(fresh.wasCached, false);
assert.equal(fresh.fellBack, false);
assert.ok(fresh.text.startsWith(`Restores a snapshot.\n3: ${markerLine}\n[ashlr summary ·`), fresh.text);

const cached = await summarizeIfLarge(source, options);
assert.deepEqual(cached, { ...fresh, wasCached: true });
assert.equal(requests.length, 1);
