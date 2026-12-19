/**
 * _run-with-timeout.ts - async subprocess wrapper with process-group cleanup.
 *
 * Mirrors the bash-server.ts `runRaw` pattern (spawn + on('close') + accumulator
 * buffers + signal handling) but generalises it into a reusable utility for the
 * server hot-paths that previously called spawnSync.
 *
 * Key behaviours:
 *   - POSIX: `detached: true` creates a process group; on timeout we SIGKILL
 *     the whole group (`-pid`) so grandchild processes don't leak.
 *   - Windows: `taskkill /T /F /PID` cascades through the process tree.
 *   - SIGTERM first, 250 ms grace, then SIGKILL.
 *   - Never throws on subprocess error - returns `exitCode: -1` with the error
 *     surfaced in `stderr`.
 *   - Always settles. `close` is the normal path, but it waits for every stdio
 *     pipe to end and has been seen not to fire at all (ashlr-plugin main run
 *     39195707592, macOS: an `echo` call outlived its own 5 s timeout and hit
 *     the 15 s test timeout). So `exit` starts a short drain window after
 *     which we resolve with what was collected, and a hard deadline slightly
 *     past the kill grace resolves a run that never reports `exit` or `close`.
 *
 * Lost-exit defence (macOS Bun flake, RQ-N26B-091):
 *   Under bun on macOS the runtime intermittently never reaps a spawned child:
 *   the process exits, becomes a zombie, and neither `exit` nor `close` is ever
 *   delivered, while `child.exitCode` stays null forever (oven-sh/bun#34069).
 *   stdio data still flows in that state, so a thin `/bin/sh` wrapper can
 *   report the real exit status on a stderr trailer:
 *
 *     sh -c '"$@"; rc=$?; printf "<marker>%s__\n" "$rc" >&2' run-with-timeout \
 *       <command> <args...>
 *
 *   The marker rides the stderr pipe, which keeps working when the process
 *   notification does not, so the run settles with the real exit code even
 *   when `exit`/`close` are never emitted. The marker is stripped from the
 *   returned stderr. A marker per call makes collisions with real stderr
 *   output a non-issue. Windows keeps the direct spawn.
 *
 *   The wrapper roughly doubles spawn cost (an extra `sh` process plus a
 *   second wait hop), and the flake is rare, so it is ADAPTIVE: calls spawn
 *   the command directly while the runtime delivers exit notifications. When
 *   both stdio streams end but neither `exit` nor `close` arrives within
 *   LOST_EXIT_DRAIN_MS — the flake's signature — the run settles with the
 *   event code it has (-1 when none, the same surface as a spawn error, so
 *   callers keep working) and `sawLostExit` flips every later call in this
 *   process onto the wrapper path, restoring exact exit codes where the
 *   runtime cannot report them.
 *
 *   A missing/ non-executable command keeps the `exitCode: -1` contract on
 *   both paths: on the wrapped path `sh` would mask it as exit 127, and on
 *   the direct path the runtime's `error` event is itself subject to the
 *   same event-delivery flake this file defends against. So `command` is
 *   resolved the way execvp would (PATH search of the child env, or the
 *   given path relative to the child cwd) before spawning — a cached lookup —
 *   and -1 returns immediately when it fails.
 *
 *   `ASHLR_RWT_SIMULATE_LOST_EXIT=1` is a test hook: when set, `exit`/`close`
 *   listeners are not registered, reproducing the Bun failure shape so the
 *   EOF watch (and the trailer wrapper it escalates to) can be exercised
 *   deterministically. Never set it in production.
 *
 *   - Stdout and stderr are each capped at 10 MB by default (`maxBytes`
 *     overrides) to prevent OOM on runaway output; excess bytes are silently
 *     dropped (the cap notice appears in stderr so callers can detect
 *     truncation).
 */

import { spawn } from "child_process";
import { accessSync, constants, statSync } from "fs";
import { join, resolve } from "path";

/** After `exit`, how long to wait for `close` (pipes drained) before settling. */
const EXIT_DRAIN_MS = 1_000;
/**
 * After the trailer reports the command finished, how long to keep collecting
 * stream data. Shorter than EXIT_DRAIN_MS: the command is provably done, only
 * in-flight pipe bytes remain.
 */
const TRAILER_DRAIN_MS = 100;
/**
 * Direct-spawn path: after BOTH stdio streams end, how long to wait for
 * `exit`/`close` before declaring the lost-exit flake. Stream EOF rides the
 * same event delivery as the process notification, so a healthy runtime
 * answers in the same turn; the grace only runs when the flake actually hits.
 * Longer than TRAILER_DRAIN_MS because a false positive costs one -1 result,
 * while a true flake on a healthy-looking machine is indistinguishable from a
 * slow delivery.
 */
const LOST_EXIT_DRAIN_MS = 300;

