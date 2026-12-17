/**
 * Behavior contract for ashlr__logs (ashlrLogs), in-process. Pins what a user
 * tailing a log sees: the exact last-N window, severity counts across log
 * styles, level/since filters, de-duplication, CRLF handling, and globbing
 * that only ever reads files. bypassSummary keeps the output deterministic.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { ashlrLogs } from "../servers/logs-server";

let dir: string;
let home: string;
let prevHome: string | undefined;

beforeEach(() => {
  prevHome = process.env.HOME;
  dir = mkdtempSync(join(tmpdir(), "ashlr-logs-contract-"));
  home = mkdtempSync(join(tmpdir(), "ashlr-logs-home-"));
  process.env.HOME = home;
});
afterEach(() => {
  if (prevHome === undefined) delete process.env.HOME;
  else process.env.HOME = prevHome;
  rmSync(dir, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

function log(name: string, content: string): string {
  const p = join(dir, name);
  writeFileSync(p, content);
  return p;
}

/** Body lines between the per-file header and the footer. */
function bodyLines(out: string): string[] {
  const [, ...rest] = out.split("\n\n");
  return rest
    .join("\n\n")
    .split("\n")
    .filter((l) => l && !l.startsWith("[ashlr__logs"));
}

describe("tail window", () => {
  test("returns exactly the last N lines, oldest first", async () => {
    const p = log("n.log", Array.from({ length: 10 }, (_, i) => `line ${i}`).join("\n") + "\n");
    const out = await ashlrLogs({ path: p, lines: 3, bypassSummary: true });
    expect(out).toContain("3 lines scanned");
    expect(bodyLines(out)).toEqual(["line 7", "line 8", "line 9"]);
  });

  test("reads across 64 KB chunk boundaries without dropping or splitting lines", async () => {
    const lines = Array.from({ length: 3000 }, (_, i) => `${String(i).padStart(5, "0")} ${"é".repeat(30)}`);
    const p = log("big.log", lines.join("\n") + "\n");
    const out = await ashlrLogs({ path: p, lines: 2500, bypassSummary: true, dedupe: false });
    const body = bodyLines(out);
    expect(body.length).toBe(2500);
    expect(body[0]).toBe(lines[500]);
    expect(body.at(-1)).toBe(lines[2999]);
    expect(out).not.toContain("�");
  });

  test("an empty file renders a header with zero lines", async () => {
    const p = log("empty.log", "");
    const out = await ashlrLogs({ path: p, bypassSummary: true });
    expect(out).toContain("0 lines scanned · 0 errors · 0 warnings");
  });

  test("CRLF logs render without stray carriage returns", async () => {
    const p = log("win.log", "a [INFO] one\r\nb [ERROR] two\r\nb [ERROR] two\r\n");
    const out = await ashlrLogs({ path: p, bypassSummary: true });
    expect(out).not.toContain("\r");
    expect(bodyLines(out)).toEqual(["a [INFO] one", "(2×) b [ERROR] two"]);
  });
});

describe("severity", () => {
  test("counts errors and warnings across bracketed, JSON, logfmt, bare and traceback styles", async () => {
    const p = log(
      "mixed.log",
      [
        "[ERROR] bracketed",
        '{"level":"error","msg":"json"}',
        "level=fatal msg=logfmt",
        "Traceback (most recent call last):",
        "error: lowercase prefix",
        "[WARN] bracketed",
        '{"level":"warning"}',
        "WARNING: bare",
        '{"level":"info","msg":"error appears only as data"}',
        "[DEBUG] noise",
      ].join("\n") + "\n",
    );
    const out = await ashlrLogs({ path: p, bypassSummary: true });
    expect(out).toContain("10 lines scanned · 5 errors · 3 warnings");
  });

  test("level filters keep only the requested severities", async () => {
    const p = log("lv.log", "[ERROR] e1\n[WARN] w1\n[INFO] i1\n[ERROR] e2\n");
    const only = async (level: "error" | "warn" | "error+warn") =>
      bodyLines(await ashlrLogs({ path: p, level, bypassSummary: true }));
    expect(await only("error")).toEqual(["[ERROR] e1", "[ERROR] e2"]);
    expect(await only("warn")).toEqual(["[WARN] w1"]);
    expect(await only("error+warn")).toEqual(["[ERROR] e1", "[WARN] w1", "[ERROR] e2"]);
  });
});

describe("since + dedupe", () => {
  test("since keeps lines at or after the instant and skips lines with no timestamp", async () => {
    const p = log(
      "ts.log",
      [
        "2026-04-14T10:00:00Z [INFO] before",
        "no timestamp here",
        "2026-04-14T12:00:00Z [INFO] at",
        "2026/04/14 13:00:00 [INFO] slashy after",
      ].join("\n") + "\n",
    );
    const out = await ashlrLogs({ path: p, since: "2026-04-14T12:00:00Z", bypassSummary: true });
    const body = bodyLines(out);
    expect(body).toContain("2026-04-14T12:00:00Z [INFO] at");
    expect(body).toContain("2026/04/14 13:00:00 [INFO] slashy after");
    expect(body.join("\n")).not.toContain("before");
    expect(body.join("\n")).not.toContain("no timestamp");
  });

  test("an unparseable since is refused with the bad value", async () => {
    const p = log("x.log", "x\n");
    await expect(ashlrLogs({ path: p, since: "yesterday-ish" })).rejects.toThrow(/'since' is not a parseable ISO timestamp: yesterday-ish/);
  });

  test("dedupe collapses only consecutive repeats; dedupe:false keeps every line", async () => {
    const p = log("d.log", "same\nsame\nsame\nother\nsame\n");
    expect(bodyLines(await ashlrLogs({ path: p, bypassSummary: true }))).toEqual(["(3×) same", "other", "same"]);
    expect(bodyLines(await ashlrLogs({ path: p, dedupe: false, bypassSummary: true }))).toEqual([
      "same", "same", "same", "other", "same",
    ]);
  });
});

describe("paths", () => {
  test("a glob reads only matching files, never directories", async () => {
    log("a.log", "[WARN] a\n");
    log("b.log", "[ERROR] b\n");
    mkdirSync(join(dir, "archive.log"));
    const out = await ashlrLogs({ path: "*.log", cwd: dir, bypassSummary: true });
    expect(out).not.toContain("EISDIR");
    expect(out).not.toContain("read error");
    expect(out).toContain("[ashlr__logs · 2 files]");
    expect(out.split("\n\n---\n\n").length).toBe(2);
  });

  test("relative paths resolve against cwd", async () => {
    log("rel.log", "hello\n");
    const out = await ashlrLogs({ path: "rel.log", cwd: dir, bypassSummary: true });
    expect(out).toContain(join(dir, "rel.log"));
    expect(bodyLines(out)).toEqual(["hello"]);
  });

  test("no match names the requested path", async () => {
    await expect(ashlrLogs({ path: "nope-*.log", cwd: dir })).rejects.toThrow("no files matched: nope-*.log");
    await expect(ashlrLogs({ path: "" })).rejects.toThrow("'path' is required");
  });
});
