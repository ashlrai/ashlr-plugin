import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const markerOnly = `// DEPRECATED: use replacement ${randomUUID()}`;

test.each([
  {
    position: "as the only line in a unique fixture",
    source: markerOnly,
    retainedLines: [`1: ${markerOnly}`],
  },
  {
    position: "as an isolated marker without a description",
    source: "export function legacyLookup() {\n  // DEPRECATED\n  return lookup();\n}",
    retainedLines: ["2:   // DEPRECATED"],
  },
  {
    position: "as an isolated marker followed by migration context",
    source: [
      "export function legacySession() {",
      "  // DEPRECATED",
      "  // Use openSessionV2 to preserve timezone offsets.",
      "  return openSessionV1();",
      "}",
    ].join("\n"),
    retainedLines: [
      "2:   // DEPRECATED",
      "3:   // Use openSessionV2 to preserve timezone offsets.",
    ],
  },
  {
    position: "in a standalone comment",
    source: "export function loadV1() {\n  // DEPRECATED: use loadV2\n  return loadV2();\n}",
    retainedLines: ["2:   // DEPRECATED: use loadV2"],
  },
  {
    position: "after an ordinary return statement",
    source: "export function readLabel() {\n  return 'legacy'; // DEPRECATED: use displayLabel\n}",
    retainedLines: ["2:   return 'legacy'; // DEPRECATED: use displayLabel"],
  },
  {
    position: "in a block comment",
    source: "/**\n * Reads the old session format.\n * DEPRECATED: use readSessionV2; v1 drops timezone offsets.\n */\nexport function readSession() {}",
    retainedLines: ["3:  * DEPRECATED: use readSessionV2; v1 drops timezone offsets."],
  },
])("a read summary retains numbered DEPRECATED context $position on a cache miss and hit", ({ source, retainedLines }) => {
  const fixture = fileURLToPath(new URL("./fixtures/summarize-deprecated.ts", import.meta.url));
  const home = mkdtempSync(join(tmpdir(), "ashlr-deprecated-summary-"));
  try {
    const sourcePath = join(home, "source.ts");
    writeFileSync(sourcePath, source, "utf8");
    // A fresh process and home isolate the public entry point from mocks and caches.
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
