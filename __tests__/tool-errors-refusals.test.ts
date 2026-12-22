/**
 * Refusals and bad option values on bash, test, edit_structural, logs, http,
 * webfetch, sql, diff and tree answer with `<tool>: <what> / why / fix`.
 *
 * Before: the bash safety refusals were plain successful text that printed a
 * regex; bash_tail / bash_stop without an id said `id undefined`; an unknown
 * test runner crashed the handler and a missing cwd blamed "bun is not
 * installed"; an unknown edit_structural operation was treated as a rename;
 * an unknown logs level or diff mode was ignored; a negative http timeout
 * "timed out after -5 ms"; a text file passed to sql advised introspecting
 * the same file; tree with a negative depth printed "[empty]".
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";

import { describeToolFailure, getTool } from "../servers/_tool-base";
import { ashlrBash, ashlrBashStart, ashlrBashStop, ashlrBashTail } from "../servers/bash-server";
import { ashlrTest } from "../servers/test-server-handlers";
import "../servers/edit-structural-server-handlers";
import { ashlrLogs } from "../servers/logs-server";
import { doFetch } from "../servers/http-server";
import { doWebFetch } from "../servers/webfetch-server-handlers";
import { ashlrSql } from "../servers/sql-server";
import { ashlrDiff } from "../servers/diff-server-handlers";
import { ashlrTree } from "../servers/tree-server-handlers";

const STACK_FRAME = /\n\s+at .*:\d+:\d+\)?/;
const ENV_KEYS = ["CLAUDE_PROJECT_DIR", "ASHLR_ALLOW_PROJECT_PATHS", "ASHLR_HOME_OVERRIDE", "ASHLR_STATS_SYNC"] as const;
const savedEnv = new Map<string, string | undefined>();

function assertActionable(text: string, tool: string, what: string, fixContains: string) {
  expect(text).toStartWith(`${tool}: ${what}`);
  expect(text).toContain("\n  why: ");
  expect(text.slice(text.indexOf("\n  fix: "))).toContain(fixContains);
  expect(text).not.toContain("handler crashed");
  expect(text).not.toMatch(STACK_FRAME);
}

/** The call must reject with an expected (caller-mistake) failure; returns the rendered text. */
async function rejected(tool: string, call: () => Promise<unknown>, what: string, fixContains: string): Promise<string> {
  let err: unknown;
  try {
    await call();
  } catch (e) {
    err = e;
  }
  if (err === undefined) throw new Error(`expected ${tool} call to reject`);
  const { text, expected } = describeToolFailure(tool, err);
  expect(expected).toBe(true);
  assertActionable(text, tool, what, fixContains);
  return text;
}

let dir = "";
let home = "";
let prevCwd = "";

beforeEach(() => {
  for (const k of ENV_KEYS) savedEnv.set(k, process.env[k]);
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), "ashlr-err-refuse-")));
  home = mkdtempSync(join(tmpdir(), "ashlr-err-refuse-home-"));
  process.env.CLAUDE_PROJECT_DIR = dir;
  process.env.ASHLR_HOME_OVERRIDE = home;
  process.env.ASHLR_STATS_SYNC = "1";
  delete process.env.ASHLR_ALLOW_PROJECT_PATHS;
  prevCwd = process.cwd();
  process.chdir(dir);
  writeFileSync(join(dir, "notes.txt"), "plain text, long enough that sqlite reads a full header from it and rejects it\n".repeat(4));
});

