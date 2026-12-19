/**
 * _embedding-model.ts — Pluggable embedder for the ashlr embedding cache.
 *
 * Day-1 strategy: BM25-style sparse pseudo-embedding via hash projection.
 *   - Tokenize input text (whitespace + punctuation split, lowercase).
 *   - Compute per-token IDF weights from a per-project corpus stored at
 *     ~/.ashlr/embed-corpus.json.
 *   - Project token TF-IDF scores into a fixed 256-dim vector via a
 *     deterministic hash (FNV-1a → index mod 256, sign from bit 0).
 *   - Normalize to unit length before returning.
 *
 * This gives useful cosine similarity WITHOUT any ML runtime:
 *   - Same input → same vector (deterministic).
 *   - Similar inputs (shared tokens) → high cosine.
 *   - Dissimilar inputs → low cosine.
 *
 * Remote embedding (optional):
 *   Set ASHLR_EMBED_URL=http://localhost:11434/api/embeddings to call an
 *   Ollama/LM Studio endpoint. Falls back to BM25 on any failure.
 *
 * OpenAI-compatible embedding (opt-in, off by default):
 *   Set ASHLR_EMBED_FORMAT=openai and ASHLR_EMBED_URL to an OpenAI-compatible
 *   base such as a LiteLLM proxy (http://127.0.0.1:4000/v1); the plugin POSTs
 *   { model, input } to <base>/embeddings. Optional ASHLR_EMBED_KEY is sent
 *   as a Bearer token; a Phantom `phm_` placeholder is sent unchanged for the
 *   proxy to swap, a `phm:` reference is never resolved (no call is made).
 *   The call follows the gateway rules (https, or http only to 127.0.0.1 /
 *   [::1]; no credentials in the URL; redirects refused; strict mode adds the
 *   allowlist). The key and the embedded text are never logged.
 *   See docs/embeddings-gateway.md.
 *
 * Env vars:
 *   ASHLR_EMBED_URL          — HTTP POST endpoint that returns { embedding: number[] }
 *                              (with ASHLR_EMBED_FORMAT=openai: the OpenAI-compatible base URL)
 *   ASHLR_EMBED_MODEL        — model name to pass in the request body (default: nomic-embed-text)
 *   ASHLR_EMBED_FORMAT       : "ollama" (default) or "openai"
 *   ASHLR_EMBED_KEY          : optional key, used only with ASHLR_EMBED_FORMAT=openai
 *   ASHLR_CONTEXT_DB_DISABLE — if "1", embed() still works (used outside the cache path)
 */

import { closeSync, openSync, statSync, unlinkSync } from "fs";
import { readJsonFile, writeJsonFileAtomic } from "./_json-file";
import { join } from "path";
import { home as defaultHome } from "./_home.ts";
import { safeKeyedFetch } from "./_gateway-target.ts";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Fixed output dimension for the BM25 hash-projection embedder. */
export const EMBED_DIM = 256;

/** Max tokens considered per document (cap to keep hashing O(1) on huge files). */
const MAX_TOKENS = 2048;

/** IDF corpus path. */
const corpusPath = (): string =>
  join(defaultHome(), ".ashlr", "embed-corpus.json");

/** Minimum document frequency count before IDF kicks in (avoids div-by-0 on tiny corpus). */
const MIN_DF = 1;

// ---------------------------------------------------------------------------
// Corpus (IDF weights)
// ---------------------------------------------------------------------------

interface Corpus {
  /** document count (each upsertCorpus call = 1 doc) */
  docCount: number;
  /** token → document frequency */
  df: Record<string, number>;
}

let _corpus: Corpus | null = null;
let _pendingDocs = 0;
const _pendingDf: Map<string, number> = new Map();

/** Identity of the corpus file as this process last read or wrote it. */
type CorpusFileId = { path: string; ino: number; mtimeMs: number; size: number };
let _corpusFileId: CorpusFileId | null = null;

function corpusFileId(): CorpusFileId | null {
  try {
    const path = corpusPath();
    const st = statSync(path);
    return { path, ino: st.ino, mtimeMs: st.mtimeMs, size: st.size };
  } catch {
    return null; // missing: always re-read, which is free
  }
}

