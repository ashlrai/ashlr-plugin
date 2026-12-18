/**
 * The remaining high-frequency user-visible errors get the shared
 * what/why/fix shape and stay stack-free by default:
 *   - upgrade-flow sign-in / checkout failures (email validation, magic-link
 *     send, auth polling, checkout HTTP, missing checkout URL)
 *   - a lazy handler module that fails to import (partial/stale install)
 *   - a corrupt ~/.ashlr/context.db (context-status, embedding cache)
 *   - a corrupt ~/.ashlr/stats.json (savings dashboard)
 *   - a multi_edit batch file that cannot be read (code-less fs error)
 *   - cloud sync/pull fix text that names a user action, not a contributor
 *     `bun run scripts/…` command
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { CliError, formatError } from "../scripts/lib/cli-errors.ts";
import { describeToolFailure } from "../servers/_tool-base.ts";
import {
  openCheckout,
  pollAuthStatusBySid,
  signInWithMagicLink,
} from "../scripts/upgrade-flow.ts";
import { moduleLoadError } from "../servers/_lazy-tools.ts";
import { openContextDb } from "../servers/_embedding-cache.ts";
import { unreadableFileError } from "../servers/multi-edit-server.ts";
import { loadStats, unreadableStatsError } from "../scripts/savings-dashboard.ts";

const ROOT = resolve(import.meta.dir, "..");
const STACK_FRAME = /\n\s+at\s/;

/** formatError output must carry the three labeled parts and no stack. */
function expectShaped(out: string): void {
  expect(out).toContain("\n  why: ");
  expect(out).toContain("\n  fix: ");
  expect(out).not.toContain("unexpected error");
  expect(out).not.toMatch(STACK_FRAME);
}

async function run(script: string, args: string[], env: Record<string, string> = {}) {
  const home = mkdtempSync(join(tmpdir(), "ashlr-errmsg-"));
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
    return { code, stdout, stderr, home };
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

/** Build a fetch stub returning the queued responses in order. */
function stubFetch(responses: Array<{ status: number; body: unknown }>) {
  let call = 0;
  const calls: string[] = [];
  const impl = async (url: string | URL | Request) => {
    calls.push(String(url));
    const resp = responses[call++] ?? { status: 500, body: {} };
    return new Response(JSON.stringify(resp.body), {
      status: resp.status,
      headers: { "Content-Type": "application/json" },
    });
  };
  (impl as { preconnect?: typeof fetch.preconnect }).preconnect = (() => {}) as typeof fetch.preconnect;
  return { fetch: impl as unknown as typeof fetch, calls };
}

// ---------------------------------------------------------------------------
// upgrade-flow: pollAuthStatusBySid throws CliError with a retry fix
// ---------------------------------------------------------------------------

describe("pollAuthStatusBySid — CliError shape", () => {
  const OPTS = { apiUrl: "https://api.ashlr.ai", intervalMs: 1 } as const;

  test("timeout says what, why, and how to retry", async () => {
    const { fetch } = stubFetch([{ status: 200, body: { ready: false } }]);
    const err = await pollAuthStatusBySid("sid-t", { ...OPTS, timeoutMs: 0, fetch }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CliError);
    const out = formatError(err, false, "ashlr upgrade");
    expect(out).toContain("timed out");
    expect(out).toContain("fix: run /ashlr-upgrade again");
    expectShaped(out);
  });

  test("a rejected session says to sign in again", async () => {
    const { fetch } = stubFetch([{ status: 401, body: { error: "unauthorized" } }]);
    const err = await pollAuthStatusBySid("sid-401", { ...OPTS, timeoutMs: 5_000, fetch }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CliError);
    const out = formatError(err, false, "ashlr upgrade");
    expect(out).toContain("sign-in was rejected: unauthorized");
    expect(out).toContain("fix: run /ashlr-upgrade again");
    expectShaped(out);
  });
});

// ---------------------------------------------------------------------------
// upgrade-flow: signInWithMagicLink raises CliError on user-fixable failures
// ---------------------------------------------------------------------------

describe("signInWithMagicLink — CliError shape", () => {
  let realFetch: typeof fetch;
  beforeEach(() => {
    realFetch = globalThis.fetch;
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  test("an invalid email names the fix before any network call", async () => {
    const { fetch, calls } = stubFetch([]);
    globalThis.fetch = fetch;
    const err = await signInWithMagicLink("not-an-email").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CliError);
    expect(calls).toHaveLength(0);
    const out = formatError(err, false, "ashlr upgrade");
    expect(out).toContain('is not a valid email address');
    expect(out).toContain("fix: run /ashlr-upgrade again with a full address");
    expectShaped(out);
  });

  test("a 401 from /auth/send says to sign in again", async () => {
    const { fetch } = stubFetch([{ status: 401, body: { error: "session refused" } }]);
    globalThis.fetch = fetch;
    const err = await signInWithMagicLink("me@example.com").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CliError);
    const out = formatError(err, false, "ashlr upgrade");
    expect(out).toContain("could not send the sign-in link: session refused");
    expect(out).toContain("fix: run /ashlr-upgrade to sign in again");
    expectShaped(out);
  });

  test("a 500 from /auth/send says to check the connection", async () => {
    const { fetch } = stubFetch([{ status: 500, body: {} }]);
    globalThis.fetch = fetch;
    const err = await signInWithMagicLink("me@example.com").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CliError);
    const out = formatError(err, false, "ashlr upgrade");
    expect(out).toContain("could not send the sign-in link (HTTP 500)");
    expect(out).toContain("fix: check your connection");
    expectShaped(out);
  });
});

