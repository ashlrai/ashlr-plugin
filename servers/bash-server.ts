#!/usr/bin/env bun
/**
 * ashlr-bash MCP server.
 *
 * Exposes ashlr__bash — a token-efficient replacement for Claude Code's
 * built-in Bash tool. Auto-compresses long stdout, recognizes a handful of
 * common commands and returns compact structured summaries instead of raw
 * output, and refuses catastrophic patterns. stderr is never compressed —
 * errors must reach the agent intact.
 *
 * Persists savings to ~/.ashlr/stats.json using the same schema as the
 * efficiency server so the status line aggregates cleanly.
 */

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { spawn, type ChildProcess } from "child_process";
import { existsSync, statSync } from "fs";
import { constants as osConstants } from "node:os";
import {
  summarizeGitStatus,
  summarizeLs,
  summarizeFind,
  summarizePs,
  summarizeNpmLs,
  summarizeDockerPs,
  summarizeKubectlGet,
  summarizeNpmAudit,
  findSummarizer,
  isLargeDiffCommand,
  DIFF_LLM_THRESHOLD_BYTES,
} from "./_bash-summarizers-registry.js";

/**
 * Resolve the shell to use for executing commands.
 * On Windows, use PowerShell (pwsh preferred, powershell fallback) with -Command.
 * On POSIX, use $SHELL or /bin/sh.
 * Returns [shellBin, shellArgs] — the command is appended to shellArgs.
 */
function resolveShell(): [string, string[]] {
  if (process.platform === "win32") {
    const bin = globalThis.Bun?.which("pwsh") ?? globalThis.Bun?.which("powershell") ?? "powershell";
    return [bin, ["-NoProfile", "-NonInteractive", "-Command"]];
  }
  return [process.env.SHELL || "/bin/sh", ["-c"]];
}
import { mkdir, readFile, writeFile } from "fs/promises";
import { dirname, join } from "path";
import { randomBytes } from "crypto";
import { summarizeIfLarge, PROMPTS, confidenceBadge, confidenceTier } from "./_summarize";
import { recordSaving as recordSavingCore } from "./_stats";
import { logEvent } from "./_events";
import { clampToCwd } from "./_cwd-clamp";
import { CliError } from "../scripts/lib/cli-errors";
import { toErrorResult, unknownToolResult } from "./_tool-base";
import { pidAlive } from "./_pid-alive";
import { home as homeDir } from "./_home.ts";
import { setTimeout as sleep } from "node:timers/promises";

// Bash always records under the "ashlr__bash" tool bucket.
async function recordSaving(rawBytes: number, compactBytes: number): Promise<number> {
  return recordSavingCore(rawBytes, compactBytes, "ashlr__bash");
}

// ---------------------------------------------------------------------------
// Compression
// ---------------------------------------------------------------------------

const COMPRESS_THRESHOLD = 2048;
// Head/tail sizes were tuned for the dominant case: build/test/install logs
// where the failing assertion or stack trace lands in the last few hundred
// bytes, while the head establishes which command/phase produced the output.
// 800 head + 800 tail keeps the structural signal on both ends and still
// fits comfortably under typical 2KB token budgets after framing.
const HEAD_BYTES = 800;
const TAIL_BYTES = 800;
// On a failing command (non-zero exit), the last 4KB almost certainly holds
// the error stack. We expand the tail so errors are never lost to elision.
const FAIL_TAIL_BYTES = 4096;

interface SnipOptions {
  /** When true, emit a sharper warning that an error may be in the elided gap. */
  errorAware?: boolean;
  /** When true, expand tail capture so non-zero-exit errors aren't dropped. */
  exitedNonZero?: boolean;
}

function snipBytes(s: string, opts: SnipOptions = {}): { out: string; saved: number } {
  if (s.length <= COMPRESS_THRESHOLD) return { out: s, saved: 0 };
  const tailBytes = opts.exitedNonZero ? FAIL_TAIL_BYTES : TAIL_BYTES;
  // If expanding the tail would take us over the full length, just emit raw.
  if (HEAD_BYTES + tailBytes >= s.length) return { out: s, saved: 0 };
  const elided = s.length - HEAD_BYTES - tailBytes;
  const warning = opts.errorAware
    ? `\n[... ${elided.toLocaleString()} bytes elided · LLM summary unavailable · an error may be in this gap · pass bypassSummary:true for the full output ...]\n`
    : `\n[... ${elided.toLocaleString()} bytes of output elided ...]\n`;
  const out = s.slice(0, HEAD_BYTES) + warning + s.slice(-tailBytes);
  return { out, saved: s.length - out.length };
}

// ---------------------------------------------------------------------------
// Safety
// ---------------------------------------------------------------------------

const DANGEROUS = [
  /\brm\s+-rf?\s+\/(?:\s|$)/,            // rm -rf /
  /\brm\s+-rf?\s+\/\*/,                  // rm -rf /*
  /\brm\s+-rf?\s+~(?:\s|$)/,             // rm -rf ~
  /\brm\s+-rf?\s+\$HOME(?:\s|$)/,        // rm -rf $HOME
  /:\(\)\s*\{\s*:\|\:&\s*\}\s*;\s*:/,    // fork bomb
  /\bmkfs(\.\w+)?\b/,                    // mkfs
  /\bdd\s+if=.*of=\/dev\/[sh]d/,         // dd to a raw disk
  />\s*\/dev\/sda/,                      // pipe to raw disk
];

