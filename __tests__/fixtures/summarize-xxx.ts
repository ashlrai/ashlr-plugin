import assert from "node:assert/strict";
import { PROMPTS, summarizeIfLarge } from "../../servers/_summarize";

const [marker, cacheState] = process.argv.slice(2);
assert.ok(marker, "Pass an XXX marker to the fixture");
assert.ok(cacheState === "cold" || cacheState === "warm", "Pass cold or warm to the fixture");
const markerLine = `  // ${marker}`;
const source = [
  "export function restoreSnapshot(snapshot: Snapshot) {",
  "  validateSnapshot(snapshot);",
  markerLine,
  "  return snapshot.entries;",
  "}",
].join("\n");
const priorSource = "export function countEntries(snapshot: Snapshot) { return snapshot.entries.length; }";
const priorSummary = "Counts snapshot entries.";

const contract = /Preserve VERBATIM with line numbers:[^;]*;\s*every (?:[A-Z-]+\|)*XXX(?:\|[A-Z-]+)* marker;/;
type Message = { role: string; content: string };
const requests: Message[][] = [];
globalThis.fetch = Object.assign(
  async (_input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const { messages } = JSON.parse(String(init?.body)) as { messages: Message[] };
    requests.push(messages);
    const raw = messages[1].content;
    if (raw === priorSource) {
      return Response.json({ choices: [{ message: { content: priorSummary } }] });
    }
    const lines = raw.split("\n");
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

if (cacheState === "warm") {
  const prior = await summarizeIfLarge(priorSource, options);
  assert.equal(prior.wasCached, false);
  assert.ok(prior.text.startsWith(`${priorSummary}\n[ashlr summary ·`), prior.text);
  assert.deepEqual(await summarizeIfLarge(priorSource, options), { ...prior, wasCached: true });
  assert.equal(requests.length, 1);
  requests.length = 0;
}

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
