/**
 * End-to-end integration tests for the ashlr-bash MCP server.
 *
 * Spawns the real server, speaks JSON-RPC over stdio, asserts on real
 * responses. HOME is redirected to a per-test tmpdir so stats accounting
 * stays isolated from the developer's real ~/.ashlr/stats.json.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawn } from "bun";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { timingBudgetMs, windowsCiTimingBudgetMs } from "../scripts/timing-budget";
import { pidAlive } from "../servers/_pid-alive";

interface RpcRequest {
  jsonrpc: "2.0";
  id: number;
  method: string;
  params?: unknown;
}

const BASH_SERVER_PATH = join(import.meta.dir, "..", "servers", "bash-server.ts");
const ROUTER_PATH = join(import.meta.dir, "..", "servers", "_router.ts");

async function rpc(
  reqs: RpcRequest[],
  opts: { home?: string; cwd?: string; serverPath?: string } = {},
): Promise<Array<{ id: number; result?: any; error?: any }>> {
  const input = reqs.map((r) => JSON.stringify(r)).join("\n") + "\n";
  const proc = spawn({
    cmd: ["bun", "run", opts.serverPath ?? BASH_SERVER_PATH],
    cwd: opts.cwd ?? process.cwd(),
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, HOME: opts.home ?? process.env.HOME },
  });
  proc.stdin.write(input);
  await proc.stdin.end();
  const out = await new Response(proc.stdout).text();
  await proc.exited;
  return out
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l));
}

const INIT = {
  jsonrpc: "2.0" as const,
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2024-11-05",
    capabilities: {},
    clientInfo: { name: "test", version: "1" },
  },
};

function call(id: number, args: Record<string, unknown>): RpcRequest {
  return {
    jsonrpc: "2.0",
    id,
    method: "tools/call",
    params: { name: "ashlr__bash", arguments: args },
  };
}

describe("ashlr-bash · bootstrap", () => {
  test("tools/list exposes ashlr__bash", async () => {
    const home = await mkdtemp(join(tmpdir(), "ashlr-home-"));
    try {
      const [, r] = await rpc(
        [INIT, { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }],
        { home },
      );
      const names = r.result.tools.map((t: { name: string }) => t.name);
      expect(names).toContain("ashlr__bash");
      const t = r.result.tools[0];
      expect(t.inputSchema.required).toEqual(["command"]);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });
});

describe("ashlr-bash · basic execution", () => {
  let home: string;
  beforeEach(async () => { home = await mkdtemp(join(tmpdir(), "ashlr-home-")); });
  afterEach(async () => { await rm(home, { recursive: true, force: true }); });

  test("echo hello returns the literal string and exit 0", async () => {
    const [, r] = await rpc([INIT, call(2, { command: "echo hello" })], { home });
    const text: string = r.result.content[0].text;
    expect(text).toContain("$ echo hello");
    expect(text).toContain("hello");
    expect(text).toContain("exit 0");
  });

  test("non-zero exit reports the code; stderr passes through uncompressed", async () => {
    // sh -c forwarded; this writes to stderr and exits 7.
    const [, r] = await rpc(
      [INIT, call(2, { command: "echo boom 1>&2; exit 7" })],
      { home },
    );
    const text: string = r.result.content[0].text;
    expect(text).toContain("exit 7");
    expect(text).toContain("--- stderr ---");
    expect(text).toContain("boom");
  });
});

describe("ashlr-bash · compression", () => {
  let home: string;
  beforeEach(async () => { home = await mkdtemp(join(tmpdir(), "ashlr-home-")); });
  afterEach(async () => { await rm(home, { recursive: true, force: true }); });

  test("10KB output is compressed with marker; head/tail preserved", async () => {
    // Use printf to emit a deterministic 10KB body with distinct head/tail
    // sentinels. printf is portable across bash and zsh.
    const cmd =
      `printf 'HEAD_SENTINEL'; head -c 10240 /dev/zero | tr '\\0' 'x'; printf 'TAIL_SENTINEL'`;
    const [, r] = await rpc([INIT, call(2, { command: cmd })], { home });
    const text: string = r.result.content[0].text;
    expect(text).toContain("bytes of output elided");
    expect(text).toContain("HEAD_SENTINEL");
    expect(text).toContain("TAIL_SENTINEL");
    expect(text).toContain("compact saved");
  });
});

describe("ashlr-bash · structured summaries", () => {
  let home: string;
  let repo: string;
  let originalCwd: string;
  beforeEach(async () => {
    originalCwd = process.cwd();
    home = await mkdtemp(join(tmpdir(), "ashlr-home-"));
    repo = await mkdtemp(join(tmpdir(), "ashlr-repo-"));
    // Init a real git repo with mixed states.
    const sh = (c: string) => Bun.spawnSync({ cmd: ["sh", "-c", c], cwd: repo });
    sh("git init -q && git config user.email t@t && git config user.name t");
    sh("echo a > tracked.txt && git add tracked.txt && git commit -q -m init");
    sh("echo modified >> tracked.txt"); // M
    sh("echo new > untracked.txt");      // ??
    sh("echo added > added.txt && git add added.txt"); // A
    // v1.11.2 clamp: shell-cwd must live under process.cwd().
    process.chdir(repo);
  });
  afterEach(async () => {
    process.chdir(originalCwd);
    await rm(home, { recursive: true, force: true });
    await rm(repo, { recursive: true, force: true });
  });

  test("git status --porcelain emits structured summary", async () => {
    const [, r] = await rpc(
      [INIT, call(2, { command: "git status --porcelain", cwd: repo })],
      { home },
    );
    const text: string = r.result.content[0].text;
    // Should have counts for M, A, ??.
    expect(text).toMatch(/M:\s*1/);
    expect(text).toMatch(/A:\s*1/);
    expect(text).toMatch(/\?\?:\s*1/);
    expect(text).toContain("branch");
    expect(text).toContain("exit 0");
  });

  // Plain `git status` re-runs --porcelain, rev-parse and rev-list (concurrently).
  // All three answers must still land in the summary, including ahead/behind.
  test("plain git status summarizes counts, branch and ahead/behind", async () => {
    const sh = (c: string) => Bun.spawnSync({ cmd: ["sh", "-c", c], cwd: repo });
    sh("git branch -f base HEAD && git config branch.master.remote . 2>/dev/null; true");
    const branch = new TextDecoder().decode(sh("git rev-parse --abbrev-ref HEAD").stdout).trim();
    sh(`git config branch.${branch}.remote . && git config branch.${branch}.merge refs/heads/base`);
    sh("git add -A && git commit -q -m two"); // one commit ahead of `base`
    sh("echo more >> tracked.txt");            // M
    const [, r] = await rpc([INIT, call(2, { command: "git status", cwd: repo })], { home });
    const text: string = r.result.content[0].text;
    expect(text).toMatch(/M:\s*1/);
    expect(text).toContain(branch);
    expect(text).toContain("ahead 1 behind 0");
  });
});

describe("ashlr-bash · safety", () => {
  let home: string;
  beforeEach(async () => { home = await mkdtemp(join(tmpdir(), "ashlr-home-")); });
  afterEach(async () => { await rm(home, { recursive: true, force: true }); });

  test("rm -rf / is refused without execution", async () => {
    const [, r] = await rpc([INIT, call(2, { command: "rm -rf /" })], { home });
    const text: string = r.result.content[0].text;
    expect(text).toContain("refused");
    expect(text).not.toContain("exit ");
  });

  test("cat <file> redirects to ashlr__read", async () => {
    const tmp = await mkdtemp(join(tmpdir(), "ashlr-cat-"));
    const path = join(tmp, "thing.txt");
    await writeFile(path, "irrelevant");
    try {
      const [, r] = await rpc([INIT, call(2, { command: `cat ${path}` })], { home });
      const text: string = r.result.content[0].text;
      expect(text).toContain("ashlr__read");
      expect(text).not.toContain("exit 0");
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  });

  test("timeout kills the process and reports it", async () => {
    const [, r] = await rpc(
      [INIT, call(2, { command: "sleep 5", timeout_ms: 300 })],
      { home },
    );
    const text: string = r.result.content[0].text;
    expect(text).toContain("timed out after 300ms");
  });

  test("invalid timeout_ms is rejected before execution", async () => {
    const [, r] = await rpc(
      [INIT, call(2, { command: "echo should-not-run", timeout_ms: 0 })],
      { home },
    );
    const text: string = r.result.content[0].text;
    expect(text).toContain("ashlr__bash: timeout_ms must be between 100 and 600000 (got 0)");
    expect(text).toContain("  why: ");
    expect(text).toContain('  fix: call ashlr__bash again with {"timeout_ms": 60000}');
    expect(r.result.isError).toBe(true);
    expect(text).not.toContain("should-not-run");
  });
});

// ---------------------------------------------------------------------------
// Persistent-server helper for tail-mode tests.
// The one-shot rpc() above closes stdin between calls, which terminates the
// server — fine for the original synchronous tools, but tail mode needs the
// spawned child procs to live across multiple RPCs. This helper keeps the
// server alive and lets you send framed JSON-RPC requests sequentially.
// ---------------------------------------------------------------------------

class PersistentServer {
  private proc: ReturnType<typeof spawn>;
  private buffer = "";
  private pending = new Map<number, (msg: any) => void>();

  constructor(home: string, cwd?: string, extraEnv?: Record<string, string>) {
    this.proc = spawn({
      cmd: ["bun", "run", BASH_SERVER_PATH],
      cwd,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      env: { ...process.env, HOME: home, ...(extraEnv ?? {}) },
    });
    void this.readLoop();
  }

  private async readLoop(): Promise<void> {
    const reader = (this.proc.stdout as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      this.buffer += decoder.decode(value, { stream: true });
      let nl: number;
      while ((nl = this.buffer.indexOf("\n")) >= 0) {
        const line = this.buffer.slice(0, nl).trim();
        this.buffer = this.buffer.slice(nl + 1);
        if (!line) continue;
        try {
          const msg = JSON.parse(line);
          const fn = this.pending.get(msg.id);
          if (fn) { this.pending.delete(msg.id); fn(msg); }
        } catch { /* ignore non-json */ }
      }
    }
  }

  send(req: RpcRequest): Promise<any> {
    return new Promise((resolve) => {
      this.pending.set(req.id, resolve);
      const stdin = this.proc.stdin as unknown as { write: (data: string) => void };
      stdin.write(JSON.stringify(req) + "\n");
    });
  }

  async close(): Promise<void> {
    try {
      const stdin = this.proc.stdin as unknown as { end: () => unknown };
      await stdin.end();
    } catch { /* ignore */ }
    try { this.proc.kill(); } catch { /* ignore */ }
    await this.proc.exited;
  }
}

