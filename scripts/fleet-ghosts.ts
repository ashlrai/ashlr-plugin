#!/usr/bin/env bun
/** bun scripts/fleet-ghosts.ts RUNS_DIR
 * Read-only JSON report, per lane, of reported-running jobs versus live ones.
 * An immediate non-dot subdirectory of RUNS_DIR is a lane when it contains
 * job artifacts. Unrelated directories such as ~/Library are ignored.
 * Job files directly under RUNS_DIR belong to the "." lane. Inside a lane, <job>.log marks a reported
 * running job, <job>.log.gz its archived log and <job>.base/ its worktree. A
 * job is live when a <job>.pid names a running pid or a process command line
 * references its <lane>/<job>.base worktree. A worktree left behind — <job>.base
 * present, no <job>.log, a <job>.log.gz and no live process — is a ghost. The
 * process table and pid reads only set booleans; unreadable sources degrade to
 * explicit fields, never to mutations.
 */
import { execFileSync } from "node:child_process";
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, win32 } from "node:path";
import { pidAlive } from "../servers/_pid-alive.ts";
import { escapeRegExp } from "../servers/_text-helpers.ts";
import { fleetCli, readFleetText } from "./lib/fleet-common.ts";

const SUFFIXES = [".base", ".log.gz", ".pid", ".log"] as const;
const isDir = (path: string) => { try { return statSync(path).isDirectory(); } catch { return false; } };
// Tiny bound: a pid file is a few digits; refuse links and oversized content.
const readPid = (dir: string, name: string): number | null => {
  try {
    const text = readFleetText(dir, name, 64).trim();
    return /^[1-9]\d{0,9}$/.test(text) ? Number(text) : null;
  } catch { return null; }
};
export function windowsProcessExecutable(osRoot: string): string {
  // Only the OS directory on a local drive is eligible. Never resolve a
  // process-table executable through arbitrary PATH, WSL or profile scripts.
  if (!/^[a-z]:[\\/]windows[\\/]?$/i.test(osRoot)) throw new Error("invalid Windows OS root");
  return win32.join(osRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
}
/** Deliberately small child environment, like companionEnv: no auth/provider state.
 * Native PowerShell needs its OS/module/temp metadata, but never profile startup.
 */
export function windowsProcessEnv(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const root = env.SystemRoot ?? env.SYSTEMROOT ?? "C:/Windows";
  windowsProcessExecutable(root); // Validate before constructing executable/module paths.
  const out: Record<string, string> = {
    SystemRoot: root, SYSTEMROOT: root, WINDIR: root,
    PATH: [win32.join(root, "System32"), win32.join(root, "System32", "WindowsPowerShell", "v1.0")].join(";"),
    PSModulePath: win32.join(root, "System32", "WindowsPowerShell", "v1.0", "Modules"),
    // Documented child-only cache disable: no analysis-cache writes into HOME.
    PSModuleAnalysisCachePath: "NUL", NO_COLOR: "1",
  };
  for (const key of ["HOME", "USERPROFILE", "TEMP", "TMP", "APPDATA", "LOCALAPPDATA", "LANG", "LC_ALL"]) {
    if (env[key] !== undefined) out[key] = env[key]!;
  }
  return out;
}
/** PowerShell initializes AppData/Roaming even with -NoProfile. Keep that
 * OS metadata in a disposable owned profile, never the caller's HOME. No user
 * configuration or credentials are copied; the fixed query only uses stdout.
 */
function withWindowsProcessProfile(base: Record<string, string>, read: (env: Record<string, string>) => string[]): string[] {
  const profile = mkdtempSync(join(tmpdir(), "ashlr-process-metadata-"));
  const identity = lstatSync(profile, { bigint: true });
  if (!identity.isDirectory() || typeof identity.dev !== "bigint" || typeof identity.ino !== "bigint" ||
      identity.ino <= 0n || typeof identity.birthtimeNs !== "bigint" || identity.birthtimeNs <= 0n) throw new Error("metadata profile unavailable");
  try {
    const appData = join(profile, "AppData", "Roaming");
    const localData = join(profile, "AppData", "Local");
    const temp = join(profile, "Temp");
    for (const path of [appData, localData, temp]) mkdirSync(path, { recursive: true, mode: 0o700 });
    return read({ ...base, HOME: profile, USERPROFILE: profile, APPDATA: appData, LOCALAPPDATA: localData, TEMP: temp, TMP: temp });
  } finally {
    // The synchronous child has settled. Refuse a replacement root, including
    // junctions/symlinks, instead of recursively deleting someone else's tree.
    const current = lstatSync(profile, { bigint: true });
    if (!current.isDirectory() || current.dev !== identity.dev || current.ino !== identity.ino ||
        current.birthtimeNs !== identity.birthtimeNs) throw new Error("metadata profile custody changed");
    rmSync(profile, { recursive: true });
  }
}

// The fixed local .NET query avoids CIM cmdlet/module discovery, which can
// exceed the existing five-second bound under a minimal native environment.
const WINDOWS_PROCESS_QUERY = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
[void][System.Reflection.Assembly]::Load('System.Management, Version=4.0.0.0, Culture=neutral, PublicKeyToken=b03f5f7f11d50a3a')
$search = [System.Management.ManagementObjectSearcher]::new('SELECT CommandLine FROM Win32_Process')
try {
  $rows = $search.Get()
  try {
    foreach ($row in $rows) {
      $line = $row.GetPropertyValue('CommandLine')
      if ($null -ne $line) { [Console]::WriteLine([string]$line) }
    }
  } finally { $rows.Dispose() }
} finally { $search.Dispose() }
`;
type ProcessReader = (command: string, args: string[], options: {
  encoding: "utf8"; maxBuffer: number; timeout: number;
  stdio: ["ignore", "pipe", "pipe"]; env?: Record<string, string>;
}) => string;
/** Internal execution seam; the command/query and bounds remain source-owned. */
export function readProcessTable(
  platform: NodeJS.Platform = process.platform,
  run: ProcessReader = (command, args, options) => execFileSync(command, args, options),
  environment: NodeJS.ProcessEnv = process.env,
): string[] {
  const osRoot = environment.SystemRoot ?? environment.SYSTEMROOT ?? "C:/Windows";
  const listers: [string, string[]][] = platform === "win32"
    ? [[windowsProcessExecutable(osRoot), ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand",
        Buffer.from(WINDOWS_PROCESS_QUERY, "utf16le").toString("base64")]]]
    : [["ps", ["-axo", "args="]], ["pgrep", ["-fl", "."]]];
  const collect = (env?: Record<string, string>): string[] => {
    for (const [cmd, args] of listers) {
      try {
        const text = run(cmd, args, {
          encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: 5_000, stdio: ["ignore", "pipe", "pipe"],
          ...(env ? { env } : {}),
        });
        // A healthy Windows table includes this process. Empty output is not
        // evidence that every reported job is dead; retain the unknown verdict.
        if (platform === "win32" && !text.trim()) throw new Error("empty process table");
        return text.split(/\r?\n/);
      } catch { /* next source-owned lister; Windows deliberately has no fallback */ }
    }
    throw new Error("no process lister");
  };
  return platform === "win32" ? withWindowsProcessProfile(windowsProcessEnv(environment), collect) : collect();
}

export function processMentionsJob(line: string, lane: string, name: string, platform: NodeJS.Platform = process.platform): boolean {
  const tail = lane === "." ? `${name}.base` : `${lane}/${name}.base`;
  const escaped = platform === "win32" ? tail.split("/").map(escapeRegExp).join("[\\\\/]") : escapeRegExp(tail);
  const pattern = new RegExp(`(^|[^\\w.\\-])${escaped}(?![\\w\\-])`, platform === "win32" ? "i" : "");
  return pattern.test(line);
}

interface Job { base: boolean; log: boolean; gz: boolean; pid: number | null }
interface GhostLane {
  lane: string; reported: number; live: number; live_unknown: number;
  stalled: string[];   // .log present but no live process found
  ghosts: string[];    // .base worktree, no .log, .log.gz archived, no live process
}
export interface GhostReport {
  schema_version: 1; generatedAt: string; runs: string; live_known: boolean;
  lanes: GhostLane[]; errors: Record<string, string>;
  counts: { lanes: number; reported: number; live: number; live_unknown: number; stalled: number; ghosts: number };
}
export interface GhostDeps { procs?: () => string[]; alive?: (pid: number) => boolean; now?: () => number }

/** Fold one directory entry into the lane's job map. Returns whether it named a job. */
const note = (jobs: Map<string, Job>, dir: string, name: string): boolean => {
  const suffix = SUFFIXES.find(s => name.endsWith(s));
  if (!suffix) return false;
  const stem = name.slice(0, -suffix.length);
  if (!stem) return true;
  const job = jobs.get(stem) ?? { base: false, log: false, gz: false, pid: null };
  jobs.set(stem, job);
  if (suffix === ".base") job.base = isDir(join(dir, name));
  else if (suffix === ".log.gz") job.gz = true;
  else if (suffix === ".pid") job.pid = readPid(dir, name);
  else job.log = true;
  return true;
};

/** One job's liveness verdict inside a lane, as seen by the process checks. */
interface JobVerdict {
  name: string;
  /** A <job>.log marks a reported-running job. */
  reported: boolean;
  /** true with a live pid/worktree match, false when checks say dead, "unknown" without a process table. */
  live: boolean | "unknown";
  /** Abandoned worktree: .base + .log.gz, no .log, no live process. */
  ghost: boolean;
}
export interface RunsScan {
  /** false when no process lister ran; per-job live may then be "unknown". */
  live_known: boolean;
  /** Sorted lane reports; the "." lane carries job files directly under the root. */
  lanes: { lane: string; jobs: JobVerdict[] }[];
  errors: Record<string, string>;
}

/** Shared per-job liveness pass over a runs directory; fleetGhosts reduces it to counts. */
export function scanRunsJobs(runsDir: string, deps: GhostDeps = {}): RunsScan {
  const root = resolve(runsDir);
  const alive = deps.alive ?? pidAlive;
  const errors: Record<string, string> = {};
  let procs: string[] | null = null;
  try { procs = (deps.procs ?? (() => readProcessTable()))(); } catch { errors["processes"] = "unavailable"; }
  // Live when a pid file names a live pid, or a command line mentions the worktree.
  const liveOf = (lane: string, name: string, job: Job): boolean | "unknown" => {
    if (job.pid !== null && alive(job.pid)) return true;
    if (procs === null) return "unknown";
    return procs.some(line => processMentionsJob(line, lane, name));
  };
  const classify = (lane: string, jobs: Map<string, Job>): JobVerdict[] =>
    [...jobs.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([name, job]) => {
      const live = liveOf(lane, name, job);
      return job.log
        ? { name, reported: true, live, ghost: false }
        : { name, reported: false, live, ghost: job.base && job.gz && live === false };
    });
  const lanes = new Map<string, string>(), rootJobs = new Map<string, Job>();
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!note(rootJobs, root, entry.name) && !entry.name.startsWith(".") && isDir(join(root, entry.name))) lanes.set(entry.name, join(root, entry.name));
  }
  const reports: { lane: string; jobs: JobVerdict[] }[] = [];
  for (const lane of [...lanes.keys()].sort((a, b) => a.localeCompare(b))) {
    try {
      const jobs = new Map<string, Job>();
      for (const entry of readdirSync(lanes.get(lane)!, { withFileTypes: true })) note(jobs, lanes.get(lane)!, entry.name);
      if (jobs.size) reports.push({ lane, jobs: classify(lane, jobs) });
    } catch (error) { errors[lane] = (error as NodeJS.ErrnoException).code ?? "unavailable"; }
  }
  if (rootJobs.size) reports.push({ lane: ".", jobs: classify(".", rootJobs) });
  reports.sort((a, b) => a.lane.localeCompare(b.lane));
  return { live_known: procs !== null, lanes: reports, errors };
}

export function fleetGhosts(runsDir: string, deps: GhostDeps = {}): GhostReport {
  const scan = scanRunsJobs(runsDir, deps);
  const reports: GhostLane[] = scan.lanes.map(({ lane, jobs }) => {
    const out: GhostLane = { lane, reported: 0, live: 0, live_unknown: 0, stalled: [], ghosts: [] };
    for (const job of jobs) {
      if (job.reported) {
        out.reported++;
        if (job.live === true) out.live++;
        else if (job.live === "unknown") out.live_unknown++;
        else out.stalled.push(job.name);
      } else if (job.ghost) out.ghosts.push(job.name);
    }
    return out;
  });
  return {
    schema_version: 1,
    generatedAt: new Date((deps.now ?? Date.now)()).toISOString(),
    runs: resolve(runsDir),
    live_known: scan.live_known,
    lanes: reports,
    errors: scan.errors,
    counts: {
      lanes: reports.length,
      reported: reports.reduce((n, r) => n + r.reported, 0),
      live: reports.reduce((n, r) => n + r.live, 0),
      live_unknown: reports.reduce((n, r) => n + r.live_unknown, 0),
      stalled: reports.reduce((n, r) => n + r.stalled.length, 0),
      ghosts: reports.reduce((n, r) => n + r.ghosts.length, 0),
    },
  };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  void fleetCli(() => {
    if (args.length !== 1) throw new Error();
    return fleetGhosts(args[0]!);
  }, failure => {
    const code = (failure as NodeJS.ErrnoException).code;
    return code
      ? `fleet-ghosts: could not read ${args[0]} (${code})\n  why: the runs folder is missing or not readable by this user\n  fix: check it with: ls -ld "${args[0]}"   then: bun scripts/fleet-ghosts.ts ~/.ashlr-runs`
      : "fleet-ghosts: expected exactly one argument, the runs folder\n  why: it scans that folder's job records for processes that outlived their job\n  fix: bun scripts/fleet-ghosts.ts ~/.ashlr-runs";
  });
}
