/**
 * session-log.ts — shared reader for `~/.ashlr/session-log.jsonl`.
 *
 * session-resume and session-log-report used to carry identical copies of
 * the record shape, the line reader and the tolerant JSON parser.
 */

import { existsSync, readFileSync } from "fs";
import { join } from "path";

/** One line of `session-log.jsonl` (written by servers/_events.ts). */
export interface SessionLogRecord {
  ts: string;
  agent: string;
  event: string;
  tool: string;
  cwd: string;
  session: string;
  input_size: number;
  output_size: number;
  // session_end extras
  calls?: number;
  tokens_saved?: number;
  started_at?: string;
  // fallback/escalate/noop extras (from _events.ts)
  reason?: string;
}

/** Path to `~/.ashlr/session-log.jsonl` (or a rotation suffix of it). */
export function sessionLogPath(home: string, suffix = ""): string {
  return join(home, ".ashlr", `session-log.jsonl${suffix}`);
}

/** Read non-empty lines from a file, optionally capping at `limit`. [] on any error. */
export function readSessionLogLines(path: string, limit?: number): string[] {
  try {
    if (!existsSync(path)) return [];
    const raw = readFileSync(path, "utf-8");
    const lines = raw.split("\n").filter((l) => l.trim().length > 0);
    return limit ? lines.slice(0, limit) : lines;
  } catch {
    return [];
  }
}

/** Parse JSONL lines into records, skipping malformed lines and non-records. */
export function parseSessionLogRecords(lines: string[]): SessionLogRecord[] {
  const out: SessionLogRecord[] = [];
  for (const line of lines) {
    try {
      const r = JSON.parse(line) as Partial<SessionLogRecord>;
      // Require at minimum ts + event to be parseable.
      if (typeof r.ts !== "string" || typeof r.event !== "string") continue;
      out.push({
        ts: r.ts,
        agent: r.agent ?? "unknown",
        event: r.event,
        tool: r.tool ?? "unknown",
        cwd: r.cwd ?? "",
        session: r.session ?? "",
        input_size: typeof r.input_size === "number" ? r.input_size : 0,
        output_size: typeof r.output_size === "number" ? r.output_size : 0,
        calls: r.calls,
        tokens_saved: r.tokens_saved,
        started_at: r.started_at,
        reason: r.reason,
      });
    } catch {
      // skip malformed
    }
  }
  return out;
}
