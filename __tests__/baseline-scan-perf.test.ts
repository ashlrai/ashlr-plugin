/**
 * The session-start baseline scan runs on every Claude Code session start.
 * These tests pin the two shortcuts that keep it fast to the results of the
 * straightforward versions they replaced.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { detectGit, extOf, findLargestSourceFiles, parseStatusHeader, readHeadSha } from "../scripts/baseline-scan";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ashlr-baseline-perf-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function put(rel: string, content: string): void {
  const full = join(dir, rel);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
}

/** The original algorithm: read every candidate, stable-sort by line count. */
function bruteForce(files: string[], topN: number) {
  const all: Array<{ path: string; loc: number }> = [];
  for (const rel of files) {
    if (extOf(rel) !== ".ts" && extOf(rel) !== ".py") continue;
    const buf = readFileSync(join(dir, rel));
    let loc = 0;
    for (const b of buf) if (b === 0x0a) loc++;
    all.push({ path: rel, loc });
  }
  all.sort((a, b) => b.loc - a.loc);
  return all.slice(0, topN);
}

describe("findLargestSourceFiles", () => {
  test("matches reading every file, including line-count ties and long single lines", async () => {
    const files: string[] = [];
    const make = (rel: string, lines: number, width: number) => {
      put(rel, `${"x".repeat(width)}\n`.repeat(lines));
      files.push(rel);
    };
    make("a.ts", 5, 1);
    make("b.ts", 50, 1);
    make("c.ts", 50, 1); // ties b.ts: the earlier file must win
    make("d.ts", 3, 400); // byte-heavy, few lines: read first, must not place
    make("e.py", 49, 1);
    make("f.ts", 50, 3); // ties again, but bigger in bytes
    make("g.ts", 0, 1);
    put("one-long-line.ts", "y".repeat(10_000));
    files.push("one-long-line.ts");
    for (const topN of [1, 2, 3, 5, 20]) {
      expect(await findLargestSourceFiles(dir, files, topN)).toEqual(bruteForce(files, topN));
    }
  });

  test("stops reading early yet keeps every tie and the topN=0 edge", async () => {
    const files: string[] = [];
    const make = (rel: string, lines: number, width: number) => {
      put(rel, `${"x".repeat(width)}\n`.repeat(lines));
      files.push(rel);
    };
    // Many small files after a few big ones: the size cutoff must fire, and a
    // file whose byte size equals the cutoff (so it can still tie) must be read.
    make("z-late.ts", 40, 1); // 80 bytes, 40 lines
    for (let i = 0; i < 30; i++) make(`small${i}.ts`, 3, 1);
    make("big1.ts", 40, 1); // ties z-late.ts but comes after it in file order
    make("big2.ts", 60, 2);
    make("big3.ts", 40, 1);
    make("dense.ts", 80, 1); // 160 bytes
    for (const topN of [0, 1, 2, 3, 4, 5, 100]) {
      expect(await findLargestSourceFiles(dir, files, topN)).toEqual(bruteForce(files, topN));
    }
    expect(await findLargestSourceFiles(dir, files, 0)).toEqual([]);
  });

  test("concurrent reads give the same answer as reading every file in order", async () => {
    // Far more candidates than READ_CONCURRENCY, with sizes and line counts
    // that do not track each other, so reads finish out of order and the
    // cut-off moves while other reads are still in flight.
    const files: string[] = [];
    let seed = 7;
    const rand = (n: number) => (seed = (seed * 1103515245 + 12345) % 2 ** 31) % n;
    for (let i = 0; i < 200; i++) {
      const rel = `f${i}.${i % 3 === 0 ? "py" : "ts"}`;
      put(rel, `${"x".repeat(1 + rand(40))}\n`.repeat(rand(60)));
      files.push(rel);
    }
    for (const topN of [1, 3, 10, 250]) {
      expect(await findLargestSourceFiles(dir, files, topN)).toEqual(bruteForce(files, topN));
    }
  });

  test("skips missing, oversized and node_modules files", async () => {
    put("node_modules/p/big.ts", "x\n".repeat(100));
    put("ok.ts", "x\n".repeat(4));
    put("huge.ts", "x".repeat(2 * 1024 * 1024 + 1));
    expect(await findLargestSourceFiles(dir, ["node_modules/p/big.ts", "ok.ts", "huge.ts", "gone.ts"], 3)).toEqual([
      { path: "ok.ts", loc: 4 },
    ]);
  });
});

describe("parseStatusHeader", () => {
  test("covers the header shapes git prints", () => {
    expect(parseStatusHeader("## main")).toEqual({ branch: "main" });
    expect(parseStatusHeader("## main...origin/main")).toEqual({
      branch: "main", upstream: "origin/main", ahead: 0, behind: 0,
    });
    expect(parseStatusHeader("## feat/x...origin/feat/x [ahead 2, behind 5]")).toEqual({
      branch: "feat/x", upstream: "origin/feat/x", ahead: 2, behind: 5,
    });
    expect(parseStatusHeader("## main...origin/main [behind 3]")).toEqual({
      branch: "main", upstream: "origin/main", ahead: 0, behind: 3,
    });
    expect(parseStatusHeader("## main...origin/main [gone]")).toEqual({ branch: "main" });
    expect(parseStatusHeader("## No commits yet on trunk")).toEqual({ branch: "trunk" });
    expect(parseStatusHeader("## HEAD (no branch)")).toEqual({ branch: "HEAD" });
    expect(parseStatusHeader("")).toEqual({ branch: undefined });
  });
});

