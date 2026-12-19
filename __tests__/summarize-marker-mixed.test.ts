import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const safety = "  /* SAFETY: Keep the buffer pinned until the write completes. */";
const threadUnsafe = "  return write(buffer); // THREAD-UNSAFE: Requires the caller to hold the lock.";
const todo = "  // TODO: Validate the buffer before preparing it.";
const fixme = "  // FIXME: Handle partial writes.";
// Keep markers outside the head and tail retained by the truncation fallback.
const padding = `//${" implementation detail".repeat(100)}`;

test.each([
  {
    name: "separated SAFETY and THREAD-UNSAFE markers",
    lines: [
      padding,
      "export function flush(buffer: Uint8Array) {",
      safety,
      "  prepare(buffer);",
      threadUnsafe,
      "}",
      padding,
    ],
    retainedLines: [`3: ${safety}`, `5: ${threadUnsafe}`],
  },
  {
    name: "TODO and FIXME markers separated by blank lines and code",
    lines: [
      padding,
      "export function flush(buffer: Uint8Array) {",
      todo,
      "",
      "  // Prepare the buffer.",
      "  prepare(buffer);",
      fixme,
      "  return write(buffer);",
      "}",
      padding,
    ],
    retainedLines: [`3: ${todo}`, `7: ${fixme}`],
  },
])("read summaries retain both $name from a temporary file, including from cache", ({ lines, retainedLines }) => {
  const home = mkdtempSync(join(tmpdir(), "ashlr-mixed-markers-"));
  const fixture = fileURLToPath(new URL("./fixtures/summarize-mixed-markers.ts", import.meta.url));
  try {
    const sourcePath = join(home, "source.ts");
    writeFileSync(sourcePath, lines.join("\n"), "utf8");
    // A fresh process isolates the public facade from suite-wide module mocks.
    const result = spawnSync(process.execPath, [fixture, sourcePath, ...retainedLines], {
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
