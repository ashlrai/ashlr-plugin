/**
 * `ashlr-plugin codex-install --dry-run` printed a hand-written text preview
 * that left out `cwd` and ASHLR_CODEX_HOOK_MODE, so it disagreed with its own
 * --json plan and with the config block in the README. The error for a missing
 * --dry-run also told the user to paste "the printed mcp_servers.ashlr block",
 * which the preview never printed.
 */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = join(import.meta.dir, "..");

function run(args: string[]): string {
  const home = mkdtempSync(join(tmpdir(), "ashlr-codex-install-"));
  try {
    const result = Bun.spawnSync(["bun", "run", join(root, "scripts/cli.ts"), ...args], {
      cwd: root,
      env: { ...process.env, HOME: home, USERPROFILE: home },
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(result.exitCode).toBe(0);
    return result.stdout.toString();
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

test("the text preview shows everything the JSON plan would write", () => {
  const text = run(["codex-install", "--dry-run"]);
  const plan = JSON.parse(run(["codex-install", "--dry-run", "--json"])) as {
    writes: Array<{ path: string; server: string; command: string; cwd: string; env: Record<string, string> }>;
  };
  const [write] = plan.writes;
  expect(text).toContain(`mcp_servers.${write!.server} to ${write!.path}`);
  expect(text).toContain(`- command: ${write!.command}\n`);
  expect(text).toContain(`- cwd: ${write!.cwd}\n`);
  expect(Object.keys(write!.env).length).toBeGreaterThan(1);
  for (const [key, value] of Object.entries(write!.env)) expect(text).toContain(`${key}=${value}`);
});

test("the text preview prints the same config block as the README", () => {
  const block = /```toml\n(\[mcp_servers\.ashlr\]\n[\s\S]*?)```/.exec(readFileSync(join(root, "README.md"), "utf8"))?.[1];
  expect(block).toBeDefined();
  expect(run(["codex-install", "--dry-run"])).toContain(block!);
});
