import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = realpathSync(fileURLToPath(new URL("../", import.meta.url)));
const read = (path: string) => readFileSync(join(root, path), "utf8");

/** Markdown source with fenced code blocks and HTML comments removed. */
function prose(source: string): string {
  return source
    .replace(/^[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?^[ \t]*\1\s*$/gm, "")
    .replace(/<!--[\s\S]*?-->/g, "");
}

/** `[text](target)` and `![alt](target)` targets, plus HTML href/src attributes. */
function links(source: string): string[] {
  const out: string[] = [];
  for (const match of source.matchAll(/\[[^\]]*\]\((<[^>\n]+>|[^)\s]+)(?:[ \t]+(?:"[^"\n]*"|'[^'\n]*'|\([^\n)]*\)))?[ \t]*\)/g)) {
    out.push(match[1]);
  }
  for (const match of source.matchAll(/(?:href|src)="([^"]+)"/g)) out.push(match[1]);
  return out;
}

/** GitHub-style heading slugs: lowercase, punctuation dropped, spaces to hyphens. */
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

function withinRepository(path: string): boolean {
  const rel = relative(root, path);
  return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

const DOCS = [
  "README.md",
  "docs/README.md",
  "docs/PHANTOM-USAGE.md",
  "docs/phantom-preflight.md",
  "docs/multi-host-mcp.md",
  "docs/codex-quickstart.md",
  "docs/install-windows.md",
  "docs/ashlr-pipe.md",
  "docs/operations.md",
  "docs/benchmarks.md",
];

describe("documentation links resolve", () => {
  test("extracts Markdown link destinations with optional titles and spaces", () => {
    expect(links(prose([
      '[guide](pipe-grep-return.md "Return type")',
      "[parent](../README.md 'Readme')",
      '[example](<example output.md> "Example")',
      '[heading](#count-matching-lines)',
      '```md',
      '[example](missing.md)',
      '```',
      '<!-- [hidden](missing.md) -->',
    ].join("\n")))).toEqual([
      "pipe-grep-return.md",
      "../README.md",
      "<example output.md>",
      "#count-matching-lines",
    ]);
  });

  test("the documentation index links to the support guide", () => {
    expect(links(prose(read("docs/README.md")))).toContain("../SUPPORT.md");
  });

  test("the support link sits in hand-written text that fresh:sync keeps", () => {
    // fresh:sync rewrites everything between fresh:begin and fresh:end, so a
    // link there would be lost on the next sync.
    const handWritten = read("docs/README.md").replace(/<!-- fresh:begin [a-z-]+ -->\r?\n[\s\S]*?<!-- fresh:end -->/g, "");
    const row = prose(handWritten)
      .split(/\r?\n/)
      .find((line) => links(line).includes("../SUPPORT.md"));
    expect(row, "docs/README.md links ../SUPPORT.md outside generated blocks").toBeDefined();
    for (const use of ["question", "bug", "security"]) expect(row?.toLowerCase()).toContain(use);
  });

  for (const doc of DOCS) {
    test(`${doc}: relative file links and same-page anchors exist`, () => {
      const source = prose(read(doc));
      const slugs = anchors(source);
      const failures: string[] = [];
      let relativeFileLinks = 0;
      for (const raw of links(source)) {
        const target = raw.replace(/^<|>$/g, "");
        if (/^[a-z][a-z0-9+.-]*:/i.test(target)) {
          // Remote or mailto target: just require a parseable URL.
          if (!/^(https?|mailto):/i.test(target) || target.includes(" ")) failures.push(`${doc}: bad URI ${raw}`);
          continue;
        }
        if (target.startsWith("#")) {
          if (!slugs.has(decodeURIComponent(target.slice(1)))) failures.push(`${doc}: missing anchor ${raw}`);
          continue;
        }
        relativeFileLinks++;
        const [file, fragment] = target.split("#");
        const resolved = resolve(dirname(join(root, doc)), decodeURIComponent(file));
        if (!withinRepository(resolved)) {
          failures.push(`${doc}: link outside repository ${raw}`);
        } else if (!existsSync(resolved)) {
          failures.push(`${doc}: missing file ${raw}`);
        } else if (!withinRepository(realpathSync(resolved))) {
          failures.push(`${doc}: link outside repository ${raw}`);
        } else if (fragment && resolved.endsWith(".md")) {
          if (!anchors(prose(readFileSync(resolved, "utf8"))).has(decodeURIComponent(fragment))) {
            failures.push(`${doc}: ${file} has no heading for #${fragment}`);
          }
        }
      }
      expect(failures).toEqual([]);
      if (doc === "docs/ashlr-pipe.md") {
        expect(relativeFileLinks).toBeGreaterThan(0);
      }
    });
  }
});

describe("README Phantom Secrets section", () => {
  const readme = read("README.md");

  test("documents the phantom exec boundary and value-free detection", () => {
    expect(readme).toContain("## Plugs into Phantom Secrets");
    expect(readme).toContain("phantom exec --");
    expect(readme).toContain("phm_");
    expect(readme).toContain("phantom agent doctor");
    expect(readme).toContain("ASHLR_PHANTOM_PREFLIGHT");
    expect(readme).toContain("phantom reveal");
  });

  test("links the Phantom docs, mod contract, and sibling repo", () => {
    for (const target of [
      "docs/PHANTOM-USAGE.md",
      "docs/phantom-preflight.md",
      "mods/README.md",
      "https://github.com/ashlrai/phantom-secrets",
      "https://github.com/ashlrai/locus",
    ]) {
      expect(readme).toContain(`](${target})`);
    }
  });
});
