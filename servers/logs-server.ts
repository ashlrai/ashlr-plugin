#!/usr/bin/env bun
/**
 * ashlr-logs MCP server.
 *
 * Exposes ashlr__logs — a token-efficient log tail. Reads the last N lines
 * of a log file (or glob), detects severity with a suite of common patterns
 * (bracketed [ERROR], bare "error:", Python tracebacks, JSON {"level":...}),
 * optionally filters by level and/or timestamp, and collapses runs of
 * identical lines into "(42x) same message".
 *
 * Savings are persisted to the shared ~/.ashlr/stats.json.
 */

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { closeSync, existsSync, openSync, readSync, statSync } from "fs";
import { join, isAbsolute } from "path";
import { summarizeIfLarge, PROMPTS, confidenceBadge, confidenceTier } from "./_summarize";
import { recordSaving } from "./_stats";
import { logEvent } from "./_events";
import { describeToolFailure, unknownToolResult } from "./_tool-base";
import { CliError } from "../scripts/lib/cli-errors";

// ---------------------------------------------------------------------------
// Last-N-lines reader. Seeks from end of file and reads 64KB chunks backward
// until we've accumulated enough newlines or we hit BOF.
// ---------------------------------------------------------------------------

function readLastLines(absPath: string, nLines: number): string[] {
  const fd = openSync(absPath, "r");
  try {
    const size = statSync(absPath).size;
    const chunk = 64 * 1024;
    let offset = size;
    let buf = Buffer.alloc(0);
    let newlines = 0;
    while (offset > 0 && newlines <= nLines) {
      const toRead = Math.min(chunk, offset);
      offset -= toRead;
      const b = Buffer.alloc(toRead);
      readSync(fd, b, 0, toRead, offset);
      buf = Buffer.concat([b, buf]);
      for (let i = 0; i < b.length; i++) if (b[i] === 10) newlines++;
    }
    const text = buf.toString("utf-8");
    // CRLF logs (Windows services, many Java/.NET apps) must not leak "\r"
    // into every rendered line.
    const all = text.split(/\r?\n/);
    // Trim trailing empty (file ended with a newline).
    if (all.length && all[all.length - 1] === "") all.pop();
    if (all.length <= nLines) return all;
    return all.slice(all.length - nLines);
  } finally {
    try { closeSync(fd); } catch { /* ignore */ }
  }
}

// ---------------------------------------------------------------------------
// Level detection
// ---------------------------------------------------------------------------

type Level = "error" | "warn" | "info" | "debug" | "unknown";

// Ordered from most-specific to most-generic. The JSON-log detector runs
// first because logfmt/JSON lines can contain the word "error" as data and
// we want the explicit `level` field to win.
const LEVEL_PATTERNS: Array<{ level: Level; re: RegExp }> = [
  // JSON logs: "level":"error" or 'level':'error'
  { level: "error", re: /"level"\s*:\s*"(?:error|fatal|critical)"/i },
  { level: "warn",  re: /"level"\s*:\s*"(?:warn(?:ing)?)"/i },
  { level: "info",  re: /"level"\s*:\s*"info"/i },
  { level: "debug", re: /"level"\s*:\s*"(?:debug|trace)"/i },
  // logfmt: level=error
  { level: "error", re: /\blevel=(?:error|fatal|critical)\b/i },
  { level: "warn",  re: /\blevel=warn(?:ing)?\b/i },
  { level: "info",  re: /\blevel=info\b/i },
  { level: "debug", re: /\blevel=(?:debug|trace)\b/i },
  // Bracketed: [ERROR] [WARN] [INFO]
  { level: "error", re: /\[(?:ERROR|ERR|FATAL|CRITICAL)\]/ },
  { level: "warn",  re: /\[(?:WARN|WARNING)\]/ },
  { level: "info",  re: /\[INFO\]/ },
  { level: "debug", re: /\[(?:DEBUG|TRACE)\]/ },
  // Python tracebacks always imply an error context.
  { level: "error", re: /^Traceback \(most recent call last\):/ },
  // Bare colon-prefixed: ERROR: / error: (at line start or after timestamp).
  { level: "error", re: /(?:^|\s)(?:ERROR|ERR|FATAL|CRITICAL):/ },
  { level: "warn",  re: /(?:^|\s)(?:WARN|WARNING):/ },
  { level: "info",  re: /(?:^|\s)INFO:/ },
  // Lowercased variants common in many frameworks.
  { level: "error", re: /(?:^|\s)error:/ },
  { level: "warn",  re: /(?:^|\s)warn(?:ing)?:/ },
  // Isolated whole-word uppercase token — weakest signal, last resort.
  { level: "error", re: /(?<![A-Za-z])ERROR(?![A-Za-z])/ },
  { level: "warn",  re: /(?<![A-Za-z])WARN(?:ING)?(?![A-Za-z])/ },
];