/**
 * Flips when this process observes the lost-exit signature (see header):
 * every later POSIX call spawns through the `sh` trailer wrapper so real exit
 * codes keep reporting on runtimes that cannot deliver `exit`/`close`.
 */
let sawLostExit = false;

/** Reset the lost-exit latch so later test cases stay on the direct path. */
export function __resetLostExitForTests(): void {
  sawLostExit = false;
}

/** Past the timeout and the 250 ms SIGKILL grace, how long before we give up. */
const HARD_DEADLINE_SLACK_MS = 2_000;

/** Maximum bytes buffered per stream before we stop accumulating. */
const STREAM_CAP = 10 * 1024 * 1024; // 10 MB

/** execvp's default PATH when the child env carries no PATH at all. */
const DEFAULT_PATH = "/usr/bin:/bin:/usr/sbin:/sbin";

export interface RunWithTimeoutOptions {
  command: string;
  args: string[];
  cwd?: string;
  env?: Record<string, string>;
  timeoutMs: number;
  /** Optional stdin to feed the child process (UTF-8 string). */
  input?: string;
  /**
   * Per-stream cap on buffered output. Defaults to STREAM_CAP (10 MB).
   * Callers that legitimately buffer very large listings (git ls-files on a
   * monorepo, big diffs) pass the maxBuffer they previously gave spawnSync.
   */
  maxBytes?: number;
  /**
   * Optional abort signal. Aborting kills the process group exactly like a
   * timeout does (and reports `timedOut: true`). Callers that stop waiting
   * early, such as a total cap racing several probes, use this so the child
   * and its descendants do not outlive the caller.
   */
  signal?: AbortSignal;
}

export interface RunWithTimeoutResult {
  stdout: string;
  stderr: string;
  /** Process exit code, or -1 on spawn error. */
  exitCode: number;
  timedOut: boolean;
}

/**
 * Resolve `command` the way execvp would and return null when it can run, or
 * the errno string ("ENOENT" | "EACCES") when it cannot. Used on POSIX where
 * the command runs under an `sh` wrapper and a missing binary would otherwise
 * surface as exit 127 instead of the -1 spawn-error contract. PATH entries
 * and relative paths resolve against the child's cwd.
 */
/**
 * Successful bare-name resolutions, keyed by command+PATH+cwd. A PATH scan is
 * two syscalls per entry (stat + access) and hot tools spawn on every request,
 * so without this every `runWithTimeout({command: "git"})` re-walked the whole
 * PATH. Only hits are cached: a miss is re-checked next call so a binary
 * installed mid-session is found right away, and a cached hit whose binary was
 * later removed simply fails at the `sh` spawn with an honest exit code.
 */
const _execLookupHits = new Map<string, true>();

function execLookupError(
  command: string,
  env: Record<string, string>,
  childCwd: string | undefined,
): "ENOENT" | "EACCES" | null {
  const base = childCwd ?? process.cwd();
  const check = (p: string): "ENOENT" | "EACCES" | null => {
    try {
      if (!statSync(p).isFile()) return "EACCES";
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "EACCES" ? "EACCES" : "ENOENT";
    }
    try {
      accessSync(p, constants.X_OK);
      return null;
    } catch {
      return "EACCES";
    }
  };
  if (command.includes("/")) return check(resolve(base, command));
  const pathEnv: string | undefined = env.PATH;
  const cacheKey = `${command}${base}${pathEnv ?? ""}`;
  if (_execLookupHits.has(cacheKey)) return null;
  let sawEacces = false;
  for (const dir of (pathEnv ?? DEFAULT_PATH).split(":")) {
    const r = check(join(dir === "" ? base : dir, command));
    if (r === null) {
      _execLookupHits.set(cacheKey, true);
      return null;
    }
    if (r === "EACCES") sawEacces = true;
  }
  return sawEacces ? "EACCES" : "ENOENT";
}

/**
 * Spawn `command args` and collect stdout/stderr, killing the process (group)
 * after `timeoutMs` milliseconds. Returns a resolved Promise - never rejects.
 */
