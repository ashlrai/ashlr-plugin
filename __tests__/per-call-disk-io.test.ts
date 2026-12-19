/**
 * Every tool call records a saving, and every ashlr__grep consults the BM25
 * corpus. These pin the disk work that must NOT happen once per call:
 *   - per-repo savings and the streak file ride the stats debounce,
 *   - the corpus doc count comes from the head of the file,
 *   - corpus deltas are written once per burst and still land on exit.
 * Child processes keep module state (pending deltas, the in-memory corpus)
 * out of the shared test worker.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { fileURLToPath } from "url";

import { readCorpusDocCount } from "../servers/_embed-calibration";
import { isoWeek } from "../servers/_miss-tracker";
import { readRepoSavings } from "../servers/_repo-savings";

const mod = (rel: string) => JSON.stringify(fileURLToPath(new URL(rel, import.meta.url)));

let home: string;
let repo: string;

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "ashlr-per-call-home-")));
  repo = realpathSync(mkdtempSync(join(tmpdir(), "ashlr-per-call-repo-")));
});
afterEach(() => {
  rmSync(home, { recursive: true, force: true });
  rmSync(repo, { recursive: true, force: true });
});

/** Run `body` as a module in a child with HOME=home and cwd=repo; returns the JSON it printed last. */
async function child(body: string, env: Record<string, string> = {}): Promise<unknown> {
  // os.homedir() reads USERPROFILE on Windows, so point it at the temp home too.
  const childEnv: Record<string, string | undefined> = { ...process.env, HOME: home, USERPROFILE: home, ...env };
  for (const k of ["ASHLR_TUNING", "ASHLR_SESSION_LOG", "ASHLR_HOME_OVERRIDE", "ASHLR_STATS_BACKEND", "CLAUDE_SESSION_ID"]) {
    if (!(k in env)) delete childEnv[k];
  }
  if (!("ASHLR_STATS_SYNC" in env)) delete childEnv.ASHLR_STATS_SYNC;
  const proc = Bun.spawn([process.execPath, "-e", body], { cwd: repo, env: childEnv, stdout: "pipe", stderr: "pipe" });
  const [code, out, err] = await Promise.all([proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  if (code !== 0) throw new Error(`child exited ${code}: ${err}`);
  const last = out.trim().split("\n").pop() ?? "";
  return last ? JSON.parse(last) : undefined;
}

const savedThisWeek = () => readRepoSavings(home, repo).weeks[isoWeek(Date.now())] ?? 0;
const STATS = `import { recordSaving, _drainWrites } from ${mod("../servers/_stats.ts")};
import { readRepoSavings } from ${mod("../servers/_repo-savings.ts")};
const total = () => Object.values(readRepoSavings().weeks).reduce((a, b) => a + b, 0);`;

describe("recordSaving: per-repo savings ride the debounce", () => {
  test("five calls write nothing per call, then one total", async () => {
    // Hold the 250 ms debounce timers (DEBOUNCE_MS in servers/_stats.ts): five
    // calls (locks, fsync, the first streak bump) can outlast 250 ms on a slow
    // Windows runner, and the timer then writes mid-loop. What this pins is
    // that the calls themselves write nothing; _drainWrites flushes either way.
    const r = await child(`
      const held = new Set();
      const realSetTimeout = globalThis.setTimeout, realClearTimeout = globalThis.clearTimeout;
      globalThis.setTimeout = (fn, ms, ...rest) => {
        if (ms !== 250) return realSetTimeout(fn, ms, ...rest);
        const handle = { unref: () => handle, ref: () => handle, hasRef: () => false };
        held.add(handle);
        return handle;
      };
      globalThis.clearTimeout = (handle) => (held.delete(handle) ? undefined : realClearTimeout(handle));
      const { recordSaving, _drainWrites } = await import(${mod("../servers/_stats.ts")});
      const { readRepoSavings } = await import(${mod("../servers/_repo-savings.ts")});
      const total = () => Object.values(readRepoSavings().weeks).reduce((a, b) => a + b, 0);
      for (let i = 0; i < 5; i++) await recordSaving(4000, 0, "ashlr__read");
      const beforeDrain = total();
      await _drainWrites();
      console.log(JSON.stringify({ beforeDrain, afterDrain: total() }));`);
    expect(r).toEqual({ beforeDrain: 0, afterDrain: 5000 });
  });

  test("ASHLR_STATS_SYNC=1 writes on every call", async () => {
    const r = await child(`${STATS}
      await recordSaving(4000, 0, "ashlr__read");
      const one = total();
      await recordSaving(400, 0, "ashlr__grep");
      console.log(JSON.stringify({ one, two: total() }));`, { ASHLR_STATS_SYNC: "1" });
    expect(r).toEqual({ one: 1000, two: 1100 });
  });

  test("a process that runs out of work still writes the total", async () => {
    await child(`${STATS}
      await recordSaving(4000, 0, "ashlr__read");
      await recordSaving(800, 0, "ashlr__read");`);
    expect(savedThisWeek()).toBe(1200);
  });

  test("process.exit still writes the total", async () => {
    await child(`${STATS}
      await recordSaving(4000, 0, "ashlr__read");
      process.exit(0);`);
    expect(savedThisWeek()).toBe(1000);
  });

  test("ASHLR_TUNING=off records no per-repo savings", async () => {
    await child(`${STATS}
      await recordSaving(4000, 0, "ashlr__read");
      await _drainWrites();`, { ASHLR_TUNING: "off" });
    expect(readRepoSavings(home, repo).weeks).toEqual({});
  });

  test("a zero saving queues nothing", async () => {
    await child(`${STATS}
      await recordSaving(100, 100, "ashlr__read");
      await _drainWrites();`);
    expect(existsSync(join(home, ".ashlr", "repo-savings"))).toBe(false);
  });
});

describe("recordSaving: the streak file is consulted once per day", () => {
  test("the first call bumps the streak; later calls leave the file alone", async () => {
    const r = await child(`${STATS}
      import { readFileSync, writeFileSync } from "fs";
      const p = ${JSON.stringify(join(home, ".ashlr", "streaks.json"))};
      await recordSaving(4000, 0, "ashlr__read");
      const first = JSON.parse(readFileSync(p, "utf8")).currentStreak;
      // bumpStreak would rewrite a file whose lastActiveDay is not today.
      writeFileSync(p, "sentinel");
      await recordSaving(4000, 0, "ashlr__read");
      console.log(JSON.stringify({ first, after: readFileSync(p, "utf8") }));`);
    expect(r).toEqual({ first: 1, after: "sentinel" });
  });
});

describe("readCorpusDocCount", () => {
  let priorHome: string | undefined;
  const write = (body: string) => {
    mkdirSync(join(home, ".ashlr"), { recursive: true });
    writeFileSync(join(home, ".ashlr", "embed-corpus.json"), body);
  };
  beforeEach(() => {
    priorHome = process.env.HOME;
    process.env.HOME = home;
  });
  afterEach(() => {
    if (priorHome === undefined) delete process.env.HOME;
    else process.env.HOME = priorHome;
  });

  test("missing file is 0", () => {
    expect(readCorpusDocCount()).toBe(0);
  });

  test("reads the count the embedder writes", () => {
    write(JSON.stringify({ docCount: 6000, df: { alpha: 3 } }));
    expect(readCorpusDocCount()).toBe(6000);
  });

  test("reads only the head: the megabytes of df behind it are never parsed", () => {
    write(`{"docCount":42,"df":{"alpha":3,` + "x".repeat(4096));
    expect(readCorpusDocCount()).toBe(42);
  });

  test.each([
    ["pretty-printed", JSON.stringify({ docCount: 7, df: {} }, null, 2), 7],
    ["df first", JSON.stringify({ df: { alpha: 1 }, docCount: 9 }), 9],
    ["count only", `{"docCount":11}`, 11],
    ["fractional", `{"docCount":2.5,"df":{}}`, 2.5],
    ["string count", `{"docCount":"12","df":{}}`, 0],
    ["no count", `{"df":{}}`, 0],
    ["not JSON", "{bad", 0],
    ["empty", "", 0],
  ])("other layouts fall back to a full parse: %s", (_name, body, want) => {
    write(body);
    expect(readCorpusDocCount()).toBe(want);
  });
});

describe("corpus deltas are written once per burst", () => {
  const corpusFile = () => join(home, ".ashlr", "embed-corpus.json");
  const CORPUS = `import { upsertCorpus, flushCorpusNow } from ${mod("../servers/_embedding-model.ts")};
import { existsSync, readFileSync, writeFileSync } from "fs";
const p = ${JSON.stringify("__CORPUS__")};
const disk = () => JSON.parse(readFileSync(p, "utf8"));`;
  const script = (body: string) => `${CORPUS.replace('"__CORPUS__"', JSON.stringify(corpusFile()))}\n${body}`;
  // The corpus lock lives beside the file, so ~/.ashlr has to exist (any real
  // install has it long before the first upsert).
  beforeEach(() => mkdirSync(join(home, ".ashlr"), { recursive: true }));

  test("upserts do not write right away; running out of work flushes them all", async () => {
    const r = await child(script(`
      upsertCorpus("alpha beta");
      upsertCorpus("alpha gamma");
      upsertCorpus("delta");
      await new Promise((r) => setTimeout(r, 50));
      console.log(JSON.stringify({ writtenEarly: existsSync(p) }));`));
    expect(r).toEqual({ writtenEarly: false });
    const raw = readFileSync(corpusFile(), "utf8");
    // The head layout readCorpusDocCount relies on.
    expect(raw.startsWith(`{"docCount":3,"df":{`)).toBe(true);
    expect(JSON.parse(raw).df).toEqual({ alpha: 2, beta: 1, gamma: 1, delta: 1 });
  });

  test("an untouched file is extended from memory", async () => {
    const r = await child(script(`
      upsertCorpus("alpha beta");
      await flushCorpusNow();
      upsertCorpus("alpha");
      await flushCorpusNow();
      console.log(JSON.stringify(disk()));`));
    expect(r).toEqual({ docCount: 2, df: { alpha: 2, beta: 1 } });
  });

  test("another writer's corpus is merged, not overwritten", async () => {
    const r = await child(script(`
      upsertCorpus("alpha beta");
      await flushCorpusNow();
      writeFileSync(p, JSON.stringify({ docCount: 100, df: { zeta: 4, alpha: 10 } }));
      upsertCorpus("zeta alpha");
      await flushCorpusNow();
      console.log(JSON.stringify(disk()));`));
    expect(r).toEqual({ docCount: 101, df: { zeta: 5, alpha: 11 } });
  });

  test("a corpus written before this process started is merged", async () => {
    writeFileSync(corpusFile(), JSON.stringify({ docCount: 20, df: { alpha: 5 } }));
    const r = await child(script(`
      upsertCorpus("alpha beta");
      await flushCorpusNow();
      console.log(JSON.stringify(disk()));`));
    expect(r).toEqual({ docCount: 21, df: { alpha: 6, beta: 1 } });
  });
});