function callNamed(id: number, name: string, args: Record<string, unknown>): RpcRequest {
  return {
    jsonrpc: "2.0",
    id,
    method: "tools/call",
    params: { name, arguments: args },
  };
}

function text(r: any): string {
  return r.result.content[0].text as string;
}

describe("ashlr-bash · tool arguments", () => {
  test.each([
    ["standalone server", BASH_SERVER_PATH],
    ["router", ROUTER_PATH],
  ])("validates arguments through the %s", async (_entrypoint, serverPath) => {
    const home = await mkdtemp(join(tmpdir(), "ashlr-home-"));
    try {
      const responses = await rpc([
        INIT,
        call(2, { command: 42 }),
        call(3, { command: "echo invalid-cwd", cwd: 42 }),
        callNamed(4, "ashlr__bash_start", { command: "echo invalid-cwd", cwd: 42 }),
        callNamed(5, "ashlr__bash_tail", { id: 42, wait_ms: 0 }),
        callNamed(6, "ashlr__bash_stop", { id: 42 }),
        call(7, { command: "echo valid-cwd", cwd: null, compact: false }),
      ], { home, serverPath });
      const byId = new Map(responses.map((response) => [response.id, response.result]));
      // Each refusal is an isError result in what/why/fix form under the called tool's name.
      const refusal = (id: number, tool: string, what: string, fix: string) => {
        const r = byId.get(id);
        expect(r?.isError).toBe(true);
        const t = r?.content[0].text as string;
        expect(t).toStartWith(`${tool}: ${what}\n  why: `);
        expect(t).toContain(`\n  fix: ${fix}`);
      };
      refusal(2, "ashlr__bash", "'command' is required", "pass it as a string");
      refusal(3, "ashlr__bash", "cwd must be a string", "pass a folder path");
      refusal(4, "ashlr__bash_start", "cwd must be a string", "pass a folder path");
      refusal(5, "ashlr__bash_tail", "no background session with id 42", "list live sessions with ashlr__bash_list");
      refusal(6, "ashlr__bash_stop", "no background session with id 42", "list live sessions with ashlr__bash_list");
      expect(byId.get(7)?.content[0].text).toContain("exit 0");
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });
});

function shellQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

async function waitFor(
  fn: () => boolean | Promise<boolean>,
  timeoutMs = 3000,
  intervalMs = 10,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await fn()) return true;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  return false;
}

