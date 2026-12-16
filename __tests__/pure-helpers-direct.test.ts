/**
 * Direct unit tests for small pure helpers that were only exercised
 * indirectly (or not at all): levenshtein, fuzzyTopLines, isPathRefusal,
 * rgTextArgs, stripFleetEnvelope.
 */

import { describe, expect, test } from "bun:test";

import { isPathRefusal } from "../servers/_cwd-clamp";
import { fuzzyTopLines, levenshtein } from "../servers/_edit-match";
import { stripFleetEnvelope } from "../servers/_fleet-source";
import { rgTextArgs } from "../servers/_rg-text";

describe("levenshtein", () => {
  test("identical strings are distance 0", () => {
    expect(levenshtein("abc", "abc")).toBe(0);
    expect(levenshtein("", "")).toBe(0);
  });

  test("empty side returns the other length, capped at maxDist", () => {
    expect(levenshtein("", "abcd")).toBe(4);
    expect(levenshtein("abcd", "")).toBe(4);
    expect(levenshtein("", "abcd", 2)).toBe(2);
    expect(levenshtein("abcd", "", 2)).toBe(2);
  });

  test("classic edit distances", () => {
    expect(levenshtein("kitten", "sitting")).toBe(3);
    expect(levenshtein("flaw", "lawn")).toBe(2);
    expect(levenshtein("a", "b")).toBe(1);
    expect(levenshtein("kitten", "sitting", 2)).toBe(2);
  });

  test("is symmetric", () => {
    expect(levenshtein("saturday", "sunday")).toBe(levenshtein("sunday", "saturday"));
  });

  test("only the first 200 chars are compared", () => {
    const base = "x".repeat(200);
    expect(levenshtein(base + "AAAA", base + "BBBB")).toBe(0);
  });
});

describe("fuzzyTopLines", () => {
  test("returns at most 3 lines, best similarity first", () => {
    const content = ["const a = 1;", "const b = 2;", "function foo() {}", "function fooo() {}", "other"].join("\n");
    const top = fuzzyTopLines("function foo() {}", content);
    expect(top).toHaveLength(3);
    expect(top[0]).toEqual({ lineNo: 3, text: "function foo() {}", sim: 1 });
    expect(top[0]!.sim).toBeGreaterThanOrEqual(top[1]!.sim);
    expect(top[1]!.sim).toBeGreaterThanOrEqual(top[2]!.sim);
  });

  test("skips blank lines and keeps 1-based line numbers of the original", () => {
    const top = fuzzyTopLines("beta", "\n\n   \n  beta  \n");
    expect(top).toHaveLength(1);
    expect(top[0]!.lineNo).toBe(4);
    expect(top[0]!.text).toBe("  beta  ");
    expect(top[0]!.sim).toBe(1);
  });

  test("uses only the first line of a multi-line search", () => {
    const top = fuzzyTopLines("alpha\nzzz", "alpha\nzzz");
    expect(top[0]!.lineNo).toBe(1);
    expect(top[0]!.sim).toBe(1);
  });

  test("empty content yields no candidates", () => {
    expect(fuzzyTopLines("anything", "")).toEqual([]);
  });

  test("a long unrelated line does not outrank a near match", () => {
    expect(fuzzyTopLines("target", "targeX\n" + "x".repeat(4000))[0]?.lineNo).toBe(1);
  });
});

describe("isPathRefusal", () => {
  test("matches the clampToCwd refusal prefix", () => {
    expect(isPathRefusal("ashlr__read: refused path outside working directory: /etc/passwd")).toBe(true);
    expect(isPathRefusal("ashlr__multi_edit: refused path outside working directory: ../x")).toBe(true);
  });

  test("anchored at the start of the text", () => {
    expect(isPathRefusal("note: ashlr__read: refused path outside working directory: /x")).toBe(false);
  });

  test("rejects other text and non-strings", () => {
    expect(isPathRefusal("")).toBe(false);
    expect(isPathRefusal("file not found")).toBe(false);
    expect(isPathRefusal("tool: refused path outside working directory: /x")).toBe(false);
    expect(isPathRefusal(undefined)).toBe(false);
    expect(isPathRefusal(null)).toBe(false);
    expect(isPathRefusal(42)).toBe(false);
    expect(isPathRefusal({ text: "ashlr__read: refused path outside working directory: /x" })).toBe(false);
  });
});

describe("rgTextArgs", () => {
  test("ends with `--`, pattern, root so a dash-leading pattern is not a flag", () => {
    const args = rgTextArgs("-foo", "/repo");
    expect(args.slice(-3)).toEqual(["--", "-foo", "/repo"]);
  });

  test("requests compact, uncolored, forward-slash output", () => {
    const args = rgTextArgs("x", "/r");
    expect(args).toContain("-n");
    expect(args).toContain("--no-heading");
    expect(args[args.indexOf("--color") + 1]).toBe("never");
    expect(args[args.indexOf("--path-separator") + 1]).toBe("/");
  });

  test("caps line width with a preview", () => {
    const args = rgTextArgs("x", "/r");
    expect(args[args.indexOf("--max-columns") + 1]).toBe("300");
    expect(args).toContain("--max-columns-preview");
  });

  test("pattern and root pass through unmodified (spaces, globs)", () => {
    const args = rgTextArgs("a b*", "/my dir/x");
    expect(args).toContain("a b*");
    expect(args[args.length - 1]).toBe("/my dir/x");
  });
});

describe("stripFleetEnvelope", () => {
  test("removes schema_version from a plain object, in place", () => {
    const v: Record<string, unknown> = { schema_version: 1, lane: "x" };
    stripFleetEnvelope(v);
    expect(v).toEqual({ lane: "x" });
  });

  test("leaves objects without schema_version alone", () => {
    const v = { a: 1 };
    stripFleetEnvelope(v);
    expect(v).toEqual({ a: 1 });
  });

  test("ignores arrays and non-objects without throwing", () => {
    const arr: unknown[] = [1, 2];
    (arr as unknown as Record<string, unknown>).schema_version = 1;
    stripFleetEnvelope(arr);
    expect((arr as unknown as Record<string, unknown>).schema_version).toBe(1);
    for (const v of [null, undefined, "s", 3, true]) {
      expect(() => stripFleetEnvelope(v)).not.toThrow();
    }
  });
});
