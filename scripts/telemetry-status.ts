#!/usr/bin/env bun
/**
 * telemetry-status.ts — Telemetry snapshot for /ashlr-status --telemetry.
 *
 * Reports:
 *   - LLM provider that would be selected right now
 *   - Embedding cache: total entries + last-100 hit rate
 *   - Genome: sections present + last-50 grep fire-rate
 *   - Block→ashlr conversion ratio (24h rolling)
 *
 * Contract: always exit 0. No external dependencies beyond the ashlr data
 * files already present on disk. Falls back to "—" for any missing data.
 */

import { existsSync, readFileSync, readdirSync } from "fs";
import { join } from "path";
import { isTelemetryEnabled, readTelemetryBuffer } from "../servers/_telemetry";
import { readHookTimingsDetailed } from "./hook-timing-reader.ts";
import { home as homeDir } from "../servers/_home.ts";

const HOME = homeDir();
const ASHLR_DIR = join(HOME, ".ashlr");

// ---------------------------------------------------------------------------
// LLM provider detection
// ---------------------------------------------------------------------------

function detectLlmProvider(): string {
  // Anthropic: ANTHROPIC_API_KEY set in env, or ~/.claude/credentials.json
  if (process.env.ANTHROPIC_API_KEY) {
    return "anthropic (ANTHROPIC_API_KEY set)";
  }
  try {
    const credPath = join(HOME, ".claude", "credentials.json");
    if (existsSync(credPath)) {
      const creds = JSON.parse(readFileSync(credPath, "utf-8")) as Record<string, unknown>;
      if (creds.anthropicApiKey || creds.ANTHROPIC_API_KEY) {
        return "anthropic (credentials.json)";
      }
    }
  } catch {
    // ignore
  }

  // ONNX: check for onnxruntime-node availability
  try {
    require.resolve("onnxruntime-node");
    return "onnx (bundled runtime)";
  } catch {
    // not available
  }

  // Local: check for Ollama or LM Studio
  const ollamaUrl = process.env.ASHLR_EMBED_URL ?? "http://localhost:11434";
  if (ollamaUrl.includes("11434")) {
    return "local/ollama (if running) → snipCompact fallback";
  }

  return "snipCompact-only (no LLM provider configured)";
}

// ---------------------------------------------------------------------------
// Embedding cache stats
// ---------------------------------------------------------------------------

export function readEmbedCacheStats(ashlrDir: string = ASHLR_DIR): { totalEntries: number; last100HitRate: string } {
  let totalEntries = 0;
  let last100HitRate = "—";

  // Total entries from embed-calibration.jsonl (each line = one lookup)
  try {
    const calPath = join(ashlrDir, "embed-calibration.jsonl");
    if (existsSync(calPath)) {
      const lines = readFileSync(calPath, "utf-8")
        .split("\n")
        .filter((l) => l.trim());
      totalEntries = lines.length;

      // Last 100 calls hit rate
      const last100 = lines.slice(-100);
      if (last100.length > 0) {
        let hits = 0;
        for (const line of last100) {
          try {
            const r = JSON.parse(line) as { hit?: boolean };
            if (r.hit === true) hits++;
          } catch {
            // skip
          }
        }
        const rate = Math.round((hits / last100.length) * 100);
        last100HitRate = `${rate}%`;
      }
    }
  } catch {
    // ignore
  }

  return { totalEntries, last100HitRate };
}

// ---------------------------------------------------------------------------
// Genome stats
// ---------------------------------------------------------------------------

/**
 * True for an ashlr__grep call record. The PostToolUse hook
 * (hooks/session-log-append.ts) logs the host's full tool name, e.g.
 * `mcp__plugin_ashlr_ashlr__ashlr__grep`, so a bare `=== "ashlr__grep"`
 * check never matches a real call.
 */
function isGrepCall(r: { event?: unknown; tool?: unknown }): boolean {
  if (r.event !== "tool_call" || typeof r.tool !== "string") return false;
  return r.tool === "ashlr__grep" || r.tool.endsWith("__ashlr__grep");
}

