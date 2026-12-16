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
 * Honors:
 *   ASHLR_GENOME_AUTO=0          — env-var kill switch
 *   ~/.ashlr/config.json         — { "genomeAuto": false } disables
 */

import { flushHookTimings, readStdin, recordHookTiming } from "./pretooluse-common";

const hookStartedAt = Date.now();
let observedTool: string | undefined;
let outcome: "ok" | "error" = "ok";

async function exit(code: number): Promise<never> {
  recordHookTiming({
    hook: "post-tool-use-genome",
    tool: observedTool,
    durationMs: Date.now() - hookStartedAt,
    outcome,
  });
  await flushHookTimings();
  process.exit(code);
}

if (process.env.ASHLR_GENOME_AUTO === "0") await exit(0);

let payload: Record<string, unknown> | null = null;
try {
  const raw = await readStdin();
  if (raw) {
    payload = JSON.parse(raw) as Record<string, unknown>;
    observedTool = (payload.tool_name as string | undefined) || undefined;
  }
} catch {
  /* bad input: nothing to propose */
}

if (payload) {
  try {
    const { runPropose } = await import("../scripts/genome-auto-propose");
    // Quiet: the spawned child this replaced ran with stderr ignored.
    runPropose(payload, { quiet: true });
  } catch {
    outcome = "error";
  }
}

await exit(0);
