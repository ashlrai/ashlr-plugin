/**
 * session-log-append.test.ts — behavioral tests for hooks/session-log-append.ts.
 *
 * This PostToolUse hook runs after EVERY tool call in a session and appends
 * one JSONL line to ~/.ashlr/session-log.jsonl. That file is read back by
 * hooks/pretooluse-budget-guard.ts to estimate session spend — so the record
 * schema is a real public contract, yet only the codex host-name was tested.
 * These tests pin:
 *
 *   - One JSONL line per invocation with the documented schema
 *     { ts, agent, event:"tool_call", tool, cwd, session, input_size, output_size }.
 *   - agent = ASHLR_MCP_HOST, defaulting to "claude-code".
 *   - session = payload.session_id, else ASHLR_SESSION_ID, else
 *     CLAUDE_SESSION_ID, else a stable "h<hex>" hash fallback.
 *   - input_size = bytes of JSON.stringify(tool_input);
 *     output_size = bytes of (tool_result ?? tool_response).
 *   - ASHLR_SESSION_LOG=0 is a kill switch — no file is created.
 *   - At 10MB the log rotates: current → .jsonl.1, prior .1 → .jsonl.2.
 *   - Malformed or missing payloads still append a "tool_call" record with
 *     tool "unknown" and always exit 0 — the hook never blocks the agent.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawn } from "bun";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "fs";
import { tmpdir } from "os";
import { join, resolve } from "path";

const HOOK = resolve(import.meta.dir, "../../hooks/session-log-append.ts");

let home = "";

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "ashlr-sla-home-"));
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

const LOG = () => join(home, ".ashlr", "session-log.jsonl");

async function runHook(
  payload: object | string | null,
  extraEnv: Record<string, string> = {},
): Promise<{ code: number; stdout: string; stderr: string }> {
  const { ASHLR_SESSION_LOG: _sl, ASHLR_MCP_HOST: _host, ASHLR_SESSION_ID: _sid, CLAUDE_SESSION_ID: _cs, ...clean } = process.env;
  const proc = spawn({
    cmd: ["bun", "run", HOOK],
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
    env: { ...clean, HOME: home, ...extraEnv },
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

function readRecords(): Array<Record<string, unknown>> {
  return readFileSync(LOG(), "utf-8")
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as Record<string, unknown>);
}

const payload = (over: Record<string, unknown> = {}) => ({
  hook_event_name: "PostToolUse",
  session_id: "sess-1",
  tool_name: "Read",
  tool_input: { file_path: "src/a.ts" },
  tool_response: { content: "file body" },
  ...over,
});

describe("session-log-append — record schema", () => {
  test("appends one JSONL line with the documented fields", async () => {
    const r = await runHook(payload());
    expect(r.code).toBe(0);
    const recs = readRecords();
    expect(recs).toHaveLength(1);
    const rec = recs[0]!;
    expect(rec["event"]).toBe("tool_call");
    expect(rec["agent"]).toBe("claude-code");
    expect(rec["tool"]).toBe("Read");
    expect(rec["session"]).toBe("sess-1");
    expect(typeof rec["ts"]).toBe("string");
    expect(Number.isNaN(Date.parse(String(rec["ts"])))).toBe(false);
    expect(typeof rec["cwd"]).toBe("string");
    expect(rec["input_size"]).toBe(Buffer.byteLength(JSON.stringify({ file_path: "src/a.ts" }), "utf-8"));
    expect(rec["output_size"]).toBe(Buffer.byteLength(JSON.stringify({ content: "file body" }), "utf-8"));
  });

  test("ASHLR_MCP_HOST overrides the default agent name", async () => {
    const r = await runHook(payload(), { ASHLR_MCP_HOST: "codex-cli" });
    expect(r.code).toBe(0);
    expect(readRecords()[0]!["agent"]).toBe("codex-cli");
  });

  test("tool_result wins over tool_response for output_size", async () => {
    const r = await runHook(payload({ tool_result: { text: "res" }, tool_response: { big: "payload" } }));
    expect(r.code).toBe(0);
    expect(readRecords()[0]!["output_size"]).toBe(Buffer.byteLength(JSON.stringify({ text: "res" }), "utf-8"));
  });

  test("a string tool_result is measured by its own byte length", async () => {
    const r = await runHook(payload({ tool_response: undefined, tool_result: "x".repeat(50) }));
    expect(r.code).toBe(0);
    expect(readRecords()[0]!["output_size"]).toBe(50);
  });

  test("session falls back to ASHLR_SESSION_ID then CLAUDE_SESSION_ID", async () => {
    await runHook(payload({ session_id: undefined }), { ASHLR_SESSION_ID: "env-sid" });
    expect(readRecords()[0]!["session"]).toBe("env-sid");
    rmSync(LOG(), { force: true });
    await runHook(payload({ session_id: undefined }), { CLAUDE_SESSION_ID: "claude-sid" });
    expect(readRecords()[0]!["session"]).toBe("claude-sid");
  });

  test("with no session hint the record gets an h<hex> fallback id", async () => {
    const r = await runHook(payload({ session_id: undefined }));
    expect(r.code).toBe(0);
    expect(readRecords()[0]!["session"]).toMatch(/^h[0-9a-f]+$/);
  });
});

describe("session-log-append — kill switch and failure tolerance", () => {
  test("ASHLR_SESSION_LOG=0 writes nothing and exits 0", async () => {
    const r = await runHook(payload(), { ASHLR_SESSION_LOG: "0" });
    expect(r.code).toBe(0);
    expect(existsSync(LOG())).toBe(false);
  });

  test("malformed payload still appends a record with tool 'unknown'", async () => {
    const r = await runHook("{not json");
    expect(r.code).toBe(0);
    const rec = readRecords()[0]!;
    expect(rec["tool"]).toBe("unknown");
    expect(rec["event"]).toBe("tool_call");
    expect(rec["input_size"]).toBe(0);
    expect(rec["output_size"]).toBe(0);
  });

  test("empty stdin still appends a record and exits 0", async () => {
    const r = await runHook("");
    expect(r.code).toBe(0);
    expect(readRecords()[0]!["tool"]).toBe("unknown");
  });
});

describe("session-log-append — rotation", () => {
  test("at 10MB the log rotates .jsonl -> .1 and .1 -> .2", async () => {
    mkdirSync(join(home, ".ashlr"), { recursive: true });
    const tenMb = "y".repeat(10 * 1024 * 1024);
    writeFileSync(LOG(), tenMb);
    writeFileSync(LOG() + ".1", "previous-rotation\n");
    const r = await runHook(payload());
    expect(r.code).toBe(0);
    // Fresh log contains only the new record; old content moved to .1; .1 moved to .2.
    const recs = readRecords();
    expect(recs).toHaveLength(1);
    expect(recs[0]!["tool"]).toBe("Read");
    expect(readFileSync(LOG() + ".1", "utf-8")).toBe(tenMb);
    expect(readFileSync(LOG() + ".2", "utf-8")).toBe("previous-rotation\n");
  });

  test("under the cap the log appends without rotating", async () => {
    mkdirSync(join(home, ".ashlr"), { recursive: true });
    writeFileSync(LOG(), JSON.stringify({ event: "tool_call", tool: "Grep" }) + "\n");
    const r = await runHook(payload());
    expect(r.code).toBe(0);
    const recs = readRecords();
    expect(recs).toHaveLength(2);
    expect(recs[0]!["tool"]).toBe("Grep");
    expect(recs[1]!["tool"]).toBe("Read");
    expect(existsSync(LOG() + ".1")).toBe(false);
  });
});
