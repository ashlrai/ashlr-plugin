/**
 * pretooluse-write-hook.test.ts — behavioral tests for hooks/pretooluse-write.ts.
 *
 * The Write PreToolUse hook fires on every native Write call in Claude Code
 * but until now had no behavioral tests (only packaging/bootstrap references).
 * It is spawned as a subprocess with a JSON payload on stdin; these tests pin
 * the public contract:
 *
 *   - Non-Write tools, payload-less input, and bypass calls pass through.
 *   - Write on a NON-EXISTENT path (new-file creation) passes through — the
 *     savings differential is minimal, so the hook must not block the agent.
 *   - Write on an existing file <= 5KB passes through (no deny, no nudge).
 *   - Write on an existing file > 5KB inside cwd, default (redirect) mode:
 *     permissionDecision "deny" with a reason naming ashlr__write.
 *   - The same call outside cwd degrades to a nudge (additionalContext,
 *     never a deny) — the hook does not block paths the user didn't scope.
 *   - ASHLR_HOOK_MODE=off → pass-through JSON; =nudge → additionalContext.
 *   - Files inside the plugin root itself are never redirected.
 *   - Malformed stdin exits 0 (fail-open contract).
 *   - ASHLR_MCP_HOST=codex-cli defaults to nudge (never a deny).
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawn } from "bun";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join, resolve } from "path";

const HOOK = resolve(import.meta.dir, "../../hooks/pretooluse-write.ts");
const PLUGIN_ROOT = resolve(import.meta.dir, "../..");

let projectDir = "";
let outsideDir = "";
let home = "";

beforeEach(() => {
  projectDir = mkdtempSync(join(tmpdir(), "ashlr-pw-proj-"));
  outsideDir = mkdtempSync(join(tmpdir(), "ashlr-pw-out-"));
  home = mkdtempSync(join(tmpdir(), "ashlr-pw-home-"));
});

afterEach(() => {
  rmSync(projectDir, { recursive: true, force: true });
  rmSync(outsideDir, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

/** Write a file of `bytes` size inside `base`; returns the absolute path. */
function sizedFile(base: string, name: string, bytes: number): string {
  const p = join(base, name);
  writeFileSync(p, "x".repeat(bytes));
  return p;
}

interface HookResult {
  code: number;
  stdout: string;
  parsed: {
    hookSpecificOutput?: {
      hookEventName?: string;
      permissionDecision?: string;
      permissionDecisionReason?: string;
      additionalContext?: string;
    };
  } | null;
}

