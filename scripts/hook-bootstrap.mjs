#!/usr/bin/env node
/**
 * hook-bootstrap.mjs — node trampoline for every hook in hooks/hooks.json.
 *
 * Mirror of scripts/bootstrap.mjs but for the Claude Code hooks surface.
 * Claude Code spawns hook commands with its *own* parent-process PATH, which
 * doesn't include ~/.bun/bin right after a first-run auto-install. Without
 * this trampoline, every hook silently dies with "bun: not found" until the
 * user restarts Claude Code.
 *
 * Flow:
 *   1. If bun is already on PATH: spawn it directly.
 *   2. Otherwise, try prepending ~/.bun/bin (populated by a prior
 *      bootstrap.mjs auto-install from the MCP server spawn).
 *   3. If bun is STILL unreachable: exit 0 silently. Hooks are decoration,
 *      never a gate on the harness — a missing bun here just means the hook
 *      no-ops for this session, not that the user's workflow breaks.
 *
 * Critical: this trampoline NEVER auto-installs bun. Hooks fire concurrently
 * (multiple PreToolUse + PostToolUse in parallel); racing installers would
 * be catastrophic. Only scripts/bootstrap.mjs (MCP server spawn — single
 * producer) is allowed to trigger the installer.
 *
 * ASHLR_NO_AUTO_INSTALL only gates *installation*; PATH *resolution* always
 * runs — we never refuse to look at a bin dir the user already has on disk.
 *
 * Usage (wired from hooks/hooks.json):
 *   node "${CODEX_PLUGIN_ROOT}/scripts/hook-bootstrap.mjs" \
 *        "${CODEX_PLUGIN_ROOT}/hooks/<hook>.ts" [args...]
 *
 * Group mode runs several hooks for one event from a single node process:
 *   node hook-bootstrap.mjs --group [--match <tools>] [--if-env <NAME>[,<NAME>...]] <hook>.ts ...
 * `--match` takes a Claude Code matcher (`Read|Grep`) and applies to the next
 * hook only; a hook without one always runs. `--if-env NAMES` also applies to
 * the next hook only and skips it unless at least one of the comma-separated
 * variables is set and non-empty — for opt-in hooks (pulse-emit.ts,
 * policy-enforce.ts, audit-upload.ts, pretooluse-budget-guard.ts) that would
 * otherwise start a bun process on every tool call just to exit at once.
 * `--inline` also applies to the next hook only and marks a hook that exports
 * a synchronous-safe `decide(payload)`: every selected inline hook of the
 * event shares ONE `bun run hooks/_inline-group.ts` process instead of
 * starting a bun each (a bun start is ~30ms of CPU, and an Edit used to pay
 * for seven).
 * Every other hook still runs as its own
 * `bun run` process, in parallel, with the same stdin. Their outputs are
 * merged: `additionalContext` strings are joined, plain-text output is kept,
 * and exit code 2 from any hook wins. Starting node once per event instead of
 * once per hook is what saves the time.
 */

import { spawn, spawnSync } from "node:child_process";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { prependBunToPath, resolveBunExecutable } from "./bun-resolve.mjs";

const groupMode = process.argv[2] === "--group";
const hookPath = process.argv[2];
if (!hookPath) {
  process.stderr.write("[ashlr:hook-bootstrap] no hook path was given\n  why: the host hook config is missing the script argument\n  fix: run `ashlr-plugin doctor` (or /ashlr-doctor) to repair the hook config\n");
  process.exit(0); // still don't gate the harness
}

const looksLikeCodexPluginHook =
  Boolean(process.env.CODEX_PLUGIN_ROOT) ||
  Boolean(process.env.ASHLR_CODEX_HOOK_MODE) ||
  (Boolean(process.env.CLAUDE_PLUGIN_ROOT) &&
    // Claude Code sets CLAUDECODE=1 for its child processes but neither of
    // the two variables below, so without this check every Claude Code hook
    // ran in Codex nudge mode and suggested bare `ashlr__*` tool names.
    !process.env.CLAUDECODE &&
    !process.env.CLAUDE_SESSION_ID &&
    !process.env.CLAUDE_CODE_MODEL);

