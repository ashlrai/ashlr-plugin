import { readFileSync } from "node:fs";

// docs/benchmarks-v2.json is the canonical snapshot (written by
// scripts/run-benchmark.ts); site/public/benchmarks-v2.json is the copy the
// site serves. Benchmark data must match across the two files, but the
// explanatory prose fields may intentionally differ — the site copy can carry
// web-tailored methodology or caveat text.
export const EXPLANATORY_TEXT_FIELDS = ["methodology", "caveat"] as const;

export const BENCHMARK_V2_DOCS_PATH = "../docs/benchmarks-v2.json";
export const BENCHMARK_V2_SITE_PATH = "../site/public/benchmarks-v2.json";

export type BenchmarkV2Data = Record<string, unknown>;

export function loadBenchmarkV2(relativePath: string): BenchmarkV2Data {
  return JSON.parse(readFileSync(new URL(relativePath, import.meta.url), "utf8")) as BenchmarkV2Data;
}

/** Shallow copy with the explanatory prose fields removed. */
export function withoutExplanatoryText(data: BenchmarkV2Data): BenchmarkV2Data {
  const copy = { ...data };
  for (const key of EXPLANATORY_TEXT_FIELDS) delete copy[key];
  return copy;
}
