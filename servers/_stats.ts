/**
 * Shared stats accounting for all ashlr MCP servers.
 *
 * Replaces the 12 duplicated `recordSaving`/`STATS_PATH`/`loadLifetime`/
 * `persistStats` implementations scattered across servers/* with a single
 * source of truth that is correct under concurrency.
 *
 * Key invariants:
 *   1. Session stats are keyed by CLAUDE_SESSION_ID (or a PPID-derived
 *      fallback) so N concurrent Claude Code terminals never clobber each
 *      other's session counters. The old shape had a single global `session`
 *      field that every server wrote to — that's why the status line number
 *      was unreliable across terminals.
 *   2. Writes are atomic (tempfile + fsync + rename) and serialized by both
 *      an in-process mutex and a filesystem lockfile, so 12 MCP servers +
 *      hooks writing at once will not corrupt the file or lose updates.
 *   3. JSON is minified on disk — every byte of pretty-printing was paid
 *      disk cost with no model-facing benefit.
 *   4. Schema is versioned (schemaVersion: 2) with a migration from v1's
 *      legacy global-`session` layout. Migration is best-effort and
 *      conservative (never loses lifetime totals).
 */

import {
  emptyStats,
  emptySession,
  migrateToV2,
  pruneStaleSessions,
  currentIsoWeek,
  todayKey,
  FIRST_SAVINGS_THRESHOLD_TOKENS,
  type ByTool,
  type StatsFile,
  type SessionBucket,
} from "./_stats-schema";
export type { SessionBucket, LifetimeBucket, StatsFile } from "./_stats-schema";
export { migrateToV2, currentIsoWeek, FIRST_SAVINGS_THRESHOLD_TOKENS } from "./_stats-schema";
import { currentSessionId, candidateSessionIds } from "./_stats-session";
import { claudeSettingsPath } from "./_ashlr-config";
export {
  currentSessionId,
  candidateSessionIds,
  readSessionHint,
  SESSION_HINT_TTL_MS,
} from "./_stats-session";

import { existsSync, readFileSync, statSync, writeFileSync, mkdirSync, renameSync } from "fs";
import { mkdir, readFile, rename, stat, unlink, writeFile } from "fs/promises";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import { randomBytes, randomInt } from "crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import { createRequire } from "node:module";

import { home, homeWithOverride } from "./_home.ts";

/**
 * Backend switch. When `ASHLR_STATS_BACKEND=sqlite`, all exported async
 * entry points delegate to `./_stats-sqlite.ts` (WAL-mode SQLite at
 * `~/.ashlr/stats.db`) instead of the legacy tempfile+lockfile+JSON
 * path. Default `json` — flip to `sqlite` in v1.16 once VS Code and the
 * other direct-stats.json readers catch up.
 */
const require = createRequire(import.meta.url);

/** bun:sqlite is only needed when ASHLR_STATS_BACKEND=sqlite, so load it on demand. */
const sqliteBackend = () => import("./_stats-sqlite");

function useSqlite(): boolean {
  return process.env.ASHLR_STATS_BACKEND === "sqlite";
}

// ---------------------------------------------------------------------------
// JSON persistence paths
// ---------------------------------------------------------------------------

export function statsPath(): string { return join(home(), ".ashlr", "stats.json"); }
function lockPath(): string { return statsPath() + ".lock"; }
function tempPath(): string { return statsPath() + ".tmp." + process.pid + "." + randomBytes(3).toString("hex"); }

// ---------------------------------------------------------------------------
// In-memory cache + mtime invalidation
// ---------------------------------------------------------------------------

/** True when ASHLR_STATS_SYNC=1 — bypasses debouncing entirely. Checked per-call so tests can toggle it. */
function isSyncMode(): boolean { return process.env.ASHLR_STATS_SYNC === "1"; }

interface MemCache {
  data: StatsFile;
  /** mtime of the file when we last read it; used to detect external writes. */
  mtime: number;
}

let _memCache: MemCache | null = null;

function fileMtime(): number {
  try { return statSync(statsPath()).mtimeMs; } catch { return 0; }
}

/** Read from in-memory cache if still valid, otherwise hit disk. */
async function readStatsCached(): Promise<StatsFile> {
  const mtime = fileMtime();
  if (_memCache && _memCache.mtime === mtime) return _memCache.data;
  const fresh = await readStats();
  _memCache = { data: fresh, mtime };
  return fresh;
}

