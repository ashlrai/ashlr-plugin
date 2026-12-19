/**
 * Messages that used to be bare text: rename-file overlap, the
 * logs per-file read failure and the baseline scan failure. Each must say
 * what happened, why, and the fix, with no stack trace.
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { ashlrLogs } from "../servers/logs-server.ts";
import { applyEditsToSource } from "../servers/rename-file-server.ts";
import { formatError } from "../scripts/lib/cli-errors.ts";

function expectActionable(text: string): void {
  expect(text).toContain("  why: ");
  expect(text).toContain("  fix: ");
  expect(text).not.toMatch(/\n\s+at \S+/);
}

describe("errmsg: remaining bare messages", () => {
  test("ashlr__logs names the unreadable file and its fix, and keeps going", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ashlr-errmsg-"));
    try {
      mkdirSync(join(dir, "a.log")); // a folder where a file is expected: EISDIR
      const out = await ashlrLogs({ path: "a.log", cwd: dir });
      expect(out).toContain("could not be read");
      expect(out).toContain("a.log");
      expectActionable(out);
      expect(out).not.toContain("read error");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("overlapping import rewrites say nothing was written and what to do", () => {
    let err: unknown;
    try {
      applyEditsToSource("abcdef", [{ start: 0, end: 4 } as never, { start: 2, end: 6 } as never]);
    } catch (e) { err = e; }
    const text = formatError(err, false, "ashlr__rename_file");
    expect(text).toContain("two import rewrites overlap");
    expect(text).toContain("nothing was written");
    expectActionable(text);
  });
});
