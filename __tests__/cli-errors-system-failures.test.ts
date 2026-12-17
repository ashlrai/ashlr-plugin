/**
 * The CLI's top-level formatError (used by every script's exitWithError) turns
 * the most common machine, network and path failures into what/why/fix text
 * instead of "unexpected error ... this is a bug". Stack traces appear only
 * under --debug. Real Bun error shapes are exercised where they can be produced
 * offline (refused fetch, missing program, bad JSON, missing file).
 */
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { formatError, systemFailureParts } from "../scripts/lib/cli-errors.ts";
import { describeToolFailure } from "../servers/_tool-base";

const STACK_FRAME = /\n\s+at\s/;
const errno = (code: string, extra: Record<string, unknown> = {}) =>
  Object.assign(new Error(`${code}: boom`), { code, ...extra });

function expectActionable(err: unknown, what: string, fixHas: string): string {
  const out = formatError(err, false, "ashlr test");
  const [first] = out.split("\n");
  expect(first).toBe(`ashlr test: ${what}`);
  expect(out).toContain("\n  why: ");
  expect(out).toContain(`\n  fix: `);
  expect(out).toContain(fixHas);
  expect(out).not.toContain("unexpected error");
  expect(out).not.toMatch(STACK_FRAME);
  return out;
}

describe("CLI path failures", () => {
  const cases: Array<[string, string, string]> = [
    ["ENOENT", "/tmp/x/a.json does not exist", 'ls -la "/tmp/x"'],
    ["ENOTDIR", "/tmp/x/a.json is not a valid path", 'ls -la "/tmp/x"'],
    ["EISDIR", "/tmp/x/a.json is a folder, not a file", 'ls "/tmp/x/a.json"'],
    ["EEXIST", "/tmp/x/a.json already exists", 'mv "/tmp/x/a.json" "/tmp/x/a.json.bak"'],
    ["EBUSY", "/tmp/x/a.json is in use", "close the program"],
    ["EACCES", "permission denied on /tmp/x/a.json", 'ls -ld "/tmp/x/a.json"'],
    ["EPERM", "permission denied on /tmp/x/a.json", "chmod u+rw"],
    ["EROFS", "permission denied on /tmp/x/a.json", "(EROFS)"],
  ];
  for (const [code, what, fix] of cases) {
    test(code, () => void expectActionable(errno(code, { path: "/tmp/x/a.json" }), what, fix));
  }

  test("a real readFileSync on a missing file", () => {
    const dir = mkdtempSync(join(tmpdir(), "ashlr-errmsg-"));
    try {
      let caught: unknown;
      try {
        readFileSync(join(dir, "missing.json"), "utf8");
      } catch (e) {
        caught = e;
      }
      expectActionable(caught, `${join(dir, "missing.json")} does not exist`, `ls -la "${dir}"`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("CLI machine and network failures", () => {
  const cases: Array<[string, string, string]> = [
    ["ENOSPC", "the disk is full", "df -h"],
    ["EMFILE", "too many open files", "ulimit -n"],
    ["ECONNREFUSED", "the connection was refused", "start the service"],
    ["ConnectionRefused", "could not connect to the server", "ASHLR_API_URL"],
    ["FailedToOpenSocket", "could not open a network connection", "VPN"],
    ["ENOTFOUND", "the host name could not be resolved", "ping 1.1.1.1"],
    ["EAI_AGAIN", "the host name could not be resolved right now", "check your network"],
    ["ETIMEDOUT", "the connection timed out", "larger timeout"],
    ["ECONNRESET", "the connection was dropped", "retry in a minute"],
    ["ConnectionClosed", "the connection was dropped", "retry in a minute"],
  ];
  for (const [code, what, fix] of cases) {
    test(code, () => void expectActionable(errno(code), what, fix));
  }

  test("Node fetch nests the code under cause", () => {
    const err = new TypeError("fetch failed", { cause: errno("ENOTFOUND") });
    expectActionable(err, "the host name could not be resolved", "ping 1.1.1.1");
  });

  test("a real Bun fetch to a closed port", async () => {
    let caught: unknown;
    try {
      await fetch("http://127.0.0.1:1/");
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeDefined();
    const out = formatError(caught, false, "ashlr test");
    expect(out).toContain("\n  fix: ");
    expect(out).not.toContain("unexpected error");
  });

  test("a timeout signal", () => {
    const err = Object.assign(new Error("The operation timed out."), { name: "TimeoutError" });
    expectActionable(err, "the operation timed out", "larger timeout");
  });

  test("a real JSON.parse failure", () => {
    let caught: unknown;
    try {
      JSON.parse("");
    } catch (e) {
      caught = e;
    }
    expectActionable(caught, "received text that is not valid JSON", "fix or regenerate it");
  });
});

describe("missing programs", () => {
  test("a real Bun.spawnSync of a program that is not installed", () => {
    let caught: unknown;
    try {
      Bun.spawnSync({ cmd: ["ashlr-definitely-not-installed-xyz"] });
    } catch (e) {
      caught = e;
    }
    const out = expectActionable(caught, "could not start ashlr-definitely-not-installed-xyz", "make sure it is on PATH");
    expect(out).not.toContain("does not exist");
    const tool = describeToolFailure("ashlr__bash", caught);
    expect(tool.expected).toBe(true);
    expect(tool.text).toStartWith("ashlr__bash: could not start ashlr-definitely-not-installed-xyz");
  });

  test("a real node spawnSync of a program that is not installed", () => {
    const { error } = spawnSync("ashlr-definitely-not-installed-xyz");
    expectActionable(error, "could not start ashlr-definitely-not-installed-xyz", "make sure it is on PATH");
  });

  test("spawn ENOENT names the program and its install command, not a missing file", () => {
    const out = expectActionable(
      errno("ENOENT", { syscall: "spawn rg", path: "rg" }),
      "could not start rg",
      "brew install ripgrep",
    );
    expect(out).not.toContain("does not exist");
  });

  test("an unknown program gets a generic install hint", () => {
    expectActionable(errno("ENOENT", { syscall: "spawn foo", path: "foo" }), "could not start foo", "install foo");
  });
});

describe("stack traces stay behind --debug", () => {
  test("known failures print the stack only when debug is on", () => {
    const err = errno("ENOSPC");
    expect(formatError(err, false)).not.toContain(err.stack!);
    expect(formatError(err, true)).toContain(err.stack!);
  });

  test("CliError-free unknown errors are still unexpected", () => {
    const out = formatError(new Error("kaboom"), false);
    expect(out).toContain("unexpected error: kaboom");
    expect(out).not.toMatch(STACK_FRAME);
  });

  test("unknown codes are not guessed", () => {
    expect(systemFailureParts(errno("EWHATEVER"))).toBeUndefined();
    expect(systemFailureParts(null)).toBeUndefined();
  });
});

describe("MCP tools share the same table", () => {
  test("Bun's ConnectionRefused is expected in a tool, not a crash", () => {
    const failure = describeToolFailure("ashlr__webfetch", errno("ConnectionRefused"));
    expect(failure.expected).toBe(true);
    expect(failure.text).toStartWith("ashlr__webfetch: could not connect to the server");
    expect(failure.text).not.toContain("handler crashed");
  });
});
