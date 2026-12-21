#!/usr/bin/env bun
/**
 * ashlr-github MCP server.
 *
 * Two read-only tools compress GitHub PR / issue API output so reviewer
 * agents don't burn 10-30K tokens on raw `gh` JSON dumps:
 *
 *   - ashlr__pr     — compact PR header, reviews, unresolved comments, checks
 *   - ashlr__issue  — compact issue header, body, and comment list
 *
 * Four write tools (pr_comment, pr_approve, issue_create, issue_close) post
 * through the same `gh` runner. Every call shells out to `gh` and times out at
 * 15s. Savings are persisted to the shared ~/.ashlr/stats.json.
 *
 * Failures are thrown as CliError (what, why, fix); the dispatch in
 * `_tool-base.ts` prefixes the tool name and logs them as `tool_error`, so a
 * missing gh or a bad PR number is never recorded as a crash. Tool schemas
 * live in `github-server-handlers.ts`.
 */

import { runWithTimeout } from "./_run-with-timeout";

import { snipCompact } from "@ashlr/core-efficiency/compression";
import type { Message } from "@ashlr/core-efficiency";
import { recordSaving as recordSavingCore } from "./_stats";
import { logEvent } from "./_events";
import { summarizeIfLarge, PROMPTS } from "./_summarize";
import { CliError, exitWithError } from "../scripts/lib/cli-errors";

// PR diffs ≥ this size are routed through the LLM summarizer (PROMPTS.diff)
// with a ~2 KB budget. Smaller diffs pass through unchanged. Chosen to catch
// 50+ file PRs (typically 40-200 KB of diff text) without paying the LLM
// roundtrip on small 1-2 file PRs.
const PR_DIFF_LLM_THRESHOLD_BYTES = 16 * 1024;
const PR_DIFF_LLM_BUDGET_BYTES = 2 * 1024;

// Cap on `gh` JSON payloads we'll attempt to parse. Real PR/issue JSON weighs
// in well under this; anything larger is pathological and parsing it would
// burn memory for no useful render.
const MAX_GH_JSON_BYTES = 4 * 1024 * 1024;

function safeParseGhJson<T>(raw: string, kind: string): T {
  if (raw.length > MAX_GH_JSON_BYTES) {
    throw new CliError({
      what: `${kind} payload too large (${raw.length} bytes, cap ${MAX_GH_JSON_BYTES})`,
      why: "gh returned more JSON than ashlr will parse in one call",
      fix: "fetch fewer fields with gh directly, for example: gh pr view <number> --json title,state,body",
    });
  }
  try {
    return JSON.parse(raw) as T;
  } catch {
    throw new CliError({
      what: `malformed ${kind} JSON from gh CLI`,
      why: "gh printed something that is not complete JSON (an interrupted call, or a notice mixed into its output)",
      fix: "retry once; if it repeats, check `gh --version` and update gh (macOS: brew upgrade gh)",
    });
  }
}

type ToolName =
  | "ashlr__pr"
  | "ashlr__issue"
  | "ashlr__pr_comment"
  | "ashlr__pr_approve"
  | "ashlr__issue_create"
  | "ashlr__issue_close";

async function recordSaving(rawChars: number, compactChars: number, tool: ToolName): Promise<void> {
  await recordSavingCore(rawChars, compactChars, tool);
}

// ---------------------------------------------------------------------------
// gh runner
// ---------------------------------------------------------------------------

const GH_TIMEOUT_MS = 15_000;

function ghMissing(): CliError {
  return new CliError({
    what: "gh CLI not found on PATH",
    why: "ashlr's GitHub tools run the GitHub CLI, and it is not installed where this MCP server can see it",
    fix: "install it (macOS: brew install gh · Windows: winget install GitHub.cli · other: https://cli.github.com), run `gh auth login`, then restart the host",
  });
}

/**
 * Turn a failed `gh` call into a what/why/fix error. Only the first stderr
 * line is ever shown, so a token gh might echo cannot leak.
 */
