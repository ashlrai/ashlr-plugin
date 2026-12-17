/**
 * Cloud, telemetry and orchestrate-expand messages say what happened, why, and
 * the fix, with no stack by default. (`script-errors-more.test.ts` covers the
 * rest of the scripts.)
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join, resolve } from "path";

import { statsSkipMessage } from "../scripts/lib/cli-errors.ts";

const ROOT = resolve(import.meta.dir, "..");
const STACK_FRAME = /\n\s+at .*:\d+:\d+\)?/;

async function run(script: string, args: string[], env: Record<string, string> = {}) {
  const home = mkdtempSync(join(tmpdir(), "ashlr-cloud-err-"));
  try {
    const proc = Bun.spawn([process.execPath, "run", join(ROOT, "scripts", script), ...args], {
      cwd: ROOT,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      env: { PATH: process.env.PATH ?? "", NO_COLOR: "1", HOME: home, USERPROFILE: home, ...env },
    });
    const [stdout, stderr, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    return { code, stdout, stderr };
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

describe("statsSkipMessage", () => {
  test("no token says how to sign in", () => {
    const m = statsSkipMessage("no-pro-token");
    expect(m).toContain("why: ");
    expect(m).toContain("fix: run /ashlr-upgrade");
  });
  test("kill switch names the variable", () => {
    expect(statsSkipMessage("kill-switch")).toContain("unset ASHLR_STATS_UPLOAD");
  });
  test("an unknown reason still points at doctor", () => {
    expect(statsSkipMessage("weird")).toContain("ashlr-plugin doctor");
  });
});

describe("cloud stats scripts", () => {
  for (const script of ["stats-cloud-sync.ts", "stats-cloud-pull.ts"]) {
    test(`${script} without a token explains the fix`, async () => {
      const r = await run(script, [], { ASHLR_PRO_TOKEN: "" });
      expect(r.stderr).toContain("not signed in");
      expect(r.stderr).toContain("fix: run /ashlr-upgrade");
      expect(r.stderr).not.toMatch(STACK_FRAME);
    });
  }
});

describe("orchestrate-expand", () => {
  test("missing flags are named with an example command", async () => {
    const r = await run("orchestrate-expand.ts", ["--goal", "x"]);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("orchestrate-expand: missing required --scope, --tier");
    expect(r.stderr).toContain("\n  why: ");
    expect(r.stderr).toContain("\n  fix: bun scripts/orchestrate-expand.ts --goal");
    expect(r.stderr).not.toMatch(STACK_FRAME);
  });

  test("a bad scope is a what/why/fix error, not a stack", async () => {
    const r = await run("orchestrate-expand.ts", ["--goal", "x", "--scope", "/no/such/dir-ashlr", "--tier", "pro"]);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("orchestrate-expand: scope is not a directory: /no/such/dir-ashlr");
    expect(r.stderr).toContain("\n  fix: pass a real folder");
    expect(r.stderr).not.toMatch(STACK_FRAME);
    expect(r.stderr).not.toContain("unexpected error");
  });
});

describe("telemetry flush", () => {
  test("a skip says why", async () => {
    const r = await run("telemetry-flush.ts", [], { ASHLR_TELEMETRY: "off" });
    expect(r.stderr).toContain("flush skipped: telemetry-off");
    expect(r.stderr).toContain("why: telemetry is off");
  });
});

describe("genome-cloud-pull messages", () => {
  const src = readFileSync(join(ROOT, "scripts", "genome-cloud-pull.ts"), "utf8");
  for (const lead of [
    "cloud genome is still being built",
    "could not fetch the genome decryption key",
    "could not decrypt section",
    "skipped section with unsafe path",
  ]) {
    test(`"${lead}" carries why and fix`, () => {
      const at = src.indexOf(lead);
      expect(at).toBeGreaterThan(-1);
      const tail = src.slice(at, at + 400);
      expect(tail).toContain("\\n  why: ");
      expect(tail).toContain("\\n  fix: ");
    });
  }
});
