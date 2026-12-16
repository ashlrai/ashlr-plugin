/**
 * embed-file-worker.test.ts — behavior contract for scripts/embed-file-worker.ts,
 * the detached worker the post-tool-use hook spawns for every edited file.
 *
 * Contract: it embeds in-project code files into ~/.ashlr/context.db, ignores
 * paths outside the working directory (hook payloads are attacker-influenced),
 * skips tiny/oversized/missing inputs, honours ASHLR_CONTEXT_DB_DISABLE, and
 * always exits 0 so it can never wedge or fail the host session.
 */

import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";

const WORKER = join(import.meta.dir, "../scripts/embed-file-worker.ts");

let home: string;
let project: string;
let outside: string;

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "ashlr-ew-home-")));
  project = realpathSync(mkdtempSync(join(tmpdir(), "ashlr-ew-proj-")));
  outside = realpathSync(mkdtempSync(join(tmpdir(), "ashlr-ew-out-")));
});

afterEach(() => {
  for (const d of [home, project, outside]) rmSync(d, { recursive: true, force: true });
});

function runWorker(args: string[], env: Record<string, string> = {}) {
  const base: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined) base[k] = v;
  }
  const res = Bun.spawnSync({
    cmd: [process.execPath, WORKER, ...args],
    cwd: project,
    env: { ...base, HOME: home, USERPROFILE: home, PWD: project, ASHLR_CONTEXT_DB_DISABLE: "", ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  return { code: res.exitCode, stderr: res.stderr.toString() };
}

/** Section paths stored in the throwaway home's context.db (empty if none). */
function storedPaths(): string[] {
  const dbPath = join(home, ".ashlr", "context.db");
  if (!existsSync(dbPath)) return [];
  const db = new Database(dbPath, { readonly: true });
  try {
    return (db.query("SELECT section_path FROM embeddings").all() as Array<{ section_path: string }>).map(
      (r) => r.section_path,
    );
  } finally {
    db.close();
  }
}

const CODE = `export function greet(name: string): string {\n  return "hello " + name;\n}\n`;

describe("embed-file-worker", () => {
  test("embeds an in-project source file and exits 0", () => {
    writeFileSync(join(project, "a.ts"), CODE);
    const r = runWorker(["a.ts"]);
    expect(r.code).toBe(0);
    const paths = storedPaths();
    expect(paths.length).toBeGreaterThan(0);
    expect(paths.every((p) => p.startsWith(join(project, "a.ts")))).toBe(true);
  });

  test("with no paths it exits 0 and creates nothing", () => {
    expect(runWorker([]).code).toBe(0);
    expect(existsSync(join(home, ".ashlr", "context.db"))).toBe(false);
  });

  test("ASHLR_CONTEXT_DB_DISABLE=1 makes it a no-op", () => {
    writeFileSync(join(project, "a.ts"), CODE);
    expect(runWorker(["a.ts"], { ASHLR_CONTEXT_DB_DISABLE: "1" }).code).toBe(0);
    expect(existsSync(join(home, ".ashlr", "context.db"))).toBe(false);
  });

  test("refuses paths outside the working directory, absolute or via ..", () => {
    writeFileSync(join(outside, "secret.ts"), CODE);
    const r = runWorker([join(outside, "secret.ts"), `../${outside.split("/").pop()}/secret.ts`]);
    expect(r.code).toBe(0);
    expect(storedPaths().some((p) => p.includes("secret.ts"))).toBe(false);
  });

  test("refuses a symlink inside the project that points outside it", () => {
    writeFileSync(join(outside, "target.ts"), CODE);
    symlinkSync(join(outside, "target.ts"), join(project, "link.ts"));
    expect(runWorker(["link.ts"]).code).toBe(0);
    expect(storedPaths().some((p) => p.includes("target.ts") || p.includes("link.ts"))).toBe(false);
  });

  test("skips missing, tiny, oversized and directory inputs without failing", () => {
    writeFileSync(join(project, "tiny.ts"), "x = 1\n");
    writeFileSync(join(project, "big.txt"), "word ".repeat(30_000)); // 150 KB > 100 KB cap
    mkdirSync(join(project, "dir"));
    const r = runWorker(["nope.ts", "tiny.ts", "big.txt", "dir"]);
    expect(r.code).toBe(0);
    expect(storedPaths()).toEqual([]);
  });

  test("one bad path does not stop the good ones in the same batch", () => {
    writeFileSync(join(project, "good.ts"), CODE);
    expect(runWorker(["missing.ts", "good.ts"]).code).toBe(0);
    expect(storedPaths().some((p) => p.includes("good.ts"))).toBe(true);
  });

  test("files in unsupported languages fall back to one whole-file embedding", () => {
    writeFileSync(join(project, "notes.txt"), "The quick brown fox jumps over the lazy dog.\n".repeat(3));
    expect(runWorker(["notes.txt"]).code).toBe(0);
    expect(storedPaths()).toEqual([join(project, "notes.txt")]);
  });

  test("re-running on an unchanged file does not duplicate its rows", () => {
    writeFileSync(join(project, "notes.txt"), "The quick brown fox jumps over the lazy dog.\n".repeat(3));
    runWorker(["notes.txt"]);
    const first = storedPaths();
    runWorker(["notes.txt"]);
    expect(storedPaths()).toEqual(first);
  });
});
