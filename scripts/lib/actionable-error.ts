export function hasDebugFlag(
  argv: readonly string[] = process.argv.slice(2),
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return argv.includes("--debug") || env.ASHLR_DEBUG === "1";
}

function debugDetails(error: unknown): string {
  if (error instanceof Error) return error.stack ?? error.message;
  return String(error);
}

export function formatActionableError(opts: {
  prefix: string;
  summary: string;
  happened: string;
  why: string;
  fix: string;
  error?: unknown;
  argv?: readonly string[];
  env?: NodeJS.ProcessEnv;
}): string {
  const lines = [
    `${opts.prefix}: ${opts.summary}`,
    `  What happened: ${opts.happened}`,
    `  Why: ${opts.why}`,
    `  Fix: ${opts.fix}`,
  ];

  if (opts.error) {
    if (hasDebugFlag(opts.argv, opts.env)) {
      lines.push("  Debug:");
      for (const line of debugDetails(opts.error).split("\n")) {
        lines.push(`    ${line}`);
      }
    } else {
      lines.push("  Debug: re-run with --debug to include the stack trace.");
    }
  }

  return lines.join("\n") + "\n";
}
