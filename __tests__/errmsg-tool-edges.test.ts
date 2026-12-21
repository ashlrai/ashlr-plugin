/**
 * Actionable messages for four tool edges that used to mislead:
 * ashlr__test counting a crashed or empty run as "All tests passed",
 * ashlr__orient / ashlr__ask answering an empty question with a fallback
 * summary, ashlr__task_get redirecting taskId=undefined, and a missing url
 * reported as a network "fetch failed". Each says what happened, why, and the
 * command to run, with no stack trace.
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "fs";
import { join, resolve } from "path";

import { describeToolFailure, getTool } from "../servers/_tool-base";
import { noResultsMessage, ashlrTest } from "../servers/test-server-handlers";
import "../servers/orient-server-handlers";
import "../servers/ask-server-handlers";
import "../servers/task-server-handlers";
import { safeFetch, wrapFetchError } from "../servers/_http-helpers";

const REPO_ROOT = resolve(import.meta.dir, "..");
const STACK_FRAME = /\n\s+at .*:\d+:\d+\)?/;

function expectActionable(text: string, tool: string, fixContains: string) {
  expect(text).toStartWith(`${tool}: `);
  expect(text).toContain("\n  why: ");
  expect(text).toContain("\n  fix: ");
  expect(text.slice(text.indexOf("\n  fix: "))).toContain(fixContains);
  expect(text).not.toMatch(STACK_FRAME);
}

async function callError(tool: string, args: Record<string, unknown>): Promise<string> {
  try {
    const res = await getTool(tool)!.handler(args, { env: process.env });
    expect(res.isError).toBe(true);
    return res.content[0]!.text;
  } catch (err) {
    const { text, expected } = describeToolFailure(tool, err);
    expect(expected).toBe(true);
    return text;
  }
}

describe("ashlr__test never calls an empty or crashed run a pass", () => {
  const cmd = ["bun", "test", "x.test.ts"];

  test("exit 0 with no tests names the cause and a command", () => {
    const text = noResultsMessage(cmd, "/proj", 0, "", 0);
    expect(text).toContain("0 pass · 0 fail · 0 skip");
    expect(text).toContain("\n  why: ");
    expect(text).toContain("ran no tests, so nothing was verified");
    expect(text).toContain('\n  fix: check the files and filter, for example ashlr__test {"files"');
    expect(text).not.toContain("All tests passed");
  });

  test("a non-zero exit shows the runner output and how to switch runners", () => {
    const text = noResultsMessage(cmd, "/proj", 1, "error: Cannot find module 'foo'\n");
    expect(text).toContain("exited 1 without reporting any tests");
    expect(text).toContain("Cannot find module 'foo'");
    expect(text).toContain('ashlr__test {"runner": "vitest"}');
    expect(text).not.toContain("All tests passed");
    expect(text).not.toMatch(STACK_FRAME);
  });

  test("a killed run (exit null) says it hit the time limit", () => {
    const text = noResultsMessage(cmd, "/proj", null, "");
    expect(text).toContain("120s limit");
    expect(text).toContain('{"watch": true}');
    expect(text).not.toContain("All tests passed");
  });

  test("end to end: a runner that exits 2 with no report is not a pass", async () => {
    const dir = mkdtempSync(join(REPO_ROOT, ".tmp-errmsg-test-"));
    try {
      writeFileSync(join(dir, "boom.mjs"), 'console.error("config error: bad runner setup"); process.exit(2);\n');
      const out = await ashlrTest({ command: "node boom.mjs", cwd: dir, runner: "bun" });
      expect(out).toContain("exited 2 without reporting any tests");
      expect(out).toContain("config error: bad runner setup");
      expect(out).not.toContain("All tests passed");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("empty questions are refused, not answered with a fallback", () => {
  test("ashlr__orient without a query", async () => {
    for (const args of [{}, { query: "   " }, { query: 7 }]) {
      expectActionable(await callError("ashlr__orient", args), "ashlr__orient", 'ashlr__orient {"query"');
    }
  });

  test("ashlr__ask without a question", async () => {
    for (const args of [{}, { question: "" }, { question: "  " }, { question: null }]) {
      expectActionable(await callError("ashlr__ask", args), "ashlr__ask", 'ashlr__ask {"question"');
    }
  });
});

describe("ashlr__task_get without a taskId", () => {
  test("is an error that points at the task list", async () => {
    for (const args of [{}, { taskId: "" }, { taskId: 3 }]) {
      const text = await callError("ashlr__task_get", args);
      expectActionable(text, "ashlr__task_get", "ashlr__task_list");
      expect(text).not.toContain("taskId=undefined");
    }
  });
});

describe("a missing url is not a network failure", () => {
  test("safeFetch + wrapFetchError keep the plain 'url' is required wording", async () => {
    let caught: unknown;
    try {
      await safeFetch("");
    } catch (err) {
      caught = err;
    }
    const wrapped = wrapFetchError("", caught, { timedOut: false, timeoutMs: 1000, tool: "ashlr__http" });
    expect(wrapped.parts.what).toBe("'url' is required");
    const { text } = describeToolFailure("ashlr__http", wrapped);
    expectActionable(text, "ashlr__http", "https://example.com");
    expect(text).not.toContain("fetch failed");
  });
});

describe("ashlr__read refuses binary files", () => {
  test("a file with NUL bytes gets what/why/fix, not raw bytes", async () => {
    const { ashlrRead } = await import("../servers/read-server");
    const dir = mkdtempSync(join(REPO_ROOT, ".tmp-errmsg-bin-"));
    const prev = process.cwd();
    try {
      writeFileSync(join(dir, "blob.dat"), Buffer.from([0x89, 0x50, 0x00, 0x01, 0x02, 0x00, 0xff]));
      writeFileSync(join(dir, "ok.txt"), "plain text\n");
      process.chdir(REPO_ROOT);
      let caught: unknown;
      try {
        await ashlrRead({ path: join(dir, "blob.dat") });
      } catch (err) {
        caught = err;
      }
      const { text, expected } = describeToolFailure("ashlr__read", caught);
      expect(expected).toBe(true);
      expectActionable(text, "ashlr__read", "file ");
      expect(text).toContain("is a binary file, not text");
      expect(await ashlrRead({ path: join(dir, "ok.txt") })).toContain("plain text");
    } finally {
      process.chdir(prev);
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
