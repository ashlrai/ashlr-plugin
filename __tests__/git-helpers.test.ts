/**
 * _git.ts public contract: runGit / isGitRepo / parseNumstat, the helpers both
 * diff servers share. Behavior only — real git against a throwaway repo.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { isGitRepo, listGitFiles, parseNumstat, runGit } from "../servers/_git";

let repo: string;
let plain: string;

beforeAll(async () => {
  repo = mkdtempSync(join(tmpdir(), "ashlr-git-repo-"));
  plain = mkdtempSync(join(tmpdir(), "ashlr-git-plain-"));
  await runGit(repo, ["init", "-q"]);
});

afterAll(() => {
  rmSync(repo, { recursive: true, force: true });
  rmSync(plain, { recursive: true, force: true });
});

describe("parseNumstat", () => {
  test("parses added/deleted/path rows", () => {
    expect(parseNumstat("3\t1\tsrc/a.ts\n10\t0\tb.md\n")).toEqual([
      { added: 3, deleted: 1, path: "src/a.ts" },
      { added: 10, deleted: 0, path: "b.md" },
    ]);
  });

  test("binary files ('-') count as zero lines but keep their path", () => {
    expect(parseNumstat("-\t-\timg.png")).toEqual([{ added: 0, deleted: 0, path: "img.png" }]);
  });

  test("skips blank and malformed lines; empty input gives no rows", () => {
    expect(parseNumstat("")).toEqual([]);
    expect(parseNumstat("\n\nnot-a-numstat-row\n1\t2\n")).toEqual([]);
  });

  test("paths containing tabs are preserved whole", () => {
    expect(parseNumstat("1\t2\ta\tb.txt")).toEqual([{ added: 1, deleted: 2, path: "a\tb.txt" }]);
  });
});

describe("isGitRepo", () => {
  test("true inside a work tree, false outside, false for a missing dir", async () => {
    expect(await isGitRepo(repo)).toBe(true);
    expect(await isGitRepo(plain)).toBe(false);
    expect(await isGitRepo(join(plain, "does-not-exist"))).toBe(false);
  });
});

describe("runGit", () => {
  test("ok with stdout on success", async () => {
    const r = await runGit(repo, ["rev-parse", "--is-inside-work-tree"]);
    expect(r.ok).toBe(true);
    expect(r.stdout.trim()).toBe("true");
  });

  test("not ok, with stderr, when git fails", async () => {
    const r = await runGit(repo, ["definitely-not-a-subcommand"]);
    expect(r.ok).toBe(false);
    expect(r.stderr.length).toBeGreaterThan(0);
  });

  test("runs against the given cwd and feeds parseNumstat", async () => {
    writeFileSync(join(repo, "n.txt"), "one\ntwo\n");
    await runGit(repo, ["add", "n.txt"]);
    const r = await runGit(repo, ["diff", "--cached", "--numstat"]);
    expect(parseNumstat(r.stdout)).toEqual([{ added: 2, deleted: 0, path: "n.txt" }]);
  });
});

describe("listGitFiles", () => {
  test("lists untracked files raw (-z) and returns null outside a work tree", async () => {
    writeFileSync(join(repo, "plain.txt"), "x");
    writeFileSync(join(repo, "caf\u00e9.txt"), "x");
    const files = await listGitFiles(repo);
    expect(files).not.toBeNull();
    expect(files).toContain("caf\u00e9.txt");
    expect(files).toContain("plain.txt");
    expect(await listGitFiles(plain)).toBeNull();
  });
});
