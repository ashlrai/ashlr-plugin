/**
 * Hook failures say what happened, why, and the command to fix it. Stack
 * traces stay behind ASHLR_DEBUG=1. Hooks that already had a spawn test assert
 * their own lines there (audit-upload, pulse-emit, hook-bootstrap, timeout).
 */
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { hookErrorText, noteHookError } from "../hooks/_hook-errors";
import { readSessionBytes } from "../hooks/pretooluse-budget-guard";

const STACK_FRAME = /\n\s+at .+:\d+:\d+/;
const ROOT = join(import.meta.dir, "..");

let home: string;
let written: string[];
let restore: () => void;
const savedEnv = { home: process.env.ASHLR_HOME_OVERRIDE, debug: process.env.ASHLR_DEBUG };

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "ashlr-hook-err-"));
  process.env.ASHLR_HOME_OVERRIDE = home;
  delete process.env.ASHLR_DEBUG;
  written = [];
  const spy = spyOn(process.stderr, "write").mockImplementation((chunk: unknown) => {
    written.push(String(chunk));
    return true;
  });
  restore = () => spy.mockRestore();
});

afterEach(() => {
  restore();
  for (const [key, value] of [["ASHLR_HOME_OVERRIDE", savedEnv.home], ["ASHLR_DEBUG", savedEnv.debug]] as const) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(home, { recursive: true, force: true });
});

describe("hookErrorText", () => {
  test("default lines say nothing was blocked and point at doctor and the log", () => {
    expect(hookErrorText("[ashlr demo] main", new Error("boom"))).toBe(
      "[ashlr demo] main: boom\n" +
        "  why: a background ashlr hook hit an error; your session and tool call were not blocked\n" +
        "  fix: run /ashlr-doctor (or `ashlr-plugin doctor`); past hook errors are kept in ~/.ashlr/hook-errors.jsonl\n",
    );
  });

  test("a hint replaces why and fix; only the first line of the error is shown", () => {
    const text = hookErrorText("[x] y", "first\nsecond", { why: "because", fix: "do this" });
    expect(text).toBe("[x] y: first\n  why: because\n  fix: do this\n");
  });

  test("the stack trace appears only with ASHLR_DEBUG=1", () => {
    const err = new Error("boom");
    expect(hookErrorText("[x] y", err)).not.toMatch(STACK_FRAME);
    process.env.ASHLR_DEBUG = "1";
    expect(hookErrorText("[x] y", err)).toMatch(STACK_FRAME);
  });
});

describe("noteHookError", () => {
  test("prints the three lines and keeps the full message in the log", () => {
    noteHookError("demo", "main", new Error("line one\nline two"));
    const out = written.join("");
    expect(out).toStartWith("[ashlr demo] main: line one\n  why: ");
    expect(out).toContain("\n  fix: run /ashlr-doctor");
    expect(out).not.toContain("line two");
    expect(out).not.toMatch(STACK_FRAME);
    const entry = JSON.parse(readFileSync(join(home, ".ashlr", "hook-errors.jsonl"), "utf-8").trim());
    expect(entry.error).toBe("line one\nline two");
  });
});

describe("budget guard session-log errors", () => {
  test("malformed lines say why the estimate may be low", () => {
    mkdirSync(join(home, ".ashlr"), { recursive: true });
    writeFileSync(join(home, ".ashlr", "session-log.jsonl"), '{"session":"s","input_size":1,"output_size":2}\nNOT_JSON\n');
    expect(readSessionBytes(home, "s")).toBe(3);
    const out = written.join("");
    expect(out).toStartWith("[ashlr budget-guard] skipped 1 malformed line in session-log.jsonl\n  why: ");
    expect(out).toContain("budget estimate may be low\n  fix: nothing needed");
  });

  test("an unreadable session log names the file and how to check it", () => {
    // A directory where the file should be makes readFileSync fail (EISDIR).
    mkdirSync(join(home, ".ashlr", "session-log.jsonl"), { recursive: true });
    expect(readSessionBytes(home, "s")).toBe(0);
    const out = written.join("");
    expect(out).toStartWith("[ashlr pretooluse-budget-guard] session-log read failed: ");
    expect(out).toContain("\n  why: ~/.ashlr/session-log.jsonl could not be read");
    expect(out).toContain("\n  fix: check the file's permissions (ls -l ~/.ashlr/session-log.jsonl)");
    expect(out).not.toMatch(STACK_FRAME);
  });
});

describe("session hooks route failures through noteHookError", () => {
  const source = (file: string): string => readFileSync(join(ROOT, "hooks", file), "utf-8");

  test("session-start gives each background failure its own fix", () => {
    const src = source("session-start.ts");
    for (const fix of [
      'fix: `cd "${root}" && bun install',
      'fix: "run /ashlr-update to update now',
      "the pull retries at your next session start",
      "the sync retries at your next session start",
    ]) expect(src).toContain(fix);
    // No hand-rolled one-line traces left behind.
    expect(src).not.toContain("[ashlr-session-start]");
  });

  test("session-end-consolidate reports through the shared helper", () => {
    const src = source("session-end-consolidate.ts");
    expect(src).toContain('noteHookError("session-end-consolidate", "main", err');
    expect(src).not.toContain("[session-end-consolidate]");
  });
});
