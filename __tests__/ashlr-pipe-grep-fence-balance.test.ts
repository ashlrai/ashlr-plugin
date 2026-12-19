import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";

type Fence = {
  marker: string;
  language: string;
  line: number;
  body: string[];
  closed: boolean;
};

function scanFences(source: string): Fence[] {
  const fences: Fence[] = [];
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
          closed: false,
        };
      }
      continue;
    }

    const closesFence = marker
      && marker[1][0] === fence.marker[0]
      && marker[1].length >= fence.marker.length
      && !marker[2].trim();
    if (closesFence) {
      fence.closed = true;
      fences.push(fence);
      fence = null;
    } else {
      fence.body.push(line);
    }
  }

  if (fence) fences.push(fence);
  return fences;
}

function grepJsonFences(source: string): Fence[] {
  return scanFences(source).filter((fence) =>
    fence.language === "json" && fence.body.join("\n").includes("ctx.grep("),
  );
}

test("the offline ctx.grep fence scan reports an unclosed JSON example", () => {
  const source = [
    "before",
    "```json",
    '{"expr":"return await ctx.grep({ pattern: \'TODO\', cwd: \'my project\' });"}',
    "after",
  ].join("\n");

  expect(grepJsonFences(source)).toEqual([
    expect.objectContaining({ line: 2, closed: false }),
  ]);
});

test("every ctx.grep JSON example in docs/ashlr-pipe.md has a matching closing fence and parses offline", async () => {
  const guide = await readFile(new URL("../docs/ashlr-pipe.md", import.meta.url), "utf8");
  const fences = grepJsonFences(guide);

  expect(fences.length, "Expected ctx.grep JSON examples in docs/ashlr-pipe.md").toBeGreaterThan(0);

  for (const fence of fences) {
    expect(
      fence.closed,
      `Unclosed ctx.grep code fence in docs/ashlr-pipe.md:${fence.line}`,
    ).toBe(true);

    try {
      JSON.parse(fence.body.join("\n"));
    } catch (error) {
      throw new Error(
        `Invalid ctx.grep JSON example in docs/ashlr-pipe.md:${fence.line}`,
        { cause: error },
      );
    }
  }
});