function refusalReason(cmd: string): string | null {
  const trimmed = cmd.trim();
  for (const pat of DANGEROUS) {
    if (pat.test(trimmed)) {
      return `ashlr__bash refused: command matches catastrophic pattern (${pat}). Use Claude Code's built-in Bash if you really intended this.`;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Command-specific summarizers
// ---------------------------------------------------------------------------

function tryCatRefusal(cmd: string): string | null {
  // Detect a leading `cat <file>` (single-file, not a pipe / heredoc / multi-arg).
  const t = cmd.trim();
  if (!/^cat\s+\S/.test(t)) return null;
  if (/[|<>]/.test(t)) return null; // pipe/redirect — leave alone
  const parts = t.split(/\s+/);
  if (parts.length < 2) return null;
  // Skip flags except common ones; if all non-flag args are present treat as cat.
  const args = parts.slice(1).filter((a) => !a.startsWith("-"));
  if (args.length === 0) return null;
  return `ashlr__bash refused: use ashlr__read for file contents (path: ${args[0]}). It auto-compresses files > 2KB and tracks savings.`;
}

// Summarizer functions imported from ./_bash-summarizers-registry.js



async function tryStructuredSummary(
  command: string,
  stdout: string,
  cwd: string,
): Promise<string | null> {
  const trimmed = command.trim();

  // git status (porcelain or human) — branch and ahead/behind via separate call.
  if (/^git\s+status(\s|$)/.test(trimmed)) {
    let porcelain = stdout;
    let branchHint: string | undefined;
    if (!/--porcelain/.test(trimmed)) {
      // Re-run a porcelain query to compute counts deterministically.
      try {
        const r = await runRaw("git status --porcelain", cwd, 5000);
        porcelain = r.stdout;
      } catch {
        // Fall back to whatever we have.
      }
    }
    try {
      const b = await runRaw("git rev-parse --abbrev-ref HEAD", cwd, 5000);
      branchHint = b.stdout.trim() || undefined;
    } catch { /* ignore */ }
    let summary = summarizeGitStatus(porcelain, branchHint);
    try {
      const ab = await runRaw("git rev-list --left-right --count @{u}...HEAD", cwd, 5000);
      const m = ab.stdout.trim().match(/^(\d+)\s+(\d+)$/);
      if (m) {
        const behind = Number(m[1]);
        const ahead = Number(m[2]);
        if (ahead || behind) summary += ` · ahead ${ahead} behind ${behind}`;
      }
    } catch { /* no upstream — skip */ }
    return summary;
  }

  // ls -la / ls -l
  if (/^ls(\s+-\w+)*(\s|$)/.test(trimmed)) {
    return summarizeLs(stdout);
  }

  // find . -name ...
  if (/^find\s/.test(trimmed)) {
    return summarizeFind(stdout);
  }

  // ps aux / ps -ef
  if (/^ps\s+(aux|-ef)\b/.test(trimmed)) {
    return summarizePs(stdout, cwd);
  }

  // npm ls / bun pm ls
  if (/^(npm\s+ls|bun\s+pm\s+ls)\b/.test(trimmed)) {
    return summarizeNpmLs(stdout);
  }

  // docker ps / docker-compose ps
  if (/^(docker(-compose)?\s+ps|docker\s+container\s+ls)\b/.test(trimmed)) {
    return summarizeDockerPs(stdout);
  }

  // kubectl get <resource>
  if (/^kubectl\s+get\b/.test(trimmed)) {
    return summarizeKubectlGet(stdout);
  }

  // npm audit (text or --json)
  if (/^npm\s+audit\b/.test(trimmed)) {
    return summarizeNpmAudit(stdout);
  }

  // Fallback: route through the v1.18 registry so new summarizers (git log,
  // test runners, tsc, package installs) fire without per-command branches.
  const fn = findSummarizer(trimmed);
  if (fn) {
    try {
      const out = fn(stdout);
      if (out !== null && out.length > 0) return out;
    } catch { /* registry summarizers must never throw; fall through */ }
  }

  return null;
}

// ---------------------------------------------------------------------------
// Subprocess
// ---------------------------------------------------------------------------

interface RunResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  durationMs: number;
  timedOut: boolean;
}

/**
 * Parse a trailing `__ASHLR_BASH_EXIT_<tag>_<code>__\n` marker written to
 * stderr by the POSIX lost-exit wrapper (oven-sh/bun#34069), holding back only
 * a potential partial marker prefix at the end of a chunk so no marker bytes
 * ever reach callers.
 */
function createStderrMarkerSplitter(
  markerTag: string,
  onText: (chunk: string) => void,
  onExitCode: (code: number) => void,
): { push(chunk: string): void; flush(): void } {
  const fullMarkerRe = new RegExp(`${markerTag}_(\\d+)__\\n`);
  const endMarkerRe = new RegExp(`${markerTag}_(\\d+)__\\n?`);
  let pending = "";

  function findPartialPrefix(text: string): number {
    const fullIdx = text.lastIndexOf(markerTag);
    if (fullIdx >= 0) return fullIdx;
    const maxLen = Math.min(text.length, markerTag.length - 1);
    for (let len = maxLen; len > 0; len--) {
      if (markerTag.startsWith(text.slice(text.length - len))) {
        return text.length - len;
      }
    }
    return text.length;
  }

  function applyMatch(re: RegExp): boolean {
    const m = re.exec(pending);
    if (!m) return false;
    const before = pending.slice(0, m.index);
    const after = pending.slice(m.index + m[0].length);
    pending = "";
    if (before) onText(before);
    if (after) onText(after);
    onExitCode(parseInt(m[1]!, 10));
    return true;
  }

  return {
    push(chunk: string): void {
      pending += chunk;
      if (applyMatch(fullMarkerRe)) return;
      const splitAt = findPartialPrefix(pending);
      if (splitAt > 0) {
        const ready = pending.slice(0, splitAt);
        pending = pending.slice(splitAt);
        onText(ready);
      }
    },
    flush(): void {
      if (!pending) return;
      if (applyMatch(endMarkerRe)) return;
      const rest = pending;
      pending = "";
      onText(rest);
    },
  };
}

/**
 * Spawn a shell command with a POSIX stderr exit-code trailer so macOS Bun
 * lost-exit/close drops (oven-sh/bun#34069) still report the real exit code.
 */
function spawnShell(
  command: string,
  cwd: string,
  tagPrefix: string,
): { child: ChildProcess; markerTag: string } {
  const [shell, shellArgs] = resolveShell();
  const isWin = process.platform === "win32";
  if (isWin) {
    return {
      child: spawn(shell, [...shellArgs, command], {
        cwd,
        env: process.env,
        stdio: ["ignore", "pipe", "pipe"],
        detached: false,
      }),
      markerTag: "",
    };
  }
  const markerTag = `${tagPrefix}_${randomBytes(6).toString("hex")}`;
  const child = spawn(
    "/bin/sh",
    [
      "-c",
      `"$@"; rc=$?; printf '${markerTag}_%s__\\n' "$rc" >&2; exit "$rc"`,
      "ashlr-bash",
      shell,
      ...shellArgs,
      command,
    ],
    {
      cwd,
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    },
  );
  return { child, markerTag };
}

/**
 * Wire stdout, stderr (stripping the POSIX lost-exit trailer), exit/close drain,
 * and spawn-error handling onto a child created by `spawnShell`. Guarantees
 * `onExit` runs at most once even if Bun drops `exit`/`close` on macOS.
 */
function attachShellLifecycle(
  child: ChildProcess,
  markerTag: string,
  handlers: {
    onStdout: (chunk: string, rawBytes: number) => void;
    onStderr: (chunk: string) => void;
    onExit: (code: number | null, signal: NodeJS.Signals | null) => void;
    getPendingSignal?: () => NodeJS.Signals | null;
  },
): void {
  let finalized = false;
  let stdoutEnded = false;
  let stderrEnded = false;
  let trailerCode: number | null = null;
  let eventCode: number | null = null;
  let eventSignal: NodeJS.Signals | null = null;
  let drainTimer: ReturnType<typeof setTimeout> | null = null;

  const finalize = (code: number | null, signal: NodeJS.Signals | null) => {
    if (finalized) return;
    finalized = true;
    if (drainTimer) {
      clearTimeout(drainTimer);
      drainTimer = null;
    }
    stderrSplitter?.flush();
    handlers.onExit(code, signal);
  };

  const scheduleDrain = (drainMs: number, fallbackSignal: NodeJS.Signals | null = null) => {
    if (finalized) return;
    if (stdoutEnded && stderrEnded && fallbackSignal === null) {
      finalize(trailerCode ?? eventCode, eventSignal);
      return;
    }
    if (!drainTimer) {
      drainTimer = setTimeout(
        () => finalize(trailerCode ?? eventCode, eventSignal ?? fallbackSignal ?? handlers.getPendingSignal?.() ?? null),
        drainMs,
      );
    }
  };

  const maybeFinishOnEnd = () => {
    if (!stdoutEnded || !stderrEnded) return;
    if (trailerCode !== null || eventCode !== null || eventSignal !== null) {
      finalize(trailerCode ?? eventCode, eventSignal);
      return;
    }
    const pendingSig = handlers.getPendingSignal?.() ?? null;
    if (pendingSig !== null) {
      scheduleDrain(100, pendingSig);
      return;
    }
    // Both pipes closed with no trailer and no exit/close event yet: the
    // wrapper was killed from outside (OOM killer, `kill $PPID`). With the
    // Bun lost-exit bug nothing else would ever finalize, so give a late
    // exit/close event a grace window, then finalize with whatever is known.
    if (!drainTimer) {
      drainTimer = setTimeout(
        () => finalize(trailerCode ?? eventCode, eventSignal ?? handlers.getPendingSignal?.() ?? null),
        1000,
      );
    }
  };

  const stderrSplitter = markerTag
    ? createStderrMarkerSplitter(markerTag, handlers.onStderr, (code) => {
        trailerCode = code;
        scheduleDrain(100);
      })
    : null;

  child.stdout?.on("data", (b: Buffer) => {
    handlers.onStdout(b.toString("utf-8"), b.length);
  });
  child.stdout?.on("end", () => {
    stdoutEnded = true;
    maybeFinishOnEnd();
  });
  child.stderr?.on("data", (b: Buffer) => {
    const s = b.toString("utf-8");
    if (stderrSplitter) stderrSplitter.push(s);
    else handlers.onStderr(s);
  });
  child.stderr?.on("end", () => {
    stderrEnded = true;
    stderrSplitter?.flush();
    maybeFinishOnEnd();
  });
  if (!process.env.ASHLR_BASH_SIMULATE_LOST_EXIT) {
    child.on("exit", (code, signal) => {
      eventCode = code;
      eventSignal = signal;
      scheduleDrain(500);
    });
    child.on("close", (code, signal) => {
      finalize(trailerCode ?? code, signal);
    });
  }
  child.on("error", (err) => {
    handlers.onStderr(`\n[spawn error: ${err.message}]`);
    finalize(127, null);
  });
}

function runRaw(command: string, cwd: string, timeoutMs: number): Promise<RunResult> {
  return new Promise((resolveP) => {
    const start = Date.now();
    const isWin = process.platform === "win32";
    const { child, markerTag } = spawnShell(command, cwd, "__ASHLR_BASH_RAW");
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let pendingSignal: NodeJS.Signals | null = null;
    const cap = 5 * 1024 * 1024; // 5MB hard cap to avoid OOM on runaway output

    const timer = setTimeout(() => {
      timedOut = true;
      pendingSignal = "SIGKILL";
      if (isWin) {
        try { child.kill("SIGKILL"); } catch { /* already dead */ }
      } else if (child.pid != null) {
        // Negative pid => kill the process group. Wrapped in try/catch because
        // the group may already be gone (exited between timer fire and kill).
        try { process.kill(-child.pid, "SIGKILL"); } catch {
          // Fall back to killing just the shell if the group call failed
          // (e.g. ESRCH because the leader already reaped).
          try { child.kill("SIGKILL"); } catch { /* already dead */ }
        }
      } else {
        try { child.kill("SIGKILL"); } catch { /* already dead */ }
      }
    }, timeoutMs);

    attachShellLifecycle(child, markerTag, {
      onStdout: (chunk) => { if (stdout.length < cap) stdout += chunk; },
      onStderr: (chunk) => { if (stderr.length < cap) stderr += chunk; },
      getPendingSignal: () => pendingSignal,
      onExit: (code, signal) => {
        clearTimeout(timer);
        resolveP({
          stdout,
          stderr,
          exitCode: code,
          signal,
          durationMs: Date.now() - start,
          timedOut,
        });
      },
    });
  });
}

// ---------------------------------------------------------------------------
// Main tool
// ---------------------------------------------------------------------------

type BashToolArgs = Record<string, unknown>;

function readCwd(value: unknown): string | undefined {
  if (value == null) return undefined;
  if (typeof value !== "string") {
    throw new CliError({
      what: "cwd must be a string",
      why: `got ${typeof value}; cwd is the folder the shell starts in`,
      fix: 'pass a folder path such as {"cwd": "packages/web"}, or omit cwd to run in the project root',
    });
  }
  return value;
}

/** The command argument both entry points require. */
function requireCommand(tool: string, command: unknown): string {
  if (typeof command === "string" && command.length > 0) return command;
  throw new CliError({
    what: "'command' is required",
    why: `${tool} runs one shell command and none was given`,
    fix: `pass it as a string, for example ${tool} {"command": "git status"}`,
  });
}

/**
 * The shell's start folder must exist. Spawning in a missing folder fails
 * with "posix_spawn '/bin/sh' ENOENT", which reads as a missing shell.
 */
function requireCwdFolder(cwd: string): void {
  let isDir = false;
  try { isDir = statSync(cwd).isDirectory(); } catch { /* missing: reported below */ }
  if (isDir) return;
  throw new CliError({
    what: `cwd ${cwd} is not a folder`,
    why: "the shell starts in cwd, and nothing at that path is a folder (missing, or a file)",
    fix: 'omit cwd to run in the project root, or pass an existing folder (check with ashlr__ls {"path": "."})',
  });
}

/** A session id this process does not track (finished and reaped, typo, or from before a restart). */
function unknownSession(tool: string, id: unknown): CliError {
  return new CliError({
    what: `no background session with id ${JSON.stringify(id) ?? String(id)}`,
    why: "the id is mistyped, or the session already ended and was cleaned up",
    fix: `list live sessions with ashlr__bash_list, then call ${tool} with one of those ids`,
  });
}

export async function ashlrBash(args: BashToolArgs): Promise<string> {
  const command = requireCommand("ashlr__bash", args.command);
  // Clamp the shell's working directory to process.cwd() so a prompt-injected
  // caller can't pivot the shell to /, $HOME, or any ancestor — which would
  // defeat the content-focused refusals below (tryCatRefusal only checks the
  // command string, not the effective directory) and expose parent repos.
  const clamp = clampToCwd(readCwd(args.cwd), "ashlr__bash");
  if (clamp.ok === false) return clamp.message;
  const cwd = clamp.abs;
  requireCwdFolder(cwd);
  const timeoutCheck = validateNumber(args.timeout_ms, "timeout_ms", MIN_TIMEOUT_MS, MAX_TIMEOUT_MS);
  if (timeoutCheck.ok === false) return `ashlr__bash error: ${timeoutCheck.message}`;
  const timeoutMs = Number.isNaN(timeoutCheck.value) ? 60_000 : timeoutCheck.value;
  const compact = args.compact !== false;

  const refusal = refusalReason(command);
  if (refusal) return `$ ${command}\n${refusal}`;

  const catMsg = tryCatRefusal(command);
  if (catMsg) return `$ ${command}\n${catMsg}`;

  const res = await runRaw(command, cwd, timeoutMs);

  const exitLabel = res.timedOut
    ? `timed out after ${timeoutMs}ms (killed)`
    : res.signal
      ? `killed by ${res.signal}`
      : `exit ${res.exitCode}`;

  const rawStdoutBytes = res.stdout.length;
  let body: string;
  let compactBytes: number;
  let savedNote = "";
  let structuredSummaryFired = false;

  if (compact) {
    const structured = await tryStructuredSummary(command, res.stdout, cwd);
    if (structured !== null) {
      body = structured;
      compactBytes = body.length;
      structuredSummaryFired = true;
    } else if (isLargeDiffCommand(command) && rawStdoutBytes > DIFF_LLM_THRESHOLD_BYTES && !args.bypassSummary) {
      // git diff / git show — route through the diff-specific prompt at a
      // lower threshold (4 KB). Diffs are denser than generic bash output.
      const s = await summarizeIfLarge(res.stdout, {
        toolName: "ashlr__bash",
        systemPrompt: PROMPTS.diff,
        bypass: false,
      });
      if (s.summarized || s.fellBack) {
        body = s.text;
        compactBytes = s.outputBytes;
      } else {
        body = res.stdout;
        compactBytes = rawStdoutBytes;
      }
    } else if (rawStdoutBytes > 16_384 && !args.bypassSummary) {
      // Try LLM summarization on the RAW stdout for large pass-through output.
      // Falls back to snipBytes truncation if the LLM is unreachable / declined.
      const s = await summarizeIfLarge(res.stdout, {
        toolName: "ashlr__bash",
        systemPrompt: PROMPTS.bash,
        bypass: false,
      });
      if (s.summarized || s.fellBack) {
        body = s.text;
        compactBytes = s.outputBytes;
      } else {
        // LLM failed AND we're over the threshold — warn loudly, since the
        // most likely scenario is that an error is hiding in the elided gap.
        const exitedNonZero = res.exitCode != null && res.exitCode !== 0;
        const { out, saved } = snipBytes(res.stdout, {
          errorAware: true,
          exitedNonZero,
        });
        if (exitedNonZero && saved > 0) {
          await logEvent("tool_escalate", {
            tool: "ashlr__bash",
            reason: "nonzero-exit-elided",
            extra: { exitCode: res.exitCode },
          });
        }
        body = out;
        compactBytes = out.length;
        if (saved > 0) savedNote = ` · [compact saved ${saved.toLocaleString()} bytes]`;
      }
    } else {
      // Baseline snip path — widen tail on non-zero exit so errors never drop.
      const { out, saved } = snipBytes(res.stdout, {
        exitedNonZero: res.exitCode != null && res.exitCode !== 0,
      });
      body = out;
      compactBytes = out.length;
      if (saved > 0) savedNote = ` · [compact saved ${saved.toLocaleString()} bytes]`;
    }
  } else {
    body = res.stdout;
    compactBytes = res.stdout.length;
  }

  // Track savings for the stdout side only (stderr is not compressed).
  if (compact && rawStdoutBytes > 0) {
    await recordSaving(rawStdoutBytes, compactBytes);
    if (!savedNote && rawStdoutBytes > compactBytes) {
      savedNote = ` · [compact saved ${(rawStdoutBytes - compactBytes).toLocaleString()} bytes]`;
    } else if (!savedNote) {
      savedNote = " · [compact saved 0 bytes]";
    }
  }

  // stderr passes through uncompressed and labeled.
  const stderrBlock = res.stderr.length > 0
    ? `\n--- stderr ---\n${res.stderr}`
    : "";

  // A timeout is the one exit the caller can fix by changing the call itself.
  const timeoutFix = res.timedOut
    ? `\n  fix: pass a larger timeout_ms (up to ${MAX_TIMEOUT_MS}), or run it in the background with ashlr__bash_start and poll ashlr__bash_tail`
    : "";
  const trailer = `· ${exitLabel} · ${res.durationMs}ms${savedNote}${timeoutFix}`;
  // Compose: command echo, body, optional stderr, trailer.
  const composed = `$ ${command}\n${body}${body.endsWith("\n") || body.length === 0 ? "" : "\n"}${stderrBlock}${stderrBlock.endsWith("\n") ? "" : "\n"}${trailer}`;

  // Append confidence badge only when compression actually fired.
  if (compact && rawStdoutBytes > compactBytes) {
    const exitedNonZero = res.exitCode != null && res.exitCode !== 0;
    const bashBadgeOpts = {
      toolName: "ashlr__bash",
      rawBytes: rawStdoutBytes,
      outputBytes: compactBytes,
      fellBack: !structuredSummaryFired && rawStdoutBytes > 16_384 && compactBytes < rawStdoutBytes,
      nonZeroExit: exitedNonZero && rawStdoutBytes > compactBytes,
    };
    if (confidenceTier(bashBadgeOpts) === "low") {
      await logEvent("tool_low_confidence_shipped", { tool: "ashlr__bash", reason: "low-confidence" });
    }
    return composed + confidenceBadge(bashBadgeOpts);
  }
  return composed;
}

// ---------------------------------------------------------------------------
// Background sessions (tail mode)
// ---------------------------------------------------------------------------

interface Session {
  id: string;
  pid: number;
  command: string;
  cwd: string;
  startedAt: number;
  proc: ChildProcess | null;
  stdout: string;
  stderr: string;
  offset: number;        // bytes of stdout the agent has already seen
  stderrOffset: number;
  cumulativeBytes: number;
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  pendingSignal: NodeJS.Signals | null;
  timeoutTimer: ReturnType<typeof setTimeout> | null;
  lastActivity: number;
  dataEmitter: Set<() => void>; // wait_ms listeners
  byteCapExceeded: boolean;
}

const SESSIONS = new Map<string, Session>();
// Prefer $HOME when explicitly set (matches the rest of the ashlr codebase).
// On Windows `homedir()` reads USERPROFILE, which causes tests that set HOME
// to leak into the real user profile; honoring $HOME keeps behavior uniform.
const ASHLR_HOME = homeDir();
const SESSIONS_PATH = join(ASHLR_HOME, ".ashlr", "bash-sessions.json");
const MAX_SESSIONS = 16;
const MAX_CUMULATIVE_BYTES = 50 * 1024 * 1024;
const DEFAULT_START_TIMEOUT_MS = 300_000;
const MIN_TIMEOUT_MS = 100;
const MAX_TIMEOUT_MS = 600_000;
const MIN_WAIT_MS = 0;
const MAX_WAIT_MS = 30_000;
const MIN_TAIL_BYTES = 1;
const MAX_TAIL_BYTES = 1_000_000;
const IS_WINDOWS = process.platform === "win32";

function validateNumber(
  value: unknown,
  name: string,
  min: number,
  max: number,
): { ok: true; value: number } | { ok: false; message: string } {
  if (value === undefined) return { ok: true, value: NaN };
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return { ok: false, message: `${name} must be a finite number` };
  }
  if (value < min || value > max) {
    return { ok: false, message: `${name} must be between ${min} and ${max}` };
  }
  return { ok: true, value: Math.floor(value) };
}

// ---------------------------------------------------------------------------
// External session providers (test-watch, etc.)
//
// Other modules can plug into the bash-session tool surface so ashlr__bash_list
// enumerates their sessions, and ashlr__bash_tail / ashlr__bash_stop route to
// them by id. This keeps one tool surface for all background work without
// coupling bash-server to test-watch internals.
// ---------------------------------------------------------------------------

export interface ExternalSession {
  id: string;
  pid: number;
  command: string;
  cwd: string;
  startedAt: number;
  cumulativeBytes: number;
  kind: string;
}

export interface ExternalSessionProvider {
  kind: string;
  list(): ExternalSession[];
  tail(id: string, waitMs: number, maxBytes: number): Promise<string | null>;
  stop(id: string, signal?: NodeJS.Signals): string | null;
  has(id: string): boolean;
}

const EXTERNAL_PROVIDERS: ExternalSessionProvider[] = [];

export function registerExternalSessions(provider: ExternalSessionProvider): void {
  // Replace any previously-registered provider of the same kind (idempotent
  // on re-import during tests).
  const idx = EXTERNAL_PROVIDERS.findIndex((p) => p.kind === provider.kind);
  if (idx >= 0) EXTERNAL_PROVIDERS[idx] = provider;
  else EXTERNAL_PROVIDERS.push(provider);
}

function findExternalProvider(id: string): ExternalSessionProvider | null {
  for (const p of EXTERNAL_PROVIDERS) {
    if (p.has(id)) return p;
  }
  return null;
}

interface PersistedSession {
  id: string;
  pid: number;
  command: string;
  cwd: string;
  startedAt: number;
  exitCode: number | null;
  cumulativeBytes: number;
}

function isPersistedSession(value: unknown): value is PersistedSession {
  return typeof value === "object" && value !== null
    && "id" in value && typeof value.id === "string"
    && "pid" in value && typeof value.pid === "number"
    && "command" in value && typeof value.command === "string"
    && "cwd" in value && typeof value.cwd === "string"
    && "startedAt" in value && Number.isFinite(value.startedAt)
    && "exitCode" in value && (value.exitCode === null || typeof value.exitCode === "number")
    && "cumulativeBytes" in value && typeof value.cumulativeBytes === "number";
}

async function persistSessions(): Promise<void> {
  await mkdir(dirname(SESSIONS_PATH), { recursive: true });
  const payload: PersistedSession[] = [];
  for (const s of SESSIONS.values()) {
    payload.push({
      id: s.id,
      pid: s.pid,
      command: s.command,
      cwd: s.cwd,
      startedAt: s.startedAt,
      exitCode: s.exitCode,
      cumulativeBytes: s.cumulativeBytes,
    });
  }
  await writeFile(SESSIONS_PATH, JSON.stringify(payload, null, 2));
}

/**
 * Load any persisted sessions from a prior server run. We cannot reattach
 * to the stdio of a process we didn't spawn, so we only restore metadata
 * for PIDs that are still alive. Dead PIDs are cleaned up (file pruned).
 * Live "zombie" sessions have no proc — tail will report that output is
 * no longer capturable but the process is still running.
 */
async function reloadSessions(): Promise<void> {
  if (!existsSync(SESSIONS_PATH)) return;
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(SESSIONS_PATH, "utf-8"));
  } catch {
    return;
  }
  if (!Array.isArray(raw)) return;
  for (const p of raw) {
    if (!isPersistedSession(p) || !sessionAlive(p.pid)) continue;
    SESSIONS.set(p.id, {
      id: p.id,
      pid: p.pid,
      command: p.command,
      cwd: p.cwd,
      startedAt: p.startedAt,
      proc: null, // cannot reattach streams
      stdout: "",
      stderr: "",
      offset: 0,
      stderrOffset: 0,
      cumulativeBytes: p.cumulativeBytes,
      exitCode: p.exitCode,
      signal: null,
      pendingSignal: null,
      timeoutTimer: null,
      lastActivity: Date.now(),
      dataEmitter: new Set(),
      byteCapExceeded: false,
    });
  }
  await persistSessions();
}

