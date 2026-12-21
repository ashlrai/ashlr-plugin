/**
 * Unit tests for genome-rewrap.ts argv translation.
 *
 * Network behavior is exercised end-to-end by genome-team-init's existing
 * --wrap-all path; this file only covers the surface this script adds:
 * mapping --rotate-dek to --force --wrap-all and passing through endpoint/cwd.
 */

import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildDelegatedArgs } from "../scripts/genome-rewrap";

describe("genome-rewrap.buildDelegatedArgs", () => {
  test("default invocation: --wrap-all only, preserves DEK", () => {
    const argv = buildDelegatedArgs({
      rotateDek: false, endpoint: null, cwd: null, help: false, passthrough: [],
    });
    expect(argv).toEqual(["--wrap-all"]);
  });

  test("--rotate-dek adds --force before --wrap-all", () => {
    const argv = buildDelegatedArgs({
      rotateDek: true, endpoint: null, cwd: null, help: false, passthrough: [],
    });
    expect(argv).toEqual(["--force", "--wrap-all"]);
  });

  test("--endpoint and --cwd are forwarded after the action flags", () => {
    const argv = buildDelegatedArgs({
      rotateDek: false,
      endpoint: "https://staging.api.ashlr.ai",
      cwd: "/tmp/repo",
      help: false,
      passthrough: [],
    });
    expect(argv).toEqual([
      "--wrap-all",
      "--endpoint", "https://staging.api.ashlr.ai",
      "--cwd", "/tmp/repo",
    ]);
  });

  test("passthrough flags are appended last", () => {
    const argv = buildDelegatedArgs({
      rotateDek: true, endpoint: null, cwd: null, help: false, passthrough: ["--quiet"],
    });
    expect(argv).toEqual(["--force", "--wrap-all", "--quiet"]);
  });
});

// The CLI itself: option mistakes must stop before the delegate runs, because
// `--rotate-dek` invalidates every existing envelope on whatever endpoint it
// ends up talking to. HOME is a throwaway dir with no Pro token, so a run that
// gets past option checking stops at team-init's "not signed in" (exit 2)
// without any network call.
describe("genome-rewrap CLI", () => {
  const script = join(import.meta.dir, "..", "scripts", "genome-rewrap.ts");
  const run = async (...args: string[]) => {
    const home = mkdtempSync(join(tmpdir(), "ashlr-rewrap-"));
    try {
      const p = Bun.spawn(["bun", "run", script, ...args], {
        env: { ...process.env, HOME: home, ASHLR_PRO_TOKEN: "" },
        stdout: "pipe",
        stderr: "pipe",
      });
      const [stdout, stderr, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
      return { stdout, stderr, code };
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  };

  test.each(["--endpoint", "--cwd"])("a trailing %s with no value stops instead of using the default", async (flag) => {
    const r = await run("--rotate-dek", flag);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain(`${flag} needs a value`);
    expect(r.stderr).not.toContain("not signed in");
  });

  test("an option that is really the next flag is not taken as the value", async () => {
    const r = await run("--endpoint", "--rotate-dek");
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("--endpoint needs a value");
  });

  test("an unknown option is refused by name", async () => {
    const r = await run("--rotate-dk");
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("unknown option --rotate-dk");
  });

  test("--help prints usage and exits 0 without delegating", async () => {
    const r = await run("--help");
    expect(r.code).toBe(0);
    expect(r.stderr).toContain("Usage: /ashlr-genome-rewrap");
  });

  test("valid options reach genome-team-init, which exits 2 when signed out", async () => {
    const r = await run("--rotate-dek", "--endpoint", "http://127.0.0.1:9");
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("not signed in");
  });
});
