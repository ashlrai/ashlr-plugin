#!/usr/bin/env bun
/**
 * posttooluse-stale-result.ts — Track ashlr tool results for multi-turn
 * staleness and elide repeated output.
 *
 * PostToolUse hook. For every ashlr__read / ashlr__grep / Read / Grep result:
 *   1. Dedupe: when the same tool class returned identical content within the
 *      last DEDUP_LOOKBACK_TURNS entries, report it (the elision note) and
 *      count the saved bytes in ~/.ashlr/dedupe-stats.json.
 *   2. Record the result into the per-session history JSONL so the freshness
 *      tracker can later identify stale accumulation.
 *   3. Fire the once-per-session pre-compaction or stale-bytes nudge.
 *
 * Dedupe used to be a separate hook (posttooluse-dedupe-output.ts) in the same
 * PostToolUse group. The two ran in parallel against the same history file:
 * one bun process extra per Read/Grep, the file parsed four times, and a race
 * where dedupe could see this call's own freshly appended entry and report a
 * false duplicate. Here the history is parsed once, dedupe runs before the
 * append, and the nudge math reuses the in-memory entries.
 *
 * Design:
 *   - Best-effort only — never throws, always exits 0.
 *   - Kill switch: ASHLR_SESSION_LOG=0 disables everything.
 *   - Only tracks read-class tools (Read, Grep, ashlr__read, ashlr__grep).
 *     Edit/Write results don't accumulate stale read content.
 *
 * Hook contract (PostToolUse):
 *   stdin  → { tool_name, tool_input?, tool_result? }
 *   stdout → { hookSpecificOutput: { hookEventName: "PostToolUse",
 *                                    additionalContext?: string } }
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import { homedir } from "os";
import { dirname, join } from "path";

import {
  type HistoryEntry,
  recordResult,
  readHistory,
  resolveSessionId,
  sha8,
  staleByteTotal,
  STALE_BYTES_NUDGE_THRESHOLD,
} from "../servers/_history-tracker";
import { observeToolCall } from "../servers/_miss-tracker";
import { readStdin } from "./pretooluse-common";
import { homeWithOverride } from "../servers/_home.ts";
// logMultiTurnStaleEvent removed in v1.30 (1.5) — multi_turn_stale_estimate was never populated.

// ---------------------------------------------------------------------------
// Tools to track
// ---------------------------------------------------------------------------

const TRACKED_TOOLS = new Set([
  "Read",
  "Grep",
  "mcp__ashlr-efficiency__ashlr__read",
  "mcp__ashlr-efficiency__ashlr__grep",
  "mcp__plugin_ashlr_ashlr__ashlr__read",
  "mcp__plugin_ashlr_ashlr__ashlr__grep",
  "ashlr__read",
  "ashlr__grep",
]);

/** How many recent history entries to scan for duplicate output. */
const DEDUP_LOOKBACK_TURNS = 8;

type ToolClass = "read" | "grep" | "other";

/** Read↔ashlr__read and Grep↔ashlr__grep dedupe against each other. */
function toolClass(toolName: string): ToolClass {
  const t = toolName.toLowerCase();
  if (t === "read" || t.endsWith("ashlr__read")) return "read";
  if (t === "grep" || t.endsWith("ashlr__grep")) return "grep";
  return "other";
}

// ---------------------------------------------------------------------------
// Dedupe stats (bytesSaved accumulation)
// ---------------------------------------------------------------------------

export function dedupStatsPath(homeDir: string): string {
  return join(homeDir, ".ashlr", "dedupe-stats.json");
}

export interface DedupeStats {
  bytesSaved: number;
  dedupeCount: number;
}

function accumulateBytesSaved(bytes: number, homeDir: string): void {
  try {
    const p = dedupStatsPath(homeDir);
    let stats: DedupeStats = { bytesSaved: 0, dedupeCount: 0 };
    try {
      if (existsSync(p)) stats = JSON.parse(readFileSync(p, "utf-8")) as DedupeStats;
    } catch {
      // Corrupt stats file: start over.
    }
    stats.bytesSaved += bytes;
    stats.dedupeCount += 1;
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, JSON.stringify(stats), "utf-8");
  } catch {
    // Best-effort.
  }
}

