/**
 * Machine and network failures a tool hits (missing program, full disk, dead
 * host, bad JSON) get what/why/fix text, not "handler crashed ... a bug in
 * ashlr". Each is `expected`, so none is recorded as a crash.
 */
import { describe, expect, test } from "bun:test";
import { describeToolFailure, toErrorResult } from "../servers/_tool-base";

const STACK_FRAME = /\n\s+at\s/;
const errno = (code: string, extra: Record<string, unknown> = {}) =>
  Object.assign(new Error(`${code}: boom`), { code, ...extra });

function expectActionable(err: unknown, what: string | RegExp, fixHas?: string) {
  const failure = describeToolFailure("ashlr__x", err);
  expect(failure.expected).toBe(true);
  const [first] = failure.text.split("\n");
  expect(first).toStartWith("ashlr__x: ");
  if (typeof what === "string") expect(first).toContain(what);
  else expect(first).toMatch(what);
  expect(failure.text).toContain("\n  why: ");
  expect(failure.text).toContain("\n  fix: ");
  if (fixHas) expect(failure.text).toContain(fixHas);
  expect(failure.text).not.toMatch(STACK_FRAME);
  expect(failure.text).not.toContain("handler crashed");
  expect(toErrorResult("ashlr__x error", err).content[0]!.text).toBe(failure.text);
}

describe("path failures beyond not-found and permission", () => {
  const cases: Array<[string, string, string]> = [
    ["EEXIST", "src/a.ts already exists", "rm -r"],
    ["ENOTEMPTY", "src/a.ts is not empty", "ashlr__ls"],
    ["EBUSY", "src/a.ts is in use", "close the program"],
    ["EROFS", "src/a.ts is on a read-only file system", "writable volume"],
    ["ELOOP", "src/a.ts is a symlink loop", "ls -l"],
    ["EXDEV", "cannot move src/a.ts across file systems", "copy the file"],
  ];
  for (const [code, what, fix] of cases) {
    test(code, () => expectActionable(errno(code, { path: "src/a.ts" }), what, fix));
  }
  test("ENAMETOOLONG truncates a huge path", () => {
    const text = describeToolFailure("ashlr__x", errno("ENAMETOOLONG", { path: "a".repeat(500) })).text;
    expect(text.split("\n")[0]!.length).toBeLessThan(160);
    expect(text).toContain("shorter path");
  });
});

describe("failures that need no path", () => {
  test("a program that is not installed names the program and how to install it", () => {
    for (const [prog, fix] of [["rg", "brew install ripgrep"], ["git", "xcode-select --install"], ["gh", "gh auth login"], ["bun", "bun.sh/install"], ["tool-x", "install tool-x"]]) {
      expectActionable(errno("ENOENT", { path: prog, syscall: `spawn ${prog}` }), `could not start ${prog}`, fix);
    }
  });

  test("a spawn with no path still names the program", () => {
    expectActionable(errno("ENOENT", { syscall: "spawn rg" }), "could not start rg");
  });

  const codes: Array<[string, string]> = [
    ["ENOSPC", "the disk is full"],
    ["EMFILE", "too many open files"],
    ["ENFILE", "too many open files on this machine"],
    ["ECONNREFUSED", "the connection was refused"],
    ["ENOTFOUND", "the host name could not be resolved"],
    ["EAI_AGAIN", "could not be resolved right now"],
    ["ETIMEDOUT", "the connection timed out"],
    ["ECONNRESET", "the connection was dropped"],
    ["UND_ERR_CONNECT_TIMEOUT", "the connection timed out"],
  ];
  for (const [code, what] of codes) test(code, () => expectActionable(errno(code), what));

  test("fetch's `TypeError: fetch failed` is classified by its cause", () => {
    const err = new TypeError("fetch failed", { cause: errno("ENOTFOUND") });
    expectActionable(err, "the host name could not be resolved");
  });

  test("timeouts and aborts", () => {
    for (const name of ["TimeoutError", "AbortError"]) {
      expectActionable(Object.assign(new Error("signal timed out"), { name }), "the operation timed out");
    }
  });

  test("malformed JSON", () => {
    let err: unknown;
    try { JSON.parse("{nope"); } catch (e) { err = e; }
    expectActionable(err, "not valid JSON");
  });

  test("a plain bug is still a crash with a stack-free message", () => {
    const failure = describeToolFailure("ashlr__x", new Error("boom"));
    expect(failure.expected).toBe(false);
    expect(failure.text).toContain("handler crashed: boom");
    expect(failure.text).not.toMatch(STACK_FRAME);
  });
});
