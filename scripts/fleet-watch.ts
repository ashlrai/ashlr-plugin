#!/usr/bin/env bun
/** Usage: bun scripts/fleet-watch.ts [--since v1:DISPATCH:JOBS] [--follow]
 * Emits FleetEvent NDJSON from ~/.ashlr. --since is the fleet_events cursor,
 * exclusive of consumed physical lines. Follow polls each second; Ctrl-C exits.
 */
import { setTimeout as delay } from "node:timers/promises";
import { fleetEvents } from "../servers/fleet-events-server-handlers";
import { formatCliError } from "./lib/cli-errors";

const NAME = "fleet-watch";
const RETRY = "bun scripts/fleet-watch.ts [--since <cursor>] [--follow]";

/** Per-source codes from fleet_events, as what/why/fix. "missing"/"invalid" are tolerated and only reported once. */
const SOURCE_ERRORS: Record<string, { why: string; fix: string }> = {
  missing: { why: "the file does not exist yet, so there is nothing to read from it", fix: "none needed; it is picked up once the fleet writes it" },
  invalid: { why: "the file has lines that are not JSON objects; those lines are skipped", fix: "none needed; inspect the file if events look missing" },
  stale_cursor: { why: "--since points past the end of the file, so it was rotated or truncated after that cursor was issued", fix: `rerun without --since to start from the top: ${RETRY}` },
  too_large: { why: "the file is larger than the read limit", fix: "rotate or truncate it, then rerun" },
  unsafe: { why: "the path is a link or lies outside the fleet folder, so it was not read", fix: "replace it with a regular file inside ~/.ashlr, then rerun" },
  unavailable: { why: "the file could not be read", fix: "check its permissions (ls -l ~/.ashlr), then rerun" },
};

export async function fleetWatch(argv: string[], deps: {
  root?: string;
  signal?: AbortSignal;
  stdout: (line: string) => void | Promise<void>;
  stderr: (line: string) => void;
  wait?: () => Promise<void>;
}): Promise<number> {
  let cursor: string | undefined, follow = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--follow") follow = true;
    else if (argv[i] === "--since" && argv[i + 1] !== undefined && !argv[i + 1]!.startsWith("--")) cursor = argv[++i];
    else {
      deps.stderr(formatCliError({
        what: `cannot use argument "${argv[i]}"${argv[i] === "--since" ? " without a cursor" : ""}`,
        why: "fleet-watch takes only --follow and --since <cursor>, where the cursor looks like v1:DISPATCH:JOBS",
        fix: `${RETRY}   (omit --since to start from the top)`,
      }, NAME));
      return 1;
    }
  }
  const wait = deps.wait ?? (() => delay(1000, undefined, { signal: deps.signal }));
  let previousErrors = "";
  try {
    while (!deps.signal?.aborted) {
      const page = fleetEvents({ cursor }, deps.root);
      cursor = page.cursor;
      const errors = JSON.stringify(page.errors);
      if (errors !== "{}" && errors !== previousErrors) {
        for (const [source, code] of Object.entries(page.errors)) {
          const known = SOURCE_ERRORS[code] ?? SOURCE_ERRORS.unavailable!;
          deps.stderr(formatCliError({ what: `${source} is ${code.replace("_", " ")}`, ...known }, NAME));
        }
      }
      previousErrors = errors;
      for (const event of page.events) {
        if (deps.signal?.aborted) break;
        await deps.stdout(JSON.stringify(event) + "\n");
      }
      // Never silently rewind after rotation/truncation or retry unsafe files.
      if (Object.values(page.errors).some(code => !["missing", "invalid"].includes(code))) return 1;
      if (page.has_more) continue;
      if (!follow) return 0;
      await wait();
    }
  } catch (error) {
    if (!deps.signal?.aborted) {
      deps.stderr(formatCliError(error instanceof Error && error.message === "invalid cursor"
        ? { what: "the --since cursor is not valid", why: "a cursor is the exact text a previous run or ashlr__fleet_events returned (v1:DISPATCH:JOBS)", fix: `rerun without --since to start from the top: ${RETRY}` }
        : { what: "could not write events to the output", why: "the program reading this output closed it or failed", fix: `rerun, or pipe to a reader that stays open: ${RETRY} | cat` }, NAME));
      return 1;
    }
  }
  return 0;
}

if (import.meta.main) {
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  try {
    process.exitCode = await fleetWatch(process.argv.slice(2), {
      signal: controller.signal,
      stdout: line => new Promise<void>((resolve, reject) => {
        process.stdout.write(line, error => error ? reject(error) : resolve());
      }),
      stderr: line => { process.stderr.write(line); },
    });
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }
}
