/**
 * Entry-guard errors: the remaining user-visible crashes (hook mains, script
 * entry points, legacy per-server MCP entries) now land as what/why/fix
 * messages — or as recorded hook errors with a clean pass-through — instead
 * of unhandled-rejection stack traces. Stacks stay under --debug / ASHLR_DEBUG=1.
 *
 * (`script-errors-cloud.test.ts` covers the cloud messages; this file covers
 * the entry guards and the pathless-filesystem fallbacks in cli-errors.ts.)
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join, resolve } from "path";

import { formatError, systemFailureParts } from "../scripts/lib/cli-errors.ts";
import { describeToolFailure } from "../servers/_tool-base.ts";

const ROOT = resolve(import.meta.dir, "..");
const STACK_FRAME = /\n\s+at .*:\d+:\d+\)?/;

async function run(
  script: string,
  args: string[] = [],
  opts: { env?: Record<string, string>; stdin?: string; cwd?: string } = {},
) {
  const home = mkdtempSync(join(tmpdir(), "ashlr-guard-"));
  try {
    const proc = Bun.spawn([process.execPath, "run", join(ROOT, script), ...args], {
      cwd: opts.cwd ?? ROOT,
      stdin: opts.stdin === undefined ? "ignore" : "pipe",
      stdout: "pipe",
      stderr: "pipe",
      env: {
        PATH: process.env.PATH ?? "",
        NO_COLOR: "1",
        HOME: home,
        USERPROFILE: home,
        ASHLR_HOME_OVERRIDE: home,
        ...opts.env,
      },
    });
    if (opts.stdin !== undefined && proc.stdin) {
      proc.stdin.write(opts.stdin);
      proc.stdin.end();
    }
    const [stdout, stderr, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    return { code, stdout, stderr };
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// Pathless filesystem errors (Bun's read/write-family errors carry `code`
// but no `path`): the CLI and the MCP tools still answer what/why/fix.
// ---------------------------------------------------------------------------

describe("pathless filesystem errors", () => {
  test("EISDIR without a path is actionable, not unexpected", () => {
    const out = formatError(Object.assign(new Error("EISDIR: illegal operation on a directory, read"), { code: "EISDIR" }), false);
    expect(out).toContain("folder was passed where a file is expected");
    expect(out).toContain("  why: ");
    expect(out).toContain("  fix: ");
    expect(out).not.toContain("unexpected error");
    expect(out).not.toMatch(STACK_FRAME);
  });

  test.each(["ENOENT", "EACCES", "ENOTEMPTY", "EXDEV"])("%s without a path gets what/why/fix", (code) => {
    const parts = systemFailureParts({ code, message: `${code}: synthetic` });
    expect(parts).toBeDefined();
    expect(parts!.what.length).toBeGreaterThan(0);
    expect(parts!.fix.length).toBeGreaterThan(0);
  });

  test("a pathless fs error in a tool handler is expected, not a crash", () => {
    const failure = describeToolFailure("ashlr__read", Object.assign(new Error("EISDIR: illegal operation on a directory, read"), { code: "EISDIR" }));
    expect(failure.expected).toBe(true);
    expect(failure.text).toContain("fix: ");
    expect(failure.text).not.toContain("handler crashed");
  });

  test("a path-carrying fs error still names the path", () => {
    const out = formatError(Object.assign(new Error("ENOENT: no such file"), { code: "ENOENT", path: "/tmp/gone-xyz" }), false);
    expect(out).toContain("/tmp/gone-xyz");
    expect(out).toContain("fix: ");
  });
});

// ---------------------------------------------------------------------------
// Script entry guards — a spawn for each guarded entry point.
// ---------------------------------------------------------------------------

describe("script entry guards", () => {
  test("embed-tune on a directory input is actionable with no stack", async () => {
    const r = await run("scripts/embed-tune.ts", ["--input", tmpdir()]);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("ashlr embed-tune: a folder was passed where a file is expected");
    expect(r.stderr).toContain("\n  why: ");
    expect(r.stderr).toContain("\n  fix: ");
    expect(r.stderr).not.toMatch(STACK_FRAME);
  });

  test("embed-tune under ASHLR_DEBUG=1 keeps the stack", async () => {
    const r = await run("scripts/embed-tune.ts", ["--input", tmpdir()], { env: { ASHLR_DEBUG: "1" } });
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(STACK_FRAME);
  });

  test("telemetry-status still prints its snapshot", async () => {
    const r = await run("scripts/telemetry-status.ts");
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("## Telemetry snapshot");
    expect(r.stderr).not.toMatch(STACK_FRAME);
  });

  test("weekly-digest on a fresh home prints the Pro teaser, not a stack", async () => {
    const r = await run("scripts/weekly-digest.ts");
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("Weekly digest");
    expect(r.stderr).not.toMatch(STACK_FRAME);
  });

  test("baseline-scan on an empty folder prints a baseline", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "ashlr-scan-"));
    try {
      const r = await run("scripts/baseline-scan.ts", ["--dir", cwd], { cwd });
      expect(r.code).toBe(0);
      expect(r.stdout).toContain("ashlr baseline");
      expect(r.stderr).not.toMatch(STACK_FRAME);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  test("genome-cloud-sync without a token prints JSON, not a stack", async () => {
    const r = await run("scripts/genome-cloud-sync.ts", [], { env: { ASHLR_PRO_TOKEN: "" } });
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toBeObject();
    expect(r.stderr).not.toMatch(STACK_FRAME);
  });

  test("session-log-report exits 0 on a fresh home", async () => {
    const r = await run("scripts/session-log-report.ts");
    expect(r.code).toBe(0);
    expect(r.stderr).not.toMatch(STACK_FRAME);
  });

  test("hook-timings-report exits 0 on a fresh home", async () => {
    const r = await run("scripts/hook-timings-report.ts");
    expect(r.code).toBe(0);
    expect(r.stderr).not.toMatch(STACK_FRAME);
  });
});

// ---------------------------------------------------------------------------
// The guarded entry points must keep their catch in place — a bare
// `await main()` silently regrows a stack trace for every user.
// ---------------------------------------------------------------------------

describe("entry guards stay wired", () => {
  const GUARDED_SCRIPTS = [
    "scripts/telemetry-status.ts",
    "scripts/weekly-digest.ts",
    "scripts/genome-cloud-pull.ts",
    "scripts/genome-cloud-sync.ts",
    "scripts/stats-cloud-pull.ts",
    "scripts/stats-cloud-sync.ts",
    "scripts/baseline-scan.ts",
    "scripts/embed-tune.ts",
    "scripts/session-log-report.ts",
    "scripts/hook-timings-report.ts",
  ];

  for (const file of GUARDED_SCRIPTS) {
    test(`${file} routes a crash through formatError/exitWithError`, () => {
      const src = readFileSync(join(ROOT, file), "utf8");
      const entry = src.slice(src.indexOf("import.meta.main"));
      expect(entry).toMatch(/formatError\(|exitWithError\(/);
      expect(entry).toMatch(/debugEnabled\(\)|exitWithError\(/);
    });
  }

  test("genome-synthesizer catches with exitWithError", () => {
    const src = readFileSync(join(ROOT, "scripts/genome-synthesizer.ts"), "utf8");
    expect(src).toContain('.catch(exitWithError("ashlr genome-synthesizer"');
  });

  test("migrate-stats-to-sqlite explains a crash with why and fix", () => {
    const src = readFileSync(join(ROOT, "scripts/migrate-stats-to-sqlite.ts"), "utf8");
    const at = src.indexOf("stats migration failed:");
    expect(at).toBeGreaterThan(-1);
    const tail = src.slice(at, at + 600);
    expect(tail).toContain("\\n");
    expect(tail).toContain("why: ");
    expect(tail).toContain("fix: ");
  });
});

// ---------------------------------------------------------------------------
// Hook entry guards — a crashed hook records the error and fails open.
// ---------------------------------------------------------------------------

describe("hook entry guards", () => {
  const PASS_THROUGH_HOOKS: Array<{ file: string; hookEvent: string }> = [
    { file: "hooks/posttooluse-genome-refresh.ts", hookEvent: "PostToolUse" },
    { file: "hooks/pretooluse-budget-guard.ts", hookEvent: "PreToolUse" },
    { file: "hooks/pretooluse-eco-router.ts", hookEvent: "PreToolUse" },
    { file: "hooks/userpromptsubmit-brief-trigger.ts", hookEvent: "UserPromptSubmit" },
    { file: "hooks/session-start.ts", hookEvent: "SessionStart" },
  ];

  for (const { file, hookEvent } of PASS_THROUGH_HOOKS) {
    test(`${file} catch records the error and answers ${hookEvent} JSON`, () => {
      const src = readFileSync(join(ROOT, file), "utf8");
      const entry = src.slice(src.indexOf("import.meta.main"));
      expect(entry).toContain("noteHookError(");
      expect(entry).toMatch(/hookEventName: ".*"|passThrough\(\)/);
      expect(entry).toContain(hookEvent);
    });
  }

  const SILENT_HOOKS = [
    "hooks/session-end-stats-gc.ts",
    "hooks/stop-accounting.ts",
    "hooks/subagent-stop-rollup.ts",
  ];
  for (const file of SILENT_HOOKS) {
    test(`${file} catch records the error and exits clean`, () => {
      const src = readFileSync(join(ROOT, file), "utf8");
      const entry = src.slice(src.indexOf("import.meta.main"));
      expect(entry).toContain("noteHookError(");
    });
  }

  test("posttooluse-genome-refresh answers valid JSON on a Write payload", async () => {
    const r = await run("hooks/posttooluse-genome-refresh.ts", [], {
      stdin: JSON.stringify({ tool_name: "Write", tool_input: { file_path: "/tmp/ashlr-guard-x.ts" } }),
    });
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout).hookSpecificOutput.hookEventName).toBe("PostToolUse");
    expect(r.stderr).not.toMatch(STACK_FRAME);
  });

  test("pretooluse-eco-router answers pass-through JSON on an empty payload", async () => {
    const r = await run("hooks/pretooluse-eco-router.ts", [], { stdin: "{}" });
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout).hookSpecificOutput.hookEventName).toBe("PreToolUse");
    expect(r.stderr).not.toMatch(STACK_FRAME);
  });

  test("pretooluse-budget-guard answers pass-through JSON on an empty payload", async () => {
    const r = await run("hooks/pretooluse-budget-guard.ts", [], { stdin: "{}" });
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout).hookSpecificOutput.hookEventName).toBe("PreToolUse");
    expect(r.stderr).not.toMatch(STACK_FRAME);
  });

  test("userpromptsubmit-brief-trigger answers pass-through JSON on a plain prompt", async () => {
    const r = await run("hooks/userpromptsubmit-brief-trigger.ts", [], {
      stdin: JSON.stringify({ prompt: "hello there" }),
    });
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout).hookSpecificOutput.hookEventName).toBe("UserPromptSubmit");
    expect(r.stderr).not.toMatch(STACK_FRAME);
  });

  test("session-end-stats-gc exits clean with nothing piped", async () => {
    const r = await run("hooks/session-end-stats-gc.ts");
    expect(r.code).toBe(0);
    expect(r.stderr).not.toMatch(STACK_FRAME);
  });

  test("stop-accounting exits clean with nothing piped", async () => {
    const r = await run("hooks/stop-accounting.ts", [], { stdin: "{}" });
    expect(r.code).toBe(0);
    expect(r.stderr).not.toMatch(STACK_FRAME);
  });

  test("session-start emits valid SessionStart JSON", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "ashlr-ss-"));
    try {
      const r = await run("hooks/session-start.ts", [], { stdin: "{}", cwd });
      expect(r.code).toBe(0);
      expect(JSON.parse(r.stdout).hookSpecificOutput.hookEventName).toBe("SessionStart");
      expect(r.stderr).not.toMatch(STACK_FRAME);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  }, 20000);
});

// ---------------------------------------------------------------------------
// Legacy per-server MCP entries keep the exitWithError tail the fixed four
// (diff-semantic, genome, http, sql) already had.
// ---------------------------------------------------------------------------

describe("legacy server entries", () => {
  const SERVERS = [
    "ask", "bash", "diff", "diff-semantic", "efficiency", "genome", "github",
    "glob", "http", "logs", "multi-edit", "orient", "sql", "tree", "webfetch",
  ];
  for (const name of SERVERS) {
    test(`servers/${name}-server.ts runStandalone has an error tail`, () => {
      const src = readFileSync(join(ROOT, "servers", `${name}-server.ts`), "utf8");
      const entry = src.slice(src.indexOf("import.meta.main"));
      expect(entry).toContain(`runStandalone("ashlr-${name}"`);
      expect(entry).toContain(`.catch(exitWithError("ashlr-${name}", 1))`);
    });
  }
});
