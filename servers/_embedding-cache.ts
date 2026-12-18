/**
 * Cross-session embedding cache for ashlr-plugin.
 *
 * Storage location: ~/.ashlr/context.db  (SQLite via bun:sqlite)
 *
 * Privacy notice:
 *   This file stores section paths, section text, and embedding vectors from
 *   your local codebase. It NEVER leaves your machine unless you opt in to
 *   cloud sync (Pro feature, separate consent flow). All data is stored locally.
 *
 * To delete all stored embeddings:
 *   rm -rf ~/.ashlr/context.db
 *
 * To disable entirely (no file created, all methods are no-ops):
 *   export ASHLR_CONTEXT_DB_DISABLE=1
 *
 * Schema version: 1 (initial)
 */

import { Database, SQLiteError } from "bun:sqlite";
import { mkdirSync, statSync } from "fs";
import { join } from "path";
import { home as defaultHome } from "./_home.ts";
import { normalizeInPlace } from "./_embedding-model";
import { ashlrDir } from "./_ashlr-config.ts";
import { CliError } from "../scripts/lib/cli-errors.ts";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const SCHEMA_VERSION = 1;
const VACUUM_THRESHOLD_BYTES = 500 * 1024 * 1024; // 500 MB
const BUSY_TIMEOUT_MS = 1000;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface UpsertEmbeddingParams {
  projectHash: string;
  sectionPath: string;
  sectionText: string;
  embedding: Float32Array;
  embeddingDim: number;
  source: "genome" | "code" | "doc";
}

export interface SimilarResult {
  sectionPath: string;
  sectionText: string;
  similarity: number;
  projectHash: string;
  source: string;
}

export interface SearchSimilarParams {
  projectHash?: string; // omit for cross-project search
  embedding: Float32Array;
  limit?: number;
}

export interface RecordRetrievalParams {
  sessionId?: string;
  projectHash?: string;
  pattern?: string;
  hit: boolean;
  tokensSaved?: number;
}

export interface DbStats {
  totalEmbeddings: number;
  projects: number;
  dbBytes: number;
  hitRateLast1000: number;
}

// ---------------------------------------------------------------------------
// No-op stub (when ASHLR_CONTEXT_DB_DISABLE=1)
// ---------------------------------------------------------------------------

export interface ContextDb {
  upsertEmbedding(params: UpsertEmbeddingParams): void;
  searchSimilar(params: SearchSimilarParams): SimilarResult[];
  recordRetrieval(params: RecordRetrievalParams): void;
  vacuum(): void;
  stats(): DbStats;
  close(): void;
}

class NoOpContextDb implements ContextDb {
  upsertEmbedding(_params: UpsertEmbeddingParams): void {}
  searchSimilar(_params: SearchSimilarParams): SimilarResult[] { return []; }
  recordRetrieval(_params: RecordRetrievalParams): void {}
  vacuum(): void {}
  stats(): DbStats {
    return { totalEmbeddings: 0, projects: 0, dbBytes: 0, hitRateLast1000: 0 };
  }
  close(): void {}
}

// ---------------------------------------------------------------------------
// DDL
// ---------------------------------------------------------------------------

const DDL_V1 = `
CREATE TABLE IF NOT EXISTS schema_version (
  version INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS embeddings (
  id          INTEGER PRIMARY KEY,
  project_hash  TEXT    NOT NULL,
  section_path  TEXT    NOT NULL,
  section_text  TEXT    NOT NULL,
  embedding     BLOB    NOT NULL,
  embedding_dim INTEGER NOT NULL,
  source        TEXT    NOT NULL,
  created_at    INTEGER NOT NULL,
  accessed_at   INTEGER NOT NULL,
  access_count  INTEGER DEFAULT 0
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_project_section
  ON embeddings(project_hash, section_path);

CREATE INDEX IF NOT EXISTS idx_project_accessed
  ON embeddings(project_hash, accessed_at DESC);

CREATE INDEX IF NOT EXISTS idx_accessed
  ON embeddings(accessed_at DESC);

CREATE TABLE IF NOT EXISTS retrieval_log (
  id           INTEGER PRIMARY KEY,
  session_id   TEXT,
  project_hash TEXT,
  pattern      TEXT,
  hit          BOOLEAN,
  tokens_saved INTEGER,
  created_at   INTEGER
);
`;

// ---------------------------------------------------------------------------
// Cosine similarity helpers
// ---------------------------------------------------------------------------

/**
 * Candidate rows scanned per `searchSimilar()` call. Caps JS heap pressure
 * when the table grows to tens of thousands of rows before the next vacuum.
 */
