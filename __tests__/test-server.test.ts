/**
 * End-to-end tests for ashlr__test via direct import.
 *
 * Uses tiny synthetic bun scripts so the tests are deterministic,
 * fast, and network-free.
 */

import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { join, relative } from "path";
import { mkdtempSync, writeFileSync, rmSync } from "fs";
import { ashlrTest } from "../servers/test-server-handlers";
import { warmUpSpawn } from "./_spawn-warmup";
import { timingBudgetMs } from "../scripts/timing-budget";

// Use a per-process sandbox inside the repo root so clampToCwd accepts it
// without colliding with concurrent test runs on fixed root filenames.
const REPO_ROOT = join(import.meta.dir, "..");
const SANDBOX_DIR = mkdtempSync(join(REPO_ROOT, ".tmp-ashlr-test-"));
const SCRIPT_PATH = join(SANDBOX_DIR, "fixture.ts");

afterAll(async () => {
  __clearWatchSessionsForTests();
  // Bun's rmSync ignores Node's maxRetries option and fails immediately with
  // EBUSY on Windows when a just-killed watch child still holds SANDBOX_DIR open.
  const maxAttempts = process.platform === "win32" ? 30 : 1;
  for (let i = 0; i < maxAttempts; i++) {
    try {
      rmSync(SANDBOX_DIR, { recursive: true, force: true });
      return;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      const transient = code === "EBUSY" || code === "EPERM" || code === "ENOTEMPTY";
      if (!transient || i === maxAttempts - 1) {
        if (process.platform === "win32" && transient) return;
        throw e;
      }
      await new Promise((r) => setTimeout(r, 100));
    }
  }
});

/** Write a tiny bun script to SCRIPT_PATH and return a command string for it. */
function makeScript(output: string, exitCode = 0): string {
  writeFileSync(
    SCRIPT_PATH,
    `process.stdout.write(${JSON.stringify(output)}); process.exit(${exitCode});\n`,
  );
  return `bun run ${SCRIPT_PATH}`;
}

// ---------------------------------------------------------------------------
// Direct import tests (no MCP round-trip)
// ---------------------------------------------------------------------------

