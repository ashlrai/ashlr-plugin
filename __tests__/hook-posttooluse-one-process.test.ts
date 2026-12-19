/**
 * PostToolUse for a native tool call starts ONE bun process.
 *
 * Every tool call fires PostToolUse. The session log, the genome proposer and
 * the missed-save nudge each used to start their own bun next to the inline
 * runner (four processes for a Read, ~30ms of CPU apiece). They now export
 * `decide(payload)` and run `--inline` in hooks/_inline-group.ts. These tests
 * run the shipped hooks.json command and check that the one process still
 * does all three jobs.
 */

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { spawnSync } from "child_process";
import { chmodSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join, resolve } from "path";

const ROOT = resolve(import.meta.dir, "..");
const HOOK_BOOTSTRAP = join(ROOT, "scripts", "hook-bootstrap.mjs");

interface Entry {
  file: string;
  matcher: string | null;
  ifEnv: boolean;
  inline: boolean;
}

/** The shipped PostToolUse command: its argv after `--group`, and the parsed hook entries. */
function postToolUse(): { args: string[]; entries: Entry[] } {
  const cfg = JSON.parse(readFileSync(join(ROOT, "hooks", "hooks.json"), "utf8")) as {
    hooks: Record<string, Array<{ hooks: Array<{ command: string }> }>>;
  };
  const command = cfg.hooks.PostToolUse![0]!.hooks[0]!.command.replaceAll("${CLAUDE_PLUGIN_ROOT}", ROOT);
  const argv = [...command.matchAll(/"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2]!);
  const args = argv.slice(argv.indexOf("--group") + 1);
  const entries: Entry[] = [];
  let next: Omit<Entry, "file"> = { matcher: null, ifEnv: false, inline: false };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--match") next.matcher = args[++i]!;
    else if (args[i] === "--if-env") (next.ifEnv = true), i++;
    else if (args[i] === "--inline") next.inline = true;
    else {
      entries.push({ file: args[i]!.slice(args[i]!.lastIndexOf("/") + 1), ...next });
      next = { matcher: null, ifEnv: false, inline: false };
    }
  }
  return { args, entries };
}

const NATIVE_TOOLS = ["Read", "Grep", "Edit", "Write", "MultiEdit", "Bash", "NotebookEdit"];

let home: string;
let project: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "ashlr-post-one-home-"));
  // realpath: macOS tmpdir is a symlink, and the nudge compares against cwd.
  project = realpathSync(mkdtempSync(join(tmpdir(), "ashlr-post-one-proj-")));
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
  rmSync(project, { recursive: true, force: true });
});

function run(payload: Record<string, unknown>, env: Record<string, string> = {}) {
  const { args } = postToolUse();
  const merged: Record<string, string | undefined> = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    ASHLR_HOME_OVERRIDE: home,
    CLAUDE_PLUGIN_ROOT: ROOT,
    CLAUDECODE: "1",
    ASHLR_HOOK_TIMINGS: "1",
    ...env,
  };
  // Opt-in hooks stay off, and no kill switch leaks in from the runner's env.
  for (const name of ["ASHLR_PRO_TOKEN", "ASHLR_PULSE_OTLP_ENDPOINT", "ASHLR_SESSION_LOG", "ASHLR_GENOME_AUTO", "ASHLR_MCP_HOST"]) {
    if (!(name in env)) delete merged[name];
  }
  return spawnSync("node", [HOOK_BOOTSTRAP, "--group", ...args], {
    encoding: "utf8",
    input: JSON.stringify({ hook_event_name: "PostToolUse", session_id: "one-process", cwd: project, ...payload }),
    cwd: project,
    env: merged as NodeJS.ProcessEnv,
  });
}

function jsonl(name: string): Array<Record<string, unknown>> {
  try {
    return readFileSync(join(home, ".ashlr", name), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Record<string, unknown>);
  } catch {
    return [];
  }
}

describe("hooks.json PostToolUse — one bun process per native tool call", () => {
  it("every always-on hook that matches a native tool is --inline", () => {
    const { entries } = postToolUse();
    for (const tool of NATIVE_TOOLS) {
      const own = entries
        .filter((e) => !e.ifEnv && (e.matcher === null || new RegExp(`^(?:${e.matcher})$`).test(tool)))
        .filter((e) => !e.inline)
        .map((e) => e.file);
      expect(own, `${tool}: hooks that start their own bun`).toEqual([]);
    }
  });

  it("the session log, genome proposer and native nudge still run for a Read", () => {
    const big = join(project, "big.ts");
    writeFileSync(big, "export const x = 1;\n".repeat(400));
    const result = run({ tool_name: "Read", tool_input: { file_path: big }, tool_response: { ok: true } }, { ASHLR_HOOK_MODE: "nudge" });
    expect(result.status).toBe(0);

    const out = JSON.parse(result.stdout) as { hookSpecificOutput: { hookEventName: string; additionalContext: string } };
    expect(out.hookSpecificOutput.hookEventName).toBe("PostToolUse");
    expect(out.hookSpecificOutput.additionalContext).toContain("[ashlr nudge]");

    const log = jsonl("session-log.jsonl");
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ event: "tool_call", tool: "Read", session: "one-process", cwd: project });
    expect(log[0]!.input_size).toBeGreaterThan(0);

    const rows = jsonl("hook-timings.jsonl");
    expect(rows.map((r) => r.hook).sort()).toEqual(["post-tool-use-genome", "posttooluse-native-nudge"]);
    expect(rows.find((r) => r.hook === "post-tool-use-genome")).toMatchObject({ tool: "Read", outcome: "ok" });
  }, 30_000);

  it("the kill switches still silence each hook inside the shared process", () => {
    const result = run(
      { tool_name: "Bash", tool_input: { command: "ls" }, tool_response: { stdout: "" } },
      { ASHLR_SESSION_LOG: "0", ASHLR_GENOME_AUTO: "0" },
    );
    expect(result.status).toBe(0);
    expect(result.stdout).toBe("");
    expect(jsonl("session-log.jsonl")).toEqual([]);
    // The proposer still reports that it ran (and did nothing).
    expect(jsonl("hook-timings.jsonl").map((r) => r.hook)).toEqual(["post-tool-use-genome"]);
  }, 30_000);

  it.skipIf(process.platform === "win32")("starts exactly one bun for Read, Edit and Bash", () => {
    // A `bun` first on PATH that counts its starts, then runs the real one.
    const bin = mkdtempSync(join(tmpdir(), "ashlr-post-one-bin-"));
    const counter = join(bin, "starts");
    try {
      writeFileSync(join(bin, "bun"), `#!/bin/sh\necho x >> "${counter}"\nexec "${process.execPath}" "$@"\n`);
      chmodSync(join(bin, "bun"), 0o755);
      const file = join(project, "a.ts");
      writeFileSync(file, "export const a = 1;\n");
      for (const tool of ["Read", "Edit", "Bash"]) {
        writeFileSync(counter, "");
        const result = run(
          { tool_name: tool, tool_input: { file_path: file, command: "ls", old_string: "1", new_string: "2" }, tool_response: {} },
          { PATH: `${bin}:${process.env.PATH ?? ""}` },
        );
        expect(result.status).toBe(0);
        expect(readFileSync(counter, "utf8").split("\n").filter(Boolean), tool).toHaveLength(1);
      }
    } finally {
      rmSync(bin, { recursive: true, force: true });
    }
  }, 60_000);
});
