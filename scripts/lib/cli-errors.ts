/**
 * User-facing CLI errors: what happened, why, and the exact command to fix it.
 * Stack traces stay behind --debug (or ASHLR_DEBUG=1).
 */

export interface CliErrorParts {
  what: string;
  why?: string;
  fix: string;
}

export function formatCliError({ what, why, fix }: CliErrorParts): string {
  return `ashlr-plugin: ${what}\n` + (why ? `  why: ${why}\n` : "") + `  fix: ${fix}\n`;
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
export function formatUnexpected(err: unknown, debug: boolean): string {
  const msg = err instanceof Error ? err.message : String(err);
  const first = msg.split("\n")[0] ?? msg;
  let out = formatCliError({
    what: `unexpected error: ${first}`,
    why: "this is a bug or a broken install, not something you did wrong",
    fix: "run `ashlr-plugin doctor`; if it persists, rerun with --debug and include the output in an issue at https://github.com/ashlrai/ashlr-plugin/issues",
  });
  if (debug && err instanceof Error && err.stack) out += `${err.stack}\n`;
  return out;
}