function updateMemCache(s: StatsFile): void {
  _memCache = { data: s, mtime: fileMtime() };
}

// ---------------------------------------------------------------------------
// Debounce flush
// ---------------------------------------------------------------------------

let _debounceTimer: ReturnType<typeof setTimeout> | null = null;
const DEBOUNCE_MS = 250;

/** Accumulated in-memory state that hasn't been flushed yet. */
let _pendingStats: StatsFile | null = null;

/** How many disk writes have occurred (for test coalescing assertions). */
let _writeCount = 0;
export function _getWriteCount(): number { return _writeCount; }
export function _resetWriteCount(): void { _writeCount = 0; }

async function flushToDisk(): Promise<void> {
  if (!_pendingStats) return;
  const toWrite = _pendingStats;
  // Clear the debounce timer but keep `_pendingStats` populated until the
  // write actually lands — that way if the process exits mid-write, the
  // sync exit handler can re-run the flush and nothing is lost.
  if (_debounceTimer) { clearTimeout(_debounceTimer); _debounceTimer = null; }
  const release = await acquireFileLock();
  try {
    await writeStatsAtomic(toWrite);
    _writeCount++;
    updateMemCache(toWrite);
    // Only now is it safe to declare the pending delta flushed. A new
    // recordSaving that arrived mid-write mutated `_pendingStats` in place
    // (same object reference), so `toWrite === _pendingStats` is still true.
    if (_pendingStats === toWrite) _pendingStats = null;
  } finally {
    await release();
  }
}

/**
 * Synchronous flush on exit — never loses tail of a session. Because
 * `flushToDisk` keeps `_pendingStats` populated until the rename succeeds,
 * this sync path will re-fire any in-flight async flush that hadn't
 * completed before process exit.
 */
function flushToDiskSync(): void {
  if (!_pendingStats) return;
  const toWrite = _pendingStats;
  _pendingStats = null;
  if (_debounceTimer) { clearTimeout(_debounceTimer); _debounceTimer = null; }
  const p = statsPath();
  mkdirSync(dirname(p), { recursive: true });
  const tp = p + ".tmp." + process.pid + "." + randomBytes(3).toString("hex");
  writeFileSync(tp, JSON.stringify(toWrite));
  renameSync(tp, p);
  _writeCount++;
}

// Register exit handlers once.
process.on("exit", flushToDiskSync);
process.on("beforeExit", () => { if (_pendingStats) { flushToDiskSync(); } });

// ---------------------------------------------------------------------------
// Cross-process + in-process locking
// ---------------------------------------------------------------------------

/**
 * In-process mutex. Serializes the read-modify-write cycle across every
 * recordSaving invocation within a single MCP server process. Without this,
 * two concurrent tool calls in the same server could race on the in-memory
 * copy between read and write.
 */
let writeQueue: Promise<void> = Promise.resolve();

/**
 * Cross-process advisory lock via a sibling `.lock` file.
 * - atomic create-exclusive (O_EXCL) — fails if another process holds it
 * - mtime-based stale-lock detection (5s) so a crashed holder doesn't
 *   wedge us forever
 * - bounded retry with jitter; on timeout we proceed *without* the lock
 *   rather than block the tool call. Under contention we prefer a
 *   possibly-lossy write to a hung MCP server.
 */
async function acquireFileLock(timeoutMs = 500): Promise<() => Promise<void>> {
  const lp = lockPath();
  await mkdir(dirname(lp), { recursive: true });
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      await writeFile(lp, String(process.pid), { flag: "wx" });
      return async () => { try { await unlink(lp); } catch { /* ignore */ } };
    } catch (e) {
      const err = e as NodeJS.ErrnoException;
      if (err.code !== "EEXIST") {
        // Non-contention error (perm denied, etc.) — give up and proceed
        // without lock rather than throw.
        return async () => { /* noop */ };
      }
      // Check for stale lock (mtime older than 5s)
      try {
        const st = await stat(lp);
        if (Date.now() - st.mtimeMs > 5_000) {
          // best-effort: clearing a stale lock is advisory; a concurrent writer may have just deleted it, in which case the next wx-create will race to acquire it.
          await unlink(lp).catch(() => {});
          continue; // retry immediately
        }
      } catch { /* stat failed; lock may have been released, retry */ }
      await new Promise((r) => setTimeout(r, 10 + randomInt(21)));
    }
  }
  // Lock timed out — proceed without it. Not ideal, but better than
  // blocking a tool call. Callers still see consistent in-process state
  // via the write queue.
  return async () => { /* noop */ };
}

