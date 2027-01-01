/**
 * Contracts for the miss-tracker's state helpers. Miss-stat files are
 * untrusted input (hand-edited, truncated, or from another version), so the
 * rules for counts, extensions and caps are what keep tuning safe.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import {
  MAX_COUNT,
  MAX_EXT_KEYS,
  OTHER_EXT,
  capExtensions,
  safeCount,
  safeExt,
  sanitizeRepoMissFile,
  trackingDisabledReason,
  trackingEnabled,
  writeStateJson,
} from "../servers/_miss-tracker";

describe("safeCount", () => {
  test("keeps positive finite numbers, floored", () => {
    expect(safeCount(5)).toBe(5);
    expect(safeCount(5.9)).toBe(5);
  });
  test("zero, negatives, NaN, infinities and non-numbers become 0", () => {
    for (const v of [0, -3, Number.NaN, Infinity, -Infinity, "7", null, undefined, {}, []]) {
      expect(safeCount(v)).toBe(0);
    }
  });
  test("is clamped to MAX_COUNT", () => {
    expect(safeCount(MAX_COUNT * 10)).toBe(MAX_COUNT);
  });
});

describe("safeExt", () => {
  test("accepts lowercase dotted extensions and the (none) / (other) markers", () => {
    for (const e of [".ts", ".tsx", ".c++", ".d_ts", ".a-b", "(none)", "(other)"]) expect(safeExt(e)).toBe(e);
  });
  test("lowercases before validating", () => {
    expect(safeExt(".TS")).toBe(".ts");
  });
  test("anything else folds into (other), so paths and odd names never become keys", () => {
    for (const e of ["", ".", "ts", "/etc/passwd", ".a/b", ".has space", `.${"x".repeat(16)}`, "(NONE)x"]) {
      expect(safeExt(e)).toBe(OTHER_EXT);
    }
  });
});

describe("capExtensions", () => {
  const merge = (a: number, b: number) => a + b;
  const weight = (n: number) => n;

  test("a row within the cap is returned unchanged", () => {
    const row = { ".ts": 1, ".js": 2 };
    expect(capExtensions(row, weight, merge)).toBe(row);
  });

  test("over the cap, keeps the heaviest keys and folds the rest into (other) without losing totals", () => {
    const row: Record<string, number> = {};
    for (let i = 0; i < MAX_EXT_KEYS + 10; i++) row[`.e${i}`] = i + 1;
    const total = Object.values(row).reduce((a, b) => a + b, 0);
    const out = capExtensions(row, weight, merge);
    expect(Object.keys(out).length).toBe(MAX_EXT_KEYS);
    expect(Object.values(out).reduce((a, b) => a + b, 0)).toBe(total);
    expect(out[`.e${MAX_EXT_KEYS + 9}`]).toBe(MAX_EXT_KEYS + 10); // heaviest survives
    expect(out[".e0"]).toBeUndefined(); // lightest folded away
    expect(out[OTHER_EXT]).toBeGreaterThan(0);
  });

  test("an existing (other) bucket is merged into, not duplicated", () => {
    const row: Record<string, number> = { [OTHER_EXT]: 100 };
    for (let i = 0; i < MAX_EXT_KEYS + 5; i++) row[`.e${i}`] = 1;
    const out = capExtensions(row, weight, merge);
    expect(Object.keys(out).length).toBe(MAX_EXT_KEYS);
    expect(Object.values(out).reduce((a, b) => a + b, 0)).toBe(100 + MAX_EXT_KEYS + 5);
  });
});

describe("sanitizeRepoMissFile", () => {
  test("non-object input yields an empty file", () => {
    for (const raw of [null, undefined, 3, "x", [], [{ tools: {} }]]) {
      expect(sanitizeRepoMissFile(raw)).toEqual({ tools: {}, weeks: {} });
    }
  });

  test("unknown tools are dropped and misses can never exceed compressed", () => {
    const out = sanitizeRepoMissFile({
      tools: {
        ashlr__read: { ".ts": { compressed: 3, misses: 99 }, "/bad/path": { compressed: 1, misses: 0 } },
        rm_rf: { ".ts": { compressed: 1, misses: 0 } },
      },
    });
    expect(Object.keys(out.tools)).toEqual(["ashlr__read"]);
    expect(out.tools.ashlr__read![".ts"]).toEqual({ compressed: 3, misses: 3 });
    expect(out.tools.ashlr__read![OTHER_EXT]).toEqual({ compressed: 1, misses: 0 });
  });

  test("weeks keep only valid keys, newest first, capped at 8", () => {
    const weeks: Record<string, unknown> = { "not-a-week": { compressed: 1 } };
    for (let w = 1; w <= 12; w++) weeks[`2026-W${String(w).padStart(2, "0")}`] = { compressed: w, misses: 1, refetchBytes: -5 };
    const out = sanitizeRepoMissFile({ weeks });
    expect(Object.keys(out.weeks).sort().reverse()).toEqual(
      ["2026-W12", "2026-W11", "2026-W10", "2026-W09", "2026-W08", "2026-W07", "2026-W06", "2026-W05"],
    );
    expect(out.weeks["2026-W12"]).toEqual({ compressed: 12, misses: 1, refetchBytes: 0 });
  });
});

describe("tracking switches", () => {
  let savedT: string | undefined;
  let savedL: string | undefined;
  beforeEach(() => {
    savedT = process.env.ASHLR_TUNING;
    savedL = process.env.ASHLR_SESSION_LOG;
    delete process.env.ASHLR_TUNING;
    delete process.env.ASHLR_SESSION_LOG;
  });
  afterEach(() => {
    if (savedT === undefined) delete process.env.ASHLR_TUNING; else process.env.ASHLR_TUNING = savedT;
    if (savedL === undefined) delete process.env.ASHLR_SESSION_LOG; else process.env.ASHLR_SESSION_LOG = savedL;
  });

  test("enabled by default", () => {
    expect(trackingDisabledReason()).toBeNull();
    expect(trackingEnabled()).toBe(true);
  });
  test("ASHLR_TUNING=off and ASHLR_SESSION_LOG=0 each disable it and say why", () => {
    process.env.ASHLR_TUNING = "off";
    expect(trackingDisabledReason()).toBe("ASHLR_TUNING=off");
    expect(trackingEnabled()).toBe(false);
    delete process.env.ASHLR_TUNING;
    process.env.ASHLR_SESSION_LOG = "0";
    expect(trackingDisabledReason()).toBe("ASHLR_SESSION_LOG=0");
    expect(trackingEnabled()).toBe(false);
  });
  test("other values do not disable it", () => {
    process.env.ASHLR_TUNING = "on";
    process.env.ASHLR_SESSION_LOG = "1";
    expect(trackingEnabled()).toBe(true);
  });
});

describe("writeStateJson", () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "ashlr-miss-state-")); });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

  test("creates missing parents and writes JSON owner-only (file 0600, dir 0700)", () => {
    const p = join(dir, "a", "b", "state.json");
    writeStateJson(p, { n: 1 });
    expect(JSON.parse(readFileSync(p, "utf-8"))).toEqual({ n: 1 });
    expect(statSync(p).mode & 0o777).toBe(0o600);
    expect(statSync(join(dir, "a", "b")).mode & 0o777).toBe(0o700);
  });

  test("tightens the mode of a pre-existing permissive file", () => {
    const p = join(dir, "state.json");
    writeStateJson(p, 1);
    chmodSync(p, 0o644);
    writeStateJson(p, 2);
    expect(statSync(p).mode & 0o777).toBe(0o600);
  });
});
