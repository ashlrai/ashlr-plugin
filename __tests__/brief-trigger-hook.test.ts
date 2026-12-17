/**
 * hooks/userpromptsubmit-brief-trigger.ts runs on every prompt a user sends
 * and persists ~/.ashlr/brief.json. These tests drive the real hook process
 * (stdin payload in, hook JSON out, file on disk) to pin its public contract.
 *
 * Regression: "brief on" without "mode" and a bare "brief <level>" used to
 * toggle, so prompts like "give me a brief on the auth flow" or "write a brief
 * standard operating procedure" silently switched the user into brief mode
 * for every later session.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join, resolve } from "path";
import { detectToggle } from "../hooks/userpromptsubmit-brief-trigger.ts";

const HOOK = resolve(import.meta.dir, "..", "hooks", "userpromptsubmit-brief-trigger.ts");

let home = "";
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "ashlr-brief-trigger-"));
});
afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

const cfgPath = () => join(home, ".ashlr", "brief.json");
const readCfg = () => JSON.parse(readFileSync(cfgPath(), "utf-8")) as { level: string; source: string; setAt: string };

function runHook(stdin: string): { status: number | null; ctx: string | undefined; event: string } {
  const r = spawnSync(process.execPath, [HOOK], {
    input: stdin,
    encoding: "utf8",
    env: { ...process.env, HOME: home, USERPROFILE: home },
    timeout: 15_000,
  });
  const out = JSON.parse(r.stdout) as { hookSpecificOutput: { hookEventName: string; additionalContext?: string } };
  return { status: r.status, ctx: out.hookSpecificOutput.additionalContext, event: out.hookSpecificOutput.hookEventName };
}

const prompt = (p: string) => JSON.stringify({ prompt: p });

describe("brief trigger hook · turning brief mode on and off", () => {
  test("'be brief' persists standard level and confirms it to the model", () => {
    const r = runHook(prompt("please be brief from now on"));
    expect(r.status).toBe(0);
    expect(r.event).toBe("UserPromptSubmit");
    expect(r.ctx).toContain('activated at level "standard"');
    expect(r.ctx).toContain("stop being brief");
    const cfg = readCfg();
    expect(cfg.level).toBe("standard");
    expect(cfg.source).toBe("user");
    expect(Number.isNaN(Date.parse(cfg.setAt))).toBe(false);
  });

  test("repeating the same request changes nothing and says nothing", () => {
    runHook(prompt("be brief"));
    const before = readFileSync(cfgPath(), "utf-8");
    const r = runHook(prompt("be brief"));
    expect(r.status).toBe(0);
    expect(r.ctx).toBeUndefined();
    expect(readFileSync(cfgPath(), "utf-8")).toBe(before);
  });

  test("'stop being brief' turns it off and says full verbosity is back", () => {
    runHook(prompt("tldr"));
    expect(readCfg().level).toBe("concise");
    const r = runHook(prompt("ok, stop being brief"));
    expect(r.ctx).toContain("disabled");
    expect(readCfg().level).toBe("off");
  });

  test("the slash command form with a level is honored", () => {
    runHook(prompt("/ashlr-brief on concise"));
    expect(readCfg().level).toBe("concise");
    runHook(prompt("/ashlr-brief off"));
    expect(readCfg().level).toBe("off");
  });

  test("'stop being brief' with no saved setting is a no-op (already off)", () => {
    const r = runHook(prompt("stop being brief"));
    expect(r.ctx).toBeUndefined();
    expect(existsSync(cfgPath())).toBe(false);
  });

  test("a corrupt brief.json counts as off and is replaced", () => {
    mkdirSync(join(home, ".ashlr"), { recursive: true });
    writeFileSync(cfgPath(), "{not json");
    const r = runHook(prompt("fewer tokens please"));
    expect(r.ctx).toContain("activated");
    expect(readCfg().level).toBe("standard");
  });
});

describe("brief trigger hook · ordinary prompts never toggle", () => {
  test.each([
    "give me a brief on the auth flow",
    "write a brief standard operating procedure for deploys",
    "add a brief lite-mode note to the README",
    "summarize this function",
  ])("%s", (text) => {
    expect(detectToggle(text)).toBeNull();
    const r = runHook(prompt(text));
    expect(r.status).toBe(0);
    expect(r.ctx).toBeUndefined();
    expect(existsSync(cfgPath())).toBe(false);
  });
});

describe("brief trigger hook · bad input never blocks the prompt", () => {
  test.each([
    ["empty stdin", ""],
    ["malformed JSON", "{prompt:"],
    ["missing prompt", JSON.stringify({ session_id: "x" })],
    ["non-string prompt", JSON.stringify({ prompt: 42 })],
  ])("%s → exit 0, empty UserPromptSubmit output, nothing written", (_label, stdin) => {
    const r = runHook(stdin);
    expect(r.status).toBe(0);
    expect(r.event).toBe("UserPromptSubmit");
    expect(r.ctx).toBeUndefined();
    expect(existsSync(cfgPath())).toBe(false);
  });
});

describe("detectToggle · documented phrases", () => {
  test.each([
    ["brief mode on", "standard"],
    ["/brief on", "standard"],
    ["/ashlr-brief on", "standard"],
    ["brief = lite", "lite"],
    ["brief on concise", "concise"],
    ["brief mode on lite", "lite"],
    ["less tokens", "standard"],
    ["be terse", "standard"],
    ["TL;DR", "concise"],
    ["brief off", "off"],
    ["verbose mode", "off"],
  ])("%s → %s", (text, level) => {
    expect(detectToggle(text)?.level as string | undefined).toBe(level);
  });
});
