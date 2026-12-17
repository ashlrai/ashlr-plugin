#!/usr/bin/env bun
/**
 * sessionstart-lean-tools.ts — SessionStart hook for the ashlr-lean-tools skill.
 *
 * Injects the ashlr-lean-tools ruleset as additionalContext when
 * ~/.ashlr/lean-tools.json { "enabled": true } (or project-level .ashlr/lean-tools.json).
 *
 * Contract: never throws, always exits 0.
 */

import { isSkillEnabled, sessionStartOutput, type SkillLookupOpts } from "./_skill-config";

const SKILL_KEY = "lean-tools";

const RULESET = `[ashlr-lean-tools] Highest-impact token-saving habits active.
1. Read-once: do not re-read a file already in context (it hasn't changed).
2. Batch edits: use ashlr__multi_edit for 2+ edits to the same file.
3. Orient before searching: run ashlr__orient once per task before any grep/glob.
4. Skip verification reads: ashlr__edit and ashlr__write return a diff — do not re-read to confirm.
5. Grep-before-read: run ashlr__grep first; open the file only if you need more than what grep returned.
6. Shift to concise output when session spend is high (>5,000 tool-output tokens): file:line citations over quoted blocks, skip preamble.
7. Use ashlr__bash over native Bash for verbose commands (test runners, git log, find).`;

export function isEnabled(opts?: SkillLookupOpts): boolean {
  return isSkillEnabled(SKILL_KEY, opts);
}

export function buildAdditionalContext(): string {
  return RULESET;
}

/** Hook entry: shared by the stdio run below and hooks/_inline-group.ts. */
export function decide() {
  return sessionStartOutput(`sessionstart-${SKILL_KEY}`, () => (isEnabled() ? buildAdditionalContext() : null));
}

if (import.meta.main) process.stdout.write(JSON.stringify(decide()));
