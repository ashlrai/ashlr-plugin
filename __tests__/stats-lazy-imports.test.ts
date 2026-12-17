/**
 * servers/_stats.ts is loaded by every Stop/SessionStart hook process, so its
 * static import graph is a per-hook cost. The sqlite backend (bun:sqlite) and
 * the heartbeat/streak/repo-savings helpers must load on demand, not at import.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { _drainWrites, _resetMemCache, readStats, recordSaving } from "../servers/_stats";

const src = readFileSync(join(import.meta.dir, "..", "servers", "_stats.ts"), "utf8");

describe("_stats.ts import graph", () => {
  test.each(["_stats-sqlite", "_repo-savings", "_streaks", "_identity-hash", "_telemetry"])(
    "does not statically import %s",
    (mod) => {
      expect(src).not.toMatch(new RegExp(`^import[^;]*from\\s+"\\./${mod}(\\.ts)?";`, "m"));
    },
  );
});

describe("recordSaving with lazy helpers", () => {
  let sandbox: string;
  let priorHome: string | undefined;
  let priorBackend: string | undefined;
  beforeAll(() => {
    sandbox = mkdtempSync(join(tmpdir(), "ashlr-stats-lazy-"));
    priorHome = process.env.HOME;
    priorBackend = process.env.ASHLR_STATS_BACKEND;
    process.env.HOME = sandbox;
    delete process.env.ASHLR_STATS_BACKEND;
    _resetMemCache();
  });
  afterAll(() => {
    _resetMemCache();
    if (priorHome === undefined) delete process.env.HOME;
    else process.env.HOME = priorHome;
    if (priorBackend === undefined) delete process.env.ASHLR_STATS_BACKEND;
    else process.env.ASHLR_STATS_BACKEND = priorBackend;
    rmSync(sandbox, { recursive: true, force: true });
  });

  // A lazy import awaited before the stats write would let an un-awaited
  // recordSaving miss the write queue that _drainWrites (and process exit
  // flushes) wait on.
  test("an un-awaited call joins the write queue in the same tick", async () => {
    const before = (await readStats()).lifetime.tokensSaved;
    void recordSaving(4000, 0, "ashlr__read");
    await _drainWrites();
    expect((await readStats()).lifetime.tokensSaved - before).toBe(1000);
  });
});
