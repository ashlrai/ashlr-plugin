/**
 * Behavior tests for hooks/subagent-stop-rollup.ts, the SubagentStop hook
 * (Claude Code and Codex) that appends one `subagent_stop` line with the
 * subagent session's totals to ~/.ashlr/session-log.jsonl.
 * track2-hooks.test.ts covers the pure dedupe/shape helpers; these run the
 * real hook as a subprocess and check what lands in the log.
 */

import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const REPO = resolve(import.meta.dir, "..");
const HOOK = join(REPO, "hooks", "subagent-stop-rollup.ts");

let home: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "subagent-stop-"));
  mkdirSync(join(home, ".ashlr"), { recursive: true });
  writeFileSync(
    join(home, ".ashlr", "stats.json"),
    JSON.stringify({
      schemaVersion: 2,
      sessions: {
        "sub-a": {
          startedAt: "2026-12-15T10:00:00.000Z",
          lastSavingAt: "2026-12-15T10:05:00.000Z",
          calls: 4,
          tokensSaved: 1200,
          byTool: {
            ashlr__grep: { calls: 3, tokensSaved: 900 },
            ashlr__read: { calls: 1, tokensSaved: 300 },
          },
        },
      },
      lifetime: { calls: 4, tokensSaved: 1200, byTool: {}, byDay: {} },
    }),
  );
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

function runHook(opts: { stdin?: string; env?: Record<string, string>; hook?: string } = {}) {
  const env: Record<string, string> = {
    HOME: home,
    USERPROFILE: home,
    PATH: process.env.PATH ?? "",
    // Consolidation is a detached side process; keep it out of these runs.
    ASHLR_GENOME_AUTO: "0",
    ...opts.env,
  };
  if (process.env.TMPDIR) env.TMPDIR = process.env.TMPDIR;
  const res = Bun.spawnSync({
    cmd: [process.execPath, opts.hook ?? HOOK],
    env,
    stdin: new TextEncoder().encode(opts.stdin ?? ""),
    stdout: "pipe",
    stderr: "pipe",
    timeout: 15_000,
  });
  return { code: res.exitCode, stdout: res.stdout.toString() };
}

function logLines(): Array<Record<string, unknown>> {
  const p = join(home, ".ashlr", "session-log.jsonl");
  if (!existsSync(p)) return [];
  return readFileSync(p, "utf-8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
}

describe("subagent-stop-rollup hook", () => {
  test("logs the subagent session's totals and top tool, silently", () => {
    const res = runHook({ stdin: JSON.stringify({ task_id: "task-1", subagent_session_id: "sub-a" }) });
    expect(res.code).toBe(0);
    expect(res.stdout).toBe("");
    const lines = logLines();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      event: "subagent_stop",
      task_id: "task-1",
      subagent_session_id: "sub-a",
      tokens_saved: 1200,
      calls: 4,
      top_tool: "ashlr__grep",
    });
  });

  test("Codex payload: agent_id is the identity and session_id names the stats bucket", () => {
    runHook({ stdin: JSON.stringify({ agent_id: "agent-9", agent_type: "explorer", session_id: "sub-a" }) });
    expect(logLines()[0]).toMatchObject({
      task_id: "agent-9",
      agent_id: "agent-9",
      agent_type: "explorer",
      subagent_session_id: "sub-a",
      tokens_saved: 1200,
    });
  });

  test("an unknown subagent session logs zero totals instead of failing", () => {
    expect(runHook({ stdin: JSON.stringify({ task_id: "task-2", subagent_session_id: "sub-none" }) }).code).toBe(0);
    expect(logLines()[0]).toMatchObject({ task_id: "task-2", tokens_saved: 0, calls: 0, top_tool: null });
  });

  test("ASHLR_SESSION_LOG=0 writes nothing", () => {
    const res = runHook({
      stdin: JSON.stringify({ task_id: "task-1", subagent_session_id: "sub-a" }),
      env: { ASHLR_SESSION_LOG: "0" },
    });
    expect(res.code).toBe(0);
    expect(logLines()).toHaveLength(0);
  });

  test("exits 0 and still logs a line with garbage stdin or a corrupt stats file", () => {
    writeFileSync(join(home, ".ashlr", "stats.json"), "{ nope");
    const res = runHook({ stdin: "not json" });
    expect(res.code).toBe(0);
    expect(res.stdout).toBe("");
    expect(logLines()[0]).toMatchObject({ event: "subagent_stop", task_id: null, tokens_saved: 0 });
  });
});

