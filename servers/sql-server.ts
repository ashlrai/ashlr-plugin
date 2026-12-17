#!/usr/bin/env bun
/**
 * ashlr-sql MCP server.
 *
 * Exposes a single tool, `ashlr__sql`, that runs SQL against SQLite or
 * Postgres and returns a compact, token-dense text result. Designed to
 * collapse the typical "shell out to psql / sqlite3 + reparse stdout" loop
 * into one tool call.
 *
 * Drivers:
 *   - SQLite: bun:sqlite (built-in)
 *   - Postgres: porsager/postgres
 *   - MySQL/mssql: explicitly unsupported in v0.2 — clear error.
 */

import type postgres from "postgres";
import { Database } from "bun:sqlite";
import { readdirSync, statSync } from "fs";
import { isAbsolute, join, resolve } from "path";
import { summarizeIfLarge, PROMPTS, confidenceBadge, confidenceTier } from "./_summarize";
import { recordSaving as recordSavingCore } from "./_stats";
import { logEvent } from "./_events";
import { isPlainObject } from "./_json-file";
import { describeToolFailure, type ToolResult } from "./_tool-base";
import { CliError, exitWithError } from "../scripts/lib/cli-errors";

type SqlRow = Record<string, unknown>;
type PostgresFactory = (url: string, options?: postgres.Options<{}>) => postgres.Sql<{}>;

function readStringField(row: SqlRow, key: string): string {
  const value = row[key];
  return typeof value === "string" ? value : "";
}

function readNumberField(row: SqlRow, key: string): number | undefined {
  const value = row[key];
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "bigint") return Number(value);
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

export function extractRows(
  rawRows: readonly unknown[],
  fallbackCols?: readonly string[],
): { cols: string[]; rows: unknown[][] } {
  const records = rawRows.filter(isPlainObject);
  const first = records[0];
  if (first) {
    const cols = Object.keys(first);
    const rows = records.map((r) => cols.map((c) => r[c]));
    return { cols, rows };
  }
  return { cols: fallbackCols ? [...fallbackCols] : [], rows: [] };
}

function isPostgresFactory(value: unknown): value is PostgresFactory {
  return typeof value === "function";
}

export function resolvePostgresFactory(mod: unknown): PostgresFactory | null {
  if (isPlainObject(mod) && isPostgresFactory(mod.default)) return mod.default;
  if (isPostgresFactory(mod)) return mod;
  return null;
}

async function recordSaving(rawChars: number, compactChars: number): Promise<void> {
  await recordSavingCore(rawChars, compactChars, "ashlr__sql");
}

// ---------------------------------------------------------------------------
// Connection auto-detection
// ---------------------------------------------------------------------------

type Kind = "sqlite" | "postgres" | "mysql" | "mssql";

interface Conn {
  kind: Kind;
  /** Original spec (URL or path) — never logged verbatim if it has a password. */
  raw: string;
  /** Header-safe label with the password redacted. */
  display: string;
}

