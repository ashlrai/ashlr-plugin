/**
 * Behavior tests for hooks/session-end-consolidate.ts — the SessionEnd
 * orchestrator Claude Code invokes on every session shutdown.
 *
 * Public contract pinned here:
 *   - always exits 0; child failures never propagate
 *   - ASHLR_GENOME_AUTO=0 → early exit, spawns nothing
 *   - missing scripts/genome-auto-consolidate.ts → exit 0, spawns nothing
 *   - children run under CLAUDE_PLUGIN_ROOT:
 *       consolidate (awaited, --dir <target>) starts together with the two
 *       nudges (hook-health 1.5s, status-line 1s; stdout is buffered and
 *       written to the SessionEnd channel health-first), then, once
 *       consolidate is done: push (--quiet --cwd <target>), refresh
 *       (--quiet), hook-perf-emit and telemetry-flush (all fire-and-forget)
 *       and session-event-emit (awaited 500ms, --dir <target>)
 *   - each child is skipped when its script file is absent
 *   - nudge budgets: stuck children are terminated at their deadline and
 *     shutdown continues
 *   - target dir is PROJECT_ROOT when set, else the hook's cwd
 *
 * Method: point CLAUDE_PLUGIN_ROOT at a temp dir whose scripts/*.ts and
 * hooks/*.ts are marker stubs that append "<name>|<argv>" to $MARKER_LOG.
 * Fire-and-forget children keep running after the hook exits, so the test
 * polls the marker log rather than reading it once at exit.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pidAlive } from "../servers/_pid-alive";

const HOOK = resolve(import.meta.dir, "..", "hooks", "session-end-consolidate.ts");

const CHILDREN = {
  consolidate: "scripts/genome-auto-consolidate.ts",
  push: "scripts/genome-cloud-push.ts",
  refresh: "scripts/genome-refresh-worker.ts",
  perfEmit: "hooks/_hook-perf-emit.ts",
  healthNudge: "hooks/sessionend-hook-health-nudge.ts",
  statusNudge: "hooks/sessionend-status-line-nudge.ts",
  telemetryFlush: "scripts/telemetry-flush.ts",
  eventEmit: "scripts/session-event-emit.ts",
} as const;
type ChildName = keyof typeof CHILDREN;

let home: string;
let pluginRoot: string;
let projectDir: string;
let markerLog: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "se-consolidate-home-"));
  pluginRoot = mkdtempSync(join(tmpdir(), "se-consolidate-plugin-"));
  projectDir = mkdtempSync(join(tmpdir(), "se-consolidate-proj-"));
  markerLog = join(home, "markers.log");
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
  rmSync(pluginRoot, { recursive: true, force: true });
  rmSync(projectDir, { recursive: true, force: true });
});

function stubSource(name: ChildName, extra = ""): string {
  return `import { appendFileSync } from "node:fs";
try { appendFileSync(process.env.MARKER_LOG!, ${JSON.stringify(name)} + "|" + process.argv.slice(2).join(" ") + "\\n"); } catch {}
${extra}
`;
}

function writeStub(name: ChildName, extra = ""): void {
  const p = join(pluginRoot, CHILDREN[name]);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, stubSource(name, extra));
}

const NUDGE_STDOUT = {
  healthNudge: "HEALTH_NUDGE_ON_STDOUT",
  statusNudge: "STATUS_NUDGE_ON_STDOUT",
} as const;

function writeAllStubs(): void {
  for (const name of Object.keys(CHILDREN) as ChildName[]) {
    const nudgeOut = NUDGE_STDOUT[name as keyof typeof NUDGE_STDOUT];
    writeStub(name, nudgeOut ? `process.stdout.write(${JSON.stringify(nudgeOut + "\\n")});` : "");
  }
}

function hookOptions(env: Record<string, string> = {}, cwd?: string, useProjectRoot = true) {
  return {
    cmd: [process.execPath, HOOK],
    cwd,
    env: {
      HOME: home,
      USERPROFILE: home,
      PATH: process.env.PATH ?? "",
      CLAUDE_PLUGIN_ROOT: pluginRoot,
      ...(useProjectRoot ? { PROJECT_ROOT: projectDir } : {}),
      MARKER_LOG: markerLog,
      ASHLR_TELEMETRY: "off",
      ...env,
    },
    stdin: new TextEncoder().encode('{"hook_event_name":"SessionEnd"}'),
    stdout: "pipe" as const,
    stderr: "pipe" as const,
    timeout: 30_000,
  };
}

function runHook(env: Record<string, string> = {}, cwd?: string, useProjectRoot = true) {
  const res = Bun.spawnSync(hookOptions(env, cwd, useProjectRoot));
  return { code: res.exitCode, stdout: res.stdout.toString(), stderr: res.stderr.toString() };
}

interface Marker { name: string; args: string }

function markers(): Marker[] {
  if (!existsSync(markerLog)) return [];
  return readFileSync(markerLog, "utf-8")
    .split("\n")
    .filter(Boolean)
    .map((l) => {
      const idx = l.indexOf("|");
      return { name: l.slice(0, idx), args: l.slice(idx + 1) };
    });
}

/** Fire-and-forget children may still be flushing markers after exit — poll. */
async function waitForMarkers(count: number, timeoutMs = 25_000): Promise<Marker[]> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const m = markers();
    if (m.length >= count) return m;
    await Bun.sleep(50);
  }
  return markers();
}

