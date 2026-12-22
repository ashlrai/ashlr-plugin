/**
 * The resume CLI takes an optional branch. An option such as `--json` (accepted
 * by the flag guard) must never be read as the branch name.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const SCRIPT = resolve(import.meta.dir, "..", "scripts", "session-resume.ts");
let home: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "ashlr-resume-cli-"));
  mkdirSync(join(home, ".ashlr"), { recursive: true });
  const base = Date.now() - 2 * 60 * 60_000;
  const rows = [0, 1, 2].map((i) => JSON.stringify({
    ts: new Date(base + i * 60_000).toISOString(), event: "tool_call", tool: "ashlr__read",
    cwd: home, session: "sess-cli-1", input_size: 512, output_size: 1024,
  }));
  writeFileSync(join(home, ".ashlr", "session-log.jsonl"), rows.join("\n") + "\n");
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

function resume(args: string[]): { code: number; out: string } {
  const r = Bun.spawnSync(["bun", SCRIPT, ...args], {
    cwd: home, stdin: "ignore", stdout: "pipe", stderr: "pipe",
    env: { ...process.env, HOME: home, USERPROFILE: home, ASHLR_DEBUG: "" },
  });
  return { code: r.exitCode, out: r.stdout.toString() };
}

test("a leading option is not taken as the branch", () => {
  const r = resume(["--json"]);
  expect(r.code).toBe(0);
  expect(r.out).toContain("3 reads");
  expect(r.out).not.toContain("--json");
});

test("the branch is still read when an option comes first", () => {
  const r = resume(["--json", "feature/x"]);
  expect(r.code).toBe(0);
  expect(r.out).toContain("feature/x");
  expect(r.out).not.toContain("--json");
});
