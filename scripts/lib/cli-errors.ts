/**
 * User-facing CLI errors: what happened, why, and the exact command to fix it.
 * Stack traces stay behind --debug (or ASHLR_DEBUG=1).
 */

export interface CliErrorParts {
  what: string;
  why?: string;
  fix: string;
}

/** Throw this from library code; the entry point's catch renders it with formatError. */
export class CliError extends Error {
  constructor(readonly parts: CliErrorParts) {
    super(parts.what);
    this.name = "CliError";
  }
}

/** Why a cloud stats sync/pull did nothing, and the command that changes that. */
export function statsSkipMessage(reason: string | undefined): string {
  if (reason === "no-pro-token") {
    return "not signed in to a Pro or Team account\n  why: cloud stats need an account token, and none was found\n  fix: run /ashlr-upgrade in Claude Code (or set ASHLR_PRO_TOKEN), then rerun this";
  }
  if (reason === "kill-switch") {
    return "cloud stats upload is switched off\n  why: ASHLR_STATS_UPLOAD=0 is set in this shell\n  fix: unset ASHLR_STATS_UPLOAD (or set it to 1), then rerun this";
  }
  if (reason === "no-delta") {
    return "nothing new to upload\n  why: no stats changed since the last sync\n  fix: none needed; use ashlr tools and it syncs again on its own";
  }
  return `skipped (${reason ?? "unknown"})\n  fix: run \`ashlr-plugin doctor\` to see which check is failing`;
}

/** Why a team-genome cloud sync did nothing, and the command that changes that. */
export function genomeSyncSkipMessage(reason: string | undefined): string {
  const r = reason ?? "unknown";
  if (r === "free-tier") {
    return "team genome sync is off on the free plan\n  why: cloud genome sync needs a Pro or Team account\n  fix: run /ashlr-upgrade in Claude Code, then rerun this";
  }
  if (r === "kill-switch") {
    return "team genome sync is switched off\n  why: ASHLR_CLOUD_GENOME_DISABLE=1 is set in this shell\n  fix: unset ASHLR_CLOUD_GENOME_DISABLE, then rerun this";
  }
  if (r === "no-local-genome") {
    return "this folder has no genome to sync\n  why: no .ashlrcode/genome/ was found in the current directory\n  fix: cd into the project root, or run /ashlr-genome-init to create one";
  }
  if (r === "no-pro-token") {
    return "not signed in to a Pro or Team account\n  why: cloud sync needs an account token, and none was found\n  fix: run /ashlr-upgrade in Claude Code (or set ASHLR_PRO_TOKEN), then rerun this";
  }
  if (r === "no-cloud-genome") {
    return "this repo is not linked to a team genome\n  why: no cloud genome id is recorded for this folder\n  fix: run /ashlr-genome-team-init in this repo, then rerun this";
  }
  if (r === "network-error" || r === "bad-json" || r.startsWith("http-")) {
    return `the cloud did not answer usably (${r})\n  why: the Ashlr API is unreachable or returned an error; nothing was changed locally\n  fix: check your connection and rerun this; if it repeats, run \`ashlr-plugin doctor\``;
  }
  return `skipped (${r})\n  fix: run \`ashlr-plugin doctor\` to see which check is failing`;
}

/** Fix for a plugin install with files missing. */
export const REINSTALL_FIX = "npm install -g ashlr-plugin@latest   (then: ashlr-plugin doctor)";

/** The script could not find the plugin folder it belongs to (doctor, selftest). */
export function pluginRootNotFound(): CliError {
  return new CliError({
    what: "could not locate the ashlr plugin folder",
    why: "no .claude-plugin/plugin.json was found above this script and CLAUDE_PLUGIN_ROOT is unset",
    fix: `set CLAUDE_PLUGIN_ROOT to the folder that holds .claude-plugin/plugin.json and rerun; if that folder is gone: ${REINSTALL_FIX}`,
  });
}

