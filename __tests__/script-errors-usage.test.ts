/**
 * Script entry points changed in the Dec 2026 errmsg pass: a bad invocation
 * prints `<name>: what / why / fix` with the exact command to run, exits
 * non-zero, and never prints a stack frame or a source excerpt.
 */
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { CliError } from "../scripts/lib/cli-errors";
import { syncToolCounts } from "../scripts/sync-tool-counts";

const ROOT = resolve(import.meta.dir, "..");
const STACK_FRAME = /\n\s+at .*:\d+:\d+\)?/;

function run(script: string, args: string[], home: string): { code: number; stderr: string; stdout: string } {
  const r = Bun.spawnSync(["bun", join(ROOT, "scripts", script), ...args], {
    cwd: ROOT,
    env: { ...process.env, HOME: home, USERPROFILE: home, ASHLR_DEBUG: "" },
    stdout: "pipe", stderr: "pipe",
  });
  return { code: r.exitCode, stderr: r.stderr.toString(), stdout: r.stdout.toString() };
}

/** Asserts the what/why/fix shape and returns the fix line. */
function actionable(stderr: string, start: string): string {
  expect(stderr).toStartWith(start);
  expect(stderr).toContain("\n  why: ");
  expect(stderr).toContain("\n  fix: ");
  expect(stderr).not.toMatch(STACK_FRAME);
  expect(stderr).not.toContain("throw new Error");
  return stderr.slice(stderr.indexOf("\n  fix: ") + 8).split("\n")[0]!;
}

function withHome<T>(fn: (home: string) => T): T {
  const home = mkdtempSync(join(tmpdir(), "errmsg-scripts-"));
  try { return fn(home); } finally { rmSync(home, { recursive: true, force: true }); }
}

describe("fleet-ui-server", () => {
  test("a bad port explains the two accepted arguments, with no source excerpt", () => withHome((home) => {
    const r = run("fleet-ui-server.ts", ["abc"], home);
    expect(r.code).toBe(1);
    expect(actionable(r.stderr, "fleet-ui-server: invalid arguments: abc\n")).toContain("bun scripts/fleet-ui-server.ts");
  }));

  test("a taken port names the port and the lsof command", () => withHome((home) => {
    const busy = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("busy") });
    try {
      const r = run("fleet-ui-server.ts", [String(busy.port)], home);
      expect(r.code).toBe(1);
      const fix = actionable(r.stderr, `fleet-ui-server: port ${busy.port} is already in use\n`);
      expect(fix).toContain(`lsof -i :${busy.port}`);
    } finally { void busy.stop(true); }
  }));
});

describe("genome-key", () => {
  const usage = (args: string[], what: string, fix: string) => withHome((home) => {
    const r = run("genome-key.ts", args, home);
    expect(r.code).toBe(1);
    expect(actionable(r.stderr, `ashlr genome-key: ${what}\n`)).toStartWith(fix);
    expect(r.stderr).toContain("<generate|export|import|rotate> <genome-id>");
  });

  test("no command", () => usage([], "no command was given", "bun run scripts/genome-key.ts generate <genome-id>"));
  test("a mistyped command suggests the real one", () => usage(["exprot"], 'unknown command "exprot"', "bun run scripts/genome-key.ts export <genome-id>"));
  test("a command without a genome id", () => usage(["rotate"], "rotate needs a genome id", "bun run scripts/genome-key.ts rotate <genome-id>"));

  test("a section rotate cannot decrypt says why and what to do, not just 'skipping'", () => {
    const src = readFileSync(join(ROOT, "scripts/genome-key.ts"), "utf8");
    expect(src).not.toContain("WARNING: failed to decrypt");
    const at = src.indexOf("could not decrypt ${sec.path}");
    expect(at).toBeGreaterThan(-1);
    const tail = src.slice(at, at + 500);
    expect(tail).toContain("why: ");
    expect(tail).toContain("fix: ");
    expect(tail).toContain("import ${genomeId}");
  });
});

