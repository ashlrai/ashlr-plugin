import { closeSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, renameSync, writeFileSync } from "fs";
import { rename, unlink, writeFile } from "fs/promises";
import { basename, dirname, join } from "path";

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

const TAIL_CHUNK_BYTES = 16 * 1024;

/**
 * The last `lineCap` non-blank lines of a text file, read backward from the
 * end in 16 KB chunks and never more than `byteCap` bytes, so the cost does
 * not grow with the file. A row cut off by the byte cap is dropped. Returns []
 * on a missing or unreadable file.
 */
export function tailLines(path: string, lineCap: number, byteCap: number = 256 * 1024): string[] {
  let fd: number | undefined;
  try {
    fd = openSync(path, "r");
    const size = fstatSync(fd).size;
    if (size === 0 || lineCap <= 0 || byteCap <= 0) return [];
    let position = size;
    let bytes = 0;
    let newlineCount = 0;
    const chunks: Buffer[] = [];
    while (position > 0 && bytes < byteCap && newlineCount <= lineCap) {
      const length = Math.min(TAIL_CHUNK_BYTES, position, byteCap - bytes);
      position -= length;
      const chunk = Buffer.allocUnsafe(length);
      if (readSync(fd, chunk, 0, length, position) !== length) return [];
      chunks.unshift(chunk);
      bytes += length;
      for (let i = 0; i < length; i++) if (chunk[i] === 10) newlineCount++;
    }
    let raw = Buffer.concat(chunks).toString("utf8");
    // Starting mid-file means the first bytes are a partial row.
    if (position > 0) {
      const firstNewline = raw.indexOf("\n");
      raw = firstNewline === -1 ? "" : raw.slice(firstNewline + 1);
    }
    return raw.split("\n").filter((line) => line.trim()).slice(-lineCap);
  } catch {
    return [];
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd); } catch { /* best effort */ }
    }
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

/** A unique sibling temp path for staging a write to `path` (same directory, so `rename` stays atomic). */
export function atomicTempPath(path: string): string {
  return join(
    dirname(path),
    `.${basename(path)}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`,
  );
}

/** Remove a staged temp file. Best effort: a cleanup miss must not mask the original write error. */
export async function removeTempFile(path: string): Promise<void> {
  try {
    await unlink(path);
  } catch {
    // Already gone or not removable; nothing useful to report.
  }
}

/** Write `content` to `path` through a unique temp file and a rename. The temp file is removed on failure. */
export async function writeFileAtomic(path: string, content: string): Promise<void> {
  const tempPath = atomicTempPath(path);
  try {
    await writeFile(tempPath, content, "utf-8");
    await rename(tempPath, path);
  } catch (err) {
    await removeTempFile(tempPath);
    throw err;
  }
}
