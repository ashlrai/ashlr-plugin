#!/usr/bin/env bun
/**
 * session-end-consolidate.ts — Cross-platform replacement for session-end-consolidate.sh.
 *
 * Invoked by Claude Code on session shutdown. Two responsibilities:
 *   1. Consolidate — hand off to scripts/genome-auto-consolidate.ts which
 *      reads proposals.jsonl in the current project's genome, merges them
 *      into target sections, and truncates the queue.
 *   2. Push (v1.17 T2.5, opt-in) — after consolidation, fire
 *      scripts/genome-cloud-push.ts so teammates pulling on SessionStart see
 *      this session's merged state. No-op when the repo has no
 *      .ashlrcode/genome/.cloud-id.
 *
 * Best-effort: a failed consolidation or push must never disturb the user's
 * session exit. All output goes to stderr. Exits 0 always.
 */

import { join } from "path";
import { existsSync } from "fs";
import { noteHookError } from "./_hook-errors";
import { pluginRootFrom } from "./pretooluse-common";

if (process.env.ASHLR_GENOME_AUTO === "0") process.exit(0);

const pluginRoot = process.env.CLAUDE_PLUGIN_ROOT ?? pluginRootFrom(import.meta.url);
const consolidateTs    = join(pluginRoot, "scripts", "genome-auto-consolidate.ts");
const pushTs           = join(pluginRoot, "scripts", "genome-cloud-push.ts");
const telemetryFlushTs = join(pluginRoot, "scripts", "telemetry-flush.ts");
const sessionEventEmitTs = join(pluginRoot, "scripts", "session-event-emit.ts");
const refreshTs        = join(pluginRoot, "scripts", "genome-refresh-worker.ts");
const hookPerfEmitTs   = join(pluginRoot, "hooks", "_hook-perf-emit.ts");
const hookHealthNudgeTs = join(pluginRoot, "hooks", "sessionend-hook-health-nudge.ts");
const statusLineNudgeTs = join(pluginRoot, "hooks", "sessionend-status-line-nudge.ts");

if (!existsSync(consolidateTs)) process.exit(0);

const targetDir = process.env.PROJECT_ROOT ?? process.cwd();

// Consolidation bound to 10s — generous for local fs; prevents a pathological
// consolidate from stalling session shutdown. Push is opt-in and bounded
// separately by its own network timeout.
const CONSOLIDATE_BUDGET_MS = 10_000;
const POST_HOOK_BUDGET_MS   = 15_000;

const deadline = Date.now() + POST_HOOK_BUDGET_MS;

async function awaitWithBudget(
  proc: { exited: Promise<number> },
  budgetMs: number,
): Promise<"ok" | "timeout"> {
  let to: ReturnType<typeof setTimeout> | null = null;
  const timeout = new Promise<"timeout">((resolveP) => {
    to = setTimeout(() => resolveP("timeout"), budgetMs);
  });
  const done = proc.exited.then(() => "ok" as const);
  const result = await Promise.race([done, timeout]);
  if (to) clearTimeout(to);
  return result;
}

/**
 * A nudge child: stdout is piped (not inherited) so the two nudges can start
 * together with consolidate yet still print health-then-status in order.
 * A child that outlives its budget is killed and reaped; whatever it wrote
 * before then is still returned.
 */
interface NudgeRun { proc: Bun.Subprocess; budgetMs: number }

function startNudge(script: string, budgetMs: number): NudgeRun | null {
  if (!existsSync(script)) return null;
  try {
    const proc = Bun.spawn(["bun", "run", script], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    return { proc, budgetMs };
  } catch {
    return null; // best-effort — nudges never block shutdown
  }
}

async function collectNudge(run: NudgeRun | null, startedAt: number): Promise<string> {
  if (!run) return "";
  try {
    const out = new Response(run.proc.stdout as ReadableStream).text();
    const left = Math.max(0, run.budgetMs - (Date.now() - startedAt));
    if (await awaitWithBudget(run.proc, left) === "timeout") {
      // A surviving child can keep the host's output pipe open past
      // shutdown. Terminate and reap it before continuing.
      run.proc.kill("SIGKILL");
      await run.proc.exited;
    }
    return await out;
  } catch {
    return "";
  }
}

async function main(): Promise<void> {
  // The two nudges only read tiny local JSON files and never touch the
  // genome, so they start together with consolidate instead of queueing
  // behind it (each is a bun start). Their budgets run from this moment.
  // Hook health nudges (errors + regression): 1.5s budget, tail-bounded reads.
  // Status-line discovery nudge: one-shot per user, 1s budget.
  const nudgesStartedAt = Date.now();
  const healthNudge = Date.now() < deadline ? startNudge(hookHealthNudgeTs, 1_500) : null;
  const statusNudge = Date.now() < deadline ? startNudge(statusLineNudgeTs, 1_000) : null;

  // 1. Consolidate. Await so the push path below sees the merged state.
  try {
    const proc = Bun.spawn(["bun", "run", consolidateTs, "--dir", targetDir], {
      stdin: "ignore",
      stdout: "ignore",
      stderr: "pipe",
    });
    await awaitWithBudget(proc, CONSOLIDATE_BUDGET_MS);
  } catch {
    /* best-effort */
  }

  const fireAndForget = (script: string, args: string[] = []): void => {
    if (!existsSync(script) || Date.now() >= deadline) return;
    try {
      Bun.spawn(["bun", "run", script, ...args], { stdin: "ignore", stdout: "ignore", stderr: "pipe" });
    } catch {
      /* best-effort — shutdown housekeeping never blocks exit */
    }
  };

  // 2. Push (opt-in, no-op without .cloud-id; network latency doesn't block).
  fireAndForget(pushTs, ["--quiet", "--cwd", targetDir]);
  // 3. Genome incremental refresh of edits accumulated during the session.
  fireAndForget(refreshTs, ["--quiet"]);
  // 4. Hook-perf telemetry rollup (opt-in), spawned before the flush so its
  // events are captured in the same batch.
  fireAndForget(hookPerfEmitTs);
  // 5. Telemetry flush (opt-in, no-op when telemetry is off). Spawned, not
  // imported, so a crash in the flush script never affects shutdown.
  fireAndForget(telemetryFlushTs);

  // 6. Q4 session-event emit: one structured event per session, same consent
  // gate as the flush. Awaited against a 500ms budget so SessionEnd stays
  // under the 2s hook safety net (the script also enforces its own timeout).
  // It runs while the nudges (already started) finish.
  const emitDone = (async () => {
    if (!existsSync(sessionEventEmitTs) || Date.now() >= deadline) return;
    try {
      const proc = Bun.spawn(["bun", "run", sessionEventEmitTs, "--dir", targetDir], {
        stdin: "ignore",
        stdout: "ignore",
        stderr: "pipe",
      });
      await awaitWithBudget(proc, 500);
    } catch {
      /* best-effort */
    }
  })();

  // Nudge stdout reaches the SessionEnd channel in a fixed order.
  const health = await collectNudge(healthNudge, nudgesStartedAt);
  const status = await collectNudge(statusNudge, nudgesStartedAt);
  if (health) process.stdout.write(health);
  if (status) process.stdout.write(status);
  await emitDone;
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    // Hooks must never report failure to the host — log and exit cleanly.
    noteHookError("session-end-consolidate", "main", err, {
      why: "session-end housekeeping (genome consolidate, cloud push, refresh) stopped early; it runs again at the next session end",
    });
    process.exit(0);
  });
