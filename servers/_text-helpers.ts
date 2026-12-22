/**
 * _text-helpers — pure string utilities shared across servers.
 *
 * Kept dependency-free so other `_*`-prefixed modules (especially the
 * router-bound `_ask-router.ts`) can import them without pulling a whole
 * tool-server module.
 */

// Minimal English stopword list — enough to filter "how does auth work" → ["auth"].
export const STOPWORDS: ReadonlySet<string> = new Set([
  "the","and","for","are","but","not","you","all","can","her","was","one",
  "our","out","his","who","its","how","what","where","when","why","does",
  "did","done","this","that","those","these","here","there","with","from",
  "into","onto","your","yours","have","has","had","been","being","work",
  "works","working","about","show","tell","explain","please","over","some",
  "such","than","then","them","they","thing","things","stuff","use","used",
  "using","code","file","files","find","look","see","want","need","get",
]);

/**
 * Tokenize a natural-language query into content keywords.
 *
 * - Lowercases, splits on non-alnum/underscore boundaries.
 * - Drops tokens ≤3 chars (avoids pronouns + tool noise).
 * - Drops {@link STOPWORDS}.
 * - Deduplicates, preserving first-occurrence order.
 * - Returns an empty array when no content keywords remain, including for empty input.
 */
export function extractKeywords(query: string): string[] {
  const tokens = query
    .toLowerCase()
    .split(/[^a-z0-9_]+/)
    .filter((t) => t.length > 3 && !STOPWORDS.has(t));
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of tokens) if (!seen.has(t)) { seen.add(t); out.push(t); }
  return out;
}

/**
 * Truncate `text` to a prefix of at most `maxUnits` UTF-16 code units,
 * never splitting a surrogate pair.
 *
 * Documented limit: the result always satisfies `result.length <= maxUnits`
 * (UTF-16 code units — not bytes, not graphemes) and is a prefix of `text`.
 * When `text` already fits within the limit it is returned unchanged.
 * Otherwise a cut that would land between the two halves of a surrogate
 * pair — an astral character such as emoji or CJK Ext-B in UTF-8-decoded
 * file content — backs off one unit, so the non-BMP character is kept
 * whole or dropped whole and the result never contains an unpaired
 * surrogate. A non-positive or NaN `maxUnits` returns `""`.
 *
 * Use this instead of a bare `text.slice(0, cap)` when user or file
 * content crosses a character cap (orient-server's per-file cap does). It
 * is the single-cap prefix counterpart of the head/tail-safe elision in
 * `_llm-providers` (`snipFallback`).
 */
export function truncateToUnits(text: string, maxUnits: number): string {
  if (Number.isNaN(maxUnits) || maxUnits <= 0) return "";
  if (text.length <= maxUnits) return text;
  const cut = text.slice(0, maxUnits);
  const lastUnit = cut.charCodeAt(cut.length - 1);
  // The cut splits a surrogate pair exactly when the kept prefix ends on a
  // high surrogate whose low half sits one unit past the cut.
  if (lastUnit >= 0xd800 && lastUnit <= 0xdbff) return cut.slice(0, -1);
  return cut;
}

/**
 * UTF-8 byte size of a hook payload field: strings as-is, anything else as
 * its JSON. `null`/`undefined` and unserializable values (cycles, BigInt)
 * count as 0. Shared by the session-log and pulse hooks so both report the
 * same `input_size`/`output_size` for one tool call.
 */
export function payloadBytes(v: unknown): number {
  if (v == null) return 0;
  if (typeof v === "string") return Buffer.byteLength(v, "utf-8");
  try {
    return Buffer.byteLength(JSON.stringify(v), "utf-8");
  } catch {
    return 0;
  }
}

/** Escape a string for literal use inside a RegExp. */
export function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * `s` unchanged when it is at most `max` UTF-16 units, otherwise its first
 * `max - 1` units plus "…" (so the result is `max` units long). For column
 * labels and one-line previews; use {@link truncateToUnits} when the cut
 * must not split a surrogate pair.
 */
export function ellipsize(s: string, max: number): string {
  return s.length <= max ? s : s.slice(0, max - 1) + "…";
}

/** Collapse every whitespace run (newlines included) to one space and trim. */
export function collapseWhitespace(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

/** Strip ANSI SGR color/style escapes (the `\x1b[...m` sequences the CLI emitters produce). */
export function stripAnsi(s: string): string {
  return s.replace(/\x1b\[[0-9;]*m/g, "");
}

/** Visible width in codepoints with ANSI escapes stripped — for column budgets. */
export function visibleWidth(s: string): number {
  return Array.from(stripAnsi(s)).length;
}

/** Integer with en-US thousands separators: 1234567 → "1,234,567". */
export function fmtInt(n: number): string {
  return n.toLocaleString("en-US");
}

/**
 * Compact token count for status lines, banners and digests:
 * 999 → "999", 1234 → "1.2K", 1_234_567 → "1.2M".
 * `fine` keeps two decimals on M and adds a B tier ("2.50M", "1.25B").
 * Negative, NaN and infinite counts render as "0".
 */
export function formatTokens(n: number, { fine = false }: { fine?: boolean } = {}): string {
  if (!Number.isFinite(n) || n < 0) return "0";
  if (n < 1_000) return String(Math.floor(n));
  if (n < 1_000_000) {
    const k = (n / 1_000).toFixed(1);
    if (Number(k) < 1_000) return k + "K";
  }
  if (!fine) return (n / 1_000_000).toFixed(1) + "M";
  if (n < 1_000_000_000) {
    const m = (n / 1_000_000).toFixed(2);
    if (Number(m) < 1_000) return m + "M";
  }
  return (n / 1_000_000_000).toFixed(2) + "B";
}
