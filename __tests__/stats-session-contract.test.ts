import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { candidateSessionIds, currentSessionId, readSessionHint } from "../servers/_stats-session";

let home: string;
const saved = { HOME: process.env.HOME, SID: process.env.CLAUDE_SESSION_ID };

function writeHint(h: unknown) {
  mkdirSync(join(home, ".ashlr"), { recursive: true });
  writeFileSync(join(home, ".ashlr", "last-project.json"), typeof h === "string" ? h : JSON.stringify(h));
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "ashlr-sess-"));
  process.env.HOME = home;
  delete process.env.CLAUDE_SESSION_ID;
});
afterEach(() => {
  process.env.HOME = saved.HOME;
  if (saved.SID === undefined) delete process.env.CLAUDE_SESSION_ID;
  else process.env.CLAUDE_SESSION_ID = saved.SID;
  rmSync(home, { recursive: true, force: true });
});

describe("session identity", () => {
  test("env var wins and is trimmed", () => {
    process.env.CLAUDE_SESSION_ID = "  abc  ";
    writeHint({ sessionId: "hint", updatedAt: new Date().toISOString() });
    expect(currentSessionId()).toBe("abc");
    expect(candidateSessionIds()[0]).toBe("abc");
  });

  test("falls back to fresh hint, then to a stable ppid hash", () => {
    const ppid = currentSessionId();
    expect(ppid).toMatch(/^p[0-9a-f]+$/);
    expect(currentSessionId()).toBe(ppid);
    writeHint({ sessionId: "hint", updatedAt: new Date().toISOString() });
    expect(currentSessionId()).toBe("hint");
    expect(candidateSessionIds()).toEqual(["hint", ppid]);
  });

  test("candidates are de-duplicated when env equals hint", () => {
    process.env.CLAUDE_SESSION_ID = "same";
    writeHint({ sessionId: "same", updatedAt: new Date().toISOString() });
    const ids = candidateSessionIds();
    expect(ids.filter((i) => i === "same")).toHaveLength(1);
  });

  test.each([
    ["stale", { sessionId: "x", updatedAt: new Date(Date.now() - 25 * 3600_000).toISOString() }],
    ["future", { sessionId: "x", updatedAt: new Date(Date.now() + 3600_000).toISOString() }],
    ["blank id", { sessionId: "  ", updatedAt: new Date().toISOString() }],
    ["no timestamp", { sessionId: "x" }],
    ["bad timestamp", { sessionId: "x", updatedAt: "nope" }],
    ["corrupt json", "{not json"],
  ])("ignores %s hint", (_n, hint) => {
    writeHint(hint);
    expect(readSessionHint(home)).toBeNull();
  });

  test("missing file / empty home → null", () => {
    expect(readSessionHint(home)).toBeNull();
    expect(readSessionHint("")).toBeNull();
  });
});
