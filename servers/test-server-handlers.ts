/**
 * test-server-handlers — side-effect module.
 *
 * Importing this file registers the ashlr__test tool into the shared registry
 * (_tool-base.ts) for the router (_router.ts via _router-handlers.ts).
 */

import { registerTool, type ToolCallContext, type ToolResult } from "./_tool-base";
import { clampToCwd } from "./_cwd-clamp";
import { CliError } from "../scripts/lib/cli-errors";
import { spawn } from "child_process";
import { existsSync, statSync } from "fs";
import { join } from "path";
import {
  parseJestLike,
  parseVitest,
  parseBun,
  parsePytest,
  parseGoTest,
  parseGenericTap,
  type TestResult,
  type TestFailure,
} from "./_test-parsers";
import { startTestWatch } from "./_test-watch";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

const RUNNERS = ["auto", "bun", "vitest", "jest", "pytest", "go"] as const;
type Runner = (typeof RUNNERS)[number];

interface TestOptions {
  command?: string;
  cwd?: string;
  files?: string[];
  runner?: Runner;
  failuresOnly?: boolean;
  bypassSummary?: boolean;
  /** When true, fork into a background watch session and return its id. */
  watch?: boolean;
  /** Optional grep filter — stored on the watch session for display. */
  grep?: string;
}

// ---------------------------------------------------------------------------
// Runner detection
// ---------------------------------------------------------------------------

function detectRunner(cwd: string): Exclude<Runner, "auto"> {
  if (existsSync(join(cwd, "go.mod"))) return "go";
  if (existsSync(join(cwd, "pytest.ini")) || existsSync(join(cwd, "pyproject.toml"))) return "pytest";
  if (existsSync(join(cwd, "package.json"))) {
    // Prefer bun if a bun lockfile is present. Bun 1.0 shipped the binary
    // `bun.lockb`; Bun 1.1+ emits a text `bun.lock`. Accept either.
    if (existsSync(join(cwd, "bun.lockb")) || existsSync(join(cwd, "bun.lock"))) return "bun";
    // Check package.json scripts for vitest vs jest
    try {
      const pkg = JSON.parse(require("fs").readFileSync(join(cwd, "package.json"), "utf-8"));
      const scripts: Record<string, string> = pkg.scripts ?? {};
      const devDeps: Record<string, string> = { ...pkg.devDependencies, ...pkg.dependencies };
      if ("vitest" in devDeps || Object.values(scripts).some((s) => s.includes("vitest"))) return "vitest";
      if ("jest" in devDeps || Object.values(scripts).some((s) => s.includes("jest"))) return "jest";
    } catch {
      // fall through
    }
    return "bun";
  }
  return "bun"; // last resort
}

function buildCommand(runner: Exclude<Runner, "auto">, files: string[]): string[] {
  const fileArgs = files.length > 0 ? files : [];
  switch (runner) {
    case "bun":     return ["bun", "test", ...fileArgs];
    case "vitest":  return ["bunx", "vitest", "run", ...fileArgs];
    case "jest":    return ["bunx", "jest", "--no-coverage", ...fileArgs];
    case "pytest":  return ["python", "-m", "pytest", "--tb=short", "-q", ...fileArgs];
    case "go":      return ["go", "test", "-json", "./..."];
  }
}

// ---------------------------------------------------------------------------
// Parser dispatch
// ---------------------------------------------------------------------------

function parseOutput(runner: Exclude<Runner, "auto">, stdout: string, stderr: string): TestResult {
  const combined = stdout + "\n" + stderr;
  switch (runner) {
    case "vitest":
      return parseVitest(stdout, stderr);
    case "bun":
      return parseBun(stdout, stderr);
    case "jest":
      return parseJestLike(combined);
    case "pytest":
      return parsePytest(combined);
    case "go":
      return parseGoTest(combined);
    default:
      return parseGenericTap(combined);
  }
}

// ---------------------------------------------------------------------------
// Output formatting
// ---------------------------------------------------------------------------

const MAX_FAILURES_INLINE = 2;

