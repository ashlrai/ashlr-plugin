/**
 * nudge-events summary readers: sync and async must agree, survive junk, and
 * never throw. The dashboard renders the sync one under setInterval.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nudgeEventsPath, readNudgeSummary, readNudgeSummarySync } from "../servers/_nudge-events";

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "ashlr-nudge-"));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

function writeLog(lines: string[]) {
  mkdirSync(join(home, ".ashlr"), { recursive: true });
  writeFileSync(nudgeEventsPath(home), lines.join("\n"));
}
const ev = (event: string) => JSON.stringify({ event });

describe("readNudgeSummary / readNudgeSummarySync", () => {
  it("returns an all-zero summary when the log is missing", async () => {
    const zero = { shown: 0, clicked: 0, dismissed: 0, conversionPct: 0 };
    expect(readNudgeSummarySync(home)).toEqual(zero);
    expect(await readNudgeSummary(home)).toEqual(zero);
  });

  it("tallies events, ignores junk and unknown events, and rounds conversion to 1 decimal", async () => {
    writeLog([
      ...Array(3).fill(ev("nudge_shown")),
      ev("nudge_clicked"),
      ev("nudge_dismissed_implicitly"),
      ev("something_else"),
      "  ",
      "{oops",
    ]);
    const expected = { shown: 3, clicked: 1, dismissed: 1, conversionPct: 33.3 };
    expect(readNudgeSummarySync(home)).toEqual(expected);
    expect(await readNudgeSummary(home)).toEqual(expected);
  });

  it("reports 0% conversion when only clicks were logged", () => {
    writeLog([ev("nudge_clicked")]);
    expect(readNudgeSummarySync(home)).toEqual({ shown: 0, clicked: 1, dismissed: 0, conversionPct: 0 });
  });

  it("does not throw when the log path is unreadable (a directory)", async () => {
    mkdirSync(nudgeEventsPath(home), { recursive: true });
    expect(readNudgeSummarySync(home).shown).toBe(0);
    expect((await readNudgeSummary(home)).shown).toBe(0);
  });
});
