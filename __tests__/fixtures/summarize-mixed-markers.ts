import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PROMPTS, summarizeIfLarge } from "../../servers/_summarize";

const [sourcePath, ...retainedLines] = process.argv.slice(2);
const source = readFileSync(sourcePath, "utf8");
assert.equal(retainedLines.length, 2);

type Message = { role: string; content: string };
const requests: Message[][] = [];
globalThis.fetch = Object.assign(
  async (_input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const { messages } = JSON.parse(String(init?.body)) as { messages: Message[] };
    requests.push(messages);
    const clause = messages[0]!.content.match(
      /Preserve VERBATIM with line numbers:[^;]*;\s*every ([A-Z-]+(?:\|[A-Z-]+)*) marker;/,
    );
    const markers = clause?.[1]?.split("|") ?? [];
    // Simulate a provider honoring the actual preservation instructions.
    const retained = messages[1]!.content.split("\n").flatMap((line, index) => {
      const marker = line.match(/\b(SAFETY|THREAD-UNSAFE|TODO|FIXME):/)?.[1];
      return marker && markers.includes(marker) ? [`${index + 1}: ${line}`] : [];
    });
    return Response.json({
      choices: [{ message: { content: ["Flushes a buffer.", ...retained].join("\n") } }],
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
assert.ok(fresh.outputBytes < Buffer.byteLength(source));
const lines = fresh.text.split("\n");
assert.match(lines.pop()!, /^\[ashlr summary ·/);
assert.deepEqual(lines, ["Flushes a buffer.", ...retainedLines]);

const cached = await summarizeIfLarge(source, options);
assert.deepEqual(cached, { ...fresh, wasCached: true });
assert.equal(requests.length, 1);