if (looksLikeCodexPluginHook && !process.env.ASHLR_MCP_HOST) {
  process.env.ASHLR_MCP_HOST = "codex-cli";
}
if (process.env.ASHLR_MCP_HOST === "codex-cli" && !process.env.ASHLR_HOOK_MODE) {
  process.env.ASHLR_HOOK_MODE = process.env.ASHLR_CODEX_HOOK_MODE || "nudge";
}

/**
 * The trampoline only ever runs hooks that ship inside the plugin's hooks/
 * directory — it is a hook runner, not an arbitrary-file executor. Every
 * caller-supplied path is resolved to its real location and required to stay
 * inside that directory before it can reach a child_process call.
 */
const PLUGIN_ROOT = fileURLToPath(new URL("..", import.meta.url));
const HOOKS_DIR = resolve(PLUGIN_ROOT, "hooks");
const HOOK_EXTENSIONS = new Set([".ts", ".mts", ".cts", ".js", ".mjs", ".cjs"]);
const MAX_HOOK_ARG_LENGTH = 4096;
// Control characters (including NUL) can never legitimately appear in an
// execvp argument or a file path — anything containing one is malformed
// input, not a hook argument.
const CONTROL_CHARS = /[\x00-\x1f\x7f]/;
// `--if-env` names a plain environment variable; anything else drops its hook.
// Declared up here: runGroup() runs at top level before later consts exist.
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
/** Weakest to strictest: when hooks disagree, the strictest PreToolUse decision wins. */
const DECISION_RANK = ["allow", "ask", "deny"];
// Every hook spawn uses the same fixed argv prefix: `bun run -- <hook>`.
// The `--` ends bun's own option parsing, so validated arguments after it
// can only ever reach the hook as data.
const BUN_RUN_PREFIX = Object.freeze(["run", "--"]);

// A group run tests the same handful of matchers against every hook entry;
// compiling once per pattern keeps the mcp__* alternation regexes out of the
// per-hook loop. Must live above the `await runGroup(...)` dispatch below —
// module-level `const`s initialize in order, and the dispatch runs during
// module evaluation.
const _matcherCache = new Map();

