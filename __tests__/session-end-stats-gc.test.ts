/**
 * Behavior tests for hooks/session-end-stats-gc.ts, the SessionEnd hook that
 * drops the ending session's bucket from ~/.ashlr/stats.json and appends one
 * `session_end` line to ~/.ashlr/session-log.jsonl.
 *
 * The hook runs as a real subprocess WITHOUT ASHLR_STATS_SYNC, because that
 * is how Claude Code runs it: the drop goes through the debounced write path
 * and must still reach disk before the hook's process.exit(0).
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const HOOK = resolve(import.meta.dir, "..", "hooks", "session-end-stats-gc.ts");

let home: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "session-end-gc-"));
  mkdirSync(join(home, ".ashlr"), { recursive: true });
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

function bucket(calls: number, tokensSaved: number, startedAt: string) {
  return {
    startedAt,
    lastSavingAt: startedAt,
    calls,
    tokensSaved,
    byTool: { ashlr__read: { calls, tokensSaved } },
  };
}

const LIFETIME = {
  calls: 50,
  tokensSaved: 90_000,
  byTool: { ashlr__read: { calls: 50, tokensSaved: 90_000 } },
  byDay: {},
};

function seedStats(sessions: Record<string, unknown>): void {
  writeFileSync(
    join(home, ".ashlr", "stats.json"),
    JSON.stringify({ schemaVersion: 2, sessions, lifetime: LIFETIME }),
  );
}

function readStatsFile(): { sessions: Record<string, unknown>; lifetime: typeof LIFETIME } {
  return JSON.parse(readFileSync(join(home, ".ashlr", "stats.json"), "utf-8"));
}

function sessionLogLines(): Array<Record<string, unknown>> {
  const p = join(home, ".ashlr", "session-log.jsonl");
  if (!existsSync(p)) return [];
  return readFileSync(p, "utf-8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
}

function runHook(sessionId: string, stdin = '{"hook_event_name":"SessionEnd"}') {
  const env: Record<string, string> = {
    HOME: home,
    USERPROFILE: home,
    PATH: process.env.PATH ?? "",
    CLAUDE_SESSION_ID: sessionId,
    // No telemetry or cloud traffic from a test run.
    ASHLR_TELEMETRY: "off",
  };
  if (process.env.TMPDIR) env.TMPDIR = process.env.TMPDIR;
  const res = Bun.spawnSync({
    cmd: [process.execPath, HOOK],
    env,
    stdin: new TextEncoder().encode(stdin),
    stdout: "pipe",
    stderr: "pipe",
    timeout: 15_000,
  });
  return { code: res.exitCode, stdout: res.stdout.toString(), stderr: res.stderr.toString() };
}

describe("session-end-stats-gc hook", () => {
  test("drops only the ending session's bucket, keeps lifetime, logs the totals", () => {
    seedStats({
      "sess-ending": bucket(7, 1234, "2026-12-15T10:00:00.000Z"),
      "sess-other": bucket(2, 99, "2026-12-15T11:00:00.000Z"),
    });

    const res = runHook("sess-ending");
    expect(res.code).toBe(0);
    expect(res.stdout).toBe("");

    const stats = readStatsFile();
    expect(stats.sessions["sess-ending"]).toBeUndefined();
    expect(stats.sessions["sess-other"]).toMatchObject({ calls: 2, tokensSaved: 99 });
    expect(stats.lifetime.calls).toBe(LIFETIME.calls);
    expect(stats.lifetime.tokensSaved).toBe(LIFETIME.tokensSaved);

    const lines = sessionLogLines();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      event: "session_end",
      tool: "ashlr__session",
      agent: "claude-code",
      session: "sess-ending",
      calls: 7,
      tokens_saved: 1234,
      started_at: "2026-12-15T10:00:00.000Z",
    });
    expect(Number.isNaN(Date.parse(String(lines[0]!.ts)))).toBe(false);
  });

  test("a session with no bucket changes nothing and logs nothing", () => {
    seedStats({ "sess-other": bucket(2, 99, "2026-12-15T11:00:00.000Z") });
    const before = readStatsFile();

    const res = runHook("sess-never-recorded");
    expect(res.code).toBe(0);
    expect(readStatsFile().sessions).toEqual(before.sessions);
    expect(readStatsFile().lifetime.tokensSaved).toBe(LIFETIME.tokensSaved);
    expect(sessionLogLines()).toHaveLength(0);
  });

  test("appends to an existing session log instead of replacing it", () => {
    const prior = JSON.stringify({ event: "earlier", session: "old" });
    writeFileSync(join(home, ".ashlr", "session-log.jsonl"), prior + "\n");
    seedStats({ s1: bucket(1, 10, "2026-12-15T09:00:00.000Z") });

    expect(runHook("s1").code).toBe(0);
    const lines = sessionLogLines();
    expect(lines).toHaveLength(2);
    expect(lines[0]).toEqual({ event: "earlier", session: "old" });
    expect(lines[1]).toMatchObject({ event: "session_end", session: "s1" });
  });

  test("prunes session-history files idle for over a week and keeps recent ones", () => {
    const dir = join(home, ".ashlr", "session-history");
    mkdirSync(dir, { recursive: true });
    const stale = join(dir, "finished-long-ago.jsonl");
    const recent = join(dir, "still-live.jsonl");
    writeFileSync(stale, "{}\n");
    writeFileSync(recent, "{}\n");
    const eightDaysAgo = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
    utimesSync(stale, eightDaysAgo, eightDaysAgo);

    expect(runHook("sess-any").code).toBe(0);
    expect(existsSync(stale)).toBe(false);
    expect(existsSync(recent)).toBe(true);
  });

  test("exits 0 with no stats file, empty stdin, or garbage stdin", () => {
    expect(runHook("fresh", "").code).toBe(0);
    expect(runHook("fresh", "not json {").code).toBe(0);
    expect(sessionLogLines()).toHaveLength(0);
  });

  test("exits 0 and keeps the session log clean when stats.json is corrupt", () => {
    writeFileSync(join(home, ".ashlr", "stats.json"), "{ this is not json");
    const res = runHook("sess-x");
    expect(res.code).toBe(0);
    expect(sessionLogLines()).toHaveLength(0);
  });
});
