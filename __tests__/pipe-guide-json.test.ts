import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";

type Fence = {
  marker: string;
  language: string;
  line: number;
  body: string[];
};

function scanFences(source: string): { closed: Fence[]; unclosed: Fence | null } {
  const closed: Fence[] = [];
  let fence: Fence | null = null;

  for (const [index, line] of source.split(/\r?\n/).entries()) {
    const marker = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (!fence) {
      if (marker) {
        fence = {
          marker: marker[1],
          language: marker[2].trim().split(/\s+/)[0].toLowerCase(),
          line: index + 1,
          body: [],
        };
      }
      continue;
    }

    const closesFence = marker
      && marker[1][0] === fence.marker[0]
      && marker[1].length >= fence.marker.length
      && !marker[2].trim();
    if (closesFence) {
      closed.push(fence);
      fence = null;
    } else {
      fence.body.push(line);
    }
  }

  return { closed, unclosed: fence };
}

test("the offline fence scan reports an unmatched fenced code block", () => {
  const { unclosed } = scanFences([
    "before",
    "```json",
    '{"expr":"return 1;"}',
    "after",
  ].join("\n"));

  expect(unclosed?.line).toBe(2);
});

test("every JSON example in docs/ashlr-pipe.md parses offline and fenced code blocks are balanced", async () => {
  const guide = await readFile(new URL("../docs/ashlr-pipe.md", import.meta.url), "utf8");
  const { closed, unclosed } = scanFences(guide);
  if (unclosed) throw new Error(`Unclosed code fence in docs/ashlr-pipe.md:${unclosed.line}`);

  let examples = 0;
  for (const fence of closed) {
    if (fence.language !== "json") continue;
    const location = `docs/ashlr-pipe.md:${fence.line}`;
    try {
      JSON.parse(fence.body.join("\n"));
    } catch (error) {
      throw new Error(`Invalid JSON in ${location}`, { cause: error });
    }
    examples++;
  }

  expect(examples, "Expected JSON examples in docs/ashlr-pipe.md").toBeGreaterThan(0);
});
