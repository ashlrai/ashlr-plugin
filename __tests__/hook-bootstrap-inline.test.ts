/**
 * `hook-bootstrap.mjs --group --inline`: every selected inline hook of an
 * event runs in ONE bun process (hooks/_inline-group.ts) instead of one each.
 *
 * Stubs live in a dot-dir under the real hooks/ because the launcher only
 * runs files inside that directory.
 */

import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { spawnSync } from "child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join, resolve } from "path";

const ROOT = resolve(import.meta.dir, "..");
const HOOK_BOOTSTRAP = join(ROOT, "scripts", "hook-bootstrap.mjs");
const REPO_HOOKS = join(ROOT, "hooks");

let home: string;
let stubs: string;

beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), "ashlr-hook-inline-"));
  stubs = mkdtempSync(join(REPO_HOOKS, ".test-stubs-inline-"));
});

afterAll(() => {
  rmSync(home, { recursive: true, force: true });
  rmSync(stubs, { recursive: true, force: true });
});

function hook(name: string, body: string): string {
  const p = join(stubs, `${name}.ts`);
  writeFileSync(p, body);
  return p;
}

/** An inline hook: answers from `decide`, and would print "SCRIPT RAN" if started as a script. */
function inlineHook(name: string, decideBody: string): string {
  return hook(
    name,
    `export function decide(payload: { tool_name?: string }) { ${decideBody} }\n` +
      `if (import.meta.main) console.log("SCRIPT RAN");\n`,
  );
}

const ctx = (expr: string) =>
  `return { hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: ${expr} } };`;

function runGroup(args: string[], payload: Record<string, unknown> | string) {
  return spawnSync("node", [HOOK_BOOTSTRAP, "--group", ...args], {
    encoding: "utf8",
    input: typeof payload === "string" ? payload : JSON.stringify(payload),
    env: { ...process.env, HOME: home, USERPROFILE: home, ASHLR_HOME_OVERRIDE: home },
  });
}

function context(stdout: string): string {
  return (JSON.parse(stdout) as { hookSpecificOutput: { additionalContext: string } }).hookSpecificOutput.additionalContext;
}

describe("scripts/hook-bootstrap.mjs --group --inline", () => {
  it("runs every inline hook in one bun process and merges them with the others", () => {
    const a = inlineHook("pid-a", ctx("`a:${process.pid}:${payload.tool_name}`"));
    const b = inlineHook("pid-b", ctx("`b:${process.pid}:${payload.tool_name}`"));
    const own = hook(
      "pid-own",
      `await Bun.stdin.text(); console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: "own:" + process.pid } }));\n`,
    );
    const result = runGroup(["--inline", a, own, "--inline", b], { hook_event_name: "PostToolUse", tool_name: "Edit" });
    expect(result.status).toBe(0);
    const parts = context(result.stdout).split("\n\n");
    expect(parts.map((p) => p.split(":")[0])).toEqual(["a", "b", "own"]);
    const [pidA, pidB, pidOwn] = parts.map((p) => p.split(":")[1]);
    expect(pidA).toBe(pidB);
    expect(pidOwn).not.toBe(pidA);
    // Both saw the stdin payload, and neither ran as a script.
    expect(parts[0]!.endsWith(":Edit")).toBe(true);
    expect(parts[1]!.endsWith(":Edit")).toBe(true);
    expect(result.stdout).not.toContain("SCRIPT RAN");
  });

  it("--match and --if-env still filter an inline hook", () => {
    const read = inlineHook("match-read", ctx('"read"'));
    const edit = inlineHook("match-edit", ctx('"edit"'));
    const gated = inlineHook("match-gated", ctx('"gated"'));
    const result = runGroup(
      ["--match", "Read", "--inline", read, "--inline", "--match", "Edit", edit, "--if-env", "ASHLR_TEST_INLINE_UNSET", "--inline", gated],
      { hook_event_name: "PostToolUse", tool_name: "Edit" },
    );
    expect(result.status).toBe(0);
    expect(context(result.stdout)).toBe("edit");
  });

  it("a hook that throws or has no decide is skipped; the rest still answer", () => {
    const boom = inlineHook("boom", 'throw new Error("boom");');
    const none = hook("no-decide", "export const other = 1;\n");
    const ok = inlineHook("ok", ctx('"still here"'));
    const result = runGroup(["--inline", boom, "--inline", none, "--inline", ok], {
      hook_event_name: "PostToolUse",
      tool_name: "Edit",
    });
    expect(result.status).toBe(0);
    expect(context(result.stdout)).toBe("still here");
    expect(result.stderr).toContain("[ashlr boom] decide: boom");
  });

  it("an unparseable payload reaches decide as {} and never fails the event", () => {
    const a = inlineHook("bad-payload", ctx("`tool=${String(payload.tool_name)}`"));
    const result = runGroup(["--inline", a], "{not json");
    expect(result.status).toBe(0);
    expect(context(result.stdout)).toBe("tool=undefined");
  });

  it("every --inline hook in hooks.json exports decide()", async () => {
    const cfg = JSON.parse(readFileSync(join(REPO_HOOKS, "hooks.json"), "utf8")) as {
      hooks: Record<string, Array<{ hooks: Array<{ command: string }> }>>;
    };
    const commands = Object.values(cfg.hooks).flatMap((groups) => groups.flatMap((g) => g.hooks.map((h) => h.command)));
    const files = commands.flatMap((c) => [...c.matchAll(/--inline "\$\{CLAUDE_PLUGIN_ROOT\}\/hooks\/([\w-]+\.ts)"/g)].map((m) => m[1]!));
    // Six SessionStart skill hooks, eight PostToolUse hooks and two PreToolUse(Bash) hooks.
    expect(files.length).toBe(16);
    // `--inline` must sit directly before its hook file, never before another flag.
    expect(commands.join(" ").match(/--inline(?! "\$\{CLAUDE_PLUGIN_ROOT\}\/hooks\/)/g)).toBeNull();
    for (const file of files) {
      const mod = (await import(join(REPO_HOOKS, file))) as { decide?: unknown };
      expect(typeof mod.decide, file).toBe("function");
    }
  });

  it("the shipped SessionStart skill hooks answer through one runner", () => {
    // Only ashlr-search is switched on in the sandbox HOME.
    mkdirSync(join(home, ".ashlr"), { recursive: true });
    writeFileSync(join(home, ".ashlr", "search.json"), JSON.stringify({ enabled: true }));
    const skills = ["brief", "search", "lean-tools", "genome-author", "cost-refactor", "efficient"].flatMap((s) => [
      "--inline",
      join(REPO_HOOKS, `sessionstart-${s}.ts`),
    ]);
    const result = spawnSync("node", [HOOK_BOOTSTRAP, "--group", ...skills], {
      encoding: "utf8",
      input: JSON.stringify({ hook_event_name: "SessionStart" }),
      cwd: home, // no project-level .ashlr/ to override the user files
      env: { ...process.env, HOME: home, USERPROFILE: home, ASHLR_HOME_OVERRIDE: home, ASHLR_ECO: "" },
    });
    expect(result.status).toBe(0);
    const out = JSON.parse(result.stdout) as { hookSpecificOutput: { hookEventName: string; additionalContext: string } };
    expect(out.hookSpecificOutput.hookEventName).toBe("SessionStart");
    expect(out.hookSpecificOutput.additionalContext.startsWith("[ashlr-search]")).toBe(true);
    expect(out.hookSpecificOutput.additionalContext).not.toContain("\n\n");
  });
});
