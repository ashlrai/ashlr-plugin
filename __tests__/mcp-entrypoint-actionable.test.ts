import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const SCRIPT = resolve(import.meta.dir, "..", "scripts", "mcp-entrypoint.ts");

describe("mcp-entrypoint actionable errors", () => {
  test("missing server argument explains how to launch the router", () => {
    const result = spawnSync("bun", ["run", SCRIPT], {
      encoding: "utf8",
      env: { ...process.env },
    });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("ashlr: missing MCP server entrypoint");
    expect(result.stderr).toContain("What happened: mcp-entrypoint.ts was started without a server.ts argument.");
    expect(result.stderr).toContain("Why: The bootstrap only launches a specific MCP server script after dependency checks complete.");
    expect(result.stderr).toContain("Fix: Run: bun run ");
    expect(result.stderr).toContain("servers/_router.ts");
  });
});
