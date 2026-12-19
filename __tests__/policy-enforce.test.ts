import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

const root = resolve(import.meta.dir, "..");
const rules = {
  allow: [{ match: "mcp__ashlr-*", kind: "tool" }],
  deny: [
    { match: "Edit", kind: "tool", reason: "edits blocked" },
    { match: "Bash(remove *)", kind: "shell", reason: "removals blocked" },
  ],
  requireConfirm: [{ match: "review/*", kind: "path" }],
};
let home: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "ashlr-policy-test-"));
  // Bun loads this from the child cwd. Only the policy service is simulated.
  writeFileSync(join(home, "bunfig.toml"), 'preload = ["./fixture.ts"]\n');
  writeFileSync(join(home, "fixture.ts"), `
    globalThis.fetch = async () => new Response(process.env.FIXTURE_REPLY, {
      status: Number(process.env.FIXTURE_STATUS), headers: { etag: '"fixture"' },
    });
  `);
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

function run(tool: string, input: object, env: NodeJS.ProcessEnv = {}) {
  const result = spawnSync("node", [
    join(root, "scripts/hook-bootstrap.mjs"), "--group", join(root, "hooks/policy-enforce.ts"),
  ], {
    cwd: home,
    input: JSON.stringify({ hook_event_name: "PreToolUse", tool_name: tool, tool_input: input }),
    encoding: "utf8",
    env: {
      ...process.env, HOME: home, USERPROFILE: home, TMPDIR: home, TMP: home, TEMP: home,
      ASHLR_HOME_OVERRIDE: home, ASHLR_HOOK_TIMINGS: "0", ASHLR_POLICY_ENFORCE: "1",
      ASHLR_API_URL: "https://policy.invalid", ASHLR_PRO_TOKEN: "fixture-account-a",
      FIXTURE_STATUS: "200", FIXTURE_REPLY: JSON.stringify({ rules }), ...env,
    },
  });
  if (result.error) throw result.error;
  return result;
}

describe("Team policy through the PreToolUse hook group", () => {
  test("a tool denial takes precedence over confirmation and explains the block", () => {
    const result = run("Edit", { file_path: "review/notes" });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("edits blocked");
  });

  test("a matching shell rule blocks with its reason", () => {
    const result = run("Bash", { command: "remove fixture" });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("removals blocked");
  });

  test("a matching path requests confirmation from the host", () => {
    const result = run("Write", { file_path: "review/notes" });
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ hookSpecificOutput: {
      hookEventName: "PreToolUse", permissionDecision: "ask",
      permissionDecisionReason: expect.stringContaining("review/*"),
    } });
  });

  test.each(["Read", "mcp__ashlr-efficiency__ashlr__edit"])("allows unmatched and explicitly allowed tools (%s)", tool => {
    const result = run(tool, {});
    expect(result.status).toBe(0);
    expect(result.stdout).toBe("");
  });

  test.each([
    { FIXTURE_REPLY: JSON.stringify({ rules: { allow: [], deny: [], requireConfirm: [] } }) },
    { FIXTURE_REPLY: "invalid JSON" },
    { ASHLR_POLICY_ENFORCE: "0" },
  ])("empty policy, malformed response and kill switch pass silently (%j)", env => {
    const result = run("Edit", {}, env);
    expect(result.status).toBe(0);
    expect(result.stdout).toBe("");
  });

  test.each(["Edit", "Write", "MultiEdit"])("a path denial still blocks hidden files under minimatch 11 (%s)", tool => {
    // minimatch 11 stopped letting `?(secure)*` match a leading dot by default;
    // deny rules must keep blocking dotfiles as they did on minimatch 10.
    const reply = JSON.stringify({ rules: {
      allow: [], requireConfirm: [],
      deny: [{ match: "/etc/?(secure)*", kind: "path", reason: "etc blocked" }],
    } });
    const result = run(tool, { file_path: "/etc/.env" }, { FIXTURE_REPLY: reply });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("etc blocked");
  });

  test("the dotfile-aware path denial still lets unrelated hidden files through", () => {
    const reply = JSON.stringify({ rules: {
      allow: [], requireConfirm: [],
      deny: [{ match: "/etc/?(secure)*", kind: "path", reason: "etc blocked" }],
    } });
    const result = run("Write", { file_path: "/var/.env" }, { FIXTURE_REPLY: reply });
    expect(result.status).toBe(0);
    expect(result.stderr).not.toContain("etc blocked");
  });

  test("enforces a freshly fetched policy even when its cache cannot be written", () => {
    writeFileSync(join(home, ".ashlr"), "occupied");
    expect(run("Edit", {}).status).toBe(2);
  });

  test("offline fallback uses only the current account and policy service", () => {
    expect(run("Edit", {}).status).toBe(2);
    const offline = { FIXTURE_STATUS: "503" };
    expect(run("Edit", {}, offline).status).toBe(2);
    expect(run("Edit", {}, { ...offline, ASHLR_PRO_TOKEN: "fixture-account-b" }).status).toBe(0);
    expect(run("Edit", {}, { ...offline, ASHLR_API_URL: "https://other.invalid" }).status).toBe(0);
  });
});
