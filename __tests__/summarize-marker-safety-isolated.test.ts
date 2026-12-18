import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

test.each(["legacy", "local"])("an uncached %s read summary preserves a SAFETY note and its continuation", (provider) => {
  const home = mkdtempSync(join(tmpdir(), "ashlr-safety-summary-"));
  const fixture = fileURLToPath(new URL("./fixtures/summarize-safety.ts", import.meta.url));
  try {
    // A fresh process also isolates the public summarizer from suite-wide mocks.
    const result = spawnSync(process.execPath, [fixture, provider], {
      cwd: home,
      env: {
        HOME: home,
        USERPROFILE: home,
        ASHLR_STATS_SYNC: "1",
        ASHLR_LLM_PROVIDER: "local",
        ASHLR_LLM_URL: "http://127.0.0.1:1234/v1",
      },
      encoding: "utf8",
      timeout: 5_000,
    });
    if (result.error) throw result.error;
    expect({ status: result.status, stderr: result.stderr }).toEqual({ status: 0, stderr: "" });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}, 10_000);