export function ghFailure(args: string[], res: { status?: number | null; stderr?: string; error?: Error }): CliError {
  const stderr = (res.stderr || "").trim();
  const firstLine = stderr.split("\n")[0] ?? "";
  const cmd = `gh ${args.slice(0, 2).join(" ")}`;
  const repoAt = args.indexOf("--repo");
  const repo = repoAt >= 0 ? args[repoAt + 1] : undefined;
  const spawnCode = (res.error as { code?: string } | undefined)?.code;
  if (spawnCode === "ENOENT") return ghMissing();
  if (res.status == null) {
    // No exit status: gh was killed at the timeout, or it never started.
    if (spawnCode && spawnCode !== "ETIMEDOUT") {
      return new CliError({
        what: `could not start gh (${spawnCode})`,
        why: "the operating system refused to run the gh binary found on PATH",
        fix: "check it runs in a terminal with: gh --version   and reinstall gh if it does not",
      });
    }
    return new CliError({
      what: `${cmd} timed out after ${GH_TIMEOUT_MS / 1000}s`,
      why: "GitHub did not answer in time (slow or blocked network, or gh waiting on a prompt)",
      fix: "check the connection with: gh api user   then retry",
    });
  }
  if (/not logged in|authentication required|gh auth login|bad credentials|HTTP 401/i.test(stderr)) {
    return new CliError({
      what: "gh is not signed in to GitHub",
      why: "the GitHub CLI has no valid login for this host",
      fix: "run `gh auth login` in a terminal (or set GH_TOKEN), confirm with `gh auth status`, then retry",
    });
  }
  if (/rate limit/i.test(stderr)) {
    return new CliError({
      what: "GitHub rate limit reached",
      why: firstLine,
      fix: "wait for the reset shown by: gh api rate_limit   then retry",
    });
  }
  if (/could not resolve to|not found|HTTP 404|no pull requests found/i.test(stderr)) {
    const list = `gh ${args[0] === "issue" ? "issue" : "pr"} list${repo ? ` --repo ${repo}` : ""}`;
    return new CliError({
      what: `${cmd} found nothing: ${firstLine}`,
      why: "that number or repo does not exist, or the signed-in gh account cannot see it",
      fix: `list what exists with: ${list}   and check the account with: gh auth status`,
    });
  }
  if (/HTTP 403|not accessible|permission|must have (push|write|admin)/i.test(stderr)) {
    return new CliError({
      what: `${cmd} was refused: ${firstLine}`,
      why: "the signed-in gh account or token lacks permission for this on the repo",
      fix: "check the account with `gh auth status`; add repo scope with: gh auth refresh -s repo",
    });
  }
  return new CliError({
    what: `${cmd} failed: ${firstLine || "exit " + res.status}`,
    why: "the GitHub CLI returned an error ashlr does not recognise",
    fix: "run `gh auth status` to confirm the account and network, then retry",
  });
}

/** Run `gh` with given args. Throws a CliError on non-zero exit, timeout, or a gh that cannot start. */
async function runGh(args: string[], cwd?: string): Promise<string> {
  const res = await runWithTimeout({
    command: "gh",
    args,
    timeoutMs: GH_TIMEOUT_MS,
    cwd,
    // Inherit env so gh picks up GH_TOKEN / credential helpers.
    env: process.env as Record<string, string>,
  });
  if (res.exitCode !== 0) {
    // runWithTimeout reports spawn failures as exitCode -1 with the errno in
    // a "[spawn error: ...]" stderr marker, and kills as timedOut — translate
    // back to the spawnSync-shaped result ghFailure's messages key on.
    const spawnCode = res.timedOut
      ? "ETIMEDOUT"
      : /\[spawn error: [^\]]*?(\w+)\]/.exec(res.stderr)?.[1];
    throw ghFailure(args, {
      status: res.exitCode === -1 ? null : res.exitCode,
      stderr: res.stderr,
      ...(spawnCode
        ? { error: Object.assign(new Error(`spawn gh ${spawnCode}`), { code: spawnCode }) }
        : {}),
    });
  }
  return res.stdout;
}

// ---------------------------------------------------------------------------
// Repo detection
// ---------------------------------------------------------------------------

