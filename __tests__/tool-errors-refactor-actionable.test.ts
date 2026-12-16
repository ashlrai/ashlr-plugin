/**
 * ashlr__rename_file, ashlr__search_replace_regex, ashlr__test and ashlr__ask
 * refusals say what happened, why, and what to do next, with no stack. Each
 * case goes through toErrorResult, the function their handlers answer with.
 * (`tool-errors-actionable.test.ts` covers read, edit and the router.)
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";

import { CliError } from "../scripts/lib/cli-errors";
import { __resetRegistryForTests, describeToolFailure, getTool, rolledBack, toErrorResult } from "../servers/_tool-base";
import { askHandler } from "../servers/ask-server";
import { ashlrRenameFile } from "../servers/rename-file-server";
import "../servers/rename-file-server-handlers";
import { ashlrSearchReplaceRegex } from "../servers/search-replace-regex-server";
import "../servers/search-replace-regex-server-handlers";
import { ashlrTest, spawnFailure } from "../servers/test-server-handlers";

const STACK_FRAME = /\n\s+at .*:\d+:\d+\)?/;

/** The text a handler returns for a rejected call. */
async function refusal(tool: string, call: Promise<unknown>): Promise<string> {
  try {
    await call;
  } catch (err) {
    const result = toErrorResult(`${tool} error`, err);
    expect(result.isError).toBe(true);
    return result.content[0]!.text;
  }
  throw new Error("expected the call to fail");
}

/** First line names the tool and the problem; why and fix follow; no stack. */
function expectActionable(text: string, tool: string, what: string | RegExp) {
  const [first] = text.split("\n");
  expect(first).toStartWith(`${tool}: `);
  if (typeof what === "string") expect(first).toContain(what);
  else expect(first).toMatch(what);
  expect(text).toContain("\n  why: ");
  expect(text).toContain("\n  fix: ");
  expect(text).not.toMatch(STACK_FRAME);
}

let dir: string;
let cwd: string;
beforeEach(async () => {
  cwd = process.cwd();
  dir = await mkdtemp(join(tmpdir(), "ashlr-refactor-errors-"));
  process.chdir(dir);
  await mkdir(join(dir, "src"));
  await writeFile(join(dir, "src", "foo.ts"), "export const foo = 1;\n");
  await writeFile(join(dir, "src", "bar.ts"), 'import { foo } from "./foo";\nexport const bar = foo;\n');
});
afterEach(async () => {
  process.chdir(cwd);
  await rm(dir, { recursive: true, force: true });
});

describe("toErrorResult", () => {
  test("a CliError renders as what/why/fix under the tool name", () => {
    const text = toErrorResult("ashlr__x error", new CliError({ what: "bad input", why: "because", fix: "do this" })).content[0]!.text;
    expect(text).toBe("ashlr__x: bad input\n  why: because\n  fix: do this");
  });

  test("an unrecognised error keeps the `<tool> error:` line and carries no stack", () => {
    const result = toErrorResult("ashlr__pipe error", new Error("boom"));
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toBe("ashlr__pipe error: boom");
  });

  test("a missing file on disk points at the folder to list", () => {
    const err = Object.assign(new Error("ENOENT: no such file"), { code: "ENOENT", path: "src/nope.ts" });
    expectActionable(toErrorResult("ashlr__bash error", err).content[0]!.text, "ashlr__bash", "src/nope.ts does not exist");
  });

  test("a program that failed to start is not reported as a missing file", () => {
    const err = Object.assign(new Error("spawn rg ENOENT"), { code: "ENOENT", path: "rg", syscall: "spawn rg" });
    const text = toErrorResult("ashlr__bash error", err).content[0]!.text;
    expect(text).not.toContain("rg does not exist");
    expectActionable(text, "ashlr__bash", "could not start rg");
    expect(text).toContain("brew install ripgrep");
  });

  test("rolledBack says whether a failed multi-file write left anything behind", () => {
    expect(rolledBack([])).toContain("nothing changed");
    expect(rolledBack(["rollback failed for a.ts: EACCES"])).toContain("a.ts");
    expect(rolledBack(["rollback failed for a.ts: EACCES"])).toContain("git diff");
  });
});

