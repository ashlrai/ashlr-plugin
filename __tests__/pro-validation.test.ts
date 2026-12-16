/**
 * __tests__/pro-validation.test.ts
 *
 * Hermetic tests for servers/_pro.ts: validateProToken() and the shared
 * pro-token file helpers (path, read, env-first resolve, presence check).
 * All FS and network calls are injected via opts; no real files are touched.
 */

import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { mkdir, writeFile, rm } from "fs/promises";
import { join } from "path";
import { tmpdir } from "os";
import { randomBytes } from "crypto";

import {
  validateProToken,
  isProSync,
  isProAssumeEnabled,
  proTokenPath,
  proTokenCachePath,
  readProTokenFile,
  resolveProToken,
  hasProTokenFile,
  cachedTier,
} from "../servers/_pro";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeHome(): string {
  return join(tmpdir(), "ashlr-test-" + randomBytes(6).toString("hex"));
}

async function setupHome(home: string): Promise<void> {
  await mkdir(join(home, ".ashlr"), { recursive: true });
}

async function writeToken(home: string, token: string): Promise<void> {
  await writeFile(proTokenPath(home), token, { mode: 0o600 });
}

async function writeCache(
  home: string,
  cache: {
    valid: boolean;
    plan: string | null;
    trialEndsAt: string | null;
    validatedAt: string;
  },
): Promise<void> {
  await writeFile(proTokenCachePath(home), JSON.stringify(cache), { mode: 0o600 });
}