function formatDuration(ms: number): string {
  if (ms === 0) return "?";
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function formatFailure(f: TestFailure): string {
  const loc = [f.file, f.line].filter(Boolean).join(":");
  const header = `✗ ${loc ? loc + "  " : ""}"${f.testName}"`;
  const lines = [header];
  if (f.message) lines.push(`  ${f.message}`);
  for (const s of f.stack.slice(0, 4)) {
    lines.push(`    at ${s}`);
  }
  return lines.join("\n");
}

function formatResult(
  result: TestResult,
  bypassSummary: boolean,
): string {
  const { pass, fail, skip, durationMs, failures } = result;

  const summary = `[ashlr__test] ${pass} pass · ${fail} fail · ${skip} skip · in ${formatDuration(durationMs)}`;

  if (fail === 0) {
    return summary + "\n\nAll tests passed.";
  }

  const lines: string[] = [summary, ""];

  const toShow = bypassSummary ? failures : failures.slice(0, MAX_FAILURES_INLINE);
  for (const f of toShow) {
    lines.push(formatFailure(f));
    lines.push("");
  }

  const remaining = failures.length - toShow.length;
  if (!bypassSummary && remaining > 0) {
    lines.push(`(${remaining} more failure${remaining > 1 ? "s" : ""} — pass bypassSummary:true to see all)`);
  }

  return lines.join("\n").trimEnd();
}

// ---------------------------------------------------------------------------
// Async subprocess — mirrors bash-server.ts runRaw pattern. spawnSync would
// block the entire router for up to 120s while tests run; using async spawn
// keeps other tool calls responsive. Process-group kill on timeout so forked
// grandchildren (vitest workers, go-test binaries) are reaped cleanly.
// ---------------------------------------------------------------------------

interface TestProcessResult {
  stdout: string;
  stderr: string;
  spawnError: string | null;
  exitCode: number | null;
}

function runTestProcess(
  bin: string,
  args: string[],
  cwd: string,
  timeoutMs: number,
): Promise<TestProcessResult> {
  return new Promise((resolveP) => {
    const isWin = process.platform === "win32";
    const child = spawn(bin, args, {
      cwd,
      env: { ...process.env },
      stdio: ["ignore", "pipe", "pipe"],
      detached: !isWin,
      shell: isWin,
    });

    let stdout = "";
    let stderr = "";
    const cap = 16 * 1024 * 1024; // matches the old spawnSync maxBuffer
    let spawnError: string | null = null;

    if (child.stdout) {
      child.stdout.on("data", (b: Buffer) => {
        if (stdout.length < cap) stdout += b.toString("utf-8");
      });
    }
    if (child.stderr) {
      child.stderr.on("data", (b: Buffer) => {
        if (stderr.length < cap) stderr += b.toString("utf-8");
      });
    }

    const timer = setTimeout(() => {
      if (isWin) {
        try { child.kill("SIGKILL"); } catch { /* already dead */ }
      } else if (child.pid != null) {
        try { process.kill(-child.pid, "SIGKILL"); } catch {
          try { child.kill("SIGKILL"); } catch { /* already dead */ }
        }
      } else {
        try { child.kill("SIGKILL"); } catch { /* already dead */ }
      }
    }, timeoutMs);

    child.on("close", (code) => {
      clearTimeout(timer);
      resolveP({ stdout, stderr, spawnError, exitCode: code });
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      spawnError = err.message;
      resolveP({ stdout, stderr, spawnError, exitCode: null });
    });
  });
}

// ---------------------------------------------------------------------------
// Core logic (exported for tests)
// ---------------------------------------------------------------------------

/** The test command never started: almost always a runner that is not installed. */
export function spawnFailure(cmd: readonly string[], cwd: string, detail: string): string {
  const bin = cmd[0] ?? "";
  // Node reports ENOENT; Bun reports "Executable not found in $PATH".
  const missing = /ENOENT|not found in \$PATH/i.test(detail);
  return (
    `[ashlr__test] failed to spawn: ${cmd.join(" ")}\n` +
    (missing
      ? `  why: \`${bin}\` is not installed or not on PATH in ${cwd}\n` +
        `  fix: install ${bin}, or name the command this project uses, for example ashlr__test {"command": "npm test"}; the "runner" argument picks one of bun, vitest, jest, pytest, go`
      : `  why: the operating system refused to start it (${detail.split("\n")[0]})\n` +
        `  fix: run \`${cmd.join(" ")}\` in ${cwd} with ashlr__bash to see the full error, then call ashlr__test again`)
  );
}

/**
 * The command ran but no parser found a single pass, fail or skip. That is
 * never "All tests passed": the run timed out, the runner crashed or was
 * misconfigured, or a filter matched nothing.
 */
export function noResultsMessage(cmd: readonly string[], cwd: string, exitCode: number | null, raw: string, durationMs = 0): string {
  const ran = cmd.join(" ");
  const head = `[ashlr__test] 0 pass · 0 fail · 0 skip · in ${formatDuration(durationMs)}`;
  const tail = raw.trim().split("\n").slice(-12).join("\n").slice(-1500);
  const output = tail ? `\n--- last output ---\n${tail}` : "";
  if (exitCode === null) {
    return (
      `${head} — no results: \`${ran}\` was stopped before it finished\n` +
      `  why: it ran past the 120s limit (or was killed by a signal), so nothing was counted\n` +
      `  fix: run a narrower set, for example ashlr__test {"files": ["path/to/one.test.ts"]}, or start a long run with {"watch": true}` +
      output
    );
  }
  if (exitCode !== 0) {
    return (
      `${head} — no results: \`${ran}\` exited ${exitCode} without reporting any tests\n` +
      `  why: the runner failed before running tests (a name filter that matched nothing, a config or import error, a missing dependency, or the wrong runner for this project)\n` +
      `  fix: read the output below; if the runner is wrong, name it with ashlr__test {"runner": "vitest"} (bun, vitest, jest, pytest, go) or pass {"command": "npm test"}; to see the full output run \`${ran}\` in ${cwd} with ashlr__bash` +
      output
    );
  }
  return (
    `${head} — no results: \`${ran}\` exited 0 but ran no tests, so nothing was verified\n` +
    `  why: there are no test files, or a name filter matched nothing\n` +
    `  fix: check the files and filter, for example ashlr__test {"files": ["path/to/one.test.ts"]}; if this project uses another runner pass {"runner": "pytest"} or {"command": "npm test"}`
  );
}

export async function ashlrTest(input: TestOptions): Promise<string> {
  const clamp = clampToCwd(input.cwd, "ashlr__test");
  if (!clamp.ok) return clamp.message;
  const cwd = clamp.abs;

  // A missing cwd makes the spawn fail with ENOENT, which reads as "the
  // runner is not installed"; name the real problem instead.
  let isDir = false;
  try { isDir = statSync(cwd).isDirectory(); } catch { /* missing: reported below */ }
  if (!isDir) {
    throw new CliError({
      what: `cwd ${cwd} is not a folder`,
      why: "the test runner starts in cwd, and nothing at that path is a folder (missing, or a file)",
      fix: 'omit cwd to run in the project root, or pass an existing folder (check with ashlr__ls {"path": "."})',
    });
  }

  const requestedRunner: Runner = input.runner ?? "auto";
  if (!RUNNERS.includes(requestedRunner)) {
    throw new CliError({
      what: `unknown runner ${JSON.stringify(requestedRunner)}`,
      why: `runner must be one of ${RUNNERS.join(", ")}`,
      fix: 'leave runner out to detect it from the project, or pass the full command, for example ashlr__test {"command": "npm test"}',
    });
  }
  const resolvedRunner: Exclude<Runner, "auto"> =
    requestedRunner === "auto" ? detectRunner(cwd) : requestedRunner;

  // A blank command falls back to the runner instead of spawning "".
  const command = typeof input.command === "string" ? input.command.trim() : "";
  const cmd: string[] = command
    ? command.split(/\s+/)
    : buildCommand(resolvedRunner, input.files ?? []);

  // watch=true: fork into a background test-watch session and return id
  // immediately. The session registers with the bash-server so callers can
  // ashlr__bash_tail <id> and ashlr__bash_stop <id>.
  if (input.watch === true) {
    const label = cmd.join(" ");
    const result = startTestWatch({ cwd, command: cmd, label, grep: input.grep });
    if (!result.ok) return result.message;
    return result.message;
  }

  let stdoutText: string;
  let stderrText: string;
  let exitCode: number | null;
  try {
    const res = await runTestProcess(cmd[0], cmd.slice(1), cwd, 120_000);
    stdoutText = res.stdout;
    stderrText = res.stderr;
    exitCode = res.exitCode;
    if (res.spawnError) return spawnFailure(cmd, cwd, res.spawnError);
    // With a Windows command interpreter, cmd.exe starts even when the runner
    // does not exist and exits 9009 ("'x' is not recognized as an internal or
    // external command"), so no spawn error event fires. Report it as the
    // same "failed to spawn" refusal Unix gives for ENOENT.
    if (
      process.platform === "win32" &&
      (res.exitCode === 9009 ||
        /is not recognized as an internal or external command/i.test(res.stderr + "\n" + res.stdout))
    ) {
      return spawnFailure(cmd, cwd, "ENOENT");
    }
  } catch (err: unknown) {
    return spawnFailure(cmd, cwd, err instanceof Error ? err.message : String(err));
  }

  const raw = stdoutText + (stderrText ? "\n" + stderrText : "");

  // If command was provided verbatim we don't know the runner; try heuristics
  const effectiveRunner: Exclude<Runner, "auto"> = command
    ? detectRunnerFromOutput(raw, resolvedRunner)
    : resolvedRunner;

  let result: TestResult;
  try {
    result = parseOutput(effectiveRunner, stdoutText, stderrText);
  } catch {
    result = parseGenericTap(raw);
  }

  // Fallback: if parsers found nothing meaningful, try generic
  if (result.pass + result.fail + result.skip === 0) {
    const generic = parseGenericTap(raw);
    if (generic.pass + generic.fail + generic.skip > 0) result = generic;
  }

  if (result.pass + result.fail + result.skip === 0) {
    return noResultsMessage(cmd, cwd, exitCode, raw, result.durationMs);
  }

  const bypassSummary = input.bypassSummary ?? false;

  return formatResult(result, bypassSummary);
}

function detectRunnerFromOutput(raw: string, fallback: Exclude<Runner, "auto">): Exclude<Runner, "auto"> {
  if (/^{.*"Action"/m.test(raw)) return "go";
  if (/=+\s*\d+\s+(?:passed|failed).*in\s+\d/.test(raw)) return "pytest";
  if (/PASS|FAIL\s/.test(raw) && /\d+\s+pass/.test(raw)) return "bun";
  return fallback;
}

// ---------------------------------------------------------------------------
// Registration (side-effect on import)
// ---------------------------------------------------------------------------

registerTool({
  name: "ashlr__test",
  description:
    "Run bun test, vitest, jest, pytest, go test or a generic runner. Returns compact pass/fail/skip counts and failures with file, line, message and stack for efficient debugging.",
  inputSchema: {
    type: "object",
    properties: {
      command: {
        type: "string",
        description: "Full command to run verbatim (e.g. 'bun test src/foo.test.ts'). Overrides runner + files.",
      },
      cwd: {
        type: "string",
        description: "Working directory (default: cwd). Must be inside the current cwd.",
      },
      files: {
        type: "array",
        items: { type: "string" },
        description: "Specific test file paths to pass to the runner.",
      },
      runner: {
        type: "string",
        enum: [...RUNNERS],
        description: "Test runner to use. 'auto' detects from package.json / go.mod / pytest.ini (default: auto).",
      },
      failuresOnly: {
        type: "boolean",
        description: "Return only failure details, not per-test pass output (default: true).",
      },
      bypassSummary: {
        type: "boolean",
        description: "Show all failures instead of truncating at 2 inline (default: false).",
      },
      watch: {
        type: "boolean",
        description:
          "Run tests once, then fork into a background watch session that re-runs on .ts/.tsx/.js/.jsx/.py/.go file changes (debounced 200ms). Returns a session id — stream output with ashlr__bash_tail, stop with ashlr__bash_stop (default: false).",
      },
      grep: {
        type: "string",
        description: "Test name filter (informational label stored on the watch session).",
      },
    },
    required: [],
  },
  handler: async (args: Record<string, unknown>, _ctx: ToolCallContext): Promise<ToolResult> => {
    const text = await ashlrTest(args as unknown as TestOptions);
    return { content: [{ type: "text", text }] };
  },
});
