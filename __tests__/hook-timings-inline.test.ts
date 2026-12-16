/**
 * hook-timings-inline.test.ts — the single-line flush fast path.
 *
 * A hook records one timing line and flushes before it exits. That append
 * runs on the hook's own thread (zero lock wait) instead of starting a Web
 * Worker, which cost more CPU than the write itself. These tests stub out
 * Worker so they can see which path ran: the line must land on disk without
 * a worker, and a contended lock must still go to the worker (which may wait
 * for the lock without blocking the hook's safety timer).
 *
 * Each case runs in its own `bun -e` process so the module-level timing
 * queue and HOME never leak between test files.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawn } from "bun";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join, resolve } from "path";

const COMMON = resolve(import.meta.dir, "..", "hooks", "pretooluse-common.ts");

let home: string;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "ashlr-inline-timings-"));
  await mkdir(join(home, ".ashlr"), { recursive: true });
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true }).catch(() => {});
});

/**
 * Run a snippet that records one timing line and flushes, with Worker
 * replaced by a stub that counts constructions and reports every batch as
 * contended. Prints `{ workers, written }`, where `written` is whether the
 * ledger held the line right after flushHookTimings() resolved (before the
 * exit handler's last-chance sync write could run).
 */
async function runFlush(): Promise<{ workers: number; written: boolean }> {
  const code = `
    import { readFileSync } from "fs";
    import { join } from "path";
    let workers = 0;
    globalThis.Worker = class {
      constructor() { workers++; throw new Error("worker disabled in test"); }
    };
    const { flushHookTimings, recordHookTiming } = await import(${JSON.stringify(COMMON)});
    recordHookTiming({ hook: "inline-path", tool: "Read", durationMs: 3, outcome: "ok" });
    await flushHookTimings();
    let written = false;
    try {
      written = readFileSync(join(process.env.HOME, ".ashlr", "hook-timings.jsonl"), "utf8").includes("inline-path");
    } catch {}
    process.stdout.write(JSON.stringify({ workers, written }));
    process.exit(0);
  `;
  const child = spawn({
    cmd: ["bun", "-e", code],
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, HOME: home, ASHLR_HOOK_TIMINGS: "1" },
  });
  const out = await new Response(child.stdout).text();
  expect(await child.exited).toBe(0);
  return JSON.parse(out) as { workers: number; written: boolean };
}

describe("hook timing flush — inline fast path", () => {
  test("a single uncontended line is written without starting a worker", async () => {
    const result = await runFlush();
    expect(result).toEqual({ workers: 0, written: true });
    const raw = await readFile(join(home, ".ashlr", "hook-timings.jsonl"), "utf8");
    const rows = raw.trim().split("\n").map((line) => JSON.parse(line));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ hook: "inline-path", tool: "Read", durationMs: 3, outcome: "ok" });
  });

  test("a held ledger lock still falls back to the worker", async () => {
    const timingPath = join(home, ".ashlr", "hook-timings.jsonl");
    const lockPath = `${timingPath}.lock`;
    await mkdir(lockPath, { recursive: true, mode: 0o700 });
    // A fresh lock owned by a live pid (this test runner) is never reaped.
    await writeFile(join(lockPath, "owner.json"), JSON.stringify({
      token: "inline-test-owner",
      pid: process.pid,
      createdAt: new Date().toISOString(),
    }), { mode: 0o600 });

    const result = await runFlush();
    expect(result.workers).toBeGreaterThan(0);
    expect(result.written).toBe(false);
  });
});