describe("ashlrTest — direct", () => {
  // macOS CI has lost the exit of a file's first spawn: "exit 0" (the first
  // test here that spawns) sat at its 15 s deadline in main run 38342448011
  // and PR run 38812596625. Spend that first spawn on a disposable child, as
  // pulse-emit and run-with-timeout do (see _spawn-warmup.ts).
  beforeAll(async () => { await warmUpSpawn(); });

  test("cwd clamp rejects paths outside cwd", async () => {
    const result = await ashlrTest({ cwd: "/etc", command: "echo hi" });
    expect(result).toContain("refused path outside working directory");
  });

  test("exit 0 — all passed output parsed", async () => {
    const cmd = makeScript("5 pass · 0 fail · 0 skip · in 10ms\n", 0);
    const result = await ashlrTest({ command: cmd, cwd: REPO_ROOT, runner: "bun" });
    expect(result).toContain("[ashlr__test]");
    expect(result).toContain("5 pass");
    expect(result).toContain("0 fail");
    expect(result).toContain("All tests passed");
  });

  test("a supported test-name filter with no matches returns zero results", async () => {
    const dir = mkdtempSync(join(REPO_ROOT, ".tmp-ashlr-test-query-"));
    try {
      const fixture = join(dir, "sample.test.ts");
      writeFileSync(fixture, 'import { test } from "bun:test";\ntest("present case", () => {});\n');
      const fixtureArg = `./${relative(REPO_ROOT, fixture).replaceAll("\\", "/")}`;

      const control = Bun.spawn({
        cmd: ["bun", "test", fixtureArg, "--test-name-pattern=present"],
        cwd: REPO_ROOT,
        stdout: "ignore",
        stderr: "pipe",
      });
      const controlOutput = await new Response(control.stderr).text();
      expect(controlOutput).toMatch(/\b1 pass\b/);
      expect(await control.exited).toBe(0);

      const result = await ashlrTest({
        command: `bun test ${fixtureArg} --test-name-pattern=absent_case`,
        cwd: REPO_ROOT,
        runner: "bun",
      });

      expect(result).toContain("[ashlr__test] 0 pass · 0 fail · 0 skip · in ");
      expect(result).not.toContain("present case");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("exit 1 — failures parsed + formatted", async () => {
    const output = [
      "  ✗ src/foo.test.ts:42 > handles empty array",
      "    AssertionError: expected [] to equal [1]",
      "      at Object.<anonymous> (src/foo.test.ts:42:15)",
      "",
      "1 pass · 1 fail · 0 skip · in 55ms",
    ].join("\n");
    const cmd = makeScript(output, 1);
    const result = await ashlrTest({ command: cmd, cwd: REPO_ROOT, runner: "bun" });
    expect(result).toContain("[ashlr__test]");
    expect(result).toMatch(/fail|✗/);
  });

  test("bypassSummary:false truncates at 2 failures", async () => {
    const output = [
      "  ✗ a.test.ts:1 > test1",
      "    Error: one",
      "  ✗ b.test.ts:2 > test2",
      "    Error: two",
      "  ✗ c.test.ts:3 > test3",
      "    Error: three",
      "0 pass · 3 fail · 0 skip · in 100ms",
    ].join("\n");
    const cmd = makeScript(output, 1);
    const result = await ashlrTest({ command: cmd, cwd: REPO_ROOT, runner: "bun", bypassSummary: false });
    expect(result).toContain("more failure");
  });

  test("bypassSummary:true shows all failures", async () => {
    const output = [
      "  ✗ a.test.ts:1 > test1",
      "    Error: one",
      "  ✗ b.test.ts:2 > test2",
      "    Error: two",
      "  ✗ c.test.ts:3 > test3",
      "    Error: three",
      "0 pass · 3 fail · 0 skip · in 100ms",
    ].join("\n");
    const cmd = makeScript(output, 1);
    const result = await ashlrTest({ command: cmd, cwd: REPO_ROOT, runner: "bun", bypassSummary: true });
    expect(result).not.toContain("more failure");
  });
});


// ---------------------------------------------------------------------------
// watch mode — background session lifecycle
// ---------------------------------------------------------------------------

import { writeFile } from "fs/promises";
import { ashlrBashList, ashlrBashTail, ashlrBashStop } from "../servers/bash-server";
import { __activeWatchSessionsForTests, __clearWatchSessionsForTests } from "../servers/_test-watch";

async function makeWatchRepo(): Promise<string> {
  // Create a tiny sandboxed directory inside SANDBOX_DIR (inside process.cwd()
  // so cwd-clamp accepts it, and unique per process so concurrent runs never
  // collide). afterAll() removes SANDBOX_DIR.
  const dir = mkdtempSync(join(SANDBOX_DIR, "w-"));
  // Seed a tiny file so the watcher has something to observe.
  writeFileSync(join(dir, "seed.ts"), "export const x = 1;\n");
  return dir;
}

async function waitForCondition(
  check: () => boolean | Promise<boolean>,
  timeoutMs = 3000,
  intervalMs = 25,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return true;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return false;
}

describe("ashlrTest — watch mode", () => {
  afterEach(() => {
    __clearWatchSessionsForTests();
  });

  test("watch=true returns a session id without blocking", async () => {
    const dir = await makeWatchRepo();
    // Command that exits fast so we don't keep spawning forever.
    const cmd = `bun run -e "process.exit(0)"`;
    const before = Date.now();
    const result = await ashlrTest({ command: cmd, cwd: dir, runner: "bun", watch: true });
    const elapsed = Date.now() - before;
    const idMatch = result.match(/id=([0-9a-f]{8})/);
    try {
      expect(result).toContain("[ashlr__test watch] started");
      expect(idMatch).not.toBeNull();
      // Must NOT block on the test run — should return immediately.
      expect(elapsed).toBeLessThan(timingBudgetMs(1500));
    } finally {
      if (idMatch) await ashlrBashStop({ id: idMatch[1] });
    }
  });

  test("after starting watch, ashlr__bash_list shows the session with test-watch kind", async () => {
    const dir = await makeWatchRepo();
    const cmd = `bun run -e "process.exit(0)"`;
    const startOut = await ashlrTest({ command: cmd, cwd: dir, runner: "bun", watch: true });
    const idMatch = startOut.match(/id=([0-9a-f]{8})/);
    expect(idMatch).not.toBeNull();
    const id = idMatch![1];
    try {
      const list = await ashlrBashList();
      expect(list).toContain(id);
      expect(list).toContain("test-watch");
    } finally {
      await ashlrBashStop({ id });
    }
  });

  test("touching a watched file triggers a re-run", async () => {
    const dir = await makeWatchRepo();
    // A command whose stdout is distinctive per run so we can count invocations.
    const cmd = `bun run -e "console.log('RUN_MARK'); process.exit(0)"`;
    const startOut = await ashlrTest({ command: cmd, cwd: dir, runner: "bun", watch: true });
    const id = startOut.match(/id=([0-9a-f]{8})/)![1];
    try {
      // Wait for the initial run to complete deterministically.
      const sawInitial = await waitForCondition(async () => {
        const tail = await ashlrBashTail({ id, wait_ms: 0, max_bytes: 10_000 });
        return tail.includes("RUN_MARK");
      }, timingBudgetMs(4000));
      expect(sawInitial).toBe(true);

      // Touch a watched file.
      await writeFile(join(dir, "seed.ts"), "export const x = 2;\n");

      // Expect a second run after the debounce (200ms) + spawn latency.
      const triggered = await waitForCondition(async () => {
        const tail = await ashlrBashTail({ id, wait_ms: 0, max_bytes: 10_000 });
        return /run #2/.test(tail);
      }, timingBudgetMs(4000), 25);
      expect(triggered).toBe(true);
    } finally {
      await ashlrBashStop({ id });
    }
  });

  test("rapid 10-edit burst triggers at most a small number of re-runs (debounce)", async () => {
    const dir = await makeWatchRepo();
    const cmd = `bun run -e "console.log('RUN_MARK'); process.exit(0)"`;
    const startOut = await ashlrTest({ command: cmd, cwd: dir, runner: "bun", watch: true });
    const id = startOut.match(/id=([0-9a-f]{8})/)![1];
    try {
      // Wait for initial run to finish before starting the burst.
      const sawInitial = await waitForCondition(async () => {
        const tail = await ashlrBashTail({ id, wait_ms: 0, max_bytes: 100_000 });
        return tail.includes("RUN_MARK");
      }, timingBudgetMs(4000));
      expect(sawInitial).toBe(true);
      // Drain any trailing initial-run output so we only count burst re-runs.
      await ashlrBashTail({ id, wait_ms: 0, max_bytes: 100_000 });

      // Burst 10 edits inside a single debounce window (< 200ms total).
      for (let i = 0; i < 10; i++) {
        await writeFile(join(dir, "seed.ts"), `export const x = ${100 + i};\n`);
        await new Promise((r) => setTimeout(r, 5));
      }

      // Wait until at least one burst re-run starts, then let one debounce
      // window settle to catch any spurious extra runs.
      let accumulated = "";
      const sawBurstRun = await waitForCondition(async () => {
        accumulated += await ashlrBashTail({ id, wait_ms: 0, max_bytes: 200_000 });
        return /\[run #\d+ at /.test(accumulated);
      }, timingBudgetMs(4000), 25);
      expect(sawBurstRun).toBe(true);

      await new Promise((r) => setTimeout(r, 300));
      accumulated += await ashlrBashTail({ id, wait_ms: 0, max_bytes: 200_000 });
      const runHeaders = accumulated.match(/\[run #\d+ at /g) ?? [];
      // Debounce should collapse all 10 edits into a single re-run. Allow
      // up to 3 in case the filesystem emitted events split across debounce
      // windows on slow CI.
      expect(runHeaders.length).toBeGreaterThanOrEqual(1);
      expect(runHeaders.length).toBeLessThanOrEqual(3);
    } finally {
      await ashlrBashStop({ id });
    }
  });

  test("ashlr__bash_stop actually terminates the watch session", async () => {
    const dir = await makeWatchRepo();
    // Long-running command (sleeps) so we can observe the child pid before/after stop.
    const cmd = `bun run -e "setTimeout(() => process.exit(0), 60000)"`;
    const startOut = await ashlrTest({ command: cmd, cwd: dir, runner: "bun", watch: true });
    const id = startOut.match(/id=([0-9a-f]{8})/)![1];
    try {
      const listed = await waitForCondition(async () => (await ashlrBashList()).includes(id), timingBudgetMs(2000));
      expect(listed).toBe(true);

      const stopOut = await ashlrBashStop({ id });
      expect(stopOut).toMatch(/stopped|already exited/);

      // Session should be gone from the list.
      const unlisted = await waitForCondition(async () => !(await ashlrBashList()).includes(id), timingBudgetMs(2000));
      expect(unlisted).toBe(true);
      expect(__activeWatchSessionsForTests()).toBeGreaterThanOrEqual(0);
    } finally {
      await ashlrBashStop({ id }).catch(() => {});
    }
  });

  test("watch=false (default) behaves exactly as today — blocks and returns a summary", async () => {
    // Use a fast, deterministic command that emits a parseable summary.
    const cmd = makeScript("3 pass · 0 fail · 0 skip · in 5ms\n", 0);
    const result = await ashlrTest({ command: cmd, cwd: REPO_ROOT, runner: "bun" });
    expect(result).toContain("[ashlr__test]");
    expect(result).toContain("3 pass");
    expect(result).toContain("All tests passed");
    // Explicitly NOT a watch session response.
    expect(result).not.toContain("[ashlr__test watch] started");
  });

  test("max concurrent watch sessions is capped at 8", async () => {
    const dir = await makeWatchRepo();
    const cmd = `bun run -e "setTimeout(() => process.exit(0), 30000)"`;
    const ids: string[] = [];
    for (let i = 0; i < 8; i++) {
      const out = await ashlrTest({ command: cmd, cwd: dir, runner: "bun", watch: true });
      const m = out.match(/id=([0-9a-f]{8})/);
      if (m) ids.push(m[1]);
    }
    // 9th should be rejected.
    const rejected = await ashlrTest({ command: cmd, cwd: dir, runner: "bun", watch: true });
    expect(rejected).toContain("max 8 concurrent watch sessions");

    // Clean up.
    for (const id of ids) {
      await ashlrBashStop({ id });
    }
  });
});
