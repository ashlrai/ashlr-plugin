#!/usr/bin/env bun
/**
 * sessionstart-search.ts — SessionStart hook for the ashlr-search skill.
 *
 * Injects the ashlr-search ruleset as additionalContext when
 * ~/.ashlr/search.json { "enabled": true } (or project-level .ashlr/search.json).
 *
 * Contract: never throws, always exits 0.
 */

import { isSkillEnabled, sessionStartOutput, type SkillLookupOpts } from "./_skill-config";

const SKILL_KEY = "search";

const RULESET = `[ashlr-search] Genome-aware search habits active.
1. Run ashlr__orient once per task before any grep or glob.
2. Use ashlr__grep instead of native Grep — genome-aware, 70–90% lower token cost.
3. Use ashlr__glob instead of native Glob.
4. Compose multi-term queries with | alternation (one call beats three).
5. Trust genome section summaries — do NOT open the referenced file unless you need exact line content for an edit.
6. Do not re-search patterns already in context.`;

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
