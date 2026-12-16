/**
 * servers/_stats.ts is loaded by every Stop/SessionStart hook process, so its
 * static import graph is a per-hook cost. The sqlite backend (bun:sqlite) and
 * the heartbeat/streak/repo-savings helpers must load on demand, not at import.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";

const src = readFileSync(join(import.meta.dir, "..", "servers", "_stats.ts"), "utf8");

describe("_stats.ts import graph", () => {
  test.each(["_stats-sqlite", "_repo-savings", "_streaks", "_identity-hash", "_telemetry"])(
    "does not statically import %s",
    (mod) => {
      expect(src).not.toMatch(new RegExp(`^import[^;]*from\\s+"\\./${mod}(\\.ts)?";`, "m"));
    },
  );
});
