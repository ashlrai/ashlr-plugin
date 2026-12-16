/**
 * admin-trigger.ts — Shared bearer-auth and query-param helpers for
 * ASHLR_ADMIN_TRIGGER_TOKEN-gated admin routes.
 */

import type { Context } from "hono";
import { timingSafeEqual } from "crypto";
import { Buffer } from "buffer";
import { logger } from "./logger.js";

/**
 * Constant-time bearer-token comparison. Performs a dummy compare on length
 * mismatch so runtime depends only on input length, not on the secret.
 */
export function safeCompareBearer(provided: string, expected: string): boolean {
  if (!provided || !expected) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) {
    timingSafeEqual(a, a);
    return false;
  }
  return timingSafeEqual(a, b);
}

/**
 * Parse a positive integer query parameter, clamping to `maxValue` and
 * falling back to `defaultValue` when missing, non-numeric, or <= 0.
 */
export function parsePositiveIntParam(
  raw: string | undefined,
  defaultValue: number,
  maxValue: number,
): number {
  if (!raw) return defaultValue;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n <= 0) return defaultValue;
  return Math.min(n, maxValue);
}

export interface AdminTriggerAuthOptions {
  /** Structured fields attached to the token_unset warning log. */
  logFields: Record<string, unknown>;
  /** Route label used in the token_unset warning message prefix. */
  logPrefix: string;
}

/**
 * Bearer-auth precheck for ASHLR_ADMIN_TRIGGER_TOKEN endpoints.
 *
 * Returns a 503 Response when the token env var is unset (surface off),
 * a 401 Response when the Authorization bearer is missing or wrong,
 * or null when auth passes.
 */
export function requireAdminTrigger(
  c: Context,
  requestId: string,
  opts: AdminTriggerAuthOptions,
): Response | null {
  const expected = process.env["ASHLR_ADMIN_TRIGGER_TOKEN"];
  if (!expected) {
    logger.warn(
      { ...opts.logFields, requestId, reason: "token_unset" },
      `${opts.logPrefix}: rejected (ASHLR_ADMIN_TRIGGER_TOKEN unset)`,
    );
    return c.json(
      { error: "Endpoint disabled (admin trigger token not configured)", requestId },
      503,
    );
  }

  const authHeader = c.req.header("authorization") ?? c.req.header("Authorization") ?? "";
  const provided = authHeader.startsWith("Bearer ")
    ? authHeader.slice("Bearer ".length).trim()
    : "";

  if (!safeCompareBearer(provided, expected)) {
    return c.json({ error: "Unauthorized", requestId }, 401);
  }

  return null;
}