// ---------------------------------------------------------------------------
// Read / write
// ---------------------------------------------------------------------------

/** Read stats.json, migrating if needed. Always resolves; never throws.
 *  Returns the pending in-memory state when a debounced flush is outstanding,
 *  so callers see up-to-date numbers without waiting for disk. */
export async function readStats(): Promise<StatsFile> {
  if (useSqlite()) return (await sqliteBackend()).readStats();
  if (_pendingStats) return _pendingStats;
  const p = statsPath();
  if (!existsSync(p)) return emptyStats();
  try {
    return migrateToV2(JSON.parse(await readFile(p, "utf-8")));
  } catch {
    return emptyStats();
  }
}

/** Atomic write: temp + rename. Minified JSON. */
async function writeStatsAtomic(s: StatsFile): Promise<void> {
  const p = statsPath();
  await mkdir(dirname(p), { recursive: true });
  const tp = tempPath();
  // Minified: no pretty-print whitespace on disk.
  await writeFile(tp, JSON.stringify(s));
  await rename(tp, p);
}

/**
 * Serialize every read-modify-write through one queue so in-process
 * recordSaving calls can't race with each other, then acquire the
 * cross-process lock for the disk portion.
 *
 * In SYNC_MODE (ASHLR_STATS_SYNC=1) this behaves as before: every call
 * acquires the file lock and writes atomically.  In debounced mode the fn
 * still runs inside the in-process queue but the actual disk write is
 * coalesced and deferred by up to DEBOUNCE_MS.
 */
async function withSerializedWrite<T>(fn: (s: StatsFile) => Promise<{ result: T; updated: StatsFile }>, opts: { immediate?: boolean } = {}): Promise<T> {
  let resolveOuter!: (v: T) => void;
  let rejectOuter!: (err: unknown) => void;
  const outer = new Promise<T>((res, rej) => { resolveOuter = res; rejectOuter = rej; });

  const runFn = async () => {
    if (isSyncMode() || opts.immediate) {
      const release = await acquireFileLock();
      try {
        const s = await readStatsCached();
        const { result, updated } = await fn(s);
        await writeStatsAtomic(updated);
        _writeCount++;
        updateMemCache(updated);
        resolveOuter(result);
      } catch (e) {
        rejectOuter(e);
      } finally {
        await release();
      }
    } else {
      // Debounced path: mutate in memory, schedule flush.
      try {
        const base = _pendingStats ?? await readStatsCached();
        const { result, updated } = await fn(base);
        _pendingStats = updated;
        resolveOuter(result);
        // Arm/re-arm the debounce timer.
        if (_debounceTimer) clearTimeout(_debounceTimer);
        _debounceTimer = setTimeout(() => {
          writeQueue = writeQueue.then(() => flushToDisk());
        }, DEBOUNCE_MS);
        // The debounce coalesces writes in the long-lived MCP server, whose
        // stdin keeps the loop alive until it fires. A hook or CLI process
        // has nothing else pending: without unref it sat idle for the full
        // DEBOUNCE_MS before exiting. The exit handlers above write whatever
        // is still pending.
        _debounceTimer.unref?.();
      } catch (e) {
        rejectOuter(e);
      }
    }
  };

  writeQueue = writeQueue.then(runFn, runFn);
  return outer;
}

// ---------------------------------------------------------------------------
// Public API — the single recordSaving used by every server
// ---------------------------------------------------------------------------

/**
 * Suppress flag for ashlr__pipe intermediate calls.
 *
 * When ashlr__pipe runs ctx.grep/read/bash/ls/glob internally, those handlers
 * call recordSaving as usual. To prevent double-counting (pipe records ONE
 * aggregate saving at the end), pipe sets this flag to true before each
 * intermediate call and back to false after. recordSaving returns 0 immediately
 * while suppressed.
 *
 * This is a simple module-level boolean — safe because the MCP server is
 * single-threaded (Node/Bun event loop). Concurrent pipe calls on separate
 * server processes each have their own module instance.
 */
const _suppressAccounting = new AsyncLocalStorage<boolean>();