function newId(): string {
  return randomBytes(4).toString("hex");
}

function isNamedSignal(signal: unknown): signal is NodeJS.Signals {
  return typeof signal === "string" && Object.hasOwn(osConstants.signals, signal);
}

/**
 * Canonical signal for a caller value: `"sigterm"`, `"term"` and `"SIGTERM"`
 * all become `"SIGTERM"`; integers pass through. Null for anything else, so
 * an unknown name is refused before a signal is sent instead of failing
 * every process.kill and reaching only the wrapper shell.
 */
function normalizeSignal(signal: unknown): NodeJS.Signals | number | null {
  if (typeof signal === "number") return Number.isInteger(signal) && signal >= 0 ? signal : null;
  if (typeof signal !== "string") return null;
  const upper = signal.trim().toUpperCase();
  const name = upper.startsWith("SIG") ? upper : `SIG${upper}`;
  return isNamedSignal(name) ? name : null;
}

/**
 * POSIX sessions run in their own process group behind a `/bin/sh` wrapper
 * (see spawnShell). The wrapper can die from SIGTERM while the command it
 * runs traps or ignores it, so liveness must look at the whole group, not
 * only the wrapper pid. Falls back to the bare pid for sessions that are
 * not group leaders (restored from an older version).
 */
function processGroupAlive(pid: number): boolean {
  if (IS_WINDOWS || !Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function sessionAlive(pid: number): boolean {
  return processGroupAlive(pid) || pidAlive(pid);
}

function signalProcessTree(
  pid: number,
  child: ChildProcess | null,
  signal: unknown,
): void {
  if (typeof signal !== "string" && typeof signal !== "number") return;
  if (!IS_WINDOWS && pid > 0) {
    // Background bash sessions are spawned detached on POSIX, so their pid is
    // also the process-group id. Fall back to the bare pid for older restored
    // sessions that may have been started before process-group cleanup existed.
    try {
      process.kill(-pid, signal);
      return;
    } catch { /* try the bare pid */ }
  }
  if (IS_WINDOWS ? !child : pid > 0) {
    try {
      process.kill(pid, signal);
      return;
    } catch { /* try the attached child, if present */ }
  }

  if (!child) return;
  const childSignal = typeof signal === "string" ? signal.toUpperCase() : signal;
  if (typeof childSignal !== "number" && !isNamedSignal(childSignal)) return;
  try {
    child.kill(childSignal);
  } catch { /* the child may have already exited */ }
}

function killForByteCap(session: Session, child: ChildProcess): void {
  if (session.byteCapExceeded) return;
  session.byteCapExceeded = true;
  session.pendingSignal = "SIGKILL";
  signalProcessTree(session.pid, child, "SIGKILL");
  session.stderr += `\n[ashlr: session exceeded ${MAX_CUMULATIVE_BYTES} bytes - killed]\n`;
}

function gcOldestInactive(): void {
  if (SESSIONS.size < MAX_SESSIONS) return;
  // Prefer evicting an already-exited session; else evict the one with the
  // oldest lastActivity.
  const entries = [...SESSIONS.values()];
  const exited = entries.filter((s) => s.exitCode !== null || s.signal !== null);
  const candidates = exited.length > 0 ? exited : entries;
  candidates.sort((a, b) => a.lastActivity - b.lastActivity);
  const victim = candidates[0];
  if (victim) {
    signalProcessTree(victim.pid, victim.proc, "SIGKILL");
    if (victim.timeoutTimer) clearTimeout(victim.timeoutTimer);
    SESSIONS.delete(victim.id);
  }
}

export async function ashlrBashStart(args: BashToolArgs): Promise<string> {
  const command = requireCommand("ashlr__bash_start", args.command);
  const clamp = clampToCwd(readCwd(args.cwd), "ashlr__bash_start");
  if (clamp.ok === false) return clamp.message;
  const cwd = clamp.abs;
  requireCwdFolder(cwd);
  const timeoutCheck = validateNumber(args.timeout_ms, "timeout_ms", MIN_TIMEOUT_MS, MAX_TIMEOUT_MS);
  if (timeoutCheck.ok === false) return `ashlr__bash_start error: ${timeoutCheck.message}`;
  const timeoutMs = Number.isNaN(timeoutCheck.value) ? DEFAULT_START_TIMEOUT_MS : timeoutCheck.value;

  const refusal = refusalReason(command);
  if (refusal) return `[refused] ${refusal}`;

  gcOldestInactive();

  const id = newId();
  const { child, markerTag } = spawnShell(command, cwd, "__ASHLR_BASH_START");
  if (!child.stdout || !child.stderr) {
    return `[start] spawn failed: no stdio pipes`;
  }

  const session: Session = {
    id,
    pid: child.pid ?? -1,
    command,
    cwd,
    startedAt: Date.now(),
    proc: child,
    stdout: "",
    stderr: "",
    offset: 0,
    stderrOffset: 0,
    cumulativeBytes: 0,
    exitCode: null,
    signal: null,
    pendingSignal: null,
    timeoutTimer: null,
    lastActivity: Date.now(),
    dataEmitter: new Set(),
    byteCapExceeded: false,
  };

  const recordChunk = (bytes: number) => {
    session.cumulativeBytes += bytes;
    session.lastActivity = Date.now();
    if (session.cumulativeBytes > MAX_CUMULATIVE_BYTES) {
      killForByteCap(session, child);
    }
    for (const fn of [...session.dataEmitter]) fn();
  };

  attachShellLifecycle(child, markerTag, {
    onStdout: (s, rawBytes) => {
      session.stdout += s;
      recordChunk(rawBytes);
    },
    onStderr: (s) => {
      session.stderr += s;
      recordChunk(Buffer.byteLength(s, "utf-8"));
    },
    getPendingSignal: () => session.pendingSignal,
    onExit: (code, signal) => {
      session.exitCode = code;
      session.signal = signal;
      if (session.timeoutTimer) clearTimeout(session.timeoutTimer);
      session.timeoutTimer = null;
      session.lastActivity = Date.now();
      for (const fn of [...session.dataEmitter]) fn();
      persistSessions().catch(() => { /* best-effort */ });
    },
  });

  session.timeoutTimer = setTimeout(() => {
    if (session.exitCode === null && session.signal === null) {
      session.pendingSignal = "SIGKILL";
      signalProcessTree(session.pid, child, "SIGKILL");
    }
  }, timeoutMs);

  SESSIONS.set(id, session);
  await persistSessions();

  return `[started] id=${id} · pid=${session.pid} · $ ${command}`;
}

export async function ashlrBashTail(args: BashToolArgs): Promise<string> {
  const id = args.id;
  const maxBytesCheck = validateNumber(args.max_bytes, "max_bytes", MIN_TAIL_BYTES, MAX_TAIL_BYTES);
  if (maxBytesCheck.ok === false) return `ashlr__bash_tail error: ${maxBytesCheck.message}`;
  const waitCheck = validateNumber(args.wait_ms, "wait_ms", MIN_WAIT_MS, MAX_WAIT_MS);
  if (waitCheck.ok === false) return `ashlr__bash_tail error: ${waitCheck.message}`;
  if (typeof id !== "string") throw unknownSession("ashlr__bash_tail", id);
  const maxBytes = Number.isNaN(maxBytesCheck.value) ? 2048 : maxBytesCheck.value;
  const waitMs = Number.isNaN(waitCheck.value) ? 1500 : waitCheck.value;

  // Route to external provider (e.g. test-watch) if it owns this id.
  const ext = findExternalProvider(id);
  if (ext) {
    const out = await ext.tail(id, waitMs, maxBytes);
    if (out !== null) return out;
  }

  const s = SESSIONS.get(id);
  if (!s) throw unknownSession("ashlr__bash_tail", id);

  const hasNew = () =>
    s.stdout.length > s.offset ||
    s.stderr.length > s.stderrOffset ||
    s.exitCode !== null ||
    s.signal !== null;

  if (!hasNew() && waitMs > 0) {
    // Event-driven wait: install a one-shot listener that resolves when new
    // output arrives or the process exits. Fall back to a timeout so we
    // always honor wait_ms as a ceiling.
    await new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        s.dataEmitter.delete(notify);
        clearTimeout(t);
        resolve();
      };
      const notify = () => finish();
      const t = setTimeout(finish, waitMs);
      s.dataEmitter.add(notify);
      // Race guard — if data landed between the initial check and now.
      if (hasNew()) finish();
    });
  }

  const newStdout = s.stdout.slice(s.offset);
  const newStderr = s.stderr.slice(s.stderrOffset);
  const newBytes = newStdout.length;
  s.offset = s.stdout.length;
  s.stderrOffset = s.stderr.length;
  s.lastActivity = Date.now();

  // Compress the stdout tail window when it exceeds threshold.
  let body: string;
  if (newStdout.length > COMPRESS_THRESHOLD) {
    const { out } = snipBytes(newStdout);
    body = out;
  } else if (newStdout.length > maxBytes) {
    // Respect caller's max_bytes: keep trailing portion.
    body = `[... ${(newStdout.length - maxBytes).toLocaleString()} bytes elided ...]\n` +
      newStdout.slice(-maxBytes);
  } else {
    body = newStdout;
  }

  const exited = s.exitCode !== null || s.signal !== null;
  const statusLabel = exited
    ? s.signal
      ? `exit ${s.exitCode ?? "?"} · signal ${s.signal}`
      : `exit ${s.exitCode}`
    : "running";
  const header = `[${id} · pid ${s.pid} · ${statusLabel}] +${newBytes} bytes since last poll`;
  const stderrBlock = newStderr.length > 0 ? `\n--- stderr ---\n${newStderr}` : "";
  const output = `${header}\n${body}${body.endsWith("\n") || body.length === 0 ? "" : "\n"}${stderrBlock}`;

  if (exited) {
    // Drop the session after reporting the final tail.
    if (s.timeoutTimer) clearTimeout(s.timeoutTimer);
    SESSIONS.delete(id);
    await persistSessions();
  }
  return output;
}