describe("sync-tool-counts", () => {
  test("an unknown flag names it and the one supported flag", () => withHome((home) => {
    const r = run("sync-tool-counts.ts", ["--chekc"], home);
    expect(r.code).toBe(1);
    expect(actionable(r.stderr, 'sync-tool-counts: unknown argument "--chekc"\n')).toBe("bun run scripts/sync-tool-counts.ts --check");
  }));

  const catalogError = (catalog: unknown): CliError => {
    const root = mkdtempSync(join(tmpdir(), "errmsg-counts-"));
    try {
      mkdirSync(join(root, "servers"));
      writeFileSync(join(root, "servers/_tool-catalog.json"), JSON.stringify(catalog));
      try { syncToolCounts(root, true); } catch (error) { return error as CliError; }
      throw new Error("syncToolCounts accepted a bad catalog");
    } finally { rmSync(root, { recursive: true, force: true }); }
  };

  test("a malformed catalog points at the generator", () => {
    const error = catalogError({ not: "an array" });
    expect(error).toBeInstanceOf(CliError);
    expect(error.parts.what).toBe("servers/_tool-catalog.json is not a valid tool catalog");
    expect(error.parts.fix).toContain("bun run scripts/gen-tool-catalog.ts");
  });

  test("a catalog with only opt-in tools says so", () => {
    const error = catalogError([{ name: "ashlr__pipe", enableEnv: "ASHLR_PIPE_ENABLE" }]);
    expect(error).toBeInstanceOf(CliError);
    expect(error.parts.what).toBe("the tool catalog has no default tools");
    expect(error.parts.why).toContain("enableEnv");
  });

  test("a listed file with no count names the file and both ways out", () => {
    const src = readFileSync(join(ROOT, "scripts/sync-tool-counts.ts"), "utf8");
    const at = src.indexOf("no tool count found in ${file}");
    expect(at).toBeGreaterThan(-1);
    const tail = src.slice(at, at + 400);
    expect(tail).toContain("why: ");
    expect(tail).toContain("countFiles");
  });
});

describe("affected-tests, fleet-snapshot, fleet-ghosts, migrate-stats", () => {
  test("affected-tests without a base gives the fetch-and-rerun command and keeps Usage", () => withHome((home) => {
    const r = run("affected-tests.ts", [], home);
    expect(r.code).toBe(1);
    expect(actionable(r.stderr, "affected-tests: could not select tests\n")).toContain("bun scripts/affected-tests.ts origin/main");
    expect(r.stderr).toContain("Usage: bun scripts/affected-tests.ts <base>");
  }));

  test("fleet-snapshot with a bad flag explains --since", () => withHome((home) => {
    const r = run("fleet-snapshot.ts", ["--bogus"], home);
    expect(r.code).toBe(1);
    expect(actionable(r.stderr, "fleet-snapshot: invalid cursor or arguments\n")).toStartWith("bun scripts/fleet-snapshot.ts");
  }));

  test("fleet-ghosts explains a missing argument and an unreadable folder", () => withHome((home) => {
    const none = run("fleet-ghosts.ts", [], home);
    expect(none.code).toBe(1);
    expect(actionable(none.stderr, "fleet-ghosts: expected exactly one argument, the runs folder\n")).toBe("bun scripts/fleet-ghosts.ts ~/.ashlr-runs");
    const missing = join(home, "no-such-runs");
    const gone = run("fleet-ghosts.ts", [missing], home);
    expect(gone.code).toBe(1);
    expect(actionable(gone.stderr, `fleet-ghosts: could not read ${missing} (ENOENT)\n`)).toContain(`ls -ld "${missing}"`);
  }));

  test("migrate-stats explains a migration that did not finish", () => {
    const src = readFileSync(join(ROOT, "scripts/migrate-stats-to-sqlite.ts"), "utf8");
    const at = src.indexOf("stats migration did not finish");
    expect(at).toBeGreaterThan(-1);
    const tail = src.slice(at, at + 500);
    expect(tail).toContain("why: ");
    expect(tail).toContain("fix: ");
    expect(tail).toContain("ashlr-plugin doctor");
  });
});
