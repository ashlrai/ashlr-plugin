/**
 * Behaviour contracts for ashlr__tree (servers/tree-server-handlers.ts):
 * what the rendered tree shows for plain folders and git repos, and how
 * depth, pattern, exclude, sizes, loc and maxEntries change it.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "fs/promises";
import { realpathSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";

import { ashlrTree } from "../servers/tree-server-handlers";

const saved = { HOME: process.env.HOME, ALLOW: process.env.ASHLR_ALLOW_PROJECT_PATHS };
let home = "";
/** Every fixture lives under this root, which the cwd clamp is told to allow. */
let root = "";

/** A fresh folder (not a git repo) populated from a { relPath: content } map. */
async function project(files: Record<string, string | Buffer>, prefix = "ashlr-tree-"): Promise<string> {
  const dir = await mkdtemp(join(root, prefix));
  for (const [rel, content] of Object.entries(files)) {
    await mkdir(join(dir, rel, ".."), { recursive: true });
    await writeFile(join(dir, rel), content);
  }
  return dir;
}

function gitInit(dir: string): void {
  const r = spawnSync("git", ["init", "-q"], { cwd: dir });
  if (r.status !== 0) throw new Error("git init failed");
}

/** Entry lines of the rendered tree: everything between the header and the "N dirs · M files" totals. */
function entries(out: string): string[] {
  const lines = out.split("\n");
  return lines.slice(1, lines.findIndex((l) => /^\d+ dirs · /.test(l)));
}

beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), "ashlr-tree-home-"));
  root = realpathSync(await mkdtemp(join(tmpdir(), "ashlr-tree-root-")));
  process.env.HOME = home;
  process.env.ASHLR_ALLOW_PROJECT_PATHS = root;
});

afterAll(async () => {
  for (const [key, value] of [["HOME", saved.HOME], ["ASHLR_ALLOW_PROJECT_PATHS", saved.ALLOW]] as const) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  for (const d of [root, home]) await rm(d, { recursive: true, force: true });
});

describe("ashlr__tree on a plain folder", () => {
  test("directories come first, files by size, with a totals line", async () => {
    const dir = await project({
      "small.txt": "a",
      "big.txt": "x".repeat(2048),
      "src/a.ts": "aa",
      "src/b.ts": "bbbb",
    });
    const out = await ashlrTree({ path: dir });
    expect(entries(out)).toEqual([
      "├── src/  6 B · 2 files",
      "│   ├── b.ts  4 B",
      "│   └── a.ts  2 B",
      "├── big.txt  2.0 KB",
      "└── small.txt  1 B",
    ]);
    expect(out).toContain("1 dirs · 4 files · 2.0 KB total");
  });

  test("common dependency and build folders are skipped by default", async () => {
    const dir = await project({ "index.js": "1", "node_modules/x/i.js": "2", "dist/o.js": "3", ".venv/p": "4" });
    const out = await ashlrTree({ path: dir });
    expect(entries(out)).toEqual(["└── index.js  1 B"]);
  });

  test("sizes:false drops byte sizes but keeps folder file counts", async () => {
    const dir = await project({ "lib/a.ts": "a", "lib/b.ts": "b" });
    const out = await ashlrTree({ path: dir, sizes: false });
    expect(entries(out)).toEqual(["└── lib/  2 files", "    ├── a.ts", "    └── b.ts"]);
  });

  test("loc:true counts lines of text files and skips binaries", async () => {
    const dir = await project({
      "two.ts": "a\nb\n",
      "two-no-eol.ts": "a\nb",
      "empty.ts": "",
      "blob.bin": Buffer.from([1, 0, 2, 0]),
    });
    const out = await ashlrTree({ path: dir, sizes: false, loc: true });
    expect(entries(out)).toEqual([
      "├── blob.bin",
      "├── two.ts  2 LOC",
      "├── two-no-eol.ts  2 LOC",
      "└── empty.ts  0 LOC",
    ]);
  });

  test("pattern is matched against the path inside the scanned folder", async () => {
    // The folder's own name contains "src"; a pattern for files under src/
    // must not match every file because of where the project lives.
    const dir = await project({ "src/a.ts": "1", "test/a.test.ts": "2", "README.md": "3" }, "ashlr-tree-src-");
    const out = await ashlrTree({ path: dir, pattern: "^src/", sizes: false });
    expect(entries(out)).toEqual(["└── src/  1 files", "    └── a.ts"]);
  });

  test("pattern drops folders with no matching file", async () => {
    const dir = await project({ "src/a.ts": "1", "docs/guide.md": "2" });
    const out = await ashlrTree({ path: dir, pattern: "\\.ts$", sizes: false });
    expect(entries(out)).toEqual(["└── src/  1 files", "    └── a.ts"]);
  });

  test("depth limits how far down files are listed", async () => {
    const dir = await project({ "top.ts": "1", "a/mid.ts": "2", "a/b/deep.ts": "3" });
    const out = await ashlrTree({ path: dir, depth: 1, sizes: false });
    expect(out).toContain("mid.ts");
    expect(out).not.toContain("deep.ts");
  });

  test("a symlink that leaves the folder is not followed; one inside it is", async () => {
    const outside = await project({ "secret.txt": "nope" });
    const dir = await project({ "real.ts": "1" });
    await symlink(outside, join(dir, "escape"));
    await symlink(join(dir, "real.ts"), join(dir, "alias.ts"));
    const out = await ashlrTree({ path: dir, sizes: false });
    expect(out).not.toContain("escape");
    expect(out).not.toContain("secret.txt");
    expect(out).toContain("alias.ts");
  });

  test("an empty folder says so", async () => {
    const dir = await project({});
    const out = await ashlrTree({ path: dir });
    expect(out).toMatch(/^ashlr-tree-[^/]+\/ {2}\[empty\]$/);
  });
});

