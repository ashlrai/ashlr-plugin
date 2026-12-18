import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const DOCS_PATH = "../docs/benchmarks-v2.json";
const SITE_PATH = "../site/public/benchmarks-v2.json";

function orderedGrepPatternNamesFromJson(raw: string, source: string): string[] {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch (error) {
    throw new Error(`${source}: invalid JSON`, { cause: error });
  }

  if (data === null || typeof data !== "object" || Array.isArray(data)) {
    throw new Error(`${source}: top-level JSON must be an object`);
  }

  const samples = (data as { samples?: { ashlr__grep?: unknown } }).samples?.ashlr__grep;
  if (!Array.isArray(samples) || samples.length === 0) {
    throw new Error(`${source}: samples.ashlr__grep must be a non-empty array`);
  }

  return samples.map((sample, index) => {
    const pattern = (sample as { pattern?: unknown } | null)?.pattern;
    if (typeof pattern !== "string" || pattern.trim().length === 0) {
      throw new Error(`${source}: samples.ashlr__grep[${index}].pattern must be a non-empty string`);
    }
    return pattern;
  });
}

function orderedGrepPatternNamesFromFile(relativePath: string): string[] {
  return orderedGrepPatternNamesFromJson(
    readFileSync(new URL(relativePath, import.meta.url), "utf8"),
    relativePath,
  );
}

test("docs and site benchmark snapshots parse and expose the same ordered grep pattern names", () => {
  const docs = orderedGrepPatternNamesFromFile(DOCS_PATH);
  const site = orderedGrepPatternNamesFromFile(SITE_PATH);

  expect(docs).toEqual(["function ", "import ", "TODO", "class ", "interface "]);
  expect(site).toEqual(docs);
});

test("ordered grep pattern comparison catches drift in names or order", () => {
  const docs = orderedGrepPatternNamesFromJson(
    JSON.stringify({ samples: { ashlr__grep: [{ pattern: "function " }, { pattern: "TODO" }] } }),
    "docs fixture",
  );
  const site = orderedGrepPatternNamesFromJson(
    JSON.stringify({ samples: { ashlr__grep: [{ pattern: "TODO" }, { pattern: "function " }] } }),
    "site fixture",
  );

  expect(site).not.toEqual(docs);
});

test("ordered grep pattern loader rejects invalid benchmark JSON", () => {
  const dir = mkdtempSync(join(tmpdir(), "benchmark-v2-order-"));
  const file = join(dir, "broken.json");
  const fileUrl = pathToFileURL(file).href;

  try {
    writeFileSync(file, "{");
    expect(() => orderedGrepPatternNamesFromJson(readFileSync(file, "utf8"), fileUrl)).toThrow(`${fileUrl}: invalid JSON`);

    writeFileSync(file, JSON.stringify({ samples: { ashlr__grep: [{ pattern: "   " }] } }));
    expect(() => orderedGrepPatternNamesFromJson(readFileSync(file, "utf8"), fileUrl))
      .toThrow(`${fileUrl}: samples.ashlr__grep[0].pattern must be a non-empty string`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