/** Path of `child` relative to `dir`, or null when it escapes `dir`. */
function relativeInside(dir, child) {
  const rel = relative(dir, child);
  if (!rel || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return null;
  return rel;
}

// Canonical roots are invariant for the process; resolving them once keeps
// two realpathSync walks off the per-hook validation path (a full PreToolUse
// group validates ~15 hook files per event).
let _realPluginRoot;
let _realHooksDir;
function realPluginRoot() {
  return (_realPluginRoot ??= realpathSync(PLUGIN_ROOT));
}
function realHooksDir() {
  return (_realHooksDir ??= realpathSync(HOOKS_DIR));
}

/**
 * Resolve `candidate` to a script file inside the plugin hooks/ directory,
 * or null when it fails validation. Containment is checked twice: first on
 * the lexical path (before any filesystem call touches it), then again on the
 * canonical realpath so a symlinked plugin root can't slip the prefix check —
 * and a symlink inside hooks/ can't escape it either.
 */
function validHookFile(candidate) {
  if (typeof candidate !== "string" || !candidate || candidate.startsWith("-") || CONTROL_CHARS.test(candidate)) return null;
  if (!HOOK_EXTENSIONS.has(extname(candidate))) return null;
  const resolved = resolve(candidate);
  if (relativeInside(HOOKS_DIR, resolved) === null) return null;
  let real;
  try {
    real = realpathSync(resolved);
    if (!statSync(real).isFile()) return null;
    // The hooks directory itself may be a symlink; it cannot authorize
    // execution outside the canonical plugin root.
    if (relativeInside(realPluginRoot(), real) === null) return null;
    return relativeInside(realHooksDir(), real) === null ? null : real;
  } catch {
    return null;
  }
}

/**
 * Allowlist gate for a caller-supplied hook argument. An argument is data,
 * never an option: it is bounded, carries no control bytes execvp cannot
 * pass through, and never begins with `-` — a dash-led string could be
 * parsed as a flag by whatever reads the hook's argv downstream. Anything
 * else is malformed input and the trampoline refuses to run.
 */
function allowedHookArg(arg) {
  return (
    typeof arg === "string" &&
    arg.length <= MAX_HOOK_ARG_LENGTH &&
    !arg.startsWith("-") &&
    !CONTROL_CHARS.test(arg)
  );
}

/**
 * Absolute path to the bun executable, or null. Resolving up front (instead
 * of letting spawn search PATH at exec time) guarantees the binary we run is
 * one we located ourselves and keeps the same recovery semantics: a missing
 * PATH entry falls back to ~/.bun/bin from a prior bootstrap.mjs install.
 */
function bunExecutable() {
  let bin = resolveBunExecutable();
  if (!bin) {
    prependBunToPath();
    bin = resolveBunExecutable();
  }
  return bin;
}

function refuseInvalid(what) {
  process.stderr.write(`[ashlr:hook-bootstrap] refusing to run: invalid ${what}\n  why: the hook path or arguments are outside this plugin or malformed\n  fix: run \`ashlr-plugin doctor\` to rewrite the hook config\n`);
}

/** Group mode drops one bad entry and still runs the rest. */
function skippedInvalid(what) {
  process.stderr.write(`[ashlr:hook-bootstrap] ${what}\n  why: that entry in the host hook config is malformed or points outside this plugin; the other hooks still ran\n  fix: run \`ashlr-plugin doctor\` to rewrite the hook config\n`);
}

if (groupMode) {
  await runGroup(process.argv.slice(3));
} else {
  runSingle();
}

function runSingle() {
  const hook = validHookFile(hookPath);
  const forwarded = process.argv.slice(3);
  if (!hook || !forwarded.every(allowedHookArg)) {
    refuseInvalid("hook argument");
    process.exit(0); // still don't gate the harness
  }
  const bun = bunExecutable();
  if (!bun) process.exit(0);
  // End Bun option parsing before the caller-supplied hook path.
  // spawnSync inherits the current environment, including PATH after recovery.
  const result = spawnSync(bun, [...BUN_RUN_PREFIX, hook, ...forwarded], { stdio: "inherit" });
  if (result.error) {
    process.stderr.write(`[ashlr:hook-bootstrap] could not start the hook: ${result.error.message}\n  fix: run \`bun --version\`; if it fails, reinstall bun (curl -fsSL https://bun.sh/install | bash)\n`);
    process.exit(0);
  }
  process.exit(result.status ?? 0);
}

/** Claude Code matcher semantics: empty or `*` matches all, else a regex over the whole tool name. */
function matches(matcher, toolName) {
  if (!matcher || matcher === "*") return true;
  if (!toolName) return true;
  try {
    let re = _matcherCache.get(matcher);
    if (!re) {
      re = new RegExp(`^(?:${matcher})$`);
      _matcherCache.set(matcher, re);
    }
    return re.test(toolName);
  } catch {
    return matcher === toolName;
  }
}

/** A Claude Code matcher is bounded, printable text; malformed ones drop their hook. */
function validMatcher(matcher) {
  return (
    matcher === null ||
    (typeof matcher === "string" && matcher.length <= MAX_HOOK_ARG_LENGTH && !CONTROL_CHARS.test(matcher))
  );
}

function parseGroup(args) {
  const hooks = [];
  let matcher = null;
  let ifEnv = null;
  let inline = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--match") {
      matcher = args[++i] ?? null;
      continue;
    }
    if (args[i] === "--if-env") {
      ifEnv = args[++i] ?? "";
      continue;
    }
    if (args[i] === "--inline") {
      inline = true;
      continue;
    }
    hooks.push({ path: args[i], matcher, ifEnv, inline });
    matcher = null;
    ifEnv = null;
    inline = false;
  }
  return hooks;
}

