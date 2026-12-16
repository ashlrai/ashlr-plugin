import assert from "node:assert/strict";
import { PROMPTS, summarizeIfLarge } from "../../servers/_summarize";

const warning = "  // WARNING: the first measurement after calibration may drift.";
const source = [
  "export function sampleSensor() {",
  "  calibrate();",
  warning,
  "  return readMeasurement();",
  "}",
].join("\n");

const preservationClause =
  /Preserve VERBATIM with line numbers:\s*(?:[^;]*;\s*)?every (?:[A-Z-]+\|)*WARNING(?:\|[A-Z-]+)* marker;/;
type Message = { role: string; content: string };
const requests: Array<{ url: string; messages: Message[] }> = [];
const endpoint = "http://127.0.0.1:1234/v1";

globalThis.fetch = Object.assign(
  async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const { messages } = JSON.parse(String(init?.body)) as { messages: Message[] };
    requests.push({ url: String(input), messages });
    // The stub preserves markers only when the delivered prompt requires it.
    const kept = preservationClause.test(messages[0].content)
      ? messages[1].content.split("\n").flatMap((line, index) =>
          /^\s*\/\/ WARNING:/.test(line) ? [`${index + 1}: ${line}`] : [],
        )
      : [];
    return Response.json({
      choices: [{ message: { content: ["Samples the sensor.", ...kept].join("\n") } }],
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
assert.deepEqual(fresh.text.split("\n").slice(0, 2), ["Samples the sensor.", `3: ${warning}`]);

const cached = await summarizeIfLarge(source, options);
assert.deepEqual(cached, { ...fresh, wasCached: true });
assert.equal(requests.length, 1);
