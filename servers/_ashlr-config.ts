/**
 * _ashlr-config.ts — the one reader/writer of `~/.ashlr/config.json` plus the
 * `ashlrDir()` / `ashlrConfigPath()` path joins, shared by servers, hooks and
 * scripts.
 *
 * `home` is a required argument on purpose: callers keep their own home-dir
 * convention (`homedir()`, `_home.home()`, `user-home.userHome()`) so
 * migrating here changes no behavior.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";

/** `join(home, ".ashlr")` — the plugin's per-user state directory. */
export function ashlrDir(home: string): string {
  return join(home, ".ashlr");
}

/** Path to `~/.ashlr/config.json`. */
export function ashlrConfigPath(home: string): string {
  return join(home, ".ashlr", "config.json");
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
