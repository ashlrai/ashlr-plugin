import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

test.each(["XXX: refresh the snapshot after restoring it", "XXX"])("read summaries retain a numbered source line with %s", (marker) => {
  const home = mkdtempSync(join(tmpdir(), "ashlr-xxx-summary-"));
  const fixture = fileURLToPath(new URL("./fixtures/summarize-xxx.ts", import.meta.url));
  try {
    // A fresh process keeps other suites' module mocks away from the public facade.
    // Reuse the home so both invocations must reach the stub despite the warm cache.
    for (const run of [1, 2]) {
      const result = spawnSync(process.execPath, [fixture, marker], {
        cwd: home,
        env: { HOME: home, USERPROFILE: home, ASHLR_STATS_SYNC: "1" },
        encoding: "utf8",
        timeout: 5_000,
      });
      if (result.error) throw result.error;
      expect({ status: result.status, stderr: result.stderr }, `fixture run ${run}`).toEqual({ status: 0, stderr: "" });
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}, 10_000);