/**
 * Elision note when `content` repeats a same-class result from the last
 * DEDUP_LOOKBACK_TURNS entries of `history` (which must not yet contain this
 * call), else null.
 */
function dedupeNote(toolName: string, content: string, history: HistoryEntry[], homeDir: string): string | null {
  if (!content || history.length === 0) return null;
  const klass = toolClass(toolName);
  if (klass === "other") return null;
  const contentHash = sha8(content);
  const match = history
    .slice(Math.max(0, history.length - DEDUP_LOOKBACK_TURNS))
    .find((e) => toolClass(e.tool) === klass && e.contentSha8 === contentHash);
  if (!match) return null;
  const contentBytes = Buffer.byteLength(content, "utf-8");
  accumulateBytesSaved(contentBytes, homeDir);
  return (
    `[ashlr-dedupe] identical to turn ${match.turn} result ` +
    `(sha8=${contentHash}); content elided to save ${contentBytes}B`
  );
}

// ---------------------------------------------------------------------------
// Pre-compaction nudge constants
// ---------------------------------------------------------------------------

/** Token estimate heuristic: 4 bytes per token. */
const BYTES_PER_TOKEN = 4;

/** Fire the pre-compaction nudge when estimated tokens exceed this. */
const PRECOMPACT_TOKEN_THRESHOLD = 65_000;

/** Assumed auto-compact ceiling (used for percentage display). */
const AUTOCOMPACT_TOKEN_CEILING = 80_000;

// ---------------------------------------------------------------------------
// Pre-compaction nudge state (once-per-session file flag)
// ---------------------------------------------------------------------------

function precompactNudgePath(homeDir: string, sessionId: string): string {
  return join(homeDir, ".ashlr", "precompact-fired", sessionId);
}

function hasPrecompactNudgeFired(sessionId: string, homeDir: string): boolean {
  try {
    return existsSync(precompactNudgePath(homeDir, sessionId));
  } catch {
    return false;
  }
}

function markPrecompactNudgeFired(sessionId: string, homeDir: string): void {
  try {
    const p = precompactNudgePath(homeDir, sessionId);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, String(Date.now()), "utf-8");
  } catch {
    // Best-effort.
  }
}

// ---------------------------------------------------------------------------
// Stale nudge state
// ---------------------------------------------------------------------------

function staleNudgePath(homeDir: string): string {
  return join(homeDir, ".ashlr", "stale-nudge-state.json");
}

interface StaleNudgeState {
  sessionId: string;
  firedAt: number;
}

function hasNudgeFiredThisSession(sessionId: string, homeDir: string): boolean {
  try {
    const p = staleNudgePath(homeDir);
    if (!existsSync(p)) return false;
    const raw = JSON.parse(readFileSync(p, "utf-8")) as Partial<StaleNudgeState>;
    return raw.sessionId === sessionId;
  } catch {
    return false;
  }
}

function markNudgeFired(sessionId: string, homeDir: string, now: number): void {
  try {
    const p = staleNudgePath(homeDir);
    mkdirSync(dirname(p), { recursive: true });
    const state: StaleNudgeState = { sessionId, firedAt: now };
    writeFileSync(p, JSON.stringify(state), "utf-8");
  } catch {
    // Best-effort.
  }
}

// ---------------------------------------------------------------------------
// Result content extraction
// ---------------------------------------------------------------------------

function extractContent(payload: Record<string, unknown>): string {
  const result = payload.tool_result ?? payload.tool_response ?? payload.tool_output;
  if (result == null) return "";
  if (typeof result === "string") return result;
  try { return JSON.stringify(result); } catch { return ""; }
}

// ---------------------------------------------------------------------------
// Hook output type
// ---------------------------------------------------------------------------

interface HookOutput {
  hookSpecificOutput: {
    hookEventName: "PostToolUse";
    additionalContext?: string;
  };
}

function passThrough(): HookOutput {
  return { hookSpecificOutput: { hookEventName: "PostToolUse" } };
}

// ---------------------------------------------------------------------------
// Main decision function (exported for tests)
// ---------------------------------------------------------------------------

export interface ProcessOpts {
  home?: string;
  sessionId?: string;
  now?: number;
}