describe("session-end-consolidate hook", () => {
  test("spawns the eight session-end children in contract order with the right args, exits 0", async () => {
    writeAllStubs();
    const res = runHook();
    expect(res.code).toBe(0);

    const m = await waitForMarkers(8);
    const names = m.map((x) => x.name);
    for (const name of Object.keys(CHILDREN)) expect(names).toContain(name);

    // The awaited children form a strict ordering; fire-and-forget ones may
    // land anywhere in the log but must all be present.
    const idx = (n: ChildName) => names.indexOf(n);
    // Nudges overlap consolidate, so only the genome-dependent children are
    // ordered after it.
    for (const after of ["push", "refresh", "eventEmit"] as const) {
      expect(idx("consolidate")).toBeLessThan(idx(after));
    }
    expect(res.stdout.indexOf(NUDGE_STDOUT.healthNudge)).toBeLessThan(res.stdout.indexOf(NUDGE_STDOUT.statusNudge));

    // Argument contract per child.
    const args = (n: ChildName) => m.find((x) => x.name === n)!.args;
    expect(args("consolidate")).toBe(`--dir ${projectDir}`);
    expect(args("push")).toBe(`--quiet --cwd ${projectDir}`);
    expect(args("refresh")).toBe("--quiet");
    expect(args("eventEmit")).toBe(`--dir ${projectDir}`);

    // Only the two awaited nudges may write to the SessionEnd channel.
    expect(res.stdout).toContain(NUDGE_STDOUT.healthNudge);
    expect(res.stdout).toContain(NUDGE_STDOUT.statusNudge);
  });

  test("stdout from ignored children never reaches the SessionEnd channel", () => {
    writeAllStubs();
    writeStub("consolidate", 'process.stdout.write("CONSOLIDATE_MUST_NOT_LEAK\\n");');
    writeStub("telemetryFlush", 'process.stdout.write("FLUSH_MUST_NOT_LEAK\\n");');
    const res = runHook();
    expect(res.code).toBe(0);
    expect(res.stdout).toContain(NUDGE_STDOUT.healthNudge);
    expect(res.stdout).not.toContain("CONSOLIDATE_MUST_NOT_LEAK");
    expect(res.stdout).not.toContain("FLUSH_MUST_NOT_LEAK");
  });

  test("ASHLR_GENOME_AUTO=0 exits 0 immediately and spawns nothing", async () => {
    writeAllStubs();
    const t0 = Date.now();
    const res = runHook({ ASHLR_GENOME_AUTO: "0" });
    expect(res.code).toBe(0);
    expect(Date.now() - t0).toBeLessThan(10_000);
    expect(await waitForMarkers(1, 500)).toHaveLength(0);
  });

  test("a missing consolidate script exits 0 and spawns nothing", async () => {
    for (const name of Object.keys(CHILDREN) as ChildName[]) {
      if (name !== "consolidate") writeStub(name);
    }
    const res = runHook();
    expect(res.code).toBe(0);
    expect(await waitForMarkers(1, 500)).toHaveLength(0);
  });

  test("absent optional scripts are skipped while the rest of the chain runs", async () => {
    writeAllStubs();
    rmSync(join(pluginRoot, CHILDREN.push));
    rmSync(join(pluginRoot, CHILDREN.refresh));
    const res = runHook();
    expect(res.code).toBe(0);

    const m = await waitForMarkers(6);
    const names = m.map((x) => x.name);
    expect(names).not.toContain("push");
    expect(names).not.toContain("refresh");
    for (const n of ["consolidate", "perfEmit", "healthNudge", "statusNudge", "telemetryFlush", "eventEmit"]) {
      expect(names).toContain(n);
    }
  });

  test("a failing consolidate child never propagates — the chain still runs and exits 0", async () => {
    writeAllStubs();
    writeStub("consolidate", "process.exit(7);");
    const res = runHook();
    expect(res.code).toBe(0);

    const m = await waitForMarkers(8);
    const names = m.map((x) => x.name);
    // Push still fires after the failed consolidate — the contract is
    // best-effort, not abort-on-error.
    for (const n of ["consolidate", "push", "healthNudge", "statusNudge", "eventEmit"]) {
      expect(names).toContain(n);
    }
  });

  for (const nudge of ["healthNudge", "statusNudge"] as const) {
    test(`a stuck ${nudge} child is terminated at its budget and shutdown continues`, async () => {
      writeAllStubs();
      const pidFile = join(home, "stuck-nudge.pid");
      // Hold the child open until killed. Removing the fixture directory also
      // releases it during teardown if the hook fails to terminate it.
      writeStub(nudge, `import { existsSync, writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
while (existsSync(process.env.CLAUDE_PLUGIN_ROOT!)) await Bun.sleep(25);
process.stdout.write("LATE\\n");`);

      const t0 = Date.now();
      const proc = Bun.spawn(hookOptions());
      expect(await proc.exited).toBe(0);
      const pid = Number(readFileSync(pidFile, "utf8"));
      expect(pid).toBeGreaterThan(0);
      // Check the child before draining stdout. An orphan still holding the
      // inherited pipe could otherwise keep that read open indefinitely.
      expect(pidAlive(pid)).toBe(false);

      const stdout = await new Response(proc.stdout).text();
      expect(Date.now() - t0).toBeLessThan(18_000);
      const otherNudge = nudge === "healthNudge" ? "statusNudge" : "healthNudge";
      expect(stdout).toContain(NUDGE_STDOUT[otherNudge]);
      expect(stdout).not.toContain("LATE");
      expect((await waitForMarkers(8)).map((m) => m.name)).toContain("eventEmit");
    });
  }

  test("target dir falls back to the hook's cwd when PROJECT_ROOT is unset", async () => {
    writeAllStubs();
    const res = runHook({}, projectDir, false);
    expect(res.code).toBe(0);
    // process.cwd() resolves /var → /private/var on macOS; the child argv
    // carries the resolved path.
    const cwd = realpathSync(projectDir);
    const m = await waitForMarkers(8);
    expect(m.find((x) => x.name === "consolidate")!.args).toBe(`--dir ${cwd}`);
    expect(m.find((x) => x.name === "eventEmit")!.args).toBe(`--dir ${cwd}`);
    expect(m.find((x) => x.name === "push")!.args).toBe(`--quiet --cwd ${cwd}`);
  });
});
