/**
 * Tool-call hints in error `fix:` lines are text the model copies verbatim
 * (`ashlr__ls {"path": "..."}`). They must stay valid JSON whatever the path
 * holds: a Windows path (`C:\Users\...`) or a quote in a folder name used to
 * produce an argument object that does not parse.
 *
 * describeToolFailure is the shared what/why/fix renderer behind every file
 * tool's ENOENT / ENOTDIR / EISDIR / ENOTEMPTY result, so it is pinned
 * directly; ashlr__edit_structural is pinned end to end through its handler.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describeToolFailure, getTool } from "../servers/_tool-base";
import "../servers/edit-structural-server-handlers";
import { buildNudgeContext } from "../hooks/pretooluse-common";

/** Every `<tool> {…}` call in `text`, with its argument object parsed. */
function calls(text: string, tool: string): unknown[] {
  const out: unknown[] = [];
  let from = 0;
  for (;;) {
    const at = text.indexOf(`${tool} {`, from);
    if (at < 0) return out;
    const open = at + tool.length + 1;
    let depth = 0;
    let inString = false;
    let end = open;
    for (; end < text.length; end++) {
      const c = text[end];
      if (inString) {
        if (c === "\\") end++;
        else if (c === '"') inString = false;
      } else if (c === '"') inString = true;
      else if (c === "{") depth++;
      else if (c === "}" && --depth === 0) break;
    }
    out.push(JSON.parse(text.slice(open, end + 1)));
    from = end + 1;
  }
}

function fsError(code: string, path: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`${code}: ${path}`), { code, path });
}

describe("describeToolFailure · ashlr__ls hints are valid JSON for any path", () => {
  const cases: Array<{ code: string; path: string; lsPath: string }> = [
    { code: "ENOENT", path: "C:\\Users\\dev\\proj\\src\\a.ts", lsPath: "C:\\Users\\dev\\proj\\src" },
    { code: "ENOTDIR", path: "C:\\proj\\file.txt\\child", lsPath: "C:\\proj\\file.txt" },
    { code: "EISDIR", path: "D:\\work\\src", lsPath: "D:\\work\\src" },
    { code: "ENOTEMPTY", path: 'build/out "old"', lsPath: 'build/out "old"' },
    { code: "ENOENT", path: '/tmp/we"ird/a.ts', lsPath: '/tmp/we"ird' },
  ];
  for (const { code, path, lsPath } of cases) {
    test(`${code} on ${path}`, () => {
      const failure = describeToolFailure("ashlr__read", fsError(code, path));
      expect(failure.expected).toBe(true);
      expect(calls(failure.text, "ashlr__ls")).toEqual([{ path: lsPath }]);
    });
  }
});

describe("ashlr__edit_structural · refusal hint round-trips its arguments", () => {
  let project: string;
  let previousCwd: string;
  let previousHome: string | undefined;

  beforeEach(() => {
    previousCwd = process.cwd();
    previousHome = process.env.HOME;
    project = realpathSync(mkdtempSync(join(tmpdir(), "copy-me-hint-")));
    process.env.HOME = mkdtempSync(join(tmpdir(), "copy-me-home-"));
    process.chdir(project);
  });
  afterEach(() => {
    process.chdir(previousCwd);
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    rmSync(project, { recursive: true, force: true });
  });

  test("rename-cross-file with no candidates suggests a grep that parses", async () => {
    // Windows forbids quotes in names; a nested folder there gives a backslash.
    const rootDir = process.platform === "win32" ? join("pkg", "src") : 'we"ird';
    mkdirSync(join(project, rootDir), { recursive: true });
    const tool = getTool("ashlr__edit_structural");
    if (!tool) throw new Error("ashlr__edit_structural is not registered");
    const result = await tool.handler(
      { operation: "rename-cross-file", rootDir, name: "missingSymbol", newName: "renamed" },
      { env: process.env },
    );
    const text = result.content.map((c) => c.text).join("\n");
    expect(result.isError).toBe(true);
    expect(calls(text, "ashlr__grep")).toEqual([{ pattern: "missingSymbol", cwd: rootDir }]);
  });
});

describe("PreToolUse Read nudge · the suggested ashlr__read call parses", () => {
  test("a large file whose name holds a quote", () => {
    const dir = mkdtempSync(join(tmpdir(), "copy-me-nudge-"));
    try {
      // Windows forbids quotes in names; there the temp path itself has backslashes.
      const file = join(dir, process.platform === "win32" ? "big.ts" : 'big "copy".ts');
      writeFileSync(file, "x".repeat(64 * 1024));
      const out = buildNudgeContext("Read", { file_path: file });
      const text = out?.hookSpecificOutput.additionalContext ?? "";
      const tool = text.match(/(\S*ashlr__read) \{/)?.[1];
      expect(tool).toBeDefined();
      expect(calls(text, tool!)).toEqual([{ path: file }]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("source guard", () => {
  test('no server or hook hint interpolates a raw value into a JSON string ("${…}")', () => {
    const { execFileSync } = require("node:child_process") as typeof import("node:child_process");
    const files = execFileSync("git", ["ls-files", "servers", "hooks", "scripts"], { encoding: "utf-8" })
      .split("\n")
      .filter((f) => /\.(ts|mjs)$/.test(f));
    const raw = /[{,] ?"[A-Za-z_]+": "\$\{/;
    const offenders: string[] = [];
    for (const f of files) {
      readFileSync(f, "utf-8").split("\n").forEach((line, i) => {
        if (raw.test(line)) offenders.push(`${f}:${i + 1}`);
      });
    }
    // Use ${JSON.stringify(value)} so quotes and backslashes are escaped.
    expect(offenders).toEqual([]);
  });
});