const MAX_CANDIDATES = 5000;

/**
 * Dot product of two pre-normalized Float32Array vectors.
 * Since both are unit vectors, dot == cosine similarity.
 */
function dotProduct(a: Float32Array, b: Float32Array): number {
  let s = 0;
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) s += a[i]! * b[i]!;
  return s;
}

/** Serialize Float32Array → Buffer (little-endian f32 bytes). */
function serializeEmbedding(v: Float32Array): Buffer {
  return Buffer.from(v.buffer, v.byteOffset, v.byteLength);
}

/** Deserialize Buffer → Float32Array. */
function deserializeEmbedding(buf: Buffer | Uint8Array): Float32Array {
  const ab = buf.buffer.slice(
    buf.byteOffset,
    buf.byteOffset + buf.byteLength
  ) as ArrayBuffer;
  return new Float32Array(ab);
}

// ---------------------------------------------------------------------------
// Live implementation
// ---------------------------------------------------------------------------

class LiveContextDb implements ContextDb {
  private db: Database;
  private dbPath: string;

  constructor(db: Database, dbPath: string) {
    this.db = db;
    this.dbPath = dbPath;
  }

  upsertEmbedding(params: UpsertEmbeddingParams): void {
    const {
      projectHash,
      sectionPath,
      sectionText,
      embedding,
      embeddingDim,
      source,
    } = params;

    // Normalize once at insert time — skip at query time
    const normalized = normalizeInPlace(new Float32Array(embedding));
    const blob = serializeEmbedding(normalized);
    const now = Date.now();

    this.db.run(
      `INSERT INTO embeddings
         (project_hash, section_path, section_text, embedding, embedding_dim, source, created_at, accessed_at, access_count)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)
       ON CONFLICT(project_hash, section_path) DO UPDATE SET
         section_text  = excluded.section_text,
         embedding     = excluded.embedding,
         embedding_dim = excluded.embedding_dim,
         source        = excluded.source,
         accessed_at   = excluded.accessed_at,
         access_count  = access_count + 1`,
      [projectHash, sectionPath, sectionText, blob, embeddingDim, source, now, now]
    );
  }

  searchSimilar(params: SearchSimilarParams): SimilarResult[] {
    const { projectHash, embedding, limit = 10 } = params;

    // Normalize the query vector once
    const queryNorm = normalizeInPlace(new Float32Array(embedding));

    // Fetch candidates (scoped or global) with a SQL-level LIMIT so we never
    // materialize tens of thousands of blob rows into JS heap. ORDER BY
    // accessed_at DESC biases the candidate window toward recently used
    // rows so newly embedded content stays visible as the table grows past
    // MAX_CANDIDATES; the indexes idx_project_accessed / idx_accessed
    // (see DDL_V1) make this sort O(log n) on the selected rows.
    type Row = { project_hash: string; section_path: string; section_text: string; embedding: Buffer; source: string };
    const base = `SELECT project_hash, section_path, section_text, embedding, source
                  FROM embeddings`;
    const rows: Row[] = projectHash
      ? this.db.query<Row, [string, number]>(
          `${base} WHERE project_hash = ? ORDER BY accessed_at DESC LIMIT ?`
        ).all(projectHash, MAX_CANDIDATES)
      : this.db.query<Row, [number]>(
          `${base} ORDER BY accessed_at DESC LIMIT ?`
        ).all(MAX_CANDIDATES);

    // Compute cosine similarity (dot product of pre-normalized vectors)
    const scored: SimilarResult[] = rows.map((row) => {
      const stored = deserializeEmbedding(row.embedding);
      const similarity = dotProduct(queryNorm, stored);
      return {
        sectionPath: row.section_path,
        sectionText: row.section_text,
        similarity,
        projectHash: row.project_hash,
        source: row.source,
      };
    });

    // Sort descending and return top-K
    scored.sort((a, b) => b.similarity - a.similarity);
    const topK = scored.slice(0, limit);

    // Batch accessed_at bookkeeping for top results in a single transaction
    // so WAL fsyncs once instead of K times on the hot read path.
    if (topK.length > 0) {
      const now = Date.now();
      const stmt = this.db.prepare(
        `UPDATE embeddings SET accessed_at = ?, access_count = access_count + 1
         WHERE project_hash = ? AND section_path = ?`
      );
      const txn = this.db.transaction((items: SimilarResult[]) => {
        for (const r of items) stmt.run(now, r.projectHash, r.sectionPath);
      });
      try { txn(topK); } catch { /* best-effort bookkeeping */ }
    }

    return topK;
  }

