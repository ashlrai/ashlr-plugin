/**
 * savings-report-extras: the session-log counters and nudge section that
 * /ashlr-savings renders. Behavior only: tolerant of junk, never throws.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  countFallbackEvents,
  countWeeklyGrepCalls,
  isGenomeMissing,
  renderNudgeSection,
} from "../scripts/savings-report-extras";

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "ashlr-sre-"));
  mkdirSync(join(home, ".ashlr"), { recursive: true });
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const DAY = 86_400_000;
const rec = (o: Record<string, unknown>) => JSON.stringify(o);
const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();

describe("countWeeklyGrepCalls", () => {
  it("is 0 with no log", () => {
    expect(countWeeklyGrepCalls(home)).toBe(0);
  });

  it("counts grep tools from the last 7 days across rotated and current logs, skipping junk", () => {
    writeFileSync(
      join(home, ".ashlr", "session-log.jsonl.1"),
      [rec({ ts: ago(2), event: "tool_call", tool: "ashlr__grep" }), rec({ ts: ago(30), event: "tool_call", tool: "ashlr__grep" })].join("\n"),
    );
    writeFileSync(
      join(home, ".ashlr", "session-log.jsonl"),
      [
        rec({ ts: ago(1), event: "tool_call", tool: "ashlr__grep" }),
        rec({ ts: ago(1), event: "tool_call", tool: "ashlr__read" }),
        rec({ event: "tool_call", tool: "ashlr__grep" }), // no ts
        "{broken",
        "",
      ].join("\n"),
    );
    expect(countWeeklyGrepCalls(home)).toBe(2);
  });
});

describe("countFallbackEvents", () => {
  it("counts only tool_fallback events and tolerates malformed lines", () => {
    writeFileSync(
      join(home, ".ashlr", "session-log.jsonl"),
      [rec({ event: "tool_fallback" }), rec({ event: "tool_call" }), "nope", rec({ event: "tool_fallback" })].join("\n"),
    );
    expect(countFallbackEvents(home)).toBe(2);
  });

  it("is 0 when there is no log", () => {
    expect(countFallbackEvents(home)).toBe(0);
  });
});

describe("isGenomeMissing", () => {
  it("is true until the manifest exists", () => {
    expect(isGenomeMissing(home)).toBe(true);
    mkdirSync(join(home, ".ashlrcode", "genome"), { recursive: true });
    expect(isGenomeMissing(home)).toBe(true);
    writeFileSync(join(home, ".ashlrcode", "genome", "manifest.json"), "{}");
    expect(isGenomeMissing(home)).toBe(false);
  });
});

describe("renderNudgeSection", () => {
  const s = { shown: 10, clicked: 2, dismissed: 3, conversionPct: 20 };

  it("renders nothing without events", () => {
    expect(renderNudgeSection(undefined, false)).toBe("");
    expect(renderNudgeSection({ ...s, shown: 0 }, false)).toBe("");
  });

  it("shows counts, rate and dismissals for free users", () => {
    const out = renderNudgeSection(s, false);
    expect(out).toContain("pro upgrade nudge:");
    expect(out).toContain("shown 10 · clicked 2 · rate 20.0%");
    expect(out).toContain("dismissed (session ended, no click): 3");
  });

  it("relabels as historical for Pro users and omits a zero dismissed line", () => {
    const out = renderNudgeSection({ ...s, dismissed: 0 }, true);
    expect(out).toContain("historical");
    expect(out).not.toContain("dismissed");
  });
});