function loadCorpus(): Corpus {
  if (_corpus) return _corpus;
  // Stat first: a writer landing between the two leaves an older identity,
  // which the next flush treats as changed and re-reads.
  _corpusFileId = corpusFileId();
  _corpus = readCorpusFromDisk();
  return _corpus;
}

function readCorpusFromDisk(): Corpus {
  // Missing or corrupt: reinitialize.
  return readJsonFile<Corpus>(corpusPath()) ?? { docCount: 0, df: {} };
}

function atomicWriteCorpus(c: Corpus): void {
  writeJsonFileAtomic(corpusPath(), c);
}

/**
 * Acquire a cross-process advisory lock on `~/.ashlr/embed-corpus.json.lock`.
 * Returns true if acquired, false if contended after ~1s of retries.
 * Stale locks (>5s old) are reclaimed automatically.
 *
 * Async-with-sleep is load-bearing: short-lived worker processes (e.g. the
 * embed-file-worker fired by the post-tool-use hook) exit immediately after
 * their main task, so a purely synchronous no-sleep retry loop would burn
 * attempts too fast to let a contending writer finish and release.
 */
async function tryAcquireCorpusLock(): Promise<boolean> {
  const lockPath = `${corpusPath()}.lock`;
  for (let attempt = 0; attempt < 10; attempt++) {
    try {
      const fd = openSync(lockPath, "wx");
      closeSync(fd);
      return true;
    } catch {
      // EEXIST — check for stale lock
      try {
        const st = statSync(lockPath);
        if (Date.now() - st.mtimeMs > 5_000) {
          try { unlinkSync(lockPath); } catch { /* ignore */ }
        }
      } catch { /* stat race — lock may have been released, loop */ }
    }
    if (attempt < 9) await new Promise((r) => setTimeout(r, 100));
  }
  return false;
}

function releaseCorpusLock(): void {
  try { unlinkSync(`${corpusPath()}.lock`); } catch { /* best-effort */ }
}

/**
 * Flush pending in-process deltas to disk with a read-modify-write that
 * merges against the current on-disk version. Cross-process races are
 * bounded to single-delta loss worst-case (not full history), because each
 * writer reads fresh and applies only its own pending delta.
 *
 * The corpus holds every token ever indexed (megabytes on a long-lived
 * install), so the re-read is skipped when the file is the one this process
 * last read or wrote: memory then already equals disk plus the pending delta.
 */
async function flushPendingDeltasToDisk(): Promise<void> {
  if (_flushTimer) { clearTimeout(_flushTimer); _flushTimer = null; }
  if (_pendingDocs === 0 && _pendingDf.size === 0) return;
  if (!(await tryAcquireCorpusLock())) return;
  try {
    const now = corpusFileId();
    const untouched = _corpus !== null && now !== null && _corpusFileId !== null &&
      now.path === _corpusFileId.path && now.ino === _corpusFileId.ino &&
      now.mtimeMs === _corpusFileId.mtimeMs && now.size === _corpusFileId.size;
    let merged: Corpus;
    if (untouched) {
      merged = _corpus!;
    } else {
      merged = readCorpusFromDisk();
      merged.docCount += _pendingDocs;
      for (const [t, d] of _pendingDf) merged.df[t] = (merged.df[t] ?? 0) + d;
    }
    atomicWriteCorpus(merged);
    _corpusFileId = corpusFileId();
    // In-memory copy reflects our best-known truth
    _corpus = merged;
    _pendingDocs = 0;
    _pendingDf.clear();
  } catch {
    // best-effort — don't crash the caller
  } finally {
    releaseCorpusLock();
  }
}

/**
 * One rewrite per burst: a grep indexes its result, its warm-tier files and
 * new genome sections in separate upsertCorpus calls, and parallel tool calls
 * multiply that. Each flush rewrites the whole corpus file.
 */
const FLUSH_DEBOUNCE_MS = 1_000;
let _flushTimer: ReturnType<typeof setTimeout> | null = null;

function scheduleFlush(): void {
  if (_flushTimer) return;
  _flushTimer = setTimeout(() => {
    flushPendingDeltasToDisk().catch(() => { /* best-effort */ });
  }, FLUSH_DEBOUNCE_MS);
  // Never hold a hook or CLI process open for the debounce; a process that
  // runs out of work flushes from beforeExit below instead.
  _flushTimer.unref?.();
}

