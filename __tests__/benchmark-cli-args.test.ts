/**
 * The benchmark scripts write committed result files unless --dry-run is set
 * (run-benchmark.ts -> docs/benchmarks-self.json, benchmark-refs.ts ->
 * docs/benchmarks-v2.json, which also git-inits bench/refs/*). Both parsers
 * used to drop unknown flags, so `--help`, or a typo such as `--dryrun`, ran
 * the whole benchmark and overwrote those files. Now --help prints usage, and
 * an unknown flag or a missing value exits 2 before any work.
 */
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { BENCHMARK_REFS_USAGE, parseArgs as parseRefsArgs } from "../scripts/benchmark-refs";
import { RUN_BENCHMARK_USAGE, parseArgs as parseRunArgs } from "../scripts/run-benchmark";
import { CliError } from "../scripts/lib/cli-errors";

const root = join(import.meta.dir, "..");

function run(script: string, args: string[]) {
  const res = spawnSync(process.execPath, ["run", join(root, "scripts", script), ...args], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, HOME: mkdtempSync(join(tmpdir(), "ashlr-bench-args-")) },
    timeout: 30_000,
  });
  return { code: res.status, stdout: res.stdout, stderr: res.stderr };
}

describe("run-benchmark.ts arguments", () => {
  test("--help and -h set help and change nothing else", () => {
    for (const flag of ["--help", "-h"]) {
      expect(parseRunArgs([flag], root)).toMatchObject({ help: true, dryRun: false });
    }
  });

  test("an unknown flag or a flag without its value throws CliError", () => {
    for (const argv of [["--dryrun"], ["--repo"], ["--out", "--dry-run"], ["stray"]]) {
      expect(() => parseRunArgs(argv, root), argv.join(" ")).toThrow(CliError);
    }
  });

  test("CLI: --help prints usage, an unknown flag exits 2, and neither runs", () => {
    const help = run("run-benchmark.ts", ["--help"]);
    expect(help.code).toBe(0);
    expect(help.stdout).toBe(RUN_BENCHMARK_USAGE);

    const bad = run("run-benchmark.ts", ["--dryrun"]);
    expect(bad.code).toBe(2);
    expect(bad.stderr).toContain("unknown option --dryrun");
    expect(bad.stderr).toContain("bun run scripts/run-benchmark.ts --help");
    expect(bad.stdout).not.toContain("[run-benchmark]");
  });

  test("usage lists every flag the parser accepts", () => {
    for (const flag of ["--repo", "--out", "--dry-run", "--compare", "--validate-tokenizer"]) {
      expect(RUN_BENCHMARK_USAGE).toContain(flag);
    }
  });
});

describe("benchmark-refs.ts arguments", () => {
  test("--help sets help; --out and --dry-run still parse", () => {
    expect(parseRefsArgs(["--help"])).toMatchObject({ help: true, dryRun: false });
    // --out is resolved against the working directory: "/tmp/x.json" on POSIX,
    // C:\tmp\x.json (on the current drive) on Windows.
    expect(parseRefsArgs(["--out", "/tmp/x.json", "--dry-run"])).toMatchObject({ out: resolve("/tmp/x.json"), dryRun: true });
  });

  test("an unknown flag or --out without a value throws CliError", () => {
    for (const argv of [["--dryrun"], ["--out"], ["--repo", "."]]) {
      expect(() => parseRefsArgs(argv), argv.join(" ")).toThrow(CliError);
    }
  });

  test("CLI: --help prints usage, an unknown flag exits 2, and neither runs", () => {
    const help = run("benchmark-refs.ts", ["-h"]);
    expect(help.code).toBe(0);
    expect(help.stdout).toBe(BENCHMARK_REFS_USAGE);

    const bad = run("benchmark-refs.ts", ["--dryrun"]);
    expect(bad.code).toBe(2);
    expect(bad.stderr).toContain("unknown option --dryrun");
    expect(bad.stdout).not.toContain("[run-benchmark]");
  });
});
