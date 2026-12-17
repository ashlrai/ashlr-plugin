#!/usr/bin/env bun
/**
 * sessionstart-genome-author.ts — SessionStart hook for the ashlr-genome-author skill.
 *
 * Injects the ashlr-genome-author ruleset as additionalContext when
 * ~/.ashlr/genome-author.json { "enabled": true } (or project-level .ashlr/genome-author.json).
 *
 * Contract: never throws, always exits 0.
 */

import { isSkillEnabled, sessionStartOutput, type SkillLookupOpts } from "./_skill-config";

const SKILL_KEY = "genome-author";

const RULESET = `[ashlr-genome-author] Genome proposal discipline active.
Call ashlr__genome_propose AFTER: new module added, schema change, auth/security change, routing change, or architectural decision.
Summary format: 2–5 sentences, past tense, ending with affected file paths.
Do NOT propose for: routine edits, typo fixes, test updates, mid-refactor (wait until stable), or more than once per logical change.
Use existing manifest section names where possible; introduce new names only for genuinely new architectural concepts.`;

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
