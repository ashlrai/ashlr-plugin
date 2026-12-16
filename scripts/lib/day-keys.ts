/**
 * day-keys — the one "last N UTC day keys" helper for reports that bucket
 * stats.json `byDay` rows onto a fixed trailing window.
 */

/**
 * The last `n` UTC dates ending today, oldest first, as `YYYY-MM-DD` keys.
 * `now` is injectable so tests can pin the window.
 */
export function lastNDayKeys(n: number, now: Date = new Date()): string[] {
  const out: string[] = [];
  for (let i = n - 1; i >= 0; i--) {
    const d = new Date(now);
    d.setUTCDate(d.getUTCDate() - i);
    out.push(d.toISOString().slice(0, 10));
  }
  return out;
}
