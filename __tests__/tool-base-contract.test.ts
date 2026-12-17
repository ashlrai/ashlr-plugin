/**
 * tool-base-contract.test.ts — public contract of servers/_tool-base.ts.
 *
 * Every ashlr tool registers through this module and surfaces errors through
 * `toErrorResult`; grep and friends share one embedding-cache handle through
 * `getEmbeddingCache`. Pins: errors become `isError` text results with the
 * tool's prefix, the registry is last-write-wins, and the cache handle is a
 * process-wide singleton that honors ASHLR_CONTEXT_DB_DISABLE.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  __restoreRegistryForTests,
  __snapshotRegistryForTests,
  getEmbeddingCache,
  getTool,
  listTools,
  registerTool,
  toErrorResult,
  type ToolHandler,
} from "../servers/_tool-base";

const ok = (text: string): ToolHandler["handler"] => async () => ({ content: [{ type: "text", text }] });
const tool = (name: string, text: string): ToolHandler => ({
  name,
  description: "test tool",
  inputSchema: { type: "object", properties: {} },
  handler: ok(text),
});

let snapshot: ReturnType<typeof __snapshotRegistryForTests>;
const savedDisable = process.env.ASHLR_CONTEXT_DB_DISABLE;
beforeEach(() => { snapshot = __snapshotRegistryForTests(); });
afterEach(() => {
  __restoreRegistryForTests(snapshot);
  if (savedDisable === undefined) delete process.env.ASHLR_CONTEXT_DB_DISABLE;
  else process.env.ASHLR_CONTEXT_DB_DISABLE = savedDisable;
});

describe("toErrorResult", () => {
  test("prefixes the message of an Error and flags the result as an error", () => {
    expect(toErrorResult("ashlr__x error", new Error("boom"))).toEqual({
      content: [{ type: "text", text: "ashlr__x error: boom" }],
      isError: true,
    });
  });

  test("stringifies thrown non-Error values instead of printing [object Object] or crashing", () => {
    expect(toErrorResult("p", "plain string").content[0]!.text).toBe("p: plain string");
    expect(toErrorResult("p", 404).content[0]!.text).toBe("p: 404");
    expect(toErrorResult("p", undefined).isError).toBe(true);
  });
});

describe("tool registry", () => {
  test("registered tools are listed and retrievable by name", () => {
    registerTool(tool("ashlr__contract_a", "a"));
    expect(getTool("ashlr__contract_a")?.name).toBe("ashlr__contract_a");
    expect(listTools().some((t) => t.name === "ashlr__contract_a")).toBe(true);
    expect(getTool("ashlr__never_registered")).toBeUndefined();
  });

  test("re-registering a name replaces the handler without duplicating the listing", async () => {
    registerTool(tool("ashlr__contract_b", "first"));
    registerTool(tool("ashlr__contract_b", "second"));
    expect(listTools().filter((t) => t.name === "ashlr__contract_b")).toHaveLength(1);
    const res = await getTool("ashlr__contract_b")!.handler({}, { env: {} });
    expect(res.content[0]!.text).toBe("second");
  });
});

describe("getEmbeddingCache", () => {
  test("returns the same handle on every call (one SQLite handle per process)", () => {
    process.env.ASHLR_CONTEXT_DB_DISABLE = "1";
    expect(getEmbeddingCache()).toBe(getEmbeddingCache());
  });

  test("is usable as a no-op store when the context db is disabled", () => {
    process.env.ASHLR_CONTEXT_DB_DISABLE = "1";
    const db = getEmbeddingCache();
    expect(() => db.stats()).not.toThrow();
  });
});
