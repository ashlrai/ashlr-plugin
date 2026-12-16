/**
 * The stats debounce timer coalesces writes in the long-lived MCP server. In
 * a hook or CLI process it must not hold the process open: every SessionStart
 * and Stop hook used to idle for the full 250 ms debounce after its last
 * stats write. The pending state is written by the exit handlers instead.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { spawnSync } from "child_process";
import { mkdtempSync, readFileSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join, resolve } from "path";

const STATS_MODULE = resolve(import.meta.dir, "..", "servers", "_stats.ts");

let home = "";
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "ashlr-stats-exit-"));
});
afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

test("a short-lived process exits without waiting out the debounce, and its stats still land", () => {
  const lagFile = join(home, "lag.txt");
  const script = `
    const stats = await import(${JSON.stringify(STATS_MODULE)});
    await stats.initSessionBucket("exit-flush-session");
    await stats.recordSaving(4000, 400, "ashlr__read");
    const done = performance.now();
    process.on("exit", () => {
      require("fs").writeFileSync(${JSON.stringify(lagFile)}, String(performance.now() - done));
    });
  `;
  const env: Record<string, string | undefined> = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    CLAUDE_SESSION_ID: "exit-flush-session",
  };
  for (const k of ["ASHLR_HOME_OVERRIDE", "ASHLR_STATS_SYNC", "ASHLR_STATS_BACKEND", "ASHLR_SESSION_ID"]) delete env[k];
  const run = spawnSync("bun", ["-e", script], { env, encoding: "utf-8" });
  expect(run.status).toBe(0);

  // Nothing but the debounce timer was pending, so the gap between the last
  // statement and exit is the time the timer held the process (250 ms before).
  expect(Number(readFileSync(lagFile, "utf-8"))).toBeLessThan(200);

  const onDisk = JSON.parse(readFileSync(join(home, ".ashlr", "stats.json"), "utf-8")) as {
    sessions: Record<string, { calls: number; tokensSaved: number }>;
    lifetime: { calls: number };
  };
  expect(onDisk.sessions["exit-flush-session"]?.calls).toBe(1);
  expect(onDisk.sessions["exit-flush-session"]?.tokensSaved).toBeGreaterThan(0);
  expect(onDisk.lifetime.calls).toBe(1);
});
