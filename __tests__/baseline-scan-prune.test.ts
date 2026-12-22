import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { PRUNE_AFTER_MS, pruneStaleCaches, writeCache } from "../scripts/baseline-scan";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ashlr-baseline-prune-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function put(name: string, ageMs: number): string {
  const p = join(dir, name);
  writeFileSync(p, "{}");
  const t = new Date(Date.now() - ageMs);
  utimesSync(p, t, t);
  return p;
}

describe("pruneStaleCaches", () => {
  test("removes caches older than a week, keeps fresh ones and the keep path", () => {
    const old = put("old.json", PRUNE_AFTER_MS + 60_000);
    const fresh = put("fresh.json", 60_000);
    const keep = put("keep.json", PRUNE_AFTER_MS + 60_000);
    expect(pruneStaleCaches(dir, keep)).toBe(1);
    expect(existsSync(old)).toBe(false);
    expect(existsSync(fresh)).toBe(true);
    expect(existsSync(keep)).toBe(true);
  });

  test("is throttled by the marker file", () => {
    pruneStaleCaches(dir);
    const old = put("old.json", PRUNE_AFTER_MS + 60_000);
    expect(pruneStaleCaches(dir)).toBe(0);
    expect(existsSync(old)).toBe(true);
  });

  test("writeCache prunes siblings", () => {
    const old = put("old.json", PRUNE_AFTER_MS + 60_000);
    writeCache(join(dir, "new.json"), { generatedAt: new Date().toISOString() } as never);
    expect(existsSync(old)).toBe(false);
    expect(existsSync(join(dir, "new.json"))).toBe(true);
  });

  test("a missing directory is not an error", () => {
    expect(pruneStaleCaches(join(dir, "nope"))).toBe(0);
  });
});
