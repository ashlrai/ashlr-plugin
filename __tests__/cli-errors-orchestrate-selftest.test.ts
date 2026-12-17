/**
 * Actionable errors (what / why / fix, no stack) for orchestrate, orchestrate-status,
 * selftest, genome-init, doctor --root, genome-refresh --debounce and failed spawns.
 */
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { describeSpawnFailure } from "../scripts/lib/cli-errors.ts";
import { main as orchestrate, parseArgs as parseOrch } from "../scripts/cli-orchestrate.ts";
import { main as status, parseArgs as parseStatus } from "../scripts/cli-orchestrate-status.ts";
import { parseSelftestArgs, runSelftest } from "../scripts/selftest.ts";
import { parseArgs as parseInit, runInit } from "../scripts/genome-init.ts";
import { CliError, formatError } from "../scripts/lib/cli-errors.ts";

const CLI = join(import.meta.dir, "..", "scripts", "cli.ts");
const STACK = /\n\s+at\s/;

function expectParts(text: string, name: string, what: string | RegExp, fixHas: string) {
  expect(text.split("\n")[0]).toMatch(typeof what === "string" ? new RegExp(`^${name}: ${what.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`) : what);
  expect(text).toContain("\n  why: ");
  expect(text).toContain("\n  fix: ");
  expect(text).toContain(fixHas);
  expect(text).not.toMatch(STACK);
  expect(text).not.toContain("unexpected error");
}

async function runOrch(argv: string[], over: Record<string, unknown> = {}) {
  let err = "";
  const code = await orchestrate({
    argv,
    env: { ASHLR_TEST_TIER: "pro" } as NodeJS.ProcessEnv,
    stdout: () => {},
    stderr: (s) => (err += s),
    ...over,
  });
  return { code, err };
}

describe("orchestrate", () => {
  test("free tier explains the plan gate and the command", async () => {
    const { code, err } = await runOrch(["do it"], { env: { ASHLR_TEST_TIER: "free" } });
    expect(code).toBe(1);
    expectParts(err, "ashlr orchestrate", "orchestration needs a Pro or Team plan", "/ashlr-upgrade");
  });

  test("no goal", async () => {
    const { code, err } = await runOrch([]);
    expect(code).toBe(1);
    expectParts(err, "ashlr orchestrate", "no goal given", 'ashlr-orchestrate "<goal>"');
  });

  test.each([
    ["--yaml", "ashlr-orchestrate --yaml <path-to-graph.yaml>"],
    ["--scope", "--scope <folder>"],
  ])("%s without a value", async (flag, fix) => {
    expect(parseOrch(["goal", flag]).missingValue).toBe(flag as "--yaml");
    const { code, err } = await runOrch(["goal", flag]);
    expect(code).toBe(1);
    expectParts(err, "ashlr orchestrate", `${flag} needs a value`, fix);
  });

  test("a flag after --scope is not swallowed as its value", () => {
    const a = parseOrch(["--scope", "--auto-confirm", "goal"]);
    expect(a.missingValue).toBe("--scope");
    expect(a.autoConfirm).toBe(true);
    expect(a.goal).toBe("goal");
  });

  test("unreadable YAML: errno error gets the path fix", async () => {
    const missing = resolve("/nope/g.yaml");
    const { err } = await runOrch(["--yaml", "/nope/g.yaml"], {
      readFile: () => {
        throw Object.assign(new Error("ENOENT: no such file"), { code: "ENOENT" });
      },
    });
    expectParts(err, "ashlr orchestrate", `${missing} does not exist`, `ls -la "${dirname(missing)}"`);
  });

  test("unreadable YAML without an errno keeps the reason", async () => {
    const missing = resolve("/nope/g.yaml");
    const { err } = await runOrch(["--yaml", "/nope/g.yaml"], {
      readFile: () => {
        throw new Error("boom");
      },
    });
    expectParts(err, "ashlr orchestrate", `could not read YAML file ${missing}`, "ls -la");
    expect(err).toContain("why: boom");
  });

  test("empty YAML is reported as an invalid graph with the parser's reasons", async () => {
    const bad = resolve("/tmp/bad.yaml");
    const escaped = bad.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const { code, err } = await runOrch(["--yaml", "/tmp/bad.yaml"], { readFile: () => "" });
    expect(code).toBe(1);
    expectParts(err, "ashlr orchestrate", new RegExp(`^ashlr orchestrate: ${escaped} (is not a valid task graph|failed task graph validation)`), "fix the");
  });
});

