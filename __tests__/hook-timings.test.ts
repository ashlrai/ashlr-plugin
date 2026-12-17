/**
 * hook-timings.test.ts — v1.13 Phase 4.5: telemetry for PreToolUse hooks.
 *
 * Adds fire-and-forget recording of per-hook invocation duration to
 * `~/.ashlr/hook-timings.jsonl` so users on slow filesystems can diagnose
 * which hook is the culprit from real data. Covers:
 *
 *   - recordHookTiming appends a well-formed JSONL line (after flush).
 *   - ASHLR_HOOK_TIMINGS=0 disables the write (privacy/perf kill switch).
 *   - End-to-end: spawning pretooluse-read.ts writes a timing record that
 *     correctly classifies bypass/block/ok outcomes.
 *
 * v1.21: recordHookTiming is now async/batched. Tests call flushHookTimings()
 * before asserting on file contents.
 */

import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { spawn } from "bun";
import { mkdir, mkdtemp, readFile, rm } from "fs/promises";
import { tmpdir } from "os";
import { join, resolve } from "path";

import { createHookExit, flushHookTimings, recordHookTiming } from "../hooks/pretooluse-common";
import { computeAggregates, readHookTimings } from "../scripts/hook-timings-report";

const HOOK_READ = resolve(__dirname, "..", "hooks", "pretooluse-read.ts");
const HOOK_GREP = resolve(__dirname, "..", "hooks", "pretooluse-grep.ts");
const HOOK_EDIT = resolve(__dirname, "..", "hooks", "pretooluse-edit.ts");
const HOOK_POLICY = resolve(__dirname, "..", "hooks", "policy-enforce.ts");
const HOOK_EMBEDDING = resolve(__dirname, "..", "hooks", "post-tool-use-embedding.ts");
const HOOK_GENOME = resolve(__dirname, "..", "hooks", "post-tool-use-genome.ts");

const ENV_KEYS = ["HOME", "ASHLR_HOOK_TIMINGS"] as const;
let home: string;
let savedEnv: Record<string, string | undefined>;

beforeEach(async () => {
  await flushHookTimings();
  savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  home = await mkdtemp(join(tmpdir(), "ashlr-hook-timings-"));
  process.env.HOME = home;
  await mkdir(join(home, ".ashlr"), { recursive: true });
  delete process.env.ASHLR_HOOK_TIMINGS;
});

afterEach(async () => {
  await flushHookTimings();
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  await rm(home, { recursive: true, force: true }).catch(() => {});
});

async function readTimings(): Promise<Array<Record<string, unknown>>> {
  const path = join(home, ".ashlr", "hook-timings.jsonl");
  const raw = await readFile(path, "utf-8").catch(() => "");
  return raw.trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
}

