/**
 * Actionable error contracts for ashlr__http, ashlr__webfetch, ashlr__sql,
 * ashlr__notebook_edit, ashlr__write, ashlr__diff_semantic, and the genome
 * tools. Every caller mistake renders as `<tool>: <what> / why / fix`, never
 * leaks a stack trace, never leaks URL/DB credentials, and is classified as
 * expected (`tool_error`) so it does not write a crash dump.
 */
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { spawn, spawnSync } from "bun";
import { Database } from "bun:sqlite";
import { existsSync, realpathSync } from "fs";
import { mkdir, mkdtemp, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join, resolve } from "path";

import { describeToolFailure, getTool } from "../servers/_tool-base";
import { safeFetch, safeUrlLabel, wrapFetchError } from "../servers/_http-helpers";
import { doFetch } from "../servers/http-server";
import { doWebFetch } from "../servers/webfetch-server-handlers";
import { ashlrSql, callSqlTool, classifySqlError, parseSqlArgs } from "../servers/sql-server";
import { ashlrNotebookEdit } from "../servers/notebook-edit-server";
import "../servers/notebook-edit-server-handlers";
import "../servers/write-server-handlers";
import { ashlrDiffSemantic } from "../servers/diff-semantic-server";
import { handleConsolidate, handlePropose, handleStatus } from "../servers/genome-server";
import "../servers/genome-server-handlers";
import { readReplies } from "./_rpc-replies";

const ROOT = resolve(import.meta.dir, "..");
const STACK_FRAME = /\n\s+at .*:\d+:\d+\)?/;

function assertActionable(text: string, tool: string, fixContains: string) {
  expect(text).toStartWith(`${tool}: `);
  expect(text).toContain("\n  why: ");
  expect(text).toContain("\n  fix: ");
  expect(text.slice(text.indexOf("\n  fix: "))).toContain(fixContains);
  expect(text).not.toContain("handler crashed");
  expect(text).not.toMatch(STACK_FRAME);
}

function shown(tool: string, err: unknown, fixContains: string): string {
  const { text, expected } = describeToolFailure(tool, err);
  expect(expected).toBe(true);
  assertActionable(text, tool, fixContains);
  return text;
}

async function rejected(tool: string, call: Promise<unknown>, fixContains: string): Promise<string> {
  try {
    await call;
  } catch (err) {
    return shown(tool, err, fixContains);
  }
  throw new Error(`expected ${tool} call to reject`);
}