async function detectRepo(cwd = process.cwd()): Promise<string> {
  // Try `gh repo view` first (works even when remote is a short form).
  try {
    const out = await runGh(["repo", "view", "--json", "nameWithOwner"], cwd);
    const parsed = safeParseGhJson<{ nameWithOwner?: string }>(out, "repo view");
    if (parsed.nameWithOwner) return parsed.nameWithOwner;
  } catch { /* fall through */ }

  // Fallback: parse `git remote get-url origin`.
  const git = await runWithTimeout({
    command: "git",
    args: ["remote", "get-url", "origin"],
    cwd,
    timeoutMs: 5_000,
  });
  if (git.exitCode === 0 && git.stdout) {
    const url = git.stdout.trim();
    // git@github.com:owner/repo(.git)?  OR  https://github.com/owner/repo(.git)?
    const m = url.match(/github\.com[:/]([^/]+\/[^/\s]+?)(?:\.git)?$/);
    if (m) return m[1]!;
  }
  throw new CliError({
    what: "could not tell which GitHub repo to use",
    why: "the working directory has no github.com `origin` remote and `gh repo view` found none",
    fix: 'pass repo: "owner/name", or run from inside a clone of the repo',
  });
}

// ---------------------------------------------------------------------------
// Compression helper — wrap string through snipCompact using the tool_result
// trick (same approach efficiency-server uses). Keeps compression logic
// consolidated in core-efficiency instead of re-implementing head/tail here.
// ---------------------------------------------------------------------------

function snipText(s: string, minLen = 500): string {
  if (s.length <= minLen) return s;
  // snipCompact's internal threshold is 2KB. For bodies/comments just over our
  // callsite threshold we still want compression, so do a simple head/tail fold
  // ourselves in the 500–2048 range; above 2KB defer to snipCompact.
  if (s.length <= 2048) {
    const keep = 250;
    return s.slice(0, keep) + `\n[... ${s.length - 2 * keep} chars elided ...]\n` + s.slice(-keep);
  }
  const msgs: Message[] = [
    {
      role: "user",
      content: [{ type: "tool_result", tool_use_id: "ashlr-gh", content: s }],
    },
  ];
  const out = snipCompact(msgs);
  const block = (out[0]!.content as { type: string; content: string }[])[0]!;
  return (block as { content: string }).content;
}

/** Compact a string to at most `max` chars with a trailing ellipsis marker. */
function cap(s: string, max: number): string {
  if (s.length <= max) return s;
  return s.slice(0, max - 1) + "…";
}

