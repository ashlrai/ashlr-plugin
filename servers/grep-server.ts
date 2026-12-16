/**
 * grep-server — ashlr__grep tool implementation.
 *
 * Genome-aware retrieval when .ashlrcode/genome/ exists, ripgrep fallback
 * otherwise. Uses _embed-calibration for threshold constants and A/B logging.
 */

import { spawnSync } from "child_process";
import { randomInt } from "crypto";
import { readdirSync, statSync } from "fs";
import {
  formatGenomeForPrompt,
  genomeExists,
} from "@ashlr/core-efficiency";
import { retrieveCached } from "./_genome-cache";
import { retrieveCommitSections, formatCommitsForPrompt } from "./_genome-commits";
import { loadSectionFreshnessMap, decorateGenomeOutputWithFreshness } from "./_genome-freshness";
import { retrieveDiscoverySections, formatDiscoveriesForPrompt } from "./_genome-discoveries";
import { retrievePrSections, formatPrsForPrompt } from "./_genome-prs";
import { retrieveIssueSections, formatIssuesForPrompt } from "./_genome-issues";
import { summarizeIfLarge, PROMPTS, confidenceBadge, confidenceTier, DEFAULT_THRESHOLD_BYTES } from "./_summarize";
import { logEvent } from "./_events";
import { findParentGenome } from "../scripts/genome-link";
import { getCalibrationMultiplier } from "../scripts/read-calibration";
import { recordSaving } from "./_stats";
import { logGenomeCompressionRatioEvent } from "./_telemetry";
import { clampToCwd, primaryProjectRoot } from "./_cwd-clamp";
import { resolveRg, rgStopReason, rgTextArgs, truncateRgText } from "./_rg-text";
import { budgetScale, tunedDetail } from "./_tuner";
import { extname } from "path";
import { getEmbeddingCache } from "./_tool-base";
import { embed, upsertCorpus } from "./_embedding-model";
import { populateGenomeEmbeddings } from "./_genome-embed-populator";
import { currentSessionId } from "./_stats";
import {
  EMBED_HIT_THRESHOLD,
  projectHash,
  readCorpusDocCount,
  recordEmbedCalibration,
  computeCorpusTier,
  computeWarmThreshold,
  type CorpusTier,
} from "./_embed-calibration";
import { homeWithOverride } from "./_home.ts";
import { sha256Hex } from "./_hash";
import { CliError } from "../scripts/lib/cli-errors";

// ---------------------------------------------------------------------------
// Stale-detection counters (in-process, per session)
// ---------------------------------------------------------------------------

/** How many ripgrep fallbacks (with genome present) trigger the stale nudge. */
const STALE_NUDGE_THRESHOLD = 3;

let _staleFallbackCount = 0;
let _staleNudgeFired = false;
/** v1.34: in-process flag so the cold-corpus nudge only fires once per session. */
let _coldCorpusNudgeFired = false;

/** Reset for test isolation. */
export function _resetStaleFallbackCount(): void {
  _staleFallbackCount = 0;
  _staleNudgeFired = false;
  _coldCorpusNudgeFired = false;
}

/** Current stale fallback count (visible to tests). */
export function _getStaleFallbackCount(): number {
  return _staleFallbackCount;
}

// ---------------------------------------------------------------------------
// Warm-start background indexing (v1.24 Track E)
// ---------------------------------------------------------------------------

/**
 * Source-file extensions eligible for warm-start background indexing.
 * We stay away from generated / binary / lock files.
 */
const WARM_INDEX_EXTENSIONS = new Set([
  ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs",
  ".py", ".rb", ".go", ".rs", ".java", ".kt",
  ".md", ".mdx", ".txt", ".json",
]);

/**
 * Return up to `limit` source files from `dir` using a fast shallow scan
 * (no recursive walk — we only need a small sample, not full coverage).
 * Randomised via Fisher-Yates so repeated warm calls spread coverage.
 */
