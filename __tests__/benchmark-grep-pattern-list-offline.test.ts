import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import { GREP_PATTERNS } from "../scripts/run-benchmark";

const RUNNER_SOURCE = readFileSync(new URL("../scripts/run-benchmark.ts", import.meta.url), "utf8");
const EXPECTED_PATTERNS = ["function ", "import ", "TODO", "class ", "interface "] as const;

function readDeclaredPatternList(): string[] {
  const match = RUNNER_SOURCE.match(/export const GREP_PATTERNS = (\[[^\n]+\]) as const;/);
  expect(match).not.toBeNull();
  return JSON.parse(match![1]!);
}

describe("scripts/run-benchmark.ts grep pattern list", () => {
  test("declares the five offline grep patterns once, including TODO", () => {
    const declaredPatterns = readDeclaredPatternList();

    expect(declaredPatterns).toEqual([...EXPECTED_PATTERNS]);
    expect(declaredPatterns).toHaveLength(5);
    expect(new Set(declaredPatterns).size).toBe(5);
    expect(declaredPatterns).toContain("TODO");
    expect(declaredPatterns.filter((pattern) => pattern === "TODO")).toHaveLength(1);
  });

  test("exports the same five grep patterns for the benchmark runner", () => {
    expect(readDeclaredPatternList()).toEqual([...GREP_PATTERNS]);
  });
});