// An exited process that nobody reaped (a zombie) has still exited. In a
// container whose PID 1 does not reap orphans, a bare kill(pid, 0) would keep
// reporting it, so use the same zombie-aware check as the server.
function pidIsAlive(pid: number): boolean {
  return pidAlive(pid);
}

describe("ashlr-bash · tail mode", () => {
  let home: string;
  beforeEach(async () => { home = await mkdtemp(join(tmpdir(), "ashlr-home-")); });
  afterEach(async () => { await rm(home, { recursive: true, force: true }); });

  test("tools/list exposes the new tail-mode tools", async () => {
    const s = new PersistentServer(home);
    try {
      await s.send(INIT);
      const r = await s.send({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
      const names = r.result.tools.map((t: { name: string }) => t.name);
      expect(names).toContain("ashlr__bash");
      expect(names).toContain("ashlr__bash_start");
      expect(names).toContain("ashlr__bash_tail");
      expect(names).toContain("ashlr__bash_stop");
      expect(names).toContain("ashlr__bash_list");
    } finally { await s.close(); }
  });

  test("start + tail + exit: seq output streams and reports final exit", async () => {
    const s = new PersistentServer(home);
    try {
      await s.send(INIT);
      // Cross-platform streaming command: bash-server spawns PowerShell on
      // Windows and $SHELL/sh on POSIX, so the script syntax must branch.
      const command = process.platform === "win32"
        ? "1..5 | ForEach-Object { Write-Output \"line-$_\"; Start-Sleep -Milliseconds 50 }"
        : "for i in 1 2 3 4 5; do echo line-$i; sleep 0.05; done";
      const startResp = await s.send(callNamed(2, "ashlr__bash_start", {
        command,
      }));
      const startTxt = text(startResp);
      expect(startTxt).toContain("[started]");
      const id = startTxt.match(/id=([a-f0-9]+)/)![1];

      // Poll repeatedly until we see the exit.
      let sawExit = false;
      let accumulated = "";
      for (let i = 0; i < 20 && !sawExit; i++) {
        const r = await s.send(callNamed(10 + i, "ashlr__bash_tail", { id, wait_ms: 500 }));
        const t = text(r);
        accumulated += t;
        if (/exit 0/.test(t)) sawExit = true;
      }
      expect(sawExit).toBe(true);
      expect(accumulated).toContain("line-1");
      expect(accumulated).toContain("line-5");
    } finally { await s.close(); }
  });

  test("tail with wait_ms: 0 returns immediately", async () => {
    const s = new PersistentServer(home);
    try {
      await s.send(INIT);
      const startResp = await s.send(callNamed(2, "ashlr__bash_start", {
        command: "sleep 5",
      }));
      const id = text(startResp).match(/id=([a-f0-9]+)/)![1];
      const t0 = Date.now();
      const r = await s.send(callNamed(3, "ashlr__bash_tail", { id, wait_ms: 0 }));
      const elapsed = Date.now() - t0;
      expect(elapsed).toBeLessThan(timingBudgetMs(400));
      expect(text(r)).toContain("running");
      await s.send(callNamed(4, "ashlr__bash_stop", { id }));
    } finally { await s.close(); }
  });

  test("start rejects invalid timeout_ms", async () => {
    const s = new PersistentServer(home);
    try {
      await s.send(INIT);
      const r = await s.send(callNamed(2, "ashlr__bash_start", {
        command: "echo should-not-run",
        timeout_ms: 1_000_000_000,
      }));
      const t = text(r);
      expect(t).toContain("ashlr__bash_start: timeout_ms must be between 100 and 600000 (got 1000000000)");
      expect(t).toContain("  fix: call ashlr__bash_start again with");
      expect(t).not.toContain("[started]");
      expect(t).not.toContain("should-not-run");
    } finally { await s.close(); }
  });

  test("tail rejects invalid wait_ms and max_bytes", async () => {
    const s = new PersistentServer(home);
    try {
      await s.send(INIT);
      const waitResp = await s.send(callNamed(2, "ashlr__bash_tail", {
        id: "missing",
        wait_ms: -1,
      }));
      expect(text(waitResp)).toContain("wait_ms must be between 0 and 30000 (got -1)");
      expect(text(waitResp)).toContain('  fix: call ashlr__bash_tail again with {"wait_ms": 1500}');

      const bytesResp = await s.send(callNamed(3, "ashlr__bash_tail", {
        id: "missing",
        max_bytes: 0,
      }));
      expect(text(bytesResp)).toContain("max_bytes must be between 1 and 1000000 (got 0)");

      const typed = await s.send(callNamed(4, "ashlr__bash_tail", { id: "missing", wait_ms: "soon" }));
      expect(text(typed)).toContain('wait_ms must be a finite number (got "soon")');
      expect(text(typed)).toContain("  why: ");
    } finally { await s.close(); }
  });

  test("tail with wait_ms blocks until new output arrives", async () => {
    const s = new PersistentServer(home);
    const gateFile = join(home, "go");
    const emitterScript = join(home, "emit-on-gate.mjs");
    await writeFile(
      emitterScript,
      [
        `import { existsSync } from "node:fs";`,
        `const gate = ${JSON.stringify(gateFile)};`,
        `const deadline = Date.now() + 10_000;`,
        `while (!existsSync(gate) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 15));`,
        `if (existsSync(gate)) console.log("hi-there");`,
      ].join("\n"),
    );
    try {
      await s.send(INIT);
      // Windows runs commands through PowerShell, where a quoted executable path
      // parses as a string expression unless invoked with the call operator.
      const invocation = `${JSON.stringify(process.execPath)} ${JSON.stringify(emitterScript)}`;
      const command = process.platform === "win32" ? `& ${invocation}` : invocation;
      const startResp = await s.send(callNamed(2, "ashlr__bash_start", { command }));
      const id = text(startResp).match(/id=([a-f0-9]+)/)![1];
      // Drain the initial "no new output" state while the gate is still closed.
      await s.send(callNamed(3, "ashlr__bash_tail", { id, wait_ms: 0 }));
      const waitMs = timingBudgetMs(2500);
      const t0 = Date.now();
      const releaseTimer = setTimeout(() => {
        void writeFile(gateFile, "go").catch(() => {});
      }, 150);
      try {
        const r = await s.send(callNamed(4, "ashlr__bash_tail", { id, wait_ms: waitMs }));
        const elapsed = Date.now() - t0;
        const txt = text(r);
        expect(txt).toContain("hi-there");
        // Must have blocked until the gate opened, then returned well before wait_ms.
        expect(elapsed).toBeGreaterThanOrEqual(100);
        expect(elapsed).toBeLessThan(waitMs - 200);
      } finally {
        clearTimeout(releaseTimer);
      }
    } finally { await s.close(); }
  }, windowsCiTimingBudgetMs(15_000));

  test.each([
    ["the default signal", undefined],
    ["SIGKILL", "SIGKILL"],
  ])("stop terminates a hung process with %s", async (_label, signal) => {
    const s = new PersistentServer(home);
    try {
      await s.send(INIT);
      const startResp = await s.send(callNamed(2, "ashlr__bash_start", {
        command: "sleep 30",
      }));
      const id = text(startResp).match(/id=([a-f0-9]+)/)![1];
      const stopResp = await s.send(callNamed(3, "ashlr__bash_stop", { id, signal }));
      const t = text(stopResp);
      expect(t).toContain("stopped");
      expect(t).toContain(id);
    } finally { await s.close(); }
  });

  test.skipIf(process.platform === "win32")("stop terminates child processes in the session process group", async () => {
    const s = new PersistentServer(home);
    const pidFile = join(home, "child.pid");
    let childPid = 0;
    try {
      await s.send(INIT);
      const command = `sleep 30 & echo $! > ${shellQuote(pidFile)}; wait`;
      const startResp = await s.send(callNamed(2, "ashlr__bash_start", { command }));
      const id = text(startResp).match(/id=([a-f0-9]+)/)![1];
      const wrotePid = await waitFor(async () => {
        try {
          childPid = Number((await readFile(pidFile, "utf-8")).trim());
          return childPid > 0;
        } catch {
          return false;
        }
      });
      expect(wrotePid).toBe(true);
      expect(pidIsAlive(childPid)).toBe(true);

      const stopResp = await s.send(callNamed(3, "ashlr__bash_stop", { id }));
      expect(text(stopResp)).toContain("stopped");
      const childExited = await waitFor(() => !pidIsAlive(childPid), 3000);
      expect(childExited).toBe(true);
    } finally {
      if (childPid > 0) {
        try { process.kill(childPid, "SIGKILL"); } catch { /* ignore */ }
      }
      await s.close();
    }
  });

  // The session child is a /bin/sh wrapper (lost-exit trailer). SIGTERM kills
  // the wrapper even when the user's command ignores it, so stop has to look
  // at the process group, not the wrapper pid, before deciding not to escalate.
  test.skipIf(process.platform === "win32")("stop escalates to SIGKILL when the command ignores SIGTERM", async () => {
    const s = new PersistentServer(home);
    const pidFile = join(home, "shell.pid");
    let shellPid = 0;
    try {
      await s.send(INIT);
      const command = `trap '' TERM; echo $$ > ${shellQuote(pidFile)}; while :; do sleep 0.1; done`;
      const startResp = await s.send(callNamed(2, "ashlr__bash_start", { command }));
      const id = text(startResp).match(/id=([a-f0-9]+)/)![1];
      const wrotePid = await waitFor(async () => {
        try {
          shellPid = Number((await readFile(pidFile, "utf-8")).trim());
          return shellPid > 0;
        } catch {
          return false;
        }
      });
      expect(wrotePid).toBe(true);

      const stopResp = await s.send(callNamed(3, "ashlr__bash_stop", { id }));
      expect(text(stopResp)).toContain("stopped");
      const shellExited = await waitFor(() => !pidIsAlive(shellPid), timingBudgetMs(1000));
      expect(shellExited).toBe(true);
    } finally {
      if (shellPid > 0) {
        try { process.kill(shellPid, "SIGKILL"); } catch { /* ignore */ }
      }
      await s.close();
    }
  });

  test.skipIf(process.platform === "win32")("stop accepts lowercase and SIG-less signal names", async () => {
    const s = new PersistentServer(home);
    const pids: number[] = [];
    try {
      await s.send(INIT);
      let reqId = 2;
      for (const signal of ["sigterm", "term", " SigInt "]) {
        const pidFile = join(home, `child-${reqId}.pid`);
        const command = `sleep 30 & echo $! > ${shellQuote(pidFile)}; wait`;
        const startResp = await s.send(callNamed(reqId++, "ashlr__bash_start", { command }));
        const id = text(startResp).match(/id=([a-f0-9]+)/)![1];
        let childPid = 0;
        const wrotePid = await waitFor(async () => {
          try {
            childPid = Number((await readFile(pidFile, "utf-8")).trim());
            return childPid > 0;
          } catch {
            return false;
          }
        });
        expect(wrotePid).toBe(true);
        pids.push(childPid);

        const stopResp = await s.send(callNamed(reqId++, "ashlr__bash_stop", { id, signal }));
        expect(text(stopResp)).toContain("stopped");
        expect(await waitFor(() => !pidIsAlive(childPid), timingBudgetMs(1000))).toBe(true);
      }
    } finally {
      for (const pid of pids) {
        try { process.kill(pid, "SIGKILL"); } catch { /* ignore */ }
      }
      await s.close();
    }
  });

  test("stop refuses an unknown signal name without touching the session", async () => {
    const s = new PersistentServer(home);
    try {
      await s.send(INIT);
      const startResp = await s.send(callNamed(2, "ashlr__bash_start", { command: "sleep 30" }));
      const id = text(startResp).match(/id=([a-f0-9]+)/)![1];
      const bad = text(await s.send(callNamed(3, "ashlr__bash_stop", { id, signal: "SIGBOGUS" })));
      expect(bad).toContain("unknown signal: SIGBOGUS");
      expect(text(await s.send(callNamed(4, "ashlr__bash_list", {})))).toContain(id);
      expect(text(await s.send(callNamed(5, "ashlr__bash_stop", { id })))).toContain("stopped");
    } finally { await s.close(); }
  });

  test.skipIf(process.platform === "win32")("start timeout terminates child processes in the session process group", async () => {
    const s = new PersistentServer(home);
    const pidFile = join(home, "timeout-child.pid");
    let childPid = 0;
    try {
      await s.send(INIT);
      const command = `sleep 30 & echo $! > ${shellQuote(pidFile)}; wait`;
      const startResp = await s.send(callNamed(2, "ashlr__bash_start", {
        command,
        timeout_ms: timingBudgetMs(800),
      }));
      const id = text(startResp).match(/id=([a-f0-9]+)/)![1];
      const wrotePid = await waitFor(async () => {
        try {
          childPid = Number((await readFile(pidFile, "utf-8")).trim());
          return childPid > 0;
        } catch {
          return false;
        }
      });
      expect(wrotePid).toBe(true);
      expect(pidIsAlive(childPid)).toBe(true);

      let sawExit = false;
      for (let i = 0; i < 10 && !sawExit; i++) {
        const r = await s.send(callNamed(10 + i, "ashlr__bash_tail", { id, wait_ms: 500 }));
        sawExit = /signal SIGKILL|exit/.test(text(r));
      }
      expect(sawExit).toBe(true);
      const childExited = await waitFor(() => !pidIsAlive(childPid), 3000);
      expect(childExited).toBe(true);
    } finally {
      if (childPid > 0) {
        try { process.kill(childPid, "SIGKILL"); } catch { /* ignore */ }
      }
      await s.close();
    }
  });

  test("list returns current sessions", async () => {
    const s = new PersistentServer(home);
    try {
      await s.send(INIT);
      const r1 = await s.send(callNamed(2, "ashlr__bash_start", { command: "sleep 5" }));
      const id = text(r1).match(/id=([a-f0-9]+)/)![1];
      const r2 = await s.send(callNamed(3, "ashlr__bash_list", {}));
      const t = text(r2);
      expect(t).toContain(id);
      expect(t).toContain("sleep 5");
      await s.send(callNamed(4, "ashlr__bash_stop", { id }));
    } finally { await s.close(); }
  });

  test("session state persists across a server restart (dead-PID pruning)", async () => {
    // 1. Start a server, spawn a short-lived session, let it exit.
    const s1 = new PersistentServer(home);
    await s1.send(INIT);
    const r1 = await s1.send(callNamed(2, "ashlr__bash_start", { command: "echo gone" }));
    const id1 = text(r1).match(/id=([a-f0-9]+)/)![1];
    // Drain to let the child exit and be cleaned up (tail removes exited sessions).
    for (let i = 0; i < 5; i++) {
      const r = await s1.send(callNamed(10 + i, "ashlr__bash_tail", { id: id1, wait_ms: 300 }));
      if (/exit 0/.test(text(r))) break;
    }
    // 2. Start another session and leave it running. Close server before it exits.
    const r2 = await s1.send(callNamed(20, "ashlr__bash_start", { command: "sleep 10" }));
    const id2 = text(r2).match(/id=([a-f0-9]+)/)![1];
    // Read persisted state from disk.
    const persisted = JSON.parse(
      await readFile(join(home, ".ashlr", "bash-sessions.json"), "utf-8"),
    );
    expect(Array.isArray(persisted)).toBe(true);
    const ids = persisted.map((p: any) => p.id);
    expect(ids).toContain(id2);
    const persistedEntry = persisted.find((p: any) => p.id === id2);
    expect(persistedEntry.command).toBe("sleep 10");
    expect(typeof persistedEntry.pid).toBe("number");

    // Kill the child process group before closing the server so no sleep lingers.
    if (process.platform !== "win32") {
      try { process.kill(-persistedEntry.pid, "SIGKILL"); } catch { /* ignore */ }
    }
    try { process.kill(persistedEntry.pid, "SIGKILL"); } catch { /* ignore */ }
    await s1.close();

    // 3. Start a fresh server with same HOME — it should reload live PIDs,
    //    prune dead ones. Since we SIGKILL'd the child, it should be gone.
    const s2 = new PersistentServer(home);
    try {
      await s2.send(INIT);
      const listResp = await s2.send(callNamed(2, "ashlr__bash_list", {}));
      const t = text(listResp);
      // Dead PID pruned.
      expect(t).not.toContain(id2);
    } finally { await s2.close(); }
  });

  test("restores valid sessions beside malformed persisted records", async () => {
    const stateDir = join(home, ".ashlr");
    await mkdir(stateDir);
    const statePath = join(stateDir, "bash-sessions.json");
    const session = {
      id: "live",
      pid: process.pid,
      command: "fixture",
      cwd: process.cwd(),
      startedAt: Date.now(),
      exitCode: null,
      cumulativeBytes: 0,
    };
    await writeFile(statePath, JSON.stringify([null, { ...session, id: "broken", command: 42 }, session]));
    const [, result] = await rpc([INIT, callNamed(2, "ashlr__bash_list", {})], { home });
    expect(text(result)).toContain("fixture");
    expect(JSON.parse(await readFile(statePath, "utf-8"))).toEqual([session]);
  });

  test.skipIf(process.platform === "win32")("stop kills a restored live session without an attached ChildProcess", async () => {
    const pidFile = join(home, "restored-child.pid");
    let shellPid = 0;
    let childPid = 0;
    const s1 = new PersistentServer(home);
    try {
      await s1.send(INIT);
      const command = `sleep 30 & echo $! > ${shellQuote(pidFile)}; wait`;
      const startResp = await s1.send(callNamed(2, "ashlr__bash_start", { command }));
      const id = text(startResp).match(/id=([a-f0-9]+)/)![1];
      const wrotePid = await waitFor(async () => {
        try {
          childPid = Number((await readFile(pidFile, "utf-8")).trim());
          return childPid > 0;
        } catch {
          return false;
        }
      });
      expect(wrotePid).toBe(true);
      const persisted = JSON.parse(
        await readFile(join(home, ".ashlr", "bash-sessions.json"), "utf-8"),
      );
      shellPid = persisted.find((p: any) => p.id === id).pid;
      await s1.close();

      expect(pidIsAlive(shellPid)).toBe(true);
      expect(pidIsAlive(childPid)).toBe(true);

      const s2 = new PersistentServer(home);
      try {
        await s2.send(INIT);
        const stopResp = await s2.send(callNamed(2, "ashlr__bash_stop", { id }));
        expect(text(stopResp)).toContain("stopped");
        const shellExited = await waitFor(() => !pidIsAlive(shellPid), 3000);
        const childExited = await waitFor(() => !pidIsAlive(childPid), 3000);
        expect(shellExited).toBe(true);
        expect(childExited).toBe(true);
      } finally {
        await s2.close();
      }
    } finally {
      if (shellPid > 0) {
        try { process.kill(-shellPid, "SIGKILL"); } catch { /* ignore */ }
        try { process.kill(shellPid, "SIGKILL"); } catch { /* ignore */ }
      }
      if (childPid > 0) {
        try { process.kill(childPid, "SIGKILL"); } catch { /* ignore */ }
      }
      await s1.close();
    }
  });

  test("stderr passes through in tail output", async () => {
    const s = new PersistentServer(home);
    try {
      await s.send(INIT);
      const startResp = await s.send(callNamed(2, "ashlr__bash_start", {
        command: "echo oops 1>&2; exit 3",
      }));
      const id = text(startResp).match(/id=([a-f0-9]+)/)![1];
      let txt = "";
      for (let i = 0; i < 10; i++) {
        const r = await s.send(callNamed(10 + i, "ashlr__bash_tail", { id, wait_ms: 400 }));
        txt += text(r);
        if (/exit 3/.test(text(r))) break;
      }
      expect(txt).toContain("oops");
      expect(txt).toContain("exit 3");
    } finally { await s.close(); }
  });

  test.skipIf(process.platform === "win32")("tail reports stderr and exit code even when child exit/close events are dropped", async () => {
    const s = new PersistentServer(home, undefined, { ASHLR_BASH_SIMULATE_LOST_EXIT: "1" });
    try {
      await s.send(INIT);
      const startResp = await s.send(callNamed(2, "ashlr__bash_start", {
        command: "echo oops 1>&2; exit 3",
      }));
      const id = text(startResp).match(/id=([a-f0-9]+)/)![1];
      let txt = "";
      for (let i = 0; i < 10; i++) {
        const r = await s.send(callNamed(10 + i, "ashlr__bash_tail", { id, wait_ms: 400 }));
        txt += text(r);
        if (/exit 3/.test(text(r))) break;
      }
      expect(txt).toContain("oops");
      expect(txt).toContain("exit 3");
      expect(txt).not.toContain("__ASHLR_BASH_START_");
    } finally { await s.close(); }
  });

  // Exit/close dropped AND the wrapper killed before it can print the trailer:
  // only the pipe-end path is left to finish the call, and it used to wait
  // for a pending signal that never came.
  test.skipIf(process.platform === "win32")("ashlr__bash returns when exit events are dropped and the wrapper dies without a trailer", async () => {
    const s = new PersistentServer(home, undefined, { ASHLR_BASH_SIMULATE_LOST_EXIT: "1" });
    try {
      await s.send(INIT);
      const reply = s.send(callNamed(2, "ashlr__bash", {
        command: "echo before; kill -KILL $PPID; sleep 0.2",
        timeout_ms: 2000,
      }));
      const hung = Symbol("hung");
      const r = await Promise.race([
        reply,
        new Promise((resolve) => setTimeout(() => resolve(hung), timingBudgetMs(6000))),
      ]);
      expect(r).not.toBe(hung);
      expect(text(r)).toContain("before");
    } finally { await s.close(); }
  });
});

function startStubLLM(reply: string): { url: string; stop: () => void } {
  const srv = Bun.serve({
    port: 0,
    async fetch(req) {
      await req.json();
      return Response.json({ choices: [{ message: { content: reply } }] });
    },
  });
  return { url: `http://127.0.0.1:${srv.port}/v1`, stop: () => srv.stop() };
}

describe("ashlr-bash · LLM summarization", () => {
  test("long stdout > 16KB routes through LLM summarizer", async () => {
    const home = await mkdtemp(join(tmpdir(), "ashlr-home-"));
    const stub = startStubLLM("STUB_BASH_SUMMARY_42");
    try {
      // 20_000 bytes of 'a' — over the 16KB summarize threshold, not a recognized command.
      const cmd = `head -c 20000 /dev/zero | tr '\\0' 'a'`;
      const proc = spawn({
        cmd: ["bun", "run", BASH_SERVER_PATH],
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
        env: { ...process.env, HOME: home, ASHLR_LLM_URL: stub.url },
      });
      const input =
        JSON.stringify(INIT) + "\n" +
        JSON.stringify(call(2, { command: cmd })) + "\n";
      proc.stdin.write(input);
      await proc.stdin.end();
      const out = await new Response(proc.stdout).text();
      await proc.exited;
      const lines = out.split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l));
      const r = lines[1];
      const text: string = r.result.content[0].text;
      expect(text).toContain("STUB_BASH_SUMMARY_42");
      expect(text).toContain("bypassSummary:true");
    } finally {
      stub.stop();
      await rm(home, { recursive: true, force: true });
    }
  });

  test("recognized-command git status is NOT re-summarized by LLM", async () => {
    // 30s budget: spawns `sh -c` (git init + 500-file creation) + bun run bash-server.
    // On hosted Windows runners these subprocesses regularly take > 5s combined.
    const home = await mkdtemp(join(tmpdir(), "ashlr-home-"));
    // Work inside a git repo to exercise the structured summarizer path.
    const repo = await mkdtemp(join(tmpdir(), "ashlr-repo-"));
    const stub = startStubLLM("STUB_SHOULD_NOT_APPEAR");
    try {
      // Init a repo and create many untracked files so porcelain output > 16KB.
      const initScript = "git init -q && i=0; while [ $i -lt 500 ]; do : > \"longfilename_$i.txt\"; i=$((i+1)); done";
      const init = spawn({
        cmd: ["sh", "-c", initScript],
        cwd: repo,
        stdout: "pipe",
        stderr: "pipe",
      });
      await init.exited;

      const serverPath = join(import.meta.dir, "..", "servers", "bash-server.ts");
      const proc = spawn({
        cmd: ["bun", "run", serverPath],
        cwd: repo,
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
        env: { ...process.env, HOME: home, ASHLR_LLM_URL: stub.url },
      });
      const input =
        JSON.stringify(INIT) + "\n" +
        JSON.stringify(call(2, { command: "git status" })) + "\n";
      proc.stdin.write(input);
      await proc.stdin.end();
      const out = await new Response(proc.stdout).text();
      await proc.exited;
      const lines = out.split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l));
      const text: string = lines[1].result.content[0].text;
      expect(text).not.toContain("STUB_SHOULD_NOT_APPEAR");
    } finally {
      stub.stop();
      await rm(home, { recursive: true, force: true });
      await rm(repo, { recursive: true, force: true });
    }
  }, 30_000);
});

