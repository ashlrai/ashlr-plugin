/**
 * Tests for the v1.27 Track 5A pre-filter exposed by genome-auto-propose.ts:
 *   - isFilteredPath: rejects node_modules/dist/build/.next/.cache/.git/.ashlrcode
 *   - looksLikeStdoutDump: heuristic for raw shell output
 *   - isRecentDuplicate: dedup window against the last 5 proposals
 *   - normalizedContentHash: deterministic hashing helper
 */

import { afterEach, beforeEach, describe, expect, test, spyOn } from "bun:test";
import { writeFileSync, mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import {
  isFilteredPath,
  looksLikeStdoutDump,
  isRecentDuplicate,
  normalizedContentHash,
  _resetStats,
  runPropose,
  stats,
} from "../scripts/genome-auto-propose";

beforeEach(() => {
  _resetStats();
});

describe("isFilteredPath", () => {
  test("accepts plain source paths", () => {
    expect(isFilteredPath("src/foo.ts")).toBe(false);
    expect(isFilteredPath("servers/efficiency-server.ts")).toBe(false);
    expect(isFilteredPath("src/rebuild/index.ts")).toBe(false);
    expect(isFilteredPath(undefined)).toBe(false);
  });

  test.each([
    ["node_modules/foo/bar.js"],
    ["packages/x/node_modules/y.js"],
    ["dist/bundle.js"],
    ["build/output.txt"],
    [".next/cache/x.json"],
    [".cache/some.tmp"],
    ["coverage/lcov.info"],
    [".git/objects/ab/cdef"],
    [".ashlrcode/genome/knowledge/foo.md"],
    ["packages\\library\\node_modules"],
  ])("rejects %s", (path) => {
    expect(isFilteredPath(path)).toBe(true);
  });
});

describe("looksLikeStdoutDump", () => {
  test("returns false for small content under 50KB", () => {
    const small = "Some normal observation about a function I read.";
    expect(looksLikeStdoutDump(small)).toBe(false);
  });

  test("returns true for large content packed with shell-prompt markers", () => {
    const lines: string[] = [];
    for (let i = 0; i < 2000; i++) {
      lines.push(`$ run-step ${i}`);
      lines.push(`exit 0`);
      lines.push(`[compact saved ${i * 12} bytes]`);
      lines.push(`elapsed ${i}ms`);
    }
    const big = lines.join("\n");
    expect(big.length).toBeGreaterThan(50_000);
    expect(looksLikeStdoutDump(big)).toBe(true);
  });

  test("returns false for large prose without stdout markers", () => {
    const prose = "The architecture decision was to keep the read path lean.\n".repeat(2000);
    expect(prose.length).toBeGreaterThan(50_000);
    expect(looksLikeStdoutDump(prose)).toBe(false);
  });
});

describe("isRecentDuplicate", () => {
  let tmpDir: string;
  let proposalsPath: string;

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), "genome-prefilter-"));
    proposalsPath = join(tmpDir, "proposals.jsonl");
  });

  afterEach(() => rmSync(tmpDir, { recursive: true, force: true }));

  function seedProposals(hashes: string[]): void {
    const lines = hashes.map((h, i) =>
      JSON.stringify({ id: `id-${i}`, contentHash: h, summary: `s-${i}` })
    );
    writeFileSync(proposalsPath, lines.join("\n") + "\n", "utf8");
  }

  test("returns false on empty file", () => {
    writeFileSync(proposalsPath, "", "utf8");
    expect(isRecentDuplicate("any-hash", proposalsPath)).toBe(false);
  });

  test("returns false when file does not exist", () => {
    const ghost = join(tmpDir, "does-not-exist.jsonl");
    expect(isRecentDuplicate("any-hash", ghost)).toBe(false);
  });

  test("returns true when hash matches one of last 5 proposals", () => {
    seedProposals(["aaa", "bbb", "ccc", "ddd", "eee"]);
    expect(isRecentDuplicate("ccc", proposalsPath)).toBe(true);
    expect(isRecentDuplicate("eee", proposalsPath)).toBe(true);
  });

  test("returns false when hash matches a proposal older than the 5-window", () => {
    seedProposals(["zzz-old", "aaa", "bbb", "ccc", "ddd", "eee"]);
    expect(isRecentDuplicate("zzz-old", proposalsPath)).toBe(false);
  });

  test("returns false for novel hash", () => {
    seedProposals(["aaa", "bbb", "ccc"]);
    expect(isRecentDuplicate("never-seen", proposalsPath)).toBe(false);
  });
});

describe("normalizedContentHash", () => {
  test("is deterministic for same input", () => {
    const a = normalizedContentHash("hello world");
    const b = normalizedContentHash("hello world");
    expect(a).toBe(b);
  });

  test("returns different hashes for different inputs", () => {
    expect(normalizedContentHash("hello")).not.toBe(normalizedContentHash("world"));
  });

  test("normalizes whitespace (same hash for content with extra spaces)", () => {
    const a = normalizedContentHash("hello   world\n");
    const b = normalizedContentHash("hello world");
    expect(a).toBe(b);
    expect(typeof a).toBe("string");
    expect(a.length).toBeGreaterThanOrEqual(16);
    expect(typeof b).toBe("string");
  });
});

describe("stats counter", () => {
  test("starts at zero after reset", () => {
    _resetStats();
    expect(stats.proposalsFiltered).toBe(0);
  });
});

describe("runPropose quiet option", () => {
  // A whitelisted tool, signal keyword and long enough text so the payload
  // reaches the path filter, which rejects it for living under node_modules/.
  const payload = {
    tool_name: "Read",
    tool_input: { path: "node_modules/pkg/index.ts" },
    tool_result: "This module documents the architecture decision and the convention it follows. ".repeat(8),
  };

  function filterNotes(quiet: boolean | undefined, tool = "Read", input: Record<string, string> = payload.tool_input): string[] {
    const notes: string[] = [];
    const spy = spyOn(process.stderr, "write").mockImplementation(((chunk: string | Uint8Array) => {
      notes.push(String(chunk));
      return true;
    }) as typeof process.stderr.write);
    try {
      const outcome = runPropose({ ...payload, tool_name: tool, tool_input: input }, { quiet });
      expect(outcome.reason).toBe("filtered-path");
    } finally {
      spy.mockRestore();
    }
    return notes.filter((n) => n.includes("[ashlr:genome-propose]"));
  }

  test("notes a filtered proposal on stderr by default", () => {
    const prev = process.env.ASHLR_GENOME_AUTO;
    delete process.env.ASHLR_GENOME_AUTO;
    try {
      expect(filterNotes(undefined)).toEqual(["[ashlr:genome-propose] filtered: path in excluded dir\n"]);
    } finally {
      if (prev !== undefined) process.env.ASHLR_GENOME_AUTO = prev;
    }
  });

  test("quiet: true (the hook path) writes nothing to stderr", () => {
    const prev = process.env.ASHLR_GENOME_AUTO;
    delete process.env.ASHLR_GENOME_AUTO;
    try {
      expect(filterNotes(true, "Read", { file_path: "node_modules/pkg/index.ts" })).toEqual([]);
      expect(filterNotes(true, "ashlr__grep", { cwd: "vendor/dist" })).toEqual([]);
      expect(stats.proposalsFiltered).toBe(2);
    } finally {
      if (prev !== undefined) process.env.ASHLR_GENOME_AUTO = prev;
    }
  });
});