export function decide(
  payload: Record<string, unknown>,
  opts: ProcessOpts = {},
): HookOutput {
  if (process.env.ASHLR_SESSION_LOG === "0") return passThrough();

  const toolName = payload?.tool_name;
  if (typeof toolName !== "string" || !TRACKED_TOOLS.has(toolName)) {
    return passThrough();
  }

  const homeDir =
    opts.home ??
    (homeWithOverride());
  const sessionId = opts.sessionId ?? resolveSessionId();
  const now = opts.now ?? Date.now();

  // Parse the session history once; every step below reuses it.
  const history = readHistory(sessionId, homeDir);
  const content = extractContent(payload);
  const contentBytes = Buffer.byteLength(content, "utf-8");
  const notes: string[] = [];

  // Dedupe runs before this call is recorded so it can never match itself.
  const dedupe = dedupeNote(toolName, content, history, homeDir);
  if (dedupe) notes.push(dedupe);

  // Miss tracking (self-tuning P1): turn index of this call = entries so far.
  const missOutcome = observeToolCall(
    toolName, payload.tool_input, history.length, sessionId, homeDir,
    process.cwd(), contentBytes, now,
  );
  // Rare paths: load the tuner and telemetry modules only when they run.
  if (missOutcome) (require("../servers/_tuner") as typeof import("../servers/_tuner")).tuneRepo(homeDir);

  // Record this result in the history JSONL; mirror it in memory.
  const entry = recordResult(toolName, content, sessionId, homeDir, now, history.length);
  if (entry) history.push(entry);

  notes.push(...nudges(history, sessionId, homeDir, now));
  return notes.length > 0
    ? { hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: notes.join("\n\n") } }
    : passThrough();
}

/** The once-per-session pre-compaction nudge, else the stale-bytes nudge. */
function nudges(history: HistoryEntry[], sessionId: string, homeDir: string, now: number): string[] {
  // -------------------------------------------------------------------------
  // 2B — Pre-compaction nudge: warn once when cumulative bytes approach
  //       the auto-compact ceiling (~80K tokens).
  // -------------------------------------------------------------------------
  if (!hasPrecompactNudgeFired(sessionId, homeDir)) {
    try {
      const cumulativeBytes = history.reduce((acc, e) => acc + e.sizeBytes, 0);
      const estimatedTokens = Math.floor(cumulativeBytes / BYTES_PER_TOKEN);
      if (estimatedTokens > PRECOMPACT_TOKEN_THRESHOLD) {
        const pct = Math.min(100, Math.round((estimatedTokens / AUTOCOMPACT_TOKEN_CEILING) * 100));
        markPrecompactNudgeFired(sessionId, homeDir);
        try {
          (require("../servers/_telemetry") as typeof import("../servers/_telemetry")).logPreCompactionNudgeEvent({ cumulativeBytes, estimatedTokens, pct });
        } catch {
          // Telemetry never blocks.
        }
        return [
          `[ashlr] context approaching auto-compact (~${pct}% of 80K). ` +
            `Run /ashlr-compact now to dedupe stale results before lag hits.`,
        ];
      }
    } catch {
      // Best-effort — never block tool call.
    }
  }

  // -------------------------------------------------------------------------
  // Stale-result nudge (original behaviour)
  // -------------------------------------------------------------------------

  if (hasNudgeFiredThisSession(sessionId, homeDir)) return [];

  const { staleBytes, staleResults } = staleByteTotal(sessionId, homeDir, history);
  if (staleBytes < STALE_BYTES_NUDGE_THRESHOLD) return [];

  // Fire the once-per-session adaptive nudge.
  markNudgeFired(sessionId, homeDir, now);

  const staleKb = Math.round(staleBytes / 1024);
  return [
    `[ashlr] ~${staleKb} KB of stale tool output is accumulating in this session ` +
      `(${staleResults} result${staleResults === 1 ? "" : "s"} from 5+ turns ago). ` +
      `Run \`/ashlr-compact\` to surface a recompression plan.`,
  ];
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  let payload: Record<string, unknown> = {};
  try {
    const raw = await readStdin();
    if (raw.trim()) payload = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    process.stdout.write(JSON.stringify(passThrough()));
    return;
  }
  try {
    process.stdout.write(JSON.stringify(decide(payload)));
  } catch {
    process.stdout.write(JSON.stringify(passThrough()));
  }
}

if (import.meta.main) {
  await main();
}