  recordRetrieval(params: RecordRetrievalParams): void {
    const { sessionId, projectHash, pattern, hit, tokensSaved } = params;
    const now = Date.now();
    this.db.run(
      `INSERT INTO retrieval_log (session_id, project_hash, pattern, hit, tokens_saved, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [sessionId ?? null, projectHash ?? null, pattern ?? null, hit ? 1 : 0, tokensSaved ?? 0, now]
    );
  }

  vacuum(): void {
    this.db.run("VACUUM");
  }

  stats(): DbStats {
    const embRow = this.db.query<{ count: number; projects: number }, []>(
      `SELECT COUNT(*) as count, COUNT(DISTINCT project_hash) as projects FROM embeddings`
    ).get();

    const logRow = this.db.query<{ total: number; hits: number }, []>(
      `SELECT COUNT(*) as total,
              SUM(CASE WHEN hit = 1 THEN 1 ELSE 0 END) as hits
       FROM (SELECT hit FROM retrieval_log ORDER BY id DESC LIMIT 1000)`
    ).get();

    let dbBytes = 0;
    try {
      dbBytes = statSync(this.dbPath).size;
    } catch {
      // file may not be flushed yet; ignore
    }

    const total = logRow?.total ?? 0;
    const hits = logRow?.hits ?? 0;
    const hitRateLast1000 = total > 0 ? hits / total : 0;

    return {
      totalEmbeddings: embRow?.count ?? 0,
      projects: embRow?.projects ?? 0,
      dbBytes,
      hitRateLast1000,
    };
  }

  close(): void {
    this.db.close();
  }
}

// ---------------------------------------------------------------------------
// Connection setup and schema migration
// ---------------------------------------------------------------------------

function initializeContextDb(db: Database): void {
  db.run(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
  db.run("PRAGMA foreign_keys = ON");
  // A deferred transaction needs no write lock when the schema is already current.
  const migrate = db.transaction(() => {
    db.exec(DDL_V1);
    if (!db.query("SELECT version FROM schema_version LIMIT 1").get()) {
      db.run("INSERT INTO schema_version (version) VALUES (?)", [SCHEMA_VERSION]);
    }
  });
  const deadline = performance.now() + BUSY_TIMEOUT_MS;
  for (;;) {
    try {
      db.run("PRAGMA journal_mode = WAL");
      migrate();
      return;
    } catch (err) {
      // SQLite can return BUSY without waiting when switching journal modes or
      // upgrading a read snapshot. Retry with a fresh transaction in both cases.
      if (!(err instanceof SQLiteError) || !err.code?.startsWith("SQLITE_BUSY") || performance.now() >= deadline) {
        throw err;
      }
      Bun.sleepSync(25);
    }
  }
}

// ---------------------------------------------------------------------------
// Public factory
// ---------------------------------------------------------------------------

/**
 * Open (or create) the context database.
 *
 * @param home - override the home directory (for testing)
 * @returns ContextDb instance, or a no-op if ASHLR_CONTEXT_DB_DISABLE=1
 */
export function openContextDb(home?: string): ContextDb {
  if (process.env.ASHLR_CONTEXT_DB_DISABLE === "1") {
    return new NoOpContextDb();
  }

  const dir = ashlrDir(home ?? defaultHome());
  const dbPath = join(dir, "context.db");

  mkdirSync(dir, { recursive: true });

  let db: Database | undefined;
  try {
    db = new Database(dbPath, { create: true });
    initializeContextDb(db);
  } catch (err) {
    db?.close();
    if (!(err instanceof SQLiteError)) throw err;
    const code = err.code ?? "SQLITE_ERROR";
    let fix = "check the database path, permissions and free disk space, then run `ashlr-plugin doctor` if the error persists";
    if (code.startsWith("SQLITE_BUSY") || code.startsWith("SQLITE_LOCKED")) {
      fix = "wait for the other database operation to finish, then retry";
    } else if (code === "SQLITE_NOTADB" || code.startsWith("SQLITE_CORRUPT")) {
      fix = `delete it and it rebuilds on the next call: rm "${dbPath}"   (embeddings regenerate from your files)`;
    }
    throw new CliError({
      what: `the context database at ${dbPath} could not be opened`,
      why: `${code}: ${err.message.split("\n")[0]!.slice(0, 160)}`,
      fix,
    });
  }

  const instance = new LiveContextDb(db, dbPath);

  // Opportunistic vacuum if db is large
  try {
    const { size } = statSync(dbPath);
    if (size > VACUUM_THRESHOLD_BYTES) {
      instance.vacuum();
    }
  } catch {
    // ignore stat errors
  }

  return instance;
}

export { SCHEMA_VERSION };
