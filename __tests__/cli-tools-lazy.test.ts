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

// runStandalone speaks MCP over stdio itself. The SDK (~100 ms of module eval,
// mostly zod schemas and ajv) was most of the router's cold start, so nothing
// in _tool-base may import it, statically or dynamically.
test("_tool-base does not load the MCP SDK", () => {
  const src = readFileSync(join(import.meta.dir, "..", "servers", "_tool-base.ts"), "utf8");
  expect(src).not.toContain("@modelcontextprotocol");
});
