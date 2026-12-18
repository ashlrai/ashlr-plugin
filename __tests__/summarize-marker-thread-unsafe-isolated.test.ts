import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

test("read summaries retain THREAD-UNSAFE line numbers without leaking between temporary files", () => {
  const home = mkdtempSync(join(tmpdir(), "ashlr-thread-unsafe-summary-"));
  const fixture = fileURLToPath(new URL("./fixtures/summarize-thread-unsafe.ts", import.meta.url));
  try {
    // A fresh process keeps facade mocks and prior summary-cache entries out.
    const result = spawnSync(process.execPath, [fixture], {
      cwd: home,
      env: { HOME: home, USERPROFILE: home, ASHLR_STATS_SYNC: "1" },
      encoding: "utf8",
      timeout: 5_000,
    });
    if (result.error) throw result.error;
    expect({ status: result.status, stderr: result.stderr }).toEqual({ status: 0, stderr: "" });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}, 10_000);