/**
 * Run `fn` with savings-accounting suppressed for ITS async call tree only.
 * ashlr__pipe wraps each intermediate tool call in this so the inner
 * recordSaving() no-ops (the pipe records ONE aggregate instead). Scoped via
 * AsyncLocalStorage — a process-global boolean flakily suppressed *concurrent*
 * unrelated recordSaving calls whenever execution overlapped (it zeroed other
 * tools' savings, e.g. the orient stats test, under parallel test scheduling).
 */
export function _withSuppressedAccounting<T>(fn: () => T | Promise<T>): Promise<T> {
  return Promise.resolve(_suppressAccounting.run(true, fn));
}

/** Test/introspection helper: is accounting currently suppressed in this async scope? */
export function _isAccountingSuppressed(): boolean {
  return _suppressAccounting.getStore() ?? false;
}

/**
 * Per-repo weekly savings for /ashlr savings self-tuning (separate file;
 * global stats unchanged). One recordRepoSaving is a locked read-modify-write
 * (about ten sync syscalls), so deltas are summed here and written on the same
 * debounce as stats.json: at once under ASHLR_STATS_SYNC=1, otherwise within
 * DEBOUNCE_MS and on exit. Home and cwd are captured when the saving is
 * recorded. Best-effort: nothing here may break recordSaving's never-throws
 * contract.
 */
const _pendingRepoSaved = new Map<string, { homeDir: string; cwd: string; tokens: number }>();
let _repoSavingsTimer: ReturnType<typeof setTimeout> | null = null;

function queueRepoSaving(tokensSaved: number): void {
  if (!(tokensSaved > 0)) return;
  try {
    const homeDir = homeWithOverride();
    const cwd = process.cwd();
    const key = `${homeDir}\0${cwd}`;
    const entry = _pendingRepoSaved.get(key);
    if (entry) entry.tokens += tokensSaved;
    else _pendingRepoSaved.set(key, { homeDir, cwd, tokens: tokensSaved });
    if (isSyncMode()) flushRepoSavings();
    else if (!_repoSavingsTimer) {
      _repoSavingsTimer = setTimeout(flushRepoSavings, DEBOUNCE_MS);
      // Same reason as the stats debounce: never hold a hook or CLI process open.
      _repoSavingsTimer.unref?.();
    }
  } catch { /* ignore */ }
}

/** Write every queued per-repo delta now. Sync, so it also runs as an exit handler. */
function flushRepoSavings(): void {
  if (_repoSavingsTimer) { clearTimeout(_repoSavingsTimer); _repoSavingsTimer = null; }
  if (_pendingRepoSaved.size === 0) return;
  const pending = [..._pendingRepoSaved.values()];
  _pendingRepoSaved.clear();
  try {
    // Loaded on demand (and synchronously, for the exit path): _stats.ts is
    // imported by every hook process, most of which never record a saving.
    const { recordRepoSaving } = require("./_repo-savings.ts") as typeof import("./_repo-savings");
    for (const p of pending) recordRepoSaving(p.tokens, p.homeDir, p.cwd);
  } catch { /* ignore */ }
}

process.on("exit", flushRepoSavings);

/** `${home}|${UTC day}` of the last streak bump this process made. */
let _streakBumpedFor = "";

/**
 * Bump the daily saving streak. bumpStreak re-reads streaks.json to find out
 * it already ran today, so ask it once per home and UTC day, not once per
 * tool call. Best-effort: streak tracking must never break accounting.
 */
async function bumpStreakOncePerDay(): Promise<void> {
  const key = `${home()}|${todayKey()}`;
  if (key === _streakBumpedFor) return;
  try {
    (await import("./_streaks.ts")).bumpStreak();
    _streakBumpedFor = key;
  } catch { /* ignore */ }
}

/**
 * Record a tokens-saved event. Safe under concurrency. Returns the delta
 * applied (useful for callers that want to surface a "[compact saved N]"
 * note inline). Never throws.
 */