describe("ashlr__tree on a git repo", () => {
  test("honors .gitignore and lists untracked files", async () => {
    const dir = await project({ ".gitignore": "out/\n*.log\n", "app.ts": "1", "out/gen.js": "2", "debug.log": "3" });
    gitInit(dir);
    const out = await ashlrTree({ path: dir, sizes: false });
    expect(out).toContain("app.ts");
    expect(out).toContain(".gitignore");
    expect(out).not.toContain("gen.js");
    expect(out).not.toContain("debug.log");
  });

  test("an explicit exclude is honored in a git repo too", async () => {
    const dir = await project({ "app.ts": "1", "docs/a.md": "2", "src/docs/b.md": "3", "src/c.ts": "4" });
    gitInit(dir);
    const out = await ashlrTree({ path: dir, exclude: ["docs"], sizes: false });
    expect(out).toContain("app.ts");
    expect(out).toContain("c.ts");
    expect(out).not.toContain("docs");
    expect(out).not.toContain(".md");
  });

  test("a tracked build/ folder still shows when exclude is not passed", async () => {
    const dir = await project({ "build/script.sh": "1" });
    gitInit(dir);
    const out = await ashlrTree({ path: dir, sizes: false });
    expect(out).toContain("build/");
  });
});

describe("ashlr__tree truncation", () => {
  test("a folder wider than maxEntries shows its first five and last two entries", async () => {
    const files: Record<string, string> = {};
    for (let i = 0; i < 20; i++) files[`f${String(i).padStart(2, "0")}.txt`] = "x";
    const dir = await project(files);
    const out = await ashlrTree({ path: dir, maxEntries: 10, sizes: false });
    expect(entries(out)).toEqual([
      "├── f00.txt",
      "├── f01.txt",
      "├── f02.txt",
      "├── f03.txt",
      "├── f04.txt",
      "├── [... 13 more ...]",
      "├── f18.txt",
      "└── f19.txt",
    ]);
  });

  test("when the entry budget runs out the output says it was truncated", async () => {
    const dir = await project({ "a/1": "x", "a/2": "x", "b/1": "x", "b/2": "x", "c/1": "x" });
    const out = await ashlrTree({ path: dir, maxEntries: 3, sizes: false });
    expect(entries(out)).toHaveLength(3);
    expect(out).toContain("truncated: true (maxEntries reached)");
  });
});

describe("ashlr__tree argument errors", () => {
  test("a missing path, a file path and a bad regex each throw a what/why/fix error", async () => {
    const dir = await project({ "a.ts": "1" });
    await expect(ashlrTree({ path: join(dir, "nope") })).rejects.toThrow(/path does not exist/);
    await expect(ashlrTree({ path: join(dir, "a.ts") })).rejects.toThrow(/not a directory/);
    await expect(ashlrTree({ path: dir, pattern: "(" })).rejects.toThrow(/invalid pattern regex/);
  });
});
