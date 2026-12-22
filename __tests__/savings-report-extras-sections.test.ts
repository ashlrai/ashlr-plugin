/**
 * Behavior contract for the /ashlr-savings extra sections that had no direct
 * test: top projects (built from session-log), best day, and the calibration
 * line. Everything runs against temp files, never the real ~/.ashlr.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildTopProjects,
  readCalibrationState,
  renderBestDaySection,
  renderCalibrationLine,
  renderPerProjectSection,
} from "../scripts/savings-report-extras";
import type { LifetimeBucket } from "../servers/_stats";

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "ashlr-extras-"));
  mkdirSync(join(home, ".ashlr"), { recursive: true });
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const rec = (tool: string, cwd: string, event = "tool_call") =>
  JSON.stringify({ ts: "2026-12-20T10:00:00Z", event, tool, cwd });

describe("buildTopProjects", () => {
  test("no log means no projects", () => {
    expect(buildTopProjects(home)).toEqual([]);
  });

  test("ranks projects by call count and counts distinct tools", () => {
    writeFileSync(
      join(home, ".ashlr", "session-log.jsonl"),
      [
        rec("ashlr__read", "/w/alpha"),
        rec("ashlr__grep", "/w/alpha"),
        rec("ashlr__grep", "/w/alpha"),
        rec("ashlr__read", "/w/beta"),
      ].join("\n") + "\n",
    );
    expect(buildTopProjects(home)).toEqual([
      { name: "alpha", calls: 3, toolVariety: 2 },
      { name: "beta", calls: 1, toolVariety: 1 },
    ]);
  });

  test("session_end and stop-style lines without a cwd, and malformed lines, are not calls", () => {
    writeFileSync(
      join(home, ".ashlr", "session-log.jsonl"),
      [
        rec("ashlr__session", "/w/alpha", "session_end"),
        JSON.stringify({ ts: "2026-12-20T10:00:00Z", event: "stop", session: "s", calls: 9 }),
        "not json",
        JSON.stringify({ event: "tool_call" }),
        rec("ashlr__read", "/w/alpha"),
      ].join("\n") + "\n",
    );
    expect(buildTopProjects(home)).toEqual([{ name: "alpha", calls: 1, toolVariety: 1 }]);
  });

  test("the rotated log counts too, and only the top five are returned", () => {
    writeFileSync(join(home, ".ashlr", "session-log.jsonl.1"), rec("ashlr__read", "/w/old") + "\n");
    const current = ["a", "b", "c", "d", "e", "f"].map((n) => rec("ashlr__read", `/w/${n}`)).join("\n");
    writeFileSync(join(home, ".ashlr", "session-log.jsonl"), current + "\n");
    const names = buildTopProjects(home).map((p) => p.name);
    expect(names).toHaveLength(5);
    expect(names).toContain("old");
  });
});

describe("renderPerProjectSection", () => {
  test("empty list renders nothing", () => {
    expect(renderPerProjectSection([])).toBe("");
  });

  test("pluralises calls and tools, and shortens long names from the left", () => {
    const out = renderPerProjectSection([
      { name: "solo", calls: 1, toolVariety: 1 },
      { name: "x".repeat(40), calls: 12, toolVariety: 3 },
    ]).split("\n");
    expect(out[0]).toBe("top projects (by call count):");
    expect(out[1]).toMatch(/^ {2}solo\s+1 call\s+1 tool$/);
    expect(out[2]).toMatch(/^ {2}\.\.\.x{29}\s+12 calls\s+3 tools$/);
  });
});

describe("renderBestDaySection", () => {
  const life = (byDay: Record<string, { calls: number; tokensSaved: number }>) =>
    ({ byDay } as unknown as LifetimeBucket);

  test("no active days renders nothing", () => {
    expect(renderBestDaySection(life({}))).toBe("");
    expect(renderBestDaySection(life({ "2026-12-01": { calls: 4, tokensSaved: 0 } }))).toBe("");
  });

  test("a lone best day has no comparison line", () => {
    expect(renderBestDaySection(life({ "2026-12-01": { calls: 1, tokensSaved: 500 } }))).toBe(
      "best day:\n  2026-12-01    500 tok saved   1 call",
    );
  });

  test("the comparison averages the six most recent other days, not the six next-best", () => {
    const byDay: Record<string, { calls: number; tokensSaved: number }> = {
      "2026-01-01": { calls: 9, tokensSaved: 10_000 }, // best, long ago
      "2026-02-01": { calls: 1, tokensSaved: 9_000 }, // next-best but stale
    };
    for (let d = 10; d <= 15; d++) byDay[`2026-12-${d}`] = { calls: 1, tokensSaved: 1_000 };
    const out = renderBestDaySection(life(byDay));
    expect(out).toContain("2026-01-01    10,000 tok saved   9 calls");
    expect(out).toContain("(10.0x your recent avg of 1,000 tok/day)");
  });
});

describe("calibration line", () => {
  test("without a calibration file the baseline is called an estimate", () => {
    const p = join(home, "missing.json");
    const state = readCalibrationState(p);
    expect(state.present).toBe(false);
    expect(renderCalibrationLine(state.ratio, state.present, p)).toBe(
      "calibration: grep baseline is estimated (4x -- run calibrate-grep.ts)",
    );
  });

  const writeCal = (extra: Record<string, unknown>) => {
    const p = join(home, "calibration.json");
    writeFileSync(
      p,
      JSON.stringify({ updatedAt: "2026-12-01T00:00:00Z", p50: 1, p90: 1, meanRatio: 5, samples: new Array(10).fill({}), ...extra }),
    );
    return p;
  };

  test("an all-measured file has no quality note", () => {
    const p = writeCal({ measuredMean: 6, measuredCount: 10 });
    const s = readCalibrationState(p);
    expect(s).toEqual({ ratio: 6, present: true });
    expect(renderCalibrationLine(s.ratio, s.present, p)).toBe(
      "calibration: grep baseline is empirical (mean ratio 6.0x)",
    );
  });

  test("partly measured, core-fallback and all-synthetic files say so", () => {
    const line = (extra: Record<string, unknown>) => {
      const p = writeCal(extra);
      return renderCalibrationLine(readCalibrationState(p).ratio, true, p);
    };
    expect(line({ measuredMean: 6, measuredCount: 4 })).toEndWith("(4/10 measured)");
    expect(line({ measuredCount: 0, coreFallbackMean: 2, coreFallbackCount: 7 })).toEndWith("(7/10 core-fallback)");
    expect(line({ measuredCount: 0, coreFallbackCount: 0 })).toEndWith("(all 10 synthetic)");
  });

  test("a corrupt file degrades to the bare headline instead of throwing", () => {
    const p = join(home, "calibration.json");
    writeFileSync(p, "{ nope");
    expect(renderCalibrationLine(4, true, p)).toBe("calibration: grep baseline is empirical (mean ratio 4.0x)");
  });
});
