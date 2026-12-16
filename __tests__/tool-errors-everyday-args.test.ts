/**
 * Argument mistakes on the most-called tools (read, write, glob, grep, bash
 * and its background sessions) answer with `<tool>: <what> / why / fix`.
 *
 * Before: a folder passed to ashlr__read / ashlr__write and an empty read path
 * surfaced as "handler crashed: EISDIR" (blaming ashlr); glob with no pattern
 * crashed and with a missing cwd said "0 matches"; grep with no pattern
 * matched every line and with a missing cwd advised fixing the pattern; bash
 * in a missing cwd reported "posix_spawn '/bin/sh' ENOENT"; bash timeouts,
 * a missing command and unknown session ids carried no fix.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";

import { describeToolFailure } from "../servers/_tool-base";
import { ashlrRead } from "../servers/read-server";
import { ashlrWrite } from "../servers/write-server";
import { ashlrGlob } from "../servers/glob-server-handlers";
import { ashlrGrep } from "../servers/grep-server";
import { ashlrGrep as ashlrGrepEfficiency } from "../servers/efficiency-search";
import { rgExitError } from "../servers/_rg-text";
import { ashlrBash, ashlrBashStart, ashlrBashStop, ashlrBashTail } from "../servers/bash-server";

const STACK_FRAME = /\n\s+at .*:\d+:\d+\)?/;
const ENV_KEYS = ["CLAUDE_PROJECT_DIR", "ASHLR_ALLOW_PROJECT_PATHS", "ASHLR_HOME_OVERRIDE", "ASHLR_STATS_SYNC"] as const;
const savedEnv = new Map<string, string | undefined>();

function assertActionable(text: string, tool: string, what: string, fixContains: string) {
  expect(text).toStartWith(`${tool}: ${what}`);
  expect(text).toContain("\n  why: ");
  expect(text).toContain("\n  fix: ");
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
  dir = realpathSync(mkdtempSync(join(tmpdir(), "ashlr-err-args-")));
  home = mkdtempSync(join(tmpdir(), "ashlr-err-args-home-"));
  process.env.CLAUDE_PROJECT_DIR = dir;
  process.env.ASHLR_HOME_OVERRIDE = home;
  process.env.ASHLR_STATS_SYNC = "1";
  delete process.env.ASHLR_ALLOW_PROJECT_PATHS;
  prevCwd = process.cwd();
  process.chdir(dir);
  writeFileSync(join(dir, "a.ts"), "const a = 1;\nconst b = 2;\n");
  mkdirSync(join(dir, "src"));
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

describe("ashlr__read", () => {
  test("a folder is the caller's mistake, not a crash", async () => {
    await rejected("ashlr__read", () => ashlrRead({ path: "src" }), `${join(dir, "src")} is a folder, not a file`, "ashlr__ls");
  });

  test("an empty path says path is required", async () => {
    await rejected("ashlr__read", () => ashlrRead({ path: "" }), "'path' is required", 'ashlr__read {"path": "src/index.ts"}');
  });

  test("startLine past the end names the line count and a working call", async () => {
    const out = await ashlrRead({ path: "a.ts", startLine: 50 });
    assertActionable(out, "ashlr__read", "startLine 50 is outside the file", '"startLine": 1');
    expect(out).toContain("a.ts has 3 lines");
  });

  test("a reversed range prints the swapped call", async () => {
    const out = await ashlrRead({ path: "a.ts", startLine: 5, endLine: 2 });
    assertActionable(out, "ashlr__read", "reversed line range (startLine 5 > endLine 2)", '"startLine": 2, "endLine": 5');
  });

  test("a non-finite startLine shows the value it got, not JSON's null", async () => {
    const out = await ashlrRead({ path: "a.ts", startLine: NaN });
    assertActionable(out, "ashlr__read", "startLine must be a finite number", '"startLine": 1');
    expect(out).toContain("got NaN");
  });
});

describe("ashlr__write", () => {
  test("a folder target says so and suggests a file inside it", async () => {
    await rejected(
      "ashlr__write",
      () => ashlrWrite({ filePath: "src/", content: "x" }),
      `${join(dir, "src")} is a folder, not a file`,
      '"filePath": "src/new-file.txt"',
    );
  });

  test("a missing parent folder gives the mkdir command", async () => {
    await rejected(
      "ashlr__write",
      () => ashlrWrite({ filePath: "newdir/x.ts", content: "x" }),
      `folder ${join(dir, "newdir")} does not exist`,
      "mkdir -p",
    );
  });
});

describe("ashlr__glob", () => {
  test("no pattern is refused instead of crashing in Bun's Glob", async () => {
    await rejected("ashlr__glob", () => ashlrGlob({ pattern: undefined as unknown as string }), "'pattern' is required", '"pattern": "**/*.ts"');
  });

  test("a missing cwd is an error, not 0 matches", async () => {
    await rejected("ashlr__glob", () => ashlrGlob({ pattern: "**/*.ts", cwd: "nope" }), `cwd ${join(dir, "nope")} is not a folder`, "omit cwd");
  });
});

