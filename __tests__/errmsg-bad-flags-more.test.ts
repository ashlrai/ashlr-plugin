/**
 * More entry points that used to run on defaults when given a mistyped option:
 * the slash-command scripts (doctor, resume, dashboard report, context status,
 * brief eval, orchestrate status, onboarding, stats sync, ONNX install) and the
 * CLI subcommands that kept their own flag parsing (genome-refresh, codex-*,
 * selftest). Each stops before doing anything and names the accepted options.
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { checkFlags } from "../scripts/lib/cli-errors";

const ROOT = resolve(import.meta.dir, "..");
const STACK_FRAME = /\n\s+at .*:\d+:\d+\)?/;

function run(args: string[], home: string): { code: number; stderr: string; stdout: string } {
  const r = Bun.spawnSync(["bun", ...args], {
    cwd: ROOT,
    stdin: "ignore",
    env: { ...process.env, HOME: home, USERPROFILE: home, ASHLR_DEBUG: "" },
    stdout: "pipe", stderr: "pipe",
  });
  return { code: r.exitCode, stderr: r.stderr.toString(), stdout: r.stdout.toString() };
}

const SCRIPTS: Array<[string, string, string]> = [
  ["onboarding-wizard", "ashlr start", "--no-interactive"],
  ["session-log-report", "ashlr session-log-report", "--json"],
  ["doctor", "ashlr doctor", "--json"],
  ["session-resume", "ashlr resume", "--json"],
  ["brief-eval", "ashlr brief-eval", "--level <value>"],
  ["context-status", "ashlr context-status", "--json"],
  ["cli-orchestrate-status", "ashlr orchestrate-status", "--last"],
  ["install-onnx-model", "ashlr install-onnx-model", "accepted options: none"],
  ["stats-cloud-sync", "ashlr stats-sync", "--json"],
];

const CLI: Array<[string, string]> = [
  ["genome-refresh", "--debounce"],
  ["codex-install", "--dry-run"],
  ["codex-start", "--json"],
  ["codex-resume", "--json"],
  ["codex-end", "--json"],
  ["codex-doctor", "--json"],
];

function expectRefusal(r: { code: number; stderr: string; stdout: string }, start: string, accepted: string): void {
  expect(r.code).toBe(1);
  expect(r.stdout).toBe("");
  expect(r.stderr).toStartWith(`${start}: unknown option --bogus`);
  expect(r.stderr).toContain("\n  why: ");
  expect(r.stderr).toContain("\n  fix: rerun without --bogus; accepted options: ");
  expect(r.stderr).toContain(accepted);
  expect(r.stderr).not.toMatch(STACK_FRAME);
}

describe("errmsg: mistyped options stop the command", () => {
  const home = mkdtempSync(join(tmpdir(), "errmsg-flags-more-"));
  process.on("exit", () => rmSync(home, { recursive: true, force: true }));

  for (const [script, name, accepted] of SCRIPTS) {
    test(`scripts/${script}.ts rejects --bogus`, () => {
      expectRefusal(run([join(ROOT, "scripts", `${script}.ts`), "--bogus"], home), name, accepted);
    });
  }

  for (const [sub, accepted] of CLI) {
    test(`ashlr-plugin ${sub} rejects --bogus`, () => {
      expectRefusal(run([join(ROOT, "scripts", "cli.ts"), sub, "--bogus"], home), "ashlr-plugin", accepted);
    });
  }

  test("selftest rejects an unknown option before running any probe", () => {
    const r = run([join(ROOT, "scripts", "cli.ts"), "selftest", "--bogus"], home);
    expect(r.code).toBe(1);
    expect(r.stdout).toBe("");
    expect(r.stderr).toStartWith("ashlr-plugin: unknown option --bogus");
    expect(r.stderr).toContain("\n  fix: ashlr-plugin selftest --help");
    expect(r.stderr).not.toMatch(STACK_FRAME);
  });

  test("the documented options still run", () => {
    expect(run([join(ROOT, "scripts", "cli.ts"), "codex-start", "--json"], home).code).toBe(0);
    expect(run([join(ROOT, "scripts", "cli.ts"), "genome-refresh", "--dry-run", "--quiet", "--json"], home).code).toBe(0);
    expect(run([join(ROOT, "scripts", "cli.ts"), "codex-doctor", "--json", "--debug"], home).code).toBe(0);
  });
});

describe("checkFlags and --debug", () => {
  test("--debug is accepted by every guarded command", () => {
    expect(checkFlags("x", ["--debug"], { flags: ["--json"] })).toBeUndefined();
  });
});
