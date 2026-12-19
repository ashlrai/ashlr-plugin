/**
 * context-status.test.ts — behavior contract for scripts/context-status.ts,
 * the implementation behind the `/ashlr-status` slash command.
 *
 * Users run it to inspect the local embedding cache. Pinned contract:
 *   - ASHLR_CONTEXT_DB_DISABLE=1 → one disabled line, exit 0, no db created
 *   - fresh ~/.ashlr → "embeddings: 0 / projects: 0 / hit rate 0.0%" and a
 *     real context.db created UNDER $HOME (never os.homedir())
 *   - seeded db → the printed counts reflect stored rows
 *   - embedder line → bare "bm25 (dim=256)" with no remote; ollama mode shows
 *     ASHLR_EMBED_URL verbatim; openai mode prints scheme://host:port only so
 *     a Phantom session token in the URL path never reaches the terminal
 *   - unparseable ASHLR_EMBED_URL in openai mode → "(invalid URL)"
 *
 * The $HOME-isolation cases double as a regression test: the script must not
 * open the developer's real ~/.ashlr/context.db when HOME is redirected.
 */

import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, mkdtempSync } from "fs";
import { tmpdir } from "os";
import { join, resolve } from "path";

import { openContextDb, SCHEMA_VERSION } from "../servers/_embedding-cache";
import { removeTempDir } from "./_remove-temp-dir";

const SCRIPT = resolve(import.meta.dir, "..", "scripts", "context-status.ts");

setDefaultTimeout(15_000);

function tmpHome(): string {
  return mkdtempSync(join(tmpdir(), "ashlr-ctxstat-home-"));
}

interface RunOut {
  code: number;
  stdout: string;
  stderr: string;
}

