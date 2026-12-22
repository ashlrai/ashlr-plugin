/**
 * _rg-text.ts — the ripgrep fallback for ashlr__grep, as plain text.
 *
 * The fallback used to run `rg --json` and cut the JSON stream to its first
 * 2000 and last 1000 characters. JSON event lines are roughly three times the
 * size of `path:line:text`, so the cut kept only a handful of matches (often
 * as a half-open JSON object), and savings were counted against the JSON size
 * rather than what a plain grep would have returned.
 *
 * Here ripgrep prints `path:line:text`; if that exceeds the budget, whole
 * lines are kept from the head and tail and the omitted count is stated.
 *
 * This module also owns `resolveRg`, the one ripgrep binary lookup shared by
 * every server and script that spawns rg.
 */

import { accessSync, statSync } from "fs";
import { CliError } from "../scripts/lib/cli-errors";
import { runWithTimeout } from "./_run-with-timeout";

/**
 * Fixed locations tried when Bun's PATH lookup finds nothing: Homebrew
 * (Apple Silicon, Intel), the distro path, then the ripgrep bundled with the
 * Codex CLI (the vendored executable first, not its dotslash wrapper).
 */
const RG_FALLBACK_PATHS = [
  "/opt/homebrew/bin/rg",
  "/usr/local/bin/rg",
  "/usr/bin/rg",
  "/opt/homebrew/lib/node_modules/@openai/codex/node_modules/@openai/codex-darwin-arm64/vendor/aarch64-apple-darwin/path/rg",
  "/opt/homebrew/lib/node_modules/@openai/codex/bin/rg",
];

/**
 * Locate the ripgrep binary. Shell aliases (such as Claude Code's own rg
 * wrapper) do not resolve under spawn, so this returns a real executable:
 * `Bun.which("rg")` first, then the first fallback path that exists. Returns
 * the bare `"rg"` as a last resort so spawn can surface a useful error.
 */
export function resolveRg(): string {
  const bun = (globalThis as { Bun?: { which(bin: string): string | null } }).Bun;
  const fromPath = bun ? bun.which("rg") : null;
  if (fromPath) return fromPath;
  for (const p of RG_FALLBACK_PATHS) {
    try {
      accessSync(p);
      return p;
    } catch {
      // Not here; try the next location.
    }
  }
  return "rg";
}

/**
 * Estimate total matches by shelling out to `rg -c` (count-only, small
 * output). Returns null when rg is unavailable or the call fails — callers
 * should treat null as "unknown" rather than zero.
 *
 * This is the *confidence signal* for genome-routed greps: it lets the
 * caller tell the model "genome returned N sections, rg sees ~M total
 * matches" so an incomplete summary doesn't pass silently. Cost is tiny
 * (single-integer-per-file output) and timeout is short.
 */
export async function estimateMatchCount(pattern: string, cwd: string): Promise<number | null> {
  try {
    // `--` stops rg flag parsing so a caller-supplied pattern starting with
    // `-` cannot smuggle in flags like --invert-match or -uuu.
    const res = await runWithTimeout({
      command: resolveRg(),
      args: ["-c", "--", pattern, cwd],
      timeoutMs: 3_000,
    });
    if (res.exitCode !== 0 && res.exitCode !== 1) return null; // 1 == no matches
    const out = res.stdout ?? "";
    if (!out.trim()) return 0;
    // `rg -c` output is `path:count` per line.
    let total = 0;
    for (const line of out.split("\n")) {
      const idx = line.lastIndexOf(":");
      if (idx < 0) continue;
      const n = parseInt(line.slice(idx + 1), 10);
      if (Number.isFinite(n)) total += n;
    }
    return total;
  } catch {
    return null;
  }
}

/** ripgrep arguments for compact `path:line:text` output. */
export function rgTextArgs(pattern: string, searchRoot: string): string[] {
  return [
    "-n",
    "--no-heading",
    "--color",
    "never",
    // Minified bundles and lockfiles can put megabytes on one line.
    "--max-columns",
    "300",
    "--max-columns-preview",
    // Windows ripgrep prints `\` between path segments. A directory name that
    // contains a space then no longer matches the portable `path:line:text`
    // form. Force `/` so the separator is not a second encoding of the name.
    "--path-separator",
    "/",
    "--",
    pattern,
    searchRoot,
  ];
}

export const RG_TEXT_BUDGET = 4000;
const HEAD_BUDGET = 2600;
const TAIL_BUDGET = 1000;

/**
 * Why ripgrep stopped before finishing, or null when it ran to completion.
 *
 * A killed search still leaves its partial stdout behind: spawnSync keeps what
 * it buffered on ENOBUFS and on its timeout, and runWithTimeout keeps the
 * first 10 MB. Counting that as the whole result made the header state a
 * total that was only how far ripgrep got, and the last line was usually cut
 * mid-path.
 */
export function rgStopReason(res: {
  error?: unknown;
  signal?: string | null;
  timedOut?: boolean;
  stderr?: string | null;
}): string | null {
  const code = (res.error as { code?: unknown } | undefined)?.code;
  if (res.timedOut || code === "ETIMEDOUT") return "it timed out";
  if (code === "ENOBUFS" || /stdout capped at/.test(res.stderr ?? "")) return "its output passed the size cap";
  if (res.signal) return `it was killed (${res.signal})`;
  return null;
}

