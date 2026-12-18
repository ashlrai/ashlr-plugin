/**
 * post-tool-use-genome.test.ts — behavioral tests for
 * hooks/post-tool-use-genome.ts.
 *
 * The hook is registered in hooks/hooks.json AND hooks/codex-hooks.json on
 * the broadest PostToolUse matcher set in the plugin (Read|Grep|Edit|Write|
 * Bash|MultiEdit|NotebookEdit plus every ashlr__* MCP tool) — it fires on
 * nearly every tool call a real session makes — yet it had no dedicated
 * suite. scripts/genome-auto-propose.test.ts pins runPropose's filters;
 * these tests pin the hook's own contract:
 *
 *   - Never writes to stdout and always exits 0 — fire-and-forget; a hook
 *     that emits text or exits non-zero can corrupt the host's hook
 *     channel or block the agent.
 *   - A qualifying payload appends one proposal line to the nearest
 *     .ashlrcode/genome/proposals.jsonl with the documented record shape.
 *   - ASHLR_GENOME_AUTO=0 short-circuits before stdin is even read.
 *   - ~/.ashlr/config.json { "genomeAuto": false } suppresses proposals.
 *   - Non-whitelisted tools, short content, malformed stdin, and a missing
 *     genome dir all produce no proposal but still exit 0.
 *   - Every run appends one ~/.ashlr/hook-timings.jsonl record named
 *     "post-tool-use-genome" with the observed tool and outcome.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawn } from "bun";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const HOOK = resolve(import.meta.dir, "../../hooks/post-tool-use-genome.ts");

let home: string;
let project: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "ashlr-ptug-home-"));
  mkdirSync(join(home, ".ashlr"), { recursive: true });
  project = mkdtempSync(join(tmpdir(), "ashlr-ptug-proj-"));
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
  rmSync(project, { recursive: true, force: true });
});

/** Long enough to pass the 400-char minimum and carrying a signal token. */
const SIGNAL_TEXT =
  "architecture: the session cache now invalidates on mtime rather than on " +
  "a fixed TTL, a decision that trades a stat syscall per read for never " +
  "serving stale file contents. The invariant we preserve is that a tool " +
  "result always reflects what is on disk at call time; the trade-off is " +
  "one extra syscall per cache hit, which benchmarks show is cheaper than " +
  "the stale-read bugs the TTL produced. This pattern mirrors how the " +
  "embedding cache already reconciles.";

function genomeDir(): string {
  return join(project, ".ashlrcode", "genome");
}
function proposalsPath(): string {
  return join(genomeDir(), "proposals.jsonl");
}
function timingsPath(): string {
  return join(home, ".ashlr", "hook-timings.jsonl");
}

function readProposals(): Array<Record<string, unknown>> {
  if (!existsSync(proposalsPath())) return [];
  return readFileSync(proposalsPath(), "utf-8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Record<string, unknown>);
}

function readTimings(): Array<Record<string, unknown>> {
  if (!existsSync(timingsPath())) return [];
  return readFileSync(timingsPath(), "utf-8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Record<string, unknown>);
}

async function runHook(
  payload: object | string | null,
  extraEnv: Record<string, string> = {},
): Promise<{ code: number; stdout: string; stderr: string }> {
  // Strip env vars that would change hook behavior between machines.
  const {
    ASHLR_GENOME_AUTO: _ga,
    ASHLR_HOOK_TIMINGS: _ht,
    PROJECT_ROOT: _pr,
    ...clean
  } = process.env;
  const proc = spawn({
    cmd: ["bun", "run", HOOK],
    cwd: project,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
    env: { ...clean, HOME: home, USERPROFILE: home, ...extraEnv },
  });
  if (payload !== null) {
    proc.stdin.write(typeof payload === "string" ? payload : JSON.stringify(payload));
  }
  await proc.stdin.end();
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { code, stdout, stderr };
}

function qualifyingPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    hook_event_name: "PostToolUse",
    tool_name: "Read",
    tool_input: { file_path: "src/router.ts" },
    tool_result: SIGNAL_TEXT,
    session_id: "sess-test",
    ...overrides,
  };
}

