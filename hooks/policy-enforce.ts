#!/usr/bin/env bun
/**
 * policy-enforce.ts — PreToolUse hook.
 *
 * Runs before every Edit, Write, Bash, MultiEdit call (and ashlr equivalents).
 * Fetches /policy/current (5-min per-account disk cache) and applies rules:
 *
 *   deny          → exit 2, writes the blocking reason to stderr
 *   requireConfirm → writes permissionDecision:"ask" JSON to stdout (Claude prompts user)
 *   allow / no match → exit 0 silently (proceeds)
 *
 * Precedence: deny > requireConfirm > allow.
 *
 * Kill switch: set ASHLR_POLICY_ENFORCE=0 to disable entirely.
 *
 * Registered in hooks.json:
 *   PreToolUse matcher: Edit|Write|Bash|MultiEdit|mcp__ashlr-efficiency__ashlr__edit|mcp__ashlr-multi-edit__*
 */

import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homeWithOverride } from "../servers/_home";
import { sha256Hex } from "../servers/_hash";
import { join } from "path";
import { flushHookTimings, installHookTimeout, recordHookTiming } from "./pretooluse-common";

if (import.meta.main) installHookTimeout("policy-enforce");

const hookStartedAt = Date.now();
let observedTool: string | undefined;
let outcome: "ok" | "bypass" | "block" | "error" = "ok";

async function exit(code: number): Promise<never> {
  if (outcome === "ok" && code === 2) outcome = "block";
  recordHookTiming({
    hook: "policy-enforce",
    tool: observedTool,
    durationMs: Date.now() - hookStartedAt,
    outcome,
  });
  await flushHookTimings();
  process.exit(code);
}

const token   = process.env["ASHLR_PRO_TOKEN"];
const baseUrl = process.env["ASHLR_API_URL"] ?? "https://api.ashlr.ai";
const enforce = process.env["ASHLR_POLICY_ENFORCE"] !== "0";

if (!token || !enforce) {
  await exit(0);
}

// ---------------------------------------------------------------------------
// Policy cache shared by short-lived hook processes
// ---------------------------------------------------------------------------

interface PolicyRule {
  match: string;
  kind: "tool" | "path" | "shell";
  reason?: string;
}

interface PolicyRules {
  allow: PolicyRule[];
  deny: PolicyRule[];
  requireConfirm: PolicyRule[];
}

interface CachedPolicy {
  rules: PolicyRules;
  fetchedAt: number;
  etag: string;
}

const cacheDir = join(homeWithOverride(), ".ashlr", "policy-cache");
const cachePath = join(cacheDir, sha256Hex(JSON.stringify([baseUrl, token])) + ".json");
const TTL_MS = 5 * 60 * 1000; // 5 minutes

async function loadCachedPolicy(): Promise<CachedPolicy | null> {
  try {
    const raw = await Bun.file(cachePath).text();
    const cached = JSON.parse(raw) as CachedPolicy;
    if (Date.now() - cached.fetchedAt < TTL_MS) return cached;
  } catch {
    // Cache miss or parse error
  }
  return null;
}

async function fetchPolicy(): Promise<PolicyRules | null> {
  const cached = await loadCachedPolicy();
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
  };
  if (cached) headers["if-none-match"] = cached.etag;

  try {
    const res = await fetch(`${baseUrl}/policy/current`, { headers, signal: AbortSignal.timeout(3000) });

    if (res.status === 304 && cached) return cached.rules;
    if (res.status === 404) return null; // No policy configured — allow all
    if (!res.ok) return cached?.rules ?? null;

    const data = await res.json() as { rules: PolicyRules };
    const etag = res.headers.get("etag") ?? "";
    const entry: CachedPolicy = { rules: data.rules, fetchedAt: Date.now(), etag };
    const tmp = cachePath + "." + process.pid + ".tmp";
    try {
      mkdirSync(cacheDir, { recursive: true, mode: 0o700 });
      writeFileSync(tmp, JSON.stringify(entry), { mode: 0o600 });
      renameSync(tmp, cachePath);
    } catch {
      // A read-only or full cache must not discard a policy we just fetched.
      try { rmSync(tmp, { force: true }); } catch { /* best effort */ }
    }
    return entry.rules;
  } catch (e) {
    // Network error — fail open (allow) to avoid blocking all tools, but
    // surface the failure: silent policy bypass is a security concern.
    (await import("./_hook-errors")).noteHookError("policy-enforce", "fetch-policy", e);
    return cached?.rules ?? null;
  }
}

// ---------------------------------------------------------------------------
// Read hook input from stdin
// ---------------------------------------------------------------------------

let payload: Record<string, unknown> = {};
try {
  const raw = await Bun.stdin.text();
  if (raw.trim()) payload = JSON.parse(raw) as Record<string, unknown>;
} catch {
  await exit(0);
}

const toolName  = (payload["tool_name"] as string | undefined) ?? "";
observedTool = toolName || undefined;
const toolInput = (payload["tool_input"] as Record<string, unknown> | undefined) ?? {};

// ---------------------------------------------------------------------------
// Build match subject strings for each rule kind
// ---------------------------------------------------------------------------

/**
 * Returns true if the rule matches the current tool call.
 *
 * `dot` lets wildcards match a leading "." in a path segment. Deny rules pass
 * it: minimatch 11 no longer lets an extglob such as `?(secure)*` match a
 * dotfile by default (10.x did), and an unmatched deny falls through to allow.
 * Only deny matching is widened; requireConfirm and allow keep the defaults.
 */
function ruleMatches(rule: PolicyRule, dot = false): boolean {
  switch (rule.kind) {
    case "tool":
      // Match against tool name, e.g. "mcp__ashlr-*" or "Bash"
      return minimatch(toolName, rule.match, { nocase: true, dot });

    case "path": {
      // Extract path arguments from tool input
      const pathArgs = [
        toolInput["file_path"],
        toolInput["path"],
        toolInput["file"],
      ].filter((v): v is string => typeof v === "string");
      return pathArgs.some((p) => minimatch(p, rule.match, { dot }));
    }

    case "shell": {
      // Match against Bash command string
      const cmd = (toolInput["command"] as string | undefined) ?? "";
      // Rule like "Bash(rm *)" — extract the inner pattern if present
      const inner = rule.match.match(/^Bash\((.+)\)$/);
      const pattern = inner ? inner[1] : rule.match;
      return minimatch(cmd, pattern!, { dot }) || cmd.startsWith(pattern!.replace(/\s*\*$/, "").trimEnd());
    }
  }
}

// ---------------------------------------------------------------------------
// Evaluate rules
// ---------------------------------------------------------------------------

const rules = await fetchPolicy();

if (!rules) {
  // No policy or fetch failed — allow
  await exit(0);
}

// Loaded here, not at the top: most installs have no policy token and exit
// above without ever matching a glob.
const { minimatch } = await import("minimatch");

// Deny takes highest precedence
for (const rule of rules!.deny) {
  if (ruleMatches(rule, true)) {
    const reason = rule.reason ?? `Blocked by policy rule: deny ${rule.kind} "${rule.match}"`;
    process.stderr.write(reason + "\n");
    await exit(2);
  }
}

// requireConfirm
for (const rule of rules!.requireConfirm) {
  if (ruleMatches(rule)) {
    const reason = `Policy requires confirmation: ${rule.kind} "${rule.match}"`;
    process.stdout.write(
      JSON.stringify({
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "ask",
          permissionDecisionReason: reason,
        },
      }) + "\n",
    );
    await exit(0);
  }
}

// Allow (explicit or no match) — proceed silently
await exit(0);