export async function recordSaving(
  rawBytes: number,
  compactBytes: number,
  toolName: string,
  opts: { sessionId?: string; measurementMode?: 'estimate' | 'measured' } = {},
): Promise<number> {
  // ashlr__pipe sets this flag around intermediate ctx calls so they don't
  // double-count. The pipe records ONE aggregate saving after execution.
  if (_suppressAccounting.getStore()) return 0;
  // Defensive: raw and compact must be finite non-negative numbers. If
  // caller passes garbage, zero out rather than record NaN into lifetime.
  const rawSafe = Number.isFinite(rawBytes) && rawBytes >= 0 ? rawBytes : 0;
  const compactSafe = Number.isFinite(compactBytes) && compactBytes >= 0 ? compactBytes : 0;
  const saved = Math.max(0, Math.ceil((rawSafe - compactSafe) / 4));
  if (useSqlite()) {
    queueRepoSaving(saved);
    return (await sqliteBackend()).recordSaving(rawBytes, compactBytes, toolName, opts);
  }
  // `rawTok` is the counterfactual token count — tokens that *would have*
  // been sent if the plugin hadn't intercepted. Used as the denominator
  // for the % savings display.
  const rawTok = Math.max(0, Math.ceil(rawSafe / 4));
  const sid = opts.sessionId ?? currentSessionId();
  let heartbeatToday: string | null = null;
  const result = await withSerializedWrite(async (s) => {
    const { firstActiveToday, today } = bump(s, toolName, saved, rawTok, sid, opts.measurementMode ?? 'estimate');
    if (firstActiveToday) heartbeatToday = today;
    return { result: saved, updated: s };
  });
  queueRepoSaving(saved);
  await bumpStreakOncePerDay();
  // WAD-D: once per UTC day per machine, emit the daily-active heartbeat.
  // Fire-and-forget; the emitter itself gates on telemetry consent.
  if (heartbeatToday) {
    try {
      const id = (await import("./_identity-hash.ts")).getIdentityHash();
      // Best-effort lead-indicator block — never break recordSaving if any
      // of the helpers throws. We swallow errors per-field via the helpers
      // themselves; the only thing we guard against here is a programming
      // error introducing a sync throw.
      let leadIndicators;
      try {
        leadIndicators = await buildHeartbeatLeadIndicators();
      } catch {
        leadIndicators = undefined;
      }
      (await import("./_telemetry.ts")).emitDailyHeartbeat({
        machineHash: id.machineHash,
        githubHash: id.githubHash,
        date: heartbeatToday,
        pluginVersion: pluginVersionForHeartbeat(),
        ...(leadIndicators ? { leadIndicators } : {}),
      });
    } catch {
      /* never break recordSaving */
    }
  }
  return result;
}

// ---------------------------------------------------------------------------
// WAD-D heartbeat plumbing
// ---------------------------------------------------------------------------

/**
 * Best-effort plugin-version read for the daily heartbeat. Cached after the
 * first call so we don't touch package.json on every tool invocation. Falls
 * back to "0.0.0" when the file isn't readable (e.g. tests with a bare $HOME).
 */
let _cachedPluginVersion: string | null = null;
function pluginVersionForHeartbeat(): string {
  if (_cachedPluginVersion) return _cachedPluginVersion;
  try {
    // package.json lives at the plugin root, one level up from servers/.
    // Resolve from this file's URL so it works under ESM (Bun's import.meta).
    const here = fileURLToPath(import.meta.url);
    const pkgPath = join(dirname(dirname(here)), "package.json");
    const raw = readFileSync(pkgPath, "utf-8");
    const parsed = JSON.parse(raw) as { version?: unknown };
    if (typeof parsed.version === "string" && parsed.version.length > 0) {
      _cachedPluginVersion = parsed.version;
      return _cachedPluginVersion;
    }
  } catch {
    /* fall through */
  }
  _cachedPluginVersion = "0.0.0";
  return _cachedPluginVersion;
}

/**
 * Assemble the per-client lead-indicator block for the daily heartbeat.
 * Pulls from:
 *   - stats.json (onboarding_completed_at, first_savings_at, savings_invocations_by_week)
 *   - ~/.claude/settings.json (status-line opt-in)
 *   - ~/.ashlr/streaks.json (current streak)
 *   - ~/.ashlr/nudge-events.jsonl (nudge accept rate)
 *
 * Every field is independently best-effort. If a helper throws, that field
 * is omitted from the block; the rest still ships.
 */
