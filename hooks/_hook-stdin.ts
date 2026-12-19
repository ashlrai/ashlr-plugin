/**
 * Bounded stdin read and timeout race for hooks that must never hang.
 *
 * Two costs this avoids, both measured in hook process wall time:
 *  - A bare `new Promise((r) => setTimeout(r, N))` in a Promise.race keeps the
 *    event loop alive until it fires, so a hook whose work finished at once
 *    still ran for the full N ms (200ms for SubagentStop, 50ms for Stop).
 *  - Touching `process.stdin` makes Bun load its node:stream polyfill (see
 *    readStdin in pretooluse-common.ts). Bun.stdin does not.
 */

import { isatty } from "node:tty";

/** Race `work` against a `ms` ceiling and clear the timer once either side settles. */
export async function raceWithTimeout<T, F>(work: Promise<T>, ms: number, fallback: F): Promise<T | F> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<F>((resolve) => {
        timer = setTimeout(() => resolve(fallback), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** Read all of stdin, giving up after `ms`. Returns "" for a TTY, a timeout or a read error. */
export async function readStdinWithin(ms: number): Promise<string> {
  try {
    if (isatty(0)) return "";
    return (await raceWithTimeout(Bun.stdin.text(), ms, "")).trim();
  } catch {
    return "";
  }
}
