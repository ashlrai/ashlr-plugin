/**
 * Entry-point scripts that used to print a bare `ERROR: message`, a raw
 * `TypeError: fetch failed`, or a Bun stack now print what / why / fix with no
 * stack frames: bump-version, generate-badge, run-benchmark,
 * cloud-smoke-test and ollama-setup.
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join, resolve } from "path";

import { failDetail } from "../scripts/cloud-smoke-test.ts";
import { smokeFailureFix } from "../scripts/ollama-setup.ts";
import { formatError } from "../scripts/lib/cli-errors.ts";

const ROOT = resolve(import.meta.dir, "..");
const STACK_FRAME = /\n\s+at .*:\d+:\d+\)?/;

async function run(script: string, args: string[], env: Record<string, string> = {}) {
  const home = mkdtempSync(join(tmpdir(), "ashlr-entry-err-"));
  try {
    const proc = Bun.spawn([process.execPath, "run", join(ROOT, "scripts", script), ...args], {
      cwd: ROOT,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      env: { PATH: process.env.PATH ?? "", NO_COLOR: "1", HOME: home, USERPROFILE: home, ...env },
    });
    const [stdout, stderr, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    return { stdout, stderr, code };
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

function expectActionable(stderr: string, name: string, what: string, fix: string) {
  expect(stderr).toStartWith(`${name}: ${what}`);
  expect(stderr).toContain("\n  why: ");
  expect(stderr.slice(stderr.indexOf("\n  fix: "))).toContain(fix);
  expect(stderr).not.toMatch(STACK_FRAME);
}

describe("bump-version", () => {
  test("no argument names the command to run", async () => {
    const r = await run("bump-version.ts", []);
    expect(r.code).toBe(1);
    expectActionable(r.stderr, "ashlr bump-version", "no version was given", "bun run scripts/bump-version.ts 1.34.0");
  });

  test("a bad version says what SemVer looks like and touches nothing", async () => {
    const r = await run("bump-version.ts", ["not-a-version"]);
    expect(r.code).toBe(1);
    expectActionable(r.stderr, "ashlr bump-version", '"not-a-version" is not a valid version', "bun run scripts/bump-version.ts 1.34.0");
  });
});

describe("generate-badge", () => {
  test("an unwritable --out path names the path and the fix", async () => {
    const r = await run("generate-badge.ts", ["--out", "/nonexistent-ashlr-dir/badge.svg"]);
    expect(r.code).toBe(1);
    expectActionable(r.stderr, "ashlr badge", "/nonexistent-ashlr-dir/badge.svg does not exist", "ls -la");
  });
});

describe("cloud-smoke-test", () => {
  test("failDetail turns a refused connection into a fix", () => {
    const detail = failDetail(Object.assign(new Error("connect"), { code: "ECONNREFUSED" }), "https://x.test");
    expect(detail).toContain("the connection was refused");
    expect(detail).toContain("fix: ");
  });

  test("failDetail never leaves a bare `fetch failed`", () => {
    const detail = failDetail(new TypeError("fetch failed"), "https://x.test");
    expect(detail).toContain("could not reach https://x.test");
    expect(detail).toContain("ASHLR_API_URL");
  });

  test("failDetail points unknown errors at doctor", () => {
    expect(failDetail(new Error("/healthz returned 503"), "https://x.test")).toContain("/healthz returned 503; fix: run `ashlr-plugin doctor`");
  });
});

describe("ollama-setup", () => {
  test("a missing model gets the pull command for that model", () => {
    expect(smokeFailureFix("qwen2.5:3b", "HTTP 404")).toStartWith("ollama pull qwen2.5:3b");
  });

  test("a stopped daemon gets ollama serve", () => {
    expect(smokeFailureFix("llama3.2:3b", "Unable to connect. Is the computer able to access the url?")).toStartWith("ollama serve");
  });

  test("a timeout points at a small model", () => {
    expect(smokeFailureFix("llama3.2:3b", "timed out after 30000ms")).toMatch(/^ollama pull \S+ {2}# llama3\.2:3b is too slow/);
  });

  test("anything else falls back to running the model by hand", () => {
    expect(smokeFailureFix("llama3.2:3b", "empty response")).toStartWith("ollama run llama3.2:3b");
  });

  test("an unexpected failure renders as what / why / fix without a stack", () => {
    const out = formatError(new Error("boom"), false, "ashlr ollama-setup");
    expect(out).toStartWith("ashlr ollama-setup: unexpected error: boom");
    expect(out).toContain("\n  fix: ");
    expect(out).not.toMatch(STACK_FRAME);
  });
});

describe("port in use", () => {
  test("EADDRINUSE names lsof and a new port", () => {
    const out = formatError(Object.assign(new Error("in use"), { code: "EADDRINUSE" }), false, "ashlr badge");
    expect(out).toStartWith("ashlr badge: the port is already in use");
    expect(out).toContain("lsof -i");
  });
});
