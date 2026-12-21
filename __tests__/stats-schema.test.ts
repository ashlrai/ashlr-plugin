/**
 * stats-schema.test.ts — public contract for servers/_stats-schema.ts.
 *
 * Every readStats() on every machine runs migrateToV2() over
 * ~/.ashlr/stats.json: legacy v1 files, corrupt values and the WAD-D
 * analytics fields all funnel through this one coercion layer before
 * /ashlr-savings, the status line and the session greeting read them. A
 * silent coercion bug here loses the lifetime savings history the product
 * reports against — yet only currentIsoWeek and emptySession had incidental
 * coverage (weekly-digest, sonar-misc-q10). These tests pin the migration,
 * coercion and date-key behavior at the module boundary.
 */

import { describe, expect, test } from "bun:test";
import {
  currentIsoWeek,
  emptySession,
  emptyStats,
  migrateToV2,
  pruneStaleSessions,
  STALE_SESSION_MS,
  todayKey,
} from "../servers/_stats-schema";

// ---------------------------------------------------------------------------
// emptyStats / emptySession
// ---------------------------------------------------------------------------

describe("emptyStats / emptySession — default shapes", () => {
  test("emptyStats is a fresh v2 file with zeroed lifetime", () => {
    expect(emptyStats()).toEqual({
      schemaVersion: 2,
      sessions: {},
      lifetime: { calls: 0, tokensSaved: 0, rawTotal: 0, byTool: {}, byDay: {} },
    });
  });

  test("emptySession stamps startedAt and zeroes the counters", () => {
    const s = emptySession("2026-12-16T00:00:00.000Z");
    expect(s).toEqual({
      startedAt: "2026-12-16T00:00:00.000Z",
      lastSavingAt: null,
      calls: 0,
      tokensSaved: 0,
      byTool: {},
    });
    // Default argument produces a parseable ISO timestamp.
    expect(Number.isNaN(Date.parse(emptySession().startedAt))).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// todayKey / currentIsoWeek — UTC date bucketing
// ---------------------------------------------------------------------------

describe("todayKey — UTC date key", () => {
  test("returns YYYY-MM-DD in UTC regardless of local zone", () => {
    expect(todayKey(Date.UTC(2026, 11, 16))).toBe("2026-12-16");
    // 23:30 at UTC-05:00 is already the next UTC day.
    expect(todayKey(Date.parse("2026-12-16T23:30:00-05:00"))).toBe("2026-12-17");
  });
});

describe("currentIsoWeek — ISO 8601 week keys", () => {
  test("mid-year dates key as YYYY-Www with zero-padded week", () => {
    expect(currentIsoWeek(new Date("2026-06-15T12:00:00Z"))).toMatch(/^\d{4}-W\d{2}$/);
    expect(currentIsoWeek(new Date("2026-06-15T12:00:00Z"))).toBe("2026-W25");
  });

  test("year boundary: early-January days can belong to the previous ISO year", () => {
    // 2021-01-01 was a Friday; ISO week 1 of 2021 starts Mon 2021-01-04.
    expect(currentIsoWeek(new Date("2020-12-31T12:00:00Z"))).toBe("2020-W53");
    expect(currentIsoWeek(new Date("2021-01-01T12:00:00Z"))).toBe("2020-W53");
    expect(currentIsoWeek(new Date("2021-01-03T12:00:00Z"))).toBe("2020-W53");
    expect(currentIsoWeek(new Date("2021-01-04T12:00:00Z"))).toBe("2021-W01");
  });

  test("year boundary: late-December days can belong to the next ISO year", () => {
    // 2019-12-30 was the Monday of ISO 2020-W01.
    expect(currentIsoWeek(new Date("2019-12-30T12:00:00Z"))).toBe("2020-W01");
    expect(currentIsoWeek(new Date("2019-12-29T12:00:00Z"))).toBe("2019-W52");
  });
});

// ---------------------------------------------------------------------------
// migrateToV2 — unreadable / non-object input
// ---------------------------------------------------------------------------

describe("migrateToV2 — rejects non-object input without throwing", () => {
  for (const raw of [null, undefined, "", "stats", 42, true, []]) {
    test(`${JSON.stringify(raw)} → a fresh empty v2 file`, () => {
      expect(migrateToV2(raw)).toEqual(emptyStats());
    });
  }

  test("an object with no recognizable fields migrates to defaults", () => {
    const out = migrateToV2({ something: "else" });
    expect(out.schemaVersion).toBe(2);
    expect(out.sessions).toEqual({});
    expect(out.lifetime).toEqual({ calls: 0, tokensSaved: 0, byTool: {}, byDay: {} });
  });
});

// ---------------------------------------------------------------------------
// migrateToV2 — v1 shape
// ---------------------------------------------------------------------------

describe("migrateToV2 — v1 files", () => {
  test("v1 lifetime carries over; the legacy global session is discarded", () => {
    const v1 = {
      session: { startedAt: "2026-01-01T00:00:00Z", calls: 9, tokensSaved: 99, byTool: {} },
      lifetime: {
        calls: 5,
        tokensSaved: 500,
        byTool: { "ashlr__read": { calls: 5, tokensSaved: 500 } },
        byDay: { "2026-12-01": { calls: 5, tokensSaved: 500 } },
      },
    };
    const out = migrateToV2(v1);
    expect(out.schemaVersion).toBe(2);
    expect(out.sessions).toEqual({});
    expect(out.lifetime.calls).toBe(5);
    expect(out.lifetime.tokensSaved).toBe(500);
    expect(out.lifetime.byTool["ashlr__read"]).toEqual({ calls: 5, tokensSaved: 500 });
    expect(out.lifetime.byDay["2026-12-01"]).toEqual({ calls: 5, tokensSaved: 500 });
  });

  test("a corrupt v1 lifetime coerces to zeros instead of propagating garbage", () => {
    const out = migrateToV2({ lifetime: { calls: "many", tokensSaved: null, byTool: "no" } });
    expect(out.lifetime).toEqual({ calls: 0, tokensSaved: 0, byTool: {}, byDay: {} });
  });
});

// ---------------------------------------------------------------------------
// migrateToV2 — v2 coercion of malformed fields
// ---------------------------------------------------------------------------

describe("migrateToV2 — v2 coercion", () => {
  test("non-numeric counters coerce to 0, missing startedAt is restamped", () => {
    const out = migrateToV2({
      schemaVersion: 2,
      sessions: {
        s1: { calls: "lots", tokensSaved: NaN, byTool: { "ashlr__grep": { calls: "3", tokensSaved: Infinity } } },
      },
      lifetime: { calls: 10, tokensSaved: 200, byTool: {}, byDay: {} },
    });
    const s = out.sessions["s1"]!;
    expect(s.calls).toBe(0);
    expect(s.tokensSaved).toBe(0);
    expect(s.lastSavingAt).toBeNull();
    expect(Number.isNaN(Date.parse(s.startedAt))).toBe(false);
    expect(s.byTool["ashlr__grep"]).toEqual({ calls: 0, tokensSaved: 0 });
    expect(out.lifetime.calls).toBe(10);
  });

  test("null session buckets and non-object sessions maps degrade to {}", () => {
    const out = migrateToV2({
      schemaVersion: 2,
      sessions: { good: null },
      lifetime: {},
    });
    expect(out.sessions["good"]!.calls).toBe(0);
    const out2 = migrateToV2({ schemaVersion: 2, sessions: "not-a-map", lifetime: {} });
    expect(out2.sessions).toEqual({});
  });

  test("rawTotal only appears on the migrated file when it was recorded", () => {
    // Documented byte-stability contract: pre-v1.18 files must not grow a
    // spurious rawTotal:0 tag their writers never emitted.
    const legacy = migrateToV2({ schemaVersion: 2, sessions: {}, lifetime: { calls: 1, tokensSaved: 5, byTool: {}, byDay: {} } });
    expect("rawTotal" in legacy.lifetime).toBe(false);
    const recorded = migrateToV2({ schemaVersion: 2, sessions: {}, lifetime: { calls: 1, tokensSaved: 5, rawTotal: 1200, byTool: {}, byDay: {} } });
    expect(recorded.lifetime.rawTotal).toBe(1200);
    const zero = migrateToV2({ schemaVersion: 2, sessions: {}, lifetime: { calls: 1, tokensSaved: 5, rawTotal: 0, byTool: {}, byDay: {} } });
    expect("rawTotal" in zero.lifetime).toBe(false);
  });

  test("measured-savings fields are carried only when positive", () => {
    const out = migrateToV2({
      schemaVersion: 2,
      sessions: {
        s1: { calls: 1, tokensSaved: 5, byTool: {}, tokensSavedMeasured: 40, measuredCalls: 1 },
        s2: { calls: 1, tokensSaved: 5, byTool: {}, tokensSavedMeasured: 0, measuredCalls: 0 },
      },
      lifetime: { calls: 2, tokensSaved: 10, byTool: {}, byDay: {}, tokensSavedMeasured: 80, measuredCalls: 2 },
    });
    expect(out.sessions["s1"]).toMatchObject({ tokensSavedMeasured: 40, measuredCalls: 1 });
    expect("tokensSavedMeasured" in out.sessions["s2"]!).toBe(false);
    expect("measuredCalls" in out.sessions["s2"]!).toBe(false);
    expect(out.lifetime).toMatchObject({ tokensSavedMeasured: 80, measuredCalls: 2 });
  });
});

// ---------------------------------------------------------------------------
// migrateToV2 — WAD-D top-level fields
// ---------------------------------------------------------------------------

describe("migrateToV2 — WAD-D analytics fields", () => {
  const base = () => ({ schemaVersion: 2 as const, sessions: {}, lifetime: { calls: 0, tokensSaved: 0, byTool: {}, byDay: {} } });

  test("well-formed fields survive the migration verbatim", () => {
    const out = migrateToV2({
      ...base(),
      user_first_active_at: "2026-01-01T00:00:00Z",
      user_last_active_at: "2026-12-16T00:00:00Z",
      onboarding_completed_at: "2026-01-02T00:00:00Z",
      first_savings_at: "2026-01-03T00:00:00Z",
      daily_active: { "2026-12-01": true, "2026-12-15": true },
      savings_invocations_by_week: { "2026-W50": 3 },
      summarization: { calls: 4, cacheHits: 1 },
    });
    expect(out.user_first_active_at).toBe("2026-01-01T00:00:00Z");
    expect(out.user_last_active_at).toBe("2026-12-16T00:00:00Z");
    expect(out.onboarding_completed_at).toBe("2026-01-02T00:00:00Z");
    expect(out.first_savings_at).toBe("2026-01-03T00:00:00Z");
    expect(out.daily_active).toEqual({ "2026-12-01": true, "2026-12-15": true });
    expect(out.savings_invocations_by_week).toEqual({ "2026-W50": 3 });
    expect(out.summarization).toEqual({ calls: 4, cacheHits: 1 });
  });

  test("malformed scalar fields are dropped, not coerced", () => {
    for (const key of ["user_first_active_at", "user_last_active_at", "onboarding_completed_at", "first_savings_at"] as const) {
      expect(migrateToV2({ ...base(), [key]: "" })[key]).toBeUndefined();
      expect(migrateToV2({ ...base(), [key]: 123 })[key]).toBeUndefined();
    }
  });

  test("daily_active keeps only padded YYYY-MM-DD keys with value === true", () => {
    const out = migrateToV2({
      ...base(),
      daily_active: {
        "2026-12-01": true,
        "2026-12-02": false,   // false is not "active"
        "2026-12-03": "yes",   // non-boolean
        "2026-1-1": true,      // unpadded
        "garbage": true,       // not a date
      },
    });
    expect(out.daily_active).toEqual({ "2026-12-01": true });
  });

  test("an all-invalid daily_active map is dropped entirely", () => {
    const out = migrateToV2({ ...base(), daily_active: { nope: true } });
    expect("daily_active" in out).toBe(false);
    expect(migrateToV2({ ...base(), daily_active: ["2026-12-01"] }).daily_active).toBeUndefined();
  });

  test("savings_invocations_by_week keeps ISO-week keys with finite non-negative counts", () => {
    const out = migrateToV2({
      ...base(),
      savings_invocations_by_week: {
        "2026-W50": 3,
        "2026-W51": 3.9,     // floats floor
        "2026-W52": -1,      // negatives dropped
        "2026-W1": 3,        // unpadded week dropped
        "W50": 3,            // missing year dropped
        "2026-W53": "3",     // non-number dropped
      },
    });
    expect(out.savings_invocations_by_week).toEqual({ "2026-W50": 3, "2026-W51": 3 });
  });

  test("WAD-D fields survive on v1 files too (migration does not drop analytics)", () => {
    const out = migrateToV2({
      lifetime: { calls: 1, tokensSaved: 5, byTool: {}, byDay: {} },
      user_first_active_at: "2026-01-01T00:00:00Z",
      daily_active: { "2026-12-01": true },
    });
    expect(out.user_first_active_at).toBe("2026-01-01T00:00:00Z");
    expect(out.daily_active).toEqual({ "2026-12-01": true });
  });
});

// ---------------------------------------------------------------------------
// pruneStaleSessions
// ---------------------------------------------------------------------------

describe("pruneStaleSessions — orphaned session buckets", () => {
  const NOW = Date.parse("2026-12-21T12:00:00.000Z");
  const iso = (agoMs: number) => new Date(NOW - agoMs).toISOString();
  const HOUR = 60 * 60_000;

  test("drops buckets idle past the window and keeps the rest", () => {
    const sessions = {
      // Started long ago but saved recently: still live.
      live: { ...emptySession(iso(30 * 24 * HOUR)), lastSavingAt: iso(HOUR) },
      "just-inside": { ...emptySession(iso(STALE_SESSION_MS - HOUR)) },
      // Never saved anything: age comes from startedAt.
      "never-saved": { ...emptySession(iso(STALE_SESSION_MS + HOUR)) },
      orphan: { ...emptySession(iso(90 * 24 * HOUR)), lastSavingAt: iso(60 * 24 * HOUR), calls: 4, tokensSaved: 900 },
    };
    expect(pruneStaleSessions(sessions, "current", NOW)).toBe(2);
    expect(Object.keys(sessions).sort()).toEqual(["just-inside", "live"]);
  });

  test("never drops the session being started, however old its bucket", () => {
    const sessions = { resumed: { ...emptySession(iso(40 * 24 * HOUR)), calls: 7 } };
    expect(pruneStaleSessions(sessions, "resumed", NOW)).toBe(0);
    expect(sessions.resumed.calls).toBe(7);
  });

  test("keeps a bucket whose timestamps cannot be read", () => {
    const sessions = { odd: { ...emptySession(), startedAt: undefined as unknown as string } };
    expect(pruneStaleSessions(sessions, "current", NOW)).toBe(0);
    expect(sessions.odd).toBeDefined();
  });

  test("an empty map is a no-op", () => {
    expect(pruneStaleSessions({}, "current", NOW)).toBe(0);
  });
});
