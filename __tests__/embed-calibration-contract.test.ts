/**
 * Behavior contract for _embed-calibration: the env-tunable cosine threshold,
 * the corpus doc-count reader and the JSONL calibration log, all rooted in $HOME.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const MOD = "../servers/_embed-calibration";
let home: string;
let savedHome: string | undefined;
let savedThreshold: string | undefined;

beforeEach(() => {
  savedHome = process.env.HOME;
  savedThreshold = process.env.ASHLR_EMBED_THRESHOLD;
  home = mkdtempSync(join(tmpdir(), "embed-cal-"));
  process.env.HOME = home;
  delete process.env.ASHLR_EMBED_THRESHOLD;
});
afterEach(() => {
  if (savedHome === undefined) delete process.env.HOME; else process.env.HOME = savedHome;
  if (savedThreshold === undefined) delete process.env.ASHLR_EMBED_THRESHOLD; else process.env.ASHLR_EMBED_THRESHOLD = savedThreshold;
  rmSync(home, { recursive: true, force: true });
});

// The threshold is read at import time, so each case imports a fresh copy.
let n = 0;
const load = (): Promise<typeof import("../servers/_embed-calibration")> => import(`${MOD}?fresh=${++n}`);

describe("EMBED_HIT_THRESHOLD", () => {
  test("defaults to 0.68 and accepts an override in [0, 1]", async () => {
    expect((await load()).EMBED_HIT_THRESHOLD).toBe(0.68);
    for (const [raw, want] of [["0.9", 0.9], ["0", 0], ["1", 1]] as const) {
      process.env.ASHLR_EMBED_THRESHOLD = raw;
      expect((await load()).EMBED_HIT_THRESHOLD).toBe(want);
    }
  });
  test("falls back to the default for junk or out-of-range values", async () => {
    for (const raw of ["abc", "-0.1", "1.5", "NaN", ""]) {
      process.env.ASHLR_EMBED_THRESHOLD = raw;
      expect((await load()).EMBED_HIT_THRESHOLD).toBe(0.68);
    }
  });
});

describe("corpus tiers", () => {
  test("boundaries and a threshold that tightens monotonically toward small corpora", async () => {
    const m = await load();
    expect([0, 9, 10, 49, 50, 500].map(m.computeCorpusTier)).toEqual(["cold", "cold", "warm", "warm", "hot", "hot"]);
    expect(m.computeWarmThreshold(10)).toBeCloseTo(0.8, 10);
    expect(m.computeWarmThreshold(50)).toBe(0.68);
    expect(m.computeWarmThreshold(1000)).toBe(0.68);
    let prev = Infinity;
    for (let size = 10; size <= 60; size++) {
      const t = m.computeWarmThreshold(size);
      expect(t).toBeLessThanOrEqual(prev);
      expect(t).toBeGreaterThanOrEqual(0.68);
      prev = t;
    }
  });
});

describe("projectHash", () => {
  test("is a stable 8-char hex id that differs per path", async () => {
    const { projectHash } = await load();
    expect(projectHash("/a/b")).toMatch(/^[0-9a-f]{8}$/);
    expect(projectHash("/a/b")).toBe(projectHash("/a/b"));
    expect(projectHash("/a/b")).not.toBe(projectHash("/a/c"));
  });
});

describe("readCorpusDocCount", () => {
  const corpus = () => join(home, ".ashlr", "embed-corpus.json");
  const put = (body: string) => { mkdirSync(join(home, ".ashlr"), { recursive: true }); writeFileSync(corpus(), body); };

  test("reads docCount from $HOME/.ashlr/embed-corpus.json", async () => {
    const { readCorpusDocCount } = await load();
    put(JSON.stringify({ docCount: 42 }));
    expect(readCorpusDocCount()).toBe(42);
  });
  test("returns 0 for a missing file, corrupt JSON, or a non-numeric docCount", async () => {
    const { readCorpusDocCount } = await load();
    expect(readCorpusDocCount()).toBe(0);
    put("{nope");
    expect(readCorpusDocCount()).toBe(0);
    for (const body of ['{"docCount":"7"}', "{}", '{"docCount":null}', "null"]) {
      put(body);
      expect(readCorpusDocCount()).toBe(0);
    }
  });
});

describe("recordEmbedCalibration", () => {
  const rec = { queryHashHex: "deadbeef", topSimilarity: 0.71, hit: true, contentLength: 120, threshold: 0.68 };

  test("appends one timestamped JSONL line per call, creating ~/.ashlr as needed", async () => {
    const { recordEmbedCalibration } = await load();
    await recordEmbedCalibration(rec);
    await recordEmbedCalibration({ ...rec, hit: false });
    const lines = readFileSync(join(home, ".ashlr", "embed-calibration.jsonl"), "utf-8").trimEnd().split("\n");
    expect(lines).toHaveLength(2);
    const [a, b] = lines.map((l) => JSON.parse(l));
    expect(a).toMatchObject(rec);
    expect(b.hit).toBe(false);
    expect(Number.isNaN(Date.parse(a.ts))).toBe(false);
  });

  test("never throws when the log cannot be written", async () => {
    const { recordEmbedCalibration } = await load();
    writeFileSync(join(home, ".ashlr"), "a file where the directory should be");
    await expect(recordEmbedCalibration(rec)).resolves.toBeUndefined();
    expect(existsSync(join(home, ".ashlr", "embed-calibration.jsonl"))).toBe(false);
  });
});