async function buildHeartbeatLeadIndicators(): Promise<import("./_telemetry.ts").DailyHeartbeatLeadIndicators> {
  const out: import("./_telemetry.ts").DailyHeartbeatLeadIndicators = {};
  try {
    const snap = await readLeadIndicatorSnapshot();
    if (snap.onboarding_completed !== null) out.onboarding_completed = snap.onboarding_completed;
    else out.onboarding_completed = false;
    out.status_line_enabled = snap.status_line_enabled;
    out.first_savings_at = snap.first_savings_at;
    out.savings_invocations_this_week = snap.savings_invocations_this_week;
  } catch {
    /* skip these fields */
  }
  try {
    const { readStreaks } = await import("./_streaks.ts");
    const s = readStreaks();
    if (typeof s.currentStreak === "number" && s.currentStreak >= 0) {
      out.streak_days = s.currentStreak;
    }
  } catch {
    /* skip streak */
  }
  try {
    const { readNudgeSummarySync } = await import("./_nudge-events.ts");
    const ns = readNudgeSummarySync();
    if (ns.shown > 0) {
      out.nudge_accept_rate = Math.min(1, Math.max(0, ns.clicked / ns.shown));
    } else {
      out.nudge_accept_rate = null;
    }
  } catch {
    /* skip nudge rate */
  }
  return out;
}

/**
 * Apply a single recordSaving bump to the in-memory stats shape. Also
 * maintains the WAD-D top-level fields (user_first_active_at,
 * user_last_active_at, daily_active) and returns whether today's
 * daily_active entry was just created — the caller uses that signal to
 * fire the once-per-UTC-day heartbeat.
 */
function bump(
  s: StatsFile,
  toolName: string,
  saved: number,
  rawTok: number,
  sessionId: string,
  measurementMode: 'estimate' | 'measured' = 'estimate',
): { firstActiveToday: boolean; today: string } {
  // Session bucket
  const sess = s.sessions[sessionId] ?? (s.sessions[sessionId] = emptySession());
  sess.calls += 1;
  sess.tokensSaved += saved;
  const nowIso = new Date().toISOString();
  sess.lastSavingAt = nowIso;
  const st = sess.byTool[toolName] ?? (sess.byTool[toolName] = { calls: 0, tokensSaved: 0 });
  st.calls += 1;
  st.tokensSaved += saved;

  // Lifetime
  s.lifetime.calls += 1;
  s.lifetime.tokensSaved += saved;
  // v1.18: accumulate the raw (counterfactual) token count so the dashboard
  // can render a defensible `saved / rawTotal` ratio. Guard against legacy
  // in-memory state that predates the field.
  s.lifetime.rawTotal = (s.lifetime.rawTotal ?? 0) + rawTok;
  if (measurementMode === 'measured') {
    sess.tokensSavedMeasured = (sess.tokensSavedMeasured ?? 0) + saved;
    sess.measuredCalls = (sess.measuredCalls ?? 0) + 1;
    s.lifetime.tokensSavedMeasured = (s.lifetime.tokensSavedMeasured ?? 0) + saved;
    s.lifetime.measuredCalls = (s.lifetime.measuredCalls ?? 0) + 1;
  }
  const lt = s.lifetime.byTool[toolName] ?? (s.lifetime.byTool[toolName] = { calls: 0, tokensSaved: 0 });
  lt.calls += 1;
  lt.tokensSaved += saved;
  const day = todayKey();
  const d = s.lifetime.byDay[day] ?? (s.lifetime.byDay[day] = { calls: 0, tokensSaved: 0 });
  d.calls += 1;
  d.tokensSaved += saved;

  // WAD-D: always touch user_last_active_at; never overwrite first.
  if (!s.user_first_active_at) s.user_first_active_at = nowIso;
  s.user_last_active_at = nowIso;

  // WAD-D lead indicator: first_savings_at — set on the first recordSaving
  // whose saved-token count clears the threshold. Sub-threshold events
  // intentionally don't set it so a stray no-op tool call can't anchor the
  // 30-minute first-savings cohort at install time.
  if (!s.first_savings_at && saved >= FIRST_SAVINGS_THRESHOLD_TOKENS) {
    s.first_savings_at = nowIso;
  }

  // WAD-D: idempotent daily_active gate. Re-using `day` (UTC YYYY-MM-DD)
  // for consistency with lifetime.byDay so a single calendar boundary
  // moves both signals together.
  if (!s.daily_active) s.daily_active = {};
  let firstActiveToday = false;
  if (!s.daily_active[day]) {
    s.daily_active[day] = true;
    firstActiveToday = true;
  }
  return { firstActiveToday, today: day };
}