// ---------------------------------------------------------------------------
// upgrade-flow: openCheckout raises CliError on billing failures
// ---------------------------------------------------------------------------

describe("openCheckout — CliError shape", () => {
  let realFetch: typeof fetch;
  beforeEach(() => {
    realFetch = globalThis.fetch;
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  test("a 403 says to sign in again", async () => {
    const { fetch } = stubFetch([{ status: 403, body: { error: "token expired" } }]);
    globalThis.fetch = fetch;
    const err = await openCheckout("pro", "tok").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CliError);
    const out = formatError(err, false, "ashlr upgrade");
    expect(out).toContain("could not open checkout: token expired");
    expect(out).toContain("fix: run /ashlr-upgrade to sign in again");
    expectShaped(out);
  });

  test("a missing checkout URL points at the issue tracker, not a stack", async () => {
    const { fetch } = stubFetch([{ status: 200, body: {} }]);
    globalThis.fetch = fetch;
    const err = await openCheckout("pro", "tok").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CliError);
    const out = formatError(err, false, "ashlr upgrade");
    expect(out).toContain("the billing server returned no checkout URL");
    expect(out).toContain("fix: run /ashlr-upgrade again");
    expectShaped(out);
  });
});

// ---------------------------------------------------------------------------
// upgrade-flow end-to-end: a bad --email exits 1 with the shaped message
// ---------------------------------------------------------------------------

describe("upgrade-flow script", () => {
  test("--email without an @ exits 1 and prints why + fix to stderr", async () => {
    const r = await run("upgrade-flow.ts", ["--email", "not-an-email"]);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("ashlr upgrade: ");
    expect(r.stderr).toContain("is not a valid email address");
    expect(r.stderr).toContain("\n  why: ");
    expect(r.stderr).toContain("\n  fix: run /ashlr-upgrade again");
    expect(r.stderr).not.toMatch(STACK_FRAME);
  });
});

// ---------------------------------------------------------------------------
// _lazy-tools: a handler module that fails to import is a stale-install fix
// ---------------------------------------------------------------------------

describe("moduleLoadError", () => {
  test("an import failure is an expected reinstall fix, not a crash", () => {
    const err = moduleLoadError("./foo-server.ts", new Error("Cannot find module './foo-server.ts'"));
    expect(err).toBeInstanceOf(CliError);
    const failure = describeToolFailure("ashlr__foo", err);
    expect(failure.expected).toBe(true);
    expect(failure.text).toContain("the handler module ./foo-server.ts could not be loaded");
    expect(failure.text).toContain("fix: ");
    expect(failure.text).not.toContain("handler crashed");
    expect(failure.text).not.toMatch(STACK_FRAME);
  });
});

// ---------------------------------------------------------------------------
// _embedding-cache: a corrupt context.db says to delete it, not to crash
// ---------------------------------------------------------------------------

