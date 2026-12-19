import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

test.each(["TODO: validate input before loading", "TODO"])(
  "read summary retains a source line containing %s with its line number",
  (marker) => {
    const home = mkdtempSync(join(tmpdir(), "ashlr-todo-summary-"));
    const fixture = fileURLToPath(new URL("./fixtures/summarize-todo.ts", import.meta.url));
    try {
      // Isolate the public facade from other tests' module mocks and caches.
      const result = spawnSync(process.execPath, [fixture, marker], {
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
  },
  10_000,
);
