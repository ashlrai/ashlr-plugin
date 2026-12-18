/**
 * rename-file-handler.test.ts — behavior tests for the REGISTERED
 * ashlr__rename_file tool: the contract a model gets through tools/call.
 *
 * rename-file.test.ts pins the planner and applier functions; every sibling
 * tool (ashlr__edit_structural, ashlr__notebook_edit,
 * ashlr__search_replace_regex) already has a suite that drives the
 * registered handler — ashlr__rename_file was the gap. These tests pin the
 * dispatch-level contract in servers/rename-file-server-handlers.ts:
 *
 *   - getTool("ashlr__rename_file") is registered with `from` and `to`
 *     required and dryRun/maxFiles/roots optional.
 *   - A successful rename returns a text result (not isError) whose summary
 *     names the move and counts importers; the file is moved and resolved
 *     importers are rewritten.
 *   - dryRun returns the plan text and changes nothing on disk.
 *   - Refusals and crashes come back as `isError: true` ToolResults via
 *     toErrorResult — the handler never throws.
 *   - A successful call records savings under "ashlr__rename_file" in
 *     ~/.ashlr/stats.json (the handler's own accounting side-effect).
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { getTool, type ToolResult } from "../servers/_tool-base";
import "../servers/rename-file-server-handlers";

const ENV_KEYS = ["HOME", "CLAUDE_PROJECT_DIR", "ASHLR_ALLOW_PROJECT_PATHS", "ASHLR_STATS_SYNC"] as const;

let project: string;
let outside: string;
let home: string;
let previousCwd: string;
let previousEnv: Record<string, string | undefined>;

beforeEach(() => {
  previousCwd = process.cwd();
  previousEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  project = realpathSync(mkdtempSync(join(tmpdir(), "rename-file-proj-")));
  outside = realpathSync(mkdtempSync(join(tmpdir(), "rename-file-out-")));
  home = mkdtempSync(join(tmpdir(), "rename-file-home-"));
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

function tool() {
  const t = getTool("ashlr__rename_file");
  if (!t) throw new Error("ashlr__rename_file is not registered");
  return t;
}

async function call(args: Record<string, unknown>): Promise<ToolResult & { text: string }> {
  const result = await tool().handler(args, { env: process.env });
  return { ...result, text: result.content.map((c) => c.text).join("\n") };
}

function write(rel: string, body: string): string {
  const abs = join(project, rel);
  mkdirSync(join(abs, ".."), { recursive: true });
  writeFileSync(abs, body);
  return abs;
}

describe("ashlr__rename_file · registered contract", () => {
  test("is registered with the documented input schema", () => {
    const schema = tool().inputSchema as {
      required?: string[];
      properties: Record<string, { type: string }>;
    };
    expect(schema.required).toEqual(["from", "to"]);
    expect(Object.keys(schema.properties).sort()).toEqual(
      ["dryRun", "from", "maxFiles", "roots", "to"].sort(),
    );
  });

  test("apply: moves the file, rewrites resolved importers, returns a text summary", async () => {
    const moved = write("src/foo.ts", "export const foo = 1;\n");
    const dest = join(project, "src", "bar.ts");
    const importer = write("src/consumer.ts", 'import { foo } from "./foo";\nexport const v = foo;\n');

    const res = await call({ from: "src/foo.ts", to: "src/bar.ts" });
    expect(res.isError).toBeFalsy();
    expect(res.content[0]!.type).toBe("text");
    expect(res.text).toContain("src/foo.ts");
    expect(res.text).toContain("src/bar.ts");
    expect(res.text).toContain("1 importer");

    expect(existsSync(moved)).toBe(false);
    expect(readFileSync(dest, "utf-8")).toBe("export const foo = 1;\n");
    expect(readFileSync(importer, "utf-8")).toContain('from "./bar"');
  });

  test("dryRun reports the plan and writes nothing", async () => {
    const src = write("src/foo.ts", "export const foo = 1;\n");
    const importer = write("src/consumer.ts", 'import { foo } from "./foo";\n');
    const importerBefore = readFileSync(importer, "utf-8");

    const res = await call({ from: "src/foo.ts", to: "src/bar.ts", dryRun: true });
    expect(res.isError).toBeFalsy();
    expect(res.text).toContain("dry run");
    expect(existsSync(src)).toBe(true);
    expect(readFileSync(importer, "utf-8")).toBe(importerBefore);
  });

  test("missing arguments return an isError result with the actionable refusal text", async () => {
    const res = await call({});
    expect(res.isError).toBe(true);
    const [first] = res.text.split("\n");
    expect(first).toContain("ashlr__rename_file");
    expect(first).toContain("'from' is required");
    expect(res.text).toContain('ashlr__rename_file {"from": "src/old.ts", "to": "src/new.ts"}');
  });

  test("a path outside the working directory is refused as an isError result", async () => {
    const res = await call({ from: join(outside, "x.ts"), to: "src/x.ts" });
    expect(res.isError).toBe(true);
    expect(res.text).toContain("refused path outside working directory");
  });

  test("an existing destination is refused without changing anything", async () => {
    write("src/foo.ts", "export const foo = 1;\n");
    const dest = write("src/bar.ts", "export const bar = 2;\n");
    const res = await call({ from: "src/foo.ts", to: "src/bar.ts" });
    expect(res.isError).toBe(true);
    expect(res.text).toContain("'to' already exists");
    expect(readFileSync(dest, "utf-8")).toBe("export const bar = 2;\n");
  });

  test("records a saving under ashlr__rename_file on a successful apply", async () => {
    write("src/foo.ts", "export const foo = 1;\n");
    write("src/consumer.ts", 'import { foo } from "./foo";\nexport const v = foo;\n');
    const res = await call({ from: "src/foo.ts", to: "src/bar.ts" });
    expect(res.isError).toBeFalsy();
    const stats = JSON.parse(readFileSync(join(home, ".ashlr", "stats.json"), "utf-8"));
    expect(stats.lifetime.byTool["ashlr__rename_file"].calls).toBe(1);
    expect(stats.lifetime.byTool["ashlr__rename_file"].tokensSaved).toBeGreaterThan(0);
  });
});