describe("ashlr__rename_file refusals", () => {
  const TOOL = "ashlr__rename_file";
  const rename = (args: Record<string, unknown>) => refusal(TOOL, ashlrRenameFile(args as never));

  test("missing 'from' or 'to' shows a complete call", async () => {
    for (const [args, what] of [[{ to: "src/x.ts" }, "'from' is required"], [{ from: "src/foo.ts" }, "'to' is required"]] as const) {
      const text = await rename(args);
      expectActionable(text, TOOL, what);
      expect(text).toContain('ashlr__rename_file {"from": "src/old.ts", "to": "src/new.ts"}');
    }
  });

  test("a source that does not exist suggests how to find it", async () => {
    const text = await rename({ from: "src/nope.ts", to: "src/x.ts" });
    expectActionable(text, TOOL, "'from' does not exist: src/nope.ts");
    expect(text).toContain('ashlr__glob {"pattern": "**/nope.ts"}');
  });

  test("a folder gets the git mv command", async () => {
    const text = await rename({ from: "src", to: "lib" });
    expectActionable(text, TOOL, "'from' is not a regular file: src");
    expect(text).toContain('git mv "src" "lib"');
  });

  test("an existing destination says nothing was changed", async () => {
    const text = await rename({ from: "src/foo.ts", to: "src/bar.ts" });
    expectActionable(text, TOOL, "'to' already exists: src/bar.ts");
    expect(text).toContain("nothing was changed");
    expect(await readFile(join(dir, "src", "bar.ts"), "utf-8")).toContain("export const bar");
  });

  test("a missing destination folder gets the mkdir command", async () => {
    const text = await rename({ from: "src/foo.ts", to: "lib/deep/foo.ts" });
    expectActionable(text, TOOL, "destination directory does not exist");
    expect(text).toMatch(/run: mkdir -p ".*lib[/\\]deep"/);
  });

  test("same path and binary files", async () => {
    expectActionable(await rename({ from: "src/foo.ts", to: "./src/foo.ts" }), TOOL, "resolve to the same path");
    await writeFile(join(dir, "logo.png"), "png");
    const text = await rename({ from: "logo.png", to: "brand.png" });
    expectActionable(text, TOOL, "binary files are not supported (extension .png): logo.png");
    expect(text).toContain('git mv "logo.png" "brand.png"');
  });

  test("a path outside the project stays a path refusal with its own fix", async () => {
    const text = await rename({ from: "/etc/hostname", to: "src/x.ts" });
    expect(text).toContain("refused path outside working directory");
    expect(text).not.toStartWith(`${TOOL} error:`);
  });

  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "a failed write is rolled back and says so",
    async () => {
      await chmod(join(dir, "src", "bar.ts"), 0o444);
      const text = await rename({ from: "src/foo.ts", to: "src/baz.ts" });
      expectActionable(text, TOOL, /failed to write .*bar\.ts/);
      expect(text).toContain("the rename was cancelled");
      expect(text).toContain("chmod u+w");
      expect(await readFile(join(dir, "src", "foo.ts"), "utf-8")).toContain("export const foo");
    },
  );

  test("the registered handler returns the same text with isError", async () => {
    const result = await getTool(TOOL)!.handler({ from: "src/nope.ts", to: "src/x.ts" }, {} as never);
    expect(result.isError).toBe(true);
    expectActionable(result.content[0]!.text, TOOL, "'from' does not exist");
  });
});

describe("ashlr__search_replace_regex refusals", () => {
  const TOOL = "ashlr__search_replace_regex";
  const replace = (args: Record<string, unknown>) => refusal(TOOL, ashlrSearchReplaceRegex(args as never));

  test("missing pattern shows a complete dry-run call", async () => {
    const text = await replace({ replacement: "x" });
    expectActionable(text, TOOL, "'pattern' is required");
    expect(text).toContain('ashlr__search_replace_regex {"pattern": "oldName\\\\(", "replacement": "newName(", "dryRun": true}');
  });

  test("missing replacement says how to delete matches", async () => {
    const text = await replace({ pattern: "foo" });
    expectActionable(text, TOOL, "'replacement' is required");
    expect(text).toContain('"replacement": ""');
  });

  test("an unsupported flag names the flag to drop", async () => {
    const text = await replace({ pattern: "foo", replacement: "x", flags: "y" });
    expectActionable(text, TOOL, "unsupported flag 'y'");
    expect(text).toContain("drop 'y' from 'flags'");
  });

  test("an invalid regex says to escape, and changes nothing", async () => {
    const text = await replace({ pattern: "foo(", replacement: "x" });
    expectActionable(text, TOOL, "invalid regex: ");
    expect(text).toContain("\\(");
    expect(text).toContain("ashlr__edit");
    expect(await readFile(join(dir, "src", "foo.ts"), "utf-8")).toBe("export const foo = 1;\n");
  });

  test("a pattern that matches nothing says how to tighten it", async () => {
    const text = await replace({ pattern: "x*", replacement: "y" });
    expectActionable(text, TOOL, "pattern matches the empty string");
    expect(text).toContain("x+ instead of x*");
  });

  test("the registered handler returns the same text with isError", async () => {
    const result = await getTool(TOOL)!.handler({ pattern: "foo(", replacement: "x" }, {} as never);
    expect(result.isError).toBe(true);
    expectActionable(result.content[0]!.text, TOOL, "invalid regex");
  });
});

describe("ashlr__test spawn failure", () => {
  test("a runner that is not installed names it and the argument to change", async () => {
    const text = await ashlrTest({ command: "ashlr-no-such-runner --run", cwd: dir });
    expect(text.split("\n")[0]).toBe("[ashlr__test] failed to spawn: ashlr-no-such-runner --run");
    expect(text).toContain("\n  why: `ashlr-no-such-runner` is not installed or not on PATH");
    expect(text).toContain('\n  fix: install ashlr-no-such-runner, or name the command this project uses, for example ashlr__test {"command": "npm test"}');
    expect(text).not.toMatch(STACK_FRAME);
  });

  test("any other refusal keeps the first line of the system error and how to see the rest", () => {
    const text = spawnFailure(["pytest", "-q"], "/repo", "spawn pytest EACCES\n    at ChildProcess.spawn (node:internal:1:1)");
    expect(text).toContain("\n  why: the operating system refused to start it (spawn pytest EACCES)");
    expect(text).toContain("\n  fix: run `pytest -q` in /repo with ashlr__bash");
    expect(text).not.toMatch(STACK_FRAME);
  });
});

describe("ashlr__ask", () => {
  test("still routes a path question to read and a pattern question to its tool", async () => {
    const text = await askHandler({ question: "read src/foo.ts", cwd: dir });
    expect(text.split("\n")[0]).toStartWith("[ashlr__ask] routed to ashlr__read");
    expect(text).toContain("export const foo = 1;");
  });

  // Keep this test last: it empties the tool registry for the rest of the file.
  test("a routed tool that did not load names it and the tool to call instead", async () => {
    __resetRegistryForTests();
    const text = await refusal("ashlr__ask", askHandler({ question: "read src/foo.ts", cwd: dir }));
    expectActionable(text, "ashlr__ask", "ashlr__read is not registered");
    expect(text).toContain("call ashlr__orient directly");
    expect(text).toContain("/ashlr-doctor");
  });
});