/**
 * Refuse an ashlr__grep call ripgrep cannot answer meaningfully: an empty
 * pattern matches every line of every file, and a missing search root used to
 * come back as an rg exit-2 with "fix the pattern" advice.
 */
export function assertGrepInput(pattern: unknown, cwd: string): void {
  if (typeof pattern !== "string" || pattern === "") {
    throw new CliError({
      what: "'pattern' is required",
      why: "an empty pattern matches every line in the project, which is never the search you meant",
      fix: 'pass a word or regex, for example ashlr__grep {"pattern": "handleRequest"}; to list files use ashlr__glob',
    });
  }
  let exists = false;
  try { statSync(cwd); exists = true; } catch { /* missing: reported below */ }
  if (!exists) {
    throw new CliError({
      what: `cwd ${cwd} does not exist`,
      why: "ashlr__grep searches under cwd (a folder or one file), and nothing is at that path",
      fix: 'omit cwd to search the project root, or pass an existing folder (check with ashlr__ls {"path": "."})',
    });
  }
}

/**
 * ripgrep exited 2 or higher with no output. Its first stderr line says why;
 * the fix follows it: a regex parse error needs a new pattern, anything else
 * (an unreadable path, an internal error) does not.
 */
export function rgExitError(status: number, stderr: string | null | undefined): CliError {
  const lines = (stderr ?? "").trim().split("\n");
  const detail = lines[0] ?? "";
  const what = `ripgrep exited ${status}${detail ? ` — ${detail}` : ""}`;
  if (/regex parse error|error parsing regex/i.test(stderr ?? "")) {
    // ripgrep puts the reason on a later `error: unclosed group` line.
    const reason = lines.find((l) => /^error: /.test(l.trim()))?.trim().replace(/^error: /, "");
    return new CliError({
      what: reason ? `${what} ${reason}` : what,
      why: "ripgrep compiles the pattern as a regex and this one does not parse",
      fix: "rewrite it in Rust regex syntax: escape metacharacters ( ) [ ] { } * + ? . | ^ $ \\ with a backslash to match them literally, then retry",
    });
  }
  return new CliError({
    what,
    why: "ripgrep could not read part of the search root (a permission or IO error), so it returned nothing usable",
    fix: "check the path in the message above with: ls -ld <path>   then fix its permissions, or narrow cwd to a readable folder",
  });
}

/**
 * Keep `raw` whole when it fits the budget; otherwise keep whole lines from
 * the head and tail and say how many matching lines were omitted.
 *
 * `stoppedEarly` (from `rgStopReason`) marks `raw` as a prefix of the real
 * result: the cut-off last line is dropped and the counts are stated as lower
 * bounds, even when what is left fits the budget.
 */
export function truncateRgText(raw: string, stoppedEarly: string | null = null, scale = 1): string {
  // scale comes from the self-tuner (_tuner.budgetScale); 1 keeps today's budgets.
  const budget = Math.round(RG_TEXT_BUDGET * scale);
  if (stoppedEarly) {
    const complete = raw.endsWith("\n") ? raw : raw.slice(0, raw.lastIndexOf("\n") + 1);
    const lines = complete.replace(/\n$/, "").split("\n").filter((l) => l.length > 0);
    const note = `[ashlr__grep] ripgrep stopped early because ${stoppedEarly}; at least ${lines.length} matching lines in ${countFiles(lines)} files. Narrow the pattern or cwd.`;
    if (complete.length <= budget) return lines.length > 0 ? `${note}\n${lines.join("\n")}` : note;
    return cut(lines, note, scale);
  }
  if (raw.length <= budget) return raw;
  const lines = raw.replace(/\n$/, "").split("\n");
  return cut(
    lines,
    `[ashlr__grep] ${lines.length} matching lines in ${countFiles(lines)} files; showing {shown}. Narrow the pattern or cwd to see the rest.`,
    scale,
  );
}

function countFiles(lines: readonly string[]): number {
  const files = new Set<string>();
  for (const line of lines) {
    const m = /^(.*?):\d+:/.exec(line);
    if (m) files.add(m[1]!);
  }
  return files.size;
}

function cut(lines: readonly string[], header: string, scale = 1): string {
  const headBudget = Math.round(HEAD_BUDGET * scale);
  const tailBudget = Math.round(TAIL_BUDGET * scale);
  const head: string[] = [];
  let used = 0;
  for (const line of lines) {
    if (used + line.length + 1 > headBudget && head.length > 0) break;
    head.push(line);
    used += line.length + 1;
  }
  const tail: string[] = [];
  used = 0;
  for (let i = lines.length - 1; i >= head.length; i--) {
    const line = lines[i]!;
    if (used + line.length + 1 > tailBudget) break;
    tail.unshift(line);
    used += line.length + 1;
  }
  const omitted = lines.length - head.length - tail.length;
  const parts = [header.replace("{shown}", String(head.length + tail.length)), ...head];
  if (omitted > 0) parts.push(`[... ${omitted} matching lines omitted ...]`);
  parts.push(...tail);
  return parts.join("\n");
}