describe("ashlr__http and ashlr__webfetch actionable errors", () => {
  const savedAllow = process.env.ASHLR_HTTP_ALLOW_PRIVATE;
  afterEach(() => {
    if (savedAllow === undefined) delete process.env.ASHLR_HTTP_ALLOW_PRIVATE;
    else process.env.ASHLR_HTTP_ALLOW_PRIVATE = savedAllow;
  });

  test("empty url names the required argument", async () => {
    const text = await rejected("ashlr__http", doFetch({ url: "" }), '{"url": "https://example.com"}');
    expect(text).toContain("'url' is required");
  });

  test("malformed url suggests full http/https scheme and redacts credentials", async () => {
    const text = await rejected(
      "ashlr__http",
      doFetch({ url: "not a url" }),
      '{"url": "https://example.com"}',
    );
    expect(text).toContain("invalid URL: not a url");
    const withCreds = ["https://", "alice", ":", "fixture-pw", "@example.com/path?token=xyz"].join("");
    expect(safeUrlLabel(withCreds)).toBe("https://example.com/path");
  });

  test("unsupported scheme suggests http/https or ashlr__read", async () => {
    const text = await rejected("ashlr__http", doFetch({ url: "file:///etc/passwd" }), "ashlr__read");
    expect(text).toContain("unsupported scheme: file:");
  });

  test("private host refusal names ASHLR_HTTP_ALLOW_PRIVATE=1", async () => {
    delete process.env.ASHLR_HTTP_ALLOW_PRIVATE;
    const text = await rejected("ashlr__http", doFetch({ url: "http://127.0.0.1:8080/health" }), "ASHLR_HTTP_ALLOW_PRIVATE=1");
    expect(text).toContain("refusing private host 127.0.0.1");
  });

  test("redirect to private host names the hop and curl inspection command", async () => {
    delete process.env.ASHLR_HTTP_ALLOW_PRIVATE;
    const fetchSpy = spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(null, { status: 302, headers: { location: "http://169.254.169.254/latest" } }),
    );
    try {
      const text = await rejected("ashlr__webfetch", doWebFetch({ url: "https://public.invalid/go" }), "curl -sS -I");
      expect(text).toContain("refusing redirect to private host 169.254.169.254 (hop 1)");
      expect(text).toContain("ASHLR_HTTP_ALLOW_PRIVATE=1");
    } finally {
      fetchSpy.mockRestore();
    }
  });

  test("cross-origin redirect on write method tells caller to target the final URL directly", async () => {
    const fetchSpy = spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(null, { status: 307, headers: { location: "https://other.invalid/submit?k=secret" } }),
    );
    try {
      const text = await rejected(
        "ashlr__http",
        doFetch({ url: "https://first.invalid/submit", method: "POST", body: "x" }),
        "https://other.invalid/submit",
      );
      expect(text).toContain("refusing cross-origin redirect for POST");
      expect(text).not.toContain("secret");
    } finally {
      fetchSpy.mockRestore();
    }
  });

  test("too many redirects gives curl redirect-trace command", async () => {
    const fetchSpy = spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(null, { status: 302, headers: { location: "https://loop.invalid/next" } }),
    );
    try {
      const text = await rejected("ashlr__http", safeFetch("https://loop.invalid/start", { maxRedirects: 2 }), "curl -sS -I -L");
      expect(text).toContain("too many redirects (> 2)");
    } finally {
      fetchSpy.mockRestore();
    }
  });

  test("invalid redirect location gives curl header-inspection command", async () => {
    const fetchSpy = spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(null, { status: 302, headers: { location: "http://[bad-ipv6" } }),
    );
    try {
      const text = await rejected("ashlr__http", safeFetch("https://example.invalid/go"), "curl -sS -I");
      expect(text).toContain("invalid redirect location:");
    } finally {
      fetchSpy.mockRestore();
    }
  });

  test("invalid mode lists the accepted modes", async () => {
    const text = await rejected(
      "ashlr__http",
      doFetch({ url: "https://example.com", mode: "xml" as never }),
      'mode: "readable", "json", "raw", or "headers"',
    );
    expect(text).toContain("invalid mode 'xml'");
  });

  test("timeout and network errors hide stacks and strip query tokens", () => {
    const timedOut = shown(
      "ashlr__http",
      wrapFetchError("https://api.invalid/slow?api_key=leakme", new Error("AbortError"), {
        timedOut: true,
        timeoutMs: 5000,
        tool: "ashlr__http",
      }),
      '"timeoutMs": 30000',
    );
    expect(timedOut).toContain("timed out after 5000 ms");
    expect(timedOut).not.toContain("leakme");

    const wfTimeout = shown(
      "ashlr__webfetch",
      wrapFetchError("https://docs.invalid/page", new Error("AbortError"), {
        timedOut: true,
        timeoutMs: 20_000,
        tool: "ashlr__webfetch",
      }),
      "curl -sS -I",
    );
    expect(wfTimeout).toContain("timed out after 20000 ms");

    const net = shown(
      "ashlr__webfetch",
      wrapFetchError("https://down.invalid/doc?token=abc", new Error("Unable to connect\nsecond line"), {
        timedOut: false,
        timeoutMs: 20_000,
        tool: "ashlr__webfetch",
      }),
      'curl -sS -I "https://down.invalid/doc"',
    );
    expect(net).toContain("fetch failed: Unable to connect");
    expect(net).not.toContain("second line");
    expect(net).not.toContain("token=abc");
  });
});