/** A script got a flag it does not know. `script` is the file stem, for example "run-benchmark". */
export function unknownFlag(script: string, flag: string): CliError {
  return new CliError({
    what: `unknown option ${flag}`,
    why: "this script does not accept it, so it stopped before running anything",
    fix: `bun run scripts/${script}.ts --help`,
  });
}

/** A flag that takes a value came last, or was followed by another flag. */
export function missingFlagValue(script: string, flag: string): CliError {
  return new CliError({
    what: `${flag} needs a value`,
    why: "the next argument is missing or is another option",
    fix: `bun run scripts/${script}.ts --help`,
  });
}

/**
 * What a script's command line accepts. `valued` maps each flag that takes a
 * value to its type: "string", "posint", or the list of allowed words.
 */
export interface FlagSpec {
  flags?: readonly string[];
  valued?: Readonly<Record<string, "string" | "posint" | readonly string[]>>;
}

/**
 * The first bad option in `argv`, or undefined. Scripts that used to ignore a
 * typo (`--dryrun`, a missing `--settings` value) acted on defaults, and some
 * of them write config files. Positional arguments are left to the script, and
 * `--debug` (stack traces, see debugEnabled) is accepted everywhere.
 */
export function checkFlags(script: string, argv: readonly string[], spec: FlagSpec): CliError | undefined {
  const bool = spec.flags ?? [];
  const valued = spec.valued ?? {};
  const accepted = [...bool, ...Object.keys(valued).map((f) => `${f} <value>`)].join(", ");
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    const type = Object.hasOwn(valued, a) ? valued[a]! : undefined;
    if (type === undefined) {
      if (!a.startsWith("-") || a === "-" || a === "--debug" || bool.includes(a)) continue;
      return new CliError({
        what: `unknown option ${a}`,
        why: "this command does not accept it, so it stopped before changing anything",
        fix: `rerun without ${a}; accepted options: ${accepted || "none"}`,
      });
    }
    const v = argv[i + 1];
    const example = Array.isArray(type) ? type[0]! : type === "posint" ? "24" : "<value>";
    if (v === undefined || v.startsWith("-")) {
      return new CliError({
        what: `${a} needs a value`,
        why: "the next argument is missing or is another option",
        fix: `bun run scripts/${script}.ts ${a} ${example}`,
      });
    }
    if (type === "posint" && !/^[1-9]\d*$/.test(v)) {
      return new CliError({ what: `${a} must be a whole number above 0 (got "${v}")`, why: "it is a count, so words and decimals have no meaning", fix: `bun run scripts/${script}.ts ${a} ${example}` });
    }
    if (Array.isArray(type) && !type.includes(v)) {
      return new CliError({ what: `${a} must be one of ${type.join(", ")} (got "${v}")`, why: "those are the only values it understands", fix: `bun run scripts/${script}.ts ${a} ${example}` });
    }
    i++;
  }
  return undefined;
}

/** Entry-point guard: print the bad-option message and exit 1 before the script does anything. */
export function guardFlags(name: string, script: string, argv: readonly string[], spec: FlagSpec): void {
  const bad = checkFlags(script, argv, spec);
  if (!bad) return;
  process.stderr.write(formatCliError(bad.parts, name));
  process.exit(1);
}

/** Shared by the team-genome commands: no Pro token on this machine. */
export const notSignedIn = (what: string): CliErrorParts => ({
  what,
  why: "team genome commands need the Pro token that sign-in stores in ~/.ashlr/pro-token",
  fix: "run /ashlr-upgrade to sign in, then run this again",
});

/** Shared by the team-genome commands: /user/me did not return an account. */
export const accountLookupFailed = (status: number): CliErrorParts => ({
  what: `could not look up your Ashlr account (HTTP ${status})`,
  why: status === 401 ? "the stored Pro token has expired or was revoked" : "the Ashlr API is unreachable or returned an error",
  fix: status === 401 ? "run /ashlr-upgrade to sign in again" : "check your connection and retry in a minute",
});

