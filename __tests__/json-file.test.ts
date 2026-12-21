import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";

import { atomicTempPath, isPlainObject, readJsonFile, removeTempFile, tailLines, writeFileAtomic, writeJsonFileAtomic } from "../servers/_json-file";

describe("readJsonFile", () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "json-file-")); });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

  test("parses valid JSON", () => {
    const p = join(dir, "ok.json");
    writeFileSync(p, '{"a":1}');
    expect(readJsonFile<{ a: number }>(p)).toEqual({ a: 1 });
  });

  test("returns null for a missing file", () => {
    expect(readJsonFile(join(dir, "missing.json"))).toBeNull();
  });

  test("returns null for invalid JSON", () => {
    const p = join(dir, "bad.json");
    writeFileSync(p, "{nope");
    expect(readJsonFile(p)).toBeNull();
  });

  test("returns null when the path is a directory", () => {
    expect(readJsonFile(dir)).toBeNull();
  });
});

describe("isPlainObject", () => {
  test("accepts objects only", () => {
    expect(isPlainObject({})).toBe(true);
    expect(isPlainObject([])).toBe(false);
    expect(isPlainObject(null)).toBe(false);
    expect(isPlainObject("x")).toBe(false);
    expect(isPlainObject(1)).toBe(false);
  });
});

describe("writeJsonFileAtomic", () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "json-file-")); });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

  test("creates the parent directory and writes compact JSON", () => {
    const p = join(dir, "a", "b", "state.json");
    writeJsonFileAtomic(p, { n: 1, list: [1, 2] });
    expect(readFileSync(p, "utf-8")).toBe('{"n":1,"list":[1,2]}');
  });

  test("indents when a space count is given", () => {
    const p = join(dir, "state.json");
    writeJsonFileAtomic(p, { n: 1 }, 2);
    expect(readFileSync(p, "utf-8")).toBe('{\n  "n": 1\n}');
  });

  test("replaces an existing file and leaves no temp file behind", () => {
    const p = join(dir, "state.json");
    writeJsonFileAtomic(p, { n: 1 });
    writeJsonFileAtomic(p, { n: 2 });
    expect(readJsonFile<{ n: number }>(p)).toEqual({ n: 2 });
    expect(readdirSync(dir)).toEqual(["state.json"]);
  });

  test("throws when the parent path is a file", () => {
    const blocker = join(dir, "blocker");
    writeFileSync(blocker, "x");
    expect(() => writeJsonFileAtomic(join(blocker, "state.json"), {})).toThrow();
  });
});

describe("writeFileAtomic", () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "json-file-")); });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

  test("replaces the file and leaves no temp file behind", async () => {
    const p = join(dir, "a.txt");
    await writeFileAtomic(p, "one");
    await writeFileAtomic(p, "two");
    expect(readFileSync(p, "utf-8")).toBe("two");
    expect(readdirSync(dir)).toEqual(["a.txt"]);
  });

  test("rejects and cleans up when the parent is missing", async () => {
    await expect(writeFileAtomic(join(dir, "nope", "a.txt"), "x")).rejects.toThrow();
    expect(readdirSync(dir)).toEqual([]);
  });

  test("atomicTempPath is a unique sibling and removeTempFile tolerates a missing file", async () => {
    const p = join(dir, "a.txt");
    const t1 = atomicTempPath(p);
    expect(t1).not.toBe(atomicTempPath(p));
    expect(t1.startsWith(dir)).toBe(true);
    await removeTempFile(t1);
  });
});

describe("tailLines", () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "json-file-tail-")); });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

  test("returns [] for a missing file, an empty file, a directory, and a zero cap", () => {
    const p = join(dir, "empty.log");
    writeFileSync(p, "");
    expect(tailLines(join(dir, "missing.log"), 3)).toEqual([]);
    expect(tailLines(p, 3)).toEqual([]);
    expect(tailLines(dir, 3)).toEqual([]);
    writeFileSync(p, "a\n");
    expect(tailLines(p, 0)).toEqual([]);
    expect(tailLines(p, 3, 0)).toEqual([]);
  });

  test("returns the whole file when it has fewer lines than the cap", () => {
    const p = join(dir, "short.log");
    writeFileSync(p, "a\nb\n");
    expect(tailLines(p, 3)).toEqual(["a", "b"]);
  });

  test("returns the last lines in order, with or without a final newline, skipping blanks", () => {
    const p = join(dir, "lines.log");
    writeFileSync(p, "a\nb\n\n  \nc\nd\ne");
    expect(tailLines(p, 3)).toEqual(["c", "d", "e"]);
    writeFileSync(p, "a\nb\nc\nd\ne\n");
    expect(tailLines(p, 3)).toEqual(["c", "d", "e"]);
  });

  test("matches a whole-file read on a log far larger than one chunk", () => {
    const p = join(dir, "big.log");
    const all = Array.from({ length: 20_000 }, (_, i) => JSON.stringify({ i, pad: "x".repeat(i % 97) }));
    writeFileSync(p, all.join("\n") + "\n");
    expect(tailLines(p, 3)).toEqual(all.slice(-3));
    expect(tailLines(p, 700)).toEqual(all.slice(-700));
  });

  test("keeps multi-byte text intact across the cut", () => {
    const p = join(dir, "utf8.log");
    const all = Array.from({ length: 3000 }, (_, i) => `${i} · héllo — 日本語`);
    writeFileSync(p, all.join("\n") + "\n");
    expect(tailLines(p, 5)).toEqual(all.slice(-5));
  });

  test("never reads past the byte cap and drops the row it cut", () => {
    const p = join(dir, "capped.log");
    writeFileSync(p, `${"x".repeat(5000)}\nlast\n`);
    expect(tailLines(p, 3, 1000)).toEqual(["last"]);
    // A single row longer than the cap has no complete line to return.
    writeFileSync(p, "y".repeat(5000));
    expect(tailLines(p, 3, 1000)).toEqual([]);
  });
});
