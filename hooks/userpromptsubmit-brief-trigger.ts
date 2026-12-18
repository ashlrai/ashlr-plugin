#!/usr/bin/env bun
/**
 * userpromptsubmit-brief-trigger.ts — UserPromptSubmit hook that watches for
 * natural-language activation phrases and toggles ashlr-brief in response.
 *
 * Activation phrases (case-insensitive, matches anywhere in prompt):
 *   "be brief", "be terse", "less tokens", "fewer tokens", "tldr",
 *   "/brief on", "/ashlr-brief on", "brief mode on"
 * Explicit level: "brief = concise", "brief on lite", "/ashlr-brief on concise".
 *
 * A plain "brief on X" or "brief standard" does NOT toggle: this hook runs on
 * every prompt and writes a persistent setting, so ordinary requests such as
 * "give me a brief on the auth flow" or "write a brief standard operating
 * procedure" must not switch the user into brief mode.
 *
 * Deactivation phrases (checked first, so they win over activation):
 *   "stop being brief", "don't be brief", "normal mode", "verbose mode",
 *   "brief off", "brief mode off", "/brief off"
 *
 * Updates ~/.ashlr/brief.json and emits a status nudge in additionalContext
 * so the user sees confirmation of the toggle.
 *
 * Hook contract (UserPromptSubmit):
 *   stdin  → { prompt: string, ... }
 *   stdout → { hookSpecificOutput: { hookEventName: "UserPromptSubmit",
 *                                    additionalContext?: string } }
 *
 * Design:
 *   - Never blocks (always exits 0).
 *   - Best-effort stdin parse — falls through silently on any error.
 *   - Writes only when the toggle actually changes state.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { readStdin } from "./pretooluse-common";
import { home } from "../servers/_home.ts";
import { ashlrDir } from "../servers/_ashlr-config.ts";
import { noteHookError } from "./_hook-errors";

interface HookOutput {
  hookSpecificOutput: {
    hookEventName: "UserPromptSubmit";
    additionalContext?: string;
  };
}

interface BriefConfig {
  level?: "off" | "lite" | "standard" | "concise";
  source?: "user" | "project";
  setAt?: string;
}

const ON_PATTERNS: Array<{ re: RegExp; level: "lite" | "standard" | "concise" }> = [
  { re: /\bbrief\s+mode\s+on\b/i,     level: "standard" },
  { re: /\bbe\s+brief\b/i,             level: "standard" },
  { re: /\bbe\s+terse\b/i,             level: "standard" },
  { re: /\bless\s+tokens?\b/i,         level: "standard" },
  { re: /\bfewer\s+tokens?\b/i,        level: "standard" },
  { re: /\btl;?dr\b/i,                 level: "concise" },
  { re: /\/(?:ashlr-)?brief\s+on\b/i, level: "standard" },
];

// Checked before ON_PATTERNS, so a negated request ("don't be brief") can
// never fall through to the "be brief" activation phrase.
const OFF_PATTERNS: RegExp[] = [
  /\bstop\s+(?:being\s+)?brief\b/i,
  /\b(?:don'?t|do\s+not)\s+be\s+(?:brief|terse)\b/i,
  /\bnormal\s+mode\b/i,
  /\bverbose\s+mode\b/i,
  // Mirrors the "brief mode on" activation phrase; also covers "/brief off".
  /\bbrief\s+(?:mode\s+)?off\b/i,
];

function briefConfigPath(homeDir: string): string {
  return join(homeDir, ".ashlr", "brief.json");
}

function readConfig(homeDir: string): BriefConfig {
  const path = briefConfigPath(homeDir);
  if (!existsSync(path)) return {};
  try {
    return JSON.parse(readFileSync(path, "utf-8")) as BriefConfig;
  } catch {
    return {};
  }
}

function writeConfig(homeDir: string, cfg: BriefConfig): void {
  const path = briefConfigPath(homeDir);
  mkdirSync(ashlrDir(homeDir), { recursive: true });
  writeFileSync(path, JSON.stringify({ ...cfg, setAt: new Date().toISOString(), source: "user" }, null, 2));
}

/** Returns the new level and a human-readable message, or null when no toggle was triggered. */
export function detectToggle(prompt: string): { level: "off" | "lite" | "standard" | "concise"; reason: string } | null {
  // OFF patterns first (so "stop being brief" beats "be brief")
  for (const re of OFF_PATTERNS) {
    if (re.test(prompt)) {
      return { level: "off", reason: `matched: ${re}` };
    }
  }
  // Explicit level: "brief = LEVEL", "brief on LEVEL", "brief mode on LEVEL",
  // "/brief on LEVEL" or "/ashlr-brief on LEVEL". A bare "brief LEVEL" is not
  // accepted ("a brief standard procedure" is prose, not a command).
  const levelMatch = prompt.match(/(?:\bbrief\s*=\s*|\bbrief\s+(?:mode\s+)?on\s+)(lite|standard|concise)\b/i);
  if (levelMatch && levelMatch[1]) {
    return { level: levelMatch[1].toLowerCase() as "lite" | "standard" | "concise", reason: "explicit level" };
  }
  for (const { re, level } of ON_PATTERNS) {
    if (re.test(prompt)) {
      return { level, reason: `matched: ${re}` };
    }
  }
  return null;
}

async function main(): Promise<void> {
  try {
    const stdin = await readStdin();
    if (!stdin.trim()) {
      process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "UserPromptSubmit" } }));
      return;
    }
    const payload = JSON.parse(stdin) as { prompt?: string };
    const prompt = typeof payload.prompt === "string" ? payload.prompt : "";

    const toggle = detectToggle(prompt);
    if (!toggle) {
      process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "UserPromptSubmit" } }));
      return;
    }

    const h = home();
    const cfg = readConfig(h);
    const previous = cfg.level ?? "off";
    if (previous === toggle.level) {
      // No state change.
      process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "UserPromptSubmit" } }));
      return;
    }

    writeConfig(h, { level: toggle.level });

    const note = toggle.level === "off"
      ? "[ashlr-brief] disabled — full verbosity restored for the next response."
      : `[ashlr-brief] activated at level "${toggle.level}". Code blocks, errors, and destructive-action confirmations remain in full grammar. Toggle off with: stop being brief.`;

    const out: HookOutput = {
      hookSpecificOutput: {
        hookEventName: "UserPromptSubmit",
        additionalContext: note,
      },
    };
    process.stdout.write(JSON.stringify(out));
  } catch {
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "UserPromptSubmit" } }));
  }
}

if (import.meta.main) {
  try {
    await main();
  } catch (e) {
    // Fail open: a crashed hook passes the prompt through untouched.
    noteHookError("userpromptsubmit-brief-trigger", "main", e);
    try {
      process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "UserPromptSubmit" } }));
    } catch {
      /* stdout may already be closed */
    }
  }
}
