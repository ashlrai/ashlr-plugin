/**
 * Hook timing records take the cheap path on the hook's own thread.
 *
 * Each hook process records one timing row and exits. Starting a Worker for
 * that row cost more CPU than most hooks spend on their real work, so an
 * uncontended append now happens in place (`appendOnly`). Anything slower
 * (a held lock, rotation, repair) is still deferred to the worker so the
 * hook's safety timeout keeps firing; hook-timings-bounded.test.ts covers
 * that side.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { rmSync } from "fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";

import {
  appendHookTimingBatch,
  HOOK_TIMING_FILE_MAX_BYTES,
} from "../hooks/_hook-timing-ledger";
import { flushHookTimings, recordHookTiming } from "../hooks/pretooluse-common";

let home: string;
let timingPath: string;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "ashlr-fast-timings-"));
  timingPath = join(home, ".ashlr", "hook-timings.jsonl");
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

const row = (hook: string) =>
  JSON.stringify({ ts: "2026-01-01T00:00:00.000Z", hook, tool: null, durationMs: 1, outcome: "ok" }) + "\n";

async function holdLock(): Promise<string> {
  const lockPath = `${timingPath}.lock`;
  await mkdir(lockPath, { recursive: true, mode: 0o700 });
  await writeFile(join(lockPath, "owner.json"), JSON.stringify({
    token: "held-by-test",
    pid: process.pid,
    createdAt: new Date().toISOString(),
  }), { mode: 0o600 });
  return lockPath;
}

/**
 * Count Worker constructions while `fn` runs. The timing batcher looks up the
 * global Worker at flush time, so swapping it here is enough.
 */
async function countWorkers(fn: () => Promise<void>): Promise<number> {
  const RealWorker = globalThis.Worker;
  let workers = 0;
  globalThis.Worker = class extends RealWorker {
    constructor(...args: ConstructorParameters<typeof Worker>) {
      workers++;
      super(...args);
    }
  } as typeof Worker;
  const savedHome = process.env.HOME;
  const savedKill = process.env.ASHLR_HOOK_TIMINGS;
  process.env.HOME = home;
  delete process.env.ASHLR_HOOK_TIMINGS;
  try {
    await fn();
  } finally {
    globalThis.Worker = RealWorker;
    process.env.HOME = savedHome;
    if (savedKill === undefined) delete process.env.ASHLR_HOOK_TIMINGS;
    else process.env.ASHLR_HOOK_TIMINGS = savedKill;
  }
  return workers;
}

describe("appendOnly ledger writes", () => {
  test("an uncontended append is written in place", async () => {
    expect(appendHookTimingBatch(timingPath, row("first"), { appendOnly: true })).toBe("written");
    expect(appendHookTimingBatch(timingPath, row("second"), { appendOnly: true })).toBe("written");
    expect(await readFile(timingPath, "utf8")).toBe(row("first") + row("second"));
  });

  test("a held lock is deferred at once instead of waited on", async () => {
    await holdLock();
    const started = Date.now();
    expect(appendHookTimingBatch(timingPath, row("held"), { appendOnly: true })).toBe("deferred");
    // The default wait is 500 ms; appendOnly must not sleep on the lock.
    expect(Date.now() - started).toBeLessThan(250);
    await expect(readFile(timingPath)).rejects.toThrow();
  });

  test("a full ledger is deferred untouched rather than rotated in place", async () => {
    await mkdir(join(home, ".ashlr"), { recursive: true });
    const full = Buffer.alloc(HOOK_TIMING_FILE_MAX_BYTES, "x");
    full[full.length - 1] = 0x0a;
    await writeFile(timingPath, full);

    expect(appendHookTimingBatch(timingPath, row("over"), { appendOnly: true })).toBe("deferred");

    const after = await readFile(timingPath);
    expect(after.length).toBe(HOOK_TIMING_FILE_MAX_BYTES);
    await expect(readFile(`${timingPath}.1`)).rejects.toThrow();
    await expect(readFile(`${timingPath}.lock/owner.json`)).rejects.toThrow();
  });
});

describe("hook process flush", () => {
  test("an uncontended flush writes the row without starting a Worker", async () => {
    const workers = await countWorkers(async () => {
      recordHookTiming({ hook: "fast-path", tool: "Read", durationMs: 3, outcome: "ok" });
      await flushHookTimings();
    });
    expect(workers).toBe(0);
    const rows = (await readFile(timingPath, "utf8")).trim().split("\n").map((l) => JSON.parse(l));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ hook: "fast-path", tool: "Read", durationMs: 3, outcome: "ok" });
  });

  test("a contended flush still hands the row to the worker and lands it after release", async () => {
    const lockPath = await holdLock();
    const workers = await countWorkers(async () => {
      recordHookTiming({ hook: "slow-path", tool: "Read", durationMs: 4, outcome: "ok" });
      // The worker waits up to 500 ms for the lock; free it well inside that.
      setTimeout(() => rmSync(lockPath, { recursive: true, force: true }), 100);
      await flushHookTimings();
    });
    expect(workers).toBeGreaterThanOrEqual(1);
    expect(await readFile(timingPath, "utf8")).toContain("slow-path");
  }, 10_000);
});