export async function ashlrBashStop(args: BashToolArgs): Promise<string> {
  const id = args.id;
  if (typeof id !== "string") throw unknownSession("ashlr__bash_stop", id);
  const signal = normalizeSignal(args.signal ?? "SIGTERM");
  if (signal === null) {
    return `[stop] unknown signal: ${String(args.signal)} (use a name such as SIGTERM, SIGINT or SIGKILL)`;
  }
  // Route to external provider (e.g. test-watch) if it owns this id.
  const ext = findExternalProvider(id);
  if (ext) {
    const out = ext.stop(id, typeof signal === "string" ? signal : undefined);
    if (out !== null) return out;
  }
  const s = SESSIONS.get(id);
  if (!s) throw unknownSession("ashlr__bash_stop", id);

  const isExited = () => s.exitCode !== null || s.signal !== null;
  if (isExited()) {
    SESSIONS.delete(id);
    await persistSessions();
    const label = s.signal ? `signal ${s.signal}` : `exit ${s.exitCode}`;
    return `[${id}] already exited · ${label}`;
  }

  // The group check catches a command that outlives its wrapper shell by
  // trapping or ignoring the first signal; without it nothing escalates.
  const stillRunning = () =>
    processGroupAlive(s.pid) || (!isExited() && (s.pid > 0 ? pidAlive(s.pid) : Boolean(s.proc)));

  if (typeof signal === "string") s.pendingSignal = signal;
  signalProcessTree(s.pid, s.proc, signal);

  const alreadySigkill = signal === "SIGKILL" || signal === 9;
  if (!alreadySigkill) {
    // Wait up to 2s; if still alive, escalate to SIGKILL.
    const deadline = Date.now() + 2000;
    while (Date.now() < deadline && stillRunning()) {
      await sleep(50);
    }
  }
  if (stillRunning()) {
    s.pendingSignal = "SIGKILL";
    if (!alreadySigkill) signalProcessTree(s.pid, s.proc, "SIGKILL");
    // Give the close / pipe-end handler a brief window to settle.
    const kd = Date.now() + 500;
    while (Date.now() < kd && stillRunning()) await sleep(25);
  }

  const exitLabel = s.signal
    ? `signal ${s.signal}`
    : s.exitCode !== null
      ? `exit ${s.exitCode}`
      : `signal ${signal}`;
  if (s.timeoutTimer) clearTimeout(s.timeoutTimer);
  SESSIONS.delete(id);
  await persistSessions();
  return `[${id}] stopped · ${exitLabel}`;
}

