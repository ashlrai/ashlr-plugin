#!/usr/bin/env bun
/**
 * sessionstart-efficient.ts — SessionStart hook for the ashlr-efficient output style.
 *
 * Injects the ashlr-efficient ruleset as additionalContext when
 * ~/.ashlr/efficient.json { "enabled": true } (or project-level .ashlr/efficient.json).
 *
 * When BOTH ashlr-brief and ashlr-efficient are active, emits a merged block
 * noting that both rulesets apply.
 *
 * Contract: never throws, always exits 0.
 */

import { isSkillEnabled, sessionStartOutput, type SkillLookupOpts } from "./_skill-config";
import { resolveActiveLevel } from "./sessionstart-brief";

const SKILL_KEY = "efficient";

const EFFICIENT_RULESET = `[ashlr-efficient] Output structure rules active.
1. Inverted pyramid: lead with the answer, then context/explanation.
2. Inline code for all identifiers, paths, CLI commands, and config keys.
3. Tables for 3+ item comparisons (not bulleted prose lists).
4. No transitional filler: drop "Now that we have X", "As mentioned above", "Moving on to", "Let's now", "With that in mind".
5. file:line citations instead of quoted blocks (quote only when exact text is load-bearing).`;

const COMBINED_RULESET = `[ashlr-brief + ashlr-efficient] Both output-shaping rulesets are active simultaneously.
ashlr-brief: reduces prose volume (drops filler words, padding, restating-the-question preambles).
ashlr-efficient: reshapes structure (answer-first, inline code for identifiers, tables for 3+ comparisons, no transitional filler, file:line citations).
Auto-clarity exceptions (both suspended): destructive actions, security findings, error messages/stack traces, multi-step migrations, code blocks/diffs.`;

export function isEnabled(opts?: SkillLookupOpts): boolean {
  return isSkillEnabled(SKILL_KEY, opts);
}

/** Returns the context string. Detects if ashlr-brief is also active and merges. */
export function buildAdditionalContext(opts?: SkillLookupOpts): string {
  const { level } = resolveActiveLevel(opts);
  const briefActive = level !== "off";
  return briefActive ? COMBINED_RULESET : EFFICIENT_RULESET;
}

/** Hook entry: shared by the stdio run below and hooks/_inline-group.ts. */
export function decide() {
  return sessionStartOutput(`sessionstart-${SKILL_KEY}`, () => (isEnabled() ? buildAdditionalContext() : null));
}

if (import.meta.main) process.stdout.write(JSON.stringify(decide()));
