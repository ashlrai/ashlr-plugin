/**
 * _skill-config.ts — shared plumbing for the SessionStart skill hooks
 * (sessionstart-brief / -search / -lean-tools / -genome-author /
 * -cost-refactor / -efficient).
 *
 * Each skill stores its toggle in `.ashlr/<key>.json`, checked first at the
 * project root and then in `~/.ashlr/`. The hooks differ only in their
 * ruleset text; the config lookup and the hook I/O contract live here.
 *
 * Contract: nothing in this module throws on bad config; parse errors are
 * recorded via noteHookError and treated as "no config".
 */

import { existsSync, readFileSync } from "fs";
import { join } from "path";

import { noteHookError } from "./_hook-errors";
import { home } from "../servers/_home.ts";

export interface SkillLookupOpts {
  homeDir?: string;
  cwd?: string;
}

/** Parse a JSON config file. Missing file → null; malformed → null + hook-error note. */
export function readSkillConfig<T>(path: string, hookName: string): T | null {
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf-8")) as T;
  } catch (e) {
    noteHookError(hookName, `parse:${path}`, e);
    return null;
  }
}

/** Walk up from `start` (max 10 levels) to the nearest dir with .git or package.json. */
export function findRepoRoot(start: string): string | null {
  let cur = start;
  for (let i = 0; i < 10; i++) {
    if (existsSync(join(cur, ".git")) || existsSync(join(cur, "package.json"))) return cur;
    const parent = join(cur, "..");
    if (parent === cur) return null;
    cur = parent;
  }
  return null;
}

/** Project and user config paths for a skill key (`<root>/.ashlr/<key>.json`). */
export function skillConfigPaths(key: string, opts?: SkillLookupOpts): { project: string | null; user: string } {
  const repoRoot = findRepoRoot(opts?.cwd ?? process.cwd());
  return {
    project: repoRoot ? join(repoRoot, ".ashlr", `${key}.json`) : null,
    user: join(opts?.homeDir ?? home(), ".ashlr", `${key}.json`),
  };
}

/**
 * `{ "enabled": true }` toggle. A parseable project-level file wins outright
 * (even when it says false); otherwise the user-level file decides.
 */
export function isSkillEnabled(key: string, opts?: SkillLookupOpts): boolean {
  const hookName = `sessionstart-${key}`;
  const paths = skillConfigPaths(key, opts);
  if (paths.project) {
    const cfg = readSkillConfig<{ enabled?: boolean }>(paths.project, hookName);
    if (cfg !== null) return cfg.enabled === true;
  }
  return readSkillConfig<{ enabled?: boolean }>(paths.user, hookName)?.enabled === true;
}

/**
 * A SessionStart hook's answer: `{ hookSpecificOutput }` with
 * additionalContext when `build()` returns a non-empty string. Any throw is
 * recorded and degrades to a bare pass-through. Never throws.
 */
export function sessionStartOutput(hookName: string, build: () => string | null): SessionStartOutput {
  let ctx: string | null = null;
  try {
    ctx = build();
  } catch (e) {
    noteHookError(hookName, "main", e);
  }
  return { hookSpecificOutput: { hookEventName: "SessionStart", ...(ctx ? { additionalContext: ctx } : {}) } };
}

export interface SessionStartOutput {
  hookSpecificOutput: { hookEventName: "SessionStart"; additionalContext?: string };
}

/**
 * Build the `isEnabled` / `buildAdditionalContext` / `decide` triple shared by
 * the fixed-ruleset SessionStart skill hooks. `key` is the skill's
 * `.ashlr/<key>.json` toggle name.
 */
export function defineRulesetHook(key: string, ruleset: string) {
  const isEnabled = (opts?: SkillLookupOpts): boolean => isSkillEnabled(key, opts);
  const buildAdditionalContext = (): string => ruleset;
  /** Hook entry: shared by the stdio run and hooks/_inline-group.ts. */
  const decide = () => sessionStartOutput(`sessionstart-${key}`, () => (isEnabled() ? buildAdditionalContext() : null));
  return { isEnabled, buildAdditionalContext, decide };
}
