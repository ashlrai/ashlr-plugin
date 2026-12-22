#!/usr/bin/env bun
/**
 * ashlr baseline scanner.
 *
 * Pre-scans a project directory to give the agent a cheap, token-efficient
 * starting orientation at session start. Open-source counterpart to WOZCODE's
 * baseline-scan-worker.js.
 *
 * Usage:
 *   bun run scripts/baseline-scan.ts                 # scan cwd, print to stdout
 *   bun run scripts/baseline-scan.ts --dir /path     # scan a specific dir
 *   bun run scripts/baseline-scan.ts --json          # emit structured JSON
 *   bun run scripts/baseline-scan.ts --no-cache      # bypass cache
 *
 * Cache: ~/.ashlr/baselines/<sha256(cwd)>.json
 *   - Invalidated when newest mtime in cwd > cached newestMtime
 *   - Invalidated when > 24h old
 *
 * File walk:
 *   - In a git repo: `git ls-files` (cheap + free gitignore handling)
 *   - Else: readdir with hardcoded exclusion list
 *   - Hard cap: 5,000 files (truncated: true emitted)
 *
 * Never throws — callers (esp. SessionStart hook) get a best-effort result.
 */

import { sha256Hex } from "../servers/_hash.ts";
import { readJsonFile } from "../servers/_json-file.ts";
import { runGit } from "../servers/_git.ts";
import { fmtInt } from "../servers/_text-helpers.ts";
import { spawnSync } from "child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "fs";
import { readFile, stat } from "fs/promises";
import { homedir } from "os";
import { dirname, join, relative, resolve } from "path";
import { debugEnabled, formatError } from "./lib/cli-errors.ts";

export const FILE_CAP = 5000;
export const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const EXCLUDED_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  ".next",
  ".cache",
  ".turbo",
  ".venv",
  "venv",
  "__pycache__",
  "target",
  "coverage",
]);

export interface GitInfo {
  isRepo: boolean;
  branch?: string;
  uncommitted?: number;
  ahead?: number;
  behind?: number;
  upstream?: string;
  lastSha?: string;
  lastSubject?: string;
}

export interface LargestFile {
  path: string;
  loc: number;
}

export interface Baseline {
  generatedAt: string; // ISO
  durationMs: number;
  dir: string;
  fileCount: number;
  truncated: boolean;
  extensions: Array<{ ext: string; count: number }>;
  topExtensions: Array<{ ext: string; count: number }>;
  otherCount: number;
  entryPoints: string[];
  largestFiles: LargestFile[];
  tests: {
    count: number;
    locations: string[];
    framework?: string;
  };
  genome: {
    present: boolean;
    sections: number;
  };
  git: GitInfo;
  runtime: {
    name: "Bun" | "Node" | "Deno" | "Python" | "Rust" | "Unknown";
    notes: string[];
  };
  newestMtime: number;
  cache: {
    cached: boolean;
    ageMs?: number;
  };
}

// ---------- helpers ----------

function safeStat(p: string): { mtimeMs: number; size: number } | null {
  try {
    const s = statSync(p);
    return { mtimeMs: s.mtimeMs, size: s.size };
  } catch {
    return null;
  }
}

function safeReadDir(p: string): string[] {
  try {
    return readdirSync(p, { withFileTypes: true }).map((d) => {
      // store name + a marker for dir using a sentinel separator
      return (d.isDirectory() ? "d:" : "f:") + d.name;
    });
  } catch {
    return [];
  }
}

/** Tracked and untracked-but-not-ignored files, or null when `dir` is not in a git work tree. */
function gitListFiles(dir: string): string[] | null {
  // `ls-files` itself fails outside a work tree, so no separate
  // `rev-parse --is-inside-work-tree` probe (one process spawn) is needed.
  const r = spawnSync(
    "git",
    [
      "ls-files",
      "--cached",
      "--others",
      "--exclude-standard",
      "-z",
    ],
    { cwd: dir, encoding: "buffer", maxBuffer: 64 * 1024 * 1024 },
  );
  if (r.status !== 0) return null;
  const buf = r.stdout as Buffer;
  if (!buf || buf.length === 0) return [];
  const text = buf.toString("utf-8");
  return text.split("\0").filter((s) => s.length > 0);
}

const GIT_MAX_BUFFER = 64 * 1024 * 1024;
// gitListFiles' listing, for the async path in scan().
const LS_FILES_ARGS = ["ls-files", "--cached", "--others", "--exclude-standard", "-z"];

