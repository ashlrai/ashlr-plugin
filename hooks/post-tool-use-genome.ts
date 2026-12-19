#!/usr/bin/env bun
/**
 * post-tool-use-genome.ts — Cross-platform replacement for post-tool-use-genome.sh.
 *
 * Hands the PostToolUse JSON payload to runPropose() from
 * scripts/genome-auto-propose.ts, which decides whether to append a proposal
 * to the nearest .ashlrcode/genome/proposals.jsonl. Fire-and-forget: must
 * never block the agent, must never emit on stdout.
 *
 * runPropose() runs in this process. Earlier versions spawned a second
 * `bun run genome-auto-propose.ts` and waited for it, which added one more
 * Bun start on every PostToolUse call.
 *
 * `decide(payload)` does the work and records the timing row. hooks.json runs
 * it `--inline`, sharing one bun process with the other PostToolUse hooks;
 * started as a script (Codex hooks, tests) it reads stdin itself.
 *
 * Honors:
 *   ASHLR_GENOME_AUTO=0          — env-var kill switch
 *   ~/.ashlr/config.json         — { "genomeAuto": false } disables
 */

import { flushHookTimings, readStdin, recordHookTiming } from "./pretooluse-common";

/** Propose from `payload` (null: nothing usable arrived). Never throws, never answers the host. */
export async function decide(payload: unknown): Promise<undefined> {
  const startedAt = Date.now();
  const p = payload && typeof payload === "object" ? (payload as Record<string, unknown>) : null;
  let outcome: "ok" | "error" = "ok";
  if (p && process.env.ASHLR_GENOME_AUTO !== "0") {
    try {
      const { runPropose } = await import("../scripts/genome-auto-propose");
      // Quiet: the spawned child this replaced ran with stderr ignored.
      runPropose(p, { quiet: true });
    } catch {
      outcome = "error";
    }
  }
  recordHookTiming({
    hook: "post-tool-use-genome",
    tool: (p?.tool_name as string | undefined) || undefined,
    durationMs: Date.now() - startedAt,
    outcome,
  });
}

if (import.meta.main) {
  let payload: unknown = null;
  try {
    // The kill switch never needed the payload: skip the read.
    const raw = process.env.ASHLR_GENOME_AUTO === "0" ? "" : await readStdin();
    if (raw) payload = JSON.parse(raw);
  } catch {
    /* bad input: nothing to propose */
  }
  await decide(payload);
  await flushHookTimings();
  process.exit(0);
}
