/**
 * Behavior tests for the registered ashlr__edit_structural tool: argument
 * validation, the cwd clamp, dry runs that never write, and what each
 * operation writes to disk. The planners have their own tests in
 * ast-refactor.test.ts; these pin the tool contract a model actually calls.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { getTool, type ToolResult } from "../servers/_tool-base";
import "../servers/edit-structural-server-handlers";

const ENV_KEYS = ["HOME", "CLAUDE_PROJECT_DIR", "ASHLR_ALLOW_PROJECT_PATHS", "ASHLR_STATS_SYNC"] as const;

let project: string;
let outside: string;
let home: string;
let previousCwd: string;
let previousEnv: Record<string, string | undefined>;

beforeEach(() => {
  previousCwd = process.cwd();
  previousEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  project = realpathSync(mkdtempSync(join(tmpdir(), "edit-structural-proj-")));
  outside = realpathSync(mkdtempSync(join(tmpdir(), "edit-structural-out-")));
  home = mkdtempSync(join(tmpdir(), "edit-structural-home-"));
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
  for (const d of [project, outside, home]) rmSync(d, { recursive: true, force: true });
});

async function call(args: Record<string, unknown>): Promise<ToolResult & { text: string }> {
  const tool = getTool("ashlr__edit_structural");
  if (!tool) throw new Error("ashlr__edit_structural is not registered");
  const result = await tool.handler(args, { env: process.env });
  return { ...result, text: result.content.map((c) => c.text).join("\n") };
}

function write(rel: string, body: string): string {
  const abs = join(project, rel);
  mkdirSync(join(abs, ".."), { recursive: true });
  writeFileSync(abs, body);
  return abs;
}

describe("ashlr__edit_structural · rename (default operation)", () => {
  const SRC = [
    "export function total(items: number[]) {",
    "  let sum = 0;",
    "  for (const i of items) sum += i;",
    "  return sum;",
    "}",
    "// sum is mentioned in a comment",
    'const label = "sum";',
    "",
  ].join("\n");

  test("renames identifiers but leaves strings and comments alone", async () => {
    const file = write("calc.ts", SRC);
    const res = await call({ path: "calc.ts", name: "sum", newName: "acc" });
    expect(res.isError).toBeFalsy();
    expect(res.text).toContain("rename value 'sum' → 'acc'");
    expect(res.text).toContain("3 occurrences updated");
    const after = readFileSync(file, "utf-8");
    expect(after).toContain("let acc = 0;");
    expect(after).toContain("return acc;");
    expect(after).toContain("// sum is mentioned in a comment");
    expect(after).toContain('const label = "sum";');
  });

  test("dryRun lists planned edits and leaves the file untouched", async () => {
    const file = write("calc.ts", SRC);
    const res = await call({ path: "calc.ts", name: "sum", newName: "acc", dryRun: true });
    expect(res.isError).toBeFalsy();
    expect(res.text).toContain("dry run");
    expect(res.text).toMatch(/\[\d+, \d+\] → 'acc'/);
    expect(readFileSync(file, "utf-8")).toBe(SRC);
  });

  test("offsets stay correct when non-ASCII text precedes the identifier", async () => {
    const src = 'const greeting = "héllo 🌍";\nexport const count = 1;\nexport const twice = count * 2;\n';
    const file = write("intl.ts", src);
    const res = await call({ path: "intl.ts", name: "count", newName: "total" });
    expect(res.isError).toBeFalsy();
    expect(readFileSync(file, "utf-8")).toBe(
      'const greeting = "héllo 🌍";\nexport const total = 1;\nexport const twice = total * 2;\n',
    );
  });

  test("missing required arguments are errors", async () => {
    write("calc.ts", SRC);
    for (const [args, field] of [
      [{ name: "sum", newName: "acc" }, "missing required argument: path"],
      [{ path: "calc.ts", newName: "acc" }, "missing required argument: name"],
      [{ path: "calc.ts", name: "sum" }, "missing required argument: newName"],
      [{ path: 42, name: "sum", newName: "acc" }, "missing required argument: path"],
    ] as const) {
      const res = await call(args);
      expect(res.isError).toBe(true);
      expect(res.text).toContain(field);
    }
  });

  test("refuses invalid target names and collisions without writing", async () => {
    const file = write("calc.ts", SRC);
    for (const newName of ["not-valid", "return", "items"]) {
      const res = await call({ path: "calc.ts", name: "sum", newName });
      expect(res.isError).toBe(true);
    }
    const missing = await call({ path: "calc.ts", name: "nope", newName: "other" });
    expect(missing.isError).toBe(true);
    expect(missing.text).toContain("no value-position identifier named 'nope'");
    expect(readFileSync(file, "utf-8")).toBe(SRC);
  });

  test("refuses unsupported file types", async () => {
    write("notes.md", "sum\n");
    const res = await call({ path: "notes.md", name: "sum", newName: "acc" });
    expect(res.isError).toBe(true);
    expect(res.text).toContain("unsupported language");
  });

  test("refuses paths outside the working directory", async () => {
    const victim = join(outside, "victim.ts");
    writeFileSync(victim, "export const sum = 1;\n");
    const res = await call({ path: victim, name: "sum", newName: "acc" });
    expect(res.isError).toBe(true);
    expect(readFileSync(victim, "utf-8")).toBe("export const sum = 1;\n");
  });

  test("records a saving under ashlr__edit_structural", async () => {
    write("calc.ts", SRC);
    const res = await call({ path: "calc.ts", name: "sum", newName: "acc" });
    expect(res.isError).toBeFalsy();
    const stats = JSON.parse(readFileSync(join(home, ".ashlr", "stats.json"), "utf-8"));
    expect(stats.lifetime.byTool["ashlr__edit_structural"].calls).toBe(1);
  });
});

describe("ashlr__edit_structural · rename-cross-file", () => {
  test("renames an exported symbol in the declaring file and its importers", async () => {
    const lib = write("src/lib.ts", "export function oldApi() { return 1; }\n");
    const user = write("src/user.ts", 'import { oldApi } from "./lib";\nexport const v = oldApi();\n');
    const res = await call({ operation: "rename-cross-file", rootDir: "src", name: "oldApi", newName: "newApi" });
    expect(res.isError).toBeFalsy();
    expect(res.text).toContain("2 files written");
    expect(readFileSync(lib, "utf-8")).toBe("export function newApi() { return 1; }\n");
    expect(readFileSync(user, "utf-8")).toBe('import { newApi } from "./lib";\nexport const v = newApi();\n');
  });

  test("dryRun names each file and writes nothing", async () => {
    const lib = write("src/lib.ts", "export function oldApi() { return 1; }\n");
    const res = await call({
      operation: "rename-cross-file", rootDir: "src", name: "oldApi", newName: "newApi", dryRun: true,
    });
    expect(res.isError).toBeFalsy();
    expect(res.text).toContain("dry run");
    expect(res.text).toContain(lib);
    expect(readFileSync(lib, "utf-8")).toBe("export function oldApi() { return 1; }\n");
  });

  test("requires rootDir, name and newName", async () => {
    for (const [args, msg] of [
      [{ name: "a", newName: "b" }, "missing required argument: rootDir"],
      [{ rootDir: "src", newName: "b" }, "missing required argument: name"],
      [{ rootDir: "src", name: "a" }, "missing required argument: newName"],
    ] as const) {
      const res = await call({ operation: "rename-cross-file", ...args });
      expect(res.isError).toBe(true);
      expect(res.text).toContain(msg);
    }
  });

  test("refuses a rootDir outside the working directory", async () => {
    writeFileSync(join(outside, "lib.ts"), "export const oldApi = 1;\n");
    const res = await call({ operation: "rename-cross-file", rootDir: outside, name: "oldApi", newName: "newApi" });
    expect(res.isError).toBe(true);
    expect(readFileSync(join(outside, "lib.ts"), "utf-8")).toBe("export const oldApi = 1;\n");
  });

  // Regression: `name` used to reach ripgrep as a bare positional argument,
  // so `--pre=<script>` made rg execute <script> once per candidate file.
  test("a flag-shaped name is rejected and never reaches ripgrep", async () => {
    write("src/lib.ts", "export const oldApi = 1;\n");
    const marker = join(outside, "ran");
    const script = join(outside, "pre.sh");
    writeFileSync(script, `#!/bin/sh\ntouch "${marker}"\ncat "$1"\n`, { mode: 0o755 });
    for (const name of [`--pre=${script}`, "-e", "--files"]) {
      const res = await call({ operation: "rename-cross-file", rootDir: "src", name, newName: "newApi" });
      expect(res.isError).toBe(true);
      expect(res.text).toContain("invalid name");
    }
    expect(existsSync(marker)).toBe(false);
  });
});

describe("ashlr__edit_structural · extract-function", () => {
  const SRC = "export function main() {\n  const a = 1;\n  const b = 2;\n  const c = a + b;\n  return c;\n}\n";

  test("extracts an expression into a new function and calls it", async () => {
    const file = write("main.ts", SRC);
    const start = SRC.indexOf("a + b");
    const res = await call({ operation: "extract-function", path: "main.ts", newName: "add", start, end: start + 5 });
    expect(res.isError).toBeFalsy();
    expect(res.text).toContain("written");
    const after = readFileSync(file, "utf-8");
    expect(after).toContain("function add(");
    expect(after).toMatch(/const c = add\(/);
  });

  test("dryRun leaves the file untouched", async () => {
    const file = write("main.ts", SRC);
    const start = SRC.indexOf("a + b");
    const res = await call({
      operation: "extract-function", path: "main.ts", newName: "add", start, end: start + 5, dryRun: true,
    });
    expect(res.isError).toBeFalsy();
    expect(res.text).toContain("dry run");
    expect(readFileSync(file, "utf-8")).toBe(SRC);
  });

  test("requires path, newName, start and end", async () => {
    write("main.ts", SRC);
    for (const [args, msg] of [
      [{ newName: "add", start: 0, end: 1 }, "missing required argument: path"],
      [{ path: "main.ts", start: 0, end: 1 }, "missing required argument: newName"],
      [{ path: "main.ts", newName: "add", end: 1 }, "missing required argument: start"],
      [{ path: "main.ts", newName: "add", start: 0 }, "missing required argument: end"],
    ] as const) {
      const res = await call({ operation: "extract-function", ...args });
      expect(res.isError).toBe(true);
      expect(res.text).toContain(msg);
    }
  });

  test("refuses unsupported shapes without writing", async () => {
    const file = write("main.ts", SRC);
    const ret = "return c;";
    const start = SRC.indexOf(ret);
    const res = await call({ operation: "extract-function", path: "main.ts", newName: "x", start, end: start + ret.length });
    expect(res.isError).toBe(true);
    expect(res.text).toContain("'return'");
    const empty = await call({ operation: "extract-function", path: "main.ts", newName: "x", start: 5, end: 5 });
    expect(empty.isError).toBe(true);
    expect(readFileSync(file, "utf-8")).toBe(SRC);
  });
});