describe("recordHookTiming", () => {
  test("zero-duration events produce finite timing statistics", async () => {
    recordHookTiming({ hook: "instant", durationMs: 0, outcome: "ok" });
    await flushHookTimings();

    const records = readHookTimings(join(home, ".ashlr", "hook-timings.jsonl"));
    expect(records).toHaveLength(1);
    expect(records[0]!.durationMs).toBe(0);
    const aggregates = computeAggregates(records);
    expect(aggregates).toEqual([{
      hook: "instant", calls: 1, p50: 0, p95: 0, max: 0,
      errorPct: 0, blockPct: 0, timeoutPct: 0,
    }]);
    expect(Object.values(aggregates[0]!).filter((value) => typeof value === "number").every(Number.isFinite)).toBe(true);
  });

  test("appends one well-formed JSONL record", async () => {
    recordHookTiming({
      hook: "pretooluse-test",
      tool: "Read",
      durationMs: 42,
      outcome: "ok",
    });
    await flushHookTimings();
    const rows = await readTimings();
    expect(rows.length).toBe(1);
    expect(rows[0]!.hook).toBe("pretooluse-test");
    expect(rows[0]!.tool).toBe("Read");
    expect(rows[0]!.durationMs).toBe(42);
    expect(rows[0]!.outcome).toBe("ok");
    expect(typeof rows[0]!.ts).toBe("string");
  });

  test("ASHLR_HOOK_TIMINGS=0 kills writes", async () => {
    process.env.ASHLR_HOOK_TIMINGS = "0";
    try {
      recordHookTiming({ hook: "h", durationMs: 10, outcome: "ok" });
      await flushHookTimings();
      const rows = await readTimings();
      expect(rows.length).toBe(0);
    } finally {
      delete process.env.ASHLR_HOOK_TIMINGS;
    }
  });

  test("negative / fractional durationMs are normalized", async () => {
    recordHookTiming({ hook: "h", durationMs: -5, outcome: "ok" });
    recordHookTiming({ hook: "h", durationMs: 7.8, outcome: "ok" });
    await flushHookTimings();
    const rows = await readTimings();
    expect(rows[0]!.durationMs).toBe(0);
    expect(rows[1]!.durationMs).toBe(8);
  });

  test("never throws on append failure — parent dir unwritable", async () => {
    // Point HOME at a path that doesn't exist and is outside tmp; mkdir -p
    // will succeed but the append must be silent if anything goes wrong.
    // The contract here is simpler: the function must not throw even in
    // the happy path when HOME has been deleted underneath it.
    await rm(home, { recursive: true, force: true });
    // No throw:
    expect(() =>
      recordHookTiming({ hook: "h", durationMs: 1, outcome: "ok" }),
    ).not.toThrow();
    await expect(flushHookTimings()).resolves.toBeUndefined();
    // Re-create for afterEach cleanup.
    await mkdir(join(home, ".ashlr"), { recursive: true });
  });
});

async function spawnHook(
  cmd: string,
  payload: object,
  extraEnv: Record<string, string> = {},
): Promise<{ exitCode: number; rows: Array<Record<string, unknown>> }> {
  const proc = spawn({
    cmd: ["bun", "run", cmd],
    cwd: resolve(__dirname, ".."),
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, HOME: home, ASHLR_ENFORCE: "1", ...extraEnv },
  });
  proc.stdin.write(JSON.stringify(payload));
  await proc.stdin.end();
  const exitCode = await proc.exited;
  // Spawned hooks write timings asynchronously; give the setImmediate/interval
  // a moment to drain before reading the file.
  const path = join(home, ".ashlr", "hook-timings.jsonl");
  const raw = await readFile(path, "utf-8").catch(() => "");
  const rows = raw.trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
  return { exitCode, rows };
}

describe("pretooluse-read · end-to-end timing record", () => {
  test("records a bypass outcome when bypassSummary is set", async () => {
    const payload = JSON.stringify({
      tool_name: "Read",
      tool_input: { file_path: "/tmp/whatever", bypassSummary: true },
    });
    const proc = spawn({
      cmd: ["bun", "run", HOOK_READ],
      cwd: resolve(__dirname, ".."),
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      env: {
        ...process.env,
        HOME: home,
        ASHLR_ENFORCE: "1", // required to reach the bypass branch
      },
    });
    proc.stdin.write(payload);
    await proc.stdin.end();
    const exitCode = await proc.exited;
    expect(exitCode).toBe(0);
    const rows = await readTimings();
    expect(rows.length).toBe(1);
    expect(rows[0]!.hook).toBe("pretooluse-read");
    expect(rows[0]!.outcome).toBe("bypass");
    expect(rows[0]!.tool).toBe("Read");
  });

  test("records an ok outcome for non-Read calls", async () => {
    const payload = JSON.stringify({
      tool_name: "Bash",
      tool_input: { command: "ls" },
    });
    const proc = spawn({
      cmd: ["bun", "run", HOOK_READ],
      cwd: resolve(__dirname, ".."),
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      env: { ...process.env, HOME: home, ASHLR_ENFORCE: "1" },
    });
    proc.stdin.write(payload);
    await proc.stdin.end();
    const exitCode = await proc.exited;
    expect(exitCode).toBe(0);
    const rows = await readTimings();
    expect(rows[0]!.outcome).toBe("ok");
    expect(rows[0]!.tool).toBe("Bash");
  });
});