async function runStatus(env: Record<string, string>): Promise<RunOut> {
  const child = Bun.spawn([process.execPath, "run", SCRIPT], {
    env: { PATH: process.env.PATH ?? "", ...env },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [code, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  return { code, stdout, stderr };
}

describe("scripts/context-status.ts", () => {
  test("ASHLR_CONTEXT_DB_DISABLE=1 → disabled line, exit 0, no db file", async () => {
    const home = tmpHome();
    try {
      const r = await runStatus({ HOME: home, ASHLR_CONTEXT_DB_DISABLE: "1" });
      expect(r.code).toBe(0);
      expect(r.stdout).toBe("ashlr context-db: disabled (ASHLR_CONTEXT_DB_DISABLE=1)\n");
      expect(existsSync(join(home, ".ashlr", "context.db"))).toBe(false);
    } finally {
      await removeTempDir(home);
    }
  });

  test("fresh $HOME → zeroed stats block, real db created under $HOME", async () => {
    const home = tmpHome();
    try {
      const r = await runStatus({ HOME: home });
      expect(r.code).toBe(0);
      expect(r.stdout).toContain("ashlr context-db\n");
      expect(r.stdout).toContain("  embeddings:  0\n");
      expect(r.stdout).toContain("  projects:    0\n");
      expect(r.stdout).toContain("  db size:     0.00 MB\n");
      expect(r.stdout).toContain("  hit rate:    0.0%  (last 1000 retrievals)\n");
      expect(r.stdout).toContain("  embedder:    bm25 (dim=256)\n");
      // The db must be the redirected one, not the real ~/.ashlr/context.db.
      expect(existsSync(join(home, ".ashlr", "context.db"))).toBe(true);
    } finally {
      await removeTempDir(home);
    }
  });

  test("an exclusive lock reports a retry and the same database opens after release", async () => {
    const home = tmpHome();
    const cache = openContextDb(home);
    cache.recordRetrieval({ hit: true });
    cache.close();
    const writer = new Database(join(home, ".ashlr", "context.db"));
    try {
      writer.exec("PRAGMA journal_mode = DELETE; BEGIN EXCLUSIVE");
      const locked = await runStatus({ HOME: home });
      expect(locked.code).toBe(1);
      expect(locked.stderr).toMatch(/locked|busy/i);
      expect(locked.stderr).toMatch(/fix: .*retry/i);
      expect(locked.stderr).not.toMatch(/corrupt|delete|\brm "/i);

      writer.exec("COMMIT");
      const recovered = await runStatus({ HOME: home });
      expect(recovered.code).toBe(0);
      expect(recovered.stdout).toContain("hit rate:    100.0%");
    } finally {
      writer.close();
      await removeTempDir(home);
    }
  });

  test("an inaccessible database path gets a path diagnostic", async () => {
    const home = tmpHome();
    try {
      mkdirSync(join(home, ".ashlr", "context.db"), { recursive: true });
      const failed = await runStatus({ HOME: home });
      expect(failed.code).toBe(1);
      expect(failed.stderr).toMatch(/fix: .*path/i);
      expect(failed.stderr).not.toMatch(/corrupt|delete|\brm "/i);
    } finally {
      await removeTempDir(home);
    }
  });

  test.each(["DELETE", "WAL"])("concurrent first opens from %s mode seed exactly one version", async (journalMode) => {
    const home = tmpHome();
    mkdirSync(join(home, ".ashlr"));
    const writer = new Database(join(home, ".ashlr", "context.db"), { create: true });
    let readers: Promise<RunOut[]> | undefined;
    try {
      // The file is empty, so this transaction creates page 1 and its COMMIT
      // needs an EXCLUSIVE lock. In DELETE mode any opener holding a SHARED
      // lock at that instant makes a COMMIT with no busy handler fail at once
      // with "database is locked". Wait like the cache's own connections do.
      writer.exec(`PRAGMA busy_timeout = 1000; PRAGMA journal_mode = ${journalMode}; BEGIN IMMEDIATE`);
      readers = Promise.all(Array.from({ length: 4 }, () => runStatus({ HOME: home })));
      // Give the openers time to contend on the missing schema.
      await Bun.sleep(200);
      writer.exec("COMMIT");
      for (const result of await readers) {
        expect(result.stderr).toBe("");
        expect(result.code).toBe(0);
      }
      expect(writer.query("SELECT version FROM schema_version").all()).toEqual([{ version: SCHEMA_VERSION }]);
    } finally {
      // Release the lock first so the openers can finish, then wait for them
      // to exit: deleting HOME while they still hold the database open fails
      // on Windows (EBUSY) and hides the error that ended the test early.
      writer.close();
      await readers?.catch(() => undefined);
      await removeTempDir(home);
    }
  });

  test("status can read an initialized WAL database during another process's write", async () => {
    const home = tmpHome();
    openContextDb(home).close();
    const writer = new Database(join(home, ".ashlr", "context.db"));
    try {
      writer.exec("BEGIN IMMEDIATE; INSERT INTO retrieval_log (hit) VALUES (1)");
      const status = await runStatus({ HOME: home });
      expect(status.code).toBe(0);
      expect(status.stdout).toContain("hit rate:    0.0%");
    } finally {
      writer.close();
      await removeTempDir(home);
    }
  });

  test("a failed version insert rolls back the schema and permits a clean retry", async () => {
    const home = tmpHome();
    mkdirSync(join(home, ".ashlr"));
    const raw = new Database(join(home, ".ashlr", "context.db"), { create: true });
    try {
      raw.exec(`CREATE TABLE schema_version (version INTEGER NOT NULL);
        CREATE TRIGGER reject_version BEFORE INSERT ON schema_version
        BEGIN SELECT RAISE(ABORT, 'seed interrupted'); END`);
      const failed = await runStatus({ HOME: home });
      expect(failed.code).toBe(1);
      expect(failed.stderr).toContain("seed interrupted");
      expect(raw.query("SELECT name FROM sqlite_master WHERE type = 'table'").all())
        .toEqual([{ name: "schema_version" }]);
      expect(failed.stderr).not.toMatch(/corrupt|delete|\brm "/i);

      // A leaked handle in this process would keep the WAL journal open.
      expect(() => openContextDb(home)).toThrow("could not be opened");
      expect(raw.query("PRAGMA journal_mode = DELETE").get()).toEqual({ journal_mode: "delete" });
      raw.exec("DROP TRIGGER reject_version");
      expect((await runStatus({ HOME: home })).code).toBe(0);
      expect(raw.query("SELECT version FROM schema_version").all()).toEqual([{ version: SCHEMA_VERSION }]);
    } finally {
      raw.close();
      await removeTempDir(home);
    }
  });

  test("seeded db → printed counts match stored rows", async () => {
    const home = tmpHome();
    try {
      const db = openContextDb(home);
      const vec = new Float32Array(256).fill(0.5);
      db.upsertEmbedding({
        projectHash: "abc12345",
        sectionPath: "/repo/a.ts#f",
        sectionText: "fn f() {}",
        embedding: vec,
        embeddingDim: vec.length,
        source: "code",
      });
      db.upsertEmbedding({
        projectHash: "abc12345",
        sectionPath: "/repo/b.ts#g",
        sectionText: "fn g() {}",
        embedding: vec,
        embeddingDim: vec.length,
        source: "code",
      });
      db.recordRetrieval({ projectHash: "abc12345", hit: true });
      db.recordRetrieval({ projectHash: "abc12345", hit: true });
      db.recordRetrieval({ projectHash: "abc12345", hit: false });
      db.close();

      const r = await runStatus({ HOME: home });
      expect(r.code).toBe(0);
      expect(r.stdout).toContain("  embeddings:  2\n");
      expect(r.stdout).toContain("  projects:    1\n");
      // 2 hits / 3 retrievals.
      expect(r.stdout).toContain("  hit rate:    66.7%  (last 1000 retrievals)\n");
    } finally {
      await removeTempDir(home);
    }
  });

  test("ASHLR_EMBED_URL (ollama default) is shown verbatim on the embedder line", async () => {
    const home = tmpHome();
    try {
      const r = await runStatus({
        HOME: home,
        ASHLR_EMBED_URL: "http://localhost:11434/api/embeddings",
      });
      expect(r.code).toBe(0);
      expect(r.stdout).toContain(
        "  embedder:    bm25 (dim=256) + remote: http://localhost:11434/api/embeddings\n",
      );
    } finally {
      await removeTempDir(home);
    }
  });

  test("openai format prints only scheme://host:port — no secret URL path", async () => {
    const home = tmpHome();
    try {
      const r = await runStatus({
        HOME: home,
        ASHLR_EMBED_FORMAT: "openai",
        ASHLR_EMBED_URL: "http://127.0.0.1:4000/phantom/sess_9f8e7d6c5b4a/v1",
      });
      expect(r.code).toBe(0);
      expect(r.stdout).toContain(
        "  embedder:    bm25 (dim=256) + remote (openai format): http://127.0.0.1:4000\n",
      );
      expect(r.stdout).not.toContain("sess_9f8e7d6c5b4a");
      expect(r.stdout).not.toContain("/phantom/");
    } finally {
      await removeTempDir(home);
    }
  });

  test("unparseable ASHLR_EMBED_URL in openai mode → (invalid URL), still exit 0", async () => {
    const home = tmpHome();
    try {
      const r = await runStatus({
        HOME: home,
        ASHLR_EMBED_FORMAT: "openai",
        ASHLR_EMBED_URL: "not a url",
      });
      expect(r.code).toBe(0);
      expect(r.stdout).toContain("+ remote (openai format): (invalid URL)");
    } finally {
      await removeTempDir(home);
    }
  });
});
