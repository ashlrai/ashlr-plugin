/**
 * Behavior tests for hooks/stop-accounting.ts, the Stop hook (Claude Code and
 * Codex) that appends one `stop` line with the session's totals to
 * ~/.ashlr/session-log.jsonl. track2-hooks.test.ts covers the pure
 * isAlreadyRecorded helper; these run the real hook as a subprocess.
 */

import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const REPO = resolve(import.meta.dir, "..");
const HOOK = join(REPO, "hooks", "stop-accounting.ts");

let home: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "stop-accounting-"));
  mkdirSync(join(home, ".ashlr"), { recursive: true });
  writeFileSync(
    join(home, ".ashlr", "stats.json"),
    JSON.stringify({
      schemaVersion: 2,
      sessions: {
        "sess-a": {
          startedAt: "2026-12-15T10:00:00.000Z",
          lastSavingAt: "2026-12-15T10:05:00.000Z",
          calls: 5,
          tokensSaved: 800,
          byTool: {
            ashlr__read: { calls: 3, tokensSaved: 600 },
            ashlr__grep: { calls: 2, tokensSaved: 200 },
          },
        },
      },
      lifetime: { calls: 5, tokensSaved: 800, byTool: {}, byDay: {} },
    }),
  );
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

function runHook(opts: { stdin?: string; env?: Record<string, string>; hook?: string } = {}) {
  const env: Record<string, string> = {
    HOME: home,
    USERPROFILE: home,
    PATH: process.env.PATH ?? "",
    ...opts.env,
  };
  if (process.env.TMPDIR) env.TMPDIR = process.env.TMPDIR;
  const res = Bun.spawnSync({
    cmd: [process.execPath, opts.hook ?? HOOK],
    env,
    stdin: new TextEncoder().encode(opts.stdin ?? ""),
    stdout: "pipe",
    stderr: "pipe",
    timeout: 15_000,
  });
  return { code: res.exitCode, stdout: res.stdout.toString() };
}

function logLines(): Array<Record<string, unknown>> {
  const p = join(home, ".ashlr", "session-log.jsonl");
  if (!existsSync(p)) return [];
  return readFileSync(p, "utf-8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
}

describe("stop-accounting hook", () => {
  test("logs the payload session's totals and top tool, silently", () => {
    const res = runHook({ stdin: JSON.stringify({ session_id: "sess-a" }) });
    expect(res.code).toBe(0);
    expect(res.stdout).toBe("");
    const lines = logLines();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      event: "stop",
      session: "sess-a",
      tokens_saved: 800,
      calls: 5,
      top_tool: "ashlr__read",
    });
  });

  test("payload session_id wins over CLAUDE_SESSION_ID", () => {
    runHook({ stdin: JSON.stringify({ session_id: "sess-a" }), env: { CLAUDE_SESSION_ID: "sess-env" } });
    expect(logLines()[0]).toMatchObject({ session: "sess-a", tokens_saved: 800 });
  });

  test("falls back to CLAUDE_SESSION_ID when the payload has no session_id", () => {
    runHook({ stdin: "{}", env: { CLAUDE_SESSION_ID: "sess-a" } });
    expect(logLines()[0]).toMatchObject({ session: "sess-a", calls: 5 });
  });

  test("an unknown session logs zero totals instead of failing", () => {
    expect(runHook({ stdin: JSON.stringify({ session_id: "sess-none" }) }).code).toBe(0);
    expect(logLines()[0]).toMatchObject({ session: "sess-none", tokens_saved: 0, calls: 0, top_tool: null });
  });

  test("Stop fires every turn but logs once per session per minute", () => {
    const stdin = JSON.stringify({ session_id: "sess-a" });
    runHook({ stdin });
    runHook({ stdin });
    runHook({ stdin });
    expect(logLines()).toHaveLength(1);
    runHook({ stdin: JSON.stringify({ session_id: "sess-b" }) });
    expect(logLines().map((l) => l.session)).toEqual(["sess-a", "sess-b"]);
  });

  test("dedupes against the tail of a multi-megabyte log without rewriting it", () => {
    const p = join(home, ".ashlr", "session-log.jsonl");
    const row = JSON.stringify({ ts: "2026-12-15T10:00:00.000Z", event: "tool_call", session: "other", pad: "x".repeat(180) });
    const filler = (row + "\n").repeat(12_000);
    const recent = JSON.stringify({ ts: new Date().toISOString(), event: "stop", session: "sess-a" });
    writeFileSync(p, filler + recent + "\n");
    const before = readFileSync(p, "utf-8");
    expect(before.length).toBeGreaterThan(2_000_000);

    // Already recorded in the last 3 lines: nothing is appended.
    expect(runHook({ stdin: JSON.stringify({ session_id: "sess-a" }) }).code).toBe(0);
    expect(readFileSync(p, "utf-8")).toBe(before);

    // A different session appends exactly one line after the existing bytes.
    expect(runHook({ stdin: JSON.stringify({ session_id: "sess-b" }) }).code).toBe(0);
    const after = readFileSync(p, "utf-8");
    expect(after.startsWith(before)).toBe(true);
    expect(JSON.parse(after.slice(before.length))).toMatchObject({ event: "stop", session: "sess-b" });
  });

  test("ASHLR_SESSION_LOG=0 writes nothing", () => {
    const res = runHook({ stdin: JSON.stringify({ session_id: "sess-a" }), env: { ASHLR_SESSION_LOG: "0" } });
    expect(res.code).toBe(0);
    expect(logLines()).toHaveLength(0);
  });

  test("exits 0 with garbage stdin or a corrupt stats file", () => {
    writeFileSync(join(home, ".ashlr", "stats.json"), "{ nope");
    const res = runHook({ stdin: "not json", env: { CLAUDE_SESSION_ID: "sess-a" } });
    expect(res.code).toBe(0);
    expect(res.stdout).toBe("");
    expect(logLines()[0]).toMatchObject({ session: "sess-a", tokens_saved: 0 });
  });
});

// Regression: totals came from a dynamic import whose path was built from
// CLAUDE_PLUGIN_ROOT (Codex sets CODEX_PLUGIN_ROOT instead) or from
// import.meta.url with "file://" stripped, which keeps %20 escapes. Any
// install path with a space logged zero totals for every Stop.
describe("stop-accounting hook · install path with a space, no CLAUDE_PLUGIN_ROOT", () => {
  const parent = mkdtempSync(join(tmpdir(), "stop-accounting-copy-"));
  const root = join(parent, "plugin root");
  afterAll(() => rmSync(parent, { recursive: true, force: true }));

  test("still logs the real totals", () => {
    mkdirSync(root, { recursive: true });
    cpSync(join(REPO, "hooks"), join(root, "hooks"), { recursive: true });
    cpSync(join(REPO, "servers"), join(root, "servers"), { recursive: true });
    cpSync(join(REPO, "package.json"), join(root, "package.json"));
    symlinkSync(join(REPO, "node_modules"), join(root, "node_modules"), "junction");

    const res = runHook({ hook: join(root, "hooks", "stop-accounting.ts"), stdin: JSON.stringify({ session_id: "sess-a" }) });
    expect(res.code).toBe(0);
    expect(logLines()[0]).toMatchObject({ session: "sess-a", tokens_saved: 800, calls: 5, top_tool: "ashlr__read" });
  });
});
