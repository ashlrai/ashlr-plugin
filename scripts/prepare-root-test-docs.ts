import { mkdirSync, readFileSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { generatedFiles, ROOT } from "../site/scripts/freshness.ts";

const CORPUS_REL_PATH = "site/lib/docs.generated.json";

/**
 * Deterministic env for `bun run test` child workers.
 * Setting NO_COLOR=1 and stripping FORCE_COLOR stops `bun test --parallel=4`
 * from injecting FORCE_COLOR=1 into workers when stdout inherits a local TTY,
 * which otherwise pollutes ANSI escapes into status-line, doctor and JSON CLI
 * stderr tests that pass in CI's piped environment.
 */
export function rootTestChildEnv(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base, ASHLR_STATS_SYNC: "1", NO_COLOR: "1" };
  delete env.FORCE_COLOR;
  return env;
}

/** The corpus is a build artifact excluded by AGENTS.md, unlike authored facts.
 * Prepare only that fixed artifact before parallel test workers can read it.
 * Keep product facts and authored references untouched so freshness detects drift.
 */
export function prepareRootTestDocs(root = ROOT): void {
  const corpus = generatedFiles(root).get(CORPUS_REL_PATH);
  if (typeof corpus !== "string") throw new Error("Generated docs corpus is unavailable");
  const target = join(root, CORPUS_REL_PATH);
  if (existsSync(target) && readFileSync(target, "utf8") === corpus) return;
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, corpus);
}

/**
 * Prepare the excluded docs corpus for the duration of `run`, then restore its
 * prior on-disk state so `bun run test` never leaves the hot file dirty in a
 * contributor's working tree.
 */
export async function withPreparedRootTestDocs<T>(run: () => Promise<T>, root = ROOT): Promise<T> {
  const target = join(root, CORPUS_REL_PATH);
  const hadPrevious = existsSync(target);
  const previous = hadPrevious ? readFileSync(target) : null;
  prepareRootTestDocs(root);
  try {
    return await run();
  } finally {
    if (hadPrevious && previous !== null) {
      const current = existsSync(target) ? readFileSync(target) : null;
      if (!current || !current.equals(previous)) writeFileSync(target, previous);
    } else if (!hadPrevious && existsSync(target)) {
      rmSync(target, { force: true });
    }
  }
}

// CLI entry for runners that call `bun test` directly (coverage.yml needs
// flags run-root-tests.ts does not forward) so they get the same preparation.
if (import.meta.main) prepareRootTestDocs();
