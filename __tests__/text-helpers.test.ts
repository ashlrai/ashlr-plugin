import { describe, expect, test } from "bun:test";
import { STOPWORDS, collapseWhitespace, ellipsize, extractKeywords, formatTokens, payloadBytes } from "../servers/_text-helpers.ts";

describe("extractKeywords", () => {
  test("keeps content words and drops stopwords", () => {
    expect(extractKeywords("how does auth work")).toEqual(["auth"]);
    expect(extractKeywords("explain the session handling")).toEqual(["session", "handling"]);
  });
  test("lowercases and splits on non-alphanumeric boundaries, keeping underscores", () => {
    expect(extractKeywords("Parse_Config, then LoadSettings!")).toEqual(["parse_config", "loadsettings"]);
    expect(extractKeywords("src/server-utils.ts")).toEqual(["server", "utils"]);
  });
  test("repeated punctuation separates keywords without adding empty entries", () => {
    expect(extractKeywords("...Router!!!Cache??--Queue...")).toEqual(["router", "cache", "queue"]);
    expect(extractKeywords("router,,,cache;;;ROUTER///parse_config")).toEqual([
      "router", "cache", "parse_config",
    ]);
  });
  test("drops tokens of three characters or fewer", () => {
    expect(extractKeywords("api db ssl tls auth")).toEqual(["auth"]);
  });
  test("length boundary: three-character non-stopwords drop, four-character ones stay", () => {
    expect(extractKeywords("api")).toEqual([]);
    expect(extractKeywords("auth")).toEqual(["auth"]);
    expect(extractKeywords("sql orm db auth sync")).toEqual(["auth", "sync"]);
    expect(extractKeywords("a1_ a1_b")).toEqual(["a1_b"]);
    expect(extractKeywords("x12 x123")).toEqual(["x123"]);
  });
  test("three-character stopwords drop and four-character stopwords drop too", () => {
    expect(extractKeywords("the use how work this")).toEqual([]);
  });
  test("every non-stopword token at the boundary is judged by length alone", () => {
    for (const w of ["abc", "xyz", "cfg", "env"]) {
      expect(STOPWORDS.has(w)).toBe(false);
      expect(extractKeywords(w)).toEqual([]);
      expect(extractKeywords(w + "x")).toEqual([w + "x"]);
    }
  });
  test("deduplicates and preserves first-occurrence order", () => {
    expect(extractKeywords("router cache router queue cache")).toEqual(["router", "cache", "queue"]);
  });
  test("underscores stay inside tokens: snake_case is one keyword, not split", () => {
    expect(extractKeywords("load_user_config")).toEqual(["load_user_config"]);
    expect(extractKeywords("max_retries and retry_delay")).toEqual(["max_retries", "retry_delay"]);
  });
  test("leading, trailing and doubled underscores are preserved", () => {
    expect(extractKeywords("_private __dunder__ trailing_")).toEqual(["_private", "__dunder__", "trailing_"]);
  });
  test("underscore length counts toward the three-character cutoff", () => {
    expect(extractKeywords("a_b _x_ ab_c abc_")).toEqual(["ab_c", "abc_"]);
    expect(extractKeywords("___ __")).toEqual([]);
  });
  test("deduplicates repeated underscore tokens, case-insensitively", () => {
    expect(extractKeywords("parse_config PARSE_CONFIG parse_config load_env Load_Env")).toEqual([
      "parse_config", "load_env",
    ]);
  });
  test("deduplicates interleaved identifiers with underscores and digits across boundaries", () => {
    expect(extractKeywords("__Cache_2__, retry__delay; _PRIVATE_! RETRY__DELAY / __cache_2__ _private_"))
      .toEqual(["__cache_2__", "retry__delay", "_private_"]);
  });
  test("an underscored token is distinct from its split parts", () => {
    expect(extractKeywords("parse_config parse config parse_config")).toEqual(["parse_config", "parse", "config"]);
  });
  test("underscore-joined stopwords are not filtered", () => {
    expect(extractKeywords("code_file using_code")).toEqual(["code_file", "using_code"]);
  });
  test("empty, whitespace and punctuation-only input give no keywords", () => {
    expect(extractKeywords("")).toEqual([]);
    expect(extractKeywords("   \n\t")).toEqual([]);
    expect(extractKeywords("?!...--")).toEqual([]);
  });
  test("empty input returns an independent empty result after other calls", () => {
    expect(extractKeywords("router cache")).toEqual(["router", "cache"]);
    const empty = extractKeywords("");
    expect(empty).toEqual([]);
    empty.push("modified");
    expect(extractKeywords("")).toEqual([]);
  });
  test("returns no keywords when every token is filtered", () => {
    expect(extractKeywords("the api and work")).toEqual([]);
  });
  test("non-ASCII letters act as separators", () => {
    expect(extractKeywords("café latte")).toEqual(["latte"]);
  });
  test("handles Unicode case conversion and supplementary-character boundaries", () => {
    expect(extractKeywords("KELVIN🚀router𐐀CACHE kelvin")).toEqual([
      "kelvin", "router", "cache",
    ]);
  });
  test("every stopword over three characters is filtered", () => {
    for (const w of STOPWORDS) if (w.length > 3) expect(extractKeywords(w)).toEqual([]);
  });
  test("uppercase and mixed-case stopwords are filtered among content words, order preserved", () => {
    expect(extractKeywords("HOW DOES Auth WORK in Session HANDLING")).toEqual(["auth", "session", "handling"]);
    expect(extractKeywords("Router THE Cache ExPlAiN queue WHERE")).toEqual(["router", "cache", "queue"]);
  });
  test("uppercase stopwords do not break first-occurrence dedupe order", () => {
    expect(extractKeywords("CACHE THE router Cache AND ROUTER queue")).toEqual(["cache", "router", "queue"]);
  });
  test("every stopword over three characters is filtered when uppercased", () => {
    for (const w of STOPWORDS) if (w.length > 3) expect(extractKeywords(w.toUpperCase())).toEqual([]);
  });
});

