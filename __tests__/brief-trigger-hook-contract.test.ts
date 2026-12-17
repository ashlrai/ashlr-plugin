/**
 * Behavior tests for hooks/userpromptsubmit-brief-trigger.ts, the
 * UserPromptSubmit hook that toggles ashlr-brief from natural-language
 * phrases. It runs on every prompt the user types, so the contract is:
 * always exit 0 with a valid UserPromptSubmit JSON body, persist the level
 * to ~/.ashlr/brief.json only on a real change, and confirm the change in
 * additionalContext. brief-skill.test.ts covers the basic phrase table;
 * these run the real hook as a subprocess and pin the phrase edge cases.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { detectToggle } from "../hooks/userpromptsubmit-brief-trigger.ts";

const HOOK = resolve(import.meta.dir, "..", "hooks", "userpromptsubmit-brief-trigger.ts");

let home: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "brief-trigger-"));
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

function runHook(stdin: string) {
  const env: Record<string, string> = { HOME: home, USERPROFILE: home, PATH: process.env.PATH ?? "" };
  if (process.env.TMPDIR) env.TMPDIR = process.env.TMPDIR;
  const res = Bun.spawnSync({
    cmd: [process.execPath, HOOK],
    env,
    stdin: new TextEncoder().encode(stdin),
    stdout: "pipe",
    stderr: "pipe",
    timeout: 15_000,
  });
  const out = JSON.parse(res.stdout.toString()) as {
    hookSpecificOutput: { hookEventName: string; additionalContext?: string };
  };
  return { code: res.exitCode, out: out.hookSpecificOutput };
}

const prompt = (p: string) => JSON.stringify({ prompt: p });
const configPath = () => join(home, ".ashlr", "brief.json");
const config = () => JSON.parse(readFileSync(configPath(), "utf-8")) as Record<string, unknown>;

describe("brief-trigger hook · subprocess contract", () => {
  test("an ordinary prompt passes through: no context, no config written", () => {
    const res = runHook(prompt("refactor the parser"));
    expect(res.code).toBe(0);
    expect(res.out).toEqual({ hookEventName: "UserPromptSubmit" });
    expect(existsSync(configPath())).toBe(false);
  });

  test("an activation phrase persists the level and confirms it", () => {
    const res = runHook(prompt("please be brief from here on"));
    expect(res.code).toBe(0);
    expect(res.out.additionalContext).toContain('activated at level "standard"');
    expect(config()).toMatchObject({ level: "standard", source: "user" });
    expect(typeof config().setAt).toBe("string");
  });

  test("an explicit level wins over the default level", () => {
    runHook(prompt("brief on lite"));
    expect(config().level).toBe("lite");
  });

  test("repeating the current level is a silent no-op that leaves the file alone", () => {
    runHook(prompt("be brief"));
    const before = readFileSync(configPath(), "utf-8");
    const res = runHook(prompt("be terse"));
    expect(res.out.additionalContext).toBeUndefined();
    expect(readFileSync(configPath(), "utf-8")).toBe(before);
  });

  test("a deactivation phrase turns brief off and says so", () => {
    runHook(prompt("be brief"));
    const res = runHook(prompt("stop being brief"));
    expect(res.out.additionalContext).toContain("disabled");
    expect(config().level).toBe("off");
  });

  test("turning off when already off (no config yet) writes nothing", () => {
    const res = runHook(prompt("brief off"));
    expect(res.out.additionalContext).toBeUndefined();
    expect(existsSync(configPath())).toBe(false);
  });

  test("a corrupt brief.json counts as off and is replaced on activation", () => {
    mkdirSync(join(home, ".ashlr"), { recursive: true });
    writeFileSync(configPath(), "{ nope");
    runHook(prompt("be brief"));
    expect(config().level).toBe("standard");
  });

  test.each([
    ["empty stdin", ""],
    ["malformed JSON", "not json"],
    ["non-string prompt", JSON.stringify({ prompt: 42 })],
  ])("%s exits 0 with a bare UserPromptSubmit body", (_label, stdin) => {
    const res = runHook(stdin);
    expect(res.code).toBe(0);
    expect(res.out).toEqual({ hookEventName: "UserPromptSubmit" });
  });
});

describe("brief-trigger · phrase edge cases", () => {
  // "brief mode on" is a documented activation phrase, so its mirror must
  // turn brief off rather than fall through as "no toggle".
  test.each(["brief mode off", "turn brief mode off please", "/brief off"])("%s turns brief off", (p) => {
    expect(detectToggle(p)?.level).toBe("off");
  });

  // A negated request must never activate brief mode.
  test.each(["don't be brief, explain it fully", "do not be terse here", "dont be brief"])(
    "%s turns brief off instead of on",
    (p) => {
      expect(detectToggle(p)?.level).toBe("off");
    },
  );

  test("tl;dr spelling activates concise", () => {
    expect(detectToggle("tl;dr please")?.level).toBe("concise");
  });

  test("explicit level via /brief on concise", () => {
    expect(detectToggle("/brief on concise")?.level).toBe("concise");
  });

  test("words that merely contain a trigger do not fire", () => {
    expect(detectToggle("the briefing covered normalmode configs")).toBeNull();
  });
});