describe("openContextDb", () => {
  test("a corrupt context.db is an expected failure with an rm fix", () => {
    const home = mkdtempSync(join(tmpdir(), "ashlr-ctx-"));
    try {
      const dir = join(home, ".ashlr");
      mkdirSync(dir, { recursive: true });
      const dbPath = join(dir, "context.db");
      writeFileSync(dbPath, "this is definitely not a sqlite database file");
      let caught: unknown;
      try {
        openContextDb(home);
      } catch (e) {
        caught = e;
      }
      expect(caught).toBeInstanceOf(CliError);
      const failure = describeToolFailure("ashlr__context", caught);
      expect(failure.expected).toBe(true);
      expect(failure.text).toContain("the context database at");
      expect(failure.text).toContain(`fix: delete it and it rebuilds on the next call: rm "${dbPath}"`);
      expect(failure.text).not.toContain("handler crashed");
      expect(failure.text).not.toMatch(STACK_FRAME);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// context-status: a corrupt context.db exits 1 with the shaped stderr message
// ---------------------------------------------------------------------------

describe("context-status script", () => {
  test("a corrupt context.db prints what/why/fix and exits 1", async () => {
    const home = mkdtempSync(join(tmpdir(), "ashlr-ctxstatus-"));
    try {
      const dir = join(home, ".ashlr");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "context.db"), "garbage, not sqlite");
      const r = await run("context-status.ts", [], { HOME: home, USERPROFILE: home });
      expect(r.code).toBe(1);
      expect(r.stderr).toContain("ashlr context-status: the context database at");
      expect(r.stderr).toContain("\n  why: ");
      expect(r.stderr).toContain("\n  fix: delete it and it rebuilds on the next call: rm ");
      expect(r.stderr).not.toMatch(STACK_FRAME);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// multi_edit: a code-less read failure carries the batch fix
// ---------------------------------------------------------------------------

describe("unreadableFileError", () => {
  test("names the file, says nothing was written, and gives the check command", () => {
    const failure = describeToolFailure(
      "ashlr__multi_edit",
      unreadableFileError("src/a.ts", "stream blew up"),
    );
    expect(failure.expected).toBe(true);
    expect(failure.text).toContain("cannot read src/a.ts: stream blew up");
    expect(failure.text).toContain("no file was changed");
    expect(failure.text).toContain('fix: check the file with: ls -l "src/a.ts"');
  });
});

// ---------------------------------------------------------------------------
// savings-dashboard: a corrupt stats.json is fixable, not a silent empty view
// ---------------------------------------------------------------------------

describe("savings dashboard ledger failures", () => {
  test("loadStats throws a CliError naming the mv fix on corrupt JSON", () => {
    const home = mkdtempSync(join(tmpdir(), "ashlr-stats-"));
    try {
      const path = join(home, "stats.json");
      writeFileSync(path, "{not json");
      let caught: unknown;
      try {
        loadStats(path);
      } catch (e) {
        caught = e;
      }
      expect(caught).toBeInstanceOf(CliError);
      const out = formatError(caught, false, "ashlr dashboard");
      expect(out).toContain(`the savings ledger at ${path} is not readable`);
      expect(out).toContain(`fix: mv "${path}" "${path}.bad"`);
      expectShaped(out);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("a missing stats.json still renders the empty dashboard", () => {
    const home = mkdtempSync(join(tmpdir(), "ashlr-stats-"));
    try {
      expect(loadStats(join(home, "stats.json"))).toBeNull();
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("unreadableStatsError has all three parts", () => {
    const err = unreadableStatsError("/x/stats.json", new SyntaxError("Unexpected token"));
    expect(err).toBeInstanceOf(CliError);
    expectShaped(formatError(err, false, "ashlr dashboard"));
  });
});

// ---------------------------------------------------------------------------
// session-resume: the entry point routes failures through formatError
// ---------------------------------------------------------------------------

describe("session-resume script wiring", () => {
  const src = readFileSync(join(ROOT, "scripts", "session-resume.ts"), "utf8");
  test("failures go to stderr via formatError and exit 1", () => {
    expect(src).toContain('formatError(err, debugEnabled(), "ashlr resume")');
    expect(src).not.toContain("session-resume failed:");
    expect(src).toContain("process.exit(1)");
  });
});

// ---------------------------------------------------------------------------
// cloud sync/pull: the fix line names a user action, not a contributor command
// ---------------------------------------------------------------------------

describe("cloud script fix text", () => {
  test("stats-cloud-sync/pull fix text drops the bun-run rerun", () => {
    for (const script of ["stats-cloud-sync.ts", "stats-cloud-pull.ts"]) {
      const src = readFileSync(join(ROOT, "scripts", script), "utf8");
      const fixLines = src.split("\n").filter((l) => l.includes("fix:"));
      expect(fixLines.length).toBeGreaterThan(0);
      for (const line of fixLines) {
        expect(line).not.toContain("bun run scripts/");
      }
      expect(src).toContain("ashlr-plugin doctor");
    }
  });

  test("genome-cloud-pull fix text drops the bun-run rerun", () => {
    const src = readFileSync(join(ROOT, "scripts", "genome-cloud-pull.ts"), "utf8");
    const fixLines = src.split("\n").filter((l) => l.includes("fix:"));
    expect(fixLines.length).toBeGreaterThan(0);
    for (const line of fixLines) {
      expect(line).not.toContain("bun run scripts/");
    }
  });
});
