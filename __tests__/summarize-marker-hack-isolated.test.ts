import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

test("a read summary retains an isolated HACK marker and its context on cache miss and hit", () => {
  const home = mkdtempSync(join(tmpdir(), "ashlr-hack-summary-"));
  const fixture = fileURLToPath(new URL("./fixtures/summarize-hack.ts", import.meta.url));
  try {
    // A fresh process isolates the public summarizer from other module mocks.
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
