import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

test("a read summary retains a FIXME on both a fresh summary and a cache hit", () => {
  const home = mkdtempSync(join(tmpdir(), "ashlr-fixme-summary-"));
  const fixture = fileURLToPath(new URL("./fixtures/summarize-fixme.ts", import.meta.url));
  try {
    const sourcePath = join(home, `${basename(home)}.ts`);
    writeFileSync(sourcePath, [
      "export function save() {",
      `  // FIXME: preserve the original record ID when retrying (${basename(home)}).`,
      "  return write();",
      "}",
    ].join("\n"));
    // A fresh process keeps facade mocks and prior summary-cache entries out.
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
