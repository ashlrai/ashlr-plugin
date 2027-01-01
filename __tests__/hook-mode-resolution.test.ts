/**
 * Behavior contracts for how hooks decide their mode (redirect | nudge | off)
 * and how they read a tool payload. Users set these through env vars and
 * ~/.ashlr/{config,settings}.json, so the documented priority order is the
 * contract.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import {
  getConfiguredHookMode,
  getHookMode,
  getHookModeFor,
  isRedirectEnabled,
  payloadFrom,
} from "../hooks/pretooluse-common";

const ENV_KEYS = ["ASHLR_HOOK_MODE", "ASHLR_MCP_HOST", "ASHLR_CODEX_HOOK_MODE"] as const;
const saved: Record<string, string | undefined> = {};
let home: string;

function writeAshlr(file: "config.json" | "settings.json", body: unknown): void {
  mkdirSync(join(home, ".ashlr"), { recursive: true });
  writeFileSync(join(home, ".ashlr", file), typeof body === "string" ? body : JSON.stringify(body));
}

beforeEach(() => {
  for (const k of ENV_KEYS) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
  home = mkdtempSync(join(tmpdir(), "ashlr-hookmode-"));
});
afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  rmSync(home, { recursive: true, force: true });
});

describe("getHookMode", () => {
  test("defaults to redirect with no config at all", () => {
    expect(getHookMode(home)).toBe("redirect");
  });

  test("config.json hookMode applies and is normalized (case, whitespace)", () => {
    writeAshlr("config.json", { hookMode: "  NuDge " });
    expect(getHookMode(home)).toBe("nudge");
  });

  test("an unknown or non-string hookMode falls back to the default", () => {
    writeAshlr("config.json", { hookMode: "aggressive" });
    expect(getHookMode(home)).toBe("redirect");
    writeAshlr("config.json", { hookMode: 3 });
    expect(getHookMode(home)).toBe("redirect");
  });

  test("malformed config.json never throws", () => {
    writeAshlr("config.json", "{not json");
    expect(getHookMode(home)).toBe("redirect");
  });

  test("ASHLR_HOOK_MODE beats config.json", () => {
    writeAshlr("config.json", { hookMode: "off" });
    process.env.ASHLR_HOOK_MODE = "nudge";
    expect(getHookMode(home)).toBe("nudge");
  });

  test("legacy settings.json toolRedirect:false means off; config.json hookMode wins over it", () => {
    writeAshlr("settings.json", { toolRedirect: false });
    expect(isRedirectEnabled(home)).toBe(false);
    expect(getHookMode(home)).toBe("off");
    writeAshlr("config.json", { hookMode: "nudge" });
    expect(getHookMode(home)).toBe("nudge");
  });

  test("under the Codex CLI host the default is nudge, overridable by ASHLR_CODEX_HOOK_MODE", () => {
    process.env.ASHLR_MCP_HOST = "codex-cli";
    expect(getHookMode(home)).toBe("nudge");
    process.env.ASHLR_CODEX_HOOK_MODE = "off";
    expect(getHookMode(home)).toBe("off");
    process.env.ASHLR_CODEX_HOOK_MODE = "bogus";
    expect(getHookMode(home)).toBe("nudge");
  });
});

describe("getHookModeFor", () => {
  test("a per-hook override beats the global mode", () => {
    writeAshlr("config.json", { hookMode: "redirect", hookModes: { read: "off" } });
    expect(getHookModeFor("read", home)).toBe("off");
    expect(getHookModeFor("grep", home)).toBe("redirect");
  });

  test("settings.json overrides win over config.json overrides", () => {
    writeAshlr("config.json", { hookModes: { task: "off" } });
    writeAshlr("settings.json", { hookModes: { task: "nudge" } });
    expect(getHookModeFor("task", home)).toBe("nudge");
  });

  test("an invalid override in settings.json falls through to the valid one in config.json", () => {
    writeAshlr("settings.json", { hookModes: { task: "loud" } });
    writeAshlr("config.json", { hookModes: { task: "off" } });
    expect(getHookModeFor("task", home)).toBe("off");
  });

  test("ASHLR_HOOK_MODE is the global panic switch over per-hook overrides", () => {
    writeAshlr("settings.json", { hookModes: { read: "off" } });
    process.env.ASHLR_HOOK_MODE = "redirect";
    expect(getHookModeFor("read", home)).toBe("redirect");
  });

  test("a Codex-specific mode beats per-hook overrides; without one the overrides still apply", () => {
    writeAshlr("config.json", { hookModes: { read: "off" } });
    process.env.ASHLR_MCP_HOST = "codex-cli";
    expect(getHookModeFor("read", home)).toBe("off");
    process.env.ASHLR_CODEX_HOOK_MODE = "redirect";
    expect(getHookModeFor("read", home)).toBe("redirect");
  });
});

describe("getConfiguredHookMode", () => {
  test("the config file wins over a stale inherited env value", () => {
    writeAshlr("config.json", { hookMode: "off" });
    process.env.ASHLR_HOOK_MODE = "redirect";
    expect(getConfiguredHookMode(home)).toBe("off");
  });

  test("env is used when no config file exists, then the legacy switch, then the default", () => {
    process.env.ASHLR_HOOK_MODE = "nudge";
    expect(getConfiguredHookMode(home)).toBe("nudge");
    delete process.env.ASHLR_HOOK_MODE;
    expect(getConfiguredHookMode(home)).toBe("redirect");
    writeAshlr("settings.json", { toolRedirect: false });
    expect(getConfiguredHookMode(home)).toBe("off");
  });
});

describe("payloadFrom", () => {
  test("reads the standard Claude Code shape", () => {
    const p = payloadFrom({
      tool_name: "Edit",
      tool_input: { file_path: "/a/b.ts", old_string: "x", new_string: "y", bypassSummary: true },
    });
    expect(p).toMatchObject({ tool_name: "Edit", file_path: "/a/b.ts", old_string: "x", new_string: "y", bypass: true });
  });

  test("accepts toolName / tool aliases, in that order", () => {
    expect(payloadFrom({ toolName: "Read" }).tool_name).toBe("Read");
    expect(payloadFrom({ tool: "Grep" }).tool_name).toBe("Grep");
    expect(payloadFrom({ tool_name: "Bash", toolName: "Read" }).tool_name).toBe("Bash");
  });

  test("`path` is a file path only for Read, Edit and Write; for Grep it is the search path", () => {
    expect(payloadFrom({ tool_name: "Read", tool_input: { path: "/f" } }).file_path).toBe("/f");
    const grep = payloadFrom({ tool_name: "Grep", tool_input: { path: "/dir", pattern: "foo" } });
    expect(grep.file_path).toBe("");
    expect(grep.search_path).toBe("/dir");
    expect(grep.pattern).toBe("foo");
  });

  test("command comes from command, then cmd, then top-level command/cmd", () => {
    expect(payloadFrom({ tool_input: { command: "a", cmd: "b" } }).command).toBe("a");
    expect(payloadFrom({ tool_input: { cmd: "b" } }).command).toBe("b");
    expect(payloadFrom({ command: "c" }).command).toBe("c");
    expect(payloadFrom({ cmd: "d" }).command).toBe("d");
  });

  test("garbage input yields empty strings and bypass=false instead of throwing", () => {
    for (const bad of [null, undefined, 42, "str", { tool_input: { file_path: 5, pattern: {}, bypassSummary: "yes" } }]) {
      const p = payloadFrom(bad);
      expect(p.file_path).toBe("");
      expect(p.pattern).toBe("");
      expect(p.bypass).toBe(false);
    }
  });
});
