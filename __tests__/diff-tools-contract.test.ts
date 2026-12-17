/**
 * diff-tools-contract.test.ts — public contract of ashlr__diff and
 * ashlr__diff_semantic, called in-process the way the router calls them.
 *
 * Pins:
 *   - ashlr__diff picks stat / summary / full by changed-line count, honours
 *     explicit modes, ref aliases and the path filter, and ends with a
 *     `[ashlr__diff · mode=…]` footer.
 *   - Neither tool lets a caller value reach git as an option. Before the fix,
 *     `ref: "--output=<file>"` made git write the patch to any path and
 *     `--no-index` diffed files outside the cwd clamp.
 *   - Both tools refuse a cwd outside the allow-listed roots (ashlr__diff_semantic
 *     had no clamp at all).
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "bun";
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { ashlrDiff } from "../servers/diff-server-handlers";
import { ashlrDiffSemantic } from "../servers/diff-semantic-server";

const SAVED = {
  cwd: process.cwd(),
  HOME: process.env.HOME,
  ASHLR_SESSION_LOG: process.env.ASHLR_SESSION_LOG,
  ASHLR_ALLOW_PROJECT_PATHS: process.env.ASHLR_ALLOW_PROJECT_PATHS,
  CLAUDE_PROJECT_DIR: process.env.CLAUDE_PROJECT_DIR,
};

let home: string;
let repo: string;
let outside: string;

function git(cwd: string, args: string[]): void {
  const res = spawnSync({ cmd: ["git", ...args], cwd, stdout: "pipe", stderr: "pipe" });
  if (res.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${res.stderr.toString()}`);
}

function commitAll(msg: string): void {
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-q", "-m", msg]);
}

function lines(n: number, tag: string): string {
  return Array.from({ length: n }, (_, i) => `${tag}${i}`).join("\n") + "\n";
}

async function errorText(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
  throw new Error("expected the call to reject");
}

beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), "ashlr-difftools-home-"));
  process.env.HOME = home;
  process.env.ASHLR_SESSION_LOG = "0";
  // The only allowed root is process.cwd() (the fixture repo, set per test).
  delete process.env.ASHLR_ALLOW_PROJECT_PATHS;
  delete process.env.CLAUDE_PROJECT_DIR;
});

afterAll(() => {
  process.chdir(SAVED.cwd);
  for (const [k, v] of Object.entries(SAVED)) {
    if (k === "cwd") continue;
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(home, { recursive: true, force: true });
});

beforeEach(() => {
  repo = realpathSync(mkdtempSync(join(tmpdir(), "ashlr-difftools-repo-")));
  outside = realpathSync(mkdtempSync(join(tmpdir(), "ashlr-difftools-out-")));
  git(repo, ["init", "-q", "-b", "main"]);
  git(repo, ["config", "user.email", "t@t"]);
  git(repo, ["config", "user.name", "t"]);
  git(repo, ["config", "commit.gpgsign", "false"]);
  writeFileSync(join(repo, "a.txt"), "one\n");
  commitAll("init");
  process.chdir(repo);
});

afterEach(() => {
  process.chdir(SAVED.cwd);
  rmSync(repo, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});

describe("ashlr__diff · adaptive output", () => {
  test("a small change returns the full patch under a stat header", async () => {
    writeFileSync(join(repo, "a.txt"), "one\ntwo\n");
    const out = await ashlrDiff({ ref: "unstaged" });
    expect(out).toContain("diff unstaged · 1 file · +1 -0 lines");
    expect(out).toContain("+two");
    expect(out).toContain("[ashlr__diff · mode=full]");
  });

  test("100–500 changed lines collapse to the hottest hunks", async () => {
    writeFileSync(join(repo, "mid.txt"), lines(150, "m"));
    git(repo, ["add", "mid.txt"]);
    const out = await ashlrDiff({ ref: "staged" });
    expect(out).toContain("diff staged · 1 file · +150 -0 lines");
    expect(out).toContain("mid.txt  +150 -0");
    expect(out).toContain("@@ -0,0 +1,150 @@");
    // 10 added lines shown, the rest counted.
    expect(out).toContain("+m9");
    expect(out).not.toContain("+m10\n");
    expect(out).toContain("[... 140 more added · 0 deleted ...]");
    expect(out).toContain("[ashlr__diff · mode=summary]");
  });

  test("over 500 changed lines collapse to stat only", async () => {
    writeFileSync(join(repo, "big.txt"), lines(600, "b"));
    commitAll("big");
    const out = await ashlrDiff({});
    // Default ref is HEAD~1.
    expect(out).toContain("diff HEAD~1 · 1 file · +600 -0 lines");
    expect(out).toContain("big.txt");
    expect(out).not.toContain("+b0");
    expect(out).toContain("[ashlr__diff · mode=stat]");
  });

  test("an explicit mode overrides the adaptive choice", async () => {
    writeFileSync(join(repo, "a.txt"), "one\ntwo\n");
    const out = await ashlrDiff({ ref: "working", mode: "stat" });
    expect(out).toContain("diff working · 1 file · +1 -0 lines");
    expect(out).not.toContain("+two");
    expect(out).toContain("[ashlr__diff · mode=stat]");
  });

  test("a full diff over 4 KB keeps head and tail and names the elided bytes", async () => {
    writeFileSync(join(repo, "wide.txt"), "");
    commitAll("empty wide");
    writeFileSync(join(repo, "wide.txt"), lines(80, "w".repeat(70)));
    const out = await ashlrDiff({ ref: "unstaged", mode: "full", bypassSummary: true });
    expect(out).toMatch(/\[\.\.\. [\d,]+ bytes of diff elided \.\.\.\]/);
    expect(out).toContain(`+${"w".repeat(70)}0`);
    expect(out).toContain(`+${"w".repeat(70)}79`);
  });

  test("the path filter limits the diff to one file", async () => {
    writeFileSync(join(repo, "a.txt"), "one\ntwo\n");
    writeFileSync(join(repo, "b.txt"), "bee\n");
    git(repo, ["add", "-A"]);
    const out = await ashlrDiff({ ref: "staged", path: "b.txt", mode: "stat" });
    expect(out).toContain("1 file");
    expect(out).toContain("b.txt");
    expect(out).not.toContain("a.txt");
  });

  test("no changes reports (no changes)", async () => {
    const out = await ashlrDiff({ ref: "unstaged" });
    expect(out).toContain("diff unstaged · 0 files · +0 -0 lines\n  (no changes)");
  });
});

describe("ashlr__diff · refusals", () => {
  test("a ref that looks like an option is refused and git never writes a file", async () => {
    writeFileSync(join(repo, "a.txt"), "one\ntwo\n");
    const target = join(outside, "pwned.patch");
    const msg = await errorText(ashlrDiff({ ref: `--output=${target}` }));
    expect(msg).toContain("ref must be a commit, branch or range, not an option");
    expect(existsSync(target)).toBe(false);
  });

  test("--no-index (diff arbitrary files) is refused, with or without padding", async () => {
    expect(await errorText(ashlrDiff({ ref: "--no-index" }))).toContain("not an option");
    expect(await errorText(ashlrDiff({ ref: "  -p" }))).toContain("not an option");
  });

  test("a cwd outside the allowed roots is refused without running git", async () => {
    const out = await ashlrDiff({ cwd: outside });
    expect(out).toStartWith("ashlr__diff: refused path outside working directory:");
  });

  test("a folder that is not a git repo is an error that names it", async () => {
    // A repo subfolder would still resolve to the repo, so make a plain
    // folder the allowed root.
    process.chdir(outside);
    const msg = await errorText(ashlrDiff({}));
    expect(msg).toContain(`not a git repository: ${outside}`);
  });
});

describe("ashlr__diff_semantic · refusals", () => {
  test("a range that looks like an option is refused and git never writes a file", async () => {
    writeFileSync(join(repo, "a.txt"), "one\ntwo\n");
    const target = join(outside, "pwned.patch");
    const msg = await errorText(ashlrDiffSemantic({ range: `--output=${target}` }));
    expect(msg).toContain("range must be a commit range, not an option");
    expect(existsSync(target)).toBe(false);
  });

  test("a cwd outside the allowed roots is refused", async () => {
    git(outside, ["init", "-q"]);
    const out = await ashlrDiffSemantic({ cwd: outside });
    expect(out).toStartWith("ashlr__diff_semantic: refused path outside working directory:");
  });

  test("a real range inside the repo still diffs", async () => {
    writeFileSync(join(repo, "a.txt"), "one\ntwo\n");
    commitAll("two");
    const out = await ashlrDiffSemantic({ range: "HEAD~1..HEAD", bypassSummary: true });
    expect(out).toContain("1 file changed · +1 -0 lines");
    expect(out).toContain("a.txt");
  });
});