function classify(spec: string): Conn {
  const s = spec.trim();
  if (/^postgres(ql)?:\/\//i.test(s)) return { kind: "postgres", raw: s, display: redactUrl(s) };
  if (/^mysql:\/\//i.test(s)) return { kind: "mysql", raw: s, display: redactUrl(s) };
  if (/^(mssql|sqlserver):\/\//i.test(s)) return { kind: "mssql", raw: s, display: redactUrl(s) };
  if (/^sqlite:\/\//i.test(s)) {
    const path = s.replace(/^sqlite:\/\//i, "");
    return { kind: "sqlite", raw: path, display: `sqlite://${path}` };
  }
  // Treat as a filesystem path (relative or absolute, ":memory:" too).
  return { kind: "sqlite", raw: s, display: `sqlite://${s}` };
}

function redactUrl(url: string): string {
  // Replace the password component (between `:` and `@` after the scheme) with `***`.
  return url.replace(/^([a-z]+:\/\/[^:/@]+):[^@/]*@/i, "$1:***@");
}

function redactMessageSecrets(msg: string, conn: Conn): string {
  let clean = msg.replace(/([a-z]+:\/\/[^:/@\s]+):[^@/\s]*@/gi, "$1:***@");
  if (conn.raw !== conn.display && conn.raw.length > 0) {
    clean = clean.replaceAll(conn.raw, conn.display);
  }
  return clean;
}

/** Turn a SQLite or Postgres driver error into an actionable what/why/fix CliError. */
export function classifySqlError(conn: { kind: Kind; raw: string; display: string }, err: unknown): CliError {
  if (err instanceof CliError) return err;
  const rawMsg = err instanceof Error ? err.message : String(err);
  const firstLine = (redactMessageSecrets(rawMsg, conn).split("\n")[0] ?? "").slice(0, 240) || "query failed";
  const engine = conn.kind === "postgres" ? "Postgres" : "SQLite";
  const schemaCall =
    conn.kind === "sqlite"
      ? `ashlr__sql {"schema": true, "connection": ${JSON.stringify(conn.raw)}}`
      : 'ashlr__sql {"schema": true}';

  if (/no such (table|column)|relation .* does not exist|column .* does not exist/i.test(firstLine)) {
    return new CliError({
      what: firstLine,
      why: `the table or column named in the query does not exist in ${conn.display}`,
      fix: `list tables and columns with ${schemaCall}`,
    });
  }
  if (/syntax error|incomplete input/i.test(firstLine)) {
    return new CliError({
      what: firstLine,
      why: `${engine} rejected the SQL syntax`,
      fix: `fix the SQL syntax (quote reserved identifiers with double quotes) or inspect the schema with ${schemaCall}`,
    });
  }
  if (/ECONNREFUSED|ENOTFOUND|EHOSTUNREACH|ETIMEDOUT|connection refused|connect E/i.test(firstLine)) {
    return new CliError({
      what: `could not connect to ${conn.display}: ${firstLine}`,
      why: "the database server refused the connection or the host/port could not be reached",
      fix: 'check that the database is running and test with: psql "$DATABASE_URL" -c "SELECT 1"   (or check connection / DATABASE_URL)',
    });
  }
  if (/password authentication failed|role .* does not exist|database .* does not exist|28P01|28000/i.test(firstLine)) {
    return new CliError({
      what: `authentication or database error on ${conn.display}: ${firstLine}`,
      why: "Postgres rejected the username, password, or database name",
      fix: 'check the credentials in DATABASE_URL (or connection) and verify with: psql "$DATABASE_URL" -c "SELECT 1"',
    });
  }
  if (/SQLITE_BUSY|SQLITE_READONLY|SQLITE_CANTOPEN|database is locked|readonly database|unable to open database/i.test(firstLine)) {
    return new CliError({
      what: firstLine,
      why: `SQLite could not open or write ${conn.display} (missing parent folder, locked by another process, or read-only permissions)`,
      fix: `check the file and folder permissions with: ls -ld "${conn.raw}"   and ensure no other process holds a write lock`,
    });
  }
  return new CliError({
    what: firstLine,
    why: `${engine} returned an error while running the query against ${conn.display}`,
    fix: `inspect tables with ${schemaCall} or verify the query and connection`,
  });
}

function autoDetectConnection(cwd: string): Conn | null {
  const env = process.env.DATABASE_URL;
  if (env && env.length > 0) return classify(env);

  // Look for *.db / *.sqlite / *.sqlite3 in cwd (non-recursive — explicit > magic).
  try {
    const entries = readdirSync(cwd).filter((f) => /\.(db|sqlite3?|s3db)$/i.test(f));
    if (entries.length > 0) {
      // If there's exactly one, take it. If multiple, prefer one named like the
      // dir; otherwise pick the most-recently-modified — deterministic on a
      // given filesystem and matches what a human would do.
      let pick = entries[0];
      if (entries.length > 1) {
        const sorted = entries
          .map((f) => ({ f, m: statSync(join(cwd, f)).mtimeMs }))
          .sort((a, b) => b.m - a.m);
        if (sorted[0]) pick = sorted[0].f;
      }
      if (pick) return classify(join(cwd, pick));
    }
  } catch {
    // unreadable cwd — fall through
  }
  return null;
}

// ---------------------------------------------------------------------------
// Compact output formatter
// ---------------------------------------------------------------------------

interface QueryResult {
  cols: string[];
  rows: unknown[][];
  totalRows: number;
}

function fmtCell(v: unknown): string {
  if (v === null || v === undefined) return "NULL";
  if (v instanceof Date) return v.toISOString();
  if (typeof v === "string") return v;
  if (typeof v === "object") {
    try {
      return JSON.stringify(v);
    } catch {
      return String(v);
    }
  }
  return String(v);
}

function renderTable(cols: string[], rows: unknown[][]): string {
  if (cols.length === 0) return "";
  const widths = cols.map((c, i) => {
    let w = c.length;
    for (const r of rows) {
      const cell = fmtCell(r[i]);
      if (cell.length > w) w = cell.length;
    }
    return Math.min(w, 60); // cap column width for readability
  });
  const pad = (s: string, w: number) => (s.length > w ? s.slice(0, w - 1) + "…" : s.padEnd(w));
  const header = "  " + cols.map((c, i) => pad(c, widths[i] ?? c.length)).join(" | ");
  const sep = "  " + widths.map((w) => "─".repeat(w)).join("─┼─");
  const body = rows
    .map((r) => "  " + cols.map((_, i) => pad(fmtCell(r[i]), widths[i] ?? 0)).join(" | "))
    .join("\n");
  return [header, sep, body].join("\n");
}

function csvBaselineBytes(cols: string[], rows: unknown[][]): number {
  // Realistic CSV baseline: header + each row joined by commas + newlines.
  let bytes = cols.join(",").length + 1;
  for (const r of rows) {
    let line = 0;
    for (let i = 0; i < cols.length; i++) {
      const cell = fmtCell(r[i]);
      // Quote if contains comma/quote/newline (csv standard adds 2 chars + escapes).
      if (/[,"\n]/.test(cell)) line += cell.length + 2 + (cell.match(/"/g)?.length ?? 0);
      else line += cell.length;
      if (i < cols.length - 1) line += 1;
    }
    bytes += line + 1;
  }
  return bytes;
}

function formatResult(
  conn: Conn,
  result: QueryResult,
  elapsedSec: number,
  limit: number,
): { text: string; baselineBytes: number } {
  const { cols, rows, totalRows } = result;
  const shown = rows.slice(0, limit);
  const elided = totalRows - shown.length;

  const header = `${conn.display} · ${elapsedSec.toFixed(3)}s · ${totalRows} row${totalRows === 1 ? "" : "s"} × ${cols.length} col${cols.length === 1 ? "" : "s"}`;
  const body = cols.length === 0 ? "  (no columns)" : renderTable(cols, shown);
  const footer =
    elided > 0
      ? `  [${totalRows} rows total · ${elided} elided; set limit:N to see more]`
      : totalRows === 0
        ? "  (no rows)"
        : "";

  const text = [header, "", body, footer].filter(Boolean).join("\n");
  // Baseline = full result set as CSV (the "naive dump" the agent would otherwise pull).
  const baselineBytes = csvBaselineBytes(cols, rows);
  return { text, baselineBytes };
}

// ---------------------------------------------------------------------------
// SQLite driver
// ---------------------------------------------------------------------------

function runSqlite(spec: string, query: string, opts: { explain?: boolean; schema?: boolean }): {
  result: QueryResult;
  elapsedSec: number;
} {
  // Normalize relative paths; ":memory:" passes through unchanged.
  const path = spec === ":memory:" || isAbsolute(spec) ? spec : resolve(spec);
  // create:true so DDL on a fresh path works; readwrite is the default behavior we want.
  const db = new Database(path, { create: true, readwrite: true });
  try {
    if (opts.schema) {
      const tablesStmt = db.prepare(
        "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
      );
      let rawTables: unknown[];
      try {
        rawTables = tablesStmt.all();
      } finally {
        tablesStmt.finalize();
      }
      const cols = ["table", "columns", "rows"];
      const rows: unknown[][] = [];
      for (const t of rawTables.filter(isPlainObject)) {
        const tableName = readStringField(t, "name");
        if (!tableName) continue;
        const ident = quoteIdent(tableName);
        const infoStmt = db.prepare(`PRAGMA table_info(${ident})`);
        let infoRows: unknown[];
        try {
          infoRows = infoStmt.all();
        } finally {
          infoStmt.finalize();
        }
        const info = infoRows.filter(isPlainObject);
        const colDesc = info
          .map((c) => `${readStringField(c, "name")}:${readStringField(c, "type") || "ANY"}`)
          .join(", ");
        const countStmt = db.prepare(`SELECT COUNT(*) AS c FROM ${ident}`);
        let countRow: unknown;
        try {
          countRow = countStmt.get();
        } finally {
          countStmt.finalize();
        }
        const count = (isPlainObject(countRow) ? readNumberField(countRow, "c") : undefined) ?? 0;
        rows.push([tableName, colDesc, count]);
      }
      return { result: { cols, rows, totalRows: rows.length }, elapsedSec: 0 };
    }

    const sql = opts.explain ? `EXPLAIN QUERY PLAN ${query}` : query;
    const t0 = performance.now();

    // Classify by leading keyword: row-returning vs side-effect. EXPLAIN QUERY
    // PLAN always returns rows. Multiple statements (separated by `;`) are
    // routed through .run() via db.run() so all are executed.
    const head = query.replace(/^\s*(\/\*[\s\S]*?\*\/|--[^\n]*\n)*\s*/, "").slice(0, 16).toUpperCase();
    const returnsRows =
      opts.explain ||
      head.startsWith("SELECT") ||
      head.startsWith("WITH") ||
      head.startsWith("VALUES") ||
      head.startsWith("PRAGMA") ||
      head.startsWith("EXPLAIN");

    let cols: string[] = [];
    let rows: unknown[][] = [];

    if (returnsRows) {
      const stmt = db.prepare(sql);
      try {
        const extracted = extractRows(stmt.all(), stmt.columnNames);
        cols = extracted.cols;
        rows = extracted.rows;
      } finally {
        stmt.finalize();
      }
    } else {
      // db.run handles multi-statement scripts; .changes reflects the last stmt.
      const info = db.run(sql);
      cols = ["changes", "lastInsertRowid"];
      rows = [[info.changes, Number(info.lastInsertRowid)]];
    }
    const elapsedSec = (performance.now() - t0) / 1000;
    return { result: { cols, rows, totalRows: rows.length }, elapsedSec };
  } finally {
    db.close();
  }
}

// ---------------------------------------------------------------------------
// Postgres driver
// ---------------------------------------------------------------------------

async function loadPostgresDriver(): Promise<PostgresFactory> {
  try {
    const mod: unknown = await import("postgres");
    const factory = resolvePostgresFactory(mod);
    if (!factory) {
      throw new Error("missing postgres export");
    }
    return factory;
  } catch {
    throw new CliError({
      what: "Postgres driver not installed",
      why: "the optional 'postgres' package could not be loaded from this plugin install",
      fix: "install it in the plugin directory with: bun add postgres   (or reinstall: npm install -g ashlr-plugin@latest)",
    });
  }
}

async function runPostgres(
  spec: string,
  query: string,
  opts: { explain?: boolean; schema?: boolean },
): Promise<{ result: QueryResult; elapsedSec: number }> {
  // Lazy-import so the module load doesn't fail if the dep is missing in some
  // installs; the explicit message is friendlier than a cryptic resolve error.
  const postgresFn = await loadPostgresDriver();

  const sql = postgresFn(spec, {
    connect_timeout: 10,
    idle_timeout: 5,
    max: 1,
    prepare: false, // safer for ad-hoc queries
    onnotice: () => {},
  });

  try {
    if (opts.schema) {
      const tables = (
        await sql.unsafe<SqlRow[]>(
          `SELECT table_schema, table_name
             FROM information_schema.tables
            WHERE table_schema NOT IN ('pg_catalog', 'information_schema')
              AND table_type = 'BASE TABLE'
            ORDER BY table_schema, table_name`,
        )
      ).filter(isPlainObject);
      const cols = ["table", "columns", "rows"];
      const rows: unknown[][] = [];
      for (const t of tables) {
        const tableSchema = readStringField(t, "table_schema");
        const tableName = readStringField(t, "table_name");
        if (!tableSchema || !tableName) continue;
        const info = (
          await sql.unsafe<SqlRow[]>(
            `SELECT column_name, data_type
               FROM information_schema.columns
              WHERE table_schema = $1 AND table_name = $2
              ORDER BY ordinal_position`,
            [tableSchema, tableName],
          )
        ).filter(isPlainObject);
        const colDesc = info
          .map((c) => `${readStringField(c, "column_name")}:${readStringField(c, "data_type")}`)
          .join(", ");
        let count: number | string = "?";
        try {
          const r = (
            await sql.unsafe<SqlRow[]>(
              `SELECT COUNT(*)::bigint AS c FROM ${quoteIdent(tableSchema)}.${quoteIdent(tableName)}`,
            )
          ).filter(isPlainObject);
          const n = r[0] ? readNumberField(r[0], "c") : undefined;
          if (n !== undefined) count = n;
        } catch {
          /* permission denied or similar — leave as "?" */
        }
        const label = tableSchema === "public" ? tableName : `${tableSchema}.${tableName}`;
        rows.push([label, colDesc, count]);
      }
      return { result: { cols, rows, totalRows: rows.length }, elapsedSec: 0 };
    }

    const text = opts.explain ? `EXPLAIN ANALYZE ${query}` : query;
    const t0 = performance.now();
    // 60s query timeout via a Promise.race — postgres.js doesn't natively expose
    // a per-query timeout that aborts cleanly without statement_timeout, which
    // requires a session round-trip. Race + end() is the pragmatic move.
    const queryPromise = sql.unsafe<SqlRow[]>(text);
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    const timeoutPromise = new Promise<never>((_, reject) => {
      timeoutId = setTimeout(
        () =>
          reject(
            new CliError({
              what: "Query timeout (60s)",
              why: "Postgres did not finish the query within the 60-second safety cap",
              fix: 'inspect the query plan with ashlr__sql {"query": "...", "explain": true} or narrow it with a WHERE / LIMIT clause',
            }),
          ),
        60_000,
      );
    });
    const result = await Promise.race([queryPromise, timeoutPromise]).finally(() => {
      if (timeoutId !== undefined) clearTimeout(timeoutId);
    });
    const elapsedSec = (performance.now() - t0) / 1000;

    const fallbackCols = Array.isArray(result.columns)
      ? result.columns.map((c) => c.name)
      : undefined;
    const { cols, rows } = extractRows(Array.isArray(result) ? result : [], fallbackCols);
    return { result: { cols, rows, totalRows: rows.length }, elapsedSec };
  } finally {
    await sql.end({ timeout: 1 });
  }
}

// ---------------------------------------------------------------------------
// Tool entry point
// ---------------------------------------------------------------------------

export interface SqlArgs {
  query?: string;
  connection?: string;
  explain?: boolean;
  limit?: number;
  schema?: boolean;
  bypassSummary?: boolean;
}

function optString(obj: Record<string, unknown>, key: string): string | undefined {
  const v = obj[key];
  if (v === undefined) return undefined;
  if (typeof v !== "string") {
    throw new CliError({
      what: `'${key}' must be a string`,
      why: `ashlr__sql expects a string for '${key}'`,
      fix:
        key === "connection"
          ? 'pass a string URL or SQLite path, for example ashlr__sql {"connection": "app.db", "query": "SELECT 1"}'
          : 'pass a SQL string, for example ashlr__sql {"query": "SELECT 1"}',
    });
  }
  return v;
}

function optBoolean(obj: Record<string, unknown>, key: string): boolean | undefined {
  const v = obj[key];
  if (v === undefined) return undefined;
  if (typeof v !== "boolean") {
    throw new CliError({
      what: `'${key}' must be a boolean`,
      why: `ashlr__sql expects true or false for '${key}'`,
      fix: `pass a boolean, for example ashlr__sql {"${key}": true}`,
    });
  }
  return v;
}

function optNumber(obj: Record<string, unknown>, key: string): number | undefined {
  const v = obj[key];
  if (v === undefined) return undefined;
  if (typeof v !== "number") {
    throw new CliError({
      what: `'${key}' must be a number`,
      why: `ashlr__sql expects a positive integer for '${key}'`,
      fix: 'pass a number, for example ashlr__sql {"query": "SELECT 1", "limit": 50}',
    });
  }
  return v;
}

export function parseSqlArgs(raw: unknown): SqlArgs {
  if (raw === undefined || raw === null) return {};
  if (!isPlainObject(raw)) {
    throw new CliError({
      what: "arguments must be an object",
      why: "ashlr__sql expects a JSON object of named parameters",
      fix: 'pass an object, for example ashlr__sql {"query": "SELECT 1"} or ashlr__sql {"schema": true}',
    });
  }
  return {
    query: optString(raw, "query"),
    connection: optString(raw, "connection"),
    explain: optBoolean(raw, "explain"),
    limit: optNumber(raw, "limit"),
    schema: optBoolean(raw, "schema"),
    bypassSummary: optBoolean(raw, "bypassSummary"),
  };
}

export async function ashlrSql(input: SqlArgs): Promise<string> {
  const limit = typeof input.limit === "number" && input.limit > 0 ? Math.floor(input.limit) : 20;
  const explain = input.explain === true;
  const schema = input.schema === true;
  const query = (input.query ?? "").trim();

  if (!schema && query.length === 0) {
    throw new CliError({
      what: "'query' is required (or set schema:true to introspect)",
      why: "neither a SQL statement nor schema:true was provided",
      fix: 'pass a query, e.g. ashlr__sql {"query": "SELECT 1"}, or list tables with ashlr__sql {"schema": true}',
    });
  }

  // Resolve connection.
  const conn = input.connection
    ? classify(input.connection)
    : autoDetectConnection(process.cwd());
  if (!conn) {
    throw new CliError({
      what: "no database connection found",
      why: "no connection argument was passed, $DATABASE_URL is unset, and no *.db or *.sqlite file was found in the current directory",
      fix: 'pass {"connection": "path/to/file.db"} or {"connection": "postgres://..."}, or set DATABASE_URL in your shell or MCP env',
    });
  }

  if (conn.kind === "mysql" || conn.kind === "mssql") {
    throw new CliError({
      what: `${conn.kind} is not supported`,
      why: "ashlr__sql supports SQLite (*.db, *.sqlite, :memory:) and Postgres (postgres://) only",
      fix: `run ${conn.kind} queries via ashlr__bash using your native CLI, or track support at https://github.com/ashlrai/ashlr-plugin/issues`,
    });
  }

  let runOut: { result: QueryResult; elapsedSec: number };
  try {
    if (conn.kind === "sqlite") {
      runOut = runSqlite(conn.raw, query, { explain, schema });
    } else {
      runOut = await runPostgres(conn.raw, query, { explain, schema });
    }
  } catch (err) {
    throw classifySqlError(conn, err);
  }

  // EXPLAIN: emit the plan as a single text block per row, no table chrome.
  if (explain) {
    const lines = runOut.result.rows.map((r) => r.map(fmtCell).join("  ")).join("\n");
    const header = `${conn.display} · ${runOut.elapsedSec.toFixed(3)}s · EXPLAIN`;
    const text = `${header}\n\n${lines || "(empty plan)"}`;
    await recordSaving(csvBaselineBytes(runOut.result.cols, runOut.result.rows), text.length);
    return text;
  }

  const { text, baselineBytes } = formatResult(conn, runOut.result, runOut.elapsedSec, limit);

  // LLM summarization — only for large result sets that exceed 16KB rendered.
  // EXPLAIN and schema modes are already structured and bail out before here.
  let finalText = text;
  if (
    runOut.result.rows.length > 100 &&
    Buffer.byteLength(finalText, "utf-8") > 16_384 &&
    !input.bypassSummary
  ) {
    const s = await summarizeIfLarge(finalText, {
      toolName: "ashlr__sql",
      systemPrompt: PROMPTS.sql,
      bypass: false,
    });
    finalText = s.text;
  }

  await recordSaving(baselineBytes, finalText.length);

  const sqlBadgeOpts = {
    toolName: "ashlr__sql",
    rawBytes: baselineBytes,
    outputBytes: finalText.length,
  };
  if (confidenceTier(sqlBadgeOpts) === "low") {
    await logEvent("tool_low_confidence_shipped", { tool: "ashlr__sql", reason: "low-confidence" });
  }
  return finalText + confidenceBadge(sqlBadgeOpts);
}

// ---------------------------------------------------------------------------
// MCP server wiring
// ---------------------------------------------------------------------------

export const SQL_INPUT_SCHEMA: {
  type: "object";
  properties: Record<string, { type: string; description: string }>;
} = {
  type: "object",
  properties: {
    query: {
      type: "string",
      description: "SQL to run (SELECT, EXPLAIN, DDL, DML — all allowed). Required unless schema:true.",
    },
    connection: {
      type: "string",
      description:
        "Connection URL (postgres://…) or SQLite path. If omitted, reads $DATABASE_URL, then looks for *.db / *.sqlite files in cwd.",
    },
    explain: {
      type: "boolean",
      description: "Wrap in EXPLAIN ANALYZE (postgres) / EXPLAIN QUERY PLAN (sqlite). Default false.",
    },
    limit: {
      type: "number",
      description: "Max rows to return in the compact output (default 20). Total row count is always reported.",
    },
    schema: {
      type: "boolean",
      description: "Skip the query and instead list tables, columns, and row counts. Cheaper than many \\d / SHOW TABLES round-trips.",
    },
    bypassSummary: {
      type: "boolean",
      description: "Skip LLM summarization of long output",
    },
  },
};

export async function callSqlTool(args: unknown): Promise<ToolResult> {
  try {
    const text = await ashlrSql(parseSqlArgs(args));
    return { content: [{ type: "text", text }] };
  } catch (err) {
    // Actionable what/why/fix without driver stacks or password leaks.
    const { text } = describeToolFailure("ashlr__sql", err);
    return { content: [{ type: "text", text }], isError: true };
  }
}

// ---------------------------------------------------------------------------
// Standalone entry: same registry and dispatch the router uses.
// ---------------------------------------------------------------------------

if (import.meta.main) {
  await import("./sql-server-handlers");
  const { runStandalone } = await import("./_tool-base");
  await runStandalone("ashlr-sql", "0.2.0").catch(exitWithError("ashlr-sql", 1));
}
