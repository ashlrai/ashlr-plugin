import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join, resolve } from "path";

import { findRepoRoot, isSkillEnabled, readSkillConfig, skillConfigPaths } from "../hooks/_skill-config";

const ROOT = resolve(import.meta.dir, "..");
const dirs: string[] = [];

function tmp(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}

function writeCfg(root: string, key: string, body: string): void {
  mkdirSync(join(root, ".ashlr"), { recursive: true });
  writeFileSync(join(root, ".ashlr", `${key}.json`), body);
}

afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("_skill-config", () => {
  test("readSkillConfig: missing → null, malformed → null, valid → parsed", () => {
    const d = tmp("ashlr-skillcfg-");
    expect(readSkillConfig(join(d, "nope.json"), "test")).toBeNull();
    writeFileSync(join(d, "bad.json"), "{not json");
    expect(readSkillConfig(join(d, "bad.json"), "test")).toBeNull();
    writeFileSync(join(d, "ok.json"), JSON.stringify({ enabled: true }));
    expect(readSkillConfig<{ enabled: boolean }>(join(d, "ok.json"), "test")).toEqual({ enabled: true });
  });

  test("findRepoRoot walks up to the nearest package.json", () => {
    const repo = tmp("ashlr-skillcfg-repo-");
    writeFileSync(join(repo, "package.json"), "{}");
    const nested = join(repo, "a", "b");
    mkdirSync(nested, { recursive: true });
    expect(findRepoRoot(nested)).toBe(repo);
  });

  test("skillConfigPaths resolves project and user paths", () => {
    const homeDir = tmp("ashlr-skillcfg-home-");
    const cwd = tmp("ashlr-skillcfg-cwd-");
    writeFileSync(join(cwd, "package.json"), "{}");
    expect(skillConfigPaths("search", { homeDir, cwd })).toEqual({
      project: join(cwd, ".ashlr", "search.json"),
      user: join(homeDir, ".ashlr", "search.json"),
    });
  });

  test("project-level false overrides user-level true", () => {
    const homeDir = tmp("ashlr-skillcfg-home-");
    const cwd = tmp("ashlr-skillcfg-cwd-");
    writeFileSync(join(cwd, "package.json"), "{}");
    writeCfg(homeDir, "search", JSON.stringify({ enabled: true }));
    writeCfg(cwd, "search", JSON.stringify({ enabled: false }));
    expect(isSkillEnabled("search", { homeDir, cwd })).toBe(false);
  });

  test("malformed project config falls through to user config", () => {
    const homeDir = tmp("ashlr-skillcfg-home-");
    const cwd = tmp("ashlr-skillcfg-cwd-");
    writeFileSync(join(cwd, "package.json"), "{}");
    writeCfg(homeDir, "search", JSON.stringify({ enabled: true }));
    writeCfg(cwd, "search", "{oops");
    expect(isSkillEnabled("search", { homeDir, cwd })).toBe(true);
  });
});

describe("SessionStart skill hooks: stdout contract", () => {
  function runHook(file: string, homeDir: string, cwd: string): unknown {
    const proc = Bun.spawnSync(["bun", join(ROOT, "hooks", file)], {
      cwd,
      env: { ...process.env, HOME: homeDir, ASHLR_ECO: "" },
    });
    expect(proc.exitCode).toBe(0);
    return JSON.parse(proc.stdout.toString());
  }

  test("disabled hook emits a bare SessionStart envelope", () => {
    const homeDir = tmp("ashlr-skillcfg-home-");
    const cwd = tmp("ashlr-skillcfg-cwd-");
    writeFileSync(join(cwd, "package.json"), "{}");
    expect(runHook("sessionstart-search.ts", homeDir, cwd)).toEqual({
      hookSpecificOutput: { hookEventName: "SessionStart" },
    });
  });

  test("enabled hook emits its ruleset as additionalContext", () => {
    const homeDir = tmp("ashlr-skillcfg-home-");
    const cwd = tmp("ashlr-skillcfg-cwd-");
    writeFileSync(join(cwd, "package.json"), "{}");
    writeCfg(homeDir, "lean-tools", JSON.stringify({ enabled: true }));
    const out = runHook("sessionstart-lean-tools.ts", homeDir, cwd) as {
      hookSpecificOutput: { hookEventName: string; additionalContext?: string };
    };
    expect(out.hookSpecificOutput.hookEventName).toBe("SessionStart");
    expect(out.hookSpecificOutput.additionalContext).toContain("[ashlr-lean-tools]");
  });

  test("brief hook emits the active level", () => {
    const homeDir = tmp("ashlr-skillcfg-home-");
    const cwd = tmp("ashlr-skillcfg-cwd-");
    writeFileSync(join(cwd, "package.json"), "{}");
    writeCfg(homeDir, "brief", JSON.stringify({ level: "concise" }));
    const out = runHook("sessionstart-brief.ts", homeDir, cwd) as {
      hookSpecificOutput: { additionalContext?: string };
    };
    expect(out.hookSpecificOutput.additionalContext).toContain("[ashlr-brief: concise]");
  });
});

describe("defineRulesetHook", () => {
  test("returns the ruleset and a disabled decide() by default", async () => {
    const { defineRulesetHook } = await import("../hooks/_skill-config");
    const home = mkdtempSync(join(tmpdir(), "ruleset-hook-"));
    const hook = defineRulesetHook("unit-test-skill", "RULES");
    expect(hook.buildAdditionalContext()).toBe("RULES");
    expect(hook.isEnabled({ homeDir: home, cwd: home })).toBe(false);
    mkdirSync(join(home, ".ashlr"), { recursive: true });
    writeFileSync(join(home, ".ashlr", "unit-test-skill.json"), JSON.stringify({ enabled: true }));
    expect(hook.isEnabled({ homeDir: home, cwd: home })).toBe(true);
    rmSync(home, { recursive: true, force: true });
  });
});
