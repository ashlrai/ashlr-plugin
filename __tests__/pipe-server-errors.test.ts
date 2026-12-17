/**
 * ashlr__pipe argument and expression errors say what happened, why, and what
 * to do next — the same what/why/fix shape every other tool uses. Each case
 * goes through toErrorResult, the function the pipe handler answers with, and
 * never carries a stack.
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";

import { ashlrPipe } from "../servers/pipe-server";
import {
  __restoreRegistryForTests,
  __snapshotRegistryForTests,
  registerTool,
  toErrorResult,
  type ToolCallContext,
  type ToolResult,
} from "../servers/_tool-base";

const STACK_FRAME = /\n\s+at .*:\d+:\d+\)?/;
const ctx: ToolCallContext = { env: {} };

/** The text the pipe handler returns for a rejected call. */
async function pipeError(args: Parameters<typeof ashlrPipe>[0], callCtx = ctx): Promise<string> {
  try {
    await ashlrPipe(args, callCtx);
  } catch (err) {
    const r = toErrorResult("ashlr__pipe error", err);
    expect(r.isError).toBe(true);
    return r.content[0]!.text;
  }
  throw new Error("expected ashlrPipe to fail");
}

function expectActionable(text: string, what: string, fix: string) {
  expect(text).toStartWith(`ashlr__pipe: ${what}`);
  expect(text).toContain("\n  why: ");
  expect(text).toContain("\n  fix: ");
  expect(text).toContain(fix);
  expect(text).not.toMatch(STACK_FRAME);
}

describe("ashlr__pipe input validation", () => {
  test("empty expr says what expr is for", async () => {
    expectActionable(
      await pipeError({ expr: "" }),
      "expr must be a non-empty string",
      '"expr": "return await ctx.grep',
    );
  });

  test("an expr over the size cap says to split the work", async () => {
    expectActionable(
      await pipeError({ expr: `return "${"x".repeat(2100)}";` }),
      "expr exceeds 2000 characters",
      "split the work into two or more ashlr__pipe calls",
    );
  });

  test("a denied token names the alternative", async () => {
    expectActionable(
      await pipeError({ expr: "return process.env.HOME;" }),
      'expr contains disallowed token "process"',
      "ctx.bash",
    );
  });

  test("a bad timeout_ms gives the valid range", async () => {
    expectActionable(
      await pipeError({ expr: "return 1;", timeout_ms: 0 }),
      "timeout_ms must be a positive finite number (got 0)",
      "timeout_ms between 1 and 30000",
    );
  });

  test("a bad max_output_bytes gives the default", async () => {
    expectActionable(
      await pipeError({ expr: "return 1;", max_output_bytes: -1 }),
      "max_output_bytes must be a positive finite number (got -1)",
      "default 4096",
    );
  });
});

describe("ashlr__pipe expression failures", () => {
  test("a syntax error is a compile error, not a crash", async () => {
    const text = await pipeError({ expr: "return (" });
    expectActionable(text, "the expression does not compile:", "fix the syntax and retry");
    expect(text).toContain("expr becomes the body of an async function");
  });

  test("a thrown expr names itself, not ashlr", async () => {
    const text = await pipeError({ expr: 'throw new Error("fixture failure");' });
    expectActionable(text, "the expression threw: fixture failure", "ctx exposes grep/read/ls/glob");
  });

  test("ctx.bash without the opt-in names both ways forward", async () => {
    const prev = process.env.ASHLR_PIPE_ALLOW_BASH;
    delete process.env.ASHLR_PIPE_ALLOW_BASH;
    try {
      expectActionable(
        await pipeError({ expr: 'await ctx.bash({ command: "echo hi" });' }),
        "ctx.bash is not enabled",
        "ASHLR_PIPE_ALLOW_BASH=1",
      );
    } finally {
      if (prev === undefined) delete process.env.ASHLR_PIPE_ALLOW_BASH;
      else process.env.ASHLR_PIPE_ALLOW_BASH = prev;
    }
  });

  test("the deadline says how to raise it", async () => {
    // A stub ashlr__bash that never resolves makes the deadline fire.
    const snap = __snapshotRegistryForTests();
    registerTool({
      name: "ashlr__bash",
      description: "stub",
      inputSchema: { type: "object", properties: {} },
      handler: () => new Promise<ToolResult>(() => {}),
    });
    const prev = process.env.ASHLR_PIPE_ALLOW_BASH;
    process.env.ASHLR_PIPE_ALLOW_BASH = "1";
    try {
      const text = await pipeError({ expr: 'await ctx.bash({ command: "hang" });', timeout_ms: 150 });
      expectActionable(text, "the expression timed out after 150ms", "timeout_ms");
      expect(text).toContain('{"timeout_ms": 300}');
    } finally {
      __restoreRegistryForTests(snap);
      if (prev === undefined) delete process.env.ASHLR_PIPE_ALLOW_BASH;
      else process.env.ASHLR_PIPE_ALLOW_BASH = prev;
    }
  }, 5000);

  test("an fs error from an inner ctx call keeps its path fix", async () => {
    const home = mkdtempSync(join(tmpdir(), "ashlr-pipe-err-"));
    const snap = __snapshotRegistryForTests();
    registerTool({
      name: "ashlr__read",
      description: "stub read that misses",
      inputSchema: { type: "object", properties: {} },
      handler: () => {
        throw Object.assign(new Error("ENOENT: no such file or directory"), {
          code: "ENOENT",
          path: join(home, "gone.ts"),
        });
      },
    });
    try {
      const text = await pipeError({ expr: 'return await ctx.read({ path: "gone.ts" });' });
      expect(text).toContain("does not exist");
      expect(text).toContain("\n  fix: ");
      expect(text).not.toContain("the expression threw");
    } finally {
      __restoreRegistryForTests(snap);
      rmSync(home, { recursive: true, force: true });
    }
  });
});
