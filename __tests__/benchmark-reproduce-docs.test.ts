/**
 * Front-door benchmark commands must match the scripts that produce the
 * published numbers.
 *
 * The 2026-10-17 headline (per-repo means on vercel/ai, pandas, tokio) lives in
 * docs/benchmarks-v2.json, written by scripts/benchmark-refs.ts (see
 * .github/workflows/bench.yml). scripts/run-benchmark.ts measures only one repo
 * and, without --dry-run, overwrites docs/benchmarks-self.json in the checkout.
 * README and llms-full.txt once told readers to "reproduce" the headline with
 * run-benchmark.ts, and llms-full.txt left out --dry-run.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

import { parseArgs } from "../scripts/run-benchmark";

const root = join(import.meta.dir, "..");
const read = (rel: string) => readFileSync(join(root, rel), "utf8");

function mdxFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(join(root, dir))) {
    const rel = join(dir, name);
    if (statSync(join(root, rel)).isDirectory()) out.push(...mdxFiles(rel));
    else if (name.endsWith(".mdx")) out.push(rel);
  }
  return out;
}

const PUBLIC_DOCS = ["README.md", "llms.txt", "llms-full.txt", "FAQ.md", ...mdxFiles("site/content")];

describe("benchmark reproduce commands in public docs", () => {
  test("README and llms-full.txt reproduce the headline with benchmark-refs.ts --dry-run", () => {
    for (const rel of ["README.md", "llms-full.txt"]) {
      expect(read(rel), rel).toContain("bun run scripts/benchmark-refs.ts --dry-run");
    }
    expect(read("scripts/benchmark-refs.ts")).toContain('argv[i] === "--dry-run"');
    expect(read(".github/workflows/bench.yml")).toContain(
      "bun run scripts/benchmark-refs.ts --out docs/benchmarks-v2.json",
    );
  });

  test("every documented benchmark run passes --dry-run so it writes nothing", () => {
    const offenders: string[] = [];
    for (const rel of PUBLIC_DOCS) {
      read(rel).split("\n").forEach((line, i) => {
        for (const m of line.matchAll(/bun run scripts\/(?:run-benchmark|benchmark-refs)\.ts[^`\n]*/g)) {
          if (!m[0].includes("--dry-run")) offenders.push(`${rel}:${i + 1}: ${m[0]}`);
        }
      });
    }
    expect(offenders).toEqual([]);
    expect(parseArgs(["--repo", "x", "--dry-run", "--compare"], root)).toMatchObject({
      dryRun: true,
      compare: true,
    });
  });

  test("plugin subcommands are spelled ashlr-plugin, not the Ashlr Hub `ashlr` CLI", () => {
    const offenders: string[] = [];
    for (const rel of PUBLIC_DOCS) {
      read(rel).split("\n").forEach((line, i) => {
        if (/`ashlr (stats|tools|manifest|doctor|codex-[a-z]+|genome-refresh|selftest|recut-plan)\b/.test(line)) {
          offenders.push(`${rel}:${i + 1}`);
        }
      });
    }
    expect(offenders).toEqual([]);
  });
});
