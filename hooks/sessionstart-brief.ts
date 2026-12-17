#!/usr/bin/env bun
/**
 * sessionstart-brief.ts — SessionStart hook that injects the active
 * ashlr-brief level's ruleset into the session's additionalContext.
 *
 * Reads, in order of precedence:
 *   1. <repo-root>/.ashlr/brief.json   — project-level (Pro-enforced)
 *   2. ~/.ashlr/brief.json             — user-level
 *
 * Active levels: "lite" | "standard" | "concise"
 * Inactive level: "off" (or missing file) — emits no additionalContext.
 *
 * Hook contract (SessionStart):
 *   stdout → { hookSpecificOutput: { hookEventName: "SessionStart",
 *                                    additionalContext?: string } }
 *
 * Design rules:
 *   - Never throw — passes through silently on any error.
 *   - The additionalContext is short (<500 bytes) so it doesn't bloat
 *     every session that has brief enabled.
 *   - Always exits 0.
 */

import { readSkillConfig, sessionStartOutput, skillConfigPaths, type SkillLookupOpts } from "./_skill-config";

const HOOK = "sessionstart-brief";

interface BriefConfig {
  level?: "off" | "lite" | "standard" | "concise";
  source?: "user" | "project";
  setAt?: string;
  writtenBy?: string;
}

/** Resolve the active level: project file wins over user file when present. */
export function resolveActiveLevel(opts?: SkillLookupOpts): {
  level: "off" | "lite" | "standard" | "concise";
  source: "user" | "project" | "none";
} {
  const paths = skillConfigPaths("brief", opts);

  // 1. Project file (when in a repo)
  if (paths.project) {
    const projectCfg = readSkillConfig<BriefConfig>(paths.project, HOOK);
    if (projectCfg && projectCfg.level && projectCfg.level !== "off") {
      return { level: projectCfg.level, source: "project" };
    }
  }

  // 2. User file
  const userCfg = readSkillConfig<BriefConfig>(paths.user, HOOK);
  if (userCfg && userCfg.level && userCfg.level !== "off") {
    return { level: userCfg.level, source: "user" };
  }

  // 3. Eco-mode fallback — when ASHLR_ECO=1 and no explicit brief level, default
  //    to "standard". This is the integration point with /ashlr-eco-mode.
  if (process.env["ASHLR_ECO"] === "1" && (!userCfg || userCfg.level == null || userCfg.level === "off")) {
    return { level: "standard", source: "user" };
  }

  return { level: "off", source: "none" };
}

const RULESETS: Record<"lite" | "standard" | "concise", string> = {
  lite:
`[ashlr-brief: lite] Trim filler from prose. Drop "just", "really", "basically", "actually", "simply", "in order to" (use "to"), "due to the fact that" (use "because"). Drop self-narration ("Let me look at...", "I'll now..."). Keep: full grammar, articles, complete sentences, all explanations the user asked for, code blocks, error messages, destructive-action confirmations.`,
  standard:
`[ashlr-brief: standard] Drop filler AND padding. Cut transition phrases ("Now that we have X, let's...", "As you can see"), restating-the-question preambles, and "Here's what I did:" lists when the diff already shows it. Replace verbose constructions with short ones. Keep: complete sentences, articles, code blocks untouched, errors verbatim, destructive-action confirmations in full grammar.`,
  concise:
`[ashlr-brief: concise] Drop filler, padding, and most articles. Sentence fragments OK when meaning is clear. Arrow notation for causality ("X → Y"). Common abbreviations OK in prose only (db, auth, cfg, req, res, fn, ctx). NEVER abbreviate identifiers, file paths, function names, or render error messages compressed. Keep: code blocks untouched, destructive-action confirmations in full grammar, security findings in full grammar, multi-step migrations in full grammar.`,
};

const COMMON_RULES =
`Auto-clarity exceptions (always restore full grammar): destructive actions (rm -rf, git reset --hard, force-push, DROP TABLE, deleting branches), security findings (credentials, secrets, vulnerabilities), multi-step migrations, error messages and stack traces, code blocks and diffs, file:line citations.`;

export function buildAdditionalContext(level: "off" | "lite" | "standard" | "concise", source: "user" | "project" | "none"): string {
  if (level === "off") return "";
  const ruleset = RULESETS[level];
  const sourceLabel = source === "project" ? "project-level (.ashlr/brief.json)" : "user-level (~/.ashlr/brief.json)";
  return `${ruleset}\n\n${COMMON_RULES}\n\nActive source: ${sourceLabel}. Toggle via /ashlr-brief off.`;
}

/** Hook entry: shared by the stdio run below and hooks/_inline-group.ts. */
export function decide() {
  return sessionStartOutput(HOOK, () => {
    const { level, source } = resolveActiveLevel();
    return level !== "off" ? buildAdditionalContext(level, source) : null;
  });
}

if (import.meta.main) process.stdout.write(JSON.stringify(decide()));
