/**
 * End-to-end integration tests for the ashlr-glob MCP server.
 *
 * First section spawns the real server, speaks JSON-RPC over stdio, asserts
 * on responses. The final section ("in-process contract") calls the
 * registered handler directly to pin the output contract the wire tests
 * don't reach: grouped-output shapes, the limit clamp, DEFAULT_EXCLUDES,
 * and the cwd clamp.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawn, spawnSync } from "bun";
import { mkdir, mkdtemp, rm, writeFile, readFile } from "fs/promises";
import { existsSync } from "fs";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";

import { ashlrGlob } from "../servers/glob-server-handlers";
import { getTool, type ToolResult } from "../servers/_tool-base";
import "../servers/glob-server-handlers";

interface RpcRequest {
  jsonrpc: "2.0";
  id: number;
  method: string;
  params?: unknown;
}

async function rpc(
  reqs: RpcRequest[],
  cwd?: string,
): Promise<Array<{ id: number; result?: any; error?: any }>> {
  const input = reqs.map((r) => JSON.stringify(r)).join("\n") + "\n";
  // Absolute server path so the spawn cwd can be anywhere. The v1.11.2
  // clamp reads process.cwd() in the spawned server; tests that exercise
  // tool calls against tmp dirs pass tmp as cwd so the user-supplied
  // `cwd: tmp` lands inside the working directory.
  const serverPath = join(import.meta.dir, "..", "servers", "glob-server.ts");
  const proc = spawn({
    cmd: ["bun", "run", serverPath],
    cwd: cwd ?? join(import.meta.dir, ".."),
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env },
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

const INIT: RpcRequest = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2024-11-05",
    capabilities: {},
    clientInfo: { name: "test", version: "1" },
  },
};

function callGlob(id: number, args: Record<string, unknown>): RpcRequest {
  return {
    jsonrpc: "2.0",
    id,
    method: "tools/call",
    params: { name: "ashlr__glob", arguments: args },
  };
}

// ---------------------------------------------------------------------------
// Bootstrap
// ---------------------------------------------------------------------------

describe("ashlr-glob · bootstrap", () => {
  test("initialize + tools/list", async () => {
    const [init, list] = await rpc([
      INIT,
      { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
    ]);
    expect(init.result).toMatchObject({
      serverInfo: { name: "ashlr-glob", version: "0.1.0" },
    });
    const tools = list.result.tools;
    expect(tools.map((t: { name: string }) => t.name)).toContain("ashlr__glob");
    expect(tools[0].description).toContain("globs");
    expect(tools[0].inputSchema.required).toContain("pattern");
  });
});

// ---------------------------------------------------------------------------
// Simple pattern match (≤20 results)
// ---------------------------------------------------------------------------

describe("ashlr-glob · simple pattern match", () => {
  let tmp: string;
  beforeEach(async () => {
    tmp = await mkdtemp(join(tmpdir(), "ashlr-glob-simple-"));
  });
  afterEach(async () => {
    await rm(tmp, { recursive: true, force: true });
  });

  test("matches *.ts files verbatim (≤20)", async () => {
    await writeFile(join(tmp, "a.ts"), "");
    await writeFile(join(tmp, "b.ts"), "");
    await writeFile(join(tmp, "c.js"), "");

    const [, r] = await rpc([INIT, callGlob(2, { pattern: "*.ts", cwd: tmp })], tmp);
    expect(r.result.isError).toBeUndefined();
    const text: string = r.result.content[0].text;
    expect(text).toContain("a.ts");
    expect(text).toContain("b.ts");
    expect(text).not.toContain("c.js");
    // Footer present
    expect(text).toMatch(/\[ashlr__glob\] pattern ".*?" · 2 matches/);
  });

  test("empty result — no crash, zero-match footer", async () => {
    const [, r] = await rpc([INIT, callGlob(2, { pattern: "**/*.nonexistent", cwd: tmp })], tmp);
    expect(r.result.isError).toBeUndefined();
    const text: string = r.result.content[0].text;
    expect(text).toContain("0 matches");
  });

  test("nested pattern **/*.ts works", async () => {
    await mkdir(join(tmp, "src"), { recursive: true });
    await writeFile(join(tmp, "src/foo.ts"), "");
    await writeFile(join(tmp, "root.ts"), "");
    await writeFile(join(tmp, "root.js"), "");

    const [, r] = await rpc([INIT, callGlob(2, { pattern: "**/*.ts", cwd: tmp })], tmp);
    expect(r.result.isError).toBeUndefined();
    const text: string = r.result.content[0].text;
    expect(text).toContain("root.ts");
    expect(text).toContain("foo.ts");
    expect(text).not.toContain("root.js");
  });
});

