/**
 * ratelimit.ts — In-memory rate limiters (token-bucket, sliding-window, and IP-based).
 *
 * MVP implementation: in-memory Maps with periodic unref'd sweeps.
 * Phase 3 can replace with a Redis-backed limiter.
 */

import type { Context } from "hono";

interface Bucket {
  /** Epoch ms of the last request. */
  lastRequestAt: number;
}

const buckets = new Map<string, Bucket>();

/**
 * Returns true if the request is allowed, false if rate-limited.
 *
 * @param key          Unique key (API token, IP, etc.)
 * @param windowMs     Minimum ms between requests (default 10_000)
 */
export function checkRateLimit(key: string, windowMs = 10_000): boolean {
  const now = Date.now();
  const bucket = buckets.get(key);

  if (!bucket) {
    buckets.set(key, { lastRequestAt: now });
    return true;
  }

  if (now - bucket.lastRequestAt < windowMs) {
    return false;
  }

  bucket.lastRequestAt = now;
  return true;
}

/**
 * Sweep and evict stale token-bucket entries (those untouched for > windowMs).
 * Called opportunistically; windowMs defaults to the standard 10s window.
 * Keeps the map bounded even under sustained scanning attacks.
 */
export function evictStaleBuckets(windowMs = 10_000): void {
  const cutoff = Date.now() - windowMs;
  for (const [key, bucket] of buckets) {
    if (bucket.lastRequestAt < cutoff) buckets.delete(key);
  }
}

// Periodic sweep: evict buckets that haven't been touched in 60s
const BUCKET_SWEEP_INTERVAL_MS = 60_000;
setInterval(() => evictStaleBuckets(60_000), BUCKET_SWEEP_INTERVAL_MS).unref();

/** Test helper: clear all buckets. */
export function _clearBuckets(): void {
  buckets.clear();
}

/** Test helper: backdate a key's last request to simulate time passing. */
export function _backdateBucket(key: string, msAgo: number): void {
  const bucket = buckets.get(key);
  if (bucket) {
    bucket.lastRequestAt = Date.now() - msAgo;
  } else {
    buckets.set(key, { lastRequestAt: Date.now() - msAgo });
  }
}

// ---------------------------------------------------------------------------
// Sliding-window rate limiter (Phase 2 — LLM summarizer)
//
// Tracks request timestamps in a circular array; allows up to `maxRequests`
// per `windowMs`. More accurate than the simple token-bucket above.
// ---------------------------------------------------------------------------

interface SlidingWindow {
  timestamps: number[];
}

const slidingWindows = new Map<string, SlidingWindow>();

/**
 * Returns true if the request is allowed under a sliding-window limit.
 *
 * @param key         Unique key (e.g. "llm_summarize:<token>")
 * @param windowMs    Rolling window size in ms (e.g. 60_000 for 1 minute)
 * @param maxRequests Maximum allowed requests within the window
 */
export function checkRateLimitBucket(key: string, windowMs: number, maxRequests: number): boolean {
  const now    = Date.now();
  const cutoff = now - windowMs;

  let win = slidingWindows.get(key);
  if (!win) {
    win = { timestamps: [] };
    slidingWindows.set(key, win);
  }

  // Evict expired timestamps
  win.timestamps = win.timestamps.filter((t) => t > cutoff);

  if (win.timestamps.length >= maxRequests) {
    return false;
  }

  win.timestamps.push(now);
  return true;
}

/**
 * Evict sliding-window entries whose most-recent timestamp is older than
 * windowMs. Call opportunistically or let the periodic sweep handle it.
 */
export function evictStaleSlidingWindows(windowMs = 60_000): void {
  const cutoff = Date.now() - windowMs;
  for (const [key, win] of slidingWindows) {
    const lastTs = win.timestamps[win.timestamps.length - 1] ?? 0;
    if (lastTs < cutoff) slidingWindows.delete(key);
  }
}

// Periodic sweep: evict windows idle for more than 5 minutes
const SLIDING_SWEEP_INTERVAL_MS = 5 * 60_000;
setInterval(() => evictStaleSlidingWindows(5 * 60_000), SLIDING_SWEEP_INTERVAL_MS).unref();

/** Test helper: clear all sliding-window state. */
export function _clearSlidingWindows(): void {
  slidingWindows.clear();
}

// ---------------------------------------------------------------------------
// IP-based fixed-window rate limiter (auth routes & IP extraction)
// ---------------------------------------------------------------------------

interface IpBucket {
  count: number;
  resetAt: number;
}

const ipBuckets = new Map<string, IpBucket>();

/**
 * Extract the client IP from Hono context. Prefers X-Forwarded-For (first
 * hop), falls back to X-Real-IP, then "unknown". Never throws.
 */
export function extractIp(c: Context): string {
  try {
    const xff = c.req.header("x-forwarded-for");
    if (xff) {
      const first = xff.split(",")[0]?.trim();
      if (first) return first;
    }
    const xri = c.req.header("x-real-ip");
    if (xri) return xri.trim();
  } catch {
    // fail-open
  }
  return "unknown";
}

/**
 * Check whether the given key (typically `<route>:<ip>`) has exceeded the
 * rate limit. Increments the counter on every call.
 *
 * @param c         Hono context (used to build 429 response)
 * @param key       Arbitrary string key scoping the bucket
 * @param max       Maximum allowed calls per window
 * @param windowMs  Window size in milliseconds
 * @returns  A 429 Response if rate-limited, null if the call is allowed.
 */
export function ipRateLimit(
  c: Context,
  key: string,
  max: number,
  windowMs: number,
): Response | null {
  const now = Date.now();
  let bucket = ipBuckets.get(key);

  if (!bucket || now >= bucket.resetAt) {
    bucket = { count: 0, resetAt: now + windowMs };
    ipBuckets.set(key, bucket);
  }

  bucket.count += 1;

  if (bucket.count > max) {
    return c.json(
      { error: "Too many requests. Please try again later." },
      429,
    ) as unknown as Response;
  }

  return null;
}

/**
 * Evict expired IP buckets (those whose reset window has passed).
 * Keeps the map bounded under sustained scanning attacks where every request
 * comes from a unique spoofed IP.
 */
export function evictStaleIpBuckets(): void {
  const now = Date.now();
  for (const [key, bucket] of ipBuckets) {
    if (now >= bucket.resetAt) ipBuckets.delete(key);
  }
}

// Periodic sweep every 5 minutes — unref so it doesn't keep the process alive
setInterval(evictStaleIpBuckets, 5 * 60_000).unref();

/** Test helper: clear all IP buckets. */
export function _clearIpBuckets(): void {
  ipBuckets.clear();
}

/** Test helper: peek at an IP bucket without incrementing. */
export function _getBucket(key: string): IpBucket | undefined {
  return ipBuckets.get(key);
}
