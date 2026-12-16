import { expect, test } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";

// `ashlr-plugin tools` lists from servers/_tool-catalog.json (same as the
// stdio router). Importing _router-handlers loads every handler module, which
// cost ~60ms per run; output is identical (see cli-json-schema/pipe-opt-in).
test("cli tools command does not eagerly import every handler module", () => {
  const src = readFileSync(join(import.meta.dir, "..", "scripts", "cli.ts"), "utf8");
  expect(src).not.toContain("_router-handlers");
  expect(src).toContain("registerLazyTools");
});

// _tool-base is imported by every handler module and by `ashlr-plugin tools`.
// A top-level import of the MCP SDK (~100 ms of module eval, mostly zod
// schemas) taxed all of those callers; the SDK is needed only inside
// runStandalone, which loads it dynamically.
test("_tool-base keeps the MCP SDK out of its top-level imports", () => {
  const src = readFileSync(join(import.meta.dir, "..", "servers", "_tool-base.ts"), "utf8");
  expect(src).not.toMatch(/^import[^;]*@modelcontextprotocol/m);
  expect(src).toContain('import("@modelcontextprotocol/sdk/server/index.js")');
});
