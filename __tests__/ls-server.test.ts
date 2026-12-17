/**
 * ls-server.test.ts — behavioral tests for the ashlr__ls tool contract.
 *
 * ashlr__ls is one of the most-called tools (directory listing) but until now
 * had no dedicated test file — only a shallow router dispatch smoke test.
 * These tests pin the public contract of handleLs (servers/ls-server-handlers.ts):
 *
 *   - Output shape: "<absPath>  ·  N entries" header + one line per entry,
 *     directories first with a trailing "/", files after, locale-sorted.
 *   - .DS_Store is never listed.
 *   - Git-aware mode: inside a work tree the listing is gitignore-aware and
 *     never shows ".git" — including the empty-repo fallback path.
 *   - Elision: default cap 80 entries, "… N entries elided" hint, maxEntries
 *     clamped to [1, 1000], bypassSummary shows everything.
 *   - sizes:true renders a human-readable size column for files and "—" for dirs.
 *   - Errors: missing path, non-directory path, and cwd-clamp refusal.
 *   - Registry contract: the registered handler returns a ToolResult whose
 *     single text content carries the listing.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "fs";
import { spawnSync } from "child_process";
import { tmpdir } from "os";
import { join } from "path";

import { handleLs } from "../servers/ls-server-handlers";
import { describeToolFailure, getTool, type ToolResult } from "../servers/_tool-base";
import "../servers/ls-server-handlers";

const ENV_KEYS = ["CLAUDE_PROJECT_DIR", "HOME", "ASHLR_ALLOW_PROJECT_PATHS"] as const;
const savedEnv = new Map<string, string | undefined>();

let dir = "";
let home = "";

beforeEach(() => {
  for (const k of ENV_KEYS) savedEnv.set(k, process.env[k]);
  // Canonicalize up front: the handler returns the realpath'd absolute path
  // (macOS maps /var -> /private/var).
  dir = realpathSync(mkdtempSync(join(tmpdir(), "ashlr-ls-")));
  home = mkdtempSync(join(tmpdir(), "ashlr-ls-home-"));
  process.env["CLAUDE_PROJECT_DIR"] = dir;
  process.env["HOME"] = home;
  delete process.env["ASHLR_ALLOW_PROJECT_PATHS"];
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    const v = savedEnv.get(k);
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  savedEnv.clear();
  rmSync(dir, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

function write(path: string, content = "x"): void {
  writeFileSync(join(dir, path), content);
}

function lines(text: string): string[] {
  return text.split("\n");
}

describe("ashlr__ls — listing contract", () => {
  test("header carries the resolved absolute path and entry count", async () => {
    write("a.txt");
    write("b.txt");
    const text = await handleLs({ path: dir });
    const [header, ...rest] = lines(text);
    expect(header).toBe(`${dir}  ·  2 entries`);
    expect(rest).toEqual(["a.txt", "b.txt"]);
  });

  test("directories sort before files, each group locale-sorted, dirs get a trailing /", async () => {
    mkdirSync(join(dir, "zeta"));
    mkdirSync(join(dir, "alpha"));
    write("mid.txt");
    write("aaa.txt");
    const text = await handleLs({ path: dir });
    const [, ...rest] = lines(text);
    expect(rest).toEqual(["alpha/", "zeta/", "aaa.txt", "mid.txt"]);
  });

  test(".DS_Store is never listed", async () => {
    write(".DS_Store");
    write("real.txt");
    const text = await handleLs({ path: dir });
    expect(lines(text)).not.toContain(".DS_Store");
    expect(text).toContain("1 entry");
  });

  test("hidden dotfiles are listed outside a git repo", async () => {
    write(".env");
    write("visible.txt");
    const text = await handleLs({ path: dir });
    const [, ...rest] = lines(text);
    expect(rest).toEqual([".env", "visible.txt"]);
  });

  test("empty directory reports 0 entries", async () => {
    const text = await handleLs({ path: dir });
    expect(lines(text)[0]).toBe(`${dir}  ·  0 entries`);
  });

  test("singular entry count is still reported in the header", async () => {
    write("only.txt");
    const text = await handleLs({ path: dir });
    expect(lines(text)[0]).toBe(`${dir}  ·  1 entry`);
  });
});

describe("ashlr__ls — git-aware mode", () => {
  function gitInit(): void {
    const r = spawnSync("git", ["init", "-q"], { cwd: dir, encoding: "utf-8" });
    if (r.status !== 0) throw new Error(`git init failed: ${r.stderr}`);
  }
  function git(...args: string[]): void {
    const r = spawnSync("git", args, { cwd: dir, encoding: "utf-8" });
    if (r.status !== 0) throw new Error(`git ${args[0]} failed: ${r.stderr}`);
  }

  test("gitignored files are hidden; untracked and tracked files are shown; .git is hidden", async () => {
    gitInit();
    write(".gitignore", "ignored.txt\n");
    write("ignored.txt");
    write("untracked.txt");
    write("tracked.txt");
    git("add", "tracked.txt", ".gitignore");
    const text = await handleLs({ path: dir });
    const [, ...rest] = lines(text);
    expect(rest).toContain(".gitignore");
    expect(rest).toContain("untracked.txt");
    expect(rest).toContain("tracked.txt");
    expect(rest).not.toContain("ignored.txt");
    expect(rest).not.toContain(".git/");
    expect(rest).not.toContain(".git");
  });

  test("a tracked subdirectory shows its top-level name, not its contents", async () => {
    gitInit();
    mkdirSync(join(dir, "src", "deep"), { recursive: true });
    write("src/deep/f.ts");
    write("top.ts");
    git("add", ".");
    const text = await handleLs({ path: dir });
    const [, ...rest] = lines(text);
    expect(rest).toEqual(["src/", "top.ts"]);
  });

  test("a non-ASCII name is listed in a git repo", async () => {
    // Without `-z`, git prints such a path quoted and octal-escaped, the
    // stat on that literal string fails, and the entry silently disappears.
    gitInit();
    write("café.txt");
    write("plain.txt");
    git("add", ".");
    const text = await handleLs({ path: dir });
    const [, ...rest] = lines(text);
    expect(rest).toEqual(["café.txt", "plain.txt"]);
  });

  test("a subdirectory of a repo lists its own entries and still hides ignored ones", async () => {
    gitInit();
    write(".gitignore", "*.log\n");
    mkdirSync(join(dir, "pkg", "inner"), { recursive: true });
    write("pkg/kept.ts");
    write("pkg/debug.log");
    write("pkg/inner/deep.ts");
    git("add", ".");
    write("pkg/untracked.ts");
    const text = await handleLs({ path: join(dir, "pkg") });
    const [, ...rest] = lines(text);
    expect(rest).toEqual(["inner/", "kept.ts", "untracked.ts"]);
  });

  test("empty repository still hides the .git directory", async () => {
    gitInit();
    const text = await handleLs({ path: dir });
    const [, ...rest] = lines(text);
    expect(rest).not.toContain(".git/");
    expect(rest).not.toContain(".git");
  });

  // The git-aware listing used to spend three spawns per call (rev-parse +
  // ls-files + ls-files --others); it now does one. A PATH shim records every
  // git invocation so a regression back to a probe-plus-list split fails.
  // Bun resolves bare command names through the PATH captured at process
  // start, so the shim has to win inside a child spawned with it.
  test.skipIf(process.platform === "win32")("a work-tree listing runs a single git spawn", async () => {
    gitInit();
    write("tracked.txt");
    git("add", ".");
    const shimDir = realpathSync(mkdtempSync(join(tmpdir(), "ashlr-ls-shim-")));
    const callsLog = join(shimDir, "git-calls.log");
    const realGit = spawnSync("which", ["git"], { encoding: "utf-8" }).stdout.trim();
    writeFileSync(
      join(shimDir, "git"),
      `#!/bin/sh\necho "$@" >> "${callsLog}"\nexec "${realGit}" "$@"\n`,
      { mode: 0o755 },
    );
    const handlerPath = join(import.meta.dir, "../servers/ls-server-handlers.ts");
    const child = spawnSync("bun", ["-e", `
      process.env.CLAUDE_PROJECT_DIR = ${JSON.stringify(dir)};
      const { handleLs } = await import(${JSON.stringify(handlerPath)});
      await handleLs({ path: ${JSON.stringify(dir)} });
    `], {
      encoding: "utf-8",
      env: { ...process.env, PATH: `${shimDir}:${process.env.PATH}` },
    });
    let calls: string[] = [];
    try {
      calls = readFileSync(callsLog, "utf-8").split("\n").filter(Boolean);
    } catch { /* log missing means git never ran */ }
    rmSync(shimDir, { recursive: true, force: true });
    expect(child.status).toBe(0);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain("ls-files");
  });
});

