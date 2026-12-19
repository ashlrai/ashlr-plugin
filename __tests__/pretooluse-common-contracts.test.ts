/**
 * Behavior contracts for hooks/pretooluse-common.ts — the helpers every
 * PreToolUse hook runs on every Read/Grep/Edit call. These pin what the
 * hooks rely on: lenient payload parsing, the enforcement kill switch,
 * plugin-root containment, the deny/pass-through wire shapes and stable
 * nudge-variant selection.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { join, resolve, sep } from "path";
import { pathToFileURL } from "url";
import {
  NUDGE_READ_THRESHOLD,
  buildPassThrough,
  buildRedirectBlock,
  editSucceeded,
  enforcementDisabled,
  isInsidePluginRoot,
  nudgeVariantIndex,
  parsePayload,
  pluginRootFrom,
} from "../hooks/pretooluse-common";

const saved = { e: process.env.ASHLR_ENFORCE, n: process.env.ASHLR_NO_ENFORCE };
afterEach(() => {
  for (const [k, v] of [["ASHLR_ENFORCE", saved.e], ["ASHLR_NO_ENFORCE", saved.n]] as const) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

describe("enforcementDisabled", () => {
  test("is off by default and only ASHLR_ENFORCE=1 enables it", () => {
    delete process.env.ASHLR_ENFORCE;
    delete process.env.ASHLR_NO_ENFORCE;
    expect(enforcementDisabled()).toBe(true);
    process.env.ASHLR_ENFORCE = "true";
    expect(enforcementDisabled()).toBe(true);
    process.env.ASHLR_ENFORCE = "1";
    expect(enforcementDisabled()).toBe(false);
  });

  test("ASHLR_NO_ENFORCE=1 is a kill switch that beats ASHLR_ENFORCE=1", () => {
    process.env.ASHLR_ENFORCE = "1";
    process.env.ASHLR_NO_ENFORCE = "1";
    expect(enforcementDisabled()).toBe(true);
  });
});

describe("parsePayload", () => {
  test("empty and malformed input return null so the hook can fail open", () => {
    expect(parsePayload("")).toBeNull();
    expect(parsePayload("{not json")).toBeNull();
  });

  test("non-object JSON still yields an all-empty payload, never a throw", () => {
    for (const raw of ["null", "5", '"str"', "[]"]) {
      expect(parsePayload(raw)).toEqual({
        tool_name: "",
        file_path: "",
        pattern: "",
        search_path: "",
        command: "",
        bypass: false,
        old_string: "",
        new_string: "",
      });
    }
  });

  test("reads a Read call's tool name and file path", () => {
    const p = parsePayload(JSON.stringify({ tool_name: "Read", tool_input: { file_path: "/a/b.ts" } }));
    expect(p?.tool_name).toBe("Read");
    expect(p?.file_path).toBe("/a/b.ts");
  });

  test("accepts toolName and tool as alternate tool-name keys, in that order", () => {
    expect(parsePayload('{"toolName":"Grep"}')?.tool_name).toBe("Grep");
    expect(parsePayload('{"tool":"Edit"}')?.tool_name).toBe("Edit");
    expect(parsePayload('{"tool_name":"A","toolName":"B","tool":"C"}')?.tool_name).toBe("A");
  });

  test("`path` is a file path only for Read/Edit/Write; for Grep it is the search root", () => {
    for (const tool of ["Read", "Edit", "Write"]) {
      const p = parsePayload(JSON.stringify({ tool_name: tool, tool_input: { path: "/x/y" } }));
      expect(p?.file_path).toBe("/x/y");
    }
    const g = parsePayload(JSON.stringify({ tool_name: "Grep", tool_input: { pattern: "foo", path: "/src" } }));
    expect(g?.file_path).toBe("");
    expect(g?.search_path).toBe("/src");
    expect(g?.pattern).toBe("foo");
  });

  test("file_path wins over path", () => {
    const p = parsePayload(
      JSON.stringify({ tool_name: "Read", tool_input: { file_path: "/a", path: "/b" } }),
    );
    expect(p?.file_path).toBe("/a");
  });

  test("command falls back from command to cmd to top-level command/cmd", () => {
    expect(parsePayload('{"tool_input":{"command":"ls","cmd":"x"}}')?.command).toBe("ls");
    expect(parsePayload('{"tool_input":{"cmd":"pwd"}}')?.command).toBe("pwd");
    expect(parsePayload('{"command":"top"}')?.command).toBe("top");
    expect(parsePayload('{"cmd":"topcmd"}')?.command).toBe("topcmd");
  });

  test("only a literal true sets bypass; Edit strings are surfaced", () => {
    expect(parsePayload('{"tool_input":{"bypassSummary":true}}')?.bypass).toBe(true);
    expect(parsePayload('{"tool_input":{"bypassSummary":"true"}}')?.bypass).toBe(false);
    const e = parsePayload(
      JSON.stringify({ tool_name: "Edit", tool_input: { old_string: "a", new_string: "b" } }),
    );
    expect([e?.old_string, e?.new_string]).toEqual(["a", "b"]);
  });

  test("wrongly typed fields degrade to empty values", () => {
    const p = parsePayload(
      JSON.stringify({ tool_name: 7, tool_input: { file_path: 1, pattern: {}, command: [], old_string: null } }),
    );
    expect(p).toMatchObject({ tool_name: "", file_path: "", pattern: "", command: "", old_string: "" });
  });
});

describe("pluginRootFrom / isInsidePluginRoot", () => {
  test("pluginRootFrom resolves the parent of the hooks directory", () => {
    const hook = resolve(sep, "opt", "plugin", "hooks", "pretooluse-read.ts");
    expect(pluginRootFrom(pathToFileURL(hook).href)).toBe(resolve(sep, "opt", "plugin"));
  });

  test("contains the root itself and descendants", () => {
    const root = resolve(sep, "opt", "plugin");
    expect(isInsidePluginRoot(root, root)).toBe(true);
    expect(isInsidePluginRoot(join(root, "hooks", "a.ts"), root)).toBe(true);
  });

  test("a sibling that merely shares the name prefix is outside", () => {
    const root = resolve(sep, "opt", "plugin");
    expect(isInsidePluginRoot(root + "-evil", root)).toBe(false);
    expect(isInsidePluginRoot(join(sep, "opt"), root)).toBe(false);
  });

  test("empty path is never inside", () => {
    expect(isInsidePluginRoot("", join(sep, "opt", "plugin"))).toBe(false);
  });
});

describe("hook output shapes", () => {
  test("buildRedirectBlock emits the PreToolUse deny contract with the reason verbatim", () => {
    expect(buildRedirectBlock("use ashlr__read")).toEqual({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: "use ashlr__read",
      },
    });
  });

  test("buildPassThrough carries no decision and no context", () => {
    expect(buildPassThrough()).toEqual({ hookSpecificOutput: { hookEventName: "PreToolUse" } });
  });

  test("the Read nudge threshold is 2 KiB", () => {
    expect(NUDGE_READ_THRESHOLD).toBe(2048);
  });
});

describe("nudgeVariantIndex", () => {
  test("is deterministic per key and always within [0, count)", () => {
    for (const key of ["", "a", "/very/long/path/to/file.ts", "日本語", "x".repeat(5000)]) {
      for (const count of [1, 2, 3, 4, 7]) {
        const i = nudgeVariantIndex(key, count);
        expect(Number.isInteger(i)).toBe(true);
        expect(i).toBeGreaterThanOrEqual(0);
        expect(i).toBeLessThan(count);
        expect(nudgeVariantIndex(key, count)).toBe(i);
      }
    }
  });

  test("a non-positive count yields 0 rather than NaN", () => {
    expect(nudgeVariantIndex("k", 0)).toBe(0);
    expect(nudgeVariantIndex("k", -3)).toBe(0);
  });

  test("different keys spread across variants", () => {
    const seen = new Set<number>();
    for (let i = 0; i < 50; i++) seen.add(nudgeVariantIndex(`file-${i}.ts`, 4));
    expect(seen.size).toBeGreaterThan(1);
  });
});

describe("editSucceeded", () => {
  test("no response means success", () => {
    expect(editSucceeded(undefined)).toBe(true);
    expect(editSucceeded({})).toBe(true);
  });

  test("either error flag means failure", () => {
    expect(editSucceeded({ isError: true })).toBe(false);
    expect(editSucceeded({ is_error: true })).toBe(false);
    expect(editSucceeded({ isError: true, success: true })).toBe(false);
  });

  test("a boolean success field decides otherwise", () => {
    expect(editSucceeded({ success: false })).toBe(false);
    expect(editSucceeded({ success: true })).toBe(true);
    expect(editSucceeded({ success: "no" })).toBe(true);
  });
});