export async function ashlrBashList(): Promise<string> {
  // Collect both native bash sessions and any external providers (test-watch).
  interface Row {
    id: string;
    pid: number;
    startedAt: number;
    cumulativeBytes: number;
    command: string;
    kind: string;
  }
  const rowsData: Row[] = [];
  for (const s of SESSIONS.values()) {
    rowsData.push({
      id: s.id,
      pid: s.pid,
      startedAt: s.startedAt,
      cumulativeBytes: s.cumulativeBytes,
      command: s.command,
      kind: "bash",
    });
  }
  for (const p of EXTERNAL_PROVIDERS) {
    for (const e of p.list()) {
      rowsData.push({
        id: e.id,
        pid: e.pid,
        startedAt: e.startedAt,
        cumulativeBytes: e.cumulativeBytes,
        command: e.command,
        kind: e.kind,
      });
    }
  }

  if (rowsData.length === 0) return "[list] no active sessions";

  const rows: string[] = [
    "id       | kind       | pid     | started           | bytes     | command",
    "---------+------------+---------+-------------------+-----------+--------",
  ];
  for (const r of rowsData) {
    const started = new Date(r.startedAt).toISOString().replace("T", " ").slice(0, 19);
    const cmd = r.command.length > 40 ? r.command.slice(0, 37) + "..." : r.command;
    rows.push(
      `${r.id.padEnd(8)} | ${r.kind.padEnd(10)} | ${String(r.pid).padEnd(7)} | ${started} | ${String(r.cumulativeBytes).padEnd(9)} | ${cmd}`,
    );
  }
  return rows.join("\n");
}

