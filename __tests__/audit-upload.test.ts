/**
 * audit-upload.test.ts — behavior contract for hooks/audit-upload.ts.
 *
 * The hook is the PostToolUse audit reporter: on every Edit/Write/Bash-class
 * tool call it POSTs one JSON event to `${ASHLR_API_URL}/audit/event` when
 * ASHLR_PRO_TOKEN is set, and is a silent no-op without it. These tests pin
 * the wire contract real users hit:
 *
 *   - no token          → exit 0, zero network traffic
 *   - token             → POST /audit/event, Bearer auth, body shape
 *   - gitCommit         → GIT_COMMIT env wins; else `git -C <cwd>` probe
 *   - defaults          → tool "unknown", args {}, cwd "" on sparse payloads
 *   - malformed stdin   → exit 0 with a stderr trace, no request
 *   - dead/slow backend → exit 0 with a stderr trace (fire-and-forget, ~3s cap)
 *
 * Every spawn runs with HOME=<fresh tmpdir> and the endpoint pointed at a
 * per-test loopback capture server, so nothing reaches a real backend or the
 * developer's real ~/.ashlr.
 */

import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "child_process";
import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join, resolve } from "path";

import { runHook, withServer } from "./_pulse-emit-harness";

const HOOK = resolve(import.meta.dir, "..", "hooks", "audit-upload.ts");

// Each test spawns a cold `bun` process; the slow-server case additionally
// waits out the hook's hardcoded 3 s fetch abort.
setDefaultTimeout(15_000);

function tmpHome(): string {
  return mkdtempSync(join(tmpdir(), "ashlr-audit-home-"));
}

function baseEnv(home: string): Record<string, string> {
  return { HOME: home, ASHLR_API_URL: "http://127.0.0.1:1" };
}

