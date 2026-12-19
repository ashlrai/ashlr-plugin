/**
 * PreToolUse runs as one `--group` process (hooks/hooks.json), so the group
 * merger must keep what a PreToolUse hook can say beyond additionalContext:
 * the strictest permissionDecision and any updatedInput rewrite.
 */
import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import { spawnSync } from "child_process";
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "fs";
import { tmpdir } from "os";
import { join, resolve } from "path";

const ROOT = resolve(import.meta.dir, "..");
const HOOK_BOOTSTRAP = join(ROOT, "scripts", "hook-bootstrap.mjs");
const NODE_BIN = process.platform === "win32" ? "node.exe" : "node";

let home = "";
let stubs = "";
beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), "ashlr-pre-group-"));
  stubs = mkdtempSync(join(ROOT, "hooks", ".test-stubs-"));
});
afterAll(() => {
  rmSync(home, { recursive: true, force: true });
  rmSync(stubs, { recursive: true, force: true });
});

function hook(name: string, hso: Record<string, unknown>): string {
  const p = join(stubs, `${name}.ts`);
  writeFileSync(
    p,
    `await Bun.stdin.text(); console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", ...${JSON.stringify(hso)} } }));\n`,
  );
  return p;
}

function run(args: string[]) {
  const r = spawnSync(NODE_BIN, [HOOK_BOOTSTRAP, "--group", ...args], {
    encoding: "utf8",
    input: JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash" }),
    env: { ...process.env, HOME: home, USERPROFILE: home },
  });
  return { status: r.status, out: r.stdout ? (JSON.parse(r.stdout) as { hookSpecificOutput: Record<string, unknown> }).hookSpecificOutput : null };
}

describe("hook-bootstrap --group with PreToolUse output", () => {
  it("keeps the strictest permissionDecision and only its reasons", () => {
    const ask = hook("pre-ask", { permissionDecision: "ask", permissionDecisionReason: "confirm" });
    const deny = hook("pre-deny", { permissionDecision: "deny", permissionDecisionReason: "blocked" });
    const note = hook("pre-note", { additionalContext: "fyi" });
    const { out } = run([ask, deny, note]);
    expect(out?.permissionDecision).toBe("deny");
    expect(out?.permissionDecisionReason).toBe("blocked");
    expect(out?.additionalContext).toBe("fyi");
    expect(out?.hookEventName).toBe("PreToolUse");
  });

  it("ask beats allow", () => {
    const allow = hook("pre-allow", { permissionDecision: "allow" });
    const ask = hook("pre-ask2", { permissionDecision: "ask", permissionDecisionReason: "why" });
    expect(run([allow, ask]).out?.permissionDecision).toBe("ask");
  });

  it("passes updatedInput through", () => {
    const rewrite = hook("pre-rewrite", { updatedInput: { command: "git commit -m x" } });
    const { out } = run([rewrite]);
    expect(out?.updatedInput).toEqual({ command: "git commit -m x" });
    expect(out?.permissionDecision).toBeUndefined();
  });
});

describe("hooks/hooks.json PreToolUse", () => {
  it("is a single group process that still reaches every PreToolUse hook", () => {
    const cfg = JSON.parse(readFileSync(join(ROOT, "hooks", "hooks.json"), "utf8")) as {
      hooks: { PreToolUse: Array<{ hooks: Array<{ command: string }> }> };
    };
    expect(cfg.hooks.PreToolUse).toHaveLength(1);
    const cmd = cfg.hooks.PreToolUse[0]!.hooks[0]!.command;
    expect(cmd).toContain("--group");
    for (const h of [
      "policy-enforce", "pretooluse-read", "pretooluse-grep", "pretooluse-edit", "commit-attribution",
      "pretooluse-bash", "pretooluse-glob", "pretooluse-notebookedit", "pretooluse-write",
      "pretooluse-webfetch", "pretooluse-task", "pretooluse-budget-guard",
      "pretooluse-eco-router",
    ]) expect(cmd).toContain(`/hooks/${h}.ts`);
  });
});

describe("PreToolUse(Bash) hooks run inline in one process", () => {
  const bashHooks = ["commit-attribution", "pretooluse-bash"].map((h) => join(ROOT, "hooks", `${h}.ts`));

  function runBash(command: string, extra: string[]) {
    const r = spawnSync(NODE_BIN, [HOOK_BOOTSTRAP, "--group", ...extra], {
      encoding: "utf8",
      input: JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command } }),
      env: { ...process.env, HOME: home, USERPROFILE: home },
    });
    expect(r.status).toBe(0);
    return JSON.parse(r.stdout).hookSpecificOutput as { additionalContext?: string; updatedInput?: { command: string } };
  }

  it("hooks.json marks both --inline", () => {
    const cfg = JSON.parse(readFileSync(join(ROOT, "hooks", "hooks.json"), "utf8"));
    const cmd: string = cfg.hooks.PreToolUse[0].hooks[0].command;
    for (const h of ["commit-attribution", "pretooluse-bash"]) {
      expect(cmd).toContain(`--inline "\${CLAUDE_PLUGIN_ROOT}/hooks/${h}.ts"`);
    }
  });

  it("inline answers match the one-process-each answers", () => {
    for (const command of ["git status", 'git commit -m "subject"', "echo hi"]) {
      const inline = bashHooks.flatMap((f) => ["--match", "Bash", "--inline", f]);
      const own = bashHooks.flatMap((f) => ["--match", "Bash", f]);
      const a = runBash(command, inline);
      const b = runBash(command, own);
      expect(a).toEqual(b);
    }
  });

  it("a git commit gets the trailer and a summarizable command gets the nudge", () => {
    const inline = bashHooks.flatMap((f) => ["--match", "Bash", "--inline", f]);
    expect(runBash('git commit -m "subject"', inline).updatedInput?.command).toContain("Assisted-By: ashlr-plugin");
    expect(runBash("git status", inline).additionalContext).toContain("ashlr__bash");
  });
});