// ---------------------------------------------------------------------------
// >20 match grouping
// ---------------------------------------------------------------------------

describe("ashlr-glob · >20 match grouping", () => {
  let tmp: string;
  beforeEach(async () => {
    tmp = await mkdtemp(join(tmpdir(), "ashlr-glob-large-"));
  });
  afterEach(async () => {
    await rm(tmp, { recursive: true, force: true });
  });

  test(">20 matches grouped by top-level dir with counts", async () => {
    await mkdir(join(tmp, "src"), { recursive: true });
    await mkdir(join(tmp, "lib"), { recursive: true });
    const writes: Promise<void>[] = [];
    for (let i = 0; i < 15; i++) writes.push(writeFile(join(tmp, "src", `f${i}.ts`), ""));
    for (let i = 0; i < 10; i++) writes.push(writeFile(join(tmp, "lib", `g${i}.ts`), ""));
    await Promise.all(writes);

    const [, r] = await rpc([INIT, callGlob(2, { pattern: "**/*.ts", cwd: tmp })], tmp);
    expect(r.result.isError).toBeUndefined();
    const text: string = r.result.content[0].text;

    // Should be grouped, not individual files
    expect(text).toMatch(/src\/ · \d+ files/);
    expect(text).toMatch(/lib\/ · \d+ files/);
    // Footer
    expect(text).toMatch(/\[ashlr__glob\] pattern ".*?" · 25 matches/);
  });

  test("limit caps total matches", async () => {
    await mkdir(join(tmp, "src"), { recursive: true });
    const writes: Promise<void>[] = [];
    for (let i = 0; i < 50; i++) writes.push(writeFile(join(tmp, "src", `f${i}.ts`), ""));
    await Promise.all(writes);

    const [, r] = await rpc([INIT, callGlob(2, { pattern: "**/*.ts", cwd: tmp, limit: 10 })], tmp);
    expect(r.result.isError).toBeUndefined();
    const text: string = r.result.content[0].text;
    expect(text).toMatch(/limit=10/);
    // Should have at most 10 matches
    const matchLine = text.split("\n").find((l) => l.includes("[ashlr__glob]"));
    expect(matchLine).toBeDefined();
    const m = matchLine!.match(/· (\d+) matches/);
    expect(Number(m![1])).toBeLessThanOrEqual(10);
  });
});

// ---------------------------------------------------------------------------
// gitignore respect
// ---------------------------------------------------------------------------

describe("ashlr-glob · gitignore respect", () => {
  let tmp: string;
  beforeEach(async () => {
    tmp = await mkdtemp(join(tmpdir(), "ashlr-glob-git-"));
  });
  afterEach(async () => {
    await rm(tmp, { recursive: true, force: true });
  });

  test("ignored file is skipped in a git repo", async () => {
    spawnSync({ cmd: ["git", "init", "-q"], cwd: tmp });
    spawnSync({ cmd: ["git", "config", "user.email", "t@t"], cwd: tmp });
    spawnSync({ cmd: ["git", "config", "user.name", "t"], cwd: tmp });

    await writeFile(join(tmp, ".gitignore"), "secret.ts\n");
    await writeFile(join(tmp, "visible.ts"), "");
    await writeFile(join(tmp, "secret.ts"), "shh");

    const [, r] = await rpc([INIT, callGlob(2, { pattern: "**/*.ts", cwd: tmp })], tmp);
    expect(r.result.isError).toBeUndefined();
    const text: string = r.result.content[0].text;
    expect(text).toContain("visible.ts");
    expect(text).not.toContain("secret.ts");
  });
});