function parseLsFiles(out: string | null): string[] | null {
  if (out === null) return null;
  return out.split("\0").filter((s) => s.length > 0);
}

/**
 * git without blocking (servers/_git.ts, over runWithTimeout, which also
 * survives Bun's lost-exit flake), so scan() can keep ls-files, status and log
 * in flight at once. Resolves to stdout, or null when git fails.
 */
async function gitOut(dir: string, args: string[]): Promise<string | null> {
  const r = await runGit(dir, args, { maxBytes: GIT_MAX_BUFFER });
  return r.ok ? r.stdout : null;
}

function walkReaddir(root: string, cap: number): {
  files: string[];
  truncated: boolean;
} {
  const out: string[] = [];
  const stack: string[] = [root];
  let truncated = false;
  while (stack.length > 0) {
    if (out.length >= cap) {
      truncated = true;
      break;
    }
    const cur = stack.pop()!;
    const entries = safeReadDir(cur);
    for (const e of entries) {
      const isDir = e.startsWith("d:");
      const name = e.slice(2);
      const full = join(cur, name);
      if (isDir) {
        if (EXCLUDED_DIRS.has(name)) continue;
        if (name.startsWith(".") && name !== ".ashlrcode" && name !== ".github") {
          // Skip most dotdirs (but keep ashlr's genome + .github)
          continue;
        }
        stack.push(full);
      } else {
        out.push(relative(root, full));
        if (out.length >= cap) {
          truncated = true;
          break;
        }
      }
    }
  }
  return { files: out, truncated };
}

/** Normalize Windows backslash paths to POSIX forward-slash so regexes/string
 * matches behave identically on Linux/macOS/Windows. Only affects separators. */
function toPosix(p: string): string {
  return p.includes("\\") ? p.replace(/\\/g, "/") : p;
}

type Listing = { files: string[]; truncated: boolean; viaGit: boolean };

export function listFiles(dir: string, cap: number = FILE_CAP): Listing {
  return shapeListing(dir, cap, gitListFiles(dir));
}

/** listFiles() for scan(): the same listing, without blocking on git. */
async function listFilesAsync(dir: string, cap: number): Promise<Listing> {
  return shapeListing(dir, cap, parseLsFiles(await gitOut(dir, LS_FILES_ARGS)));
}

function shapeListing(dir: string, cap: number, listed: string[] | null): Listing {
  if (listed) {
    // git ls-files always emits forward slashes, but normalize defensively.
    const files = listed.map(toPosix);
    if (files.length > cap) {
      return { files: files.slice(0, cap), truncated: true, viaGit: true };
    }
    return { files, truncated: false, viaGit: true };
  }
  const w = walkReaddir(dir, cap);
  return { files: w.files.map(toPosix), truncated: w.truncated, viaGit: false };
}

export function extOf(path: string): string {
  // Accept both POSIX and Windows separators for robustness. Callers that
  // go through listFiles() will already be POSIX-normalized; this handles
  // any direct callers that pass raw OS-native paths.
  const slash = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  const base = slash >= 0 ? path.slice(slash + 1) : path;
  const dot = base.lastIndexOf(".");
  if (dot <= 0) return "(none)";
  return base.slice(dot).toLowerCase();
}

export function tallyExtensions(
  files: string[],
  topN: number = 6,
): {
  all: Array<{ ext: string; count: number }>;
  top: Array<{ ext: string; count: number }>;
  other: number;
} {
  const counts = new Map<string, number>();
  for (const f of files) {
    const e = extOf(f);
    counts.set(e, (counts.get(e) ?? 0) + 1);
  }
  const all = [...counts.entries()]
    .map(([ext, count]) => ({ ext, count }))
    .sort((a, b) => b.count - a.count || a.ext.localeCompare(b.ext));
  const top = all.slice(0, topN);
  const other = all.slice(topN).reduce((s, e) => s + e.count, 0);
  return { all, top, other };
}

const ENTRY_CANDIDATES = [
  "src/cli.ts",
  "src/cli.js",
  "src/index.ts",
  "src/index.js",
  "src/main.ts",
  "src/main.tsx",
  "index.ts",
  "index.js",
  "main.py",
  "app.py",
  "pages/_app.tsx",
  "pages/_app.jsx",
  "pages/index.tsx",
  "app/page.tsx",
  "app/layout.tsx",
  "Dockerfile",
  "docker-compose.yml",
  "Makefile",
];

