#!/usr/bin/env bun
/**
 * session-log-append.ts — Cross-platform replacement for session-log-append.sh.
 *
 * Appends one JSONL line per tool invocation to ~/.ashlr/session-log.jsonl.
 * Schema: { ts, agent, event, tool, cwd, session, input_size, output_size }
 *
 * Rules:
 *   - Never block the agent. All failures are silently swallowed.
 *   - Self-rotate: if the file passes 10 MB rename to .jsonl.1.
 *   - Honor ASHLR_SESSION_LOG=0 as a kill switch.
 *
 * `decide(payload)` does the append. hooks.json runs it `--inline`, sharing
 * one bun process with the other PostToolUse hooks; started as a script (Codex
 * hooks, tests) it reads stdin itself.
 */

import { mkdirSync, statSync, renameSync, appendFileSync } from "fs";
import { homedir } from "os";
import { join } from "path";
import { readStdin } from "./pretooluse-common";

const LOG_DIR = join(
  process.env.HOME ?? process.env.USERPROFILE ?? homedir(),
  ".ashlr",
);
const LOG_FILE = join(LOG_DIR, "session-log.jsonl");
const ROTATED_1 = LOG_FILE + ".1";
const ROTATED_2 = LOG_FILE + ".2";
const MAX_BYTES = 10 * 1024 * 1024; // 10 MB

function agentName(): string {
  const host = process.env.ASHLR_MCP_HOST?.trim();
  if (host) return host;
  return "claude-code";
}

function sizeOf(v: unknown): number {
  if (v == null) return 0;
  if (typeof v === "string") return Buffer.byteLength(v, "utf-8");
  try {
    return Buffer.byteLength(JSON.stringify(v), "utf-8");
  } catch {
    return 0;
  }
}

/** Append one record for `payload`. Never throws, never answers the host. */
export function decide(payload: unknown): undefined {
  if (process.env.ASHLR_SESSION_LOG === "0") return;
  try {
    mkdirSync(LOG_DIR, { recursive: true });
  } catch {
    return;
  }

  // Rotate if over cap. Cascade .jsonl.1 → .jsonl.2 first so the prior
  // rotation isn't silently clobbered when the fresh log passes the cap again.
  try {
    const st = statSync(LOG_FILE);
    if (st.size >= MAX_BYTES) {
      try {
        try { renameSync(ROTATED_1, ROTATED_2); } catch { /* no prior .1 */ }
        renameSync(LOG_FILE, ROTATED_1);
      } catch {
        /* best-effort */
      }
    }
  } catch {
    /* file doesn't exist yet */
  }

  const p = (payload ?? {}) as Record<string, unknown>;
  const sessRaw =
    (typeof p.session_id === "string" ? p.session_id : "") ||
    process.env.ASHLR_SESSION_ID ||
    process.env.CLAUDE_SESSION_ID ||
    "";
  let session = sessRaw;
  if (!session) {
    const seed = `${process.cwd()}:${process.pid}`;
    let h = 0;
    for (let i = 0; i < seed.length; i++) {
      h = ((h << 5) - h + seed.charCodeAt(i)) | 0;
    }
    session = `h${(h >>> 0).toString(16)}`;
  }

  const rec = {
    ts: new Date().toISOString(),
    agent: agentName(),
    event: "tool_call",
    tool: typeof p.tool_name === "string" ? p.tool_name : "unknown",
    cwd: process.cwd(),
    session,
    input_size: sizeOf(p.tool_input),
    output_size: sizeOf(p.tool_result ?? p.tool_response),
  };

  try {
    appendFileSync(LOG_FILE, JSON.stringify(rec) + "\n", "utf-8");
  } catch {
    /* best-effort */
  }
}

if (import.meta.main) {
  let payload: unknown = {};
  try {
    const raw = await readStdin();
    if (raw) payload = JSON.parse(raw);
  } catch {
    /* unparseable payload: log the call with defaults */
  }
  decide(payload);
  process.exit(0);
}
