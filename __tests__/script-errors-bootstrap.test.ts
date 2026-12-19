/**
 * Bootstrap-time and background-script errors in the what / why / fix shape:
 * mcp-entrypoint, hook-bootstrap, setup, the genome hook installer. No stacks.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "fs";
import { mkdtempSync } from "fs";
import { tmpdir } from "os";
import { join, resolve } from "path";

import { main as installHooksMain } from "../scripts/install-genome-hooks.ts";

const ROOT = resolve(import.meta.dir, "..");
const STACK_FRAME = /\n\s+at .*:\d+:\d+\)?/;

async function run(cmd: string[], cwd = ROOT) {
  const home = mkdtempSync(join(tmpdir(), "ashlr-boot-err-"));
  const proc = Bun.spawn(cmd, {
    cwd, stdin: "ignore", stdout: "pipe", stderr: "pipe",
    env: { PATH: process.env.PATH ?? "", HOME: home, USERPROFILE: home },
  });
  const [stderr, code] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);
  return { stderr, code };
}

describe("bootstrap errors are actionable", () => {
  test("mcp-entrypoint with no server names the problem and the fix", async () => {
    const r = await run([process.execPath, "run", join(ROOT, "scripts/mcp-entrypoint.ts")]);
    expect(r.code).toBe(1);
    expect(r.stderr).toStartWith("ashlr-mcp: no server script was given");
    expect(r.stderr).toContain("\n  why: ");
    expect(r.stderr).toContain("\n  fix: ");
    expect(r.stderr).not.toMatch(STACK_FRAME);
  });

  test("hook-bootstrap with no hook path explains and stays non-blocking", async () => {
    const r = await run(["node", join(ROOT, "scripts/hook-bootstrap.mjs")]);
    expect(r.code).toBe(0);
    expect(r.stderr).toContain("no hook path was given");
    expect(r.stderr).toContain("fix: run `ashlr-plugin doctor`");
    expect(r.stderr).not.toMatch(STACK_FRAME);
  });

  test("hook-bootstrap refuses a path outside the plugin with a fix", async () => {
    const r = await run(["node", join(ROOT, "scripts/hook-bootstrap.mjs"), "/etc/passwd"]);
    expect(r.code).toBe(0);
    expect(r.stderr).toContain("refusing to run: invalid hook argument");
    expect(r.stderr).toContain("\n  fix: ");
  });

  test("genome hook installer outside a git repo says why and what to run", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ashlr-nogit-"));
    const prev = process.cwd();
    const errs: string[] = [];
    const orig = console.error;
    console.error = (m: string) => { errs.push(String(m)); };
    process.chdir(dir);
    try {
      expect(installHooksMain([])).toBe(1);
    } finally {
      process.chdir(prev);
      console.error = orig;
    }
    expect(errs.join("")).toContain("not a git repository");
    expect(errs.join("")).toContain("fix: cd into your repo");
  });

  test("setup without bun says what, why and the install command", async () => {
    const home = mkdtempSync(join(tmpdir(), "ashlr-boot-err-"));
    const proc = Bun.spawn([Bun.which("node") ?? "node", join(ROOT, "scripts/setup.mjs")], {
      cwd: ROOT, stdin: "ignore", stdout: "pipe", stderr: "pipe",
      env: { PATH: "/nonexistent", HOME: home, USERPROFILE: home },
    });
    const [stderr, code] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);
    const r = { stderr, code };
    expect(r.code).toBe(1);
    expect(r.stderr).toStartWith("setup: bun was not found\n  why: ");
    expect(r.stderr).toMatch(/\n {2}fix: .*bun\.sh\/install.*node scripts\/setup\.mjs/);
    expect(r.stderr).not.toMatch(STACK_FRAME);
  });

  test("os-gate names the failed jobs and how to re-run them", () => {
    const home = mkdtempSync(join(tmpdir(), "ashlr-boot-err-"));
    const r = Bun.spawnSync(["node", join(ROOT, "scripts/os-gate.mjs")], {
      env: { PATH: process.env.PATH ?? "", HOME: home, NEEDS: JSON.stringify({ smoke: { result: "failure" }, fast: { result: "success" } }) },
    });
    const stderr = r.stderr.toString();
    expect(r.exitCode).toBe(1);
    expect(stderr).toStartWith("OS gate failed: smoke=failure\n");
    expect(stderr).toContain("\n  why: ");
    expect(stderr).toContain("\n  fix: ");
    expect(stderr).toContain("gh run rerun --failed");
  });

  test("background scripts carry a fix line on failure paths", () => {
    const expectations: Record<string, string> = {
      "scripts/setup.mjs": "open a new terminal and run: node scripts/setup.mjs",
      "scripts/stats-cloud-sync.ts": "fix: check your network and token",
      "scripts/stats-cloud-pull.ts": "fix: check your network and token",
      "scripts/genome-cloud-pull.ts": "fix: your local genome is unchanged",
      "scripts/genome-refresh-worker.ts": "fix: npm install -g ashlr-plugin@latest",
      "scripts/genome-commit-watcher.ts": "fix: your commit is unaffected",
    };
    for (const [file, text] of Object.entries(expectations)) {
      expect(readFileSync(join(ROOT, file), "utf8")).toContain(text);
    }
  });
});