function detectLevel(line: string): Level {
  for (const { level, re } of LEVEL_PATTERNS) {
    if (re.test(line)) return level;
  }
  return "unknown";
}

// ---------------------------------------------------------------------------
// Timestamp parsing (best-effort). Returns ms-epoch or null.
// ---------------------------------------------------------------------------

const TS_PATTERNS: RegExp[] = [
  // ISO 8601: 2026-04-14T12:34:56(.789)?(Z|+00:00)?
  /\b(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)\b/,
  // Slashy: 2026/04/14 12:34:56
  /\b(\d{4}\/\d{2}\/\d{2}\s+\d{2}:\d{2}:\d{2})\b/,
];

function parseTimestamp(line: string): number | null {
  for (const re of TS_PATTERNS) {
    const m = line.match(re);
    if (m) {
      const iso = m[1]!.replace(" ", "T").replace(/\//g, "-");
      const t = Date.parse(iso);
      if (!Number.isNaN(t)) return t;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

export interface LogsArgs {
  path: string;
  lines?: number;
  level?: "all" | "error" | "warn" | "error+warn";
  since?: string;
  dedupe?: boolean;
  cwd?: string;
  bypassSummary?: boolean;
}

async function resolvePath(input: string, cwd: string): Promise<string[]> {
  // Detect glob characters.
  if (/[*?\[]/.test(input)) {
    const results: string[] = [];
    // Files only: a directory match used to surface as an EISDIR "read error"
    // block and inflate the file count.
    for await (const path of new Bun.Glob(input).scan({ cwd, absolute: true, onlyFiles: true })) {
      results.push(path);
    }
    return results;
  }
  const abs = isAbsolute(input) ? input : join(cwd, input);
  return [abs];
}

export async function ashlrLogs(args: LogsArgs): Promise<string> {
  if (!args.path) {
    throw new CliError({
      what: "'path' is required",
      why: "ashlr__logs tails one log file (or glob) and none was given",
      fix: 'call ashlr__logs with {"path": "<log file or glob>"}, e.g. {"path": "logs/*.log", "lines": 100}',
    });
  }
  const cwd = args.cwd ?? process.cwd();
  const nLines = typeof args.lines === "number" && args.lines > 0 ? args.lines : 200;
  const levelFilter = args.level ?? "all";
  const dedupe = args.dedupe !== false;

  const sinceMs = args.since ? Date.parse(args.since) : null;
  if (args.since && Number.isNaN(sinceMs as number)) {
    throw new CliError({
      what: `'since' is not a parseable ISO timestamp: ${args.since}`,
      why: "Date.parse could not read it — the filter compares line timestamps against it",
      fix: 'pass an ISO 8601 timestamp like "2026-01-01T00:00:00Z" (or omit since to tail without a time filter)',
    });
  }

  const paths = await resolvePath(args.path, cwd);
  const existing = paths.filter((p) => existsSync(p));
  if (existing.length === 0) {
    throw new CliError({
      what: `no files matched: ${args.path}`,
      why: "the path or glob resolved to nothing that exists on disk (relative paths resolve from cwd)",
      fix: `list the folder with ashlr__ls {"path": "${isAbsolute(args.path) ? args.path.replace(/[/\\][^/\\]+$/, "") || "." : (args.cwd ?? ".")}"} to see what is there, then retry with an existing file or a wider glob`,
    });
  }

  const blocks: string[] = [];
  let totalRawBytes = 0;
  let totalErrors = 0;

  for (const p of existing) {
    let lines: string[];
    try {
      lines = readLastLines(p, nLines);
    } catch (err) {
      blocks.push(`logs \u00b7 ${p} \u00b7 read error: ${(err as Error).message}`);
      continue;
    }
    const rawBytesForFile = lines.reduce((s, l) => s + l.length + 1, 0);
    totalRawBytes += rawBytesForFile;

    // Filter + level-tag pass.
    interface Tagged { raw: string; level: Level; ts: number | null }
    const tagged: Tagged[] = [];
    let errCount = 0;
    let warnCount = 0;
    for (const raw of lines) {
      let level: Level;
      let ts: number | null = null;
      try {
        level = detectLevel(raw);
      } catch {
        level = "unknown";
      }
      try {
        ts = parseTimestamp(raw);
      } catch {
        ts = null;
      }
      if (level === "error") errCount++;
      else if (level === "warn") warnCount++;

      if (sinceMs !== null) {
        // Skip lines with no parseable ts (don't fail the whole call).
        if (ts === null) continue;
        if (ts < (sinceMs as number)) continue;
      }

      if (levelFilter === "error" && level !== "error") continue;
      if (levelFilter === "warn" && level !== "warn") continue;
      if (levelFilter === "error+warn" && level !== "error" && level !== "warn") continue;

      tagged.push({ raw, level, ts });
    }

    totalErrors += errCount;

    // Dedupe consecutive identical lines.
    const out: string[] = [];
    if (dedupe) {
      let i = 0;
      while (i < tagged.length) {
        let j = i + 1;
        while (j < tagged.length && tagged[j]!.raw === tagged[i]!.raw) j++;
        const run = j - i;
        if (run > 1) {
          // Find a reasonable place to inject the multiplier prefix.
          // We prepend "(NxX) " after any timestamp/level prefix we can detect.
          out.push(`(${run}\u00d7) ${tagged[i]!.raw}`);
        } else {
          out.push(tagged[i]!.raw);
        }
        i = j;
      }
    } else {
      for (const t of tagged) out.push(t.raw);
    }

    const header = `logs \u00b7 ${p} \u00b7 ${lines.length} lines scanned \u00b7 ${errCount} errors \u00b7 ${warnCount} warnings`;
    blocks.push(header + "\n\n" + out.join("\n"));
  }

  let body = blocks.join("\n\n---\n\n");

  // LLM summarization: trigger when raw tail is large OR many errors detected.
  const trigger = totalRawBytes > 16_384 || totalErrors > 5;
  if (trigger && !args.bypassSummary) {
    const s = await summarizeIfLarge(body, {
      toolName: "ashlr__logs",
      systemPrompt: PROMPTS.logs,
      bypass: false,
      // Force summarization on trigger even if body is below default threshold
      // (e.g. many short error lines exceed errorCount but not 16KB).
      thresholdBytes: 1,
    });
    body = s.text;
  }

  const footer = `\n\n[ashlr__logs \u00b7 ${existing.length} file${existing.length === 1 ? "" : "s"}]`;
  const text = body + footer;

  const logsRawBytes = Math.max(totalRawBytes, body.length);
  await recordSaving(logsRawBytes, text.length, "ashlr__logs");

  const logsBadgeOpts = {
    toolName: "ashlr__logs",
    rawBytes: logsRawBytes,
    outputBytes: text.length,
  };
  if (confidenceTier(logsBadgeOpts) === "low") {
    await logEvent("tool_low_confidence_shipped", { tool: "ashlr__logs", reason: "low-confidence" });
  }
  return text + confidenceBadge(logsBadgeOpts);
}

// ---------------------------------------------------------------------------
// MCP wiring
// ---------------------------------------------------------------------------

const server = new Server(
  { name: "ashlr-logs", version: "0.1.0" },
  { capabilities: { tools: {} } },
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: "ashlr__logs",
      description:
        "Tail a log file efficiently. Reads the last N lines (default 200), detects severity from bracketed tags, bare prefixes, JSON/logfmt level fields, and Python tracebacks, filters by level and/or ISO timestamp, and collapses runs of identical consecutive lines into '(42x) ...'. Supports glob paths. Lines with no parseable timestamp are skipped (never fatal) when 'since' is set.",
      inputSchema: {
        type: "object",
        properties: {
          path: { type: "string", description: "Log file path (supports glob)" },
          lines: { type: "number", description: "Tail window (default 200)" },
          level: {
            type: "string",
            description: "Filter: 'all' (default) | 'error' | 'warn' | 'error+warn'",
          },
          since: { type: "string", description: "ISO timestamp \u2014 only lines after this" },
          dedupe: {
            type: "boolean",
            description: "Collapse repeated consecutive lines with count (default: true)",
          },
          bypassSummary: {
            type: "boolean",
            description: "If true, skip LLM summarization and return the full rendered log tail.",
          },
        },
        required: ["path"],
      },
    },
  ],
}));

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const { name, arguments: args } = req.params;
  try {
    if (name === "ashlr__logs") {
      const text = await ashlrLogs((args ?? {}) as unknown as LogsArgs);
      return { content: [{ type: "text", text }] };
    }
    return { content: unknownToolResult(name, ["ashlr__logs"]).content, isError: true };
  } catch (err) {
    // A caller's mistake answers with the shared what/why/fix text; a real
    // crash keeps the legacy `ashlr__logs error:` line.
    const failure = describeToolFailure("ashlr__logs", err);
    const message = err instanceof Error ? err.message : String(err);
    return { content: [{ type: "text", text: failure.expected ? failure.text : `ashlr__logs error: ${message}` }], isError: true };
  }
});

if (import.meta.main) {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
