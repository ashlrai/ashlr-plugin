import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";

test("every JSON example in docs/ashlr-pipe.md parses offline", async () => {
  const guide = await readFile(new URL("../docs/ashlr-pipe.md", import.meta.url), "utf8");
  let fence: { marker: string; language: string; line: number; body: string[] } | undefined;
  let examples = 0;

  for (const [index, line] of guide.split(/\r?\n/).entries()) {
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

    if (marker && marker[1].startsWith(fence.marker) && !marker[2].trim()) {
      if (fence.language === "json") {
        const location = `docs/ashlr-pipe.md:${fence.line}`;
        try {
          JSON.parse(fence.body.join("\n"));
        } catch (error) {
          throw new Error(`Invalid JSON in ${location}`, { cause: error });
        }
        examples++;
      }
      fence = undefined;
    } else {
      fence.body.push(line);
    }
  }

  if (fence) throw new Error(`Unclosed code fence in docs/ashlr-pipe.md:${fence.line}`);
  expect(examples, "Expected JSON examples in docs/ashlr-pipe.md").toBeGreaterThan(0);
});
