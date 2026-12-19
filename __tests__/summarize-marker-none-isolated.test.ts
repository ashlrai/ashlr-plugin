import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

test("a read summary does not invent markers for a marker-free temporary file on a cache miss or hit", () => {
  const home = mkdtempSync(join(tmpdir(), "ashlr-no-marker-summary-"));
  const fixture = fileURLToPath(new URL("./fixtures/summarize-no-marker.ts", import.meta.url));
  try {
    const sourcePath = join(home, "source.ts");
    writeFileSync(sourcePath, [
      "export function add(a: number, b: number) {",
      "  return a + b;",
      "}",
    ].join("\n"), "utf8");
    // A fresh process keeps the summary facade and cache state isolated.
    const result = spawnSync(process.execPath, [fixture, sourcePath], {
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
