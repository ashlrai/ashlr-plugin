/**
 * The last error surfaces that answered with bare text: ashlr__edit_structural
 * refusals and the legacy composite-server ashlr__edit throws now carry the
 * shared what/why/fix shape, and the four script entry points route failures
 * through cli-errors' formatError/exitWithError instead of raw stacks.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { describeToolFailure, getTool, type ToolResult } from "../servers/_tool-base";
import "../servers/edit-structural-server-handlers";
import { ashlrEdit } from "../servers/efficiency-files";

const ROOT = resolve(import.meta.dir, "..");
const STACK_FRAME = /\n\s+at .*:\d+:\d+\)?/;
const ENV_KEYS = ["HOME", "CLAUDE_PROJECT_DIR", "ASHLR_ALLOW_PROJECT_PATHS", "ASHLR_STATS_SYNC"] as const;

let project: string;
let home: string;
let previousCwd: string;
let previousEnv: Record<string, string | undefined>;

beforeEach(() => {
  previousCwd = process.cwd();
  previousEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  project = realpathSync(mkdtempSync(join(tmpdir(), "errmsg-proj-")));
  home = mkdtempSync(join(tmpdir(), "errmsg-home-"));
  process.env.HOME = home;
  process.env.ASHLR_STATS_SYNC = "1";
  delete process.env.CLAUDE_PROJECT_DIR;
  delete process.env.ASHLR_ALLOW_PROJECT_PATHS;
  process.chdir(project);
});

afterEach(() => {
  process.chdir(previousCwd);
  for (const k of ENV_KEYS) {
    if (previousEnv[k] === undefined) delete process.env[k];
    else process.env[k] = previousEnv[k];
  }
  for (const d of [project, home]) rmSync(d, { recursive: true, force: true });
});

async function callStructural(args: Record<string, unknown>): Promise<ToolResult & { text: string }> {
  const tool = getTool("ashlr__edit_structural");
  if (!tool) throw new Error("ashlr__edit_structural is not registered");
  const result = await tool.handler(args, { env: process.env });
  return { ...result, text: result.content.map((c) => c.text).join("\n") };
}

/** `<name>: <what>` then why and fix lines, no stack. */
function expectActionable(text: string, name: string, what: string, fix: string) {
  expect(text).toStartWith(`${name}: ${what}\n`);
  expect(text).toContain("\n  why: ");
  expect(text).toContain("\n  fix: ");
  expect(text).toContain(fix);
  expect(text).not.toMatch(STACK_FRAME);
}

describe("ashlr__edit_structural refusals are actionable", () => {
  test("a rename missing arguments lists them and shows a full call", async () => {
    const res = await callStructural({ name: "sum", newName: "acc" });
    expect(res.isError).toBe(true);
    expectActionable(res.text, "ashlr__edit_structural", "missing required argument: path", '"path": "src/a.ts"');
  });

  test("a cross-file rename missing arguments names all three requirements", async () => {
    const res = await callStructural({ operation: "rename-cross-file", newName: "b" });
    expect(res.isError).toBe(true);
    expectActionable(
      res.text,
      "ashlr__edit_structural",
      "missing required arguments: rootDir, name",
      '"rootDir": "src"',
    );
  });

  test("an extract missing the byte range says how to find offsets", async () => {
    const res = await callStructural({ operation: "extract-function", path: "main.ts", newName: "x" });
    expect(res.isError).toBe(true);
    expectActionable(
      res.text,
      "ashlr__edit_structural",
      "missing required arguments: start, end",
      "ashlr__read",
    );
  });

  test("extract on an unsupported file type names the wired grammars", async () => {
    writeFileSync(join(project, "notes.md"), "sum\n");
    const res = await callStructural({ operation: "extract-function", path: "notes.md", newName: "x", start: 0, end: 3 });
    expect(res.isError).toBe(true);
    expectActionable(res.text, "ashlr__edit_structural", "unsupported language — no grammar is wired for notes.md", ".ts/.tsx/.js/.jsx");
  });

  test("a planner refusal keeps the reason and gives the check command", async () => {
    writeFileSync(join(project, "calc.ts"), "export const sum = 1;\n");
    const res = await callStructural({ path: "calc.ts", name: "nope", newName: "other" });
    expect(res.isError).toBe(true);
    expect(res.text).toContain("no value-position identifier named 'nope'");
    expect(res.text).toContain("\n  why: the rename planner refused the edit and nothing was written");
    expect(res.text).toContain('fix: confirm the symbol exists with ashlr__grep {"pattern": "nope", "cwd": "calc.ts"}');
  });

  test("an extract planner refusal keeps the reason", async () => {
    writeFileSync(join(project, "main.ts"), "export const x = 1;\n");
    const res = await callStructural({ operation: "extract-function", path: "main.ts", newName: "y", start: 5, end: 5 });
    expect(res.isError).toBe(true);
    expect(res.text).toContain("\n  why: the extract planner refused this range and nothing was written");
    expect(res.text).toContain("\n  fix: ");
  });
});

