/**
 * orchestrate-expand-cli.test.ts — the `bun scripts/orchestrate-expand.ts` entry block.
 *
 * Spawns the real script (the library function is covered in orchestrate-expand.test.ts).
 * Pins: JSON/YAML output, --max-nodes capping, and that a bad --tier or --max-nodes value is
 * reported as exactly that rather than as a missing flag or silently dropped.
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { dirname, join, resolve } from "path";
import { fileURLToPath } from "url";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPT = resolve(HERE, "../scripts/orchestrate-expand.ts");
const FIXTURE = resolve(HERE, "fixtures/orchestrate-tiny");

function run(...args: string[]) {
  const home = mkdtempSync(join(tmpdir(), "orch-expand-cli-"));
  try {
    const r = Bun.spawnSync([process.execPath, SCRIPT, ...args], { env: { ...process.env, HOME: home } });
    return { code: r.exitCode, out: r.stdout.toString(), err: r.stderr.toString() };
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

describe("orchestrate-expand CLI", () => {
  test("prints a JSON task graph for valid flags", () => {
    const r = run("--goal", "Add logging", "--scope", FIXTURE, "--tier", "pro");
    expect(r.code).toBe(0);
    const g = JSON.parse(r.out);
    expect(g.goal).toBe("Add logging");
    expect(g.tier).toBe("pro");
    expect(g.nodes.map((n: { id: string }) => n.id).sort()).toEqual(["node-api", "node-auth", "node-billing"]);
  });

  test("--max-nodes caps the node count and --yaml switches the format", () => {
    const r = run("--goal", "g", "--scope", FIXTURE, "--tier", "team", "--max-nodes", "2", "--yaml");
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/^id: /m);
    expect(r.out.match(/^ {2}- id: /gm) ?? r.out.match(/^- id: /gm) ?? []).toHaveLength(2);
  });

  test("an unknown --tier names the bad value instead of calling the flag missing", () => {
    const r = run("--goal", "g", "--scope", FIXTURE, "--tier", "gold");
    expect(r.code).toBe(2);
    expect(r.err).toContain('"gold"');
    expect(r.err).not.toContain("missing required");
  });

  test("a non-numeric --max-nodes is rejected, not ignored", () => {
    const r = run("--goal", "g", "--scope", FIXTURE, "--tier", "pro", "--max-nodes", "abc");
    expect(r.code).toBe(2);
    expect(r.err).toContain("--max-nodes");
    expect(r.out).toBe("");
  });

  test("missing flags are all listed", () => {
    const r = run("--goal", "g");
    expect(r.code).toBe(2);
    expect(r.err).toContain("--scope, --tier");
  });

  test("--help exits 0 with usage", () => {
    const r = run("--help");
    expect(r.code).toBe(0);
    expect(r.out).toContain("Usage:");
  });

  test("a scope that is not a folder exits 1 with a fix line", () => {
    const r = run("--goal", "g", "--scope", join(FIXTURE, "does-not-exist"), "--tier", "pro");
    expect(r.code).toBe(1);
    expect(r.err).toContain("fix:");
  });
});
