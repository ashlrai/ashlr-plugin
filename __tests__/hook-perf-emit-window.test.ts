/**
 * Behavior contract for the SessionEnd hook-latency summary: only the recent
 * window counts, outliers show up in p99 but not p50, and bad lines are skipped.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { computeHookPerfSummaries } from "../hooks/_hook-perf-emit";

let dir: string;
let path: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "ashlr-perf-window-")); path = join(dir, "hook-timings.jsonl"); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const rec = (hook: string, durationMs: number, ageH = 0) =>
  JSON.stringify({ ts: new Date(Date.now() - ageH * 3_600_000).toISOString(), hook, tool: null, durationMs, outcome: "ok" });

test("records older than the window are excluded from every figure", () => {
  writeFileSync(path, [rec("h", 10), rec("h", 20), rec("h", 5000, 30), rec("old-only", 1, 48)].join("\n") + "\n");
  const s = computeHookPerfSummaries({ timingsPath: path, windowHours: 24 });
  expect(s.map((x) => x.hook_name)).toEqual(["h"]);
  expect(s[0]).toMatchObject({ count: 2 });
  expect(s[0]!.p99_ms).toBeLessThan(100);
  const wide = computeHookPerfSummaries({ timingsPath: path, windowHours: 72 });
  expect(wide.find((x) => x.hook_name === "h")!.count).toBe(3);
  expect(wide.find((x) => x.hook_name === "old-only")!.count).toBe(1);
});

test("one slow outlier moves p99 but not p50", () => {
  const lines = Array.from({ length: 99 }, () => rec("h", 10));
  lines.push(rec("h", 2000));
  writeFileSync(path, lines.join("\n") + "\n");
  const [s] = computeHookPerfSummaries({ timingsPath: path });
  expect(s!.count).toBe(100);
  expect(s!.p50_ms).toBe(10);
  expect(s!.p99_ms).toBeGreaterThan(10);
});

test("garbage lines and bad timestamps are ignored, and the summary carries no paths", () => {
  writeFileSync(path, ["not json", "{}", JSON.stringify({ ts: "yesterday-ish", hook: "h", durationMs: 7 }), rec("h", 30)].join("\n") + "\n");
  const s = computeHookPerfSummaries({ timingsPath: path });
  expect(s).toHaveLength(1);
  expect(s[0]).toEqual({ hook_name: "h", p50_ms: 30, p99_ms: 30, count: 1 });
});

test("the busiest hook is listed first", () => {
  writeFileSync(path, [rec("a", 1), rec("b", 1), rec("b", 2), rec("b", 3)].join("\n") + "\n");
  expect(computeHookPerfSummaries({ timingsPath: path }).map((x) => x.hook_name)).toEqual(["b", "a"]);
});
