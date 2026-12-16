/**
 * Tool-call failures the caller can act on: what happened, why, and the exact
 * call or command that fixes it. Same three-part shape as the CLI errors.
 *
 * A handler throws `ToolError` for a bad call (missing argument, no match,
 * wrong kind of path). The dispatcher renders it, and plain filesystem errors
 * (ENOENT, EISDIR, EACCES, ...), without calling either one a crash. Anything
 * else is a real crash: it keeps its crash dump, and its stack stays behind
 * ASHLR_DEBUG=1.
 */

import { CliError, formatCliError, type CliErrorParts } from "../scripts/lib/cli-errors.ts";
import { isPathRefusal } from "./_cwd-clamp";

/** Throw from a handler for a failure the caller can fix. `what` is `err.message`. */
export const ToolError = CliError;

const CONTROL = /[\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]/gu;

/** A path safe to echo on one line. */
function shown(path: unknown): string | null {
  return typeof path === "string" && path ? path.replace(CONTROL, "?") : null;
}

/** Parts for a filesystem errno, or null when `err` is not one we explain. */
export function fsErrorParts(err: unknown, fallbackPath?: unknown): CliErrorParts | null {
  const { code, path } = (err ?? {}) as { code?: unknown; path?: unknown };
  const target = shown(path) ?? shown(fallbackPath);
  const at = target ?? "that path";
  switch (code) {
    case "ENOENT":
      return {
        what: `no such file or directory: ${at}`,
        why: "nothing exists at that path (relative paths resolve from the project root)",
        fix: 'find the real path with ashlr__glob { "pattern": "**/<name>" } and retry; to create a new file use ashlr__write',
      };
    case "EISDIR":
      return {
        what: `${at} is a directory, not a file`,
        why: "this tool works on one file at a time",
        fix: `list it with ashlr__ls${target ? ` { "path": ${JSON.stringify(target)} }` : ""} and pass one of its files`,
      };
    case "ENOTDIR":
      return {
        what: `part of ${at} is a file, not a directory`,
        why: "a parent segment of the path is a regular file",
        fix: 'check the path with ashlr__glob { "pattern": "**/<name>" } and retry',
      };
    case "EACCES":
    case "EPERM":
    case "EROFS":
      return {
        what: `permission denied on ${at}`,
        why: `the operating system refused the read or write (${code})`,
        fix: `check who owns it with: ls -ld ${JSON.stringify(at)}  then make it writable by you (chmod u+rw) and retry`,
      };
    case "ENOSPC":
      return {
        what: `no space left on device writing ${at}`,
        why: "the disk is full, so nothing was written",
        fix: "free space (check with: df -h .) and retry",
      };
    default:
      return null;
  }
}

/** The three-part text for handlers that return an error instead of throwing. */
export function toolErrorText(label: string, parts: CliErrorParts): string {
  return formatCliError(parts, label).trimEnd();
}
const render = toolErrorText;

const ERROR_TEXT = /^ashlr__\w+(?: error)?: [^\n]*\n(?:[^\n]*\n)*?  fix: /;

/** True when `text` is a returned three-part tool error, so the dispatcher can set `isError`. */
export function isToolErrorText(text: unknown): boolean {
  return typeof text === "string" && ERROR_TEXT.test(text);
}

/**
 * Text for an expected failure (a ToolError or an explained errno), or null
 * when `err` is a crash. `label` is what the line starts with, usually the
 * tool name. `fallbackPath` names the target when the errno carries no path.
 */
export function expectedToolError(label: string, err: unknown, fallbackPath?: unknown): string | null {
  if (err instanceof CliError) return render(label, err.parts);
  // A thrown path refusal already carries its tool name and fix.
  if (err instanceof Error && isPathRefusal(err.message)) return err.message;
  const parts = fsErrorParts(err, fallbackPath);
  return parts ? render(label, parts) : null;
}

/** Text for a handler crash. The stack shows only under ASHLR_DEBUG=1. */
export function crashedToolError(toolName: string, err: unknown, env: NodeJS.ProcessEnv = process.env): string {
  const msg = err instanceof Error ? err.message : String(err);
  let out = render(`[ashlr:${toolName}] handler crashed`, {
    what: msg,
    why: "this is a bug in ashlr-plugin, not a problem with your call",
    fix: "use the native tool for this call; run /ashlr-report-crash to send the redacted crash dump, or /ashlr-doctor to check the install",
  });
  if (env.ASHLR_DEBUG === "1" && err instanceof Error && err.stack) out += `\n${err.stack}`;
  return out;
}

/** Text for a tools/call naming a tool this server does not have. */
export function unknownToolError(name: string): string {
  return render("ashlr", {
    what: `Unknown tool: ${shown(name) ?? "(none)"}`,
    why: "this server does not register a tool by that name (a typo, or a tool list cached from another plugin version)",
    fix: "call tools/list for the current names (or run: ashlr-plugin tools --json); after a plugin update, restart the host so it reloads the list",
  });
}
