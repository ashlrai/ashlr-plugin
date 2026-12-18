/**
 * _ashlr-config.ts — the one reader/writer of `~/.ashlr/config.json` plus the
 * `ashlrDir()` / `ashlrConfigPath()` path joins, shared by servers, hooks and
 * scripts.
 *
 * `home` is a required argument on purpose: callers keep their own home-dir
 * convention (`homedir()`, `_home.home()`, `user-home.userHome()`) so
 * migrating here changes no behavior.
 */

import { mkdirSync, writeFileSync } from "fs";
import { isPlainObject, readJsonFile } from "./_json-file";
import { join } from "path";

/** `join(home, ".ashlr")` — the plugin's per-user state directory. */
export function ashlrDir(home: string): string {
  return join(home, ".ashlr");
}

/** Path to `~/.ashlr/pro-token`. */
export function proTokenPath(home: string): string {
  return join(ashlrDir(home), "pro-token");
}

/** Path to `~/.ashlr/config.json`. */
export function ashlrConfigPath(home: string): string {
  return join(home, ".ashlr", "config.json");
}

/** Path to `~/.ashlr/settings.json` — legacy plugin settings (kill switches). */
export function ashlrSettingsPath(home: string): string {
  return join(home, ".ashlr", "settings.json");
}

/** Path to `~/.ashlr/brief.json` — the /ashlr-brief user-level toggle state. */
export function briefConfigPath(home: string): string {
  return join(home, ".ashlr", "brief.json");
}

/** Path to `~/.claude/settings.json` — Claude Code's user settings file. */
export function claudeSettingsPath(home: string): string {
  return join(home, ".claude", "settings.json");
}

/** Read `~/.ashlr/config.json`, returning {} on any error. */
export function readAshlrConfig(home: string): Record<string, unknown> {
  const parsed = readJsonFile(ashlrConfigPath(home));
  return isPlainObject(parsed) ? parsed : {};
}

/** The genome auto-pipeline gate: ASHLR_GENOME_AUTO=0 or { "genomeAuto": false } disables it. */
export function genomeAutoEnabled(home: string): boolean {
  if (process.env.ASHLR_GENOME_AUTO === "0") return false;
  if (readAshlrConfig(home).genomeAuto === false) return false;
  return true;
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