export function _sampleSourceFiles(dir: string, limit = 2): string[] {
  try {
    const entries = readdirSync(dir, { withFileTypes: true });
    const files: string[] = [];
    for (const e of entries) {
      if (!e.isFile()) continue;
      const dot = e.name.lastIndexOf(".");
      if (dot < 0) continue;
      const ext = e.name.slice(dot).toLowerCase();
      if (!WARM_INDEX_EXTENSIONS.has(ext)) continue;
      files.push(`${dir}/${e.name}`);
    }
    // Fisher-Yates shuffle (in-place), then take first `limit`.
    // CSPRNG, not Math.random — the sample order must not be predictable.
    for (let i = files.length - 1; i > 0; i--) {
      const j = randomInt(i + 1);
      const tmp = files[i]!;
      files[i] = files[j]!;
      files[j] = tmp;
    }
    return files.slice(0, limit);
  } catch {
    return [];
  }
}

/**
 * Fire-and-forget: read 1-2 random source files from `cwd`, chunk them via
 * upsertCorpus + embed, and upsert into the context DB. This grows the warm
 * corpus without blocking the grep response.
 *
 * Exported for test injection — production callers use setImmediate wrapper.
 */
export async function _warmIndexFiles(
  cwd: string,
  pHash: string,
  ctxDb: import("./_embedding-cache").ContextDb,
): Promise<void> {
  const { readFileSync } = await import("fs");
  const files = _sampleSourceFiles(cwd, 2);
  for (const filePath of files) {
    try {
      let size = 0;
      try { size = statSync(filePath).size; } catch { continue; }
      if (size === 0 || size > 200_000) continue; // skip empty / huge files
      const text = readFileSync(filePath, "utf-8").slice(0, 4000);
      if (text.length < 20) continue;
      upsertCorpus(text);
      const vec = await embed(text);
      ctxDb.upsertEmbedding({
        projectHash: pHash,
        sectionPath: `warm:${filePath}`,
        sectionText: text.slice(0, 2000),
        embedding: vec,
        embeddingDim: vec.length,
        source: "code",
      });
      void logEvent("embed_warm_index", {
        tool: "ashlr__grep",
        extra: { filePath, textLen: text.length },
      });
    } catch {
      /* best-effort — never block grep */
    }
  }
}

/**
 * Estimate total matches by shelling out to `rg -c` (count-only, small
 * output). Returns null when rg is unavailable or the call fails — callers
 * should treat null as "unknown" rather than zero.
 */
function estimateMatchCount(pattern: string, cwd: string): number | null {
  try {
    // `--` stops rg flag parsing so a caller-supplied pattern starting with
    // `-` cannot smuggle in flags like --invert-match or -uuu.
    const res = spawnSync(resolveRg(), ["-c", "--", pattern, cwd], {
      encoding: "utf-8",
      timeout: 3_000,
    });
    if (res.status !== 0 && res.status !== 1) return null; // 1 == no matches
    const out = res.stdout ?? "";
    if (!out.trim()) return 0;
    let total = 0;
    for (const line of out.split("\n")) {
      const idx = line.lastIndexOf(":");
      if (idx < 0) continue;
      const n = parseInt(line.slice(idx + 1), 10);
      if (Number.isFinite(n)) total += n;
    }
    return total;
  } catch {
    return null;
  }
}

