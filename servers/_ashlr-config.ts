/**
 * _ashlr-config.ts — the one reader/writer of `~/.ashlr/config.json` plus the
 * `ashlrDir()` / `ashlrConfigPath()` path joins, shared by servers, hooks and
 * scripts.
 *
 * `home` is a required argument on purpose: callers keep their own home-dir
 * convention (`homedir()`, `_home.home()`, `user-home.userHome()`) so
 * migrating here changes no behavior.
 */

import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "fs";
import { join } from "path";

/** `join(home, ".ashlr")` — the plugin's per-user state directory. */
export function ashlrDir(home: string): string {
  return join(home, ".ashlr");
}

/** Path to `~/.ashlr/config.json`. */
export function ashlrConfigPath(home: string): string {
  return join(home, ".ashlr", "config.json");
}

/** Path to `~/.ashlr/pro-token`. */
export function proTokenPath(home: string): string {
  return join(ashlrDir(home), "pro-token");
}

/** Path to `~/.ashlr/pro-token-cache.json`. */
export function proTokenCachePath(home: string): string {
  return join(ashlrDir(home), "pro-token-cache.json");
}

/** Path to `~/.ashlr/session-log.jsonl`. */
export function sessionLogPath(home: string): string {
  return join(ashlrDir(home), "session-log.jsonl");
}

/** Path to `~/.ashlr/nudge-events.jsonl`. */
export function nudgeEventsPath(home: string): string {
  return join(ashlrDir(home), "nudge-events.jsonl");
}

/** Path to `~/.ashlr/nudge-session-state.json`. */
export function nudgeSessionStatePath(home: string): string {
  return join(ashlrDir(home), "nudge-session-state.json");
}

/** True when `~/.ashlr/pro-token` exists and is non-empty. Never throws. */
export function hasProToken(home: string): boolean {
  try {
    const st = statSync(proTokenPath(home));
    return st.isFile() && st.size > 0;
  } catch {
    return false;
  }
}

/** Read `~/.ashlr/config.json`, returning {} on any error. */
export function readAshlrConfig(home: string): Record<string, unknown> {
  try {
    const p = ashlrConfigPath(home);
    if (!existsSync(p)) return {};
    const parsed: unknown = JSON.parse(readFileSync(p, "utf-8"));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    /* treat as empty */
  }
  return {};
}

/** Write a partial update into `~/.ashlr/config.json` (merge, not replace). */
export function writeAshlrConfig(patch: Record<string, unknown>, home: string): void {
  try {
    mkdirSync(ashlrDir(home), { recursive: true });
    const merged = { ...readAshlrConfig(home), ...patch };
    writeFileSync(ashlrConfigPath(home), JSON.stringify(merged, null, 2) + "\n");
  } catch {
    /* best-effort */
  }
}
