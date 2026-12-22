/**
 * _pricing.ts — single source of truth for $/MTok pricing across the plugin.
 *
 * Prior state: `servers/efficiency-server.ts` used $3/MTok (sonnet-4.5 input
 * only); `scripts/savings-dashboard.ts` used a hardcoded $5/MTok "blended"
 * rate; `scripts/session-greet.ts` had its own copy; `scripts/generate-badge.ts`
 * duplicated yet another PRICING map. Same token count produced three
 * different dollar values depending on which surface rendered it.
 *
 * This module centralizes the table. Both the efficiency-server renderer
 * and the dashboard import `pricing()` / `costFor()` here so a token count
 * maps to exactly one USD value regardless of surface.
 *
 * Model selection: `ASHLR_PRICING_MODEL`, then `CLAUDE_CODE_MODEL`, then
 * `DEFAULT_PRICING_MODEL` (see below). Unknown models fall back to
 * the default rather than throw — pricing must never break rendering.
 *
 * Numbers reflect input-token pricing per million tokens, as of 2026-04.
 * Savings reporting uses the input rate (we're measuring tokens *not sent*
 * into the model's context window, so the input price is the right
 * counterfactual).
 */
export interface ModelPrice {
  /** USD per 1M input tokens. */
  inUsd: number;
  /** USD per 1M output tokens. */
  outUsd: number;
}

/**
 * Canonical pricing table. Keys are stable short names. Callers may also pass
 * the full model ids Claude Code and the API use ("claude-sonnet-4-6",
 * "claude-opus-4-7[1m]", "claude-haiku-4-5-20251001") or a bare family name
 * ("opus"); `resolvePricingKey()` maps those onto a key here.
 */
export const PRICING_TABLE: Record<string, ModelPrice> = {
  "sonnet-4.5":  { inUsd: 3.0,  outUsd: 15.0 },
  "sonnet-4.6":  { inUsd: 2.5,  outUsd: 12.5 },
  "opus-4":      { inUsd: 15.0, outUsd: 75.0 },
  "opus-4.7":    { inUsd: 18.0, outUsd: 90.0 },
  "haiku-4.5":   { inUsd: 0.8,  outUsd: 4.0  },
  // Local / offline providers — zero inference cost.
  "onnx":        { inUsd: 0,    outUsd: 0     },
  "local":       { inUsd: 0,    outUsd: 0     },
  "none":        { inUsd: 0,    outUsd: 0     },
};

/**
 * Default model for pricing when no override is specified. Updated to
 * sonnet-4.6 (the current Claude Code default as of 2026-04); sonnet-4.5
 * is retained in the table for back-compat with pinned configs.
 */
export const DEFAULT_PRICING_MODEL = "sonnet-4.6";

/** Newest table entry per family, used for bare names and unlisted versions. */
const FAMILY_LATEST: Record<string, string> = {
  sonnet: "sonnet-4.6",
  opus:   "opus-4.7",
  haiku:  "haiku-4.5",
};

/**
 * Normalize a model name into the table's key shape without validating it:
 * trim, lowercase, drop a "claude-" prefix, a "[1m]"-style context suffix and
 * a trailing "-YYYYMMDD" snapshot date, then turn a trailing "-4-6" version
 * into "-4.6". Unrecognized names come back otherwise unchanged.
 */
function normalizeModelName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/^claude-/, "")
    .replace(/\[[^\]]*\]$/, "")
    .replace(/-\d{8}$/, "")
    .replace(/-(\d+)-(\d+)$/, "-$1.$2");
}

/**
 * Map a model name onto a PRICING_TABLE key, or null when it names no known
 * model. Exact keys win; otherwise a known family ("opus", "opus-4.9") maps to
 * that family's newest entry so an Opus user is never priced at Sonnet rates.
 */
export function resolvePricingKey(name: string): string | null {
  const n = normalizeModelName(name);
  if (PRICING_TABLE[n]) return n;
  const family = /^(sonnet|opus|haiku)(?:-|$)/.exec(n)?.[1];
  return family ? FAMILY_LATEST[family]! : null;
}

/** Track whether we've already warned about an unknown model this process. */
let _unknownModelWarned: string | null = null;

/**
 * Resolve the effective model name from the caller-supplied override,
 * `ASHLR_PRICING_MODEL`, or `CLAUDE_CODE_MODEL` (the env var Claude Code
 * exports to describe its active model), normalized by `normalizeModelName()`.
 * Does NOT validate that the model exists in the table — that check happens
 * in `pricing()`.
 */
