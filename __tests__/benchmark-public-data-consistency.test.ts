import { describe, expect, test } from "bun:test";
import { loadBenchmarkV2, withoutExplanatoryText } from "./_benchmark-v2-files";

// docs/benchmarks-v2.json is canonical (written by scripts/run-benchmark.ts).
// site/public/benchmarks-v2.json is the copy the site serves; refresh it with
//   cp docs/benchmarks-v2.json site/public/benchmarks-v2.json
// The explanatory prose fields (methodology, caveat) may intentionally differ
// between the two snapshots; every other field must match.
const SITE_ONLY_FIELDS: readonly string[] = [];

const docs = loadBenchmarkV2("../docs/benchmarks-v2.json");
const site = loadBenchmarkV2("../site/public/benchmarks-v2.json");

function comparableData(data: typeof docs): typeof docs {
  const copy = withoutExplanatoryText(data);
  for (const key of SITE_ONLY_FIELDS) delete copy[key];
  return copy;
}

describe("docs and site benchmark data agree", () => {
  test("measurement provenance matches", () => {
    expect(site.version).toBe(docs.version);
    expect(site.measuredAt).toBe(docs.measuredAt);
    expect(site.repo).toEqual(docs.repo);
  });

  test("samples and aggregates match", () => {
    expect(site.samples).toEqual(docs.samples);
    expect(site.aggregate).toEqual(docs.aggregate);
  });

  test("every docs field is present in the site copy", () => {
    expect(Object.keys(site).sort()).toEqual(
      [...new Set([...Object.keys(docs), ...SITE_ONLY_FIELDS.filter((k) => k in site)])].sort(),
    );
  });

  test("shared data is identical apart from documented site-only and explanatory fields", () => {
    expect(comparableData(site)).toEqual(comparableData(docs));
  });

  test("site-only allowlist has no stale entries", () => {
    for (const key of SITE_ONLY_FIELDS) {
      expect(key in site).toBe(true);
      expect(key in docs).toBe(true);
    }
  });
});