// Regression: totals came from a dynamic import whose path was built from
// CLAUDE_PLUGIN_ROOT / CODEX_PLUGIN_ROOT or from import.meta.url with
// "file://" stripped, which keeps %20 escapes (and yields "/C:/..." on
// Windows). Any install path with a space logged zero totals for every
// subagent. stop-accounting.ts had the same bug and the same fix.
describe("subagent-stop-rollup hook · install path with a space, no plugin-root env", () => {
  const parent = mkdtempSync(join(tmpdir(), "subagent-stop-copy-"));
  const root = join(parent, "plugin root");
  afterAll(() => rmSync(parent, { recursive: true, force: true }));

  test("still logs the real totals", () => {
    mkdirSync(root, { recursive: true });
    cpSync(join(REPO, "hooks"), join(root, "hooks"), { recursive: true });
    cpSync(join(REPO, "servers"), join(root, "servers"), { recursive: true });
    cpSync(join(REPO, "package.json"), join(root, "package.json"));
    symlinkSync(join(REPO, "node_modules"), join(root, "node_modules"), "junction");

    const res = runHook({
      hook: join(root, "hooks", "subagent-stop-rollup.ts"),
      stdin: JSON.stringify({ task_id: "task-1", subagent_session_id: "sub-a" }),
    });
    expect(res.code).toBe(0);
    expect(logLines()[0]).toMatchObject({ task_id: "task-1", tokens_saved: 1200, calls: 4, top_tool: "ashlr__grep" });
  });
});

// Perf regression: consolidation was spawned without unref(), so Bun kept the
// hook alive until the child exited. Every SubagentStop waited out a second
// bun start plus the whole consolidation, including a 2 s LLM probe when an
// endpoint hangs. A loopback server that never answers holds that probe open.
describe("subagent-stop-rollup hook · genome consolidation is detached", () => {
  test("the hook exits before consolidation finishes, and consolidation still completes", async () => {
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Promise<Response>(() => {}) });
    const cwd = mkdtempSync(join(tmpdir(), "subagent-stop-genome-"));
    try {
      mkdirSync(join(cwd, ".ashlrcode", "genome", "knowledge"), { recursive: true });
      const queue = join(cwd, ".ashlrcode", "genome", "proposals.jsonl");
      const proposals = [1, 2, 3]
        .map((i) => JSON.stringify({ section: "knowledge/notes.md", content: `detach regression proposal ${i}` }))
        .join("\n");
      writeFileSync(queue, proposals + "\n");
      const pending = () => (existsSync(queue) ? readFileSync(queue, "utf-8").split("\n").filter(Boolean).length : 0);

      const env: Record<string, string> = {
        HOME: home,
        USERPROFILE: home,
        PATH: process.env.PATH ?? "",
        ASHLR_LLM_URL: `http://127.0.0.1:${server.port}/`,
      };
      if (process.env.TMPDIR) env.TMPDIR = process.env.TMPDIR;
      const proc = Bun.spawn({
        cmd: [process.execPath, HOOK],
        cwd,
        env,
        stdin: new TextEncoder().encode(JSON.stringify({ task_id: "task-detach" })),
        stdout: "pipe",
        stderr: "pipe",
      });
      expect(await proc.exited).toBe(0);
      // The probe cannot resolve for 2 s, so a hook that waited on the child
      // would only exit after the queue was drained.
      expect(pending()).toBe(3);

      const deadline = Date.now() + 15_000;
      while (pending() > 0 && Date.now() < deadline) await Bun.sleep(100);
      expect(pending()).toBe(0);
      expect(readFileSync(join(cwd, ".ashlrcode", "genome", "knowledge", "notes.md"), "utf-8")).toContain("detach regression proposal 1");
    } finally {
      server.stop(true);
      rmSync(cwd, { recursive: true, force: true });
    }
  }, 30_000);
});
