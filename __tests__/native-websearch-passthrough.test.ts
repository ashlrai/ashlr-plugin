/**
 * Native WebSearch must reach Claude Code untouched.
 *
 * Regression: the default (redirect) PreToolUse chain denied every WebSearch
 * call and told the agent to call ashlr__websearch. An MCP tool cannot run
 * Claude Code's web search, so ashlr__websearch always returned zero results
 * plus a note to call WebSearch again, which was denied again. Users of the
 * plugin had no web search at all. The hook and the stub tool are gone; this
 * test runs the exact PreToolUse command from hooks/hooks.json to keep it so.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "child_process";
import { mkdtempSync, readFileSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join, resolve } from "path";

const ROOT = resolve(import.meta.dir, "..");

let home = "";
beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), "ashlr-websearch-pass-"));
});
afterAll(() => {
  rmSync(home, { recursive: true, force: true });
});

/** Split the hooks.json command into argv, honoring double quotes. */
function argvOf(command: string): string[] {
  const expanded = command.replaceAll("${CLAUDE_PLUGIN_ROOT}", ROOT);
  return [...expanded.matchAll(/"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2]!);
}

describe("native WebSearch", () => {
  test("the installed PreToolUse chain neither denies nor redirects it (default mode)", () => {
    const cfg = JSON.parse(readFileSync(join(ROOT, "hooks", "hooks.json"), "utf8")) as {
      hooks: { PreToolUse: Array<{ hooks: Array<{ command: string }> }> };
    };
    const [bin, ...args] = argvOf(cfg.hooks.PreToolUse[0]!.hooks[0]!.command);
    const env: Record<string, string | undefined> = { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_PLUGIN_ROOT: ROOT };
    delete env.ASHLR_HOOK_MODE;
    delete env.ASHLR_MCP_HOST;
    const r = spawnSync(bin!, args, {
      input: JSON.stringify({
        hook_event_name: "PreToolUse",
        tool_name: "WebSearch",
        tool_input: { query: "bun release notes" },
      }),
      encoding: "utf8",
      env,
      timeout: 30_000,
    });
    expect(r.status).toBe(0);
    const out = r.stdout.trim();
    const hso = out ? (JSON.parse(out) as { hookSpecificOutput?: Record<string, unknown> }).hookSpecificOutput : undefined;
    expect(hso?.permissionDecision).toBeUndefined();
    expect(out).not.toContain("ashlr__websearch");
  });

  test("no advertised tool claims to replace WebSearch", () => {
    const catalog = JSON.parse(readFileSync(join(ROOT, "servers", "_tool-catalog.json"), "utf8")) as Array<{
      name: string;
      description: string;
    }>;
    expect(catalog.map((t) => t.name)).not.toContain("ashlr__websearch");
    for (const t of catalog) expect(t.description).not.toMatch(/instead of WebSearch/i);
  });
});