type FetchLike = (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => Promise<Response>;

/** Fake fetch that returns 200 with a given tier. */
function okFetch(tier: string): FetchLike {
  return async (_input, _init) => {
    return new Response(
      JSON.stringify({ userId: "u1", email: "test@example.com", tier }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  };
}

/** Fake fetch that returns 401. */
function unauthorizedFetch(): FetchLike {
  return async (_input, _init) => {
    return new Response(JSON.stringify({ error: "Invalid or expired token" }), {
      status: 401,
      headers: { "Content-Type": "application/json" },
    });
  };
}

/** Fake fetch that throws (network error). */
function networkErrorFetch(): FetchLike {
  return async (_input, _init) => {
    throw new Error("fetch failed: connection refused");
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("validateProToken", () => {
  let home: string;

  beforeEach(async () => {
    home = makeHome();
    await setupHome(home);
  });

  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  // ── 1. No token file ────────────────────────────────────────────────────────

  it("returns { valid: false, reason: no-token } when token file is absent", async () => {
    const result = await validateProToken({
      homeOverride: home,
      fetchImpl: okFetch("pro"),
    });

    expect(result.valid).toBe(false);
    expect(result.reason).toBe("no-token");
    expect(result.plan).toBeNull();
  });

  // ── 2. Token + 200 response ─────────────────────────────────────────────────

  it("returns { valid: true, plan } and writes cache on 200", async () => {
    await writeToken(home, "tok_abc123");

    const result = await validateProToken({
      homeOverride: home,
      fetchImpl: okFetch("pro"),
    });

    expect(result.valid).toBe(true);
    expect(result.plan).toBe("pro");
    expect(result.validatedAt).not.toBeNull();

    // Cache should be on disk
    const { readFileSync } = await import("fs");
    const raw = readFileSync(proTokenCachePath(home), "utf-8");
    const cache = JSON.parse(raw);
    expect(cache.valid).toBe(true);
    expect(cache.plan).toBe("pro");
    expect(typeof cache.validatedAt).toBe("string");
  });

  it("returns { valid: true } for team tier", async () => {
    await writeToken(home, "tok_team");

    const result = await validateProToken({
      homeOverride: home,
      fetchImpl: okFetch("team"),
    });

    expect(result.valid).toBe(true);
    expect(result.plan).toBe("team");
  });

  it("returns { valid: false } for free tier on 200", async () => {
    await writeToken(home, "tok_free");

    const result = await validateProToken({
      homeOverride: home,
      fetchImpl: okFetch("free"),
    });

    expect(result.valid).toBe(false);
    expect(result.plan).toBe("free");
  });

  // ── 3. Token + 401 ──────────────────────────────────────────────────────────

  it("renames token to .invalid and returns { valid: false, reason: expired-or-revoked } on 401", async () => {
    await writeToken(home, "tok_revoked");

    const result = await validateProToken({
      homeOverride: home,
      fetchImpl: unauthorizedFetch(),
    });

    expect(result.valid).toBe(false);
    expect(result.reason).toBe("expired-or-revoked");

    // Token file should be gone; .invalid should exist
    const { existsSync } = await import("fs");
    expect(existsSync(proTokenPath(home))).toBe(false);
    expect(existsSync(proTokenPath(home) + ".invalid")).toBe(true);
  });

  // ── 4. Cache < 24h → no network call ────────────────────────────────────────

  it("uses cache directly when validatedAt < 24h ago — no fetch call", async () => {
    await writeToken(home, "tok_cached");
    const recentTime = new Date(Date.now() - 1 * 60 * 60 * 1000).toISOString(); // 1h ago
    await writeCache(home, {
      valid: true,
      plan: "pro",
      trialEndsAt: null,
      validatedAt: recentTime,
    });

    let fetchCalled = false;
    const trackingFetch: FetchLike = async (...args) => {
      fetchCalled = true;
      return okFetch("pro")(...args);
    };

    const result = await validateProToken({
      homeOverride: home,
      fetchImpl: trackingFetch,
    });

    expect(fetchCalled).toBe(false);
    expect(result.valid).toBe(true);
    expect(result.plan).toBe("pro");
    expect(result.reason).toBe("cached");
  });

  // ── 5. Cache > 24h but < 7d + network offline ────────────────────────────────

  it("falls back to stale cache (24h–7d) on network error and returns cached value", async () => {
    await writeToken(home, "tok_stale");
    const staleTime = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString(); // 2d ago
    await writeCache(home, {
      valid: true,
      plan: "pro",
      trialEndsAt: null,
      validatedAt: staleTime,
    });

    // 2 days is within the 24h–7d "stale but valid" window → background refresh,
    // not synchronous re-validate. Result should use cached value.
    const result = await validateProToken({
      homeOverride: home,
      fetchImpl: networkErrorFetch(),
      nowMs: Date.now(),
    });

    expect(result.valid).toBe(true);
    expect(result.plan).toBe("pro");
    expect(result.reason).toBe("cached");
  });

  it("re-validates synchronously when cache is older than 7 days and falls back on network error", async () => {
    await writeToken(home, "tok_ancient");
    const ancientTime = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString(); // 8d ago
    await writeCache(home, {
      valid: true,
      plan: "pro",
      trialEndsAt: null,
      validatedAt: ancientTime,
    });

    const result = await validateProToken({
      homeOverride: home,
      fetchImpl: networkErrorFetch(),
    });

    // Falls back to stale cache because that's the best we have
    expect(result.reason).toBe("network-error");
    expect(result.valid).toBe(true); // still returns cached true
  });

  // ── 6. Fresh validate after >7d cache with valid network ─────────────────────

  it("re-validates and updates cache when cache > 7d old and network is available", async () => {
    await writeToken(home, "tok_refresh");
    const ancientTime = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString();
    await writeCache(home, {
      valid: true,
      plan: "team",
      trialEndsAt: null,
      validatedAt: ancientTime,
    });

    const result = await validateProToken({
      homeOverride: home,
      fetchImpl: okFetch("pro"), // tier changed server-side
    });

    expect(result.valid).toBe(true);
    expect(result.plan).toBe("pro"); // fresh value from network
  });
});

// ---------------------------------------------------------------------------
// isProSync
// ---------------------------------------------------------------------------

describe("isProSync", () => {
  let home: string;

  beforeEach(async () => {
    home = makeHome();
    await setupHome(home);
  });

  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  it("returns false when no cache file exists", () => {
    expect(isProSync(home)).toBe(false);
  });

  it("returns true when cache is valid and < 7d old", async () => {
    await writeCache(home, {
      valid: true,
      plan: "pro",
      trialEndsAt: null,
      validatedAt: new Date(Date.now() - 1 * 60 * 60 * 1000).toISOString(),
    });
    expect(isProSync(home)).toBe(true);
  });

  it("returns false when cache is valid=false", async () => {
    await writeCache(home, {
      valid: false,
      plan: "free",
      trialEndsAt: null,
      validatedAt: new Date().toISOString(),
    });
    expect(isProSync(home)).toBe(false);
  });

  it("returns false when cache is > 7d old", async () => {
    await writeCache(home, {
      valid: true,
      plan: "pro",
      trialEndsAt: null,
      validatedAt: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString(),
    });
    expect(isProSync(home)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// ASHLR_PRO_ASSUME — offline / air-gapped override
// ---------------------------------------------------------------------------

describe("ASHLR_PRO_ASSUME override", () => {
  let home: string;
  let priorEnv: string | undefined;

  beforeEach(async () => {
    home = makeHome();
    await setupHome(home);
    priorEnv = process.env.ASHLR_PRO_ASSUME;
    delete process.env.ASHLR_PRO_ASSUME;
  });

  afterEach(async () => {
    if (priorEnv === undefined) delete process.env.ASHLR_PRO_ASSUME;
    else process.env.ASHLR_PRO_ASSUME = priorEnv;
    await rm(home, { recursive: true, force: true });
  });

  it("isProSync returns true with ASHLR_PRO_ASSUME=true and no Pro token file", () => {
    process.env.ASHLR_PRO_ASSUME = "true";
    expect(isProSync(home)).toBe(true);
  });

  it("isProSync returns true with ASHLR_PRO_ASSUME=true even when cache is > 7d old", async () => {
    await writeCache(home, {
      valid: true,
      plan: "pro",
      trialEndsAt: null,
      validatedAt: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString(),
    });
    process.env.ASHLR_PRO_ASSUME = "true";
    expect(isProSync(home)).toBe(true);
  });

  it("isProSync override is case-insensitive (ASHLR_PRO_ASSUME=TRUE)", () => {
    process.env.ASHLR_PRO_ASSUME = "TRUE";
    expect(isProSync(home)).toBe(true);
  });

  it("isProSync returns false when ASHLR_PRO_ASSUME=false / 0 / unset with no cache", () => {
    delete process.env.ASHLR_PRO_ASSUME;
    expect(isProSync(home)).toBe(false);

    process.env.ASHLR_PRO_ASSUME = "false";
    expect(isProSync(home)).toBe(false);

    process.env.ASHLR_PRO_ASSUME = "0";
    expect(isProSync(home)).toBe(false);

    process.env.ASHLR_PRO_ASSUME = "no";
    expect(isProSync(home)).toBe(false);

    process.env.ASHLR_PRO_ASSUME = "off";
    expect(isProSync(home)).toBe(false);

    process.env.ASHLR_PRO_ASSUME = "";
    expect(isProSync(home)).toBe(false);
  });

  it("isProAssumeEnabled honors truthy / falsy values", () => {
    expect(isProAssumeEnabled({})).toBe(false);
    expect(isProAssumeEnabled({ ASHLR_PRO_ASSUME: "true" })).toBe(true);
    expect(isProAssumeEnabled({ ASHLR_PRO_ASSUME: "TRUE" })).toBe(true);
    expect(isProAssumeEnabled({ ASHLR_PRO_ASSUME: "1" })).toBe(true);
    expect(isProAssumeEnabled({ ASHLR_PRO_ASSUME: "yes" })).toBe(true);
    expect(isProAssumeEnabled({ ASHLR_PRO_ASSUME: "false" })).toBe(false);
    expect(isProAssumeEnabled({ ASHLR_PRO_ASSUME: "0" })).toBe(false);
    expect(isProAssumeEnabled({ ASHLR_PRO_ASSUME: "" })).toBe(false);
    expect(isProAssumeEnabled({ ASHLR_PRO_ASSUME: "  off  " })).toBe(false);
  });
});


// ---------------------------------------------------------------------------
// Shared pro-token file helpers
// ---------------------------------------------------------------------------

describe("pro-token file helpers", () => {
  let home: string;
  let savedEnv: string | undefined;

  beforeEach(async () => {
    home = makeHome();
    await setupHome(home);
    savedEnv = process.env.ASHLR_PRO_TOKEN;
    delete process.env.ASHLR_PRO_TOKEN;
  });

  afterEach(async () => {
    if (savedEnv === undefined) delete process.env.ASHLR_PRO_TOKEN;
    else process.env.ASHLR_PRO_TOKEN = savedEnv;
    await rm(home, { recursive: true, force: true });
  });

  it("proTokenPath is <home>/.ashlr/pro-token", () => {
    expect(proTokenPath(home)).toBe(join(home, ".ashlr", "pro-token"));
  });

  it("missing file: read → null, resolve → null, present → false", () => {
    expect(readProTokenFile(home)).toBeNull();
    expect(resolveProToken(home)).toBeNull();
    expect(hasProTokenFile(home)).toBe(false);
  });

  it("whitespace-only file reads as null but still counts as present (non-empty file)", async () => {
    await writeToken(home, "  \n");
    expect(readProTokenFile(home)).toBeNull();
    expect(hasProTokenFile(home)).toBe(true);
  });

  it("empty file reads as null and is not present", async () => {
    await writeToken(home, "");
    expect(readProTokenFile(home)).toBeNull();
    expect(hasProTokenFile(home)).toBe(false);
  });

  it("reads and trims the token file", async () => {
    await writeToken(home, "  tok-file-0000\n");
    expect(readProTokenFile(home)).toBe("tok-file-0000");
    expect(resolveProToken(home)).toBe("tok-file-0000");
    expect(hasProTokenFile(home)).toBe(true);
  });

  it("a directory at the token path is not a token", async () => {
    await mkdir(proTokenPath(home));
    expect(readProTokenFile(home)).toBeNull();
    expect(hasProTokenFile(home)).toBe(false);
  });

  it("ASHLR_PRO_TOKEN wins over the file; blank env falls through", async () => {
    await writeToken(home, "tok-file-0000");
    process.env.ASHLR_PRO_TOKEN = "  tok-env-0000 ";
    expect(resolveProToken(home)).toBe("tok-env-0000");
    process.env.ASHLR_PRO_TOKEN = "   ";
    expect(resolveProToken(home)).toBe("tok-file-0000");
  });
});

// ---------------------------------------------------------------------------
// cachedTier (shared by check-tier, genome-cloud-sync, session-start)
// ---------------------------------------------------------------------------

describe("cachedTier", () => {
  let home: string;
  const NOW = Date.parse("2026-12-16T00:00:00Z");
  const DAY = 24 * 60 * 60 * 1000;

  beforeEach(async () => {
    home = makeHome();
    await setupHome(home);
  });

  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  async function cache(body: unknown): Promise<void> {
    await writeFile(proTokenCachePath(home), typeof body === "string" ? body : JSON.stringify(body));
  }

  it("missing or malformed cache → free", async () => {
    expect(cachedTier(home, NOW)).toBe("free");
    await cache("{not json");
    expect(cachedTier(home, NOW)).toBe("free");
    await cache("null");
    expect(cachedTier(home, NOW)).toBe("free");
  });

  it("valid fresh cache reports pro / team; unknown plan → free", async () => {
    const validatedAt = new Date(NOW - DAY).toISOString();
    await cache({ valid: true, plan: "pro", validatedAt });
    expect(cachedTier(home, NOW)).toBe("pro");
    await cache({ valid: true, plan: "team", validatedAt });
    expect(cachedTier(home, NOW)).toBe("team");
    await cache({ valid: true, plan: "enterprise", validatedAt });
    expect(cachedTier(home, NOW)).toBe("free");
  });

  it("invalid, missing validatedAt, unparseable validatedAt, or past 7-day grace → free", async () => {
    await cache({ valid: false, plan: "pro", validatedAt: new Date(NOW).toISOString() });
    expect(cachedTier(home, NOW)).toBe("free");
    await cache({ valid: true, plan: "pro" });
    expect(cachedTier(home, NOW)).toBe("free");
    await cache({ valid: true, plan: "pro", validatedAt: "not-a-date" });
    expect(cachedTier(home, NOW)).toBe("free");
    await cache({ valid: true, plan: "pro", validatedAt: new Date(NOW - 7 * DAY).toISOString() });
    expect(cachedTier(home, NOW)).toBe("free");
    await cache({ valid: true, plan: "pro", validatedAt: new Date(NOW - 7 * DAY + 1).toISOString() });
    expect(cachedTier(home, NOW)).toBe("pro");
  });
});