/** True when the hook has no `--if-env` gate, or at least one of its
 * comma-separated variables is set and non-empty. */
function envGateOpen(ifEnv) {
  return ifEnv === null || ifEnv.split(",").some((name) => Boolean(process.env[name]));
}

/** Validate a comma-separated `--if-env` list: every part must name a plain
 * environment variable, else the whole gate is malformed. */
function validEnvGate(ifEnv) {
  return ifEnv.split(",").every((name) => ENV_NAME.test(name));
}

/** Run `bun run -- <script> [args...]` with `input` on stdin and collect its output. */
function runHook(bun, scriptAndArgs, input) {
  return new Promise((resolveRun) => {
    let child;
    try {
      child = spawn(bun, [...BUN_RUN_PREFIX, ...scriptAndArgs], { stdio: ["pipe", "pipe", "pipe"], env: process.env });
    } catch (error) {
      resolveRun({ error, status: 0, stdout: "", stderr: "" });
      return;
    }
    const out = [];
    const err = [];
    child.stdout.on("data", (c) => out.push(c));
    child.stderr.on("data", (c) => err.push(c));
    child.on("error", (error) => resolveRun({ error, status: 0, stdout: "", stderr: "" }));
    child.on("close", (status) =>
      resolveRun({
        error: null,
        status: status ?? 0,
        stdout: Buffer.concat(out).toString("utf8"),
        stderr: Buffer.concat(err).toString("utf8"),
      }),
    );
    child.stdin.on("error", () => {}); // a hook that exits without reading stdin
    child.stdin.end(input);
  });
}

