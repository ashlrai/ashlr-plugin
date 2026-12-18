/**
 * inline-group-real-hooks.test.ts — runs the PRODUCTION inline PostToolUse
 * hooks through hooks/_inline-group.ts.
 *
 * hook-bootstrap-inline.test.ts pins the multiplexer mechanics with stub
 * hooks. This suite pins the contract for the hooks that real sessions
 * actually multiplex — edit-batching-nudge, genome-scribe-hook,
 * posttooluse-genome-refresh, posttooluse-stale-result:
 *
 *   - Every production inline hook exports a `decide(payload)` that returns
 *     a PostToolUse HookOutput — otherwise _inline-group silently skips it
 *     and its nudge quietly stops reaching users.
 *   - Each hook's output arrives as one JSON line on stdout; a benign
 *     payload produces a passThrough-shaped line per hook.
 *   - A missing hook file is skipped + recorded to hook-errors.jsonl while
 *     the remaining hooks still answer; the process always exits 0.
 *   - Real state carries across invocations: the fourth Edit inside the
 *     window surfaces edit-batching-nudge's real additionalContext nudge —
 *     through _inline-group directly and through the production
 *     `hook-bootstrap.mjs --group --inline` merge path.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawn } from "bun";
import { spawnSync } from "child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "../..");
const INLINE_GROUP = resolve(ROOT, "hooks/_inline-group.ts");
const HOOK_BOOTSTRAP = resolve(ROOT, "scripts/hook-bootstrap.mjs");

const REAL_INLINE_HOOKS = [
  "edit-batching-nudge.ts",
  "genome-scribe-hook.ts",
  "posttooluse-genome-refresh.ts",
  "posttooluse-stale-result.ts",
].map((f) => resolve(ROOT, "hooks", f));

let home: string;
let project: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "ashlr-inline-home-"));
  project = mkdtempSync(join(tmpdir(), "ashlr-inline-proj-"));
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
  rmSync(project, { recursive: true, force: true });
});

const ENV = () => ({
  ...process.env,
  HOME: home,
  USERPROFILE: home,
  ASHLR_HOME_OVERRIDE: home,
});

async function runInlineGroup(
  hookFiles: string[],
  payload: Record<string, unknown> | string,
): Promise<{ code: number; stdout: string; stderr: string }> {
  const proc = spawn({
    cmd: ["bun", "run", INLINE_GROUP, ...hookFiles],
    cwd: project,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
    env: ENV(),
  });
  proc.stdin.write(typeof payload === "string" ? payload : JSON.stringify(payload));
  await proc.stdin.end();
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { code, stdout, stderr };
}

function lines(stdout: string): Array<Record<string, any>> {
  return stdout
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));
}

describe("hooks/_inline-group.ts with the production inline hooks", () => {
  test("every registered --inline hook exports decide and answers once", async () => {
    const res = await runInlineGroup(REAL_INLINE_HOOKS, {
      hook_event_name: "PostToolUse",
      tool_name: "Glob",
      tool_input: { pattern: "*.ts" },
      tool_response: {},
    });
    expect(res.code).toBe(0);
    const out = lines(res.stdout);
    // One line per hook — a hook missing `decide` or returning undefined
    // would silently drop its line here.
    expect(out.length).toBe(REAL_INLINE_HOOKS.length);
    for (const line of out) {
      expect(line.hookSpecificOutput.hookEventName).toBe("PostToolUse");
    }
  });

  test("a missing hook file is skipped and recorded; the rest still answer", async () => {
    const res = await runInlineGroup(
      [REAL_INLINE_HOOKS[0]!, join(ROOT, "hooks", "no-such-hook.ts"), REAL_INLINE_HOOKS[3]!],
      { hook_event_name: "PostToolUse", tool_name: "Glob", tool_input: {}, tool_response: {} },
    );
    expect(res.code).toBe(0);
    const out = lines(res.stdout);
    expect(out.length).toBe(2);
    const errorsPath = join(home, ".ashlr", "hook-errors.jsonl");
    expect(existsSync(errorsPath)).toBe(true);
    const errors = readFileSync(errorsPath, "utf-8").trim().split("\n").map((l) => JSON.parse(l));
    expect(errors.some((e) => e.hook === "no-such-hook" && e.context === "decide")).toBe(true);
  });

  test("malformed stdin is a pass-through for every hook and still exits 0", async () => {
    const res = await runInlineGroup(REAL_INLINE_HOOKS, "{not json");
    expect(res.code).toBe(0);
    expect(lines(res.stdout).length).toBe(REAL_INLINE_HOOKS.length);
  });

  test("the fourth Edit inside the window surfaces the real batching nudge", async () => {
    const edit = {
      hook_event_name: "PostToolUse",
      tool_name: "Edit",
      tool_input: { file_path: "src/a.ts", old_string: "a", new_string: "b" },
      tool_response: { success: true },
      session_id: "sess-inline",
    };
    let stdout = "";
    for (let i = 0; i < 4; i++) {
      const res = await runInlineGroup(REAL_INLINE_HOOKS, edit);
      expect(res.code).toBe(0);
      stdout = res.stdout;
    }
    const out = lines(stdout);
    expect(out.length).toBe(REAL_INLINE_HOOKS.length);
    // edit-batching-nudge is argv[0] → line 0 is its output.
    const ctx = out[0]!.hookSpecificOutput.additionalContext;
    expect(ctx).toContain("single-file edits");
  });

  test("the production bootstrap --group --inline path merges the real hooks", async () => {
    const edit = {
      hook_event_name: "PostToolUse",
      tool_name: "Edit",
      tool_input: { file_path: "src/a.ts", old_string: "a", new_string: "b" },
      tool_response: { success: true },
      session_id: "sess-inline",
    };
    const args = REAL_INLINE_HOOKS.flatMap((f) => ["--inline", f]);
    let mergedText = "";
    for (let i = 0; i < 4; i++) {
      const res = spawnSync("node", [HOOK_BOOTSTRAP, "--group", ...args], {
        cwd: project,
        input: JSON.stringify(edit),
        env: ENV(),
      });
      expect(res.status).toBe(0);
      mergedText = res.stdout.toString();
    }
    const merged = JSON.parse(mergedText);
    expect(merged.hookSpecificOutput.hookEventName).toBe("PostToolUse");
    expect(merged.hookSpecificOutput.additionalContext).toContain("single-file edits");
  });
});