/** A cloud call came back with a non-OK status. `retry` is the command to run again. */
export function apiCallFailed(what: string, status: number, retry: string, detail?: string): CliErrorParts {
  const auth = status === 401 || status === 403;
  return {
    what: `${what} (HTTP ${status}${detail ? `: ${detail}` : ""})`,
    why: auth ? "the stored Pro token was rejected or lacks access to this team" : "the Ashlr API is unreachable or returned an error",
    fix: auth ? `run /ashlr-upgrade to sign in again, then: ${retry}` : `check your connection, then retry: ${retry}`,
  };
}

/** `name` is the program the user ran, for example "ashlr genome-init". */
export function formatCliError({ what, why, fix }: CliErrorParts, name = "ashlr-plugin"): string {
  return `${name}: ${what}\n` + (why ? `  why: ${why}\n` : "") + `  fix: ${fix}\n`;
}

/** Build a reporter that writes `parts` to stderr as `name: what / why / fix`. */
export function reportAs(name: string): (parts: CliErrorParts) => void {
  return (parts) => { process.stderr.write(formatCliError(parts, name)); };
}

/** One line to stdout / stderr. */
export function out(line: string): void { process.stdout.write(line + "\n"); }
export function err(line: string): void { process.stderr.write(line + "\n"); }

export function debugEnabled(argv: readonly string[] = process.argv, env = process.env): boolean {
  return argv.includes("--debug") || env.ASHLR_DEBUG === "1";
}

/** Pick the known command closest to `input` (edit distance <= 2), if any. */
export function suggestCommand(input: string, known: readonly string[]): string | null {
  let best: string | null = null;
  let bestDist = 3;
  for (const k of known) {
    const d = editDistance(input, k);
    if (d < bestDist) {
      best = k;
      bestDist = d;
    }
  }
  return best;
}

/**
 * What to tell someone who typed a Claude Code slash command (`update`,
 * `benchmark`, `genome-init`) as a terminal subcommand. `slashNames` are the
 * shipped command names without the leading "/" (commands/*.md). Returns the
 * fix line, or null when `input` is not a slash command.
 */
export function slashCommandFix(input: string, slashNames: readonly string[]): string | null {
  const bare = input.replace(/^\/?(ashlr-)?/, "");
  if (!bare) return null;
  const exact = slashNames.find((n) => n === `ashlr-${bare}` || n === bare);
  if (exact) return `/${exact} is a slash command: run it inside Claude Code, not in the terminal   (terminal commands: ashlr-plugin help)`;
  const family = slashNames.filter((n) => n.startsWith(`ashlr-${bare}-`));
  if (family.length) return `those are slash commands (${family.map((n) => `/${n}`).join(", ")}): run one inside Claude Code   (terminal commands: ashlr-plugin help)`;
  return null;
}