describe("orchestrate-status", () => {
  const home = () => mkdtempSync(join(tmpdir(), "ashlr-status-"));
  async function runStatus(argv: string[]) {
    const h = home();
    let err = "";
    try {
      const code = await status({ argv, home: () => h, stdout: () => {}, stderr: (s) => (err += s) });
      return { code, err, h };
    } finally {
      rmSync(h, { recursive: true, force: true });
    }
  }

  test("unknown id names the file and the list command", async () => {
    const { code, err, h } = await runStatus(["g-missing"]);
    expect(code).toBe(1);
    expectParts(err, "ashlr orchestrate-status", "no run found with id g-missing", "ashlr orchestrate-status");
    expect(err).toContain(join(h, ".ashlr", "orchestrations", "g-missing", "result.json"));
  });

  test("unsafe id", async () => {
    const { code, err } = await runStatus(["../../etc/passwd"]);
    expect(code).toBe(1);
    expectParts(err, "ashlr orchestrate-status", 'invalid run id "../../etc/passwd"', "copy an id");
  });

  test.each([["abc"], ["0"], ["-3"], ["2x"], [""]])("--last %p", async (v) => {
    expect(parseStatus(["--last", v]).badLast).toBe(v);
    const { code, err } = await runStatus(["--last", v]);
    expect(code).toBe(1);
    expectParts(err, "ashlr orchestrate-status", /^ashlr orchestrate-status: --last (needs a number|must be a whole number above 0)/, "--last 5");
  });

  test("a valid --last still works", async () => {
    expect(parseStatus(["--last", "3"])).toMatchObject({ last: 3 });
    expect(parseStatus(["--last", "3"]).badLast).toBeUndefined();
  });
});

describe("selftest", () => {
  test("--only without a value", () => {
    let e: unknown;
    try { parseSelftestArgs(["--only"]); } catch (x) { e = x; }
    expect(e).toBeInstanceOf(CliError);
    expectParts(formatError(e, false, "ashlr-plugin"), "ashlr-plugin", "--only needs a value", "selftest --only doctor");
  });

  test.each([["--timeout-ms"], ["--timeout-ms=abc"], ["--timeout-ms=0"]])("%s", (arg) => {
    let e: unknown;
    try { parseSelftestArgs([arg]); } catch (x) { e = x; }
    expect(e).toBeInstanceOf(CliError);
    expect(formatError(e, false)).toContain("--timeout-ms");
  });

  test("--help wins over a bad value", () => {
    expect(parseSelftestArgs(["--help", "--only"]).help).toBe(true);
    expect(parseSelftestArgs(["--timeout-ms=abc", "--help"]).help).toBe(true);
  });

  test("good args parse", () => {
    expect(parseSelftestArgs(["--only", "a,b", "--timeout-ms", "5"])).toMatchObject({ only: ["a", "b"], timeoutMs: 5 });
  });

  test("--only that matches nothing fails before building a fixture", async () => {
    let e: unknown;
    try { await runSelftest({ only: ["no-such-probe"] }); } catch (x) { e = x; }
    expect(e).toBeInstanceOf(CliError);
    const text = formatError(e, false, "ashlr-plugin");
    expectParts(text, "ashlr-plugin", "--only matched no selftest probe (got no-such-probe)", "ashlr-plugin selftest");
  });
});

describe("genome-init", () => {
  test("a bare folder argument points at --dir", async () => {
    const args = parseInit(["/some/project"]);
    expect(args.stray).toBe("/some/project");
    let e: unknown;
    try { await runInit(args); } catch (x) { e = x; }
    expectParts(formatError(e, false, "ashlr genome-init"), "ashlr genome-init", '"/some/project" was given without --dir', '--dir "/some/project"');
  });

  test("--dir wins over a stray argument", () => {
    expect(parseInit(["x", "--dir", "/p"])).toMatchObject({ dir: "/p", stray: "x" });
  });
});

describe("cli.ts flags", () => {
  const run = (...args: string[]) => {
    const home = mkdtempSync(join(tmpdir(), "ashlr-cli-"));
    try {
      const r = spawnSync("bun", [CLI, ...args], { encoding: "utf8", env: { ...process.env, HOME: home, ASHLR_DEBUG: "" }, timeout: 60_000 });
      return { code: r.status, err: r.stderr, out: r.stdout };
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  };

  test("doctor --root on a folder that is not a plugin", () => {
    const r = run("doctor", "--root", "/definitely/not/here");
    expect(r.code).toBe(1);
    expectParts(r.err, "ashlr-plugin", "no ashlr plugin at /definitely/not/here", "plugin.json");
  });

  test.each([["abc"], ["-5"], ["1.5"]])("genome-refresh --debounce %s", (v) => {
    const r = run("genome-refresh", "--debounce", v, "--dry-run");
    expect(r.code).toBe(1);
    expectParts(r.err, "ashlr-plugin", `--debounce must be a whole number of milliseconds (got "${v}")`, "--debounce 2000");
  });

  test("selftest --only that matches nothing exits 1 with the fix", () => {
    const r = run("selftest", "--only", "no-such-probe");
    expect(r.code).toBe(1);
    expectParts(r.err, "ashlr-plugin", "--only matched no selftest probe", "ashlr-plugin selftest");
  });
});

describe("failed spawn inside tool output", () => {
  test("a missing program reads as what/why/fix on one line", () => {
    const err = Object.assign(new Error("spawn rg ENOENT"), { code: "ENOENT", syscall: "spawn rg", path: "rg" });
    const line = describeSpawnFailure(err);
    expect(line).toContain("could not start rg");
    expect(line).toContain("brew install ripgrep");
    expect(line).not.toContain("ENOENT");
  });

  test("an unknown failure keeps its message", () => {
    expect(describeSpawnFailure(new Error("weird"))).toBe("weird");
  });
});
