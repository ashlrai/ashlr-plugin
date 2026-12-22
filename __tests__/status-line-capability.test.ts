/**
 * Contract for `detectCapability` in servers/_status-line-cells.ts: the one
 * place the status line decides whether to emit color, Unicode glyphs and
 * animation. Every Claude Code user with the status line installed hits it on
 * every refresh.
 *
 * NO_COLOR follows https://no-color.org: any non-empty value turns color off,
 * whatever the value is ("0" and "false" included). That matches every other
 * ashlr surface (scripts/ui.ts, session-greet, savings-dashboard) and the
 * documented contract in docs/architecture.md.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";

import { detectCapability } from "../servers/_status-line-cells";
import { buildStatusLine } from "../scripts/savings-status-line";

describe("detectCapability · NO_COLOR", () => {
  for (const value of ["1", "true", "0", "false", "no", "anything"]) {
    test(`NO_COLOR=${JSON.stringify(value)} disables color and animation`, () => {
      const cap = detectCapability({ NO_COLOR: value, COLORTERM: "truecolor", LANG: "en_US.UTF-8" });
      expect(cap.truecolor).toBe(false);
      expect(cap.animate).toBe(false);
      // NO_COLOR is about color only; Unicode glyphs stay available.
      expect(cap.unicode).toBe(true);
    });
  }

  test("an empty NO_COLOR counts as unset", () => {
    const cap = detectCapability({ NO_COLOR: "", COLORTERM: "truecolor" });
    expect(cap.truecolor).toBe(true);
    expect(cap.animate).toBe(true);
  });
});

describe("detectCapability · terminal signals", () => {
  test("COLORTERM truecolor or 24bit turns on color, Unicode and animation", () => {
    for (const colorterm of ["truecolor", "24bit", "TrueColor"]) {
      expect(detectCapability({ COLORTERM: colorterm })).toEqual({ truecolor: true, unicode: true, animate: true });
    }
  });

  test("a bare environment is plain ASCII with no color and no animation", () => {
    expect(detectCapability({})).toEqual({ truecolor: false, unicode: false, animate: false });
  });

  test("ASHLR_STATUS_ANIMATE=0 keeps color but stops animation", () => {
    expect(detectCapability({ COLORTERM: "truecolor", ASHLR_STATUS_ANIMATE: "0" })).toEqual({
      truecolor: true,
      unicode: true,
      animate: false,
    });
  });

  test("ASHLR_STATUS_ANIMATE=1 forces animation on, but never overrides NO_COLOR", () => {
    expect(detectCapability({ ASHLR_STATUS_ANIMATE: "1" }).animate).toBe(true);
    expect(detectCapability({ ASHLR_STATUS_ANIMATE: "1", NO_COLOR: "1" }).truecolor).toBe(false);
  });

  test("TERM xterm or 256color implies Unicode without color", () => {
    for (const term of ["xterm", "xterm-256color", "screen-256color"]) {
      expect(detectCapability({ TERM: term })).toEqual({ truecolor: false, unicode: true, animate: false });
    }
  });

  test("locale follows POSIX precedence: LC_ALL, then LC_CTYPE, then LANG", () => {
    // LC_ALL=C overrides a UTF-8 LANG, so glyphs fall back to ASCII.
    expect(detectCapability({ LC_ALL: "C", LANG: "en_US.UTF-8" }).unicode).toBe(false);
    expect(detectCapability({ LC_CTYPE: "en_US.UTF-8", LANG: "C" }).unicode).toBe(true);
    // An empty variable is skipped, as the C library does.
    expect(detectCapability({ LANG: "", LC_ALL: "", LC_CTYPE: "en_US.UTF-8" }).unicode).toBe(true);
    expect(detectCapability({ LC_ALL: "", LANG: "en_US.UTF-8" }).unicode).toBe(true);
  });
});

describe("buildStatusLine honours NO_COLOR end to end", () => {
  let home: string;
  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "ashlr-statusline-cap-"));
    await mkdir(join(home, ".claude"), { recursive: true });
  });
  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  test("NO_COLOR=0 on a truecolor terminal still prints no ANSI escapes", () => {
    const line = buildStatusLine({
      home,
      tipSeed: 0,
      env: { NO_COLOR: "0", COLORTERM: "truecolor", LANG: "en_US.UTF-8", CLAUDE_SESSION_ID: "cap-test", ASHLR_DISABLE_MILESTONES: "1" },
    });
    expect(line).toContain("ashlr");
    expect(line).not.toContain("\x1b[");
  });
});
