/**
 * Remove a test's temp directory after subprocesses that used it have exited.
 *
 * Windows deletes files lazily: a file a just-exited process had open, or had
 * memory-mapped (SQLite maps `context.db-shm` in WAL mode), can stay "delete
 * pending" for a moment after the process has been reaped. During that window
 * `rmdir` reports ENOTEMPTY and unlink/open report EBUSY or EPERM, even though
 * no live handle remains. Node's `rmSync` retries these codes via
 * `maxRetries`, but Bun's `rmSync` ignores that option and fails immediately.
 *
 * So on Windows this waits, with a short backoff, until the OS has finished the
 * release. The wait is bounded and the last error is rethrown, so a handle that
 * is really leaked still fails the test. Other platforms delete immediately and
 * never retry.
 */
import { readdirSync, rmSync } from "node:fs";

const TRANSIENT = new Set(["EBUSY", "EPERM", "ENOTEMPTY"]);
const WINDOWS_RELEASE_BOUND_MS = 5_000;

export async function removeTempDir(dir: string): Promise<void> {
  const deadline = performance.now() + (process.platform === "win32" ? WINDOWS_RELEASE_BOUND_MS : 0);
  for (let attempt = 0; ; attempt++) {
    try {
      rmSync(dir, { recursive: true, force: true });
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? "";
      if (process.platform !== "win32" || !TRANSIENT.has(code) || performance.now() >= deadline) {
        let left = "unreadable";
        try { left = JSON.stringify(readdirSync(dir, { recursive: true })); } catch { /* keep the original error */ }
        (error as Error).message += ` (temp dir cleanup after ${attempt + 1} attempt(s); remaining entries: ${left})`;
        throw error;
      }
      await Bun.sleep(Math.min(250, 25 * 2 ** attempt));
    }
  }
}