export function runWithTimeout(opts: RunWithTimeoutOptions): Promise<RunWithTimeoutResult> {
  return new Promise((resolveP) => {
    const isWin = process.platform === "win32";
    const env = opts.env ?? (process.env as Record<string, string>);

    // Test hook: reproduce Bun's lost-exit shape by never subscribing to the
    // process events, so the EOF watch and its escalation can be exercised.
    const noProcEvents = !isWin && !!process.env.ASHLR_RWT_SIMULATE_LOST_EXIT;

    // POSIX runs the command directly while the runtime delivers exit
    // notifications; the `sh` trailer wrapper is kept for processes that have
    // observed the lost-exit flake (see the file header for why it exists).
    const useWrapper = !isWin && sawLostExit;

    // Resolve the command the way execvp would before spawning. On the
    // wrapped path a missing binary would surface as exit 127, not a spawn
    // error; on the direct path the `error` event usually reports it, but on
    // a runtime that drops process events nothing ever arrives — the pre-scan
    // keeps the -1 contract either way. Bare-name hits are cached, so the
    // steady-state cost is one Map lookup.
    if (!isWin) {
      const miss = execLookupError(opts.command, env, opts.cwd);
      if (miss) {
        resolveP({
          stdout: "",
          stderr: `[spawn error: spawn ${opts.command} ${miss}]`,
          exitCode: -1,
          timedOut: false,
        });
        return;
      }
    }

    // The trailer marker the `sh` wrapper prints on stderr once the command
    // finishes. Per-call random tag so real stderr cannot collide with it.
    // Only built on the wrapped path — direct spawns never see a trailer.
    const markerTag = `__RWT_EXIT_${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
    const markerRe = useWrapper ? new RegExp(`${markerTag}_(\\d+)__`) : null;
    const stripRe = useWrapper ? new RegExp(`\\n?${markerTag}_\\d+__\\n?`) : null;

    const stdio: ["pipe" | "ignore", "pipe", "pipe"] =
      opts.input !== undefined ? ["pipe", "pipe", "pipe"] : ["ignore", "pipe", "pipe"];
    const child = useWrapper
      ? spawn(
          "/bin/sh",
          [
            "-c",
            `"$@"; rc=$?; printf '\\n${markerTag}_%s__\\n' "$rc" >&2`,
            "run-with-timeout",
            opts.command,
            ...opts.args,
          ],
          { cwd: opts.cwd, env, stdio, detached: true },
        )
      : spawn(opts.command, opts.args, {
          cwd: opts.cwd,
          env,
          stdio,
          // POSIX: own process group so timeout can kill the whole tree.
          detached: !isWin,
        });

    const streamCap = opts.maxBytes ?? STREAM_CAP;
    let stdout = "";
    let stderr = "";
    let stdoutCapped = false;
    let stderrCapped = false;
    let timedOut = false;
    // On the wrapped path the spawned process is `sh`, which always exits 0
    // once the trailer prints, so the real status comes from the trailer.
    // `eventCode` is the spawned process's own code — the command's code on
    // the direct path, the wrapper's on the wrapped one.
    let trailerCode: number | null = null;
    let eventCode: number | null = null;
    const reportedCode = (): number | null => trailerCode ?? eventCode;
    let stdoutEnded = false;
    let stderrEnded = false;
    // Sliding tail of stderr bytes used to catch a marker split across chunks.
    let scanTail = "";

    const noteCompletion = (drainMs: number): void => {
      if (settled) return;
      // When every stream already ended there is nothing left to wait for —
      // settle now even if an EOF/lost-exit watch is armed; `exit` delivered
      // means the runtime is healthy and the code is real.
      if (stdoutEnded && stderrEnded) settle(reportedCode());
      else if (!drainTimer) {
        drainTimer = setTimeout(() => settle(reportedCode(), "exit drain"), drainMs);
      }
    };

    /**
     * Runs when either stdio stream ends. Both pipes at EOF mean the command
     * is done: with a reported code there is nothing left to wait for —
     * settling now is equivalent to `close` arriving — while POSIX direct
     * spawns with NO code get a short grace for `exit`/`close` to land.
     * Nothing after LOST_EXIT_DRAIN_MS is the lost-exit signature: settle
     * with -1 (the same surface as a spawn error, so callers keep working)
     * and wrap all later spawns of this process so their exit codes stay
     * accurate on the flaky runtime.
     */
    const watchLostExit = (): void => {
      if (settled || !stdoutEnded || !stderrEnded) return;
      if (reportedCode() !== null) {
        settle(reportedCode());
        return;
      }
      if (isWin || drainTimer) return;
      drainTimer = setTimeout(() => {
        // A kill we issued can lag its own reap — that is not evidence the
        // runtime drops exits, so it does not flip the wrapper latch.
        if (!killed) sawLostExit = true;
        settle(null, "lost exit");
      }, LOST_EXIT_DRAIN_MS);
    };

    child.stdout?.on("data", (b: Buffer) => {
      if (stdout.length >= streamCap) {
        if (!stdoutCapped) {
          stdoutCapped = true;
          stderr += `\n[_run-with-timeout: stdout capped at ${streamCap} bytes]\n`;
        }
        return;
      }
      const remaining = streamCap - stdout.length;
      if (b.length <= remaining) {
        stdout += b.toString("utf-8");
      } else {
        // Truncate the chunk so total stays at exactly streamCap.
        stdout += b.subarray(0, remaining).toString("utf-8");
        if (!stdoutCapped) {
          stdoutCapped = true;
          stderr += `\n[_run-with-timeout: stdout capped at ${streamCap} bytes]\n`;
        }
      }
    });
    child.stdout?.on("end", () => { stdoutEnded = true; watchLostExit(); });

    child.stderr?.on("data", (b: Buffer) => {
      const chunk = b.toString("utf-8");
      if (useWrapper) {
        // Scan a sliding tail so a marker split across chunk boundaries is
        // still caught. This runs even when the cap drops the chunk: the
        // trailer still reports the real exit code.
        const scan = scanTail + chunk;
        const m = markerRe?.exec(scan);
        if (m) {
          trailerCode = parseInt(m[1], 10);
          noteCompletion(TRAILER_DRAIN_MS);
        }
        scanTail = scan.slice(-64);
      }
      if (stderr.length >= streamCap) {
        if (!stderrCapped) {
          stderrCapped = true;
          stderr += `\n[_run-with-timeout: stderr capped at ${streamCap} bytes]\n`;
        }
        return;
      }
      const remaining = streamCap - stderr.length;
      if (b.length <= remaining) {
        stderr += chunk;
      } else {
        // Truncate the chunk so total stays at exactly streamCap.
        stderr += b.subarray(0, remaining).toString("utf-8");
        if (!stderrCapped) {
          stderrCapped = true;
          stderr += `\n[_run-with-timeout: stderr capped at ${streamCap} bytes]\n`;
        }
      }
    });
    child.stderr?.on("end", () => { stderrEnded = true; watchLostExit(); });

    // Write stdin if provided, then close it.
    if (opts.input !== undefined && child.stdin) {
      try {
        child.stdin.write(opts.input, "utf-8");
        child.stdin.end();
      } catch {
        // stdin may already be closed if the child died immediately.
      }
    }

    /** Kill the process tree and set timedOut flag. */
    let killed = false;
    function killTree(): void {
      if (killed) return;
      killed = true;
      timedOut = true;
      if (isWin) {
        // taskkill /T cascades through child processes on Windows.
        if (child.pid != null) {
          spawn("taskkill", ["/T", "/F", "/PID", String(child.pid)], {
            stdio: "ignore",
          }).on("error", () => {
            // Ignore - process may already be gone.
          });
        } else {
          try { child.kill("SIGKILL"); } catch { /* already dead */ }
        }
      } else if (child.pid != null) {
        // SIGTERM first; escalate to SIGKILL after 250 ms grace period.
        try {
          process.kill(-child.pid, "SIGTERM");
        } catch {
          try { child.kill("SIGTERM"); } catch { /* already dead */ }
        }
        setTimeout(() => {
          try {
            // Negative pid => send to the whole process group.
            process.kill(-child.pid!, "SIGKILL");
          } catch {
            try { child.kill("SIGKILL"); } catch { /* already dead */ }
          }
        }, 250);
      } else {
        try { child.kill("SIGKILL"); } catch { /* already dead */ }
      }
    }

    let settled = false;
    let drainTimer: ReturnType<typeof setTimeout> | undefined;

    const timer = setTimeout(killTree, opts.timeoutMs);
    const onAbort = (): void => killTree();
    if (opts.signal) {
      if (opts.signal.aborted) killTree();
      else opts.signal.addEventListener("abort", onAbort, { once: true });
    }
    const deadline = setTimeout(
      () => settle(reportedCode(), "hard deadline"),
      opts.timeoutMs + 250 + HARD_DEADLINE_SLACK_MS,
    );

    /** Resolve exactly once and clear every timer. */
    function settle(code: number | null, note?: string, spawnErr?: Error): void {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(deadline);
      opts.signal?.removeEventListener("abort", onAbort);
      if (drainTimer) clearTimeout(drainTimer);
      let err = stderr;
      if (stripRe) err = err.replace(stripRe, "");
      if (spawnErr) {
        // Same "spawn <cmd> <CODE>" shape the exec pre-scan emits — callers
        // grep the trailing errno out of the marker. Non-errno spawn errors
        // keep the bare message shape.
        const code = (spawnErr as NodeJS.ErrnoException).code;
        err += code
          ? `\n[spawn error: spawn ${opts.command} ${code}]`
          : `\n[spawn error: ${spawnErr.message}]`;
      }
      else if (note && code === null) err += `\n[_run-with-timeout: settled by ${note}]`;
      resolveP({
        stdout,
        stderr: err,
        exitCode: spawnErr ? -1 : (code ?? -1),
        timedOut,
      });
    }

    if (!noProcEvents) {
      child.on("exit", (code) => {
        eventCode = code;
        noteCompletion(EXIT_DRAIN_MS);
      });
      child.on("close", (code) => {
        if (code !== null) eventCode = code;
        settle(reportedCode());
      });
    }
    child.on("error", (err) => settle(null, undefined, err));
  });
}
