#!/usr/bin/env bun
/**
 * pretooluse-bash.ts — Nudges the agent toward ashlr__bash for shell commands
 * that produce verbose output.
 *
 * Unlike pretooluse-{read,grep,edit}, this hook NEVER blocks regardless of
 * ASHLR_HOOK_MODE. Bash has no 1:1 equivalent for arbitrary commands —
 * forcing every shell call through MCP would strand the agent on commands
 * that aren't in the summarizer registry, and changes how output renders to
 * the user (MCP tool result vs. inline shell output). Nudge-only keeps the
 * UX intact while letting the model voluntarily pick ashlr__bash for the
 * commands where compression actually pays off.
 *
 * The nudge fires only when `findSummarizer(command)` returns non-null OR
 * `isLargeDiffCommand(command)` returns true — i.e., commands where
 * ashlr__bash would actually run a structured summarizer or LLM-compress the
 * stdout. Quiet commands (echo, pwd, mv, rm) pass through silently.
 *
 * `ASHLR_HOOK_MODE=off` (or the legacy `~/.ashlr/settings.json
 * { toolRedirect: false }` killswitch) disables the nudge entirely.
 *
 * `decide(payload)` answers; hooks.json runs it `--inline`, sharing one bun
 * process with commit-attribution. Started as a script (Codex hooks, tests) it
 * reads stdin itself.
 */

import {
  buildNudgeContext,
  buildPassThrough,
  flushHookTimings,
  getHookModeFor,
  installHookTimeout,
  payloadFrom,
  readStdin,
  recordHookTiming,
} from "./pretooluse-common";

const HANDLED_TOOLS = new Set(["Bash", "exec_command", "functions.exec_command"]);

/** The nudge (or a pass-through) for a Bash payload; undefined when the hook has nothing to say. */
export function decide(raw: unknown): object | undefined {
  const startedAt = Date.now();
  const payload = payloadFrom(raw);
  let out: object | undefined;
  if (HANDLED_TOOLS.has(payload.tool_name) && payload.command) {
    // buildNudgeContext("Bash", ...) returns null when the command isn't in the
    // summarizer registry — passing through silently in that case is intentional.
    out =
      getHookModeFor("bash") === "off"
        ? buildPassThrough()
        : (buildNudgeContext("Bash", { command: payload.command }) ?? buildPassThrough());
  }
  recordHookTiming({
    hook: "pretooluse-bash",
    tool: payload.tool_name || undefined,
    durationMs: Date.now() - startedAt,
    outcome: "ok",
  });
  return out;
}

if (import.meta.main) {
  installHookTimeout("pretooluse-bash");
  let raw: unknown = null;
  try {
    const text = await readStdin();
    if (text) raw = JSON.parse(text);
  } catch {
    /* unparseable: nothing to say */
  }
  if (raw !== null) {
    const out = decide(raw);
    if (out !== undefined) process.stdout.write(JSON.stringify(out));
  }
  await flushHookTimings();
  process.exit(0);
}
