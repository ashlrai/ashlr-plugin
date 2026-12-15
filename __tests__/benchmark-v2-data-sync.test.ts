import { describe, expect, test } from "bun:test";
import {
  BENCHMARK_V2_DOCS_PATH,
  BENCHMARK_V2_SITE_PATH,
  EXPLANATORY_TEXT_FIELDS,
  loadBenchmarkV2,
  withoutExplanatoryText,
} from "./_benchmark-v2-files";

// docs/benchmarks-v2.json is the generated source; site/public/benchmarks-v2.json
// is the copy the website serves. Their benchmark data must be identical, while
// the explanatory prose fields (methodology, caveat) may intentionally differ.

type Json = unknown;

/** Dotted paths where `a` and `b` differ, e.g. `samples.ashlr__grep[2].rawBytes`. */
export function diffPaths(a: Json, b: Json, path = ""): string[] {
  if (Object.is(a, b)) return [];
  const aObj = typeof a === "object" && a !== null;
  const bObj = typeof b === "object" && b !== null;
  if (!aObj || !bObj || Array.isArray(a) !== Array.isArray(b)) return [path || "(root)"];
  const out: string[] = [];
  if (Array.isArray(a) && Array.isArray(b)) {
    const n = Math.max(a.length, b.length);
    for (let i = 0; i < n; i++) out.push(...diffPaths(a[i], b[i], `${path}[${i}]`));
    return out;
  }
  const ao = a as Record<string, Json>;
  const bo = b as Record<string, Json>;
  for (const k of new Set([...Object.keys(ao), ...Object.keys(bo)])) {
    out.push(...diffPaths(ao[k], bo[k], path ? `${path}.${k}` : k));
  }
  return out;
}

describe("diffPaths", () => {
  test("reports nothing for equal data", () => {
    expect(diffPaths({ a: [1, { b: 2 }] }, { a: [1, { b: 2 }] })).toEqual([]);
  });

  test("names each mismatched path, including missing keys and array length", () => {
    expect(diffPaths({ a: [1, 2], b: 1, c: 1 }, { a: [1, 3, 4], b: 1, d: 1 }).sort()).toEqual(
      ["a[1]", "a[2]", "c", "d"],
    );
  });
});

describe("benchmarks-v2.json: docs vs site/public", () => {
  const docs = loadBenchmarkV2(BENCHMARK_V2_DOCS_PATH);
  const site = loadBenchmarkV2(BENCHMARK_V2_SITE_PATH);

  test("benchmark data is identical", () => {
    const mismatches = diffPaths(withoutExplanatoryText(docs), withoutExplanatoryText(site));
    expect(
      mismatches,
      `docs/benchmarks-v2.json and site/public/benchmarks-v2.json differ at: ${mismatches.join(", ")}. ` +
        `Regenerate or copy the docs file's data into the site copy`,
    ).toEqual([]);
  });

  test("explanatory text fields are present as non-empty strings in both snapshots", () => {
    for (const field of EXPLANATORY_TEXT_FIELDS) {
      for (const [label, data] of [
        ["docs/benchmarks-v2.json", docs],
        ["site/public/benchmarks-v2.json", site],
      ] as const) {
        const value = data[field];
        expect(typeof value, `${label}: ${field}`).toBe("string");
        expect((value as string).trim().length, `${label}: ${field}`).toBeGreaterThan(0);
      }
    }
  });

  test("intentional explanatory text differences do not affect data parity", () => {
    const docsData = withoutExplanatoryText(docs);
    const siteWithDifferentProse = withoutExplanatoryText({
      ...site,
      methodology: "site-tailored methodology",
      caveat: "site-tailored caveat",
    });
    expect(diffPaths(docsData, siteWithDifferentProse)).toEqual([]);
    expect(
      diffPaths(docs, { ...site, methodology: "site-tailored methodology" }),
    ).toContain("methodology");
  });
});