describe("ashlr__ls — elision and sizes", () => {
  test("more than 80 entries elides with a bypass hint", async () => {
    for (let i = 0; i < 90; i++) write(`f${String(i).padStart(3, "0")}.txt`);
    const text = await handleLs({ path: dir });
    const ls = lines(text);
    expect(ls[0]).toBe(`${dir}  ·  90 entries (80 shown)`);
    expect(ls).toHaveLength(1 + 80 + 1);
    expect(ls[ls.length - 1]).toContain("10 entries elided");
    expect(ls[ls.length - 1]).toContain("bypassSummary:true");
  });

  test("bypassSummary returns every entry with no hint", async () => {
    for (let i = 0; i < 90; i++) write(`f${String(i).padStart(3, "0")}.txt`);
    const text = await handleLs({ path: dir, bypassSummary: true });
    const ls = lines(text);
    expect(ls[0]).toBe(`${dir}  ·  90 entries`);
    expect(ls).toHaveLength(91);
    expect(text).not.toContain("elided");
  });

  test("maxEntries caps the listing and is honored below the default", async () => {
    for (let i = 0; i < 10; i++) write(`f${i}.txt`);
    const text = await handleLs({ path: dir, maxEntries: 3 });
    const ls = lines(text);
    expect(ls[0]).toBe(`${dir}  ·  10 entries (3 shown)`);
    expect(ls).toHaveLength(1 + 3 + 1);
  });

  test("maxEntries below 1 is clamped to 1 — never an empty listing on a non-empty dir", async () => {
    for (let i = 0; i < 5; i++) write(`f${i}.txt`);
    const text = await handleLs({ path: dir, maxEntries: 0 });
    const ls = lines(text);
    expect(ls[0]).toBe(`${dir}  ·  5 entries (1 shown)`);
    expect(ls).toHaveLength(1 + 1 + 1);
  });

  test("sizes column pads human-readable file sizes and uses — for directories", async () => {
    mkdirSync(join(dir, "subdir"));
    write("big.bin", "x".repeat(2048));
    write("tiny.txt", "hi");
    const text = await handleLs({ path: dir, sizes: true });
    const [, ...rest] = lines(text);
    expect(rest[0]).toMatch(/^\s+—\s+subdir\/$/);
    expect(rest[1]).toMatch(/2\.0K\s+big\.bin$/);
    expect(rest[2]).toMatch(/\s2B\s+tiny\.txt$/);
  });
});

