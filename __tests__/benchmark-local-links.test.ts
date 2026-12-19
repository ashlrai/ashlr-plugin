import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const DOC_URL = new URL("../docs/benchmarks.md", import.meta.url);
const DOC_PATH = fileURLToPath(DOC_URL);
const DOC_DIR = dirname(DOC_PATH);

function prose(source: string): string {
  return source
    .replace(/^[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?^[ \t]*\1\s*$/gm, "")
    .replace(/<!--[\s\S]*?-->/g, "");
}

function markdownTargets(source: string): string[] {
  return [...source.matchAll(/\[[^\]]*\]\(([^)\s]+)\)/g)].map((match) => match[1]!);
}

function anchors(source: string): Set<string> {
  const slugs = new Set<string>();
  for (const match of source.matchAll(/^#{1,6}\s+(.+?)\s*$/gm)) {
    slugs.add(
      match[1]
        .toLowerCase()
        .replace(/[^\p{L}\p{N}_ -]/gu, "")
        .replace(/ /g, "-"),
    );
  }
  return slugs;
}

function isRelativeMarkdownTarget(target: string): boolean {
  if (target.startsWith("#") || target.startsWith("/")) return false;
  if (/^[a-z][a-z0-9+.-]*:/i.test(target)) return false;
  const [file] = target.split("#");
  return file.endsWith(".md");
}

describe("docs/benchmarks.md local markdown links", () => {
  test("every relative Markdown file link resolves from the document directory", () => {
    const source = prose(readFileSync(DOC_PATH, "utf8"));
    const targets = markdownTargets(source).filter((target) => isRelativeMarkdownTarget(target.replace(/^<|>$/g, "")));

    expect(targets.length).toBeGreaterThan(0);

    const failures: string[] = [];
    for (const raw of targets) {
      const target = raw.replace(/^<|>$/g, "");
      const [file, fragment] = target.split("#");
      const resolved = resolve(DOC_DIR, decodeURIComponent(file));

      if (!existsSync(resolved)) {
        failures.push(`missing file ${raw}`);
        continue;
      }

      if (!fragment) continue;

      const linked = prose(readFileSync(resolved, "utf8"));
      if (!anchors(linked).has(decodeURIComponent(fragment))) {
        failures.push(`${file} has no heading for #${fragment}`);
      }
    }

    expect(failures).toEqual([]);
  });
});
