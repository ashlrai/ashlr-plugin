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

/** A CliError renders as written, a refused file write names the file, anything else is unexpected. */
export function formatError(err: unknown, debug: boolean, name?: string): string {
  if (err instanceof CliError) return formatCliError(err.parts, name);
  const { code, path } = (err ?? {}) as { code?: unknown; path?: unknown };
  if ((code === "EACCES" || code === "EPERM" || code === "EROFS") && typeof path === "string") {
    return formatCliError({
      what: `permission denied on ${path}`,
      why: `the operating system refused the read or write (${code})`,
      fix: `check who owns it with: ls -ld "${path}"  then make it writable by you (chmod u+rw) and run this again`,
    }, name);
  }
  return formatUnexpected(err, debug, name);
}

/** Top-level `.catch` for a script entry point: print formatError, then exit. */
export function exitWithError(name: string, exitCode: number): (err: unknown) => never {
  return (err) => {
    process.stderr.write(formatError(err, debugEnabled(), name));
    process.exit(exitCode);
  };
}
