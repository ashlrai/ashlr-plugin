import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";

import { isPlainObject, readJsonFile } from "../servers/_json-file";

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
