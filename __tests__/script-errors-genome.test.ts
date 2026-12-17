/**
 * Team-genome push, report-crash and genome-init messages say what happened,
 * why, and the exact command to fix it, with no stack by default.
 */
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join, resolve } from "path";

import { accountLookupFailed, apiCallFailed, formatCliError, notSignedIn } from "../scripts/lib/cli-errors.ts";

const ROOT = resolve(import.meta.dir, "..");
const STACK_FRAME = /\n\s+at .*:\d+:\d+\)?/;

async function run(script: string, args: string[], home: string, stdin = "") {
  const proc = Bun.spawn([process.execPath, "run", join(ROOT, "scripts", script), ...args], {
    cwd: ROOT,
    stdin: new Blob([stdin]),
    stdout: "pipe",
    stderr: "pipe",
    env: { PATH: process.env.PATH ?? "", NO_COLOR: "1", HOME: home, USERPROFILE: home },
  });
  const [stderr, code] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);
  return { code, stderr };
}

function withHome<T>(fn: (home: string) => Promise<T>): Promise<T> {
  const home = mkdtempSync(join(tmpdir(), "ashlr-genome-err-"));
  return fn(home).finally(() => rmSync(home, { recursive: true, force: true }));
}

function expectActionable(stderr: string, name: string, what: string, fix: string) {
  expect(stderr).toStartWith(`${name}: ${what}`);
  expect(stderr).toContain("\n  why: ");
  expect(stderr).toContain(`\n  fix: `);
  expect(stderr).toContain(fix);
  expect(stderr).not.toMatch(STACK_FRAME);
  expect(stderr).not.toContain("unexpected error");
}

describe("shared cloud error helpers", () => {
  test("apiCallFailed names the status, the cause, and the retry command", () => {
    const net = formatCliError(apiCallFailed("could not push the genome", 502, "/ashlr-genome-push"));
    expect(net).toContain("could not push the genome (HTTP 502)");
    expect(net).toContain("fix: check your connection, then retry: /ashlr-genome-push");
    const auth = formatCliError(apiCallFailed("could not push the genome", 401, "/ashlr-genome-push", "bad token"));
    expect(auth).toContain("(HTTP 401: bad token)");
    expect(auth).toContain("fix: run /ashlr-upgrade to sign in again, then: /ashlr-genome-push");
  });
  test("sign-in helpers still point at /ashlr-upgrade", () => {
    expect(notSignedIn("x").fix).toContain("/ashlr-upgrade");
    expect(accountLookupFailed(401).fix).toContain("/ashlr-upgrade");
  });
});

describe("genome-push", () => {
  test("a repo with no team genome says to run team-init", () =>
    withHome(async (home) => {
      const cwd = mkdtempSync(join(tmpdir(), "ashlr-push-cwd-"));
      const r = await run("genome-cloud-push.ts", ["--cwd", cwd], home);
      rmSync(cwd, { recursive: true, force: true });
      expectActionable(r.stderr, "ashlr genome-push", "this repo has no team genome", "run /ashlr-genome-team-init");
    }));

  test("a team repo with no sign-in says to sign in", () =>
    withHome(async (home) => {
      const cwd = mkdtempSync(join(tmpdir(), "ashlr-push-cwd-"));
      mkdirSync(join(cwd, ".ashlrcode", "genome"), { recursive: true });
      writeFileSync(join(cwd, ".ashlrcode", "genome", ".cloud-id"), "genome-abc\n");
      const r = await run("genome-cloud-push.ts", ["--cwd", cwd], home);
      rmSync(cwd, { recursive: true, force: true });
      expectActionable(r.stderr, "ashlr genome-push", "not signed in to Ashlr", "run /ashlr-upgrade");
    }));

  test("every user-facing push failure goes through formatCliError", () => {
    const src = readFileSync(join(ROOT, "scripts", "genome-cloud-push.ts"), "utf8");
    const raw = src.split("\n").filter((l) => /\berr\(["`]/.test(l) && !l.includes("Usage:") && !l.includes("--dry-run") && !l.includes("payloadSections"));
    expect(raw).toEqual([]);
  });
});

describe("genome-team-init failures", () => {
  test("no raw HTTP-status messages are left", () => {
    const src = readFileSync(join(ROOT, "scripts", "genome-team-init.ts"), "utf8");
    for (const old of ["Genome init failed:", "Envelope upload failed:", "Unwrap failed:", "Team tier required."]) {
      expect(src).not.toContain(old);
    }
  });
});

describe("report-crash", () => {
  test("an empty dump says what to pass instead", () =>
    withHome(async (home) => {
      const dump = join(home, "empty.jsonl");
      writeFileSync(dump, "");
      const r = await run("report-crash.ts", ["--dump", dump], home);
      expect(r.code).toBe(1);
      expectActionable(r.stderr, "ashlr report-crash", `no crash records in ${dump}`, "--dump");
    }));

  test("no recent crashes is a plain no-op message", () =>
    withHome(async (home) => {
      const r = await run("report-crash.ts", [], home);
      expect(r.code).toBe(1);
      expectActionable(r.stderr, "ashlr report-crash", "no crashes to report", "--dump <path>");
    }));

  test("a failed upload says nothing was lost and how to retry", () =>
    withHome(async (home) => {
      const dump = join(home, "c.jsonl");
      writeFileSync(dump, JSON.stringify({ ts: "2026-01-01T00:00:00Z", tool: "t", message: "m", args: "{}" }) + "\n");
      const r = await run("report-crash.ts", ["--dump", dump, "--yes", "--endpoint", "http://127.0.0.1:1"], home);
      expect(r.code).toBe(3);
      expect(r.stderr).toContain("ashlr report-crash: upload failed for crash at");
      expect(r.stderr).toContain("\n  why: ");
      expect(r.stderr).toContain("fix: check your connection and rerun: ashlr report-crash --yes");
      expect(r.stderr).not.toMatch(STACK_FRAME);
    }));
});

describe("genome-init --summarize without Ollama", () => {
  test("the warning carries why and fix", () => {
    const src = readFileSync(join(ROOT, "scripts", "genome-init.ts"), "utf8");
    const at = src.indexOf("--summarize needs a local Ollama model");
    expect(at).toBeGreaterThan(-1);
    const tail = src.slice(at, at + 300);
    expect(tail).toContain("\\n  why: ");
    expect(tail).toContain("fix: run /ashlr-ollama-setup");
  });
});