describe("legacy composite-server ashlr__edit errors", () => {
  async function editError(args: { path: string; search: string; replace: string; strict?: boolean }): Promise<string> {
    try {
      await ashlrEdit(args);
    } catch (err) {
      const f = describeToolFailure("ashlr__edit", err);
      expect(f.expected).toBe(true);
      return f.text;
    }
    throw new Error("expected ashlrEdit to fail");
  }

  test("an empty search string explains why it must not be empty", async () => {
    const text = await editError({ path: "a.ts", search: "", replace: "x" });
    expectActionable(text, "ashlr__edit", "'search' must not be empty", "use ashlr__write");
  });

  test("a strict miss names the file, shows near-matches, and gives the re-read command", async () => {
    writeFileSync(join(project, "a.ts"), "export const greeting = 'hello world';\n");
    const text = await editError({ path: "a.ts", search: "export const greetng = 'hello world';", replace: "y" });
    expectActionable(text, "ashlr__edit", "no match for search string in a.ts (strict mode)", 'ashlr__read {"path": "a.ts"}');
    expect(text).toContain("Closest lines in file");
  });

  test("a non-strict miss just names the file and the re-read command", async () => {
    writeFileSync(join(project, "a.ts"), "const x = 1;\n");
    const text = await editError({ path: "a.ts", search: "does not exist", replace: "y", strict: false });
    expectActionable(text, "ashlr__edit", "search string not found in a.ts", 'ashlr__read {"path": "a.ts"}');
  });

  test("multiple matches say how to disambiguate", async () => {
    writeFileSync(join(project, "b.ts"), "const x = 1;\nconst x = 2;\n");
    const text = await editError({ path: "b.ts", search: "const x = ", replace: "y" });
    expectActionable(text, "ashlr__edit", "search string matched 2 times in b.ts", "until it is unique");
    expect(text).toContain("strict:false");
  });
});

describe("script entry points route through the shared error formatter", () => {
  // Triggering these failures takes real fixtures; assert each entry point is
  // wired to cli-errors so a failure lands in the actionable shape the helper
  // (already covered in script-errors.test.ts) produces.
  test("gen-tool-catalog replaces the raw stack print", () => {
    const src = readFileSync(join(ROOT, "scripts", "gen-tool-catalog.ts"), "utf-8");
    expect(src).toContain('exitWithError("ashlr gen-tool-catalog"');
    expect(src).not.toContain("err.stack");
  });

  test("genome-refresh-worker formats instead of 'fatal:'", () => {
    const src = readFileSync(join(ROOT, "scripts", "genome-refresh-worker.ts"), "utf-8");
    expect(src).toContain('formatError(err, debugEnabled(), "ashlr genome-refresh")');
    expect(src).not.toContain("fatal:");
  });

  test("errors-report writes failures to stderr, not stdout", () => {
    const src = readFileSync(join(ROOT, "scripts", "errors-report.ts"), "utf-8");
    expect(src).toContain('"ashlr errors-report"');
    expect(src).toContain("process.stderr.write(formatError");
    expect(src).not.toContain("errors-report failed");
  });

  test("bench-orchestrate uses exitWithError", () => {
    const src = readFileSync(join(ROOT, "scripts", "bench-orchestrate.ts"), "utf-8");
    expect(src).toContain('exitWithError("ashlr bench-orchestrate"');
    expect(src).not.toContain("bench-orchestrate failed:");
  });
});
