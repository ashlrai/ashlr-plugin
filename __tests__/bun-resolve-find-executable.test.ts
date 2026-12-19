/**
 * findExecutable (scripts/bun-resolve.mjs) is the one execvp-style PATH walk
 * behind both resolveBunExecutable and scripts/locus-resolve.ts.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import { findExecutable, userHome } from "../scripts/bun-resolve.mjs";

const posix = process.platform === "win32" ? test.skip : test;

let root: string;
let savedPath: string | undefined;
let savedHome: string | undefined;

function dir(name: string): string {
  const d = join(root, name);
  mkdirSync(d, { recursive: true });
  return d;
}

function exe(d: string, name: string, mode = 0o755): string {
  const p = join(d, name);
  writeFileSync(p, "#!/bin/sh\nexit 0\n");
  chmodSync(p, mode);
  return p;
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ashlr-find-exe-"));
  savedPath = process.env.PATH;
  savedHome = process.env.HOME;
});

afterEach(() => {
  if (savedPath === undefined) delete process.env.PATH;
  else process.env.PATH = savedPath;
  if (savedHome === undefined) delete process.env.HOME;
  else process.env.HOME = savedHome;
  rmSync(root, { recursive: true, force: true });
});

describe("findExecutable", () => {
  posix("returns the first PATH hit in PATH order", () => {
    const a = dir("a");
    const b = dir("b");
    exe(b, "tool");
    const first = exe(a, "tool");
    process.env.PATH = [a, b].join(delimiter);
    expect(findExecutable([], ["tool"])).toBe(first);
  });

  posix("searches PATH before fallback dirs", () => {
    const onPath = dir("on-path");
    const fallback = dir("fallback");
    exe(fallback, "tool");
    const hit = exe(onPath, "tool");
    process.env.PATH = onPath;
    expect(findExecutable([fallback], ["tool"])).toBe(hit);
  });

  posix("falls back when PATH has no match", () => {
    const fallback = dir("fallback");
    const hit = exe(fallback, "tool");
    process.env.PATH = dir("empty");
    expect(findExecutable([fallback], ["tool"])).toBe(hit);
  });

  posix("skips non-executable files and directories", () => {
    const a = dir("a");
    const b = dir("b");
    exe(a, "tool", 0o644);
    dir("b/tool-dir");
    const hit = exe(b, "tool");
    process.env.PATH = [a, join(b, "tool-dir"), b].join(delimiter);
    expect(findExecutable([], ["tool"])).toBe(hit);
  });

  posix("tries names in order inside each directory", () => {
    const a = dir("a");
    exe(a, "second");
    const hit = exe(a, "first");
    process.env.PATH = a;
    expect(findExecutable([], ["first", "second"])).toBe(hit);
  });

  test("returns null when nothing matches", () => {
    process.env.PATH = dir("empty");
    expect(findExecutable([dir("also-empty")], ["no-such-tool-ashlr"])).toBeNull();
  });
});

describe("userHome", () => {
  test("re-reads HOME on every call", () => {
    process.env.HOME = join(root, "h1");
    expect(userHome()).toBe(join(root, "h1"));
    process.env.HOME = join(root, "h2");
    expect(userHome()).toBe(join(root, "h2"));
  });
});
