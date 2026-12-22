import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { CliError, genomeSyncSkipMessage } from "../scripts/lib/cli-errors.ts";
import { parseCliArgs } from "../scripts/genome-cloud-sync.ts";

const cli = resolve(import.meta.dir, "../scripts/cli.ts");
const syncScript = resolve(import.meta.dir, "../scripts/genome-cloud-sync.ts");

function run(script: string, args: string[], cwd: string, home: string) {
  return spawnSync(process.execPath, [script, ...args], { cwd, encoding: "utf8", env: { ...process.env, HOME: home, USERPROFILE: home } });
}

describe("genomeSyncSkipMessage", () => {
  test.each([
    ["free-tier", "/ashlr-upgrade"],
    ["kill-switch", "unset ASHLR_CLOUD_GENOME_DISABLE"],
    ["no-local-genome", "/ashlr-genome-init"],
    ["no-pro-token", "/ashlr-upgrade"],
    ["no-cloud-genome", "/ashlr-genome-team-init"],
    ["network-error", "ashlr-plugin doctor"],
    ["http-503", "ashlr-plugin doctor"],
  ])("%s says why and the fix", (reason, fix) => {
    const m = genomeSyncSkipMessage(reason);
    expect(m).toContain("why:");
    expect(m).toContain("fix:");
    expect(m).toContain(fix);
  });
});

test("an unknown skip reason still names a command", () => {
  expect(genomeSyncSkipMessage("something-new")).toContain("fix: run `ashlr-plugin doctor`");
});

describe("genome-cloud-sync arguments", () => {
  test("a bad --limit is explained instead of ignored", () => {
    expect(() => parseCliArgs(["--limit=abc"])).toThrow(CliError);
    try { parseCliArgs(["--limit=0"]); } catch (e) {
      expect((e as CliError).parts.fix).toContain("--limit=100");
    }
  });
  test("an unknown option stops the run", () => {
    expect(() => parseCliArgs(["--dryrun"])).toThrow(/unknown option --dryrun/);
  });
  test("good arguments parse", () => {
    expect(parseCliArgs(["--dry-run", "--limit=25"])).toEqual({ dryRun: true, limit: 25 });
  });
  test("the CLI prints what/why/fix and exits 1 for a bad flag", () => {
    const home = mkdtempSync(join(tmpdir(), "errmsg-home-"));
    try {
      const r = run(syncScript, ["--dryrun"], home, home);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("ashlr genome-cloud-sync: unknown option --dryrun");
      expect(r.stderr).toContain("fix:");
      expect(r.stderr).not.toContain("    at ");
    } finally { rmSync(home, { recursive: true, force: true }); }
  });
});

describe("stats --since", () => {
  test("a date that is not on the calendar is rejected", () => {
    const home = mkdtempSync(join(tmpdir(), "errmsg-home-"));
    try {
      const r = run(cli, ["stats", "--json", "--since", "2026-13-45"], home, home);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("--since must be a real date as YYYY-MM-DD");
      expect(r.stderr).toContain("fix: ashlr-plugin stats --json --since 2026-01-01");
    } finally { rmSync(home, { recursive: true, force: true }); }
  });
  test("a day that does not exist in that month is rejected", () => {
    const home = mkdtempSync(join(tmpdir(), "errmsg-home-"));
    try {
      const r = run(cli, ["stats", "--json", "--since", "2026-02-30"], home, home);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("--since must be a real date");
      expect(r.stderr).not.toContain("RangeError");
    } finally { rmSync(home, { recursive: true, force: true }); }
  });
  test("a real date still works", () => {
    const home = mkdtempSync(join(tmpdir(), "errmsg-home-"));
    try {
      const r = run(cli, ["stats", "--json", "--since", "2026-02-28"], home, home);
      expect(r.status).toBe(0);
    } finally { rmSync(home, { recursive: true, force: true }); }
  });
});

describe("recut-plan with an unknown ref", () => {
  test("keeps the JSON and adds what/why/fix on stderr", () => {
    const dir = mkdtempSync(join(tmpdir(), "errmsg-recut-"));
    try {
      spawnSync("git", ["init", "-q"], { cwd: dir });
      const r = run(cli, ["recut-plan", "--base", "no-such-ref"], dir, dir);
      expect(r.status).toBe(2);
      expect(JSON.parse(r.stdout).status).toBe("unavailable");
      expect(r.stderr).toContain("could not resolve no-such-ref and HEAD to a local commit");
      expect(r.stderr).toContain("fix: git fetch origin");
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