describe("formatTokens", () => {
  test("zero, negative, NaN and infinite counts render as 0", () => {
    for (const n of [0, -100, NaN, Infinity]) {
      expect(formatTokens(n)).toBe("0");
      expect(formatTokens(n, { fine: true })).toBe("0");
    }
  });

  test("under 1k stays an integer", () => {
    expect(formatTokens(420)).toBe("420");
    expect(formatTokens(999)).toBe("999");
    expect(formatTokens(12.7)).toBe("12");
  });

  test("thousands use K with one decimal in both modes", () => {
    expect(formatTokens(1234)).toBe("1.2K");
    expect(formatTokens(12_345)).toBe("12.3K");
    expect(formatTokens(1500, { fine: true })).toBe("1.5K");
  });

  test("default mode: M with one decimal and no B tier", () => {
    expect(formatTokens(1_234_567)).toBe("1.2M");
    expect(formatTokens(2_500_000_000)).toBe("2500.0M");
  });

  test("fine mode: M with two decimals, then B", () => {
    expect(formatTokens(2_500_000, { fine: true })).toBe("2.50M");
    expect(formatTokens(1_250_000_000, { fine: true })).toBe("1.25B");
  });

  test("sub-K boundary truncates instead of rounding up to 1000", () => {
    expect(formatTokens(999)).toBe("999");
    expect(formatTokens(999, { fine: true })).toBe("999");
    expect(formatTokens(999.9)).toBe("999");
    expect(formatTokens(999.9, { fine: true })).toBe("999");
    expect(formatTokens(1_000)).toBe("1.0K");
    expect(formatTokens(1_000, { fine: true })).toBe("1.0K");
  });

  test("K to M boundary promotes values that round to 1000.0K", () => {
    expect(formatTokens(999_949)).toBe("999.9K");
    expect(formatTokens(999_949, { fine: true })).toBe("999.9K");
    expect(formatTokens(999_950)).toBe("1.0M");
    expect(formatTokens(999_950, { fine: true })).toBe("1.00M");
    expect(formatTokens(999_999)).toBe("1.0M");
    expect(formatTokens(999_999, { fine: true })).toBe("1.00M");
    expect(formatTokens(1_000_000)).toBe("1.0M");
    expect(formatTokens(1_000_000, { fine: true })).toBe("1.00M");
  });

  test("M to B boundary promotes in fine mode and stays M in default mode", () => {
    expect(formatTokens(999_994_999, { fine: true })).toBe("999.99M");
    expect(formatTokens(999_995_000, { fine: true })).toBe("1.00B");
    expect(formatTokens(999_999_999, { fine: true })).toBe("1.00B");
    expect(formatTokens(1_000_000_000, { fine: true })).toBe("1.00B");
    expect(formatTokens(999_949_999)).toBe("999.9M");
    expect(formatTokens(999_995_000)).toBe("1000.0M");
    expect(formatTokens(999_999_999)).toBe("1000.0M");
  });
});

describe("payloadBytes", () => {
  test("null and undefined count as zero", () => {
    expect(payloadBytes(null)).toBe(0);
    expect(payloadBytes(undefined)).toBe(0);
  });
  test("strings count UTF-8 bytes, not code units", () => {
    expect(payloadBytes("")).toBe(0);
    expect(payloadBytes("abc")).toBe(3);
    expect(payloadBytes("é")).toBe(2);
    expect(payloadBytes("🚀")).toBe(4);
  });
  test("non-strings count their JSON encoding", () => {
    expect(payloadBytes({ a: 1 })).toBe('{"a":1}'.length);
    expect(payloadBytes([1, "é"])).toBe(Buffer.byteLength('[1,"é"]', "utf-8"));
    expect(payloadBytes(0)).toBe(1);
    expect(payloadBytes(false)).toBe(5);
  });
  test("unserializable values count as zero instead of throwing", () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(payloadBytes(cyclic)).toBe(0);
    expect(payloadBytes(10n)).toBe(0);
  });
});

describe("ellipsize", () => {
  test("returns strings at or under the limit unchanged", () => {
    expect(ellipsize("", 5)).toBe("");
    expect(ellipsize("abc", 5)).toBe("abc");
    expect(ellipsize("abcde", 5)).toBe("abcde");
  });
  test("cuts longer strings to exactly `max` units, ending in an ellipsis", () => {
    expect(ellipsize("abcdef", 5)).toBe("abcd…");
    expect(ellipsize("abcdef", 5)).toHaveLength(5);
    expect(ellipsize("abcdef", 1)).toBe("…");
  });
  test("composes with padEnd for fixed-width columns", () => {
    expect(ellipsize("hook", 8).padEnd(8)).toBe("hook    ");
    expect(ellipsize("a-very-long-hook", 8).padEnd(8)).toBe("a-very-…");
  });
});

describe("collapseWhitespace", () => {
  test("joins whitespace runs, newlines and tabs included, with one space and trims", () => {
    expect(collapseWhitespace("  a\n\n b\t\tc  ")).toBe("a b c");
    expect(collapseWhitespace("\r\n")).toBe("");
    expect(collapseWhitespace("one")).toBe("one");
  });
});