describe("ashlr-bash · savings accounting", () => {
  test("known-size compression bumps tokensSaved by the expected amount", async () => {
    const home = await mkdtemp(join(tmpdir(), "ashlr-home-"));
    try {
      // Produce ~10KB of non-summarizable output (a generic command, not git/ls/etc.)
      // 10240 'x' bytes plus a trailing newline from printf is 10241.
      const cmd = `head -c 10240 /dev/zero | tr '\\0' 'x'`;
      const [, r] = await rpc([INIT, call(2, { command: cmd })], { home });
      expect(r.result.isError).toBeUndefined();
      const stats = JSON.parse(
        await readFile(join(home, ".ashlr", "stats.json"), "utf-8"),
      );
      // Lifetime tokens saved should be > 0 and roughly (10240 - ~1666)/4.
      // We assert a generous lower bound to keep the test robust to head/tail
      // tweaks but still meaningfully verifying accounting.
      expect(stats.lifetime.tokensSaved).toBeGreaterThan(1500);
      expect(stats.lifetime.calls).toBe(1);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });
});

describe("ashlr-bash output edge cases through MCP", () => {
  let home: string;
  beforeEach(async () => { home = await mkdtemp(join(tmpdir(), "ashlr-output-home-")); });
  afterEach(async () => { await rm(home, { recursive: true, force: true }); });

  const cases = [
    { name: "below threshold", size: 2047, exit: 0, compact: true },
    { name: "at threshold", size: 2048, exit: 0, compact: true },
    { name: "above threshold", size: 2049, exit: 0, compact: true },
    { name: "very long single line", size: 100_000, exit: 0, compact: true },
    { name: "compact disabled", size: 10_000, exit: 0, compact: false },
    { name: "failure tail fits exactly", size: 4896, exit: 7, compact: true },
    { name: "failure tail needs truncation", size: 4897, exit: 7, compact: true },
  ];

  for (const row of cases) {
    test(row.name, async () => {
      const stdout = `HEAD${"x".repeat(row.size - 8)}TAIL`;
      const stderr = `ERR_HEAD${"e".repeat(6000)}ERR_TAIL`;
      const script = join(home, "emit.cjs");
      await writeFile(script, `process.stdout.write(${JSON.stringify(stdout)}); process.stderr.write(${JSON.stringify(stderr)}); process.exitCode = ${row.exit};`);
      // PowerShell's -Command maps any native failure to shell exit 1 unless
      // the command explicitly forwards its native status. Keep this fixture's
      // exact exit-7 scenario identical to the POSIX native process scenario.
      const command = `bun '${script}'${process.platform === "win32" ? "; exit $LASTEXITCODE" : ""}`;
      const responses = await rpc([INIT, call(2, {
        command, compact: row.compact, bypassSummary: true,
      })], { home });
      const response = responses.find((r) => r.id === 2)!;
      expect(response.error).toBeUndefined();
      const text: string = response.result.content[0].text;
      const tailSize = row.exit === 0 ? 800 : 4096;
      const truncated = row.compact && row.size > 2048 && row.size > 800 + tailSize;
      const body = truncated
        ? stdout.slice(0, 800) + `\n[... ${(row.size - 800 - tailSize).toLocaleString()} bytes of output elided ...]\n` + stdout.slice(-tailSize)
        : stdout;
      expect(text.startsWith(`$ ${command}\n${body}\n\n--- stderr ---\n${stderr}\n`)).toBe(true);
      expect(text).toContain(`exit ${row.exit}`);
      expect(text.includes("bytes of output elided")).toBe(truncated);
      expect(text.includes("compact saved")).toBe(row.compact);
    });
  }

  for (const compact of [true, false]) {
    test(`binary stdout and stderr survive JSON-RPC, compact=${compact}`, async () => {
      const bytes = [0, 1, 2, 9, 10, 13, 27, 127, 128, 255, 65];
      const script = join(home, "binary.cjs");
      await writeFile(script, `const bytes = Buffer.from(${JSON.stringify(bytes)}); process.stdout.write(bytes); process.stderr.write(bytes);`);
      const command = `bun '${script}'`;
      const responses = await rpc([INIT, call(2, { command, compact, bypassSummary: true })], { home });
      const response = responses.find((r) => r.id === 2)!;
      expect(response.error).toBeUndefined();
      const text: string = response.result.content[0].text;
      const decoded = Buffer.from(bytes).toString("utf8");
      expect(text.startsWith(`$ ${command}\n${decoded}\n\n--- stderr ---\n${decoded}\n`)).toBe(true);
      expect(text).toContain("exit 0");
      expect(text).not.toContain("bytes of output elided");
    });
  }
});