async function runGroup(args) {
  let input = Buffer.alloc(0);
  try {
    input = readFileSync(0);
  } catch {
    // No stdin (manual run): hooks get an empty payload.
  }
  let payload = {};
  try {
    payload = JSON.parse(input.toString("utf8") || "{}");
  } catch {
    // Unparseable payload: run every hook and let each decide.
  }
  const toolName = typeof payload.tool_name === "string" ? payload.tool_name : "";
  const event = typeof payload.hook_event_name === "string" ? payload.hook_event_name : "";
  const selected = [];
  for (const entry of parseGroup(args)) {
    if (!validMatcher(entry.matcher)) {
      skippedInvalid("skipping hook with invalid --match pattern");
      continue;
    }
    if (entry.ifEnv !== null && !validEnvGate(entry.ifEnv)) {
      skippedInvalid("skipping hook with invalid --if-env name");
      continue;
    }
    if (!matches(entry.matcher, toolName) || !envGateOpen(entry.ifEnv)) continue;
    const file = validHookFile(entry.path);
    if (!file) {
      skippedInvalid(`skipping invalid hook path ${JSON.stringify(entry.path)}`);
      continue;
    }
    selected.push({ file, inline: entry.inline });
  }
  if (selected.length === 0) process.exit(0);
  const bun = bunExecutable();
  if (!bun) process.exit(0);

  // Inline hooks share one bun process, started where the first of them sat.
  // Without the runner (a damaged install) each falls back to its own process.
  const inlineFiles = selected.filter((s) => s.inline).map((s) => s.file);
  const runner = inlineFiles.length > 0 ? validHookFile(join(HOOKS_DIR, "_inline-group.ts")) : null;
  const jobs = [];
  let inlineJob = -1;
  for (const { file, inline } of selected) {
    if (!inline || !runner) jobs.push([file]);
    else if (inlineJob === -1) inlineJob = jobs.push([runner, ...inlineFiles]) - 1;
  }
  const results = await Promise.all(jobs.map((job) => runHook(bun, job, input)));
  if (inlineJob !== -1) {
    // The runner prints one JSON line per hook; feed each through the merge
    // below as if that hook had been its own process.
    const r = results[inlineJob];
    const lines = r.stdout.split("\n").filter(Boolean);
    results.splice(inlineJob, 1, { ...r, stdout: lines.shift() ?? "" }, ...lines.map((stdout) => ({ ...r, stderr: "", stdout })));
  }

  const contexts = [];
  const plain = [];
  let merged = null;
  let decision = null; // strictest PreToolUse permissionDecision across hooks
  const decisionReasons = [];
  let updatedInput = null;
  let blocking = null;
  let failure = 0;
  for (const r of results) {
    if (r.stderr) process.stderr.write(r.stderr);
    if (r.error) {
      process.stderr.write(`[ashlr:hook-bootstrap] could not start a hook: ${r.error.message}\n  fix: run \`bun --version\`; if it fails, reinstall bun (curl -fsSL https://bun.sh/install | bash)\n`);
      continue;
    }
    if (r.status === 2 && blocking === null) blocking = r;
    else if (r.status !== 0 && failure === 0) failure = r.status;
    const text = r.stdout.trim();
    if (!text) continue;
    let parsed = null;
    try {
      parsed = JSON.parse(text);
    } catch {
      // Plain-text output.
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      plain.push(text);
      continue;
    }
    const { hookSpecificOutput, ...rest } = parsed;
    merged = { ...(merged ?? {}), ...rest };
    if (hookSpecificOutput && typeof hookSpecificOutput.additionalContext === "string" && hookSpecificOutput.additionalContext) {
      contexts.push(hookSpecificOutput.additionalContext);
    }
    if (hookSpecificOutput && typeof hookSpecificOutput.permissionDecision === "string") {
      const rank = (d) => DECISION_RANK.indexOf(d);
      const d = hookSpecificOutput.permissionDecision;
      if (decision === null || rank(d) > rank(decision)) {
        decision = d;
        decisionReasons.length = 0;
      }
      if (d === decision && typeof hookSpecificOutput.permissionDecisionReason === "string") {
        decisionReasons.push(hookSpecificOutput.permissionDecisionReason);
      }
    }
    if (hookSpecificOutput?.updatedInput && typeof hookSpecificOutput.updatedInput === "object") {
      updatedInput = { ...(updatedInput ?? {}), ...hookSpecificOutput.updatedInput };
    }
    if (hookSpecificOutput && !event && typeof hookSpecificOutput.hookEventName === "string") {
      merged.__event = hookSpecificOutput.hookEventName;
    }
  }

  if (blocking) process.exit(2);

  if (merged === null && contexts.length === 0 && decision === null && updatedInput === null) {
    // Every hook printed plain text (or nothing): keep it as plain text.
    if (plain.length > 0) process.stdout.write(plain.join("\n\n") + "\n");
    process.exit(failure);
  }
  const { __event, ...top } = merged ?? {};
  // Mixed output: plain text joins the JSON's context so nothing is lost.
  const allContext = [...contexts, ...plain];
  const output = { ...top };
  if (allContext.length > 0 || decision !== null || updatedInput !== null) {
    output.hookSpecificOutput = { hookEventName: event || __event };
    if (allContext.length > 0) output.hookSpecificOutput.additionalContext = allContext.join("\n\n");
    if (decision !== null) {
      output.hookSpecificOutput.permissionDecision = decision;
      if (decisionReasons.length > 0) output.hookSpecificOutput.permissionDecisionReason = decisionReasons.join("\n\n");
    }
    if (updatedInput !== null) output.hookSpecificOutput.updatedInput = updatedInput;
  }
  process.stdout.write(JSON.stringify(output));
  process.exit(failure);
}