describe("pretooluse-grep · end-to-end timing record", () => {
  test("records ok outcome for non-Grep tool", async () => {
    const { exitCode, rows } = await spawnHook(HOOK_GREP, {
      tool_name: "Bash",
      tool_input: { command: "ls" },
    });
    expect(exitCode).toBe(0);
    expect(rows[0]!.hook).toBe("pretooluse-grep");
    expect(rows[0]!.outcome).toBe("ok");
    expect(rows[0]!.tool).toBe("Bash");
  });

  test("records bypass outcome when bypassSummary is set", async () => {
    const { exitCode, rows } = await spawnHook(HOOK_GREP, {
      tool_name: "Grep",
      tool_input: { pattern: "foo", bypassSummary: true },
    });
    expect(exitCode).toBe(0);
    expect(rows[0]!.hook).toBe("pretooluse-grep");
    expect(rows[0]!.outcome).toBe("bypass");
  });

  test("records block outcome when Grep is intercepted", async () => {
    const { exitCode, rows } = await spawnHook(HOOK_GREP, {
      tool_name: "Grep",
      tool_input: { pattern: "foo", path: "/tmp" },
    });
    expect(exitCode).toBe(2);
    expect(rows[0]!.hook).toBe("pretooluse-grep");
    expect(rows[0]!.outcome).toBe("block");
  });
});

describe("pretooluse-edit · end-to-end timing record", () => {
  test("records ok outcome for non-Edit tool", async () => {
    const { exitCode, rows } = await spawnHook(HOOK_EDIT, {
      tool_name: "Bash",
      tool_input: { command: "ls" },
    });
    expect(exitCode).toBe(0);
    expect(rows[0]!.hook).toBe("pretooluse-edit");
    expect(rows[0]!.outcome).toBe("ok");
    expect(rows[0]!.tool).toBe("Bash");
  });

  test("records bypass outcome when bypassSummary is set", async () => {
    const { exitCode, rows } = await spawnHook(HOOK_EDIT, {
      tool_name: "Edit",
      tool_input: { file_path: "/tmp/test.ts", bypassSummary: true },
    });
    expect(exitCode).toBe(0);
    expect(rows[0]!.hook).toBe("pretooluse-edit");
    expect(rows[0]!.outcome).toBe("bypass");
  });

  test("records ok outcome for small file (under threshold)", async () => {
    // file_path doesn't exist → fileSize returns null → pass-through
    const { exitCode, rows } = await spawnHook(HOOK_EDIT, {
      tool_name: "Edit",
      tool_input: { file_path: "/tmp/nonexistent-ashlr-test-file.ts" },
    });
    expect(exitCode).toBe(0);
    expect(rows[0]!.hook).toBe("pretooluse-edit");
    expect(rows[0]!.outcome).toBe("ok");
  });
});

describe("policy-enforce · end-to-end timing record", () => {
  test("records ok outcome when no token set (disabled)", async () => {
    const { exitCode, rows } = await spawnHook(
      HOOK_POLICY,
      { tool_name: "Bash", tool_input: { command: "ls" } },
      { ASHLR_PRO_TOKEN: "", ASHLR_POLICY_ENFORCE: "1" },
    );
    expect(exitCode).toBe(0);
    expect(rows[0]!.hook).toBe("policy-enforce");
    expect(rows[0]!.outcome).toBe("ok");
  });

  test("records ok outcome when ASHLR_POLICY_ENFORCE=0", async () => {
    const { exitCode, rows } = await spawnHook(
      HOOK_POLICY,
      { tool_name: "Edit", tool_input: { file_path: "/tmp/x.ts" } },
      { ASHLR_PRO_TOKEN: "test-token", ASHLR_POLICY_ENFORCE: "0" },
    );
    expect(exitCode).toBe(0);
    expect(rows[0]!.hook).toBe("policy-enforce");
    expect(rows[0]!.outcome).toBe("ok");
  });
});