export function pricingModel(override?: string): string {
  for (const candidate of [override, process.env.ASHLR_PRICING_MODEL, process.env.CLAUDE_CODE_MODEL]) {
    if (candidate && candidate.trim().length > 0) return normalizeModelName(candidate);
  }
  return DEFAULT_PRICING_MODEL;
}

/**
 * Return the price entry for a given model (or the resolved default).
 * Unknown models log a one-time warning to stderr and fall back to the
 * default — pricing lookups must never break a rendering path.
 */
export function pricing(model?: string): ModelPrice {
  const name = pricingModel(model);
  const key = resolvePricingKey(name);
  if (key) return PRICING_TABLE[key]!;
  // Unknown model: warn once per process, then use default.
  if (_unknownModelWarned !== name) {
    _unknownModelWarned = name;
    process.stderr.write(`ashlr: unknown model "${name}", defaulting to ${DEFAULT_PRICING_MODEL} pricing\n`);
  }
  return PRICING_TABLE[DEFAULT_PRICING_MODEL]!;
}

/**
 * Compute the USD cost for a given input-token count at the model's input
 * rate. Always uses input pricing because savings reporting measures tokens
 * that would have been *sent into* the model (see module docstring).
 *
 * Negative / non-finite inputs clamp to 0 so downstream formatters never
 * see NaN.
 */
export function costFor(tokens: number, model?: string): number {
  if (!Number.isFinite(tokens) || tokens <= 0) return 0;
  const p = pricing(model);
  return (tokens * p.inUsd) / 1_000_000;
}

/** Dollar string for `tokens` saved ("$0.0030", "$1.20", "$1,234"): precision shrinks as the amount grows. */
export function formatUsd(tokens: number, model?: string): string {
  const v = costFor(tokens, model);
  if (v < 0.01) return `$${v.toFixed(4)}`;
  if (v < 1) return `$${v.toFixed(3)}`;
  if (v < 100) return `$${v.toFixed(2)}`;
  return `$${Math.round(v).toLocaleString()}`;
}

/**
 * Compute the USD cost of an LLM summarization call.
 *
 * Pricing per provider:
 *   anthropic — Haiku 4.5: $0.80/MTok in, $4.00/MTok out (user's own key)
 *   cloud     — ashlr hosted proxy: same Haiku 4.5 rates (Pro subscription covers it)
 *   onnx      — local inference: $0 (compute already paid)
 *   local     — LM Studio / Ollama: $0 (local inference)
 *   none      — no call made: $0
 *
 * Returns exact USD cost (may be fractional; callers format as needed).
 * Always finite; clamps bad inputs to 0.
 */
export function costForLLM(
  provider: "anthropic" | "cloud" | "onnx" | "local" | "none",
  inTokens: number,
  outTokens: number,
): number {
  if (provider !== "anthropic" && provider !== "cloud") return 0;
  const safeIn = Number.isFinite(inTokens) && inTokens > 0 ? inTokens : 0;
  const safeOut = Number.isFinite(outTokens) && outTokens > 0 ? outTokens : 0;
  // Haiku 4.5: $0.80/MTok in, $4.00/MTok out
  return (safeIn * 0.8 + safeOut * 4.0) / 1_000_000;
}

// ---------------------------------------------------------------------------
// Summarizer-model detection
// ---------------------------------------------------------------------------

/**
 * Map from LLM provider name to the actual model used for summarization.
 * Used by getActiveSummarizerModel() to return a key resolvable in PRICING_TABLE.
 */
const PROVIDER_MODEL_MAP: Record<string, string> = {
  off:       "none",       // ASHLR_LLM_PROVIDER=off
  anthropic: "haiku-4.5",  // anthropic.ts hardcodes claude-haiku-4-5-20251001
  cloud:     "haiku-4.5",  // hosted proxy also uses Haiku
  onnx:      "onnx",       // local ONNX inference — $0
  local:     "local",      // LM Studio / Ollama — $0
  none:      "none",       // no summarization — $0
};