describe("ashlr__sql actionable errors", () => {
  test("argument validation errors are actionable without double prefix", async () => {
    const nonObj = shown("ashlr__sql", (() => { try { parseSqlArgs("bad"); } catch (e) { return e; } })(), '{"query": "SELECT 1"}');
    expect(nonObj).toContain("arguments must be an object");
    expect(nonObj).not.toContain("ashlr__sql error:");

    const badLimit = await callSqlTool({ limit: "10" });
    expect(badLimit.isError).toBe(true);
    assertActionable(badLimit.content[0]!.text, "ashlr__sql", '"limit": 50');

    const missingQuery = await callSqlTool({});
    expect(missingQuery.isError).toBe(true);
    assertActionable(missingQuery.content[0]!.text, "ashlr__sql", '{"schema": true}');
  });

  test("no connection and unsupported driver explain exact fix without leaking secrets", async () => {
    const emptyDir = await mkdtemp(join(tmpdir(), "ashlr-sql-empty-"));
    const prevCwd = process.cwd();
    const prevDb = process.env.DATABASE_URL;
    try {
      process.chdir(emptyDir);
      delete process.env.DATABASE_URL;
      const noConn = await rejected("ashlr__sql", ashlrSql({ query: "SELECT 1" }), "DATABASE_URL");
      expect(noConn).toContain("no database connection found");
    } finally {
      process.chdir(prevCwd);
      if (prevDb === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = prevDb;
      await rm(emptyDir, { recursive: true, force: true });
    }

    const mysqlUrl = ["mysql://", "user", ":", "fixture-pw", "@db.local/app"].join("");
    const mysql = await rejected(
      "ashlr__sql",
      ashlrSql({ connection: mysqlUrl, query: "SELECT 1" }),
      "ashlr__bash",
    );
    expect(mysql).toContain("mysql is not supported");
    expect(mysql).not.toContain("fixture-pw");
  });

  test("classifySqlError covers missing table, syntax, connect, auth, locked, and masks secrets", () => {
    const sqliteConn = { kind: "sqlite" as const, raw: "/tmp/app.db", display: "sqlite:///tmp/app.db" };
    const rawPgUrl = ["postgres://", "alice", ":", "fixture-pw", "@db.local:5432/prod"].join("");
    const maskedPgUrl = ["postgres://", "alice", ":", "***", "@db.local:5432/prod"].join("");
    const pgConn = {
      kind: "postgres" as const,
      raw: rawPgUrl,
      display: maskedPgUrl,
    };

    const missingTable = shown("ashlr__sql", classifySqlError(sqliteConn, new Error("no such table: orders")), '"schema": true');
    expect(missingTable).toContain("no such table: orders");

    const syntax = shown("ashlr__sql", classifySqlError(sqliteConn, new Error('near "SELEKT": syntax error')), '"schema": true');
    expect(syntax).toContain("SQLite rejected the SQL syntax");

    const connRefused = shown(
      "ashlr__sql",
      classifySqlError(pgConn, new Error(`connect ECONNREFUSED ${rawPgUrl}\nextra`)),
      'psql "$DATABASE_URL"',
    );
    expect(connRefused).toContain(`could not connect to ${maskedPgUrl}`);
    expect(connRefused).not.toContain("fixture-pw");
    expect(connRefused).not.toContain("extra");

    const auth = shown("ashlr__sql", classifySqlError(pgConn, new Error("password authentication failed for user alice")), 'psql "$DATABASE_URL"');
    expect(auth).toContain("authentication or database error");

    const locked = shown("ashlr__sql", classifySqlError(sqliteConn, new Error("SQLITE_BUSY: database is locked")), 'ls -ld "/tmp/app.db"');
    expect(locked).toContain("SQLITE_BUSY");
  });

  test("SQLite missing table surfaces actionable schema fix end to end", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ashlr-sql-live-"));
    try {
      const dbPath = join(dir, "app.db");
      new Database(dbPath).close();
      const res = await callSqlTool({ connection: dbPath, query: "SELECT * FROM ghosts" });
      expect(res.isError).toBe(true);
      assertActionable(res.content[0]!.text, "ashlr__sql", '"schema": true');
      expect(res.content[0]!.text).toContain("no such table: ghosts");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("ashlr__notebook_edit and ashlr__write actionable errors", () => {
  let dir: string;
  const origCwd = process.cwd();

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "ashlr-nb-write-err-"));
    process.chdir(dir);
  });

  afterEach(async () => {
    process.chdir(origCwd);
    await rm(dir, { recursive: true, force: true });
  });

  test("notebook_edit argument, JSON, missing cells, out-of-range, and ENOENT errors are actionable", async () => {
    await rejected("ashlr__notebook_edit", ashlrNotebookEdit({ notebookPath: "", cellIndex: 0, newSource: "x" }), '"notebookPath"');
    await rejected("ashlr__notebook_edit", ashlrNotebookEdit({ notebookPath: "a.ipynb", cellIndex: 1.5, newSource: "x" }), '"cellIndex": 0');
    await rejected("ashlr__notebook_edit", ashlrNotebookEdit({ notebookPath: "a.ipynb", cellIndex: 0, newSource: 123 as never }), '"newSource"');
    await rejected(
      "ashlr__notebook_edit",
      ashlrNotebookEdit({ notebookPath: "a.ipynb", cellIndex: 0, newSource: "x", cellType: "raw" as never }),
      'cellType: "code" or "markdown"',
    );

    const badJson = join(dir, "bad.ipynb");
    await writeFile(badJson, "{oops");
    const parseErr = await rejected(
      "ashlr__notebook_edit",
      ashlrNotebookEdit({ notebookPath: badJson, cellIndex: 0, newSource: "x" }),
      "python3 -m json.tool",
    );
    expect(parseErr).toContain("failed to parse notebook JSON");

    const noCells = join(dir, "nocells.ipynb");
    await writeFile(noCells, JSON.stringify({ nbformat: 4 }));
    const cellsErr = await rejected(
      "ashlr__notebook_edit",
      ashlrNotebookEdit({ notebookPath: noCells, cellIndex: 0, newSource: "x" }),
      "ashlr__read",
    );
    expect(cellsErr).toContain("notebook has no 'cells' array");

    const emptyNb = join(dir, "empty.ipynb");
    await writeFile(emptyNb, JSON.stringify({ cells: [] }));
    const emptyRange = await rejected(
      "ashlr__notebook_edit",
      ashlrNotebookEdit({ notebookPath: emptyNb, cellIndex: 0, newSource: "x" }),
      "ashlr__read",
    );
    expect(emptyRange).toContain("notebook has 0 cells");

    const oneCell = join(dir, "one.ipynb");
    await writeFile(oneCell, JSON.stringify({ cells: [{ cell_type: "code", source: "a = 1" }] }));
    const outOfRange = await rejected(
      "ashlr__notebook_edit",
      ashlrNotebookEdit({ notebookPath: oneCell, cellIndex: 4, newSource: "x" }),
      "between 0 and 0",
    );
    expect(outOfRange).toContain("cellIndex 4 out of range");

    // Missing file via registered handler renders ENOENT via describeToolFailure, not raw error text.
    const handler = getTool("ashlr__notebook_edit")!.handler;
    const missing = await handler({ notebookPath: join(dir, "missing.ipynb"), cellIndex: 0, newSource: "x" }, { env: process.env });
    expect(missing.isError).toBe(true);
    assertActionable(missing.content[0]!.text, "ashlr__notebook_edit", "ashlr__ls");
  });

  test("write handler missing filePath and non-string content are actionable", async () => {
    const handler = getTool("ashlr__write")!.handler;
    const noPath = await handler({ content: "hi" }, { env: process.env });
    expect(noPath.isError).toBe(true);
    assertActionable(noPath.content[0]!.text, "ashlr__write", '"filePath"');

    const noContent = await handler({ filePath: "out.txt" }, { env: process.env });
    expect(noContent.isError).toBe(true);
    assertActionable(noContent.content[0]!.text, "ashlr__write", '"content"');
  });
});

describe("ashlr__diff_semantic actionable errors", () => {
  // cwd is clamped to allow-listed roots (canonical paths); allow the temp
  // dir the fixtures live in and build paths from its canonical form.
  const savedAllowPaths = process.env.ASHLR_ALLOW_PROJECT_PATHS;
  const tmpRoot = realpathSync(tmpdir());
  beforeEach(() => { process.env.ASHLR_ALLOW_PROJECT_PATHS = tmpRoot; });
  afterEach(() => {
    if (savedAllowPaths === undefined) delete process.env.ASHLR_ALLOW_PROJECT_PATHS;
    else process.env.ASHLR_ALLOW_PROJECT_PATHS = savedAllowPaths;
  });

  test("missing cwd, non-git dir, and invalid git range all give exact commands", async () => {
    const missing = join(tmpRoot, "ashlr-diff-sem-nope-" + Date.now());
    const missingText = await rejected("ashlr__diff_semantic", ashlrDiffSemantic({ cwd: missing }), "ashlr__ls");
    expect(missingText).toContain(`cwd does not exist: ${missing}`);

    const bare = await mkdtemp(join(tmpRoot, "ashlr-diff-sem-nongit-"));
    try {
      const nonGit = await rejected("ashlr__diff_semantic", ashlrDiffSemantic({ cwd: bare }), "git -C");
      expect(nonGit).toContain(`not a git repository: ${bare}`);

      // Initialize a repo, then ask for an unknown revision range.
      for (const args of [
        ["init", "-q", "-b", "main"],
        ["config", "user.email", "t@t"],
        ["config", "user.name", "t"],
        ["config", "commit.gpgsign", "false"],
      ]) {
        spawnSync({ cmd: ["git", ...args], cwd: bare, stdout: "pipe", stderr: "pipe" });
      }
      await writeFile(join(bare, "a.ts"), "export const x = 1;\n");
      spawnSync({ cmd: ["git", "add", "."], cwd: bare, stdout: "pipe", stderr: "pipe" });
      spawnSync({ cmd: ["git", "commit", "-q", "-m", "init"], cwd: bare, stdout: "pipe", stderr: "pipe" });

      const badRange = await rejected(
        "ashlr__diff_semantic",
        ashlrDiffSemantic({ cwd: bare, range: "no-such-ref..HEAD" }),
        "log --oneline -n 5",
      );
      expect(badRange).toContain("git diff failed:");
    } finally {
      await rm(bare, { recursive: true, force: true });
    }
  });
});

describe("ashlr__genome_* actionable errors", () => {
  test("missing genome, missing fields, and bad operation give exact fixes and set isError on MCP handler", async () => {
    const empty = await mkdtemp(join(tmpdir(), "ashlr-genome-err-"));
    try {
      assertActionable(
        await handlePropose({ section: "k.md", content: "c", rationale: "r", cwd: empty }),
        "ashlr__genome_propose",
        "/ashlr-genome-init",
      );
      assertActionable(
        await handleConsolidate({ cwd: empty }),
        "ashlr__genome_consolidate",
        "/ashlr-genome-init",
      );
      const statusText = await handleStatus({ cwd: empty });
      expect(statusText).toContain("no genome found");
      expect(statusText).toContain("/ashlr-genome-init");

      // MCP handler marks error text as isError: true.
      const proposeTool = getTool("ashlr__genome_propose")!;
      const res = await proposeTool.handler({ section: "k.md", content: "c", rationale: "r", cwd: empty }, { env: process.env });
      expect(res.isError).toBe(true);
      assertActionable(res.content[0]!.text, "ashlr__genome_propose", "/ashlr-genome-init");

      // Create .ashlrcode/genome marker so validation paths execute.
      await mkdir(join(empty, ".ashlrcode", "genome"), { recursive: true });
      await writeFile(join(empty, ".ashlrcode", "genome", "manifest.json"), "{}");

      assertActionable(
        await handlePropose({ section: "", content: "c", rationale: "r", cwd: empty }),
        "ashlr__genome_propose",
        '"section"',
      );
      assertActionable(
        await handlePropose({ section: "k.md", content: "", rationale: "r", cwd: empty }),
        "ashlr__genome_propose",
        '"content"',
      );
      assertActionable(
        await handlePropose({ section: "k.md", content: "c", rationale: "", cwd: empty }),
        "ashlr__genome_propose",
        '"rationale"',
      );
      assertActionable(
        await handlePropose({ section: "k.md", content: "c", rationale: "r", operation: "drop" as never, cwd: empty }),
        "ashlr__genome_propose",
        'operation: "append", "update", or "create"',
      );
    } finally {
      await rm(empty, { recursive: true, force: true });
    }
  });
});

describe("router handles these caller mistakes without writing crash dumps", () => {
  test("http, sql, and diff_semantic errors return actionable text and create no crash files", async () => {
    const home = await mkdtemp(join(tmpdir(), "ashlr-more-err-home-"));
    const project = await mkdtemp(join(tmpdir(), "ashlr-more-err-proj-"));
    await mkdir(join(home, ".ashlr"), { recursive: true });
    const reqs = [
      { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t", version: "1" } } },
      { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "ashlr__http", arguments: { url: "file:///etc/passwd" } } },
      { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "ashlr__sql", arguments: { query: "SELECT 1" } } },
      { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "ashlr__diff_semantic", arguments: { cwd: project } } },
    ];
    try {
      const env: Record<string, string | undefined> = {
        ...process.env,
        HOME: home,
        USERPROFILE: home,
        ASHLR_LAUNCH_CWD: project,
        ASHLR_STATS_SYNC: "1",
        ASHLR_SESSION_LOG: "0",
        ASHLR_MCP_HOST: "generic",
        ASHLR_CONTEXT_DB_DISABLE: "1",
      };
      delete env.DATABASE_URL;
      delete env.CLAUDE_PROJECT_DIR;
      const proc = spawn({
        cmd: ["bun", "run", join(ROOT, "servers", "_router.ts")],
        cwd: project,
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
        env,
      });
      proc.stdin.write(reqs.map((r) => JSON.stringify(r)).join("\n") + "\n");
      proc.stdin.flush();
      const replies = await readReplies(proc, reqs.length);
      const byId = new Map(replies.map((m) => [m.id, m.result]));

      expect(byId.get(2).isError).toBe(true);
      assertActionable(byId.get(2).content[0].text, "ashlr__http", "ashlr__read");

      expect(byId.get(3).isError).toBe(true);
      assertActionable(byId.get(3).content[0].text, "ashlr__sql", "DATABASE_URL");

      expect(byId.get(4).isError).toBe(true);
      assertActionable(byId.get(4).content[0].text, "ashlr__diff_semantic", "git -C");

      expect(existsSync(join(home, ".ashlr", "crashes"))).toBe(false);
    } finally {
      await rm(home, { recursive: true, force: true });
      await rm(project, { recursive: true, force: true });
    }
  }, 30_000);
});