describe("ashlr__grep", () => {
  for (const [label, grep] of [["router", ashlrGrep], ["efficiency", ashlrGrepEfficiency]] as const) {
    test(`an empty pattern is refused (${label} path)`, async () => {
      await rejected("ashlr__grep", () => grep({ pattern: "", cwd: dir }), "'pattern' is required", '"pattern": "handleRequest"');
    });

    test(`a missing cwd names the path, not the pattern (${label} path)`, async () => {
      const text = await rejected("ashlr__grep", () => grep({ pattern: "a", cwd: "nope" }), `cwd ${join(dir, "nope")} does not exist`, "omit cwd");
      expect(text).not.toContain("regex");
    });
  }

  test("a single file is still a valid search root", async () => {
    const out = await ashlrGrep({ pattern: "const a", cwd: "a.ts", bypassSummary: true });
    expect(out).toContain("const a = 1;");
  });

  test("rg exit 2 picks its fix from stderr", () => {
    const regex = rgExitError(2, "rg: regex parse error:\n    (\n    ^\nerror: unclosed group");
    expect(regex.parts.what).toBe("ripgrep exited 2 — rg: regex parse error:");
    expect(regex.parts.fix).toContain("Rust regex syntax");
    const io = rgExitError(2, "rg: ./locked: Permission denied (os error 13)");
    expect(io.parts.what).toContain("Permission denied");
    expect(io.parts.fix).toContain("ls -ld");
    expect(io.parts.fix).not.toContain("regex");
  });
});

describe("ashlr__bash", () => {
  test("a missing command is refused with an example", async () => {
    await rejected("ashlr__bash", () => ashlrBash({}), "'command' is required", '"command": "git status"');
    await rejected("ashlr__bash_start", () => ashlrBashStart({ command: "" }), "'command' is required", "ashlr__bash_start {");
  });

  test("a missing cwd is named instead of a missing /bin/sh", async () => {
    const text = await rejected("ashlr__bash", () => ashlrBash({ command: "pwd", cwd: "nope" }), `cwd ${join(dir, "nope")} is not a folder`, "omit cwd");
    expect(text).not.toContain("/bin/sh");
    await rejected("ashlr__bash_start", () => ashlrBashStart({ command: "pwd", cwd: "a.ts" }), `cwd ${join(dir, "a.ts")} is not a folder`, "omit cwd");
  });

  test("a non-string cwd says what it got", async () => {
    const text = await rejected("ashlr__bash", () => ashlrBash({ command: "pwd", cwd: 42 }), "cwd must be a string", '{"cwd": "packages/web"}');
    expect(text).toContain("got number");
  });

  test("a timeout says how to give the command more time", async () => {
    // `sleep 1` outlives the 200ms timeout 5x; the child is killed at 200ms
    // either way, and staying under 2s keeps test-sleep-budget green.
    const out = await ashlrBash({ command: "sleep 1", timeout_ms: 200 });
    expect(out).toContain("timed out after 200ms (killed)");
    expect(out).toContain("\n  fix: pass a larger timeout_ms (up to 600000), or run it in the background with ashlr__bash_start");
  });

  test("a finished command carries no fix line", async () => {
    const out = await ashlrBash({ command: "true" });
    expect(out).toContain("exit 0");
    expect(out).not.toContain("fix:");
  });

  test("an unknown session id points at ashlr__bash_list", async () => {
    await rejected("ashlr__bash_tail", () => ashlrBashTail({ id: "nope", wait_ms: 0 }), 'no background session with id "nope"', "ashlr__bash_list");
    await rejected("ashlr__bash_stop", () => ashlrBashStop({ id: "nope" }), 'no background session with id "nope"', "ashlr__bash_list");
  });
});
