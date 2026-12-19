/**
 * Behavior contract for summarizeEdit: the compact reply every ashlr__edit
 * caller sees. Tiny or exact edits collapse to the header; ambiguous matches
 * echo what was removed and added so the caller can tell what changed.
 */
import { describe, expect, test } from "bun:test";
import { summarizeEdit } from "../servers/_edit-summary";

const BIG = "x".repeat(100);

describe("summarizeEdit", () => {
  test("tiny edits collapse to the one-line header", () => {
    expect(summarizeEdit("a.ts", "foo", "bar", 1, true)).toBe("[ashlr__edit] a.ts  ·  1 of 1 hunks applied");
  });

  test("strict reports '1 of N', replace-all reports 'N of N'", () => {
    expect(summarizeEdit("a.ts", "a", "b", 3, true)).toContain("1 of 3 hunks applied");
    expect(summarizeEdit("a.ts", "a", "b", 3, false)).toContain("3 of 3 hunks applied");
  });

  test("a larger edit adds removed/added lines with token estimates", () => {
    const out = summarizeEdit("a.ts", BIG, BIG + "y", 1, true).split("\n");
    expect(out).toHaveLength(3);
    expect(out[1]).toMatch(/^  - removed \(\d+ tok\):  x+…$/);
    expect(out[2]).toMatch(/^  \+ added   \(\d+ tok\):  x+y?…$/);
  });

  test("only the first line is echoed, cut at 72 chars with an ellipsis", () => {
    const out = summarizeEdit("a.ts", `first\n${BIG}`, `${BIG}\nsecond`, 1, true).split("\n");
    expect(out[1]).toEndWith("first…"); // ellipsis = more content than shown
    expect(out[2]).toEndWith("x".repeat(72) + "…");
    expect(out[2]).not.toContain("second");
  });

  test("collapseExactSingle collapses only an exact, unique match", () => {
    const opts = { collapseExactSingle: true };
    expect(summarizeEdit("a.ts", BIG, BIG, 1, true, opts).split("\n")).toHaveLength(1);
    expect(summarizeEdit("a.ts", BIG, BIG, 2, true, opts).split("\n")).toHaveLength(3);
    expect(summarizeEdit("a.ts", BIG, BIG, 1, false, opts).split("\n")).toHaveLength(3);
  });

  test("echo forces the detail lines even for a tiny edit", () => {
    expect(summarizeEdit("a.ts", "foo", "bar", 1, true, { echo: true }).split("\n")).toHaveLength(3);
    // echo wins over collapseExactSingle: a non-exact match must be shown.
    expect(summarizeEdit("a.ts", BIG, BIG, 1, true, { echo: true, collapseExactSingle: true }).split("\n")).toHaveLength(3);
  });
});
