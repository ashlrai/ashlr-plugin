import { describe, expect, test } from "bun:test";
import { routeQuestion } from "../servers/_ask-router";

describe("routeQuestion contract", () => {
  test.each([
    ["find **/*.ts", "ashlr__glob"],
    ["read servers/_stats.ts", "ashlr__read"],
    ["show me ./package.json", "ashlr__read"],
    ["grep handleRequest", "ashlr__grep"],
    ["where is the session id resolved", "ashlr__grep"],
    ["explain how the router works", "ashlr__orient"],
    ["show the directory layout", "ashlr__tree"],
    ["", "ashlr__orient"],
    ["completely ambiguous words", "ashlr__orient"],
  ])("%j → %s", (q, tool) => {
    expect(routeQuestion(q).tool).toBe(tool as never);
  });

  test("glob beats grep verb; extracted value is the pattern", () => {
    const d = routeQuestion("find **/*.ts");
    expect(d.extracted).toBe("**/*.ts");
  });

  test("read decision extracts the path", () => {
    expect(routeQuestion("read servers/_stats.ts").extracted).toBe("servers/_stats.ts");
  });

  test("never throws and always supplies a reason", () => {
    for (const q of ["   ", "?", "***", "\n\n", "a".repeat(5000)]) {
      expect(routeQuestion(q).reason.length).toBeGreaterThan(0);
    }
  });
});
