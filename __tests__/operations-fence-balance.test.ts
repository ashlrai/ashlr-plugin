import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { scanFences } from "./_markdown-fences.ts";

test("every fenced code block in docs/operations.md has a matching closing fence offline", async () => {
  const document = await readFile(new URL("../docs/operations.md", import.meta.url), "utf8");
  const { closed, unclosed } = scanFences(document);

  if (unclosed) throw new Error(`Unclosed code fence in docs/operations.md:${unclosed.line}`);
  expect(closed.length, "Expected code blocks in docs/operations.md").toBeGreaterThan(0);
});

test("indented backtick and tilde fences accept matching or longer closing fences", () => {
  const { closed, unclosed } = scanFences([
    "   ```sql",
    "   SELECT 1;",
    "   ```",
    "~~~~sh",
    "~~~",
    "```",
    "~~~~~  ",
    "```inline code```",
  ].join("\r\n"));

  expect(unclosed).toBeNull();
  expect(closed.map((fence) => fence.line)).toEqual([1, 4]);
});

test("shorter, different, and annotated markers cannot close a fence", () => {
  for (const invalidCloser of ["```", "~~~~", "````sh"]) {
    const { unclosed } = scanFences([
      "Before",
      "   ````bash",
      "   example",
      invalidCloser,
    ].join("\n"));

    expect(unclosed?.line, `Invalid closing marker: ${invalidCloser}`).toBe(2);
  }
});
