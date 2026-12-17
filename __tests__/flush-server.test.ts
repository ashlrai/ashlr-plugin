/**
 * flush-server.test.ts — public contract for ashlr__flush
 * (servers/flush-server.ts + servers/flush-server-handlers.ts).
 *
 * ashlr__flush is the "what did I just write?" tool agents call after an
 * ashlr__edit sequence and before reading back an edited file. Until now
 * nothing executed its output: _edit-log's drain invariant is tested, and
 * the *legacy* efficiency-files flushPending has a smoke test — but the
 * registered tool's summary format and its "nothing to flush" fallback were
 * unpinned. These tests pin both, plus the append → drain path the real
 * ashlr__edit handler feeds.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";

import { flushPending } from "../servers/flush-server";
import { appendEdit, drainEdits } from "../servers/_edit-log";
import { ashlrEdit } from "../servers/edit-server";
import { getTool, type ToolResult } from "../servers/_tool-base";
import "../servers/flush-server-handlers";

const ENV_KEYS = ["CLAUDE_PROJECT_DIR", "HOME", "ASHLR_ALLOW_PROJECT_PATHS"] as const;
const savedEnv = new Map<string, string | undefined>();

let dir = "";
let home = "";

beforeEach(() => {
  for (const k of ENV_KEYS) savedEnv.set(k, process.env[k]);
  dir = realpathSync(mkdtempSync(join(tmpdir(), "ashlr-flush-")));
  home = mkdtempSync(join(tmpdir(), "ashlr-flush-home-"));
  process.env["CLAUDE_PROJECT_DIR"] = dir;
  process.env["HOME"] = home;
  delete process.env["ASHLR_ALLOW_PROJECT_PATHS"];
  // _edit-log is a process-wide singleton — start every test empty.
  drainEdits();
});

afterEach(() => {
  drainEdits();
  for (const k of ENV_KEYS) {
    const v = savedEnv.get(k);
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  savedEnv.clear();
  rmSync(dir, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

async function callFlush(): Promise<ToolResult> {
  const tool = getTool("ashlr__flush");
  expect(tool).toBeTruthy();
  return tool!.handler({}, { env: {} });
}

describe("ashlr__flush — empty log", () => {
  test("flushPending returns the empty string when nothing was logged", async () => {
    expect(await flushPending()).toBe("");
  });

  test("the registered tool answers 'nothing to flush' as plain text", async () => {
    const result = await callFlush();
    expect(result.isError).toBeFalsy();
    expect(result.content).toEqual([{ type: "text", text: "[ashlr__flush] nothing to flush" }]);
  });
});

describe("ashlr__flush — batch summary", () => {
  test("pending edits render as a count header plus one ok-line each", async () => {
    appendEdit({ relPath: "src/a.ts", hunksApplied: 1 });
    appendEdit({ relPath: "src/b.ts", hunksApplied: 3 });
    expect(await flushPending()).toBe(
      "[ashlr__flush] 2 edit(s) applied this batch:\n" +
      "  ok  src/a.ts (1 hunk)\n" +
      "  ok  src/b.ts (3 hunks)",
    );
  });

  test("hunk counts are singular/plural correct", async () => {
    appendEdit({ relPath: "one.ts", hunksApplied: 1 });
    expect(await flushPending()).toContain("(1 hunk)");
    appendEdit({ relPath: "two.ts", hunksApplied: 2 });
    expect(await flushPending()).toContain("(2 hunks)");
  });

  test("a drained log does not double-report: second flush is empty", async () => {
    appendEdit({ relPath: "a.ts", hunksApplied: 1 });
    await callFlush();
    const again = await callFlush();
    expect(again.content[0]!.text).toBe("[ashlr__flush] nothing to flush");
  });
});

describe("ashlr__flush — real edit path", () => {
  test("an edit applied through ashlr__edit shows up in the next flush", async () => {
    writeFileSync(join(dir, "doc.ts"), "export const v = 1;\n");
    const edit = await ashlrEdit({ path: join(dir, "doc.ts"), search: "v = 1", replace: "v = 2" });
    expect(edit.hunksApplied).toBe(1);

    const result = await callFlush();
    expect(result.isError).toBeFalsy();
    expect(result.content[0]!.text).toContain("1 edit(s) applied this batch");
    expect(result.content[0]!.text).toContain("doc.ts (1 hunk)");
    // And the drain emptied the shared log.
    expect(await flushPending()).toBe("");
  });
});
