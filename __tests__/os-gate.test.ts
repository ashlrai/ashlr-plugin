import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

describe("per-OS gates stay off CI Gate", () => {
  const ci = readFileSync(join(import.meta.dir, "..", ".github/workflows/ci.yml"), "utf8");
  test("CI Gate requires the full suites and the separate platform checks still exist", () => {
    expect(ci).toContain("needs: [fast, secret-shape, linux, other-os, benchmark, integration-windows]");
    for (const name of ["Gate (linux)", "Gate (windows)", "Gate (macos)", "install smoke (linux)", "install smoke (windows)", "install smoke (macos)"]) {
      expect(ci).toContain(`name: ${name}`);
    }
  });

  test("platform gates report their install smokes and Windows smoke", () => {
    const { jobs } = Bun.YAML.parse(ci) as { jobs: Record<string, { needs: string[] }> };
    expect(jobs["gate-linux"].needs).toEqual(["fast", "linux", "install-smoke-linux"]);
    expect(jobs["gate-macos"].needs).toEqual(["install-smoke-macos"]);
    expect(jobs["gate-windows"].needs).toEqual(["integration-windows", "install-smoke-windows"]);
  });
});

describe("per-OS gate script", () => {
  test("passes success and skipped, fails any other result", () => {
    const script = "scripts/os-gate.mjs";
    const ok = spawnSync("node", [script], {
      encoding: "utf8",
      env: { ...process.env, NEEDS: JSON.stringify({ fast: { result: "success" }, linux: { result: "skipped" } }) },
    });
    expect(ok.status).toBe(0);
    const bad = spawnSync("node", [script], {
      encoding: "utf8",
      env: { ...process.env, NEEDS: JSON.stringify({ smoke: { result: "failure" } }) },
    });
    expect(bad.status).not.toBe(0);
  });
});