// ---------------------------------------------------------------------------
// Savings recorded to stats.json
// ---------------------------------------------------------------------------

describe("ashlr-glob · savings accounting", () => {
  let tmp: string;
  let fakeHome: string;

  beforeEach(async () => {
    tmp = await mkdtemp(join(tmpdir(), "ashlr-glob-stats-"));
    fakeHome = await mkdtemp(join(tmpdir(), "ashlr-glob-home-"));
    await mkdir(join(fakeHome, ".ashlr"), { recursive: true });
  });
  afterEach(async () => {
    await rm(tmp, { recursive: true, force: true });
    await rm(fakeHome, { recursive: true, force: true });
  });

  test("stats.json updated after a match", async () => {
    await writeFile(join(tmp, "foo.ts"), "");

    const serverPath = join(import.meta.dir, "..", "servers", "glob-server.ts");
    const proc = spawn({
      cmd: ["bun", "run", serverPath],
      cwd: tmp,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      env: { ...process.env, HOME: fakeHome },
    });

    const input = [
      JSON.stringify(INIT),
      JSON.stringify(callGlob(2, { pattern: "*.ts", cwd: tmp })),
    ].join("\n") + "\n";

    proc.stdin.write(input);
    await proc.stdin.end();
    await new Response(proc.stdout).text();
    await proc.exited;

    const statsPath = join(fakeHome, ".ashlr", "stats.json");
    expect(existsSync(statsPath)).toBe(true);
    const stats = JSON.parse(await readFile(statsPath, "utf-8"));
    // Has sessions field with at least one entry recording a call
    expect(stats.sessions).toBeDefined();
    const sessions = Object.values(stats.sessions) as any[];
    expect(sessions.length).toBeGreaterThan(0);
    // At least one session recorded a call from ashlr__glob
    const hasCall = sessions.some(
      (s) => (s.calls ?? 0) > 0 || (s.byTool?.["ashlr__glob"]?.calls ?? 0) > 0,
    );
    expect(hasCall).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// In-process contract — handler-level pins for shapes the wire tests don't
// reach. Env juggling (scoped to this describe) mirrors ls-server.test.ts:
// CLAUDE_PROJECT_DIR points the cwd clamp at the fixture root and HOME
// isolates ~/.ashlr writes; both are restored after each test so the
// spawned-server tests above keep their own environment.
// ---------------------------------------------------------------------------

describe("ashlr__glob — in-process contract", () => {
  const ENV_KEYS = ["CLAUDE_PROJECT_DIR", "HOME", "ASHLR_ALLOW_PROJECT_PATHS"] as const;
  const savedEnv = new Map<string, string | undefined>();
  let dir = "";
  let home = "";

  beforeEach(() => {
    for (const k of ENV_KEYS) savedEnv.set(k, process.env[k]);
    // Canonicalize: the handler resolves paths through realpath (macOS maps
    // /var -> /private/var).
    dir = realpathSync(mkdtempSync(join(tmpdir(), "ashlr-glob-")));
    home = mkdtempSync(join(tmpdir(), "ashlr-glob-home-"));
    process.env["CLAUDE_PROJECT_DIR"] = dir;
    process.env["HOME"] = home;
    delete process.env["ASHLR_ALLOW_PROJECT_PATHS"];
  });

  afterEach(() => {
    for (const k of ENV_KEYS) {
      const v = savedEnv.get(k);
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    savedEnv.clear();
    rmSync(dir, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  });

  function write(path: string, content = "x"): void {
    writeFileSync(join(dir, path), content);
  }

  function mkdirp(path: string): void {
    mkdirSync(join(dir, path), { recursive: true });
  }

  function git(args: string[]): void {
    const r = spawnSync({ cmd: ["git", ...args], cwd: dir });
    if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed: ${r.stderr}`);
  }

  /** Footer tail of the output — the single bracketed summary line. */
  function footer(out: string): string {
    const line = out.split("\n").find((l) => l.startsWith("[ashlr__glob]"));
    expect(line, "output must end in an [ashlr__glob] footer").toBeTruthy();
    return line!;
  }

  describe("listing contract", () => {
    test("up to 20 matches are listed verbatim, one relative path per line", async () => {
      write("a.ts"); write("b.ts"); write("c.ts");
      const out = await ashlrGlob({ pattern: "*.ts", cwd: dir });
      const body = out.split("\n").slice(0, -1);
      expect(body).toEqual(["a.ts", "b.ts", "c.ts"]);
      expect(footer(out)).toBe(`[ashlr__glob] pattern "*.ts" · 3 matches · 1 dirs · limit=200`);
    });

    test("nested matches report one footer count per top-level directory", async () => {
      write("root.ts"); mkdirp("src"); write("src/x.ts"); write("src/y.ts");
      const out = await ashlrGlob({ pattern: "**/*.ts", cwd: dir });
      expect(footer(out)).toBe(`[ashlr__glob] pattern "**/*.ts" · 3 matches · 2 dirs · limit=200`);
      // Listed paths use the platform separator (src\\x.ts on Windows).
      expect(out).toContain(join("src", "x.ts"));
      expect(out).toContain(join("src", "y.ts"));
    });

    test("zero matches is a single bracketed line — no listing, no dirs", async () => {
      write("a.ts");
      const out = await ashlrGlob({ pattern: "**/*.xyz", cwd: dir });
      expect(out).toBe(`[ashlr__glob] pattern "**/*.xyz" · 0 matches · 0 dirs · limit=200`);
    });
  });

  describe("grouped output over 20 matches", () => {
    test("matches group by top-level directory with counts and sample paths", async () => {
      mkdirp("src");
      for (let i = 0; i < 25; i++) write(`src/f${String(i).padStart(2, "0")}.ts`);
      const out = await ashlrGlob({ pattern: "**/*.ts", cwd: dir });
      // 25 files in one dir → truncated group line: first5 … last2.
      expect(out).toContain("src/ · 25 files (f00.ts, f01.ts, f02.ts, f03.ts, f04.ts, …, f23.ts, f24.ts)");
      expect(footer(out)).toBe(`[ashlr__glob] pattern "**/*.ts" · 25 matches · 1 dirs · limit=200`);
      // Grouped mode never dumps the full flat list.
      expect(out.split("\n").filter((l) => l.endsWith(".ts")).length).toBe(0);
    });

    test("directories with ≤ 7 files list every file inline", async () => {
      mkdirp("small"); mkdirp("big");
      for (let i = 0; i < 5; i++) write(`small/s${i}.ts`);
      for (let i = 0; i < 20; i++) write(`big/b${String(i).padStart(2, "0")}.ts`);
      const out = await ashlrGlob({ pattern: "**/*.ts", cwd: dir });
      expect(out).toContain("small/ · 5 files (s0.ts, s1.ts, s2.ts, s3.ts, s4.ts)");
      expect(out).toContain("big/ · 20 files (b00.ts, b01.ts, b02.ts, b03.ts, b04.ts, …, b18.ts, b19.ts)");
      expect(footer(out)).toBe(`[ashlr__glob] pattern "**/*.ts" · 25 matches · 2 dirs · limit=200`);
    });
  });

  describe("limit", () => {
    test("limit caps the matches and is echoed in the footer", async () => {
      for (let i = 0; i < 10; i++) write(`f${i}.ts`);
      const out = await ashlrGlob({ pattern: "*.ts", cwd: dir, limit: 3 });
      const listed = out.split("\n").filter((l) => l.endsWith(".ts"));
      expect(listed).toHaveLength(3);
      expect(footer(out)).toContain("3 matches");
      expect(footer(out)).toContain("limit=3");
    });

    test("non-finite and sub-1 limits clamp to a sane bound instead of corrupting the count", async () => {
      for (let i = 0; i < 5; i++) write(`f${i}.ts`);
      // slice(0, -1) used to silently drop exactly one match and print
      // "limit=-1" in the footer — the count could no longer be trusted.
      for (const limit of [-1, 0, Number.NaN, -Infinity]) {
        const out = await ashlrGlob({ pattern: "*.ts", cwd: dir, limit });
        const line = footer(out);
        const m = line.match(/· (\d+) matches · \d+ dirs · limit=(\d+)/);
        expect(m, `footer for limit=${String(limit)}`).toBeTruthy();
        expect(Number(m![2])).toBeGreaterThanOrEqual(1);
        const listed = out.split("\n").filter((l) => l.endsWith(".ts"));
        expect(listed.length).toBe(Number(m![1]));
      }
    });

    test("a non-number limit falls back to the default 200", async () => {
      for (let i = 0; i < 3; i++) write(`f${i}.ts`);
      const out = await ashlrGlob({ pattern: "*.ts", cwd: dir, limit: "3" as unknown as number });
      expect(footer(out)).toContain("limit=200");
    });
  });

  describe("git-aware listing", () => {
    test("gitignored files are hidden; tracked and untracked files are shown; .git internals never appear", async () => {
      git(["init", "-q"]);
      write(".gitignore", "ignored.ts\nbuild/\n");
      write("tracked.ts");
      write("ignored.ts");
      write("untracked.md");
      mkdirp("build");
      write("build/generated.ts");

      const out = await ashlrGlob({ pattern: "**/*.ts", cwd: dir });
      expect(out).toContain("tracked.ts");
      expect(out).not.toContain("ignored.ts");
      expect(out).not.toContain("build/");
      expect(out).not.toContain(".git/");

      const all = await ashlrGlob({ pattern: "**/*", cwd: dir });
      expect(all).not.toContain("ignored.ts");
      expect(all).not.toContain("build/generated.ts");
      expect(all).toContain("untracked.md");
    });

    test("a pattern matching only gitignored files reports 0 matches", async () => {
      git(["init", "-q"]);
      write(".gitignore", "*.log\n");
      write("a.log");
      const out = await ashlrGlob({ pattern: "*.log", cwd: dir });
      expect(footer(out)).toContain("0 matches");
    });
  });

  describe("walk excludes outside a git repo", () => {
    test("dependency and build dirs are never walked", async () => {
      write("app.ts");
      for (const excluded of ["node_modules", "dist", "build", ".git", ".next", ".cache", ".turbo", "__pycache__", ".venv"]) {
        mkdirp(excluded);
        write(`${excluded}/junk.ts`);
      }
      const out = await ashlrGlob({ pattern: "**/*.ts", cwd: dir });
      expect(out).toContain("app.ts");
      for (const excluded of ["node_modules", "dist", "build", ".git", ".next", ".cache", ".turbo", "__pycache__", ".venv"]) {
        expect(out).not.toContain(`${excluded}/`);
      }
      expect(footer(out)).toContain("1 matches");
    });
  });

  describe("cwd clamp", () => {
    test("a cwd outside every allowed root is refused, not searched", async () => {
      const out = await ashlrGlob({ pattern: "**/*", cwd: "/etc" });
      expect(out).toMatch(/refused path outside working directory/i);
    });
  });

  describe("registry contract", () => {
    test("registered handler returns a single text ToolResult", async () => {
      write("a.ts");
      const tool = getTool("ashlr__glob");
      expect(tool).toBeTruthy();
      const result: ToolResult = await tool!.handler({ pattern: "*.ts", cwd: dir }, { env: {} });
      expect(result.isError).toBeFalsy();
      expect(result.content).toHaveLength(1);
      expect(result.content[0]!.type).toBe("text");
      expect(result.content[0]!.text).toContain("a.ts");
    });
  });
});
