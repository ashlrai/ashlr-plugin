/**
 * admin-trigger.test.ts — Direct unit tests for shared ASHLR_ADMIN_TRIGGER_TOKEN
 * bearer-auth and positive-integer query-parameter helpers.
 */

import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { Hono } from "hono";
import {
  safeCompareBearer,
  parsePositiveIntParam,
  requireAdminTrigger,
} from "../src/lib/admin-trigger.js";

const TEST_TOKEN = "test-admin-trigger-token-fixture";

describe("safeCompareBearer", () => {
  it("returns true for identical non-empty tokens", () => {
    expect(safeCompareBearer(TEST_TOKEN, TEST_TOKEN)).toBe(true);
  });

  it("returns false for empty provided or expected tokens", () => {
    expect(safeCompareBearer("", TEST_TOKEN)).toBe(false);
    expect(safeCompareBearer(TEST_TOKEN, "")).toBe(false);
    expect(safeCompareBearer("", "")).toBe(false);
  });

  it("returns false for same-length and different-length mismatches", () => {
    expect(safeCompareBearer("test-admin-trigger-token-fixturX", TEST_TOKEN)).toBe(false);
    expect(safeCompareBearer("short", TEST_TOKEN)).toBe(false);
    expect(safeCompareBearer(`${TEST_TOKEN}-extra`, TEST_TOKEN)).toBe(false);
  });
});

describe("parsePositiveIntParam", () => {
  it("returns defaultValue when missing, non-numeric, zero, or negative", () => {
    expect(parsePositiveIntParam(undefined, 30, 365)).toBe(30);
    expect(parsePositiveIntParam("", 30, 365)).toBe(30);
    expect(parsePositiveIntParam("abc", 30, 365)).toBe(30);
    expect(parsePositiveIntParam("0", 30, 365)).toBe(30);
    expect(parsePositiveIntParam("-5", 30, 365)).toBe(30);
  });

  it("parses valid positive integers and clamps at maxValue", () => {
    expect(parsePositiveIntParam("14", 30, 365)).toBe(14);
    expect(parsePositiveIntParam("365", 30, 365)).toBe(365);
    expect(parsePositiveIntParam("9999", 30, 365)).toBe(365);
  });
});

describe("requireAdminTrigger", () => {
  let prevToken: string | undefined;

  function makeApp() {
    const app = new Hono();
    app.get("/probe", (c) => {
      const denied = requireAdminTrigger(c, "req-test-1", {
        logFields: { event: "admin_probe" },
        logPrefix: "admin-probe",
      });
      if (denied) return denied;
      return c.json({ ok: true, requestId: "req-test-1" });
    });
    return app;
  }

  beforeEach(() => {
    prevToken = process.env["ASHLR_ADMIN_TRIGGER_TOKEN"];
    process.env["ASHLR_ADMIN_TRIGGER_TOKEN"] = TEST_TOKEN;
  });

  afterEach(() => {
    if (prevToken === undefined) delete process.env["ASHLR_ADMIN_TRIGGER_TOKEN"];
    else process.env["ASHLR_ADMIN_TRIGGER_TOKEN"] = prevToken;
  });

  it("returns 503 when ASHLR_ADMIN_TRIGGER_TOKEN is unset", async () => {
    delete process.env["ASHLR_ADMIN_TRIGGER_TOKEN"];
    const res = await makeApp().request("/probe", {
      headers: { Authorization: `Bearer ${TEST_TOKEN}` },
    });
    expect(res.status).toBe(503);
    const body = await res.json() as { error: string; requestId: string };
    expect(body.requestId).toBe("req-test-1");
    expect(body.error).toContain("not configured");
  });

  it("returns 401 when Authorization header is missing, non-Bearer, or wrong", async () => {
    const app = makeApp();
    for (const headers of [
      {},
      { Authorization: `Basic ${TEST_TOKEN}` },
      { Authorization: "Bearer wrong-token" },
    ] as Record<string, string>[]) {
      const res = await app.request("/probe", { headers });
      expect(res.status).toBe(401);
      const body = await res.json() as { error: string; requestId: string };
      expect(body).toEqual({ error: "Unauthorized", requestId: "req-test-1" });
    }
  });

  it("allows valid Bearer token with surrounding whitespace trimmed", async () => {
    const res = await makeApp().request("/probe", {
      headers: { authorization: `Bearer   ${TEST_TOKEN}  ` },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, requestId: "req-test-1" });
  });
});
