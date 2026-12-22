#!/usr/bin/env bun
/**
 * ashlr SessionEnd hook: stats bucket GC.
 *
 * When a Claude Code session ends, drop its per-session bucket from
 * ~/.ashlr/stats.json so the `sessions` map doesn't grow unboundedly as
 * sessions come and go. Lifetime counters are preserved — only the
 * session-scoped totals are removed.
 *
 * Also appends one final line to ~/.ashlr/session-log.jsonl capturing the
 * totals from the bucket we're dropping, so the log remains a complete
 * audit trail even after the bucket is gone.
 *
 * Then prunes ~/.ashlr/session-history files idle for over a week
 * (servers/_history-tracker.ts pruneHistory), which nothing else reaps.
 *
 * Contract: never throws, always exits 0, never blocks the shell for more
 * than a few hundred ms.
 */

import { appendFile } from "fs/promises";
import { join } from "path";

import { currentSessionId, dropSessionBucket } from "../servers/_stats";
import { pruneHistory } from "../servers/_history-tracker";
import { maybeSyncToCloud as maybeSyncNudgeEvents, recordNudgeDismissedIfPending } from "../servers/_nudge-events";
import { maybeCloudSync } from "../scripts/stats-cloud-sync.ts";
import { home as homeDir } from "../servers/_home.ts";
import { noteHookError } from "./_hook-errors";
import { raceWithTimeout, readStdinWithin } from "./_hook-stdin";

const DEADLINE_MS = 800;

async function main(): Promise<void> {
  const sessionId = currentSessionId();
  // Drain stdin defensively; the hook payload is unused here.
  await readStdinWithin(50);

  // Emit implicit-dismissal telemetry if a nudge was shown this session but
  // never clicked. Best-effort; never blocks the GC path.
  try {
    await raceWithTimeout(recordNudgeDismissedIfPending(), 200, null);
    maybeSyncNudgeEvents();
  } catch { /* telemetry is decoration */ }

  try {
    const dropped = await raceWithTimeout(dropSessionBucket(sessionId), DEADLINE_MS, null);
    if (dropped) {
      const summary = {
        ts: new Date().toISOString(),
        agent: "claude-code",
        event: "session_end",
        tool: "ashlr__session",
        session: sessionId,
        calls: dropped.calls,
        tokens_saved: dropped.tokensSaved,
        started_at: dropped.startedAt,
      };
      const logPath = join(homeDir(), ".ashlr", "session-log.jsonl");
      try { await appendFile(logPath, JSON.stringify(summary) + "\n"); } catch { /* best-effort */ }
    }
  } catch { /* GC is decoration — never break session-end */ }

  // Per-session history files of sessions idle for a week (time-capped pass).
  try { pruneHistory(); } catch { /* GC is decoration */ }

  // Pro-gated: push lifetime stats delta to cloud. Best-effort fire-and-forget.
  try { maybeCloudSync(); } catch { /* stats sync is decoration */ }
}

if (import.meta.main) {
  try {
    await main();
  } catch (e) {
    // SessionEnd GC is decoration — record the error, never fail the event.
    noteHookError("session-end-stats-gc", "main", e);
  }
  process.exit(0);
}
