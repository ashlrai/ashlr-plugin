/**
 * genome-cloud-sync helpers: genome-id discovery from the git remote,
 * per-subdir retention, and cursor persistence. Behavior only; no network.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sha256Hex } from "../servers/_hash";
import { findGenomeIdForCwd, pruneSubdir, readCursor, writeCursor, sectionsRoot } from "../scripts/genome-cloud-sync";

let home: string;
let repo: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "ashlr-gcs-home-"));
  repo = mkdtempSync(join(tmpdir(), "ashlr-gcs-repo-"));
});
afterEach(() => {
  rmSync(home, { recursive: true, force: true });
  rmSync(repo, { recursive: true, force: true });
});

function git(...args: string[]) {
  const r = spawnSync("git", args, { cwd: repo, encoding: "utf-8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

/** Place the marker genome-cloud-pull writes for a canonical remote URL. */
function placeMarker(canonicalUrl: string, genomeId: string) {
  const dir = join(home, ".ashlr", "genomes", sha256Hex(canonicalUrl).slice(0, 8));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, ".ashlr-cloud-genome"), JSON.stringify({ genomeId }));
}

describe("findGenomeIdForCwd", () => {
  beforeEach(() => git("init", "-q"));

  it("returns null without an origin remote", () => {
    expect(findGenomeIdForCwd(home, repo)).toBeNull();
  });

  it("returns null when the remote exists but was never cloud-pulled", () => {
    git("remote", "add", "origin", "https://github.com/acme/widgets.git");
    expect(findGenomeIdForCwd(home, repo)).toBeNull();
  });

  it("treats ssh, https, .git, case and trailing slashes as the same repo", () => {
    placeMarker("https://github.com/acme/widgets", "g-123");
    git("remote", "add", "origin", "https://example.invalid/x");
    for (const remote of [
      "git@github.com:Acme/Widgets.git",
      "https://github.com/acme/widgets.git",
      "https://GitHub.com/acme/widgets/",
      "https://github.com/acme/widgets",
    ]) {
      git("remote", "set-url", "origin", remote);
      expect(findGenomeIdForCwd(home, repo)).toBe("g-123");
    }
  });

  it("returns null for a corrupt marker instead of throwing", () => {
    git("remote", "add", "origin", "https://github.com/acme/widgets");
    const dir = join(home, ".ashlr", "genomes", sha256Hex("https://github.com/acme/widgets").slice(0, 8));
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, ".ashlr-cloud-genome"), "{not json");
    expect(findGenomeIdForCwd(home, repo)).toBeNull();
  });

  it("returns null outside a git repo", () => {
    const plain = mkdtempSync(join(tmpdir(), "ashlr-gcs-plain-"));
    try {
      expect(findGenomeIdForCwd(home, plain)).toBeNull();
    } finally {
      rmSync(plain, { recursive: true, force: true });
    }
  });
});

describe("pruneSubdir", () => {
  function seed(sub: string, names: string[]) {
    const dir = join(sectionsRoot(repo), sub);
    mkdirSync(dir, { recursive: true });
    names.forEach((n, i) => {
      const p = join(dir, n);
      writeFileSync(p, "{}");
      const t = new Date(Date.now() - (names.length - i) * 60_000);
      utimesSync(p, t, t);
    });
    return dir;
  }

  it("keeps the newest `limit` json files and reports how many it dropped", () => {
    const dir = seed("prs", ["a.json", "b.json", "c.json", "d.json"]);
    expect(pruneSubdir(repo, "prs", 2)).toBe(2);
    expect(readdirSync(dir).sort()).toEqual(["c.json", "d.json"]);
  });

  it("is a no-op under the limit, for a missing dir, and never touches non-json files", () => {
    expect(pruneSubdir(repo, "issues", 5)).toBe(0);
    const dir = seed("issues", ["a.json", "b.json"]);
    writeFileSync(join(dir, "notes.md"), "keep");
    expect(pruneSubdir(repo, "issues", 2)).toBe(0);
    expect(pruneSubdir(repo, "issues", 1)).toBe(1);
    expect(existsSync(join(dir, "notes.md"))).toBe(true);
  });
});

describe("cursor persistence", () => {
  it("round-trips and creates the genome dir on demand", () => {
    expect(readCursor(repo)).toBeNull();
    const c = { cursor: 42, lastSyncedAt: "2026-12-19T00:00:00.000Z" };
    writeCursor(repo, c as never);
    expect(readCursor(repo)).toEqual(c as never);
  });
});
