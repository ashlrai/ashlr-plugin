import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

test.each(["XXX: refresh the snapshot after restoring it", "XXX"])("read summaries retain a numbered source line with %s", (marker) => {
  const fixture = fileURLToPath(new URL("./fixtures/summarize-xxx.ts", import.meta.url));
  // A fresh process and home isolate module mocks and persisted summaries.
  for (const cacheState of ["cold", "warm"]) {
    const home = mkdtempSync(join(tmpdir(), "ashlr-xxx-summary-"));
    try {
      const result = spawnSync(process.execPath, [fixture, marker, cacheState], {
        cwd: home,
        env: { HOME: home, USERPROFILE: home, ASHLR_STATS_SYNC: "1" },
        encoding: "utf8",
        timeout: 5_000,
      });
      if (result.error) throw result.error;
      expect({ status: result.status, stderr: result.stderr }, `${cacheState} cache`).toEqual({ status: 0, stderr: "" });
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  }
}, 10_000);