async function runHook(
  payload: object | string,
  extraEnv: Record<string, string> = {},
  cwd: string = projectDir,
): Promise<HookResult> {
  const {
    ASHLR_HOOK_MODE: _hm,
    ASHLR_ENFORCE: _en,
    ASHLR_NO_ENFORCE: _ne,
    ASHLR_MCP_HOST: _host,
    ASHLR_CODEX_HOOK_MODE: _cm,
    ...clean
  } = process.env;
  const proc = spawn({
    cmd: ["bun", "run", HOOK],
    cwd,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
    env: { ...clean, HOME: home, ...extraEnv },
  });
  proc.stdin.write(typeof payload === "string" ? payload : JSON.stringify(payload));
  await proc.stdin.end();
  const [stdout, , code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  let parsed: HookResult["parsed"] = null;
  try { parsed = JSON.parse(stdout.trim()); } catch { /* empty stdout */ }
  return { code, stdout, parsed };
}

const writePayload = (filePath: string, extra: Record<string, unknown> = {}) => ({
  hook_event_name: "PreToolUse",
  tool_name: "Write",
  tool_input: { file_path: filePath, content: "new content", ...extra },
});

describe("pretooluse-write — pass-through cases", () => {
  test("non-Write tool exits 0 without a deny", async () => {
    const r = await runHook({ tool_name: "Read", tool_input: { file_path: "/etc/hosts" } });
    expect(r.code).toBe(0);
    expect(r.parsed?.hookSpecificOutput?.permissionDecision).toBeUndefined();
  });

  test("malformed stdin exits 0 (fail open)", async () => {
    const r = await runHook("{not json");
    expect(r.code).toBe(0);
    expect(r.parsed?.hookSpecificOutput?.permissionDecision).toBeUndefined();
  });

  test("empty stdin exits 0", async () => {
    const r = await runHook("");
    expect(r.code).toBe(0);
  });

  test("Write on a new (non-existent) path passes through", async () => {
    const target = join(projectDir, "does-not-exist-yet.txt");
    const r = await runHook(writePayload(target));
    expect(r.code).toBe(0);
    expect(r.parsed?.hookSpecificOutput?.hookEventName).toBe("PreToolUse");
    expect(r.parsed?.hookSpecificOutput?.permissionDecision).toBeUndefined();
  });

  test("Write on an existing file at or under 5KB passes through", async () => {
    const target = sizedFile(projectDir, "small.txt", 4096);
    const r = await runHook(writePayload(target));
    expect(r.code).toBe(0);
    expect(r.parsed?.hookSpecificOutput?.permissionDecision).toBeUndefined();
  });

  test("bypassSummary payload passes through even for a large file", async () => {
    const target = sizedFile(projectDir, "big.txt", 8192);
    const r = await runHook(writePayload(target, { bypassSummary: true }));
    expect(r.code).toBe(0);
    expect(r.parsed?.hookSpecificOutput?.permissionDecision).toBeUndefined();
  });

  test("a large file inside the plugin root is never redirected", async () => {
    // hooks/pretooluse-common.ts is a real >5KB file inside the plugin tree.
    const target = join(PLUGIN_ROOT, "hooks", "pretooluse-common.ts");
    const r = await runHook(writePayload(target));
    expect(r.code).toBe(0);
    expect(r.parsed?.hookSpecificOutput?.permissionDecision).toBeUndefined();
  });
});

describe("pretooluse-write — redirect mode (default)", () => {
  test("existing file >5KB inside cwd is denied with an ashlr__write redirect", async () => {
    const target = sizedFile(projectDir, "large.txt", 8192);
    const r = await runHook(writePayload(target));
    expect(r.code).toBe(0);
    const out = r.parsed?.hookSpecificOutput;
    expect(out?.hookEventName).toBe("PreToolUse");
    expect(out?.permissionDecision).toBe("deny");
    expect(out?.permissionDecisionReason).toContain("ashlr__write");
    expect(out?.permissionDecisionReason).toContain(target);
    expect(out?.permissionDecisionReason).toContain("8192");
  });

  test("the same large file outside cwd degrades to a nudge, not a deny", async () => {
    const target = sizedFile(outsideDir, "elsewhere.txt", 8192);
    const r = await runHook(writePayload(target));
    expect(r.code).toBe(0);
    const out = r.parsed?.hookSpecificOutput;
    expect(out?.permissionDecision).toBeUndefined();
    expect(out?.additionalContext).toContain("ashlr__write");
    expect(out?.additionalContext).toContain(target);
  });
});

describe("pretooluse-write — mode selection", () => {
  test("ASHLR_HOOK_MODE=off passes through without a deny", async () => {
    const target = sizedFile(projectDir, "large.txt", 8192);
    const r = await runHook(writePayload(target), { ASHLR_HOOK_MODE: "off" });
    expect(r.code).toBe(0);
    const out = r.parsed?.hookSpecificOutput;
    expect(out?.hookEventName).toBe("PreToolUse");
    expect(out?.permissionDecision).toBeUndefined();
  });

  test("ASHLR_HOOK_MODE=nudge emits additionalContext instead of a deny", async () => {
    const target = sizedFile(projectDir, "large.txt", 8192);
    const r = await runHook(writePayload(target), { ASHLR_HOOK_MODE: "nudge" });
    expect(r.code).toBe(0);
    const out = r.parsed?.hookSpecificOutput;
    expect(out?.permissionDecision).toBeUndefined();
    expect(out?.additionalContext).toContain("ashlr__write");
  });

  test("nudge mode on a new file passes through silently (no additionalContext)", async () => {
    const target = join(projectDir, "fresh.txt");
    const r = await runHook(writePayload(target), { ASHLR_HOOK_MODE: "nudge" });
    expect(r.code).toBe(0);
    const out = r.parsed?.hookSpecificOutput;
    expect(out?.permissionDecision).toBeUndefined();
    expect(out?.additionalContext).toBeUndefined();
  });

  test("codex-cli host defaults to nudge — never a deny", async () => {
    const target = sizedFile(projectDir, "large.txt", 8192);
    const r = await runHook(writePayload(target), { ASHLR_MCP_HOST: "codex-cli" });
    expect(r.code).toBe(0);
    const out = r.parsed?.hookSpecificOutput;
    expect(out?.permissionDecision).toBeUndefined();
    expect(out?.additionalContext).toContain("ashlr__write");
  });
});
