/**
 * scripts/mcp-entrypoint.ts runs the router in its own process instead of
 * spawning a second bun runtime that would only wait on it.
 *
 * A stub `bun` first on PATH records any spawn the entrypoint makes. The
 * entrypoint itself starts from process.execPath, so the stub only sees
 * `Bun.spawn(["bun", ...])` calls:
 *   - servers/_router.ts answers initialize and the stub never runs.
 *   - any other server script still gets the `bun run <script>` child.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawn } from "bun";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..");
const ENTRY = join(ROOT, "scripts", "mcp-entrypoint.ts");
const posix = process.platform === "win32" ? test.skip : test;

let dir: string;
let marker: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "ashlr-entry-inproc-"));
  marker = join(dir, "bun-spawned.txt");
  writeFileSync(
    join(dir, "bun"),
    `#!/bin/sh\nprintf '%s\\n' "$@" > "${marker}"\nexit 7\n`,
  );
  chmodSync(join(dir, "bun"), 0o755);
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

function env(): Record<string, string> {
  return {
    PATH: `${dir}${delimiter}${process.env.PATH ?? ""}`,
    HOME: dir,
    USERPROFILE: dir,
    ASHLR_MCP_HOST: "generic",
    ASHLR_CONTEXT_DB_DISABLE: "1",
    ASHLR_SESSION_LOG: "0",
  };
}

describe("scripts/mcp-entrypoint.ts", () => {
  posix("serves the router in-process without spawning bun", async () => {
    rmSync(marker, { force: true });
    const proc = spawn({
      cmd: [process.execPath, "run", ENTRY, "servers/_router.ts"],
      cwd: dir,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      env: env(),
    });
    proc.stdin.write(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t", version: "1" } },
      }) + "\n",
    );
    await proc.stdin.end();
    const [stdout, stderr, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    expect({ code, stderr }).toMatchObject({ code: 0 });
    expect(stderr).toContain("[ashlr-router] starting");
    const init = stdout.trim().split("\n").map((l) => JSON.parse(l)).find((m) => m.id === 1);
    expect(init?.result?.serverInfo?.name).toBe("ashlr-router");
    expect(existsSync(marker)).toBe(false);
  }, 20_000);

  posix("still spawns `bun run <script>` for any other server", async () => {
    rmSync(marker, { force: true });
    const proc = spawn({
      cmd: [process.execPath, "run", ENTRY, "servers/efficiency-server.ts", "extra"],
      cwd: dir,
      stdout: "pipe",
      stderr: "pipe",
      env: env(),
    });
    expect(await proc.exited).toBe(7);
    expect(readFileSync(marker, "utf8").split("\n").filter(Boolean)).toEqual([
      "run",
      "servers/efficiency-server.ts",
      "extra",
    ]);
  }, 20_000);
});