afterEach(() => {
  process.chdir(prevCwd);
  for (const k of ENV_KEYS) {
    const v = savedEnv.get(k);
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  for (const d of [dir, home]) rmSync(d, { recursive: true, force: true });
});

describe("ashlr__bash safety refusals", () => {
  const WIPE = "refused to run a command that can wipe a disk or home folder";

  test("a catastrophic command is refused with a fix and without printing a regex", async () => {
    const text = await rejected("ashlr__bash", () => ashlrBash({ command: "rm -rf /" }), WIPE, "rm -rf ./build");
    expect(text).toContain("nothing was run");
    expect(text).not.toContain("\\b");
  });

  test("bash_start refuses the same command under its own name", async () => {
    await rejected("ashlr__bash_start", () => ashlrBashStart({ command: "rm -rf ~" }), WIPE, "rm -rf ./build");
  });

  test("cat <file> names the exact ashlr__read call and does not run", async () => {
    await rejected("ashlr__bash", () => ashlrBash({ command: "cat -n notes.txt" }), "refused to cat notes.txt", 'ashlr__read {"path": "notes.txt"}');
  });

  test("cat in a pipeline still runs", async () => {
    expect(await ashlrBash({ command: "cat notes.txt | wc -l" })).toContain("exit 0");
  });
});

describe("ashlr__bash background sessions", () => {
  test("tail and stop without an id say id is required", async () => {
    await rejected("ashlr__bash_tail", () => ashlrBashTail({}), "'id' is required", 'ashlr__bash_tail {"id": "<session id>"}');
    await rejected("ashlr__bash_stop", () => ashlrBashStop({ id: "" }), "'id' is required", "ashlr__bash_list");
  });

  test("an unknown signal prints a working stop call", async () => {
    const text = await rejected(
      "ashlr__bash_stop",
      () => ashlrBashStop({ id: "abc123", signal: "SIGBOGUS" }),
      "unknown signal: SIGBOGUS",
      'ashlr__bash_stop {"id": "abc123", "signal": "SIGKILL"}',
    );
    expect(text).toContain("the session was left running");
  });
});

describe("ashlr__test", () => {
  test("an unknown runner lists the runners instead of crashing", async () => {
    const text = await rejected("ashlr__test", () => ashlrTest({ runner: "mocha" } as never), 'unknown runner "mocha"', 'ashlr__test {"command": "npm test"}');
    expect(text).toContain("auto, bun, vitest, jest, pytest, go");
  });

  test("a missing cwd is reported as the folder, not as a missing runner", async () => {
    const text = await rejected("ashlr__test", () => ashlrTest({ cwd: "nope" }), `cwd ${join(dir, "nope")} is not a folder`, "omit cwd");
    expect(text).not.toContain("not installed");
  });
});

describe("ashlr__edit_structural", () => {
  const call = async (args: Record<string, unknown>) => {
    const res = await getTool("ashlr__edit_structural")!.handler(args, {} as never);
    expect(res.isError).toBe(true);
    return res.content[0]!.text;
  };

  test("an unknown operation names the three it accepts", async () => {
    const text = await call({ operation: "extract", path: "notes.txt", newName: "x" });
    assertActionable(text, "ashlr__edit_structural", 'unknown operation "extract"', '"operation": "rename"');
    expect(text).toContain('"rename-cross-file" or "extract-function"');
  });

  test("a rename in an unsupported language points at the text-rename tool", async () => {
    const text = await call({ path: "notes.txt", name: "plain", newName: "simple" });
    assertActionable(text, "ashlr__edit_structural", "unsupported language — no grammar is wired for notes.txt", "ashlr__search_replace_regex");
    expect(text).toContain('"pattern":"\\\\bplain\\\\b","replacement":"simple","include":["notes.txt"],"dryRun":true');
  });
});

describe("option values that used to be ignored", () => {
  test("logs: an unknown level is refused, not shown as every line", async () => {
    await rejected("ashlr__logs", () => ashlrLogs({ path: "notes.txt", level: "loud" as never }), 'unknown level "loud"', '{"path":"notes.txt","level":"error+warn"}');
    expect(await ashlrLogs({ path: "notes.txt", level: "error" })).toContain("0 errors");
  });

  test("diff: a ref word passed as mode points at ref", async () => {
    await rejected("ashlr__diff", () => ashlrDiff({ mode: "staged" as never }), 'unknown mode "staged"', 'ashlr__diff {"ref": "staged"}');
  });

  test("tree: a negative depth is refused; depth 0 still lists the root", async () => {
    await rejected("ashlr__tree", () => ashlrTree({ depth: -1 }), "depth must be 0 or more (got -1)", 'ashlr__tree {"depth": 2}');
    expect(await ashlrTree({ depth: 0 })).toContain("notes.txt");
  });

  test("http and webfetch: a non-positive or non-numeric limit is refused before any request", async () => {
    const url = "http://127.0.0.1:9/never-requested";
    await rejected("ashlr__http", () => doFetch({ url, timeoutMs: -5 }), "timeoutMs must be a number above 0 (got -5)", '{"timeoutMs": 30000}');
    await rejected("ashlr__http", () => doFetch({ url, maxBytes: "big" as never }), 'maxBytes must be a number above 0 (got "big")', "leave maxBytes out");
    await rejected("ashlr__webfetch", () => doWebFetch({ url, maxBytes: 0 }), "maxBytes must be a number above 0 (got 0)", '{"maxBytes": 100000}');
  });
});

describe("ashlr__sql", () => {
  test("a file that is not a database says so and leaves it untouched", async () => {
    const text = await rejected(
      "ashlr__sql",
      () => ashlrSql({ query: "SELECT 1", connection: "notes.txt" } as never),
      "notes.txt is not a SQLite database",
      'file "notes.txt"',
    );
    expect(text).not.toContain('"schema": true');
    expect(existsSync(join(dir, "notes.txt"))).toBe(true);
  });
});