describe("post-tool-use-embedding · end-to-end timing record", () => {
  test("records ok outcome on normal invocation", async () => {
    const { exitCode, rows } = await spawnHook(
      HOOK_EMBEDDING,
      { tool_name: "ashlr__edit", tool_input: { path: "/tmp/nonexistent.ts" } },
      { ASHLR_CONTEXT_DB_DISABLE: "0" },
    );
    expect(exitCode).toBe(0);
    expect(rows[0]!.hook).toBe("post-tool-use-embedding");
    expect(rows[0]!.outcome).toBe("ok");
    expect(rows[0]!.tool).toBe("ashlr__edit");
  });

  test("records ok outcome when disabled via env var", async () => {
    const { exitCode, rows } = await spawnHook(
      HOOK_EMBEDDING,
      { tool_name: "ashlr__edit", tool_input: { path: "/tmp/x.ts" } },
      { ASHLR_CONTEXT_DB_DISABLE: "1" },
    );
    expect(exitCode).toBe(0);
    expect(rows[0]!.hook).toBe("post-tool-use-embedding");
    expect(rows[0]!.outcome).toBe("ok");
  });
});

describe("post-tool-use-genome · end-to-end timing record", () => {
  test("records ok outcome on normal invocation", async () => {
    const { exitCode, rows } = await spawnHook(
      HOOK_GENOME,
      { tool_name: "Edit", tool_input: { file_path: "/tmp/x.ts" } },
    );
    expect(exitCode).toBe(0);
    expect(rows[0]!.hook).toBe("post-tool-use-genome");
    expect(rows[0]!.outcome).toBe("ok");
    expect(rows[0]!.tool).toBe("Edit");
  });

  test("records ok outcome when ASHLR_GENOME_AUTO=0", async () => {
    const { exitCode, rows } = await spawnHook(
      HOOK_GENOME,
      { tool_name: "Edit", tool_input: { file_path: "/tmp/x.ts" } },
      { ASHLR_GENOME_AUTO: "0" },
    );
    expect(exitCode).toBe(0);
    expect(rows[0]!.hook).toBe("post-tool-use-genome");
    expect(rows[0]!.outcome).toBe("ok");
  });
});

describe("createHookExit", () => {
  test("records one flushed timing row, then exits with the given code", async () => {
    const exitSpy = spyOn(process, "exit").mockImplementation(((code?: number) => {
      throw new Error(`exit:${code}`);
    }) as typeof process.exit);
    try {
      const exit = createHookExit("pretooluse-example");
      await expect(exit(2, "block", "Read")).rejects.toThrow("exit:2");
      // The row is on disk before process.exit runs: no extra flush here.
      const rows = await readTimings();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ hook: "pretooluse-example", tool: "Read", outcome: "block" });
      expect(rows[0]!.durationMs).toBeGreaterThanOrEqual(0);
      expect(exitSpy).toHaveBeenCalledTimes(1);
    } finally {
      exitSpy.mockRestore();
    }
  });

  test("each exit function times from its own creation and omits an unknown tool", async () => {
    const exitSpy = spyOn(process, "exit").mockImplementation((() => {
      throw new Error("exit");
    }) as typeof process.exit);
    try {
      const first = createHookExit("pretooluse-first");
      await Bun.sleep(25);
      const second = createHookExit("pretooluse-second");
      await expect(second(0, "ok")).rejects.toThrow("exit");
      await expect(first(0, "bypass")).rejects.toThrow("exit");
      const rows = await readTimings();
      expect(rows.map((r) => [r.hook, r.outcome])).toEqual([
        ["pretooluse-second", "ok"],
        ["pretooluse-first", "bypass"],
      ]);
      expect(rows[0]!.tool ?? null).toBeNull();
      expect(rows[1]!.durationMs as number).toBeGreaterThanOrEqual(20);
      expect(rows[0]!.durationMs as number).toBeLessThan(rows[1]!.durationMs as number);
    } finally {
      exitSpy.mockRestore();
    }
  });
});
