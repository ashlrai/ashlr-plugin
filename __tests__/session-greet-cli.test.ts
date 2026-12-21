/**
 * session-greet.ts as SessionStart runs it: a bun process, HOME-scoped state.
 * The hook contract is "never break session startup": exit 0 always, greeting
 * on stderr only (stdout is parsed as hook output), state persisted every run.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const script = join(import.meta.dir, "..", "scripts", "session-greet.ts");
let home: string;
let cwd: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "ashlr-greet-cli-"));
  cwd = join(home, "proj");
  mkdirSync(cwd);
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

async function run(env: Record<string, string> = {}) {
  const clean = { ...process.env, HOME: home, NO_COLOR: "1" } as Record<string, string | undefined>;
  delete clean.ASHLR_QUIET;
  delete clean.ASHLR_NO_GREET;
  const p = Bun.spawn(["bun", "run", script], { cwd, env: { ...clean, ...env }, stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { stdout, stderr, code };
}

const statePath = () => join(home, ".ashlr", "session-state.json");
const runCount = () => JSON.parse(readFileSync(statePath(), "utf-8")).runCount;

describe("session-greet CLI", () => {
  test("first run welcomes on stderr, keeps stdout clean, and seeds state", async () => {
    const r = await run();
    expect(r.code).toBe(0);
    expect(r.stdout).toBe("");
    expect(r.stderr).toContain("Welcome to ashlr");
    expect(runCount()).toBe(1);
  });

  test("a second run is no longer a first run and bumps the count", async () => {
    await run();
    const r = await run();
    expect(r.code).toBe(0);
    expect(r.stderr).not.toContain("Welcome to ashlr");
    expect(runCount()).toBe(2);
  });

  test("ASHLR_QUIET prints nothing but still counts the run", async () => {
    const r = await run({ ASHLR_QUIET: "1" });
    expect(r.code).toBe(0);
    expect(r.stderr).toBe("");
    expect(runCount()).toBe(1);
  });

  test("a corrupt state file still exits 0 and is replaced with valid state", async () => {
    mkdirSync(join(home, ".ashlr"), { recursive: true });
    writeFileSync(statePath(), "{not json");
    const r = await run();
    expect(r.code).toBe(0);
    expect(r.stdout).toBe("");
    expect(runCount()).toBe(1);
  });
});
