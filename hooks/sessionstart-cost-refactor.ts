#!/usr/bin/env bun
/**
 * sessionstart-cost-refactor.ts — SessionStart hook for the ashlr-cost-refactor skill.
 *
 * Injects the ashlr-cost-refactor ruleset as additionalContext when
 * ~/.ashlr/cost-refactor.json { "enabled": true } (or project-level .ashlr/cost-refactor.json).
 *
 * Contract: never throws, always exits 0.
 */

import { isSkillEnabled, sessionStartOutput, type SkillLookupOpts } from "./_skill-config";

const SKILL_KEY = "cost-refactor";

const RULESET = `[ashlr-cost-refactor] Token-efficient refactoring discipline active.
1. Diff first: run ashlr__diff or ashlr__diff_semantic before editing anything.
2. Use ashlr__edit_structural for symbol/file renames (finds all refs in one pass).
3. Find all refs with ashlr__grep, then apply all changes to each file in a single ashlr__multi_edit call.
4. No re-reads between edits in a sequence — ashlr__edit/multi_edit diffs confirm each change.
5. Verify with ashlr__bash (typecheck/tests), not Read.
6. One ashlr__genome_propose at the end summarizing the full refactor.`;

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
