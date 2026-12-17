import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

test("an uncached read summary preserves an inline TODO and its source line", () => {
  const home = mkdtempSync(join(tmpdir(), "ashlr-todo-inline-summary-"));
  const fixture = fileURLToPath(new URL("./fixtures/summarize-todo-inline.ts", import.meta.url));
  try {
    // Isolate the public summarizer from module mocks and caches in other tests.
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
