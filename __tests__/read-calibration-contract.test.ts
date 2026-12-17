/**
 * Behavior contract for getCalibrationMultiplier(): which measurement wins
 * when calibration.json carries several, and what is ignored.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_MULTIPLIER, getCalibrationMultiplier } from "../scripts/read-calibration";

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "ashlr-calib-contract-")); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function multiplier(extra: Record<string, unknown>, meanRatio = 3): number {
  const p = join(dir, "calibration.json");
  writeFileSync(p, JSON.stringify({ updatedAt: "2026-01-01T00:00:00Z", samples: [], meanRatio, p50: 1, p90: 1, ...extra }));
  return getCalibrationMultiplier(p);
}

describe("calibration source preference", () => {
  test("pattern-matched measurements beat every other figure", () => {
    expect(multiplier({ measuredMean: 7, measuredCount: 5, coreFallbackMean: 2, coreFallbackCount: 4 })).toBe(7);
  });
  test("core-fallback measurements are used when nothing was pattern-matched", () => {
    expect(multiplier({ measuredMean: 7, measuredCount: 0, coreFallbackMean: 2, coreFallbackCount: 4 })).toBe(2);
    expect(multiplier({ coreFallbackMean: 2, coreFallbackCount: 4 })).toBe(2);
  });
  test("the overall mean is the last resort", () => {
    expect(multiplier({})).toBe(3);
    expect(multiplier({ measuredMean: 7, coreFallbackMean: 2 })).toBe(3); // no counts: not trusted
  });
  test("unusable specialised means fall through instead of poisoning the result", () => {
    expect(multiplier({ measuredMean: 0, measuredCount: 5, coreFallbackMean: -1, coreFallbackCount: 5 })).toBe(3);
    expect(multiplier({ measuredMean: "9", measuredCount: 5 })).toBe(3);
    expect(multiplier({ measuredMean: null, measuredCount: 5, coreFallbackMean: 2, coreFallbackCount: 1 })).toBe(2);
  });
  test("a bad overall mean ignores the specialised ones and uses the default", () => {
    expect(multiplier({ measuredMean: 7, measuredCount: 5 }, 0)).toBe(DEFAULT_MULTIPLIER);
  });
});
