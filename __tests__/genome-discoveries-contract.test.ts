/**
 * Behavior contract for the genome retrieval helpers that feed ashlr__grep:
 * the shared keyword scorer (_genome-commits) and discovery retrieval +
 * rendering (_genome-discoveries).
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scoreSectionMeta, tokenize } from "../servers/_genome-commits";
import {
  formatDiscoveriesForPrompt,
  retrieveDiscoverySections,
  type RetrievedDiscovery,
} from "../servers/_genome-discoveries";

describe("tokenize / scoreSectionMeta", () => {
  test("lowercases, strips punctuation, drops tokens of 2 chars or fewer, keeps hyphens", () => {
    expect(tokenize("Auth-Flow: it's a BUG, ok?")).toEqual(["auth-flow", "bug"]);
    expect(tokenize("")).toEqual([]);
  });

  const meta = (over: Record<string, unknown>) =>
    ({ path: "x.md", title: "", summary: "", tags: [], updatedAt: "2026-01-01T00:00:00Z", ...over }) as any;

  test("weights tag > title > summary and accumulates per query term", () => {
    const q = new Set(["auth"]);
    expect(scoreSectionMeta(meta({ tags: ["Auth"] }), q)).toBe(3);
    expect(scoreSectionMeta(meta({ title: "Auth flow" }), q)).toBe(2);
    expect(scoreSectionMeta(meta({ summary: "about auth" }), q)).toBe(1);
    expect(scoreSectionMeta(meta({ tags: ["auth"], title: "auth", summary: "auth" }), q)).toBe(6);
    expect(scoreSectionMeta(meta({ tags: ["auth", "cache"] }), new Set(["auth", "cache"]))).toBe(6);
    expect(scoreSectionMeta(meta({ tags: ["auth"] }), new Set(["unrelated"]))).toBe(0);
  });
});

describe("discovery retrieval", () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "genome-disc-"));
    mkdirSync(join(root, ".ashlrcode", "genome", "discoveries"), { recursive: true });
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  const payload = (id: string, summary: string, extra: Record<string, unknown> = {}) => ({
    id,
    summary,
    evidence: [{ path: "src/a.ts", lineRange: [3, 9] }],
    sourceCommits: ["1234567890abcdef"],
    synthesizedAt: "2026-03-04T05:06:07Z",
    confidence: 0.75,
    ...extra,
  });
  function seed(
    entries: Array<{ id: string; title: string; tags?: string[]; updatedAt?: string; kind?: string; body?: unknown }>,
  ) {
    const genome = join(root, ".ashlrcode", "genome");
    const sections = entries.map((e) => {
      if (e.body !== undefined) {
        writeFileSync(join(genome, "discoveries", `${e.id}.json`), typeof e.body === "string" ? e.body : JSON.stringify(e.body));
      }
      return {
        path: `discoveries/${e.id}.json`,
        title: e.title,
        summary: "",
        tags: e.tags ?? [],
        updatedAt: e.updatedAt ?? "2026-01-01T00:00:00Z",
        kind: e.kind ?? "discovery",
      };
    });
    writeFileSync(
      join(genome, "manifest.json"),
      JSON.stringify({ version: 1, schemaVersion: 2, generatedAt: "x", updatedAt: "x", sections }),
    );
  }

  test("returns [] with no genome, no manifest sections, or no keyword overlap", async () => {
    expect(await retrieveDiscoverySections(root, "auth")).toEqual([]);
    seed([]);
    expect(await retrieveDiscoverySections(root, "auth")).toEqual([]);
    seed([{ id: "d1", title: "Cache invalidation", tags: ["cache"], body: payload("d1", "s") }]);
    expect(await retrieveDiscoverySections(root, "auth")).toEqual([]);
  });

  test("ranks by score then recency, ignores non-discovery kinds, and honors limit", async () => {
    seed([
      { id: "old", title: "auth gap", updatedAt: "2026-01-01T00:00:00Z", body: payload("old", "old") },
      { id: "new", title: "auth gap", updatedAt: "2026-02-01T00:00:00Z", body: payload("new", "new") },
      { id: "tagged", title: "misc", tags: ["auth"], updatedAt: "2025-01-01T00:00:00Z", body: payload("tagged", "tagged") },
      { id: "commitish", title: "auth", kind: "commit", body: payload("commitish", "no") },
    ]);
    const hits = await retrieveDiscoverySections(root, "auth", 10);
    expect(hits.map((h) => h.id)).toEqual(["tagged", "new", "old"]);
    expect(hits[0]!.score).toBe(3);
    expect(hits[1]!.score).toBe(2);
    expect(await retrieveDiscoverySections(root, "auth", 2)).toHaveLength(2);
  });

  test("a query with no usable terms surfaces the most recent discoveries", async () => {
    seed([
      { id: "a", title: "alpha", updatedAt: "2026-01-01T00:00:00Z", body: payload("a", "a") },
      { id: "b", title: "beta", updatedAt: "2026-05-01T00:00:00Z", body: payload("b", "b") },
    ]);
    expect((await retrieveDiscoverySections(root, "  ?? ", 5)).map((h) => h.id)).toEqual(["b", "a"]);
  });

  test("skips sections whose file is missing or corrupt instead of failing the whole lookup", async () => {
    seed([
      { id: "missing", title: "auth one" },
      { id: "corrupt", title: "auth two", body: "{not json" },
      { id: "good", title: "auth three", body: payload("good", "kept") },
    ]);
    const hits = await retrieveDiscoverySections(root, "auth");
    expect(hits.map((h) => h.id)).toEqual(["good"]);
    expect(hits[0]).toMatchObject({ shortId: "good", summary: "kept", confidence: 0.75 });
  });

  test("a section file with a missing or malformed shape does not hide valid neighbours or crash rendering", async () => {
    seed([
      { id: "bare", title: "auth bare", body: { summary: "no id, evidence or commits" } },
      { id: "good", title: "auth good", body: payload("good", "kept") },
    ]);
    const hits = await retrieveDiscoverySections(root, "auth");
    expect(hits.map((h) => h.id)).toContain("good");
    expect(() => formatDiscoveriesForPrompt(hits)).not.toThrow();
    expect(formatDiscoveriesForPrompt(hits)).toContain("kept");
  });
});

describe("formatDiscoveriesForPrompt", () => {
  const d = (over: Partial<RetrievedDiscovery> = {}): RetrievedDiscovery => ({
    id: "abcdef1234",
    shortId: "abcdef1",
    synthesizedAt: "2026-03-04T05:06:07Z",
    summary: "Three callers misuse the helper.",
    evidence: [{ path: "src/a.ts", lineRange: [3, 9] }, { path: "src/b.ts" }],
    sourceCommits: ["1234567890abcdef"],
    confidence: 0.5,
    score: 2,
    ...over,
  });

  test("empty input renders nothing", () => {
    expect(formatDiscoveriesForPrompt([])).toBe("");
  });

  test("labels each discovery, with evidence, source commits and confidence", () => {
    const out = formatDiscoveriesForPrompt([d()]);
    expect(out.startsWith("## Discoveries\n\n### [discovery abcdef1 - 2026-03-04]")).toBe(true);
    expect(out).toContain("Three callers misuse the helper.");
    expect(out).toContain("_evidence: src/a.ts:3-9, src/b.ts_");
    expect(out).toContain("_from commits: 1234567_");
    expect(out).toContain("_confidence: 0.50_");
  });

  test("caps evidence at six entries with an overflow count, omits empty sections, separates entries", () => {
    const many = Array.from({ length: 8 }, (_, i) => ({ path: `f${i}.ts` }));
    const out = formatDiscoveriesForPrompt([
      d({ evidence: many }),
      d({ evidence: [], sourceCommits: [], synthesizedAt: "", shortId: "zzzzzzz" }),
    ]);
    expect(out).toContain("f5.ts (+2)_");
    expect(out).not.toContain("f6.ts");
    expect(out).toContain("\n\n---\n\n");
    const second = out.split("\n\n---\n\n")[1]!;
    expect(second).toContain("[discovery zzzzzzz - unknown]");
    expect(second).not.toContain("_evidence");
    expect(second).not.toContain("_from commits");
  });
});

describe("commit retrieval with malformed section files", () => {
  test("a payload without a sha is skipped and neighbours still render", async () => {
    const { retrieveCommitSections, formatCommitsForPrompt } = await import("../servers/_genome-commits");
    const root = mkdtempSync(join(tmpdir(), "genome-commit-bad-"));
    try {
      const genome = join(root, ".ashlrcode", "genome");
      mkdirSync(join(genome, "commits"), { recursive: true });
      writeFileSync(join(genome, "commits", "bare.json"), JSON.stringify({ summary: "no sha" }));
      writeFileSync(
        join(genome, "commits", "abc1234.json"),
        JSON.stringify({ sha: "abc1234def", date: "2026-02-03T00:00:00Z", message: "fix auth", summary: "ok", filesChanged: [] }),
      );
      const sections = ["bare", "abc1234"].map((id) => ({
        path: `commits/${id}.json`, title: "auth", summary: "", tags: [], updatedAt: "2026-01-01T00:00:00Z", kind: "commit",
      }));
      writeFileSync(join(genome, "manifest.json"), JSON.stringify({ version: 1, schemaVersion: 2, generatedAt: "x", updatedAt: "x", sections }));
      const hits = await retrieveCommitSections(root, "auth");
      expect(hits.map((h) => h.shortSha)).toEqual(["abc1234"]);
      expect(formatCommitsForPrompt(hits)).toContain("[commit abc1234 - 2026-02-03");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