describe("detectGit", () => {
  const git = (cwd: string, args: string[]) => spawnSync("git", args, { cwd, encoding: "utf-8" });

  test("is not a repo outside git", async () => {
    expect(await detectGit(dir)).toEqual({ isRepo: false });
  });

  test("a repo with no commits yet still reports its branch (git log fails alongside status)", async () => {
    git(dir, ["init", "-q", "-b", "fresh"]);
    writeFileSync(join(dir, "a.txt"), "1");
    const info = await detectGit(dir);
    expect(info).toMatchObject({ isRepo: true, branch: "fresh", uncommitted: 1 });
    expect(info.lastSha).toBeUndefined();
  });

  test("reports upstream, ahead/behind and uncommitted files from one status run", async () => {
    const remote = join(dir, "remote.git");
    const work = join(dir, "work");
    mkdirSync(work);
    git(dir, ["init", "-q", "--bare", "-b", "main", remote]);
    git(work, ["init", "-q", "-b", "main"]);
    for (const kv of [["user.email", "t@t.t"], ["user.name", "t"], ["commit.gpgsign", "false"]]) {
      git(work, ["config", kv[0]!, kv[1]!]);
    }
    git(work, ["remote", "add", "origin", remote]);
    writeFileSync(join(work, "a.txt"), "1");
    git(work, ["add", "."]);
    git(work, ["commit", "-q", "-m", "first"]);
    git(work, ["push", "-q", "-u", "origin", "main"]);
    writeFileSync(join(work, "b.txt"), "2");
    git(work, ["add", "."]);
    git(work, ["commit", "-q", "-m", "second"]);
    writeFileSync(join(work, "c.txt"), "untracked");

    const info = await detectGit(work);
    expect(info).toMatchObject({
      isRepo: true,
      branch: "main",
      upstream: "origin/main",
      ahead: 1,
      behind: 0,
      uncommitted: 1,
      lastSubject: "second",
    });
    expect(info.lastSha).toMatch(/^[0-9a-f]{7,}$/);
  });
});

describe("readHeadSha and the known-commit shortcut", () => {
  const git = (cwd: string, args: string[]) => spawnSync("git", args, { cwd, encoding: "utf-8" });
  const head = (cwd: string) => git(cwd, ["rev-parse", "HEAD"]).stdout.trim();

  function repo(): string {
    const work = join(dir, "work");
    mkdirSync(work);
    git(work, ["init", "-q", "-b", "main"]);
    for (const kv of [["user.email", "t@t.t"], ["user.name", "t"], ["commit.gpgsign", "false"]]) {
      git(work, ["config", kv[0]!, kv[1]!]);
    }
    writeFileSync(join(work, "a.txt"), "1");
    git(work, ["add", "."]);
    git(work, ["commit", "-q", "-m", "first"]);
    return work;
  }

  test("matches git for a loose ref, a packed ref, a detached HEAD and a linked worktree", () => {
    const work = repo();
    expect(readHeadSha(work)).toBe(head(work));
    git(work, ["pack-refs", "--all"]);
    expect(readHeadSha(work)).toBe(head(work));
    const linked = join(dir, "linked");
    git(work, ["worktree", "add", "-q", "-b", "side", linked]);
    expect(readHeadSha(linked)).toBe(head(linked));
    git(linked, ["checkout", "-q", "--detach"]);
    expect(readHeadSha(linked)).toBe(head(linked));
  });

  test("returns null where it cannot be sure", () => {
    expect(readHeadSha(dir)).toBeNull();
    const work = repo();
    mkdirSync(join(work, "sub"));
    expect(readHeadSha(join(work, "sub"))).toBeNull();
    writeFileSync(join(work, ".git", "HEAD"), "ref: refs/../../etc/passwd\n");
    expect(readHeadSha(work)).toBeNull();
  });

  test("reuses a known subject only while HEAD is the commit it describes", async () => {
    const work = repo();
    const fresh = await detectGit(work);
    expect(fresh.lastSubject).toBe("first");
    // A matching sha keeps the known subject, so no `git log` ran.
    expect((await detectGit(work, { ...fresh, lastSubject: "from cache" })).lastSubject).toBe("from cache");
    // A new commit moves HEAD off the known sha, so git is asked again.
    writeFileSync(join(work, "b.txt"), "2");
    git(work, ["add", "."]);
    git(work, ["commit", "-q", "-m", "second"]);
    const after = await detectGit(work, fresh);
    expect(after.lastSubject).toBe("second");
    expect(after.lastSha).not.toBe(fresh.lastSha);
  });
});
