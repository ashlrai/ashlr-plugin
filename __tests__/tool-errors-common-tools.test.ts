/**
 * Actionable error contracts for the everyday tools: ashlr__tree, ashlr__ls,
 * ashlr__diff, ashlr__logs, ashlr__grep (router and legacy efficiency paths),
 * ashlr__multi_edit, and the lazy-handler registry.
 *
 * Every caller mistake renders as `<tool>: <what> / why / fix`, never leaks a
 * stack trace, and is classified as expected (`tool_error`) so it does not
 * write a crash dump or claim "this is a bug in ashlr".
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "child_process";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";

import { describeToolFailure } from "../servers/_tool-base";
import { ashlrTree } from "../servers/tree-server-handlers";
import { ashlrDiff } from "../servers/diff-server-handlers";
import { ashlrLogs } from "../servers/logs-server";
import { ashlrMultiEdit } from "../servers/multi-edit-server";
import { ashlrGrep } from "../servers/grep-server";
import { ashlrGrep as ashlrGrepEfficiency } from "../servers/efficiency-search";
import { unregisteredToolError } from "../servers/_lazy-tools";

const STACK_FRAME = /\n\s+at .*:\d+:\d+\)?/;
const ENV_KEYS = ["CLAUDE_PROJECT_DIR", "ASHLR_ALLOW_PROJECT_PATHS", "ASHLR_HOME_OVERRIDE", "PATH"] as const;
const savedEnv = new Map<string, string | undefined>();

function assertActionable(text: string, tool: string, fixContains: string) {
  expect(text).toStartWith(`${tool}: `);
  expect(text).toContain("\n  why: ");
  expect(text).toContain("\n  fix: ");
  expect(text.slice(text.indexOf("\n  fix: "))).toContain(fixContains);
  expect(text).not.toContain("handler crashed");
  expect(text).not.toMatch(STACK_FRAME);
}

async function shown(tool: string, call: Promise<unknown>, fixContains: string): Promise<string> {
  try {
    await call;
  } catch (err) {
    const { text, expected } = describeToolFailure(tool, err);
    expect(expected).toBe(true);
    assertActionable(text, tool, fixContains);
    return text;
  }
  throw new Error(`expected ${tool} call to reject`);
}

let dir = "";
let home = "";

beforeEach(() => {
  for (const k of ENV_KEYS) savedEnv.set(k, process.env[k]);
  // Canonicalized: the tools realpath the paths they are given (macOS /var -> /private/var).
  dir = realpathSync(mkdtempSync(join(tmpdir(), "ashlr-err-common-")));
  home = mkdtempSync(join(tmpdir(), "ashlr-err-common-home-"));
  process.env["CLAUDE_PROJECT_DIR"] = dir;
  process.env["ASHLR_HOME_OVERRIDE"] = home;
  delete process.env["ASHLR_ALLOW_PROJECT_PATHS"];
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    const v = savedEnv.get(k);
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  savedEnv.clear();
  rmSync(dir, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

describe("ashlr__tree actionable errors", () => {
  test("missing path names it and suggests listing the parent", async () => {
    const text = await shown("ashlr__tree", ashlrTree({ path: join(dir, "nope") }), "ashlr__ls");
    expect(text).toContain("path does not exist:");
  });

  test("a file path suggests ashlr__read", async () => {
    writeFileSync(join(dir, "plain.txt"), "x");
    const text = await shown(
      "ashlr__tree",
      ashlrTree({ path: join(dir, "plain.txt") }),
      "ashlr__read",
    );
    expect(text).toContain("path is not a directory:");
  });

  test("an invalid pattern regex explains it is a regex, not a glob", async () => {
    const text = await shown("ashlr__tree", ashlrTree({ path: dir, pattern: "(" }), "omit pattern");
    expect(text).toContain("invalid pattern regex:");
  });
});

describe("ashlr__diff actionable errors", () => {
  test("missing cwd names it", async () => {
    const text = await shown("ashlr__diff", ashlrDiff({ cwd: join(dir, "nope") }), "ashlr__ls");
    expect(text).toContain("cwd does not exist:");
  });

  test("a non-repo folder says how to verify", async () => {
    const text = await shown("ashlr__diff", ashlrDiff({ cwd: dir }), "rev-parse");
    expect(text).toContain(`not a git repository: ${dir}`);
  });

  test("a bad ref explains the git failure and how to list refs", async () => {
    const init = spawnSync("git", ["init", "-q"], { cwd: dir, encoding: "utf-8" });
    if (init.status !== 0) return; // git unavailable — nothing to assert
    const text = await shown(
      "ashlr__diff",
      ashlrDiff({ cwd: dir, ref: "no-such-ref-zzz" }),
      "log --oneline",
    );
    expect(text).toContain("git diff failed:");
  });
});

describe("ashlr__logs actionable errors", () => {
  test("missing path shows an example call", async () => {
    const text = await shown("ashlr__logs", ashlrLogs({ path: "" }), '{"path":');
    expect(text).toContain("'path' is required");
  });

  test("an unparseable since keeps the bad value and shows ISO format", async () => {
    const p = join(dir, "x.log");
    writeFileSync(p, "x\n");
    const text = await shown(
      "ashlr__logs",
      ashlrLogs({ path: p, since: "yesterday-ish" }),
      "2026-01-01T00:00:00Z",
    );
    expect(text).toContain("'since' is not a parseable ISO timestamp: yesterday-ish");
  });

  test("no matching files suggests listing the folder", async () => {
    const text = await shown(
      "ashlr__logs",
      ashlrLogs({ path: "nope-*.log", cwd: dir }),
      "ashlr__ls",
    );
    expect(text).toContain("no files matched: nope-*.log");
  });
});

describe("ashlr__grep actionable errors", () => {
  // "(" is an invalid Rust regex, so a real ripgrep exits 2. Skipped only
  // where rg is absent — there the same call takes the ENOENT branch, which
  // first-run-tools-list.test.ts already covers end to end.
  const hasRg = spawnSync("rg", ["--version"], { encoding: "utf-8" }).status === 0;
  test.skipIf(!hasRg)("an invalid pattern explains the regex fix (router path)", async () => {
    const text = await shown(
      "ashlr__grep",
      ashlrGrep({ pattern: "(", cwd: dir }),
      "Rust regex syntax",
    );
    expect(text).toContain("ripgrep exited 2");
    expect(text).toContain("regex parse error");
  });

  test.skipIf(!hasRg)("an invalid pattern explains the regex fix (efficiency path)", async () => {
    const text = await shown(
      "ashlr__grep",
      ashlrGrepEfficiency({ pattern: "(", cwd: dir }),
      "Rust regex syntax",
    );
    expect(text).toContain("ripgrep exited 2");
  });
});

describe("ashlr__multi_edit actionable errors", () => {
  // A read-only directory is the injected write failure; root ignores mode bits.
  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "a refused write explains the rollback and the permission fix",
    async () => {
      const fileA = join(dir, "a.ts");
      const lockedDir = join(dir, "locked");
      const fileB = join(lockedDir, "b.ts");
      mkdirSync(lockedDir);
      writeFileSync(fileA, "const first = 1;\n");
      writeFileSync(fileB, "const second = 2;\n");
      chmodSync(lockedDir, 0o555);
      try {
        const text = await shown(
          "ashlr__multi_edit",
          ashlrMultiEdit({
            edits: [
              { path: fileA, search: "first", replace: "FIRST" },
              { path: fileB, search: "second", replace: "SECOND" },
            ],
          }),
          "chmod u+w",
        );
        expect(text).toContain("failed to write changes");
        expect(text).toContain("restored");
      } finally {
        chmodSync(lockedDir, 0o755);
      }
    },
  );
});

describe("lazy tool registry actionable errors", () => {
  test("a handler that never registered points at reinstall", () => {
    const err = unregisteredToolError("ashlr__fake", "./fake-server-handlers");
    const { text, expected } = describeToolFailure("ashlr__fake", err);
    expect(expected).toBe(true);
    assertActionable(text, "ashlr__fake", "npm install -g ashlr-plugin@latest");
    expect(text).toContain("did not register a handler");
  });
});
