#!/usr/bin/env bun
/**
 * ashlr edit-batching-nudge PostToolUse hook.
 *
 * Watches consecutive Edit / ashlr__edit calls and, once the agent has made
 * more than N edits inside a short rolling window, emits an additionalContext
 * nudge suggesting that multiple edits to the same file be batched into a
 * single call (which saves ~40% tokens vs. multiple round-trips).
 *
 * State lives in ~/.ashlr/edit-batch.json:
 *   {
 *     "sessionId": "abc",            // session-scoped: resets when the session changes
 *     "timestamps": [171000.., ...]  // unix-ms timestamps of recent edits
 *   }
 *
 * The scope key is the payload's session_id (Claude Code sends it on stdin),
 * falling back to resolveSessionId(). It must NOT be process.pid: every hook
 * event runs in a freshly spawned process, so a pid-scoped counter resets on
 * every call and the nudge could never fire.
 *
 * Hook contract (PostToolUse):
 *   stdin  → { tool_name, tool_input?, ... }
 *   stdout → { hookSpecificOutput: { hookEventName: "PostToolUse",
 *                                    additionalContext?: string } }
 *
 * Design rules:
 *   - Never throw. Malformed input or fs errors → silent pass-through.
 *   - Only trigger on Edit and ashlr__edit. Anything else → pass-through.
 *   - Threshold: > 3 edits within 60 seconds. The 4th edit fires the nudge.
 *     (3 is small enough to catch genuine spam; large enough to not annoy on
 *     normal multi-step refactors.)
 *   - After firing once we keep counting, but the nudge naturally re-fires
 *     only after the window resets — so the agent isn't spammed every call.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import { homedir } from "os";
import { dirname, join } from "path";
import { resolveSessionId } from "../servers/_history-tracker";
import { runPostToolUseHook } from "./pretooluse-common";

export const EDIT_TOOL_NAMES = new Set(["Edit", "ashlr__edit"]);
export const WINDOW_MS = 60_000;
export const NUDGE_THRESHOLD = 3; // > 3 within window → nudge

interface PostToolUsePayload {
  tool_name?: string;
  tool_input?: Record<string, unknown>;
  session_id?: string;
}

interface BatchState {
  sessionId: string;
  timestamps: number[];
}

interface HookOutput {
  hookSpecificOutput: {
    hookEventName: "PostToolUse";
    additionalContext?: string;
  };
}

export function passThrough(): HookOutput {
  return { hookSpecificOutput: { hookEventName: "PostToolUse" } };
}

export function statePath(home: string = homedir()): string {
  return join(home, ".ashlr", "edit-batch.json");
}

export function loadState(path: string, sessionId: string): BatchState {
  try {
    if (!existsSync(path)) return { sessionId, timestamps: [] };
    const raw = JSON.parse(readFileSync(path, "utf-8")) as Partial<BatchState>;
    if (typeof raw.sessionId !== "string" || raw.sessionId !== sessionId) {
      return { sessionId, timestamps: [] };
    }
    const ts = Array.isArray(raw.timestamps)
      ? raw.timestamps.filter((n): n is number => typeof n === "number")
      : [];
    return { sessionId, timestamps: ts };
  } catch {
    return { sessionId, timestamps: [] };
  }
}

export function saveState(path: string, state: BatchState): void {
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(state));
  } catch {
    // best effort — never throw out of the hook
  }
}

export interface DecideOpts {
  home?: string;
  sessionId?: string;
  now?: number;
}

export function decide(
  payload: PostToolUsePayload,
  opts: DecideOpts = {},
): HookOutput {
  const name = payload?.tool_name;
  if (!name || !EDIT_TOOL_NAMES.has(name)) return passThrough();

  const home = opts.home ?? homedir();
  const payloadSession =
    typeof payload.session_id === "string" ? payload.session_id.trim() : "";
  const sessionId = opts.sessionId ?? (payloadSession || resolveSessionId());
  const now = opts.now ?? Date.now();
  const path = statePath(home);

  const state = loadState(path, sessionId);
  // Drop timestamps outside the rolling window, then record this edit.
  const fresh = state.timestamps.filter((t) => now - t <= WINDOW_MS);
  fresh.push(now);
  const next: BatchState = { sessionId, timestamps: fresh };
  saveState(path, next);

  if (fresh.length > NUDGE_THRESHOLD) {
    return {
      hookSpecificOutput: {
        hookEventName: "PostToolUse",
        additionalContext:
          `[ashlr] You've made ${fresh.length} single-file edits in the last minute. ` +
          `If you're editing the same file multiple times, batch them into a single ` +
          `edit (or use ashlr__edit with a multi-hunk patch) for a ~40% token saving.`,
      },
    };
  }
  return passThrough();
}

if (import.meta.main) {
  await runPostToolUseHook(decide);
}