/**
 * Detect which summarizer model is actually active based on the
 * ASHLR_LLM_PROVIDER env var and ASHLR_LLM_URL heuristic.
 *
 * Returns a short model key resolvable in PRICING_TABLE (e.g. "haiku-4.5",
 * "onnx", "local"). Does NOT do a network availability check — purely env-based
 * so it stays synchronous and safe to call on hot paths.
 *
 * Order matches the selectProvider() logic in _llm-providers/index.ts:
 *   1. ASHLR_LLM_PROVIDER explicit override
 *   2. ASHLR_LLM_URL set → local
 *   3. ANTHROPIC_API_KEY present → anthropic
 *   4. Pro token present → cloud
 *   5. default → none (snipCompact fallback)
 */
export function getActiveSummarizerModel(homeOverride?: string): string {
  const pricingOverride = process.env["ASHLR_PRICING_MODEL"];
  // If the user explicitly set ASHLR_PRICING_MODEL, honor it as-is (power-user
  // override path — they want to peg to a specific price regardless of actual
  // summarizer).
  if (pricingOverride && pricingOverride.trim().length > 0) {
    return pricingOverride.trim();
  }

  const llmProvider = (process.env["ASHLR_LLM_PROVIDER"] ?? "auto").toLowerCase().trim();
  const mapped = PROVIDER_MODEL_MAP[llmProvider];
  if (mapped) return mapped;

  // "auto" — mirror selectProvider heuristic without awaiting.
  if (process.env["ASHLR_LLM_URL"]) return "local";

  // Anthropic key present?
  if (process.env["ANTHROPIC_API_KEY"]) return "haiku-4.5";

  // Pro token present → cloud proxy (also Haiku).
  try {
    const { hasProTokenFile } = require("./_pro") as typeof import("./_pro");
    if (hasProTokenFile(homeOverride)) return "haiku-4.5";
  } catch {
    /* best-effort — fall through to none */
  }

  return "none";
}

/**
 * Return the input price (USD per million tokens) for the active summarizer
 * model. Suitable for correcting the `$ saved` display to reflect actual
 * inference costs rather than defaulting to Sonnet rates.
 *
 * Falls back to `pricing(override)` when a manual ASHLR_PRICING_MODEL override
 * is set — preserving backward compat for power users who want Sonnet
 * counterfactual pricing.
 */
export function getInputPriceForModel(model: string): number {
  // Unknown model: fall back to default pricing table entry.
  return PRICING_TABLE[resolvePricingKey(model) ?? DEFAULT_PRICING_MODEL]!.inUsd;
}

/**
 * costFor() using the detected summarizer model rather than the main LLM model.
 *
 * Use this for `$ saved` displays where the counterfactual is "what would it
 * have cost to send these tokens through the summarizer model" — not through
 * the user's primary model (Sonnet/Opus). The summarizer is typically Haiku,
 * which is ~3-4x cheaper than Sonnet.
 *
 * Design intent — DO NOT "fix" the main-model fallback back to $0:
 *   This function exists specifically to avoid overclaiming against Sonnet
 *   rates when Haiku is the real summarizer (v1.x change). But when the
 *   auto-resolver lands on a zero-priced model ("none", "onnx", "local"),
 *   there IS no summarizer — the user is on the free-tier first-touch path
 *   (no Anthropic key, no Pro token, no local LLM URL). In that case the
 *   tokens we saved would have hit the MAIN model, so main-model pricing
 *   is the correct counterfactual. Showing $0 to those users is the bug
 *   (status-line "≈$0.00"); falling back to costFor() shows real savings.
 *
 * Power-user override: when `ASHLR_PRICING_MODEL` is explicitly set we honor
 * it verbatim — even if it resolves to a $0-priced model. They asked to peg
 * to that price and we respect it.
 */
export function costForSummarizer(tokens: number, homeOverride?: string): number {
  if (!Number.isFinite(tokens) || tokens <= 0) return 0;
  const model = getActiveSummarizerModel(homeOverride);
  const pricePerM = getInputPriceForModel(model);
  // If the resolved model carries a $0 price AND the user did NOT explicitly
  // pin via ASHLR_PRICING_MODEL, fall back to main-model pricing. This is the
  // free-tier first-touch case where no summarizer is configured — the
  // counterfactual is the main model, not "free".
  const explicitPricingOverride = process.env["ASHLR_PRICING_MODEL"];
  const hasExplicitOverride =
    explicitPricingOverride !== undefined &&
    explicitPricingOverride.trim().length > 0;
  if (pricePerM === 0 && !hasExplicitOverride) {
    return costFor(tokens);
  }
  return (tokens * pricePerM) / 1_000_000;
}
