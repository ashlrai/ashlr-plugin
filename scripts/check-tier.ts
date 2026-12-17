#!/usr/bin/env bun
/**
 * check-tier.ts — print the active ashlr tier on stdout.
 *
 * Output: a single token, one of:
 *   "free"  — no pro-token, or token failed validation
 *   "pro"   — valid Pro plan
 *   "team"  — valid Team plan
 *
 * Reads `~/.ashlr/pro-token-cache.json` (24h cache, 7d offline grace).
 * Always exits 0 — callers can trust the output token.
 */

import { cachedTier } from "../servers/_pro.ts";

process.stdout.write(cachedTier());