export function readGenomeStats(
  cwd: string = process.cwd(),
  ashlrDir: string = ASHLR_DIR,
): { sections: string; fireRate: string } {
  // Sections live in subfolders (knowledge/, vision/, milestones/, ...), so
  // count .md files recursively; a top-level-only count reports 0 for every
  // genome /ashlr-genome-init writes.
  let sections = "—";
  const genomePath = join(cwd, ".ashlrcode", "genome");
  if (existsSync(genomePath)) {
    try {
      const files = readdirSync(genomePath, { recursive: true, withFileTypes: true });
      sections = `${files.filter((f) => f.isFile() && f.name.endsWith(".md")).length}`;
    } catch {
      sections = "present (count unavailable)";
    }
  } else {
    sections = "0 (no genome — run /ashlr-genome-init)";
  }

  // Fire rate: genome-routed share of the last 50 ashlr__grep calls in
  // session-log.jsonl. Calls come from the hook's tool_call records; routes
  // from the server's genome_route_taken events.
  let fireRate = "—";
  try {
    const logPath = join(ashlrDir, "session-log.jsonl");
    if (existsSync(logPath)) {
      const records: { event?: unknown; tool?: unknown }[] = [];
      for (const l of readFileSync(logPath, "utf-8").split("\n")) {
        if (!l.trim()) continue;
        try {
          const r = JSON.parse(l) as unknown;
          if (r && typeof r === "object") records.push(r as { event?: unknown; tool?: unknown });
        } catch {
          // skip malformed line
        }
      }

      const callIdx: number[] = [];
      records.forEach((r, i) => { if (isGrepCall(r)) callIdx.push(i); });
      const window = callIdx.slice(-50);
      if (window.length > 0) {
        // The server logs genome_route_taken before the hook logs that call,
        // so the window opens just after the newest call left out of it.
        const before = callIdx.length > window.length ? callIdx[callIdx.length - window.length - 1]! + 1 : 0;
        const routed = records
          .slice(before)
          .filter((r) => r.event === "genome_route_taken").length;
        // Orphan route events (a hook that did not fire) must not push past 100%.
        fireRate = `${Math.min(100, Math.round((routed / window.length) * 100))}%`;
      }
    }
  } catch {
    // ignore
  }

  return { sections, fireRate };
}

// ---------------------------------------------------------------------------
// Block→ashlr conversion ratio (24h)
// ---------------------------------------------------------------------------

export function readConversionRatio(
  homeDir: string = HOME,
  nowMs: number = Date.now(),
): string {
  const windowMs = 24 * 60 * 60 * 1000;
  const cutoff = nowMs - windowMs;
  let blocks = 0;
  let converted = 0;

  // Blocks from hook-timings.jsonl (outcome === "block")
  const timingRead = readHookTimingsDetailed({
    path: join(homeDir, ".ashlr", "hook-timings.jsonl"),
    sinceMs: cutoff,
  });
  for (const r of timingRead.rows) {
    const ts = typeof r.ts === "string" ? Date.parse(r.ts) : 0;
    if (Number.isFinite(ts) && ts >= cutoff && r.outcome === "block") blocks++;
  }

  // Conversions from session-log.jsonl (event === "tool_called_after_block")
  try {
    const logPath = join(homeDir, ".ashlr", "session-log.jsonl");
    if (existsSync(logPath)) {
      const lines = readFileSync(logPath, "utf-8").split("\n").filter((l) => l.trim());
      for (const line of lines) {
        try {
          const r = JSON.parse(line) as { ts?: string; event?: string };
          const ts = typeof r.ts === "string" ? Date.parse(r.ts) : 0;
          if (Number.isFinite(ts) && ts >= cutoff && r.event === "tool_called_after_block") {
            converted++;
          }
        } catch {
          // skip
        }
      }
    }
  } catch {
    // ignore
  }

  if (timingRead.coverage === "partial") {
    return "— unavailable (partial hook-timing coverage; 24h)";
  }
  if (blocks === 0 && converted === 0) return "— (no data yet)";
  const rate = blocks > 0 ? Math.round((converted / blocks) * 100) : 0;
  return `${blocks} blocks / ${converted} converted = ${rate}% (24h)`;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Opt-in telemetry status
// ---------------------------------------------------------------------------

function readOptInTelemetryStatus(): string {
  const enabled = isTelemetryEnabled(HOME);
  if (!enabled) {
    return "OFF (default) · to enable: ASHLR_TELEMETRY=on or config.json { \"telemetry\": \"opt-in\" }";
  }
  // Count buffered events.
  let bufferCount = 0;
  try {
    const records = readTelemetryBuffer(HOME);
    bufferCount = records.length;
  } catch {
    /* ignore */
  }
  return `ON · buffer: ${bufferCount} events · to disable: ASHLR_TELEMETRY=off`;
}

async function main(): Promise<void> {
  const provider = detectLlmProvider();
  const { totalEntries, last100HitRate } = readEmbedCacheStats();
  const { sections, fireRate } = readGenomeStats();
  const conversionRatio = readConversionRatio();
  const optInStatus = readOptInTelemetryStatus();

  const embedStr = totalEntries > 0
    ? `${totalEntries.toLocaleString()} entries · last-100 hit rate ${last100HitRate}`
    : `0 entries · ${last100HitRate}`;

  const genomeStr = `${sections} sections · last-50 grep fire-rate ${fireRate}`;

  process.stdout.write([
    "## Telemetry snapshot",
    `  llm-provider:   ${provider}`,
    `  embed-cache:    ${embedStr}`,
    `  genome:         ${genomeStr}`,
    `  block→ashlr:    ${conversionRatio}`,
    `  opt-in telemetry: ${optInStatus}`,
    "",
  ].join("\n"));
}

if (import.meta.main) {
  await main();
  process.exit(0);
}
