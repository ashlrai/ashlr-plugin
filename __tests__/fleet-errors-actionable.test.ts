/**
 * Actionable refusal contracts for the fleet MCP tools and the script entry
 * points changed in the errmsg pass: every caller mistake renders
 * `<tool>: what / why / fix`, never a stack frame, and the fix names the
 * exact call or command to retry.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { getTool, refusalResult, type ToolResult } from "../servers/_tool-base";
import "../servers/fleet-state-server-handlers";
import "../servers/fleet-session-server-handlers";
import "../servers/fleet-events-server-handlers";
import "../servers/fleet-actions-server-handlers";
import "../servers/fleet-intent-server-handlers";
import "../servers/fleet-resources-server-handlers";
import "../servers/fleet-health-server-handlers";
import "../servers/fleet-snapshot-server-handlers";
import "../servers/fleet-browser-server-handlers";
import "../servers/fleet-steer-server-handlers";

const ROOT = resolve(import.meta.dir, "..");
const STACK_FRAME = /\n\s+at .*:\d+:\d+\)?/;

const dirs: string[] = [];
const fixture = () => { const dir = mkdtempSync(join(tmpdir(), "fleet-errmsg-")); dirs.push(dir); return dir; };
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function assertRefusal(result: ToolResult, tool: string, fixContains: string): string {
  expect(result.isError).toBe(true);
  const text = result.content[0]!.text;
  expect(text).toStartWith(`${tool}: `);
  expect(text).toContain("\n  why: ");
  expect(text).toContain("\n  fix: ");
  expect(text.slice(text.indexOf("\n  fix: "))).toContain(fixContains);
  expect(text).not.toMatch(STACK_FRAME);
  return text;
}

const handle = (name: string, args: unknown) =>
  getTool(name)!.handler(args as Record<string, unknown>, { env: {} });

describe("refusalResult renders the shared what/why/fix shape", () => {
  test("isError text starts with the tool name and ends without a stack", () => {
    const result = refusalResult("ashlr__demo", { what: "did not work", why: "a reason", fix: "do this" });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toBe("ashlr__demo: did not work\n  why: a reason\n  fix: do this");
  });
});

describe("fleet tool argument refusals are actionable", () => {
  test("fleet_state explains it takes no arguments", async () => {
    assertRefusal(await handle("ashlr__fleet_state", { path: ".env" }), "ashlr__fleet_state", "ashlr__fleet_state with {}");
  });

  test("fleet_session names job_id and points at fleet_state", async () => {
    for (const args of [{}, { job_id: "../escape" }, { job_id: "RQ-1", path: "/" }]) {
      assertRefusal(await handle("ashlr__fleet_session", args), "ashlr__fleet_session", '"job_id":"RQ-');
    }
  });

  test("fleet_events explains the cursor contract", async () => {
    const badCursor = assertRefusal(await handle("ashlr__fleet_events", { cursor: "bad" }), "ashlr__fleet_events", "ashlr__fleet_events {}");
    expect(badCursor).toContain("invalid fleet events cursor");
    const badLimit = assertRefusal(await handle("ashlr__fleet_events", { limit: 201 }), "ashlr__fleet_events", "ashlr__fleet_events {}");
    expect(badLimit).toContain('"limit" (an integer from 1 to 200)');
    assertRefusal(await handle("ashlr__fleet_events", { path: "/tmp" }), "ashlr__fleet_events", "ashlr__fleet_events {}");
  });

  test("fleet_act and fleet_intent spell out each action's fields", async () => {
    const act = assertRefusal(
      await handle("ashlr__fleet_act", { action: "explode", requested_by: "router", reason: "test" }),
      "ashlr__fleet_act", "requested_by");
    expect(act).toContain("invalid fleet action");
    const intent = assertRefusal(
      await handle("ashlr__fleet_intent", { action: "set-slot", lane: "dev", reason: "r", requested_by: "x" }),
      "ashlr__fleet_intent", '"action":"set-slot"');
    expect(intent).toContain("invalid fleet");
  });

  test("fleet_resources explains it takes no arguments", async () => {
    assertRefusal(await handle("ashlr__fleet_resources", { hours: 6 }), "ashlr__fleet_resources", "ashlr__fleet_resources with {}");
  });

  test("fleet_ghosts and fleet_dirty_triage refuse bad arguments", async () => {
    const ghosts = assertRefusal(await handle("ashlr__fleet_ghosts", { root: "/" }), "ashlr__fleet_ghosts", "{}");
    expect(ghosts).toContain("invalid fleet health arguments");
    const triage = assertRefusal(await handle("ashlr__fleet_dirty_triage", { staleDays: 0 }), "ashlr__fleet_dirty_triage", "schema-shaped arguments");
    expect(triage).toContain("invalid fleet health arguments");
  });

  test("fleet_snapshot explains cursors and its single argument", async () => {
    const cursor = assertRefusal(await handle("ashlr__fleet_snapshot", { cursor: "bad" }), "ashlr__fleet_snapshot", "ashlr__fleet_snapshot {}");
    expect(cursor).toContain("invalid fleet snapshot cursor");
    const args = assertRefusal(await handle("ashlr__fleet_snapshot", { since: "x" }), "ashlr__fleet_snapshot", '"cursor"');
    expect(args).toContain("invalid fleet snapshot arguments");
  });

  test("fleet_direction keeps the protected-files message and explains commands", async () => {
    const protected_ = assertRefusal(
      await handle("ashlr__fleet_direction", { command: "read", direction: "DIRECTION-PROPOSED.md" }),
      "ashlr__fleet_direction", '"command":"read"');
    expect(protected_).toContain("MASON-INBOX.md and VISION.md are protected");
    const bad = assertRefusal(await handle("ashlr__fleet_direction", { command: "oops" }), "ashlr__fleet_direction", '"command":"read"');
    expect(bad).toContain("invalid fleet direction command");
  });

  test("fleet_browser spells out job/cursor/limit and explains a missing view", async () => {
    const bad = assertRefusal(await handle("ashlr__fleet_browser", { job: "../escape" }), "ashlr__fleet_browser", '"job":"RQ-');
    expect(bad).toContain("invalid fleet browser");
    // Missing frames for a real job id is a data problem, not an argument
    // mistake; run the registered handler under an isolated HOME to reach it.
    const home = fixture();
    const proc = Bun.spawnSync([process.execPath, "-e", `
      await import('./servers/fleet-browser-server-handlers.ts');
      const { getTool } = await import('./servers/_tool-base.ts');
      console.log(JSON.stringify(await getTool('ashlr__fleet_browser').handler({ job: 'RQ-404' }, { env: {} })));
    `], { cwd: ROOT, env: { HOME: home, USERPROFILE: home, PATH: "/usr/bin:/bin" } });
    expect(proc.exitCode).toBe(0);
    const missing = JSON.parse(proc.stdout.toString()) as ToolResult;
    expect(assertRefusal(missing, "ashlr__fleet_browser", "ashlr__fleet_state")).toContain("browser view unavailable");
  });

  test("fleet steer trio explains its contract", async () => {
    for (const name of ["ashlr__fleet_lanes", "ashlr__fleet_proposals"]) {
      const result = assertRefusal(await handle(name, { root: "/" }), name, `call ${name} with {}`);
      expect(result).toContain("invalid fleet steer");
    }
    const propose = assertRefusal(
      await handle("ashlr__fleet_propose", { action: "kill", lane: "dev", author: "a", reason: "r" }),
      "ashlr__fleet_propose", '"action":"set-slots"');
    expect(propose).toContain("invalid fleet steer");
  });
});

describe("script entry points render what/why/fix instead of a stack", () => {
  const run = (script: string, args: string[]) => {
    const home = fixture();
    const proc = Bun.spawnSync([process.execPath, join(ROOT, script), ...args], {
      cwd: ROOT, env: { PATH: process.env.PATH ?? "", HOME: home, USERPROFILE: home },
    });
    return { code: proc.exitCode, stderr: proc.stderr.toString(), stdout: proc.stdout.toString() };
  };
  const assertScriptError = (stderr: string, name: string, fixContains: string) => {
    expect(stderr).toStartWith(`${name}: `);
    expect(stderr).toContain("\n  why: ");
    expect(stderr).toContain("\n  fix: ");
    expect(stderr.slice(stderr.indexOf("\n  fix: "))).toContain(fixContains);
    expect(stderr).not.toMatch(STACK_FRAME);
  };

  test("brief-eval names the bad level and the exact flag to rerun", () => {
    const r = run("scripts/brief-eval.ts", ["--level", "bogus"]);
    expect(r.code).toBe(2);
    assertScriptError(r.stderr, "ashlr brief-eval", "--level lite");
    expect(r.stderr).toContain('unknown level "bogus"');
  });

  test("brief-eval an unwritable --out path is a filesystem fix, not a crash", () => {
    const r = run("scripts/brief-eval.ts", ["--json", "--out", join(fixture(), "missing", "out.json")]);
    expect(r.code).toBe(1);
    assertScriptError(r.stderr, "ashlr brief-eval", "ls -la");
    expect(r.stderr).toContain("does not exist");
  });

  test("bench with an empty --dir names the flag to fix it", () => {
    const r = run("servers/bench.ts", ["--dir", fixture()]);
    expect(r.code).toBe(1);
    assertScriptError(r.stderr, "ashlr bench", "--path <file>");
    expect(r.stderr).toContain("no files found to benchmark");
  });

  test("bench with no --path or --dir asks for one instead of scanning a sibling checkout", () => {
    const r = run("servers/bench.ts", []);
    expect(r.code).toBe(1);
    assertScriptError(r.stderr, "ashlr bench", "--dir <dir>");
    expect(r.stderr).toContain("nothing to benchmark");
    expect(r.stderr).not.toContain("ashlr-core-efficiency");
  });

  test("bench with a missing --dir reports the path and the fix", () => {
    const missing = join(fixture(), "does-not-exist");
    const r = run("servers/bench.ts", ["--dir", missing]);
    expect(r.code).toBe(1);
    assertScriptError(r.stderr, "ashlr bench", "ls -la");
    expect(r.stderr).toContain("does not exist");
  });

  test("install-genome-hooks on an unwritable hooks dir is a path fix, not a stack", () => {
    const repo = fixture();
    execFileSync("git", ["init", "-q"], { cwd: repo });
    // Point core.hooksPath at a regular file so every hook write fails ENOTDIR.
    execFileSync("git", ["config", "core.hooksPath", ".git-hooks"], { cwd: repo });
    writeFileSync(join(repo, ".git-hooks"), "occupied");
    const r = run("scripts/install-genome-hooks.ts", ["--cwd", repo]);
    expect(r.code).toBe(1);
    assertScriptError(r.stderr, "ashlr install-genome-hooks", "ls -la");
  });
});