// ---------------------------------------------------------------------------
// MCP server wiring
// ---------------------------------------------------------------------------

const server = new Server(
  { name: "ashlr-bash", version: "0.1.0" },
  { capabilities: { tools: {} } },
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: "ashlr__bash",
      description:
        "Run a shell command. Auto-compresses stdout > 2KB (head + tail with elided middle), and emits compact structured summaries for common commands (git status, ls, find, ps, npm ls). stderr is never compressed. Refuses catastrophic patterns and `cat <file>` (use ashlr__read instead). Lower-token alternative to the built-in Bash tool.",
      inputSchema: {
        type: "object",
        properties: {
          command: { type: "string", description: "Shell command to run" },
          cwd: { type: "string", description: "Working directory (default: process.cwd())" },
          timeout_ms: { type: "number", description: "Kill after N ms (100..600000; default 60000)" },
          compact: { type: "boolean", description: "Auto-compress long output (default true)" },
          bypassSummary: { type: "boolean", description: "Skip LLM summarization of long output" },
        },
        required: ["command"],
      },
    },
    {
      name: "ashlr__bash_start",
      description:
        "Spawn a long-running shell command in the background and return a session id. Use ashlr__bash_tail to poll incremental output, ashlr__bash_stop to kill, ashlr__bash_list to enumerate. Ideal for watchers, tails, long builds, and anything where streaming >> one-shot.",
      inputSchema: {
        type: "object",
        properties: {
          command: { type: "string", description: "Shell command to run" },
          cwd: { type: "string", description: "Working directory (default: process.cwd())" },
          timeout_ms: { type: "number", description: "Max lifetime before SIGKILL (100..600000; default 300000 = 5min)" },
        },
        required: ["command"],
      },
    },
    {
      name: "ashlr__bash_tail",
      description:
        "Read new stdout/stderr since the last poll for a background session. Auto-compresses the tail window when > 2KB. If wait_ms > 0, blocks (event-driven) until output arrives or the process exits, up to that ceiling.",
      inputSchema: {
        type: "object",
        properties: {
          id: { type: "string", description: "Session id from ashlr__bash_start" },
          max_bytes: { type: "number", description: "Tail window size (1..1000000; default 2048)" },
          wait_ms: { type: "number", description: "Block up to N ms for new output (0..30000; default 1500; 0 = return immediately)" },
        },
        required: ["id"],
      },
    },
    {
      name: "ashlr__bash_stop",
      description:
        "Kill a background session by id. Sends SIGTERM (configurable) and escalates to SIGKILL after 2s if still alive.",
      inputSchema: {
        type: "object",
        properties: {
          id: { type: "string" },
          signal: { type: "string", description: "Default SIGTERM; escalates to SIGKILL after 2s" },
        },
        required: ["id"],
      },
    },
    {
      name: "ashlr__bash_list",
      description: "List active background sessions: id | pid | started | cumulative bytes | command.",
      inputSchema: { type: "object", properties: {} },
    },
  ],
}));

const bashTools = new Map<string, (args: BashToolArgs) => Promise<string>>([
  ["ashlr__bash", ashlrBash],
  ["ashlr__bash_start", ashlrBashStart],
  ["ashlr__bash_tail", ashlrBashTail],
  ["ashlr__bash_stop", ashlrBashStop],
]);

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const { name, arguments: args } = req.params;
  try {
    if (name === "ashlr__bash_list") {
      const text = await ashlrBashList();
      return { content: [{ type: "text", text }] };
    }
    const tool = bashTools.get(name);
    if (!tool) return { content: unknownToolResult(name, [...bashTools.keys(), "ashlr__bash_list"]).content, isError: true };
    const text = await tool(args ?? {});
    return { content: [{ type: "text", text }] };
  } catch (err) {
    return { content: toErrorResult(`${name} error`, err).content, isError: true };
  }
});

await reloadSessions();

if (import.meta.main) {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
