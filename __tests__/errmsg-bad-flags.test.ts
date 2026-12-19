/**
 * Entry points that used to ignore a mistyped option and act on defaults
 * (some of them write config files). A bad option now stops before anything
 * runs, and says what was wrong, which options exist and the command to run.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { checkFlags } from "../scripts/lib/cli-errors";

const ROOT = resolve(import.meta.dir, "..");
const STACK_FRAME = /\n\s+at .*:\d+:\d+\)?/;

function run(script: string, args: string[], home: string): { code: number; stderr: string; stdout: string } {
  const r = Bun.spawnSync(["bun", join(ROOT, "scripts", script), ...args], {
    cwd: ROOT,
    stdin: "ignore",
    env: { ...process.env, HOME: home, USERPROFILE: home, ASHLR_DEBUG: "" },
    stdout: "pipe", stderr: "pipe",
  });
  return { code: r.exitCode, stderr: r.stderr.toString(), stdout: r.stdout.toString() };
}

function withHome<T>(fn: (home: string) => T): T {
  const home = mkdtempSync(join(tmpdir(), "errmsg-flags-"));
  try { return fn(home); } finally { rmSync(home, { recursive: true, force: true }); }
}

function expectRefusal(stderr: string, start: string, fixContains: string): void {
  expect(stderr).toStartWith(start);
  expect(stderr).toContain("\n  why: ");
  expect(stderr).toContain("\n  fix: ");
  expect(stderr).toContain(fixContains);
  expect(stderr).not.toMatch(STACK_FRAME);
}

describe("checkFlags", () => {
  const spec = { flags: ["--force", "-h"], valued: { "--hours": "posint", "--tier": ["pro", "team"], "--cwd": "string" } } as const;

  test("accepts known options, values and positional arguments", () => {
    expect(checkFlags("x", ["--force", "--hours", "12", "--tier", "pro", "--cwd", "/tmp", "positional"], spec)).toBeUndefined();
  });

  test("names an unknown option and lists the accepted ones", () => {
    const e = checkFlags("x", ["--forse"], spec)!;
    expect(e.parts.what).toBe("unknown option --forse");
    expect(e.parts.fix).toContain("rerun without --forse");
    expect(e.parts.fix).toContain("--force, -h, --hours <value>");
  });

  test("a valued option with nothing, or another option, after it", () => {
    for (const argv of [["--cwd"], ["--cwd", "--force"]]) {
      const e = checkFlags("x", argv, spec)!;
      expect(e.parts.what).toBe("--cwd needs a value");
      expect(e.parts.fix).toBe("bun run scripts/x.ts --cwd <value>");
    }
  });

  test("a count must be a whole number above 0", () => {
    for (const bad of ["abc", "0", "-3", "1.5"]) {
      const e = checkFlags("x", ["--hours", bad], spec)!;
      expect(e).toBeDefined();
      expect(e.parts.fix).toBe("bun run scripts/x.ts --hours 24");
    }
  });

  test("a choice lists the allowed words", () => {
    const e = checkFlags("x", ["--tier", "gold"], spec)!;
    expect(e.parts.what).toBe('--tier must be one of pro, team (got "gold")');
    expect(e.parts.fix).toBe("bun run scripts/x.ts --tier pro");
  });
});

describe("mistyped options stop the script before it acts", () => {
  test("install-permissions --dryrun does not write settings", () => {
    withHome((home) => {
      const r = run("install-permissions.ts", ["--dryrun"], home);
      expect(r.code).toBe(1);
      expectRefusal(r.stderr, "ashlr install-permissions: unknown option --dryrun", "--dry-run");
      expect(existsSync(join(home, ".claude", "settings.json"))).toBe(false);
    });
  });

  test("install-permissions --settings with no path does not fall back to ~/.claude", () => {
    withHome((home) => {
      const r = run("install-permissions.ts", ["--settings"], home);
      expect(r.code).toBe(1);
      expectRefusal(r.stderr, "ashlr install-permissions: --settings needs a value", "install-permissions.ts --settings");
      expect(existsSync(join(home, ".claude", "settings.json"))).toBe(false);
    });
  });

  test("install-status-line --bogus does not write settings", () => {
    withHome((home) => {
      const r = run("install-status-line.ts", ["--bogus"], home);
      expect(r.code).toBe(1);
      expectRefusal(r.stderr, "ashlr install-status-line: unknown option --bogus", "accepted options");
      expect(existsSync(join(home, ".claude", "settings.json"))).toBe(false);
    });
  });

  test("errors-report and hook-timings reject a non-numeric --hours", () => {
    withHome((home) => {
      for (const [script, name] of [["errors-report.ts", "ashlr errors-report"], ["hook-timings-report.ts", "ashlr hook-timings"]] as const) {
        const r = run(script, ["--hours", "abc"], home);
        expect(r.code).toBe(1);
        expectRefusal(r.stderr, `${name}: --hours must be a whole number above 0 (got "abc")`, `${script} --hours 24`);
      }
    });
  });

  test("upgrade-flow rejects an unknown --tier before opening checkout", () => {
    withHome((home) => {
      const r = run("upgrade-flow.ts", ["--tier", "gold"], home);
      expect(r.code).toBe(1);
      expectRefusal(r.stderr, 'ashlr upgrade: --tier must be one of pro, team (got "gold")', "upgrade-flow.ts --tier pro");
    });
  });

  test("scripts with only a few options name them", () => {
    withHome((home) => {
      const cases: Array<[string, string, string]> = [
        ["savings-dashboard.ts", "ashlr dashboard", "--watch, --handoff"],
        ["ollama-setup.ts", "ashlr ollama-setup", "--yes"],
        ["weekly-digest.ts", "ashlr weekly-digest", "--force"],
        ["install-genome-hooks.ts", "ashlr install-genome-hooks", "--cwd <value>"],
        ["genome-keygen.ts", "ashlr genome-keygen", "--dry-run"],
        ["genome-team-init.ts", "ashlr genome-team-init", "--wrap-all"],
      ];
      for (const [script, name, option] of cases) {
        const r = run(script, ["--bogus"], home);
        expect(r.code).toBe(1);
        expectRefusal(r.stderr, `${name}: unknown option --bogus`, option);
      }
    });
  });

  test("ashlr-plugin tools/manifest/doctor/stats reject a mistyped option", () => {
    withHome((home) => {
      for (const [argv, bad] of [[["tools", "--jsn"], "--jsn"], [["manifest", "--jsn"], "--jsn"], [["doctor", "--jsn"], "--jsn"], [["stats", "--json", "--sesion", "x"], "--sesion"]] as const) {
        const r = run("cli.ts", [...argv], home);
        expect(r.code).toBe(1);
        expectRefusal(r.stderr, `ashlr-plugin: unknown option ${bad}\n`, "accepted options");
      }
    });
  });

  test("valid invocations still run", () => {
    withHome((home) => {
      const dry = run("install-permissions.ts", ["--dry-run", "--json"], home);
      expect(dry.code).toBe(0);
      expect(run("cli.ts", ["tools", "--json"], home).code).toBe(0);
      expect(run("errors-report.ts", ["--hours", "24"], home).code).toBe(0);
    });
  });
});