/** One-line flattening of whitespace for table-style rendering. */
function flat(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

// ---------------------------------------------------------------------------
// Types we care about in the gh JSON (partial — only fields we read).
// ---------------------------------------------------------------------------

interface Review {
  author?: { login?: string };
  state?: string; // APPROVED | CHANGES_REQUESTED | COMMENTED | PENDING | DISMISSED
  body?: string;
  submittedAt?: string;
}
interface PRComment {
  author?: { login?: string };
  body?: string;
  path?: string;
  line?: number;
  createdAt?: string;
  isResolved?: boolean;
}
interface CheckRun {
  name?: string;
  status?: string;
  conclusion?: string; // SUCCESS | FAILURE | NEUTRAL | CANCELLED | SKIPPED | TIMED_OUT | ACTION_REQUIRED
  state?: string;      // status-context style (older)
}
interface PRFile { path?: string; additions?: number; deletions?: number }
interface PRData {
  number: number;
  title: string;
  state: string;
  author?: { login?: string };
  createdAt?: string;
  updatedAt?: string;
  mergeable?: string;
  reviewDecision?: string; // APPROVED | CHANGES_REQUESTED | REVIEW_REQUIRED | null
  additions?: number;
  deletions?: number;
  changedFiles?: number;
  baseRefName?: string;
  headRefName?: string;
  body?: string;
  labels?: Array<{ name?: string }>;
  reviews?: Review[];
  comments?: PRComment[];
  files?: PRFile[];
  statusCheckRollup?: CheckRun[];
}

interface IssueComment { author?: { login?: string }; body?: string; createdAt?: string }
interface IssueData {
  number: number;
  title: string;
  state: string;
  author?: { login?: string };
  createdAt?: string;
  updatedAt?: string;
  body?: string;
  labels?: Array<{ name?: string }>;
  comments?: IssueComment[];
}

// ---------------------------------------------------------------------------
// PR renderer
// ---------------------------------------------------------------------------

function shortDate(iso?: string): string {
  if (!iso) return "?";
  return iso.slice(0, 10);
}

function decisionBadge(decision?: string, reviews?: Review[]): string {
  // reviewDecision can be null for REVIEW_REQUIRED when no one's reviewed yet;
  // when present it's the authoritative signal.
  if (decision === "APPROVED") return "APPROVED";
  if (decision === "CHANGES_REQUESTED") return "CHANGES_REQUESTED";
  if (decision === "REVIEW_REQUIRED") return "REVIEW_REQUIRED";
  // No decision (repos without required reviews): derive it the way GitHub
  // does. `reviews` is chronological, and only each reviewer's latest
  // APPROVED / CHANGES_REQUESTED / DISMISSED review counts: a later comment
  // does not clear requested changes, a later approval or dismissal does.
  const latest = new Map<string, string>();
  let commented = false;
  for (const r of reviews ?? []) {
    if (r.state === "COMMENTED") commented = true;
    else if (r.state === "APPROVED" || r.state === "CHANGES_REQUESTED" || r.state === "DISMISSED") {
      latest.set(r.author?.login ?? "?", r.state);
    }
  }
  const finals = [...latest.values()];
  if (finals.includes("CHANGES_REQUESTED")) return "CHANGES_REQUESTED";
  if (finals.includes("APPROVED")) return "APPROVED";
  if (commented) return "COMMENTED";
  return "REVIEW_REQUIRED";
}

/** Check-run conclusions and status-context states that mean the check failed. */
const FAILED_CHECK = new Set(["FAILURE", "TIMED_OUT", "ACTION_REQUIRED", "CANCELLED", "ERROR", "STARTUP_FAILURE"]);

function summarizeChecks(rollup?: CheckRun[]): string {
  if (!rollup || rollup.length === 0) return "checks: (none)";
  let pass = 0;
  let fail = 0;
  let pending = 0;
  const failures: string[] = [];
  for (const c of rollup) {
    const conc = (c.conclusion || c.state || "").toUpperCase();
    if (conc === "SUCCESS" || conc === "NEUTRAL" || conc === "SKIPPED") pass++;
    else if (FAILED_CHECK.has(conc)) {
      fail++;
      if (c.name) failures.push(c.name);
    } else {
      pending++;
    }
  }
  const parts: string[] = [];
  if (pass) parts.push(`✓ ${pass} pass`);
  if (fail) {
    const fnames = failures.slice(0, 3).join(", ") + (failures.length > 3 ? "…" : "");
    parts.push(`✗ ${fail} fail (${fnames})`);
  }
  if (pending) parts.push(`⋯ ${pending} pending`);
  return "checks: " + (parts.join(" · ") || "(none)");
}

/**
 * Compress a PR diff. For diffs < PR_DIFF_LLM_THRESHOLD_BYTES, pass through
 * unchanged. For larger diffs, route through `summarizeIfLarge` with the
 * shared diff prompt and a ~2KB output budget. Falls back to snipCompact on
 * LLM failure (handled inside summarizeIfLarge).
 */
async function compressPRDiff(diff: string): Promise<string> {
  const bytes = Buffer.byteLength(diff, "utf-8");
  if (bytes < PR_DIFF_LLM_THRESHOLD_BYTES) return diff;
  const r = await summarizeIfLarge(diff, {
    toolName: "ashlr__pr",
    systemPrompt: PROMPTS.diff,
    thresholdBytes: PR_DIFF_LLM_BUDGET_BYTES,
  });
  return r.text;
}

async function renderPR(pr: PRData, mode: "summary" | "full" | "thread", diff?: string): Promise<string> {
  const lines: string[] = [];
  const author = pr.author?.login ?? "?";
  const decision = decisionBadge(pr.reviewDecision, pr.reviews);
  const lbls = (pr.labels ?? []).map((l) => l.name).filter(Boolean).join(", ");

  // Header row — dense, one line.
  lines.push(
    `PR #${pr.number} · ${pr.state} · ${decision} · by ${author} · ${shortDate(pr.createdAt)} → ${shortDate(pr.updatedAt)} · +${pr.additions ?? 0} −${pr.deletions ?? 0} · ${pr.changedFiles ?? 0} files${pr.mergeable ? " · mergeable:" + pr.mergeable : ""}`,
  );
  lines.push(`title: ${pr.title}`);
  lines.push(`branch: ${pr.headRefName ?? "?"} → ${pr.baseRefName ?? "?"}`);
  if (lbls) lines.push(`labels: ${lbls}`);

  if (mode !== "thread") {
    const body = flat(pr.body ?? "");
    if (body) lines.push(`body: ${cap(body, 300)}`);
  }

  // Reviews (ordered chronologically; one line each).
  const reviews = (pr.reviews ?? []).filter((r) => r.state && r.state !== "PENDING");
  if (reviews.length) {
    lines.push(`reviews (${reviews.length}):`);
    for (const r of reviews) {
      const who = r.author?.login ?? "?";
      const st = r.state ?? "?";
      const snippet = cap(flat(r.body ?? ""), 80);
      lines.push(`  · ${who} · ${st}${snippet ? ' · "' + snippet + '"' : ""}`);
    }
  }

  // Unresolved review comments (inline comments). `gh pr view` returns top-level
  // discussion comments as `comments`; for inline we rely on body-less review
  // comments that show up here with `path`/`line`. Respect `isResolved` when set.
  const comments = (pr.comments ?? []).filter((c) => c.isResolved !== true);
  if (comments.length) {
    const label = mode === "thread" ? "comments" : "unresolved comments";
    lines.push(`${label} (${comments.length}):`);
    const take = mode === "thread" ? comments : comments.slice(0, 10);
    for (const c of take) {
      const who = c.author?.login ?? "?";
      const where = c.path ? `${c.path}${c.line ? ":" + c.line : ""}` : "";
      const snippet = cap(flat(c.body ?? ""), 80);
      lines.push(`  · ${who}${where ? " · " + where : ""}${snippet ? ' · "' + snippet + '"' : ""}`);
    }
    if (mode !== "thread" && comments.length > 10) {
      lines.push(`  · (+${comments.length - 10} more — pass mode:"thread" to see all)`);
    }
  }

  // Checks (always; they're the highest-signal compression win).
  lines.push(summarizeChecks(pr.statusCheckRollup));

  if (mode === "full" && diff !== undefined) {
    // For large diffs (>= 16 KB) route through the LLM summarizer with the
    // PROMPTS.diff prompt. For smaller diffs, keep the existing snipText path
    // (head/tail fold for < 2 KB, snipCompact for 2-16 KB).
    const diffBytes = Buffer.byteLength(diff, "utf-8");
    const rendered = diffBytes >= PR_DIFF_LLM_THRESHOLD_BYTES
      ? await compressPRDiff(diff)
      : snipText(diff);
    lines.push("");
    lines.push("diff:");
    lines.push(rendered);
  }

  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Issue renderer
// ---------------------------------------------------------------------------

function renderIssue(iss: IssueData, mode: "summary" | "thread"): string {
  const lines: string[] = [];
  const author = iss.author?.login ?? "?";
  const lbls = (iss.labels ?? []).map((l) => l.name).filter(Boolean).join(", ");
  lines.push(
    `Issue #${iss.number} · ${iss.state} · by ${author} · ${shortDate(iss.createdAt)} → ${shortDate(iss.updatedAt)}`,
  );
  lines.push(`title: ${iss.title}`);
  if (lbls) lines.push(`labels: ${lbls}`);

  const body = iss.body ?? "";
  if (body) {
    const rendered = body.length > 500 ? snipText(body) : body;
    lines.push("body:");
    lines.push(rendered);
  }

  const comments = iss.comments ?? [];
  if (comments.length) {
    lines.push(`comments (${comments.length}):`);
    if (mode === "thread") {
      for (const c of comments) {
        const who = c.author?.login ?? "?";
        const when = shortDate(c.createdAt);
        const body = c.body ?? "";
        const rendered = body.length > 500 ? snipText(body) : body;
        lines.push(`  — ${who} · ${when}`);
        for (const l of rendered.split("\n")) lines.push(`    ${l}`);
      }
    } else {
      for (const c of comments.slice(0, 10)) {
        const who = c.author?.login ?? "?";
        const snippet = cap(flat(c.body ?? ""), 100);
        lines.push(`  · ${who} · "${snippet}"`);
      }
      if (comments.length > 10) {
        lines.push(`  · (+${comments.length - 10} more — pass mode:"thread" to see all)`);
      }
    }
  }

  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Tool impls
// ---------------------------------------------------------------------------

const PR_JSON_FIELDS =
  "number,title,state,author,createdAt,updatedAt,mergeable,reviewDecision,additions,deletions,changedFiles,baseRefName,headRefName,body,labels,reviews,comments,files,statusCheckRollup";

const ISSUE_JSON_FIELDS =
  "number,title,state,author,createdAt,updatedAt,body,labels,comments";

// Guard against argv-injection: `gh` accepts many flag-like positionals
// (e.g. `--config path`), so we require the strict owner/name shape.
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
function validateRepo(repo: string): string {
  if (!REPO_RE.test(repo)) {
    throw new CliError({
      what: `repo '${repo}' is not in owner/name form`,
      why: "repo is handed to gh as an argument, so only owner/name is accepted (no URL, no flags)",
      fix: 'pass repo: "owner/name", or omit it to use the repo of the working directory',
    });
  }
  return repo;
}

/**
 * `value` as a positive integer, or undefined. Accepts numbers and numeric
 * strings ("142", which some hosts send); never booleans, where Number(true)
 * would quietly mean #1.
 */
function positiveInt(value: unknown): number | undefined {
  if (typeof value !== "number" && (typeof value !== "string" || value.trim() === "")) return undefined;
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : undefined;
}

/** A PR or issue number: a positive integer, or an error that says how to find one. */
function requireNumber(kind: "pr" | "issue", field: string, value: unknown): number {
  const n = positiveInt(value);
  if (n !== undefined) return n;
  throw new CliError({
    what: `\`${field}\` must be a positive integer (got ${JSON.stringify(value)})`,
    why: `it is the ${kind === "pr" ? "PR" : "issue"} number from the GitHub URL`,
    fix: `pass {"${field}": 142} with the real number; list open ones with: gh ${kind} list`,
  });
}

function requireMode<M extends string>(mode: string | undefined, allowed: readonly M[]): M {
  const m = mode ?? allowed[0]!;
  if ((allowed as readonly string[]).includes(m)) return m as M;
  throw new CliError({
    what: `invalid mode '${m}'`,
    why: `this tool renders ${allowed.join(", ")}`,
    fix: `pass mode: ${allowed.map((a) => `"${a}"`).join(" or ")}, or omit it for "${allowed[0]}"`,
  });
}

export async function ashlrPr(input: { number: number; repo?: string; mode?: string }): Promise<string> {
  const n = requireNumber("pr", "number", input.number);
  const mode = requireMode(input.mode, ["summary", "full", "thread"] as const);
  const repo = validateRepo(input.repo ?? await detectRepo());

  const args = ["pr", "view", String(n), "--repo", repo, "--json", PR_JSON_FIELDS];
  const rawJson = await runGh(args);
  const pr = safeParseGhJson<PRData>(rawJson, "pr view");

  let diff: string | undefined;
  let rawTotal = rawJson.length;
  if (mode === "full") {
    diff = await runGh(["pr", "diff", String(n), "--repo", repo]);
    rawTotal += diff.length;
  }

  const compact = await renderPR(pr, mode, diff);
  await recordSaving(rawTotal, compact.length, "ashlr__pr");
  return compact;
}

export async function ashlrIssue(input: { number: number; repo?: string; mode?: string }): Promise<string> {
  const n = requireNumber("issue", "number", input.number);
  const mode = requireMode(input.mode, ["summary", "thread"] as const);
  const repo = validateRepo(input.repo ?? await detectRepo());
  const args = ["issue", "view", String(n), "--repo", repo, "--json", ISSUE_JSON_FIELDS];
  const rawJson = await runGh(args);
  const iss = safeParseGhJson<IssueData>(rawJson, "issue view");
  const compact = renderIssue(iss, mode);
  await recordSaving(rawJson.length, compact.length, "ashlr__issue");
  return compact;
}

// ---------------------------------------------------------------------------
// Write-op helpers (shared across pr_comment / pr_approve / issue_* tools).
// ---------------------------------------------------------------------------

/**
 * Guard every write op: when ASHLR_REQUIRE_GH_CONFIRM is "1", the caller must
 * pass `{ confirm: true }` explicitly or we refuse. Future-proofing hatch for
 * environments that want a second-factor (CI, shared terminals, etc).
 */
function enforceConfirm(confirm: unknown): void {
  if (process.env.ASHLR_REQUIRE_GH_CONFIRM === "1" && confirm !== true) {
    throw new CliError({
      what: "write refused without confirm: true",
      why: "ASHLR_REQUIRE_GH_CONFIRM=1 is set, so every GitHub write needs explicit confirmation",
      fix: "check with the user, then call again with confirm: true (to drop the guard, unset ASHLR_REQUIRE_GH_CONFIRM in the MCP server env)",
    });
  }
}

function requireString(field: string, value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new CliError({
      what: `\`${field}\` is required`,
      why: "it was missing, empty, or not a string",
      fix: `pass a non-empty string, for example {"${field}": "..."}`,
    });
  }
  return value;
}

/** An optional text argument: the string, or undefined when missing or blank. */
function optionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

/** Resolve `pr: number | "current"` to a concrete PR number using gh. */
async function resolvePrNumber(input: number | string, repo: string): Promise<number> {
  if (input === "current") {
    // gh pr view with no argument uses the current branch; json omits branch ambiguity.
    const out = await runGh(["pr", "view", "--repo", repo, "--json", "number,author"]);
    const parsed = safeParseGhJson<{ number?: number }>(out, "pr view (current)");
    if (typeof parsed.number === "number") return parsed.number;
    throw new CliError({
      what: `no PR found for the current branch in ${repo}`,
      why: "`gh pr view` returned no PR number for the checked-out branch",
      fix: `pass the PR number (list them with: gh pr list --repo ${repo}), or open one with: gh pr create`,
    });
  }
  const n = positiveInt(input);
  if (n !== undefined) return n;
  throw new CliError({
    what: `\`pr\` must be a positive integer or "current" (got ${JSON.stringify(input)})`,
    why: "it names the PR to act on",
    fix: `pass {"pr": 142} with the real number, or {"pr": "current"} for the checked-out branch's PR`,
  });
}

/** Resolve the current-viewer's login, used for self-approval check. */
async function currentViewerLogin(tool: ToolName): Promise<string | undefined> {
  try {
    const out = await runGh(["api", "user", "--jq", ".login"]);
    const login = out.trim();
    return login || undefined;
  } catch (err) {
    // Non-fatal: we'd rather skip the self-approval check than fail the call
    // if `gh api user` misbehaves. Caller can still hit the github-side guard.
    void logEvent("tool_error", {
      tool,
      reason: `viewer lookup failed: ${err instanceof Error ? err.message : String(err)}`,
    });
    return undefined;
  }
}

/** Fetch `author.login` for a PR — used only for the self-approval guard. */
async function prAuthorLogin(prNum: number, repo: string): Promise<string | undefined> {
  try {
    const out = await runGh(["pr", "view", String(prNum), "--repo", repo, "--json", "author"]);
    const parsed = safeParseGhJson<{ author?: { login?: string } }>(out, "pr view (author)");
    return parsed.author?.login;
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------------------
// Write-op 1: post a comment on a PR
// ---------------------------------------------------------------------------

export async function ashlrPrComment(input: {
  pr: number | string;
  body: string;
  repo?: string;
  confirm?: boolean;
}): Promise<string> {
  enforceConfirm(input.confirm);
  const body = requireString("body", input.body);
  const repo = validateRepo(input.repo ?? await detectRepo());
  const prNum = await resolvePrNumber(input.pr, repo);

  // `gh pr comment <n> --body <body> --repo <repo>` prints the new comment URL on success.
  const out = await runGh(["pr", "comment", String(prNum), "--body", body, "--repo", repo]);
  const url = out.trim().split("\n").find((l) => l.startsWith("http")) ?? out.trim();
  const compact = `commented on PR #${prNum} (${repo}) · ${url}`;
  await recordSaving(out.length, compact.length, "ashlr__pr_comment");
  return compact;
}

// ---------------------------------------------------------------------------
// Write-op 2: approve a PR (with optional comment body)
// ---------------------------------------------------------------------------

export async function ashlrPrApprove(input: {
  pr: number | string;
  body?: string;
  repo?: string;
  confirm?: boolean;
}): Promise<string> {
  enforceConfirm(input.confirm);
  const repo = validateRepo(input.repo ?? await detectRepo());
  const prNum = await resolvePrNumber(input.pr, repo);

  // Self-approval guard: only enforced when we can cheaply determine both
  // viewer and author. GitHub will also reject this server-side, but a
  // caller-side error is faster + clearer.
  const viewer = await currentViewerLogin("ashlr__pr_approve");
  const author = await prAuthorLogin(prNum, repo);
  if (viewer && author && viewer === author) {
    throw new CliError({
      what: `cannot approve your own PR (#${prNum} authored by ${author})`,
      why: "GitHub does not accept an approval from the PR's author",
      fix: "ask another reviewer to approve it, or leave a note with ashlr__pr_comment",
    });
  }

  const body = optionalString(input.body);
  const args = ["pr", "review", String(prNum), "--approve", "--repo", repo];
  if (body) args.push("--body", body);
  const out = await runGh(args);
  const compact = `approved PR #${prNum} (${repo})${body ? ' · "' + cap(flat(body), 80) + '"' : ""}`;
  await recordSaving(out.length || compact.length, compact.length, "ashlr__pr_approve");
  return compact;
}

// ---------------------------------------------------------------------------
// Write-op 3: create a new issue
// ---------------------------------------------------------------------------

export async function ashlrIssueCreate(input: {
  title: string;
  body: string;
  labels?: string[];
  assignees?: string[];
  repo?: string;
  confirm?: boolean;
}): Promise<string> {
  enforceConfirm(input.confirm);
  const title = requireString("title", input.title);
  const body = requireString("body", input.body);
  const repo = validateRepo(input.repo ?? await detectRepo());

  const args = ["issue", "create", "--title", title, "--body", body, "--repo", repo];
  if (Array.isArray(input.labels) && input.labels.length) {
    args.push("--label", input.labels.join(","));
  }
  if (Array.isArray(input.assignees) && input.assignees.length) {
    args.push("--assignee", input.assignees.join(","));
  }

  // `gh issue create` prints the new issue URL on success.
  const out = await runGh(args);
  const url = out.trim().split("\n").find((l) => l.startsWith("http")) ?? out.trim();
  const numMatch = url.match(/\/issues\/(\d+)/);
  const num = numMatch ? Number(numMatch[1]) : undefined;
  const compact = `created issue${num ? " #" + num : ""} (${repo}) · ${url}`;
  await recordSaving(out.length, compact.length, "ashlr__issue_create");
  return compact;
}

// ---------------------------------------------------------------------------
// Write-op 4: close an issue (optionally comment + reason)
// ---------------------------------------------------------------------------

export async function ashlrIssueClose(input: {
  issue: number;
  comment?: string;
  reason?: string;
  repo?: string;
  confirm?: boolean;
}): Promise<string> {
  enforceConfirm(input.confirm);
  const n = requireNumber("issue", "issue", input.issue);
  const repo = validateRepo(input.repo ?? await detectRepo());

  const comment = optionalString(input.comment);
  const reason = optionalString(input.reason);
  const args = ["issue", "close", String(n), "--repo", repo];
  if (comment) args.push("--comment", comment);
  if (reason) {
    if (!["completed", "not_planned"].includes(reason)) {
      throw new CliError({
        what: `invalid reason '${reason}'`,
        why: "GitHub closes an issue as completed or not_planned",
        fix: 'pass reason: "completed" or "not_planned", or omit it',
      });
    }
    args.push("--reason", reason);
  }

  const out = await runGh(args);
  const compact = `closed issue #${n} (${repo})${reason ? " · " + reason : ""}${comment ? ' · "' + cap(flat(comment), 80) + '"' : ""}`;
  await recordSaving(out.length || compact.length, compact.length, "ashlr__issue_close");
  return compact;
}

// ---------------------------------------------------------------------------
// Standalone entry: same registry and dispatch the router uses.
// ---------------------------------------------------------------------------

if (import.meta.main) {
  await import("./github-server-handlers");
  const { runStandalone } = await import("./_tool-base");
  await runStandalone("ashlr-github", "0.1.0").catch(exitWithError("ashlr-github", 1));
}