describe("post-tool-use-genome hook", () => {
  test("a qualifying payload appends one proposal line and exits 0 silently", async () => {
    mkdirSync(genomeDir(), { recursive: true });
    const res = await runHook(qualifyingPayload());
    expect(res.code).toBe(0);
    expect(res.stdout).toBe("");

    const proposals = readProposals();
    expect(proposals.length).toBe(1);
    const p = proposals[0]!;
    expect(p.agentId).toBe("claude-code");
    expect(p.section).toBe("knowledge/discoveries.md");
    expect(p.operation).toBe("append");
    expect(p.generation).toBe(1);
    expect(typeof p.id).toBe("string");
    expect(typeof p.content).toBe("string");
    expect(typeof p.contentHash).toBe("string");
    expect(typeof p.timestamp).toBe("string");

    const timings = readTimings();
    expect(timings.length).toBe(1);
    expect(timings[0]!.hook).toBe("post-tool-use-genome");
    expect(timings[0]!.tool).toBe("Read");
    expect(timings[0]!.outcome).toBe("ok");
  });

  test("ASHLR_GENOME_AUTO=0 exits 0 before reading stdin and proposes nothing", async () => {
    mkdirSync(genomeDir(), { recursive: true });
    const res = await runHook(qualifyingPayload(), { ASHLR_GENOME_AUTO: "0" });
    expect(res.code).toBe(0);
    expect(res.stdout).toBe("");
    expect(readProposals()).toEqual([]);
    // The kill switch exits before stdin is read, so no tool name is known —
    // but the timing record is still written.
    const timings = readTimings();
    expect(timings.length).toBe(1);
    expect(timings[0]!.hook).toBe("post-tool-use-genome");
    expect(timings[0]!.outcome).toBe("ok");
  });

  test("~/.ashlr/config.json genomeAuto:false suppresses the proposal", async () => {
    mkdirSync(genomeDir(), { recursive: true });
    writeFileSync(join(home, ".ashlr", "config.json"), JSON.stringify({ genomeAuto: false }));
    const res = await runHook(qualifyingPayload());
    expect(res.code).toBe(0);
    expect(res.stdout).toBe("");
    expect(readProposals()).toEqual([]);
  });

  test("a non-whitelisted tool is observed in timing but proposes nothing", async () => {
    mkdirSync(genomeDir(), { recursive: true });
    const res = await runHook(qualifyingPayload({ tool_name: "TodoWrite" }));
    expect(res.code).toBe(0);
    expect(res.stdout).toBe("");
    expect(readProposals()).toEqual([]);
    const timings = readTimings();
    expect(timings.length).toBe(1);
    expect(timings[0]!.tool).toBe("TodoWrite");
    expect(timings[0]!.outcome).toBe("ok");
  });

  test("tool_result under the 400-char minimum proposes nothing", async () => {
    mkdirSync(genomeDir(), { recursive: true });
    const res = await runHook(qualifyingPayload({ tool_result: "architecture: too short" }));
    expect(res.code).toBe(0);
    expect(readProposals()).toEqual([]);
  });

  test("malformed stdin still exits 0, writes no proposal, records the run", async () => {
    mkdirSync(genomeDir(), { recursive: true });
    const res = await runHook("{not json");
    expect(res.code).toBe(0);
    expect(res.stdout).toBe("");
    expect(readProposals()).toEqual([]);
    const timings = readTimings();
    expect(timings.length).toBe(1);
    expect(timings[0]!.outcome).toBe("ok");
  });

  test("no genome dir anywhere up the tree: exit 0, no proposal file created", async () => {
    // `project` deliberately has no .ashlrcode — tmpdir ancestors don't either.
    const res = await runHook(qualifyingPayload());
    expect(res.code).toBe(0);
    expect(res.stdout).toBe("");
    expect(existsSync(proposalsPath())).toBe(false);
    const timings = readTimings();
    expect(timings.length).toBe(1);
    expect(timings[0]!.tool).toBe("Read");
  });

  test("empty stdin is a clean no-op", async () => {
    mkdirSync(genomeDir(), { recursive: true });
    const res = await runHook(null);
    expect(res.code).toBe(0);
    expect(res.stdout).toBe("");
    expect(readProposals()).toEqual([]);
    expect(readTimings().length).toBe(1);
  });
});