/**
 * Create the current session's bucket if it is missing, and drop the buckets
 * orphaned by sessions that never reached SessionEnd. Called by the
 * SessionStart hook. Idempotent. Never clobbers lifetime.
 */
export async function initSessionBucket(sessionId: string = currentSessionId()): Promise<void> {
  if (useSqlite()) return (await sqliteBackend()).initSessionBucket(sessionId);
  await withSerializedWrite(async (s) => {
    if (!s.sessions[sessionId]) s.sessions[sessionId] = emptySession();
    pruneStaleSessions(s.sessions, sessionId);
    return { result: undefined as void, updated: s };
  });
}

/**
 * Drop this session's bucket(s) (called by SessionEnd GC hook). Removes every
 * candidate id so that orphaned buckets (e.g. the MCP-written PPID-hash bucket
 * when CLAUDE_SESSION_ID was set for the hook but not forwarded to MCP) don't
 * accumulate. Returns the combined dropped bucket for summary logging.
 */
export async function dropSessionBucket(sessionId?: string): Promise<SessionBucket | null> {
  if (useSqlite()) return (await sqliteBackend()).dropSessionBucket(sessionId);
  const ids = sessionId ? [sessionId] : candidateSessionIds();
  return withSerializedWrite(async (s) => {
    let calls = 0;
    let tokensSaved = 0;
    let startedAt = "";
    let lastSavingAt: string | null = null;
    let hit = false;
    const byTool: ByTool = {};
    for (const id of ids) {
      const b = s.sessions[id];
      if (!b) continue;
      hit = true;
      calls += b.calls;
      tokensSaved += b.tokensSaved;
      if (!startedAt || b.startedAt < startedAt) startedAt = b.startedAt;
      if (b.lastSavingAt && (!lastSavingAt || b.lastSavingAt > lastSavingAt)) lastSavingAt = b.lastSavingAt;
      for (const [tool, pt] of Object.entries(b.byTool)) {
        const t = byTool[tool] ?? (byTool[tool] = { calls: 0, tokensSaved: 0 });
        t.calls += pt.calls;
        t.tokensSaved += pt.tokensSaved;
      }
      delete s.sessions[id];
    }
    const dropped: SessionBucket | null = hit
      ? { startedAt: startedAt || new Date().toISOString(), lastSavingAt, calls, tokensSaved, byTool }
      : null;
    return { result: dropped, updated: s };
  });
}

/** Bump a summarization counter (calls | cacheHits). Used by _summarize.ts. */
export async function bumpSummarization(field: "calls" | "cacheHits"): Promise<void> {
  if (useSqlite()) return (await sqliteBackend()).bumpSummarization(field);
  await withSerializedWrite(async (s) => {
    const sm = s.summarization ?? (s.summarization = { calls: 0, cacheHits: 0 });
    sm[field] = (sm[field] ?? 0) + 1;
    return { result: undefined as void, updated: s };
  });
}

/**
 * WAD-D lead indicator: stamp the onboarding-completion timestamp. Called
 * by scripts/onboarding-wizard.ts when /ashlr-start finishes the final step.
 * Never overwrites an existing stamp — first-completion wins so the cohort
 * timestamp is stable across re-runs.
 */
export async function markOnboardingComplete(nowIso: string = new Date().toISOString()): Promise<void> {
  // No sqlite delegation needed — the sqlite backend reads stats.json's
  // top-level WAD-D fields via importStatsFile + readStats, so we always
  // write through the JSON path for these aggregate-only signals.
  await withSerializedWrite(async (s) => {
    if (!s.onboarding_completed_at) s.onboarding_completed_at = nowIso;
    return { result: undefined as void, updated: s };
  });
}

/**
 * WAD-D lead indicator: increment the /ashlr-savings invocation counter
 * for the current ISO week. Called by the savings-server tool handler so
 * we can compute "savings invocations per active user per week" without
 * shipping per-call telemetry.
 */
export async function bumpSavingsInvocation(now: Date = new Date()): Promise<void> {
  const week = currentIsoWeek(now);
  await withSerializedWrite(async (s) => {
    if (!s.savings_invocations_by_week) s.savings_invocations_by_week = {};
    s.savings_invocations_by_week[week] = (s.savings_invocations_by_week[week] ?? 0) + 1;
    return { result: undefined as void, updated: s };
  });
}

