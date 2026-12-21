import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Fleet commands that refuse must say what, why and the fix; the thrown reason is kept.
const root = mkdtempSync(join(tmpdir(), "errmsg-fleet-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const run = (script: string, ...args: string[]) =>
  Bun.spawnSync([process.execPath, join(import.meta.dir, "../scripts", script), ...args], { env: { ...process.env, HOME: root } });
const stderrJson = (r: ReturnType<typeof run>) => JSON.parse(r.stderr.toString()) as { error: string; usage: string };
const actionable = (error: string) => {
  expect(error).toContain("why:");
  expect(error).toContain("fix:");
  expect(error).toContain("nothing was written");
  expect(error).not.toMatch(/\n\s+at /);
};

test("fleet-steer keeps the thrown reason and explains the refusal", () => {
  const r = run("fleet-steer.ts", "propose", "--root", root, "--action", "set-slots", "--lane", "bad lane!", "--slots", "6", "--author", "a", "--reason", "x");
  expect(r.exitCode).toBe(1);
  const { error, usage } = stderrJson(r);
  expect(error).toContain("Steer command failed: invalid fleet steer lane");
  expect(error).toContain("steer-proposals.jsonl is writable");
  actionable(error);
  expect(usage).toContain("Usage: fleet-steer");
});

test("fleet-steer with no subcommand falls back to the generic what, not the usage text", () => {
  const { error } = stderrJson(run("fleet-steer.ts"));
  expect(error).toContain("an argument or file path was not accepted");
  actionable(error);
});

test("fleet-direction and fleet-controller refuse with why and fix", () => {
  const d = stderrJson(run("fleet-direction.ts", "--bogus"));
  expect(d.error).toContain("Direction command failed");
  expect(d.error).toContain("DIRECTION-PROPOSED.md is writable");
  actionable(d.error);
  const c = stderrJson(run("fleet-controller.ts", "--apply"));
  expect(c.error).toContain("Controller plan failed");
  actionable(c.error);
});

test("fleet-blockers usage names why and the command to run", () => {
  const r = run("fleet-blockers.ts", "--help");
  expect(r.exitCode).toBe(1);
  const text = r.stderr.toString();
  expect(text).toContain("  why: it takes at most one folder");
  expect(text).toContain("  fix: bun scripts/fleet-blockers.ts");
});

