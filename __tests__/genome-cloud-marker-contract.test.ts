/**
 * genome-cloud-pull writes `~/.ashlr/genomes/<hash>/.ashlr-cloud-genome`;
 * genome-cloud-sync reads it back to find the genome id. Both now resolve the
 * remote and the marker path through the same helpers, so this pins the pair.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  canonicalizeRepoUrl,
  CLOUD_GENOME_MARKER,
  cloudGenomeDir,
  readOriginUrl,
} from "../scripts/genome-cloud-pull.ts";
import { findGenomeIdForCwd } from "../scripts/genome-cloud-sync.ts";
import { sha256Hex } from "../servers/_hash.ts";

const tmp: string[] = [];
function tempDir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  tmp.push(d);
  return d;
}
afterEach(() => {
  while (tmp.length) rmSync(tmp.pop()!, { recursive: true, force: true });
});

type Spawn = NonNullable<Parameters<typeof readOriginUrl>[1]>;
function fakeSpawn(status: number | null, stdout: string): Spawn {
  return (() => ({ status, stdout, stderr: "", pid: 0, output: [], signal: null })) as unknown as Spawn;
}

describe("readOriginUrl", () => {
  test("trims the remote URL", () => {
    expect(readOriginUrl("/x", fakeSpawn(0, "  git@github.com:o/r.git\n"))).toBe("git@github.com:o/r.git");
  });

  test("null on a non-zero exit or empty stdout", () => {
    expect(readOriginUrl("/x", fakeSpawn(2, "ignored"))).toBeNull();
    expect(readOriginUrl("/x", fakeSpawn(0, ""))).toBeNull();
  });

  test("a throwing spawn propagates to the caller", () => {
    const boom = (() => { throw new Error("spawn failed"); }) as unknown as Spawn;
    expect(() => readOriginUrl("/x", boom)).toThrow("spawn failed");
  });
});

describe("cloudGenomeDir", () => {
  test("is ~/.ashlr/genomes/<first 8 hex of sha256(canonical url)>", () => {
    const url = "https://github.com/owner/repo";
    expect(cloudGenomeDir("/h", url)).toBe(join("/h", ".ashlr", "genomes", sha256Hex(url).slice(0, 8)));
  });
});

describe("pull marker → sync lookup", () => {
  test("findGenomeIdForCwd reads the marker pull would write for the repo's origin", () => {
    const repo = tempDir("ashlr-marker-repo-");
    const home = tempDir("ashlr-marker-home-");
    const remote = "git@github.com:Owner/Repo.git";
    expect(spawnSync("git", ["init", "-q", repo]).status).toBe(0);
    expect(spawnSync("git", ["-C", repo, "remote", "add", "origin", remote]).status).toBe(0);

    expect(findGenomeIdForCwd(home, repo)).toBeNull();

    const dir = cloudGenomeDir(home, canonicalizeRepoUrl(remote));
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, CLOUD_GENOME_MARKER), JSON.stringify({ genomeId: "g-123" }));
    expect(findGenomeIdForCwd(home, repo)).toBe("g-123");
  });

  test("null outside a git repo", () => {
    expect(findGenomeIdForCwd(tempDir("ashlr-marker-home-"), tempDir("ashlr-marker-nogit-"))).toBeNull();
  });
});