describe("hooks/audit-upload.ts", () => {
  test("no ASHLR_PRO_TOKEN → exit 0, silent, zero requests", async () => {
    const home = tmpHome();
    try {
      await withServer(async (cap) => {
        const r = await runHook(
          baseEnv(home),
          JSON.stringify({ tool_name: "Edit", tool_input: { file_path: "/f.ts" }, cwd: "/w" }),
          { script: HOOK },
        );
        expect(r.code).toBe(0);
        expect(r.stderr).toBe("");
        // No fetch may have been attempted — the hook exits before stdin even
        // matters when the token is absent.
        expect(cap.pending()).toBe(0);
      });
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("token → POSTs /audit/event with Bearer auth and the contract body", async () => {
    const home = tmpHome();
    try {
      await withServer(async (cap) => {
        const r = await runHook(
          {
            ...baseEnv(home),
            ASHLR_API_URL: new URL(cap.url()).origin,
            ASHLR_PRO_TOKEN: "ashlr_test_token_123",
            GIT_COMMIT: "deadbee",
          },
          JSON.stringify({
            tool_name: "Edit",
            tool_input: { file_path: "/src/app.ts", old_string: "a", new_string: "b" },
            cwd: "/work/repo",
          }),
          { script: HOOK },
        );
        expect(r.code).toBe(0);
        expect(r.stderr).toBe("");

        const got = await cap.next();
        expect(got.path).toBe("/audit/event");
        expect(got.authorization).toBe("Bearer ashlr_test_token_123");

        const body = JSON.parse(got.body) as Record<string, unknown>;
        expect(body.tool).toBe("Edit");
        expect(body.args).toEqual({ file_path: "/src/app.ts", old_string: "a", new_string: "b" });
        expect(body.userId).toBe("");
        expect(body.cwd).toBe("/work/repo");
        expect(body.gitCommit).toBe("deadbee");
        // ISO-8601 timestamp, generated at request time.
        const ts = Date.parse(body.timestamp as string);
        expect(Number.isFinite(ts)).toBe(true);
        expect(Math.abs(Date.now() - ts)).toBeLessThan(60_000);
      });
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("gitCommit falls back to `git -C <payload.cwd> rev-parse --short HEAD`", async () => {
    const home = tmpHome();
    const repo = mkdtempSync(join(tmpdir(), "ashlr-audit-repo-"));
    try {
      expect(spawnSync("git", ["init"], { cwd: repo }).status).toBe(0);
      const commit = spawnSync(
        "git",
        ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "--allow-empty", "-m", "x"],
        { cwd: repo },
      );
      expect(commit.status).toBe(0);
      const want = spawnSync("git", ["rev-parse", "--short", "HEAD"], { cwd: repo })
        .stdout.toString().trim();
      expect(want.length).toBeGreaterThan(0);

      await withServer(async (cap) => {
        const r = await runHook(
          {
            ...baseEnv(home),
            ASHLR_API_URL: new URL(cap.url()).origin,
            ASHLR_PRO_TOKEN: "tok",
            // Deliberately no GIT_COMMIT — the hook must run the probe.
          },
          JSON.stringify({ tool_name: "Write", tool_input: { file_path: "f.ts" }, cwd: repo }),
          { script: HOOK },
        );
        expect(r.code).toBe(0);
        const body = JSON.parse((await cap.next()).body) as Record<string, unknown>;
        expect(body.gitCommit).toBe(want);
      });
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(repo, { recursive: true, force: true });
    }
  });

  test("non-git cwd yields an empty gitCommit (probe failure is tolerated)", async () => {
    const home = tmpHome();
    const notRepo = mkdtempSync(join(tmpdir(), "ashlr-audit-notrepo-"));
    try {
      await withServer(async (cap) => {
        const r = await runHook(
          {
            ...baseEnv(home),
            ASHLR_API_URL: new URL(cap.url()).origin,
            ASHLR_PRO_TOKEN: "tok",
          },
          JSON.stringify({ tool_name: "Write", tool_input: {}, cwd: notRepo }),
          { script: HOOK },
        );
        expect(r.code).toBe(0);
        const body = JSON.parse((await cap.next()).body) as Record<string, unknown>;
        expect(body.gitCommit).toBe("");
      });
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(notRepo, { recursive: true, force: true });
    }
  });

  test("sparse payload still posts — tool 'unknown', args {}, cwd ''", async () => {
    const home = tmpHome();
    try {
      await withServer(async (cap) => {
        const r = await runHook(
          {
            ...baseEnv(home),
            ASHLR_API_URL: new URL(cap.url()).origin,
            ASHLR_PRO_TOKEN: "tok",
            GIT_COMMIT: "abc1234",
          },
          "{}", // no tool_name, no tool_input, no cwd
          { script: HOOK },
        );
        expect(r.code).toBe(0);
        const body = JSON.parse((await cap.next()).body) as Record<string, unknown>;
        expect(body.tool).toBe("unknown");
        expect(body.args).toEqual({});
        expect(body.cwd).toBe("");
      });
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("malformed stdin → exit 0 with stderr trace, no request", async () => {
    const home = tmpHome();
    try {
      await withServer(async (cap) => {
        const r = await runHook(
          {
            ...baseEnv(home),
            ASHLR_API_URL: new URL(cap.url()).origin,
            ASHLR_PRO_TOKEN: "tok",
          },
          "this is not json{",
          { script: HOOK },
        );
        expect(r.code).toBe(0);
        expect(r.stderr).toContain("[ashlr-audit-upload] stdin parse failed:");
        expect(r.stderr).toContain("\n  why: the host sent a hook payload that is not JSON");
        expect(r.stderr).toContain("\n  fix: run /ashlr-doctor");
        expect(cap.pending()).toBe(0);
      });
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("base URL subpath is preserved: POST goes to <base>/audit/event", async () => {
    const home = tmpHome();
    try {
      await withServer(async (cap) => {
        const origin = new URL(cap.url()).origin;
        const r = await runHook(
          {
            ...baseEnv(home),
            ASHLR_API_URL: `${origin}/proxy/v2`,
            ASHLR_PRO_TOKEN: "tok",
            GIT_COMMIT: "c",
          },
          JSON.stringify({ tool_name: "Bash", tool_input: { command: "ls" }, cwd: "/w" }),
          { script: HOOK },
        );
        expect(r.code).toBe(0);
        expect((await cap.next()).path).toBe("/proxy/v2/audit/event");
      });
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("unreachable backend → exit 0 with stderr trace (never blocks the tool)", async () => {
    const home = tmpHome();
    try {
      const r = await runHook(
        {
          ...baseEnv(home),
          // Port 1 is never a listening TCP service; the connection refuses fast.
          ASHLR_API_URL: "http://127.0.0.1:1",
          ASHLR_PRO_TOKEN: "tok",
        },
        JSON.stringify({ tool_name: "Edit", tool_input: {}, cwd: "" }),
        { script: HOOK },
      );
      expect(r.code).toBe(0);
      expect(r.stderr).toContain("[ashlr-audit-upload] POST /audit/event failed:");
      expect(r.stderr).toContain("\n  why: the audit server did not answer");
      expect(r.stderr).toContain("\n  fix: check your connection and ASHLR_API_URL");
      expect(r.stderr).not.toMatch(/\n\s+at .+:\d+:\d+/);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("slow backend (>3 s) → fetch aborts, exit 0 with stderr trace", async () => {
    const home = tmpHome();
    try {
      await withServer(async (cap) => {
        const started = Date.now();
        const r = await runHook(
          {
            ...baseEnv(home),
            ASHLR_API_URL: new URL(cap.url()).origin,
            ASHLR_PRO_TOKEN: "tok",
          },
          JSON.stringify({ tool_name: "Edit", tool_input: {}, cwd: "" }),
          { script: HOOK },
        );
        expect(r.code).toBe(0);
        expect(r.stderr).toContain("[ashlr-audit-upload] POST /audit/event failed:");
        // The 3 s abort must fire well before the server's 6 s response.
        expect(Date.now() - started).toBeLessThan(5_500);
      }, 6_000);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