function editDistance(a: string, b: string): number {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...new Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) dp[0]![j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      dp[i]![j] = Math.min(
        dp[i - 1]![j]! + 1,
        dp[i]![j - 1]! + 1,
        dp[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
  }
  return dp[a.length]![b.length]!;
}

/** Message for an error nothing else caught. Stack only under --debug. */
export function formatUnexpected(err: unknown, debug: boolean, name = "ashlr-plugin"): string {
  const msg = err instanceof Error ? err.message : String(err);
  const first = msg.split("\n")[0] ?? msg;
  let out = formatCliError({
    what: `unexpected error: ${first}`,
    why: "this is a bug or a broken install, not something you did wrong",
    fix: "run /ashlr-doctor (or `ashlr-plugin doctor`); if it persists, rerun with ASHLR_DEBUG=1 and include the output in an issue at https://github.com/ashlrai/ashlr-plugin/issues",
  }, name);
  if (debug && err instanceof Error && err.stack) out += `${err.stack}\n`;
  return out;
}

/**
 * Path-less machine and network failures. The user cannot fix the command's
 * arguments, but can fix the machine. Shared by the CLI (formatError) and the
 * MCP tools (servers/_tool-base.ts describeToolFailure).
 */
const SYSTEM_ERROR_FIXES: Record<string, CliErrorParts> = {
  ENOSPC: {
    what: "the disk is full",
    why: "the operating system has no space left to write this file",
    fix: "free space (check with: df -h), then retry; nothing was partly written that git status does not show",
  },
  EMFILE: {
    what: "too many open files",
    why: "this process hit the operating system's open-file limit",
    fix: "close other busy programs or raise the limit (ulimit -n 4096), then retry",
  },
  ENFILE: {
    what: "too many open files on this machine",
    why: "the operating system's global open-file table is full",
    fix: "close other busy programs, then retry",
  },
  EADDRINUSE: {
    what: "the port is already in use",
    why: "another program (often an earlier copy of this one) is listening on it",
    fix: "find it with: lsof -i :<port>  then stop it, or pick a different port, and retry",
  },
  ECONNREFUSED: {
    what: "the connection was refused",
    why: "nothing is listening at that address and port",
    fix: "start the service (or fix the host and port in the URL), then retry",
  },
  // Bun's fetch reports both a closed port and an unresolvable host this way.
  ConnectionRefused: {
    what: "could not connect to the server",
    why: "this machine is offline, the host name is wrong, or nothing is listening at that address",
    fix: "check your network (ping 1.1.1.1) and the URL or ASHLR_API_URL, then retry",
  },
  FailedToOpenSocket: {
    what: "could not open a network connection",
    why: "this machine is offline, or a firewall or VPN blocked the connection",
    fix: "check your network (ping 1.1.1.1) and VPN, then retry",
  },
  ENOTFOUND: {
    what: "the host name could not be resolved",
    why: "DNS has no record for it, or this machine is offline",
    fix: "check the spelling of the host and your network (ping 1.1.1.1), then retry",
  },
  EAI_AGAIN: {
    what: "the host name could not be resolved right now",
    why: "the DNS lookup timed out, usually a network or VPN hiccup",
    fix: "check your network, then retry",
  },
  ETIMEDOUT: {
    what: "the connection timed out",
    why: "the remote host did not answer in time (offline, firewalled, or slow)",
    fix: "check your network or VPN and retry; for a slow host pass a larger timeout",
  },
  ECONNRESET: {
    what: "the connection was dropped",
    why: "the remote host closed it before replying",
    fix: "retry in a minute; if it keeps happening, check the host's status",
  },
  ConnectionClosed: {
    what: "the connection was dropped",
    why: "the remote host closed it before replying",
    fix: "retry in a minute; if it keeps happening, check the host's status",
  },
  UND_ERR_CONNECT_TIMEOUT: {
    what: "the connection timed out",
    why: "the remote host did not answer in time (offline, firewalled, or slow)",
    fix: "check your network or VPN and retry",
  },
};

/**
 * Filesystem codes the OS reports without a path (Bun's read/write-family
 * errors carry `code` but no `path`). The same condition as a CLI_PATH_FIXES
 * entry, worded so no path is needed. systemFailureParts consults this after
 * SYSTEM_ERROR_FIXES, so pathless caller errors stay "expected" instead of
 * reading as a crash.
 */
const PATHLESS_FS_FIXES: Record<string, CliErrorParts> = {
  ENOENT: {
    what: "a file or folder does not exist",
    why: "no file is at the path this command used (relative paths resolve from the current directory)",
    fix: "check the path exists (ls -la <folder>), then run this again",
  },
  ENOTDIR: {
    what: "a part of the path that should be a folder is a file",
    why: "the operating system could not walk the path",
    fix: "check each part with ls -la, fix the path, and run this again",
  },
  EISDIR: {
    what: "a folder was passed where a file is expected",
    why: "this command reads or writes one file, and the path resolved to a directory",
    fix: "pass a file inside the folder instead (list its contents with: ls <folder>)",
  },
  EEXIST: {
    what: "the target already exists",
    why: "the command will not overwrite it",
    fix: "pick a different name, or move the existing one aside first",
  },
  ENOTEMPTY: {
    what: "the folder is not empty",
    why: "it still has files in it",
    fix: "move or remove what is inside, then retry",
  },
  ELOOP: {
    what: "the path is a symlink loop",
    why: "following its symlinks never reaches a real file",
    fix: "inspect it with ls -l, fix or remove the symlink, then retry",
  },
  ENAMETOOLONG: {
    what: "the path is too long",
    why: "the operating system limits file and folder name lengths",
    fix: "use a shorter path or file name, then retry",
  },
  EXDEV: {
    what: "cannot move a file across file systems",
    why: "a rename only works inside one volume",
    fix: "copy the file to the destination, then remove the original",
  },
  EROFS: {
    what: "the file system is read-only",
    why: "the volume is mounted read-only",
    fix: "write to a folder on a writable volume, or remount this one read-write, then retry",
  },
  EBUSY: {
    what: "a file is in use",
    why: "another program has it open or locked",
    fix: "close the program using it (an editor, a dev server, antivirus), then retry",
  },
  EACCES: {
    what: "permission denied",
    why: "the operating system refused the read or write",
    fix: "check ownership and permissions (ls -l), make the target writable by you (chmod u+rw), and run this again",
  },
  EPERM: {
    what: "operation not permitted",
    why: "the operating system refused the read or write (locked, protected, or owned by another user)",
    fix: "check ownership and permissions (ls -l), fix the owner or permissions, and run this again",
  },
};

/** Install hints for the programs ashlr starts. */
const MISSING_PROGRAM_FIXES: Record<string, string> = {
  rg: "install ripgrep (macOS: brew install ripgrep; Debian/Ubuntu: sudo apt install ripgrep)",
  git: "install git (macOS: xcode-select --install; Debian/Ubuntu: sudo apt install git)",
  gh: "install the GitHub CLI (macOS: brew install gh) and run: gh auth login",
  bun: "install Bun: curl -fsSL https://bun.sh/install | bash",
};

/** The string `code` of an error or of its `cause` (Node's fetch nests it there). */
function errorCode(err: unknown): string | undefined {
  const { code, cause } = (err ?? {}) as { code?: unknown; cause?: unknown };
  if (typeof code === "string") return code;
  const nested = (cause as { code?: unknown } | undefined)?.code;
  return typeof nested === "string" ? nested : undefined;
}

/**
 * A failed program start. Node sets `syscall: "spawn <cmd>"`; Bun.spawn sets
 * only `path` and an "Executable not found" message. Either way `path` is the
 * program, not a file the user named.
 */
export function isSpawnFailure(err: unknown): boolean {
  const { syscall, message } = (err ?? {}) as { syscall?: unknown; message?: unknown };
  if (typeof syscall === "string" && syscall.startsWith("spawn")) return true;
  return typeof message === "string" && message.startsWith("Executable not found");
}

/** what/why/fix for a failure that is the machine's or network's doing, or undefined when it is not one. */
export function systemFailureParts(err: unknown): CliErrorParts | undefined {
  const { path, syscall, name } = (err ?? {}) as { path?: unknown; syscall?: unknown; name?: unknown };
  const code = errorCode(err);
  if (code === "ENOENT" && isSpawnFailure(err)) {
    const program = typeof path === "string" && path ? path : String(syscall ?? "").replace(/^spawn\s*/, "");
    const base = program.split(/[\\/]/).pop() ?? program;
    return {
      what: `could not start ${program}`,
      why: "the program is not installed or not on PATH, or the working directory no longer exists",
      fix: `${MISSING_PROGRAM_FIXES[base] ?? `install ${base} and make sure it is on PATH`}; then retry`,
    };
  }
  if (name === "TimeoutError" || name === "AbortError") {
    return { what: "the operation timed out", why: "it did not finish within its time limit", fix: "retry; for a slow target pass a larger timeout, or narrow the request" };
  }
  if (err instanceof SyntaxError && /JSON/i.test(err.message)) {
    return { what: "received text that is not valid JSON", why: "the file or server response is empty, truncated, or not JSON at all", fix: "open the source and fix or regenerate it, then retry" };
  }
  // A path-carrying fs error is handled by the caller's path table; a pathless
  // one (Bun read/write-family errors) gets the generic form of the same fix.
  return code ? (SYSTEM_ERROR_FIXES[code] ?? PATHLESS_FS_FIXES[code]) : undefined;
}

/** One line for a failed spawn inside tool output: what, why and fix; the raw message when it is not a known failure. */
export function describeSpawnFailure(err: Error): string {
  const parts = systemFailureParts(err);
  return parts ? `${parts.what} (${parts.why}); fix: ${parts.fix}` : err.message;
}

/** Filesystem codes on a named path, with shell fixes for a terminal user. */
const CLI_PATH_FIXES: Record<string, (p: string, code: string) => CliErrorParts> = {
  ENOENT: (p) => ({
    what: `${p} does not exist`,
    why: "no file or folder is at that path (relative paths resolve from the current directory)",
    fix: `check the path with: ls -la "${dirnameOf(p)}"  then fix it, or run \`ashlr-plugin doctor\` if it is an ashlr file`,
  }),
  ENOTDIR: (p) => ({
    what: `${p} is not a valid path`,
    why: "a part of the path that should be a folder is a file",
    fix: `check each part with: ls -la "${dirnameOf(p)}"  then fix the path and run this again`,
  }),
  EISDIR: (p) => ({
    what: `${p} is a folder, not a file`,
    why: "this command reads or writes one file",
    fix: `pass a file inside it instead (list them with: ls "${p}")`,
  }),
  EEXIST: (p) => ({
    what: `${p} already exists`,
    why: "the command will not overwrite it",
    fix: `pick a different name, or move it aside first: mv "${p}" "${p}.bak"`,
  }),
  EBUSY: (p) => ({
    what: `${p} is in use`,
    why: "another program has it open or locked",
    fix: "close the program using it (an editor, a dev server, antivirus), then run this again",
  }),
  EACCES: permissionDenied,
  EPERM: permissionDenied,
  EROFS: permissionDenied,
};

function permissionDenied(p: string, code: string): CliErrorParts {
  return {
    what: `permission denied on ${p}`,
    why: `the operating system refused the read or write (${code})`,
    fix: `check who owns it with: ls -ld "${p}"  then make it writable by you (chmod u+rw) and run this again`,
  };
}

/** Parent folder of a path for a fix line; "." when there is none. */
export function dirnameOf(p: string): string {
  const i = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"));
  return i > 0 ? p.slice(0, i) : ".";
}

/**
 * A CliError renders as written; a filesystem error on a named path, a missing
 * program, a full disk, a dead network or bad JSON gets what/why/fix; anything
 * else is unexpected. Stack traces appear only under --debug.
 */
export function formatError(err: unknown, debug: boolean, name?: string): string {
  if (err instanceof CliError) return formatCliError(err.parts, name);
  const { path } = (err ?? {}) as { path?: unknown };
  const code = errorCode(err);
  const pathFix = code && !isSpawnFailure(err) && typeof path === "string" && path ? CLI_PATH_FIXES[code] : undefined;
  const parts = pathFix ? pathFix(path as string, code!) : systemFailureParts(err);
  if (!parts) return formatUnexpected(err, debug, name);
  const stack = debug && err instanceof Error && err.stack ? `${err.stack}\n` : "";
  return formatCliError(parts, name) + stack;
}

/** Top-level `.catch` for a script entry point: print formatError, then exit. */
export function exitWithError(name: string, exitCode: number): (err: unknown) => never {
  return (err) => {
    process.stderr.write(formatError(err, debugEnabled(), name));
    process.exit(exitCode);
  };
}
