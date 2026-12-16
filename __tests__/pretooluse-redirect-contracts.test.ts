/**
 * Behavior contracts for hooks users hit on every session:
 *   - isInsideCwd (the redirect safety net) incl. not-yet-existing files under
 *     symlinked paths
 *   - pretooluse-notebookedit redirect block
 *   - pretooluse-task TaskList/TaskGet block / nudge / pass-through
 *   - runSessionStartHook output + failure degradation
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join, resolve } from "path";
import { isInsideCwd } from "../hooks/pretooluse-common";
import { runSessionStartHook } from "../hooks/_skill-config";

const ROOT = resolve(__dirname, "..");
let home: string;
let work: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "ashlr-rc-home-"));
  work = realpathSync(mkdtempSync(join(tmpdir(), "ashlr-rc-work-")));
});
afterEach(() => {
  rmSync(home, { recursive: true, force: true });
  rmSync(work, { recursive: true, force: true });
});

async function runHook(
  hook: string,
  payload: object,
  env: Record<string, string> = {},
  cwd = work,
): Promise<{ exitCode: number; out: any }> {
  const { ASHLR_HOOK_MODE: _m, ASHLR_ENFORCE: _e, ASHLR_TASK_PASSTHROUGH: _t, ...clean } = process.env;
  void _m; void _e; void _t;
  const proc = Bun.spawn(["bun", "run", join(ROOT, "hooks", hook)], {
    cwd,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
    env: { ...clean, HOME: home, ...env },
  });
  proc.stdin.write(JSON.stringify(payload));
  await proc.stdin.end();
  const stdout = await new Response(proc.stdout).text();
  const exitCode = await proc.exited;
  return { exitCode, out: stdout.trim() ? JSON.parse(stdout) : {} };
}

describe("isInsideCwd", () => {
  test("accepts files inside cwd, rejects siblings and parents", () => {
    expect(isInsideCwd(join(work, "a.txt"), work)).toBe(true);
    expect(isInsideCwd(work, work)).toBe(true);
    expect(isInsideCwd(work + "-other/a.txt", work)).toBe(false);
    expect(isInsideCwd(join(work, "..", "x.txt"), work)).toBe(false);
    expect(isInsideCwd("", work)).toBe(false);
  });

  test("a not-yet-existing file under a symlink to cwd counts as inside", () => {
    const link = join(work, "..", `link-${Date.now()}`);
    symlinkSync(work, link);
    try {
      expect(isInsideCwd(join(link, "new.ts"), work)).toBe(true);
      expect(isInsideCwd(join(link, "deep", "dir", "new.ts"), work)).toBe(true);
      // ...but `..` out of the link target is still outside.
      expect(isInsideCwd(join(link, "..", "evil.ts"), work)).toBe(false);
    } finally {
      rmSync(link, { force: true });
    }
  });
});

describe("pretooluse-notebookedit", () => {
  const nb = () => join(work, "a.ipynb");
  const payload = (extra: object = {}) => ({
    tool_name: "NotebookEdit",
    tool_input: { notebook_path: nb(), ...extra },
  });

  test("redirect mode blocks an in-cwd notebook and names the replacement call", async () => {
    writeFileSync(nb(), "{}");
    const { exitCode, out } = await runHook("pretooluse-notebookedit.ts", payload());
    expect(exitCode).toBe(0);
    expect(out.hookSpecificOutput.permissionDecision).toBe("deny");
    const reason = out.hookSpecificOutput.permissionDecisionReason as string;
    expect(reason).toContain("ashlr__notebook_edit");
    expect(reason).toContain(nb());
  });

  test("accepts file_path as an alias for notebook_path", async () => {
    writeFileSync(nb(), "{}");
    const { out } = await runHook("pretooluse-notebookedit.ts", {
      tool_name: "NotebookEdit",
      tool_input: { file_path: nb() },
    });
    expect(out.hookSpecificOutput.permissionDecision).toBe("deny");
  });

  test("nudge mode never blocks; missing path never blocks", async () => {
    const nudge = await runHook("pretooluse-notebookedit.ts", payload(), { ASHLR_HOOK_MODE: "nudge" });
    expect(nudge.out.hookSpecificOutput.permissionDecision).toBeUndefined();
    expect(nudge.out.hookSpecificOutput.additionalContext).toContain("notebook_edit");
    const none = await runHook("pretooluse-notebookedit.ts", { tool_name: "NotebookEdit", tool_input: {} });
    expect(none.out.hookSpecificOutput.permissionDecision).toBeUndefined();
  });

  test("other tools and malformed stdin pass through silently", async () => {
    const other = await runHook("pretooluse-notebookedit.ts", { tool_name: "Read", tool_input: {} });
    expect(other).toEqual({ exitCode: 0, out: {} });
    const proc = Bun.spawn(["bun", "run", join(ROOT, "hooks", "pretooluse-notebookedit.ts")], {
      cwd: work, stdin: "pipe", stdout: "pipe", stderr: "pipe", env: { ...process.env, HOME: home },
    });
    proc.stdin.write("not json");
    await proc.stdin.end();
    expect(await proc.exited).toBe(0);
    expect((await new Response(proc.stdout).text()).trim()).toBe("");
  });
});

describe("pretooluse-task", () => {
  test("TaskGet is blocked in redirect mode with the id JSON-escaped", async () => {
    const { out } = await runHook("pretooluse-task.ts", {
      tool_name: "TaskGet",
      tool_input: { task_id: 'a"b\\c' },
    });
    expect(out.hookSpecificOutput.permissionDecision).toBe("deny");
    const reason = out.hookSpecificOutput.permissionDecisionReason as string;
    expect(reason).toContain("Blocking the built-in TaskGet");
    expect(reason).toContain('{ "taskId": "a\\"b\\\\c" }');
  });

  test("TaskList block echoes the requested status", async () => {
    const { out } = await runHook("pretooluse-task.ts", {
      tool_name: "TaskList",
      tool_input: { status: "pending" },
    });
    expect(out.hookSpecificOutput.permissionDecisionReason).toContain('{ "status": "pending" }');
  });

  test("nudge mode hints at the right tool without blocking", async () => {
    const list = await runHook("pretooluse-task.ts", { tool_name: "TaskList", tool_input: {} }, { ASHLR_HOOK_MODE: "nudge" });
    const get = await runHook("pretooluse-task.ts", { tool_name: "TaskGet", tool_input: { taskId: "t1" } }, { ASHLR_HOOK_MODE: "nudge" });
    expect(list.out.hookSpecificOutput.permissionDecision).toBeUndefined();
    expect(list.out.hookSpecificOutput.additionalContext).toContain("ashlr__task_list");
    expect(get.out.hookSpecificOutput.permissionDecision).toBeUndefined();
    expect(get.out.hookSpecificOutput.additionalContext).toContain("ashlr__task_get");
    expect(get.out.hookSpecificOutput.additionalContext).toContain('"t1"');
  });

  test("off mode, bypassSummary, and TaskCreate/TaskUpdate are never blocked", async () => {
    const off = await runHook("pretooluse-task.ts", { tool_name: "TaskList", tool_input: {} }, { ASHLR_HOOK_MODE: "off" });
    expect(off.out.hookSpecificOutput?.permissionDecision).toBeUndefined();
    const bypass = await runHook("pretooluse-task.ts", { tool_name: "TaskList", tool_input: { bypassSummary: true } });
    expect(bypass.out.hookSpecificOutput?.permissionDecision).toBeUndefined();
    for (const tool_name of ["TaskCreate", "TaskUpdate"]) {
      expect(await runHook("pretooluse-task.ts", { tool_name, tool_input: {} })).toEqual({ exitCode: 0, out: {} });
    }
  });
});

describe("runSessionStartHook", () => {
  function capture(fn: () => void): string {
    const orig = process.stdout.write.bind(process.stdout);
    let buf = "";
    (process.stdout as any).write = (chunk: string | Uint8Array) => {
      buf += String(chunk);
      return true;
    };
    const origHome = process.env.ASHLR_HOME_OVERRIDE;
    process.env.ASHLR_HOME_OVERRIDE = home; // keep hook-errors.jsonl out of the real HOME
    try {
      fn();
    } finally {
      (process.stdout as any).write = orig;
      if (origHome === undefined) delete process.env.ASHLR_HOME_OVERRIDE;
      else process.env.ASHLR_HOME_OVERRIDE = origHome;
    }
    return buf;
  }

  test("emits additionalContext when build() returns text", () => {
    const out = JSON.parse(capture(() => runSessionStartHook("t", () => "hello")));
    expect(out).toEqual({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: "hello" } });
  });

  test("omits additionalContext for null or empty output", () => {
    for (const v of [null, ""]) {
      const out = JSON.parse(capture(() => runSessionStartHook("t", () => v)));
      expect(out).toEqual({ hookSpecificOutput: { hookEventName: "SessionStart" } });
    }
  });

  test("a throwing build() degrades to a bare pass-through and never throws", () => {
    let out = "";
    expect(() => {
      out = capture(() => runSessionStartHook("t", () => { throw new Error("boom"); }));
    }).not.toThrow();
    expect(JSON.parse(out)).toEqual({ hookSpecificOutput: { hookEventName: "SessionStart" } });
  });
});