export async function ashlrGrep(input: {
  pattern: string;
  cwd?: string;
  bypassSummary?: boolean;
  /** Q3 PR/Issue retrieval DSL — default true (no opt-in required). */
  include_prs?: boolean;
  /** Q3 PR/Issue retrieval DSL — default true. */
  include_issues?: boolean;
  /** Q3 — drop PRs/issues older than N days. undefined disables the filter. */
  since_days?: number;
}): Promise<string> {
  // Clamp input.cwd to process.cwd() — ripgrep spawns below use this path as
  // their search root, so an unclamped caller could exfiltrate /etc, /root, etc.
  // When the caller omits `cwd`, default to the user's project root rather
  // than `process.cwd()` — the MCP server's cwd is the plugin install dir,
  // and searching there returns matches inside the plugin's own source code
  // instead of the user's project.
  const resolvedCwd = input.cwd ?? primaryProjectRoot();
  const clamp = clampToCwd(resolvedCwd, "ashlr__grep");
  if (!clamp.ok) return clamp.message;
  const cwd = clamp.abs;

  // v1.30 kill-switch: ASHLR_GENOME_RETRIEVAL=off forces the bare ripgrep path
  // even when a genome and populated embedding cache exist. Use this to
  // diagnose retrieval-related regressions or to force-compare ashlr to a
  // vanilla grep call. Honors "0" and "false" as synonyms for "off".
  const retrievalKill = (process.env.ASHLR_GENOME_RETRIEVAL ?? "").trim().toLowerCase();
  const retrievalDisabled =
    retrievalKill === "off" || retrievalKill === "0" || retrievalKill === "false";

  // Prefer the local genome. If none, walk up to 4 parents (capped at $HOME).
  // The kill-switch shorts this out entirely so the rest of the function
  // behaves as if no genome were present.
  let genomeRoot: string | null = null;
  let genomeIsParent = false;
  if (!retrievalDisabled) {
    if (genomeExists(cwd)) {
      genomeRoot = cwd;
    } else {
      const parent = findParentGenome(cwd);
      if (parent) {
        genomeRoot = parent;
        genomeIsParent = true;
      }
    }
  }

  if (!genomeRoot) {
    await logEvent("tool_fallback", {
      tool: "ashlr__grep",
      reason: retrievalDisabled ? "kill-switch" : "no-genome",
    });
  }

  // ------------------------------------------------------------------
  // Embedding cache — three-tier warm-start (v1.24 Track E).
  //
  // cold (0–9 docs)  : skip cache entirely; corpus too small for reliable IDF.
  // warm (10–49 docs): consult cache with a stricter per-size gradient threshold
  //                    (0.80 at N=10, linearly easing to 0.68 at N=50).
  //                    After the response, enqueue 1-2 random files for background
  //                    chunking + embedding to grow the corpus (fire-and-forget).
  // hot  (50+ docs)  : full v1.23 behavior, threshold = EMBED_HIT_THRESHOLD (0.68).
  //
  // The `tier` field is emitted on every embed_cache_hit/miss event so Track A
  // (adaptive thresholds) can later observe whether the gradient is the right curve.
  // ------------------------------------------------------------------
  const pHash = projectHash(cwd);
  const sessionId = currentSessionId();
  let embedCachePrefix = "";
  const corpusSize = readCorpusDocCount();
  const corpusTier: CorpusTier = computeCorpusTier(corpusSize);
  // Effective threshold for this call — only meaningful for warm/hot.
  const effectiveThreshold = corpusTier === "hot" ? EMBED_HIT_THRESHOLD : computeWarmThreshold(corpusSize);
  // The kill-switch (ASHLR_GENOME_RETRIEVAL=off) disables the embedding cache
  // path AND the genome path, falling through to bare ripgrep.
  const embedCacheEnabled = corpusTier !== "cold" && !retrievalDisabled;

  // v1.34: embedMode indicator for response headers.
  const embedMode: "cold" | "warm" | "hot" | "remote" | "disabled" = retrievalDisabled
    ? "disabled"
    : (corpusTier as "cold" | "warm" | "hot");

  // v1.34: one-time cold-corpus nudge per process lifetime.
  let coldCorpusNudge = "";
  if (embedMode === "cold" && genomeRoot && !_coldCorpusNudgeFired) {
    _coldCorpusNudgeFired = true;
    coldCorpusNudge =
      `\n\n[ashlr] embedding cache is cold (${corpusSize} doc${corpusSize === 1 ? "" : "s"}) — ` +
      `run /ashlr-genome-init or set ASHLR_EMBED_URL for better retrieval.`;
  }
  try {
    const ctxDb = getEmbeddingCache();

    if (genomeRoot) {
      try {
        await populateGenomeEmbeddings(genomeRoot, { ctxDb, projectHash: pHash });
      } catch {
        // Populator must never break grep.
      }
    }

    if (embedCacheEnabled) {
      const queryVec = await embed(input.pattern);
      const hits = ctxDb.searchSimilar({ projectHash: pHash, embedding: queryVec, limit: 3 });
      const topHit = hits[0];
      const topSim = topHit?.similarity ?? 0;
      const isHit = Boolean(topHit) && topSim >= effectiveThreshold;
      let hitContentLength = 0;
      if (isHit) {
        const hitSections = hits
          .filter((h) => h.similarity >= effectiveThreshold)
          .map((h) => `[embedding-cache hit | sim=${h.similarity.toFixed(3)} | ${h.sectionPath}]\n${h.sectionText}`)
          .join("\n\n");
        hitContentLength = hitSections.length;
        const tokensSaved = Math.round(hitContentLength / 4);
        embedCachePrefix = hitSections + "\n\n";
        ctxDb.recordRetrieval({ sessionId, projectHash: pHash, pattern: input.pattern, hit: true, tokensSaved });
      } else {
        ctxDb.recordRetrieval({ sessionId, projectHash: pHash, pattern: input.pattern, hit: false, tokensSaved: 0 });
      }
      const queryHashHex = sha256Hex(input.pattern).slice(0, 12);
      void recordEmbedCalibration({
        queryHashHex,
        topSimilarity: topSim,
        hit: isHit,
        contentLength: hitContentLength,
        threshold: effectiveThreshold,
      });
      void logEvent(isHit ? "embed_cache_hit" : "embed_cache_miss", {
        tool: "ashlr__grep",
        extra: { topSimilarity: topSim, corpusSize, tier: corpusTier, threshold: effectiveThreshold },
      });

      // Warm tier: fire-and-forget background indexing of 1-2 random files
      // to grow the corpus without blocking the grep response.
      if (corpusTier === "warm") {
        setImmediate(() => {
          try {
            _warmIndexFiles(cwd, pHash, getEmbeddingCache()).catch(() => {});
          } catch {
            /* best-effort */
          }
        });
      }
    } else {
      // cold — record the miss for accounting but don't touch the cache.
      ctxDb.recordRetrieval({ sessionId, projectHash: pHash, pattern: input.pattern, hit: false, tokensSaved: 0 });
    }
  } catch {
    // Embedding cache errors must never break grep. Silently skip.
  }

  if (genomeRoot) {
    const sections = await retrieveCached(genomeRoot, input.pattern, 4000);
    // v2: commit sections are additive — they widen the corpus with diff history.
    // Best-effort: on any failure we get [] back and behave as if v1.
    const commits = await retrieveCommitSections(genomeRoot, input.pattern, 3);
    // v2 Q2: AI-synthesized discoveries. Best-effort — failure → empty list,
    // same backward-compat envelope as commit retrieval.
    const discoveries = await retrieveDiscoverySections(genomeRoot, input.pattern, 3);

    // Q3 PR/Issue retrieval — default ON. Gate I/O on the include_* flags so
    // `include_prs:false` skips the directory scan entirely (no disk I/O,
    // no parsing) — this is tested.
    const includePrs = input.include_prs !== false;
    const includeIssues = input.include_issues !== false;
    const sinceDays = input.since_days;
    const prs = includePrs
      ? await retrievePrSections(genomeRoot, input.pattern, 3, sinceDays)
      : [];
    const issues = includeIssues
      ? await retrieveIssueSections(genomeRoot, input.pattern, 3, sinceDays)
      : [];

    const discoveryBlock = discoveries.length > 0 ? `${formatDiscoveriesForPrompt(discoveries)}\n\n---\n\n` : "";
    const prBlock = prs.length > 0 ? `${formatPrsForPrompt(prs)}\n\n---\n\n` : "";
    const issueBlock = issues.length > 0 ? `${formatIssuesForPrompt(issues)}\n\n---\n\n` : "";
    const commitBlock = commits.length > 0 ? `${formatCommitsForPrompt(commits)}\n\n---\n\n` : "";
    if (
      sections.length === 0 &&
      commits.length === 0 &&
      discoveries.length === 0 &&
      prs.length === 0 &&
      issues.length === 0
    ) {
      await logEvent("tool_fallback", { tool: "ashlr__grep", reason: "genome-empty" });
    }
    const routedSections = sections.length + commits.length + discoveries.length + prs.length + issues.length;
    if (routedSections > 0) {
      // Both branches below answer from the genome. /ashlr-status counts this
      // event against the hook's ashlr__grep calls for its genome fire-rate,
      // and the dashboard's "genome" mechanism reads it too; it is logged
      // (awaited) before the reply so it lands ahead of the PostToolUse line.
      await logEvent("genome_route_taken", {
        tool: "ashlr__grep",
        extra: { sectionsRetrieved: routedSections, parentNote: genomeIsParent ? genomeRoot : null },
      });
    }
    if (
      sections.length === 0 &&
      (commits.length > 0 || discoveries.length > 0 || prs.length > 0 || issues.length > 0)
    ) {
      // Static retrieval missed, but at least one cloud/derived section hit
      // — return that block alone with a clear header. Avoid the stale-genome
      // fallback path.
      const parentNote = genomeIsParent ? ` (from parent genome at ${genomeRoot})` : "";
      const header =
        `[ashlr__grep] genome-retrieved 0 static section(s), ${commits.length} commit section(s), ` +
        `${discoveries.length} discovery section(s), ${prs.length} pr section(s), ${issues.length} issue section(s)${parentNote} [embed:${embedMode}]`;
      // Ordering: discoveries → PRs → issues → commits.
      const formattedCombined =
        (discoveries.length > 0 ? `${formatDiscoveriesForPrompt(discoveries)}\n\n---\n\n` : "") +
        (prs.length > 0 ? `${formatPrsForPrompt(prs)}\n\n---\n\n` : "") +
        (issues.length > 0 ? `${formatIssuesForPrompt(issues)}\n\n---\n\n` : "") +
        formatCommitsForPrompt(commits);
      const grepsMultiplier = getCalibrationMultiplier();
      const rawBytesEstimate = formattedCombined.length * grepsMultiplier;
      await recordSaving(rawBytesEstimate, formattedCombined.length, "ashlr__grep");
      logGenomeCompressionRatioEvent({
        tool: "ashlr__grep",
        raw_bytes: Math.round(rawBytesEstimate),
        compressed_bytes: formattedCombined.length,
      });
      const commitBadgeOpts = {
        toolName: "ashlr__grep",
        rawBytes: Math.round(rawBytesEstimate),
        outputBytes: formattedCombined.length,
      };
      return embedCachePrefix + `${header}\n\n${formattedCombined}` + confidenceBadge(commitBadgeOpts);
    }
    if (sections.length > 0) {
      // Q2 prep: stamp each section header with a freshness badge from
      // the v2 manifest. Discoveries + PRs + issues + commits are prepended
      // first, then the whole block (including static sections) is
      // decorated. Legacy v1 sections without lastUpdatedAt are left un-badged.
      const freshnessMap = await loadSectionFreshnessMap(genomeRoot);
      // Q3 ordering: discoveries → PRs → issues → commits → static sections.
      const rawFormatted =
        discoveryBlock + prBlock + issueBlock + commitBlock + formatGenomeForPrompt(sections);
      const formatted = decorateGenomeOutputWithFreshness(rawFormatted, freshnessMap);
      const grepsMultiplier = getCalibrationMultiplier();
      let rawBytesEstimate = formatted.length * grepsMultiplier;

      if (process.env.ASHLR_CALIBRATE === "1") {
        try {
          const calibRes = spawnSync(resolveRg(), ["--json", "-n", "--", input.pattern, cwd], {
            encoding: "buffer",
            timeout: 5_000,
            maxBuffer: 64 * 1024 * 1024,
          });
          const calibBuf = calibRes.stdout as Buffer | null;
          const trueRawBytes = calibBuf ? calibBuf.length : 0;
          rawBytesEstimate = Math.max(trueRawBytes, formatted.length * grepsMultiplier);
        } catch {
          // Calibration run failed — silently fall through to the estimate.
        }
      }

      // v1.18 Trust Pass: neither side of recordSaving includes embedCachePrefix.
      await recordSaving(rawBytesEstimate, formatted.length, "ashlr__grep");
      // 1.3 — genome_compression_ratio telemetry (opt-in, no paths/content).
      logGenomeCompressionRatioEvent({
        tool: "ashlr__grep",
        raw_bytes: Math.round(rawBytesEstimate),
        compressed_bytes: formatted.length,
      });
      const estimated = estimateMatchCount(input.pattern, cwd);
      if (estimated !== null && estimated > sections.length * 4) {
        await logEvent("tool_escalate", {
          tool: "ashlr__grep",
          reason: "incomplete-genome",
          extra: { sections: sections.length, estimated },
        });
      }
      const parentNote = genomeIsParent ? ` (from parent genome at ${genomeRoot})` : "";
      const countNote =
        estimated === null
          ? ""
          : ` · rg estimates ${estimated.toLocaleString()} total match${estimated === 1 ? "" : "es"}${
              estimated > sections.length * 4
                ? " · call with bypassSummary:true for the full ripgrep list"
                : ""
            }`;
      const commitNote = commits.length > 0 ? `, ${commits.length} commit section(s)` : "";
      const prNote = prs.length > 0 ? `, ${prs.length} pr section(s)` : "";
      const issueNote = issues.length > 0 ? `, ${issues.length} issue section(s)` : "";
      const header = `[ashlr__grep] genome-retrieved ${sections.length} section(s)${commitNote}${prNote}${issueNote}${parentNote}${countNote} [embed:${embedMode}]`;
      const genomeBadgeOpts = {
        toolName: "ashlr__grep",
        rawBytes: Math.round(rawBytesEstimate),
        outputBytes: formatted.length,
      };
      if (confidenceTier(genomeBadgeOpts) === "low") {
        await logEvent("tool_low_confidence_shipped", { tool: "ashlr__grep", reason: "low-confidence" });
      }
      return embedCachePrefix + `${header}\n\n${formatted}` + confidenceBadge(genomeBadgeOpts);
    }
  }

  // Genome was present but had no matching sections — this is a stale-genome
  // signal. Increment the in-session counter and emit a telemetry event.
  if (genomeRoot) {
    _staleFallbackCount++;
    await logEvent("genome_stale_detected", {
      tool: "ashlr__grep",
      reason: "genome-miss",
      extra: { pattern: input.pattern, sessionFallbackCount: _staleFallbackCount },
    });
  }

  const rgBin = resolveRg();

  const res = spawnSync(rgBin, rgTextArgs(input.pattern, cwd), {
    encoding: "utf-8",
    timeout: 15_000,
    maxBuffer: 64 * 1024 * 1024,
  });
  // `raw` is what a plain grep would have returned, so savings are counted
  // against that, not against a verbose wire format.
  const raw = res.stdout ?? "";
  // A spawn failure or a hard rg error (exit ≥2) with empty output used to
  // fall through to "[no matches]" — claiming the search ran and found
  // nothing when rg never produced a result. On a first-run machine without
  // ripgrep that is a silently wrong answer; surface the failure instead.
  // ETIMEDOUT keeps the stopped-early path below, which reports partial
  // results (or an honest timeout note) rather than an error.
  if (raw === "") {
    const spawnErr = (res.error as { code?: unknown } | undefined)?.code;
    if (spawnErr === "ENOENT") {
      throw new CliError({
        what: "ripgrep (rg) is not installed or not on PATH",
        why: "ashlr__grep shells out to ripgrep for the plain-text search path",
        fix: "install ripgrep (brew install ripgrep, or see https://github.com/BurntSushi/ripgrep#installation) and restart the host — until then use the host's built-in search",
      });
    }
    if (spawnErr && spawnErr !== "ETIMEDOUT") {
      throw new CliError({
        what: `ripgrep could not run (${spawnErr})`,
        why: "the operating system refused to start the rg binary found on PATH",
        fix: "check it runs in a terminal with: rg --version   and reinstall ripgrep if it does not",
      });
    }
    if (typeof res.status === "number" && res.status >= 2) {
      const detail = (res.stderr ?? "").trim().split("\n")[0];
      throw new CliError({
        what: `ripgrep exited ${res.status}${detail ? ` — ${detail}` : ""}`,
        why: "ripgrep exits 2 or higher on an invalid pattern, an unreadable path, or an internal error — the stderr line above says which",
        fix: "fix the pattern (ripgrep uses Rust regex syntax — escape metacharacters to match literally) and retry",
      });
    }
  }
  // Self-tuning: per-repo detail level for ashlr__grep on this target's extension.
  const tuneScale = budgetScale(
    tunedDetail("ashlr__grep", extname(cwd).toLowerCase() || "(none)",
      homeWithOverride(), process.cwd()),
  );
  const truncated = truncateRgText(raw, rgStopReason(res), tuneScale);
  const summarized = await summarizeIfLarge(truncated, {
    toolName: "ashlr__grep",
    // Only raise the summarize threshold (more raw detail). Negative levels keep
    // the default so tuning never routes more results to an LLM summarizer.
    ...(tuneScale > 1 ? { thresholdBytes: Math.round(DEFAULT_THRESHOLD_BYTES * tuneScale) } : {}),
    systemPrompt: PROMPTS.grep,
    bypass: input.bypassSummary === true,
  });
  await recordSaving(raw.length, summarized.outputBytes, "ashlr__grep");
  const rgBadgeOpts = {
    toolName: "ashlr__grep",
    rawBytes: raw.length,
    outputBytes: summarized.outputBytes,
    fellBack: summarized.fellBack,
  };
  if (confidenceTier(rgBadgeOpts) === "low") {
    await logEvent("tool_low_confidence_shipped", { tool: "ashlr__grep", reason: "low-confidence" });
  }

  // Post-grep: upsert matched snippets into the embedding cache (fire-and-forget).
  setImmediate(() => {
    try {
      const snippet = (summarized.text || raw).slice(0, 2000);
      if (snippet.length > 50) {
        upsertCorpus(snippet);
        const ctxDb = getEmbeddingCache();
        embed(snippet).then((vec) => {
          ctxDb.upsertEmbedding({
            projectHash: pHash,
            sectionPath: `grep:${input.pattern}`,
            sectionText: snippet,
            embedding: vec,
            embeddingDim: vec.length,
            source: "code",
          });
        }).catch(() => {});
      }
    } catch {
      /* best-effort */
    }
  });

  // Stale-genome nudge: after N fallbacks in the same session, surface a
  // hint so the user knows to refresh. Fire once per session.
  let staleNudge = "";
  if (genomeRoot && _staleFallbackCount >= STALE_NUDGE_THRESHOLD && !_staleNudgeFired) {
    _staleNudgeFired = true;
    staleNudge =
      `\n\n[ashlr] genome may be stale (${_staleFallbackCount} grep queries fell through to ripgrep). ` +
      `Run \`bun run scripts/genome-refresh-worker.ts\` to refresh, or ` +
      `\`bun run scripts/genome-refresh-worker.ts --full\` for a complete rebuild.`;
  }

  return embedCachePrefix + (summarized.text || "[no matches]") + confidenceBadge(rgBadgeOpts) + staleNudge + coldCorpusNudge;
}
