import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { PROMPTS, summarizeIfLarge } from "../../servers/_summarize";

const todoLine = "  return rows; // TODO: Keep the footer row out of the export.";
// The cache key includes the source, so each fixture run gets a fresh key.
const source = [
  `// Export fixture ${randomUUID()}`,
  "export function exportLedgerRows(rows: string[]) {",
  todoLine,
  "}",
].join("\n");
let requests = 0;

globalThis.fetch = Object.assign(
  async (_input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    requests++;
    const { messages } = JSON.parse(String(init?.body)) as {
      messages: Array<{ role: string; content: string }>;
    };
    assert.deepEqual(messages, [
      { role: "system", content: PROMPTS.read },
      { role: "user", content: source },
    ]);
    const preservationClause = messages[0]!.content.match(
      /Preserve VERBATIM with line numbers:[\s\S]*?every ([A-Z-]+(?:\|[A-Z-]+)*) marker;/,
    );
    const markers = preservationClause?.[1]?.split("|") ?? [];
    const retainedLines = messages[1]!.content.split("\n").flatMap((line, index) =>
      markers.includes("TODO") && line.includes("// TODO:") ? [`${index + 1}: ${line}`] : [],
    );
    return Response.json({
      choices: [{ message: { content: ["Exports ledger rows.", ...retainedLines].join("\n") } }],
    });
  },
  { preconnect: fetch.preconnect },
);

const result = await summarizeIfLarge(source, {
  toolName: "ashlr__read",
  systemPrompt: PROMPTS.read,
  thresholdBytes: 1,
  endpointOverride: "http://127.0.0.1:1234/v1",
});

assert.equal(requests, 1);
assert.equal(result.wasCached, false);
assert.equal(result.summarized, true);
assert.equal(result.fellBack, false);
assert.deepEqual(result.text.split("\n").slice(0, 2), ["Exports ledger rows.", `3: ${todoLine}`]);
