/**
 * _git.ts — shared git subprocess helpers for the diff servers.
 *
 * One `git -C <cwd> <args>` wrapper over runWithTimeout (15 s timeout, per-
 * stream byte cap), a repo probe, and `git diff --numstat` parsing. The two
 * diff servers used to carry byte-identical copies of all three.
 */

import { runWithTimeout } from "./_run-with-timeout.ts";

export interface GitResult {
  ok: boolean;
  stdout: string;
  stderr: string;
}

export interface RunGitOptions {
  /** Per-stream cap on buffered output; defaults to runWithTimeout's 10 MB. */
  maxBytes?: number;
}

export async function runGit(
  cwd: string,
  args: string[],
  opts?: RunGitOptions,
): Promise<GitResult> {
  const res = await runWithTimeout({
    command: "git",
    args: ["-C", cwd, ...args],
    timeoutMs: 15_000,
    maxBytes: opts?.maxBytes,
  });
  return {
    ok: res.exitCode === 0,
    stdout: res.stdout || "",
    stderr: res.stderr || "",
  };
}

/**
 * Tracked + non-ignored untracked paths under `abs`, or null when `abs` is not
 * inside a git work tree (non-zero exit), so one spawn is also the repo probe.
 * -z keeps filenames with newlines or quoted characters as one raw record.
 * Shared by glob, tree and ls.
 */
export async function listGitFiles(abs: string): Promise<string[] | null> {
  const res = await runWithTimeout({
    command: "git",
    args: ["-C", abs, "ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    timeoutMs: 5000,
    maxBytes: 50 * 1024 * 1024,
  });
  if (res.exitCode !== 0) return null;
  return res.stdout.split("\0").filter(Boolean);
}

export async function isGitRepo(cwd: string): Promise<boolean> {
  const r = await runGit(cwd, ["rev-parse", "--is-inside-work-tree"]);
  return r.ok && r.stdout.trim() === "true";
}

export interface FileStat {
  added: number;
  deleted: number;
  path: string;
}

/** Parse `git diff --numstat` output ("<added>\t<deleted>\t<path>", "-" for binary). */
export function parseNumstat(raw: string): FileStat[] {
  const out: FileStat[] = [];
  for (const line of raw.split("\n")) {
    if (!line) continue;
    const parts = line.split("\t");
    if (parts.length < 3) continue;
    const [a, d, ...rest] = parts;
    out.push({
      added: a === "-" ? 0 : Number(a) || 0,
      deleted: d === "-" ? 0 : Number(d) || 0,
      path: rest.join("\t"),
    });
  }
  return out;
}
