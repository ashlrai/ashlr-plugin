import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const SCRIPT = resolve(import.meta.dir, "..", "scripts", "install-status-line.ts");

function run(home: string, args: string[] = []) {
  return spawnSync("bun", ["run", SCRIPT, ...args], {
    encoding: "utf8",
    env: { ...process.env, HOME: home, USERPROFILE: home },
  });
}

describe("install-status-line actionable errors", () => {
  test("corrupt settings explain how to recover without dumping a stack trace", () => {
    const home = mkdtempSync(join(tmpdir(), "ashlr-status-line-home-"));
    try {
      const claudeDir = join(home, ".claude");
      mkdirSync(claudeDir, { recursive: true });
      writeFileSync(join(claudeDir, "settings.json"), "{not json");

      const result = run(home);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("ashlr install-status-line: refusing to edit Claude Code settings");
      expect(result.stderr).toContain("What happened: The settings file");
      expect(result.stderr).toContain("Why: The installer will not overwrite a settings.json file it cannot safely parse first.");
      expect(result.stderr).toContain("Fix: Open");
      expect(result.stderr).toContain("Debug: re-run with --debug to include the stack trace.");
      expect(result.stderr).not.toContain("SyntaxError:");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("write failures explain how to retry safely", () => {
    const home = mkdtempSync(join(tmpdir(), "ashlr-status-line-home-"));
    try {
      writeFileSync(join(home, ".claude"), "not a directory");

      const result = run(home);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("ashlr install-status-line: install failed");
      expect(result.stderr).toContain("What happened: The installer could not update");
      expect(result.stderr).toContain("Why: A file-system error prevented the backup or write step from completing.");
      expect(result.stderr).toContain("Fix: Check that");
      expect(result.stderr).toContain("Debug: re-run with --debug to include the stack trace.");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