let _flushedBeforeExit = false;
process.on("beforeExit", () => {
  // Once only: a flush that cannot write leaves the delta pending, and
  // beforeExit fires again whenever the loop drains.
  if (_flushedBeforeExit || (_pendingDocs === 0 && _pendingDf.size === 0)) return;
  _flushedBeforeExit = true;
  flushPendingDeltasToDisk().catch(() => { /* best-effort */ });
});

/**
 * Explicit, awaitable flush. Short-lived processes (e.g. embed-file-worker)
 * should await this before exit to avoid silently dropping their pending
 * IDF deltas when process.exit pre-empts the debounced flush.
 */
export async function flushCorpusNow(): Promise<void> {
  await flushPendingDeltasToDisk();
}

/**
 * Update the IDF corpus with tokens from a new document.
 * Call this when indexing new content so IDF weights improve over time.
 * Fire-and-forget safe (synchronous, but cheap).
 *
 * Concurrency: in-memory updates are immediate; disk persistence is debounced
 * (FLUSH_DEBOUNCE_MS) and uses a delta pattern + advisory lock so concurrent
 * processes don't silently drop each other's history.
 */
export function upsertCorpus(text: string): void {
  const c = loadCorpus();
  const tokens = tokenize(text);
  const seen = new Set(tokens);
  c.docCount += 1;
  _pendingDocs += 1;
  for (const t of seen) {
    c.df[t] = (c.df[t] ?? 0) + 1;
    _pendingDf.set(t, (_pendingDf.get(t) ?? 0) + 1);
  }
  _corpus = c;
  scheduleFlush();
}

// ---------------------------------------------------------------------------
// Tokenization
// ---------------------------------------------------------------------------

const TOKEN_RE = /[a-z0-9_$]+/g;

/** Tokenize text: lowercase, extract alphanumeric+underscore runs. */
export function tokenize(text: string): string[] {
  return (text.toLowerCase().match(TOKEN_RE) ?? []).slice(0, MAX_TOKENS);
}

// ---------------------------------------------------------------------------
// FNV-1a hash projection
// ---------------------------------------------------------------------------

/**
 * Deterministic hash of a string → integer in [0, EMBED_DIM).
 * Uses FNV-1a 32-bit: fast, no deps, uniform-ish distribution.
 */
function fnv1a(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0; // unsigned
}

/** Map a token to a bucket index [0, EMBED_DIM) and a sign (+1 or -1). */
function tokenToProjection(token: string): { idx: number; sign: number } {
  const h = fnv1a(token);
  const idx = h % EMBED_DIM;
  const sign = (h & 1) === 0 ? 1 : -1;
  return { idx, sign };
}

// ---------------------------------------------------------------------------
// BM25-style pseudo-embedding (local, no ML runtime)
// ---------------------------------------------------------------------------

/**
 * Build a 256-dim BM25 pseudo-embedding for the given text.
 * Uses TF × IDF weights projected via FNV-1a hash.
 * Returns a normalized Float32Array.
 */
export function bm25Embed(text: string): Float32Array {
  const corpus = loadCorpus();
  const tokens = tokenize(text);
  const N = Math.max(corpus.docCount, 1);

  // TF: raw count
  const tf: Record<string, number> = {};
  for (const t of tokens) {
    tf[t] = (tf[t] ?? 0) + 1;
  }

  const vec = new Float32Array(EMBED_DIM);

  for (const [token, count] of Object.entries(tf)) {
    const df = Math.max(corpus.df[token] ?? 0, MIN_DF);
    // IDF: log((N + 1) / (df + 1)) — smoothed BM25-style
    const idf = Math.log((N + 1) / (df + 1)) + 1;
    const weight = count * idf;
    const { idx, sign } = tokenToProjection(token);
    vec[idx] += sign * weight;
  }

  return normalizeInPlace(vec);
}

// ---------------------------------------------------------------------------
// Remote embedder (Ollama / LM Studio)
// ---------------------------------------------------------------------------

/**
 * Call a remote embedding endpoint.
 * Returns null on any failure so the caller can fall back to BM25.
 */
type Env = Record<string, string | undefined>;

export type EmbedFormat = "ollama" | "openai";