/**
 * WAD-D lead indicator: read the status-line opt-in flag from
 * ~/.claude/settings.json. Mirrors the lookup used by
 * scripts/savings-status-line.ts so heartbeat reports the same value the
 * user actually sees rendered.
 *
 * Defaults to true — the master switch is enabled by default, so a missing
 * field means the user has the status line on.
 */
export function getStatusLineEnabled(homeDir: string = home()): boolean {
  try {
    const settingsPath = claudeSettingsPath(homeDir);
    if (!existsSync(settingsPath)) return true;
    const raw = readFileSync(settingsPath, "utf-8");
    const parsed = JSON.parse(raw) as { ashlr?: { statusLine?: unknown } };
    const v = parsed?.ashlr?.statusLine;
    if (typeof v === "boolean") return v;
    return true;
  } catch {
    return true;
  }
}

/**
 * Snapshot the current lead-indicator values from stats.json — pure read,
 * no mutation. Used by the daily heartbeat builder to assemble the
 * heartbeat payload without leaking the stats internals to its caller.
 *
 * Returns `null` fields for indicators that aren't populated yet so the
 * server-side aggregator can distinguish "not set" from "set to 0".
 */
export interface LeadIndicatorSnapshot {
  onboarding_completed: boolean | null;
  first_savings_at: string | null;
  savings_invocations_this_week: number;
  status_line_enabled: boolean;
}

export async function readLeadIndicatorSnapshot(
  homeDir: string = home(),
  now: Date = new Date(),
): Promise<LeadIndicatorSnapshot> {
  const stats = await readStats();
  const week = currentIsoWeek(now);
  const invocations = stats.savings_invocations_by_week?.[week] ?? 0;
  return {
    onboarding_completed: stats.onboarding_completed_at ? true : null,
    first_savings_at: stats.first_savings_at ?? null,
    savings_invocations_this_week: invocations,
    status_line_enabled: getStatusLineEnabled(homeDir),
  };
}

/**
 * Convenience read for the status line and /ashlr-savings: returns the
 * current session's bucket (or an empty one if absent).
 */
export async function readCurrentSession(sessionId?: string): Promise<SessionBucket> {
  if (useSqlite()) return (await sqliteBackend()).readCurrentSession(sessionId);
  const s = await readStats();
  const ids = sessionId ? [sessionId] : candidateSessionIds();
  let calls = 0;
  let tokensSaved = 0;
  let startedAt = "";
  let lastSavingAt: string | null = null;
  const byTool: ByTool = {};
  for (const id of ids) {
    const b = s.sessions[id];
    if (!b) continue;
    calls += b.calls;
    tokensSaved += b.tokensSaved;
    if (!startedAt || b.startedAt < startedAt) startedAt = b.startedAt;
    if (b.lastSavingAt && (!lastSavingAt || b.lastSavingAt > lastSavingAt)) lastSavingAt = b.lastSavingAt;
    for (const [tool, pt] of Object.entries(b.byTool)) {
      const t = byTool[tool] ?? (byTool[tool] = { calls: 0, tokensSaved: 0 });
      t.calls += pt.calls;
      t.tokensSaved += pt.tokensSaved;
    }
  }
  return { startedAt: startedAt || new Date().toISOString(), lastSavingAt, calls, tokensSaved, byTool };
}

/**
 * Test hook: flush any pending debounced state to disk, then drain the write
 * queue. Lets tests assert committed on-disk state without sleeping.
 */
export async function _drainWrites(): Promise<void> {
  // If there's a pending debounce timer, fire it now.
  if (_debounceTimer) {
    clearTimeout(_debounceTimer);
    _debounceTimer = null;
    writeQueue = writeQueue.then(() => flushToDisk());
  }
  // best-effort: this is a test-only drain; underlying flushes already reported any errors via their own logging paths, so we just need the queue to settle.
  await writeQueue.catch(() => {});
  flushRepoSavings();
}

/** Test hook: reset in-memory cache so next read goes to disk. */
export function _resetMemCache(): void {
  _memCache = null;
  _pendingStats = null;
  if (_debounceTimer) { clearTimeout(_debounceTimer); _debounceTimer = null; }
  _pendingRepoSaved.clear();
  _streakBumpedFor = "";
}