describe("ashlr__ls — error paths", () => {
  test("missing path reports 'No such path' with a fix", async () => {
    try {
      await handleLs({ path: join(dir, "nope") });
      throw new Error("expected handleLs to reject");
    } catch (err) {
      const { text, expected } = describeToolFailure("ashlr__ls", err);
      expect(expected).toBe(true);
      expect(text).toContain("No such path:");
      expect(text).toContain("\n  why: ");
      expect(text).toContain("\n  fix: ");
    }
  });

  test("a file path reports 'Not a directory' with a fix", async () => {
    write("plain.txt");
    try {
      await handleLs({ path: join(dir, "plain.txt") });
      throw new Error("expected handleLs to reject");
    } catch (err) {
      const { text, expected } = describeToolFailure("ashlr__ls", err);
      expect(expected).toBe(true);
      expect(text).toContain("Not a directory:");
      expect(text).toContain("\n  why: ");
      expect(text).toContain("\n  fix: ");
    }
  });

  test("a path outside every allowed root is refused", async () => {
    const text = await handleLs({ path: "/etc" });
    expect(text).toContain("ashlr__ls: refused path outside working directory");
  });
});

describe("ashlr__ls — registry contract", () => {
  test("registered handler returns a single text ToolResult", async () => {
    write("x.txt");
    const tool = getTool("ashlr__ls");
    expect(tool).toBeDefined();
    const result = (await tool!.handler(
      { path: dir },
      { env: process.env },
    )) as ToolResult;
    expect(result.content).toHaveLength(1);
    expect(result.content[0]!.type).toBe("text");
    expect(result.content[0]!.text).toContain("x.txt");
  });
});