function detectEntryPoints(dir: string, files: Set<string>): string[] {
  const found: string[] = [];

  // package.json: main / bin / exports
  const pkgPath = join(dir, "package.json");
  if (existsSync(pkgPath)) {
    try {
      const pkg = (readJsonFile<any>(pkgPath) ?? {});
      if (typeof pkg.main === "string") {
        found.push(`${pkg.main} (package.json main)`);
      }
      if (pkg.bin) {
        if (typeof pkg.bin === "string") {
          found.push(`${pkg.bin} (package.json bin)`);
        } else if (typeof pkg.bin === "object") {
          for (const v of Object.values(pkg.bin)) {
            if (typeof v === "string") {
              found.push(`${v} (package.json bin)`);
            }
          }
        }
      }
      if (pkg.exports && typeof pkg.exports === "object") {
        // Take the "." export if string
        const dot = (pkg.exports as Record<string, unknown>)["."];
        if (typeof dot === "string") {
          found.push(`${dot} (package.json exports)`);
        }
      }
    } catch {
      /* ignore */
    }
  }

  // Cargo.toml [[bin]]
  const cargo = join(dir, "Cargo.toml");
  if (existsSync(cargo)) {
    try {
      const txt = readFileSync(cargo, "utf-8");
      const binMatches = txt.match(/\[\[bin\]\][\s\S]*?path\s*=\s*"([^"]+)"/g);
      if (binMatches) {
        for (const m of binMatches) {
          const p = m.match(/path\s*=\s*"([^"]+)"/);
          if (p) found.push(`${p[1]} (Cargo.toml bin)`);
        }
      } else if (files.has("src/main.rs")) {
        found.push("src/main.rs (Cargo.toml default)");
      }
    } catch {
      /* ignore */
    }
  }

  for (const c of ENTRY_CANDIDATES) {
    if (files.has(c)) found.push(c);
  }

  // Dedupe while preserving order
  const seen = new Set<string>();
  const uniq: string[] = [];
  for (const e of found) {
    if (!seen.has(e)) {
      seen.add(e);
      uniq.push(e);
    }
  }
  return uniq;
}

const SOURCE_EXTS = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".py",
  ".rs",
  ".go",
  ".java",
  ".kt",
  ".rb",
  ".php",
  ".c",
  ".cc",
  ".cpp",
  ".h",
  ".hpp",
  ".swift",
  ".scala",
]);

/** Newline count via the native `indexOf` scan; ~3.5x faster than a JS byte loop. */
function countLines(buf: Buffer): number {
  let n = 0;
  for (let at = buf.indexOf(0x0a); at !== -1; at = buf.indexOf(0x0a, at + 1)) n++;
  return n;
}

/** Files read at once by findLargestSourceFiles; enough to overlap the I/O, few enough to stay far below fd limits. */
const READ_CONCURRENCY = 16;

export async function findLargestSourceFiles(
  dir: string,
  files: string[],
  topN: number = 3,
): Promise<LargestFile[]> {
  if (topN <= 0) return [];
  const candidates = files.filter((rel) => SOURCE_EXTS.has(extOf(rel)) && !rel.includes("node_modules/"));
  // Stats and reads go through the async fs pool: a cold scan of a ~1,500-file
  // repo stats every source file and reads most of them, and one blocking call
  // at a time left all but one I/O thread idle.
  const sizes = await Promise.all(candidates.map((rel) => stat(join(dir, rel)).then((s) => s.size, () => -1)));
  const sized: Array<{ rel: string; size: number; order: number }> = [];
  candidates.forEach((rel, i) => {
    const size = sizes[i]!;
    // Skip unreadable files and files > 2MB (almost certainly generated/minified).
    if (size >= 0 && size <= 2 * 1024 * 1024) sized.push({ rel, size, order: sized.length });
  });
  // A file cannot have more lines than bytes. Reading the biggest files first
  // lets us stop as soon as the next file is smaller (in bytes) than the topN-th
  // line count found so far: nothing left can place, not even by tying. This
  // returns exactly what reading every file would, without reading most of them.
  // Reads run READ_CONCURRENCY at a time; the cut-off only rises as results
  // land, and `order` breaks ties, so completion order cannot change the answer.
  sized.sort((a, b) => b.size - a.size);
  const best: Array<LargestFile & { order: number }> = [];
  const ranksAbove = (a: { loc: number; order: number }, b: { loc: number; order: number }) =>
    a.loc !== b.loc ? a.loc > b.loc : a.order < b.order;
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < sized.length) {
      const { rel, size, order } = sized[next++]!;
      if (best.length >= topN && size < best[topN - 1]!.loc) return;
      let loc: number;
      try {
        loc = countLines(await readFile(join(dir, rel)));
      } catch {
        continue;
      }
      const entry = { path: rel, loc, order };
      let at = best.length;
      while (at > 0 && ranksAbove(entry, best[at - 1]!)) at--;
      if (at < topN) {
        best.splice(at, 0, entry);
        best.length = Math.min(best.length, topN);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(READ_CONCURRENCY, sized.length) }, worker));
  return best.map(({ path, loc }) => ({ path, loc }));
}

