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
import { existsSync, mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join, resolve } from "path";

import { openContextDb } from "../servers/_embedding-cache";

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
      rmSync(home, { recursive: true, force: true });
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
      rmSync(home, { recursive: true, force: true });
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
      rmSync(home, { recursive: true, force: true });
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
      rmSync(home, { recursive: true, force: true });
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
      rmSync(home, { recursive: true, force: true });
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
      rmSync(home, { recursive: true, force: true });
    }
  });
});
