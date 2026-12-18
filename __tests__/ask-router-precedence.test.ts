/**
 * Behavior tests for servers/_ask-router.ts — routeQuestion decides which
 * ashlr tool serves every ashlr__ask call.
 *
 * ask-router-contract.test.ts pins the happy-path route table; this file pins
 * the precedence and edge rules the contract documents but never exercised:
 *
 *   - glob patterns beat read verbs ("read star-star-slash-star.ts" → glob)
 *   - a read verb without a path token falls through to orient
 *   - grep verbs are anchored at the start of the question — a mid-sentence
 *     "grep" does not route to ashlr__grep
 *   - structural questions beat tree verbs ("explain the structure" → orient)
 *   - a tree verb is suppressed when the question also carries a path token
 *   - path extraction covers every documented shape: ~/, ./, dot-directories
 *     (.config/, .ashlr/), dotfiles, parent segments and plain word.ext
 *   - every decision carries a non-empty reason
 */

import { describe, expect, test } from "bun:test";
import { routeQuestion, type RoutedTool } from "../servers/_ask-router";

function tool(q: string): RoutedTool {
  return routeQuestion(q).tool;
}

describe("routeQuestion precedence", () => {
  const globBeatsVerb: Array<[string, RoutedTool]> = [
    ["read **/*.ts", "ashlr__glob"],
    ["show me src/**/*.test.ts", "ashlr__glob"],
    ["where is *.config.json", "ashlr__glob"],
  ];
  test.each(globBeatsVerb)("a glob pattern beats any verb: %j → %s", (q, t) => {
    expect(tool(q)).toBe(t);
  });

  test("a read verb without a path token falls through to orient", () => {
    // "read" alone is not enough — there is nothing for ashlr__read to open.
    expect(tool("read the code")).toBe("ashlr__orient");
    expect(tool("what's in the code")).toBe("ashlr__orient");
  });

  test.each([
    "please grep for handleRequest",
    "now search for the token",
    "can you find where x lives",
  ])("a mid-sentence search verb does not route to grep: %j", (q) => {
    // GREP verbs are anchored at the start of the question for precision.
    expect(tool(q)).not.toBe("ashlr__grep");
  });

  test("structural questions beat tree verbs", () => {
    // "explain" is structural; "structure" alone would be a tree signal.
    expect(tool("explain the structure of auth")).toBe("ashlr__orient");
  });

  test("a tree verb is suppressed when the question carries a path token", () => {
    // Rule 5 requires NO path token — "layout of <path>" is not a listing.
    expect(tool("show the layout of servers/_stats.ts")).toBe("ashlr__orient");
  });

  test("bare listing questions still reach the tree tool", () => {
    expect(tool("list the servers/ directory")).toBe("ashlr__tree");
    expect(tool("show the src/ tree")).toBe("ashlr__tree");
    expect(tool("show the repo structure")).toBe("ashlr__tree");
  });

  test("grep routes extract a keyword, not the verb", () => {
    const d = routeQuestion("where is config.json defined");
    expect(d.tool).toBe("ashlr__grep");
    expect(d.extracted).toBeTruthy();
    expect(d.extracted).not.toBe("where");
  });
});

describe("routeQuestion path extraction", () => {
  test.each([
    ["read ~/stats.json", "~/stats.json"],
    ["read ~/.ashlr/stats.json", "~/.ashlr/stats.json"],
    ["read ./.config/settings.json", "./.config/settings.json"],
    ["read /abs/path/.hidden/file.ts", "/abs/path/.hidden/file.ts"],
    ["read .env", ".env"],
    ["what's in .github/workflows/ci.yml", ".github/workflows/ci.yml"],
    ["read ../outside/file.ts", "../outside/file.ts"],
    ["what's in servers/_stats.ts", "servers/_stats.ts"],
  ])("%j extracts %j", (q, extracted) => {
    const d = routeQuestion(q);
    expect(d.tool).toBe("ashlr__read");
    expect(d.extracted).toBe(extracted);
  });
});

describe("routeQuestion decision shape", () => {
  test.each([
    "",
    "   ",
    "read the code",
    "find src/**/*.test.ts",
    "where is config.json defined",
    "explain how retries work",
  ])("always carries a non-empty reason: %j", (q) => {
    const d = routeQuestion(q);
    expect(d.reason.length).toBeGreaterThan(0);
    expect(d.tool.startsWith("ashlr__")).toBe(true);
  });
});
