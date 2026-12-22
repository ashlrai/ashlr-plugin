/**
 * Contract: when a PreToolUse hook blocks or nudges a built-in tool, the
 * replacement call it prints is valid JSON that carries the original input.
 * The model copies that call as is, so a raw path with a backslash or a quote
 * (every Windows path) or a placeholder filter sends it to the wrong target.
 *
 * Each hook runs as a subprocess, the way the host runs it.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join, resolve } from "path";

const ROOT = resolve(__dirname, "..");
// A quote and a backslash are legal in POSIX file names. Windows forbids the
// quote, and its paths already contain backslashes.
const ODD_NAME = process.platform === "win32" ? "plain" : 'we"ird\\name';

let home: string;
let work: string;
let outside: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "ashlr-eq-home-"));
  work = realpathSync(mkdtempSync(join(tmpdir(), "ashlr-eq-work-")));
  outside = realpathSync(mkdtempSync(join(tmpdir(), "ashlr-eq-out-")));
});
afterEach(() => {
  for (const d of [home, work, outside]) rmSync(d, { recursive: true, force: true });
});

/** Run a hook and return the text the model sees (block reason or nudge). */
async function hookText(
  hook: string,
  payload: object,
  env: Record<string, string> = {},
): Promise<{ blocked: boolean; text: string }> {
  const { ASHLR_HOOK_MODE: _m, ASHLR_ENFORCE: _e, ASHLR_TASK_PASSTHROUGH: _t, ...clean } = process.env;
  void _m; void _e; void _t;
  const proc = Bun.spawn(["bun", "run", join(ROOT, "hooks", hook)], {
    cwd: work,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
    env: { ...clean, HOME: home, ...env },
  });
  proc.stdin.write(JSON.stringify(payload));
  await proc.stdin.end();
  const stdout = await new Response(proc.stdout).text();
  expect(await proc.exited).toBe(0);
  const out = JSON.parse(stdout).hookSpecificOutput;
  return {
    blocked: out.permissionDecision === "deny",
    text: out.permissionDecisionReason ?? out.additionalContext ?? "",
  };
}

/**
 * Parse the JSON object that follows `marker`. `<n>` and `"..."` stand for
 * values the model fills in, so `<n>` is read as 0.
 */
function callAfter(text: string, marker: string): Record<string, unknown> {
  expect(text).toContain(marker);
  const start = text.indexOf("{", text.indexOf(marker) + marker.length);
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (c === "\\") i++;
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) {
      return JSON.parse(text.slice(start, i + 1).replace("<n>", "0"));
    }
  }
  throw new Error(`no complete JSON object after "${marker}" in: ${text}`);
}

function bigFile(dir: string, name: string): string {
  const p = join(dir, name);
  writeFileSync(p, "x".repeat(6000));
  return p;
}

describe("Write: the suggested ashlr__write call names the same file", () => {
  const payload = (file_path: string) => ({ tool_name: "Write", tool_input: { file_path, content: "new" } });

  test("block on a large file inside cwd", async () => {
    const file = bigFile(work, `${ODD_NAME}.ts`);
    const { blocked, text } = await hookText("pretooluse-write.ts", payload(file));
    expect(blocked).toBe(true);
    expect(callAfter(text, "Equivalent call:")).toEqual({ filePath: file, content: "..." });
  });

  test("nudge on a large file outside cwd", async () => {
    const file = bigFile(outside, `${ODD_NAME}.ts`);
    const { blocked, text } = await hookText("pretooluse-write.ts", payload(file));
    expect(blocked).toBe(false);
    expect(callAfter(text, "Call it with")).toEqual({ filePath: file, content: "..." });
  });

  test("nudge mode on an existing file", async () => {
    const file = bigFile(work, `${ODD_NAME}.ts`);
    const { blocked, text } = await hookText("pretooluse-write.ts", payload(file), { ASHLR_HOOK_MODE: "nudge" });
    expect(blocked).toBe(false);
    expect(callAfter(text, "Call it with")).toEqual({ filePath: file, content: "..." });
  });
});

describe("NotebookEdit: the suggested ashlr__notebook_edit call names the same notebook", () => {
  test("block on a notebook inside cwd", async () => {
    const nb = join(work, `${ODD_NAME}.ipynb`);
    writeFileSync(nb, "{}");
    const { blocked, text } = await hookText("pretooluse-notebookedit.ts", {
      tool_name: "NotebookEdit",
      tool_input: { notebook_path: nb, new_source: "x" },
    });
    expect(blocked).toBe(true);
    expect(callAfter(text, "Equivalent call:")).toEqual({ notebookPath: nb, cellIndex: 0, newSource: "..." });
  });
});

describe("TaskList / TaskGet: the suggested call keeps the caller's filter", () => {
  // The built-in TaskList takes no arguments, so this is the usual call.
  test("TaskList with no status suggests an unfiltered call", async () => {
    const input = { tool_name: "TaskList", tool_input: {} };
    const block = await hookText("pretooluse-task.ts", input);
    expect(block.blocked).toBe(true);
    expect(callAfter(block.text, "Equivalent call:")).toEqual({});

    const nudge = await hookText("pretooluse-task.ts", input, { ASHLR_HOOK_MODE: "nudge" });
    expect(nudge.blocked).toBe(false);
    expect(callAfter(nudge.text, "Call it with")).toEqual({});
    expect(nudge.text).not.toContain("undefined");
  });

  test("TaskList with a status passes it through in both modes", async () => {
    const input = { tool_name: "TaskList", tool_input: { status: 'in "progress"' } };
    const block = await hookText("pretooluse-task.ts", input);
    expect(callAfter(block.text, "Equivalent call:")).toEqual({ status: 'in "progress"' });
    const nudge = await hookText("pretooluse-task.ts", input, { ASHLR_HOOK_MODE: "nudge" });
    expect(callAfter(nudge.text, "Call it with")).toEqual({ status: 'in "progress"' });
  });

  test("TaskGet passes the id through in both modes", async () => {
    const input = { tool_name: "TaskGet", tool_input: { taskId: 'a"b\\c' } };
    const block = await hookText("pretooluse-task.ts", input);
    expect(block.blocked).toBe(true);
    expect(callAfter(block.text, "Equivalent call:")).toEqual({ taskId: 'a"b\\c' });
    const nudge = await hookText("pretooluse-task.ts", input, { ASHLR_HOOK_MODE: "nudge" });
    expect(callAfter(nudge.text, "Call it with")).toEqual({ taskId: 'a"b\\c' });
  });
});