const TEST_PATTERNS: Array<{ re: RegExp; loc: string }> = [
  { re: /(^|\/)__tests__\//, loc: "__tests__/" },
  { re: /\.test\.[tj]sx?$/, loc: "*.test.ts" },
  { re: /\.spec\.[tj]sx?$/, loc: "*.spec.ts" },
  { re: /(^|\/)tests?\//, loc: "test/" },
  { re: /(^|\/)spec\//, loc: "spec/" },
  { re: /_test\.py$/, loc: "*_test.py" },
  { re: /test_.*\.py$/, loc: "test_*.py" },
];

export function detectTests(
  files: string[],
  dir: string,
): { count: number; locations: string[]; framework?: string } {
  const locs = new Set<string>();
  let count = 0;
  for (const f of files) {
    for (const { re, loc } of TEST_PATTERNS) {
      if (re.test(f)) {
        count++;
        locs.add(loc);
        break;
      }
    }
  }
  // Framework hint
  let framework: string | undefined;
  const pkgPath = join(dir, "package.json");
  if (existsSync(pkgPath)) {
    try {
      const pkg = (readJsonFile<any>(pkgPath) ?? {});
      const all = {
        ...(pkg.dependencies ?? {}),
        ...(pkg.devDependencies ?? {}),
      };
      if (pkg.scripts?.test?.includes?.("bun test")) framework = "bun:test";
      else if ("vitest" in all) framework = "vitest";
      else if ("jest" in all) framework = "jest";
      else if ("mocha" in all) framework = "mocha";
      else if (pkg.scripts?.test?.includes?.("bun")) framework = "bun:test";
    } catch {
      /* ignore */
    }
  }
  if (!framework && existsSync(join(dir, "pytest.ini"))) framework = "pytest";
  return { count, locations: [...locs].sort((a, b) => Number(a > b) - Number(a < b)), framework };
}

export function detectGenome(
  dir: string,
): { present: boolean; sections: number } {
  const root = join(dir, ".ashlrcode", "genome");
  if (!existsSync(root)) return { present: false, sections: 0 };
  let sections = 0;
  try {
    for (const e of readdirSync(root, { withFileTypes: true })) {
      if (e.isFile() || e.isDirectory()) sections++;
    }
  } catch {
    /* ignore */
  }
  return { present: true, sections };
}

function detectRuntime(
  dir: string,
): { name: Baseline["runtime"]["name"]; notes: string[] } {
  const notes: string[] = [];
  const pkgPath = join(dir, "package.json");
  const hasBunLock = existsSync(join(dir, "bun.lock")) ||
    existsSync(join(dir, "bun.lockb"));
  const hasPnpm = existsSync(join(dir, "pnpm-lock.yaml"));
  const hasYarn = existsSync(join(dir, "yarn.lock"));
  const hasNpm = existsSync(join(dir, "package-lock.json"));
  const hasDeno = existsSync(join(dir, "deno.json")) ||
    existsSync(join(dir, "deno.jsonc"));
  const hasCargo = existsSync(join(dir, "Cargo.toml"));
  const hasPyproject = existsSync(join(dir, "pyproject.toml")) ||
    existsSync(join(dir, "requirements.txt"));

  let pkgType: string | undefined;
  if (existsSync(pkgPath)) {
    try {
      const pkg = (readJsonFile<any>(pkgPath) ?? {});
      pkgType = pkg.type;
      if (pkgType) notes.push(`package.json type=${pkgType}`);
    } catch {
      /* ignore */
    }
  }

  if (hasDeno) return { name: "Deno", notes: [...notes, "deno.json present"] };
  if (hasBunLock) {
    notes.push(
      existsSync(join(dir, "bun.lock"))
        ? "bun.lock present"
        : "bun.lockb present",
    );
    return { name: "Bun", notes };
  }
  if (existsSync(pkgPath)) {
    if (hasPnpm) notes.push("pnpm-lock.yaml present");
    else if (hasYarn) notes.push("yarn.lock present");
    else if (hasNpm) notes.push("package-lock.json present");
    return { name: "Node", notes };
  }
  if (hasCargo) return { name: "Rust", notes: ["Cargo.toml present"] };
  if (hasPyproject) return { name: "Python", notes: ["pyproject/requirements present"] };
  return { name: "Unknown", notes };
}

/**
 * Branch, upstream and ahead/behind come from the `## ` header of one
 * `git status --porcelain=v1 -b` run, which replaces four separate git
 * processes (is-inside-work-tree, branch, upstream, rev-list). Each spawn is
 * ~12 ms, and this runs at every session start.
 */
export function parseStatusHeader(header: string): {
  branch?: string;
  upstream?: string;
  ahead?: number;
  behind?: number;
} {
  const line = header.replace(/^## /, "");
  if (line.startsWith("No commits yet on ") || line.startsWith("Initial commit on ")) {
    return { branch: line.replace(/^(No commits yet|Initial commit) on /, "") || undefined };
  }
  if (line.startsWith("HEAD (no branch)")) return { branch: "HEAD" };
  const bracket = line.match(/ \[([^\]]*)\]$/);
  const refs = bracket ? line.slice(0, bracket.index) : line;
  const sep = refs.indexOf("...");
  const branch = (sep === -1 ? refs : refs.slice(0, sep)) || undefined;
  if (sep === -1) return { branch };
  const upstream = refs.slice(sep + 3);
  // `[gone]`: the configured upstream no longer exists, so there is none to report.
  if (bracket?.[1] === "gone") return { branch };
  const count = (word: string) => Number(bracket?.[1]?.match(new RegExp(`${word} (\\d+)`))?.[1] ?? 0);
  return { branch, upstream, ahead: count("ahead"), behind: count("behind") };
}

/**
 * The commit id HEAD points at, read from the `.git` files without starting
 * git. Handles a plain checkout and a linked worktree (`.git` file, `commondir`),
 * loose and packed refs. Returns null for anything else (a subdirectory of the
 * repo, a malformed HEAD), and the caller then asks git.
 */
export function readHeadSha(dir: string): string | null {
  const isSha = (t: string) => /^[0-9a-f]{40}([0-9a-f]{24})?$/.test(t);
  const read = (p: string): string | null => {
    try {
      return readFileSync(p, "utf-8").trim();
    } catch {
      return null;
    }
  };
  let gitDir = join(dir, ".git");
  const pointer = read(gitDir);
  if (pointer !== null) {
    // A linked worktree: `.git` is a file naming its private git dir.
    if (!pointer.startsWith("gitdir: ")) return null;
    gitDir = resolve(dir, pointer.slice("gitdir: ".length));
  }
  const head = read(join(gitDir, "HEAD"));
  if (head === null) return null;
  if (isSha(head)) return head;
  if (!head.startsWith("ref: ")) return null;
  const ref = head.slice("ref: ".length);
  if (!ref.startsWith("refs/") || ref.split("/").includes("..")) return null;
  const common = read(join(gitDir, "commondir"));
  const commonDir = common ? resolve(gitDir, common) : gitDir;
  for (const base of new Set([gitDir, commonDir])) {
    const loose = read(join(base, ref));
    if (loose !== null) return isSha(loose) ? loose : null;
  }
  const packed = read(join(commonDir, "packed-refs"));
  for (const line of packed?.split("\n") ?? []) {
    if (line.endsWith(` ${ref}`) && isSha(line.slice(0, line.indexOf(" ")))) return line.slice(0, line.indexOf(" "));
  }
  return null;
}

/**
 * `known` is the git info of an earlier scan. When HEAD still starts with its
 * `lastSha`, the commit (and so its subject) is the same one, and the second
 * git process (`git log -1`, about 10 ms) is skipped.
 */
export async function detectGit(dir: string, known?: GitInfo): Promise<GitInfo> {
  const head = known?.lastSha && known.lastSubject !== undefined ? readHeadSha(dir) : null;
  const reuse = Boolean(head && known?.lastSha && head.startsWith(known.lastSha));
  // status and log run side by side (about 40 ms each on a busy machine).
  const [status, last] = await Promise.all([
    gitOut(dir, ["status", "--porcelain=v1", "-b"]),
    reuse ? null : gitOut(dir, ["log", "-1", "--pretty=%h%x00%s"]),
  ]);
  // Not a repo, or a bare repo with no work tree: status refuses to run.
  if (status === null) return { isRepo: false };
  const lines = status.split("\n");
  const uncommitted = lines.slice(1).filter((l) => l.trim().length > 0).length;
  const { branch, upstream, ahead, behind } = parseStatusHeader(lines[0] ?? "");
  let lastSha: string | undefined;
  let lastSubject: string | undefined;
  if (reuse) {
    lastSha = known!.lastSha;
    lastSubject = known!.lastSubject;
  } else if (last !== null) {
    const [sha, subj] = last.trim().split("\0");
    lastSha = sha;
    lastSubject = subj;
  }
  return {
    isRepo: true,
    branch,
    uncommitted,
    ahead,
    behind,
    upstream,
    lastSha,
    lastSubject,
  };
}

// ---------- cache ----------

export function cacheDir(home: string = homedir()): string {
  return join(home, ".ashlr", "baselines");
}

export function cachePathFor(dir: string, home: string = homedir()): string {
  const h = sha256Hex(resolve(dir));
  return join(cacheDir(home), `${h}.json`);
}

interface CacheCheck {
  baseline?: Baseline;
  cachedAt?: number;
  ageMs?: number;
  fresh: boolean;
}

export function readCache(path: string): CacheCheck {
  if (!existsSync(path)) return { fresh: false };
  try {
    const raw = JSON.parse(readFileSync(path, "utf-8")) as Baseline & {
      _cachedAt?: number;
    };
    const cachedAt = raw._cachedAt ?? new Date(raw.generatedAt).getTime();
    const ageMs = Date.now() - cachedAt;
    return { baseline: raw, cachedAt, ageMs, fresh: ageMs <= CACHE_TTL_MS };
  } catch {
    return { fresh: false };
  }
}

export function writeCache(path: string, baseline: Baseline): void {
  try {
    mkdirSync(dirname(path), { recursive: true });
    const withMeta = { ...baseline, _cachedAt: Date.now() };
    writeFileSync(path, JSON.stringify(withMeta));
  } catch {
    /* ignore */
    return;
  }
  pruneStaleCaches(dirname(path), path);
}

/** Cache files unused for this long are dead: the TTL is 1 day and a repo not scanned in a week is gone. */
export const PRUNE_AFTER_MS = 7 * 24 * 60 * 60 * 1000;
const PRUNE_INTERVAL_MS = 60 * 60 * 1000;
const PRUNE_BATCH = 250;
const PRUNE_MARKER = ".pruned";

/**
 * Delete cache files older than PRUNE_AFTER_MS. Nothing else ever reaped
 * ~/.ashlr/baselines: fleet worktrees are one cache entry each, and a real
 * home held 17,336 files (68 MB), 17,328 of them stale, which also made every
 * `ls` or backup of ~/.ashlr crawl. Throttled to once an hour via a marker
 * file, and capped at PRUNE_BATCH stats per pass so a huge backlog drains over
 * several writes instead of stalling one SessionStart.
 */
export function pruneStaleCaches(dir: string, keep?: string, now: number = Date.now()): number {
  try {
    const marker = join(dir, PRUNE_MARKER);
    try {
      if (now - statSync(marker).mtimeMs < PRUNE_INTERVAL_MS) return 0;
    } catch {
      /* no marker yet */
    }
    const names = readdirSync(dir).filter((n) => n.endsWith(".json"));
    let removed = 0;
    let looked = 0;
    for (const n of names) {
      if (looked >= PRUNE_BATCH) break;
      const p = join(dir, n);
      if (p === keep) continue;
      looked++;
      try {
        if (now - statSync(p).mtimeMs > PRUNE_AFTER_MS) {
          unlinkSync(p);
          removed++;
        }
      } catch {
        /* raced with another scan; fine */
      }
    }
    // Backlog left: skip the marker so the next write continues the drain.
    if (looked < PRUNE_BATCH) {
      const t = new Date(now);
      try {
        utimesSync(marker, t, t);
      } catch {
        writeFileSync(marker, "");
      }
    }
    return removed;
  } catch {
    return 0;
  }
}

/**
 * Paths whose mtime decides whether a cached baseline is still valid. The
 * probe at cache-read time and `newestMtime()` at cache-write time must watch
 * the same set: `newestMtime()` only samples the first 500 files, so without
 * folding these in, any repo over 500 files whose `package.json` or `hooks/`
 * was touched after those early files re-scanned on every call, because the
 * probe always saw a path newer than the recorded maximum.
 */
const MTIME_PROBES = [
  "package.json",
  "Cargo.toml",
  "pyproject.toml",
  "src",
  "hooks",
  "scripts",
  ".ashlrcode/genome",
];

export function newestMtime(dir: string, files: string[]): number {
  let max = 0;
  // Sample at most 500 files for mtime to keep cheap.
  const sample = files.length > 500 ? files.slice(0, 500) : files;
  for (const rel of sample) {
    const s = safeStat(join(dir, rel));
    if (s && s.mtimeMs > max) max = s.mtimeMs;
  }
  for (const rel of MTIME_PROBES) {
    const s = safeStat(join(dir, rel));
    if (s && s.mtimeMs > max) max = s.mtimeMs;
  }
  return max;
}

// ---------- main scan ----------

export interface ScanOpts {
  dir?: string;
  noCache?: boolean;
  home?: string;
  cap?: number;
}

export async function scan(opts: ScanOpts = {}): Promise<Baseline> {
  const start = Date.now();
  const dir = resolve(opts.dir ?? process.cwd());
  const home = opts.home ?? homedir();
  const cap = opts.cap ?? FILE_CAP;
  const cachePath = cachePathFor(dir, home);

  // Cache check: read cache, then verify newest mtime hasn't moved.
  if (!opts.noCache) {
    const c = readCache(cachePath);
    if (c.fresh && c.baseline) {
      // Cheap mtime probe: if any of the cached "tracked" files has changed
      // beyond the cached newestMtime, invalidate.
      const probe = quickNewestMtimeProbe(dir, c.baseline.newestMtime);
      if (!probe.invalidated) {
        return {
          ...c.baseline,
          // Branch, dirty count and last commit move without touching any
          // probed path, so a day-old cache must not report them.
          git: await detectGit(dir, c.baseline.git),
          genome: detectGenome(dir),
          cache: { cached: true, ageMs: c.ageMs },
        };
      }
    }
  }

  // git status/log do not need the file list, so they start first and run
  // while ls-files and the largest-file reads are in flight.
  const gitPending = detectGit(dir);
  const { files, truncated, viaGit } = await listFilesAsync(dir, cap);
  const largestPending = findLargestSourceFiles(dir, files, 3);
  const ext = tallyExtensions(files, 6);
  const filesSet = new Set(files);
  const entryPoints = detectEntryPoints(dir, filesSet);
  const tests = detectTests(files, dir);
  const genome = detectGenome(dir);
  const runtime = detectRuntime(dir);
  const [largestFiles, git] = await Promise.all([largestPending, gitPending]);
  if (viaGit) runtime.notes.push("walk: git ls-files");
  else runtime.notes.push("walk: readdir");

  const newest = newestMtime(dir, files);

  const baseline: Baseline = {
    generatedAt: new Date().toISOString(),
    durationMs: Date.now() - start,
    dir,
    fileCount: files.length,
    truncated,
    extensions: ext.all,
    topExtensions: ext.top,
    otherCount: ext.other,
    entryPoints,
    largestFiles,
    tests,
    genome,
    git,
    runtime,
    newestMtime: newest,
    cache: { cached: false },
  };

  if (!opts.noCache) writeCache(cachePath, baseline);
  return baseline;
}

function quickNewestMtimeProbe(
  dir: string,
  cachedNewest: number,
): { invalidated: boolean } {
  for (const p of MTIME_PROBES) {
    const s = safeStat(join(dir, p));
    if (s && s.mtimeMs > cachedNewest + 1) {
      return { invalidated: true };
    }
  }
  return { invalidated: false };
}

// ---------- formatting ----------

export function formatBaseline(b: Baseline): string {
  const ts = b.generatedAt.replace("T", " ").replace(/\.\d+Z$/, "");
  const dur = (b.durationMs / 1000).toFixed(3);
  const cacheTag = b.cache.cached
    ? ` · cached ${Math.round((b.cache.ageMs ?? 0) / 1000)}s ago`
    : "";
  const lines: string[] = [];
  lines.push(`[ashlr baseline · ${ts} · ${dur}s${cacheTag}]`);

  // project line
  const extPart = b.topExtensions.map((e) => `${e.ext} ${fmtInt(e.count)}`).join(
    " · ",
  );
  const otherPart = b.otherCount > 0 ? ` · other ${fmtInt(b.otherCount)}` : "";
  const truncTag = b.truncated ? ` (truncated at ${fmtInt(b.fileCount)})` : "";
  lines.push(
    `project: ${fmtInt(b.fileCount)} files${truncTag}${
      extPart ? " · " + extPart : ""
    }${otherPart}`,
  );

  // entry
  if (b.entryPoints.length > 0) {
    lines.push(`entry:   ${b.entryPoints.slice(0, 3).join(" · ")}`);
  } else {
    lines.push(`entry:   (none detected)`);
  }

  // tests
  if (b.tests.count > 0) {
    const fw = b.tests.framework ? ` (${b.tests.framework})` : "";
    const where = b.tests.locations.length > 0
      ? ` under ${b.tests.locations.join(", ")}`
      : "";
    lines.push(`tests:   ${fmtInt(b.tests.count)} files${where}${fw}`);
  } else {
    lines.push(`tests:   none detected`);
  }

  // largest
  if (b.largestFiles.length > 0) {
    const lf = b.largestFiles
      .map((f) => `${f.path} ${fmtInt(f.loc)}`)
      .join(" · ");
    lines.push(`largest: ${lf}`);
  }

  // genome
  if (b.genome.present) {
    lines.push(`genome:  .ashlrcode/genome/ · ${b.genome.sections} sections`);
  } else {
    lines.push(`genome:  not present`);
  }

  // runtime
  lines.push(
    `runtime: ${b.runtime.name}${
      b.runtime.notes.length > 0 ? " · " + b.runtime.notes.join(" · ") : ""
    }`,
  );

  // git
  if (b.git.isRepo) {
    const parts: string[] = [b.git.branch ?? "(detached)"];
    if (typeof b.git.ahead === "number" && b.git.ahead > 0 && b.git.upstream) {
      parts.push(`${b.git.ahead} ahead of ${b.git.upstream}`);
    }
    if (typeof b.git.behind === "number" && b.git.behind > 0 && b.git.upstream) {
      parts.push(`${b.git.behind} behind ${b.git.upstream}`);
    }
    if (typeof b.git.uncommitted === "number" && b.git.uncommitted > 0) {
      parts.push(`${b.git.uncommitted} uncommitted`);
    }
    if (b.git.lastSha) {
      parts.push(`last: '${b.git.lastSubject ?? ""}' (${b.git.lastSha})`);
    }
    lines.push(`git:     ${parts.join(" · ")}`);
  } else {
    lines.push(`git:     not a repo`);
  }

  return lines.join("\n");
}

// ---------- CLI ----------

function parseArgs(argv: string[]): { dir?: string; json: boolean; noCache: boolean } {
  let dir: string | undefined;
  let json = false;
  let noCache = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--dir" && argv[i + 1]) {
      dir = argv[++i];
    } else if (a === "--json") {
      json = true;
    } else if (a === "--no-cache") {
      noCache = true;
    }
  }
  return { dir, json, noCache };
}

async function main(): Promise<void> {
  const { dir, json, noCache } = parseArgs(process.argv.slice(2));
  let baseline: Baseline;
  try {
    baseline = await scan({ dir, noCache });
  } catch (err) {
    if (json) {
      process.stdout.write(
        JSON.stringify({ error: formatError(err, false, "ashlr baseline").trimEnd(), fileCount: 0 }) + "\n",
      );
    } else {
      process.stdout.write(`[ashlr baseline · ${formatError(err, debugEnabled(), "ashlr baseline").trimEnd()}]\n`);
    }
    return;
  }
  if (json) {
    process.stdout.write(JSON.stringify(baseline) + "\n");
  } else {
    process.stdout.write(formatBaseline(baseline) + "\n");
  }
}

if (import.meta.main) {
  try {
    await main();
  } catch (err) {
    process.stderr.write(formatError(err, debugEnabled(), "ashlr baseline-scan"));
    process.exit(1);
  }
}
