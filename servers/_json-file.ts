import { mkdirSync, readFileSync, renameSync, writeFileSync } from "fs";
import { dirname } from "path";

/** True for a non-null, non-array object. */
export function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Read and parse a JSON file. Returns null on a missing file, unreadable file, or invalid JSON. */
export function readJsonFile<T = unknown>(path: string): T | null {
  try {
    return JSON.parse(readFileSync(path, "utf-8")) as T;
  } catch {
    return null;
  }
}

/**
 * Write `value` as JSON to `path` through a per-process temp file and a
 * rename, so a concurrent reader never sees a half-written file. Creates the
 * parent directory. Throws on I/O errors; best-effort callers catch.
 */
export function writeJsonFileAtomic(path: string, value: unknown, space?: number): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, space), "utf-8");
  renameSync(tmp, path);
}