/** "openai" only when ASHLR_EMBED_FORMAT is exactly that (case-insensitive); anything else keeps the Ollama shape. */
export function embedFormat(env: Env = process.env): EmbedFormat {
  return (env.ASHLR_EMBED_FORMAT ?? "").trim().toLowerCase() === "openai" ? "openai" : "ollama";
}

/** OpenAI-compatible embeddings URL: `<base>/embeddings`, unless the URL already ends in /embeddings. */
export function openaiEmbeddingsUrl(base: string): string {
  const trimmed = base.trim().replace(/\/+$/, "");
  return /\/embeddings$/i.test(trimmed) ? trimmed : `${trimmed}/embeddings`;
}

/**
 * Opt-in OpenAI-compatible embedding (LiteLLM and similar). Returns null on
 * any failure or refusal so the caller falls back to BM25. Writes nothing to
 * stdout or stderr: neither the key nor the text is ever logged.
 */
export async function openaiRemoteEmbed(
  text: string,
  env: Env = process.env,
  fetchImpl: typeof fetch = fetch,
): Promise<Float32Array | null> {
  const base = (env.ASHLR_EMBED_URL ?? "").trim();
  if (!base) return null;
  const key = (env.ASHLR_EMBED_KEY ?? "").trim();
  // A `phm:` vault reference is never resolved here; without a real key or a
  // `phm_` session placeholder there is nothing safe to send.
  if (key.startsWith("phm:")) return null;
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (key) headers["Authorization"] = `Bearer ${key}`;
  const model = env.ASHLR_EMBED_MODEL ?? "nomic-embed-text";
  try {
    const res = await safeKeyedFetch(
      openaiEmbeddingsUrl(base),
      {
        method: "POST",
        headers,
        body: JSON.stringify({ model, input: text }),
        signal: AbortSignal.timeout(5_000),
      },
      env,
      fetchImpl,
    );
    if (!res.ok) {
      try { await res.body?.cancel(); } catch { /* nothing to drain */ }
      return null;
    }
    const json = (await res.json()) as { data?: Array<{ embedding?: unknown }> };
    const emb = json.data?.[0]?.embedding;
    if (!Array.isArray(emb) || emb.length === 0 || !emb.every((x) => typeof x === "number" && Number.isFinite(x))) {
      return null;
    }
    return normalizeInPlace(new Float32Array(emb as number[]));
  } catch {
    return null;
  }
}

async function remoteEmbed(text: string): Promise<Float32Array | null> {
  const url = process.env.ASHLR_EMBED_URL;
  if (!url) return null;
  if (embedFormat() === "openai") return openaiRemoteEmbed(text);

  const model = process.env.ASHLR_EMBED_MODEL ?? "nomic-embed-text";

  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model, prompt: text }),
      // 5-second timeout — don't block the grep path
      signal: AbortSignal.timeout(5_000),
    });

    if (!res.ok) return null;

    const json = (await res.json()) as { embedding?: number[] };
    if (!Array.isArray(json.embedding)) return null;

    const vec = new Float32Array(json.embedding);
    return normalizeInPlace(vec);
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Normalization helper
// ---------------------------------------------------------------------------

export function normalizeInPlace(v: Float32Array): Float32Array {
  let sum = 0;
  for (let i = 0; i < v.length; i++) sum += v[i]! * v[i]!;
  const mag = Math.sqrt(sum);
  if (mag === 0) return v;
  for (let i = 0; i < v.length; i++) v[i]! /= mag;
  return v;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Compute an embedding for the given text.
 *
 * Strategy:
 *   1. If ASHLR_EMBED_URL is set, try the remote endpoint.
 *   2. On failure (or no URL), fall back to BM25 pseudo-embedding.
 *
 * The returned Float32Array is already normalized to unit length.
 */
export async function embed(text: string): Promise<Float32Array> {
  if (process.env.ASHLR_EMBED_URL) {
    const remote = await remoteEmbed(text);
    if (remote) return remote;
    // Fall through to BM25 on failure
  }
  return bm25Embed(text);
}

/**
 * The dimension of the vector returned by `embed()`.
 * When using a remote model this may differ — callers should use
 * the actual vector length; this constant applies only to BM25.
 */
export { EMBED_DIM as BM25_DIM };
