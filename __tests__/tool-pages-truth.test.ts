/**
 * The tool pages under site/content/docs/tools/ are hand-written. Ten of them
 * were stubs that pasted a server file's header comment: the ashlr__savings
 * page described read, grep and edit and linked to a 1.7 KB compatibility
 * shim, and the ashlr__pr page said the GitHub server never mutates. This
 * test keeps each page about its own tool, pointed at the file that
 * implements it, and reachable from the sidebar.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const toolsDir = join(root, "site/content/docs/tools");
const read = (path: string) => readFileSync(join(root, path), "utf8");

const pages = readdirSync(toolsDir).filter((f) => f.endsWith(".mdx")).map((f) => f.slice(0, -4));
const nav = (JSON.parse(read("site/content/docs/tools/meta.json")) as { pages: string[] }).pages;
const catalog = new Map(
  (JSON.parse(read("servers/_tool-catalog.json")) as Array<{ name: string; module: string }>)
    .map((tool) => [tool.name, tool.module]),
);
const merged = Object.fromEntries(
  [...read("site/next.config.ts").matchAll(/^\s+"?([a-z-]+)"?: "([a-z-]+)",$/gm)].map((m) => [m[1]!, m[2]!]),
);

describe("tool doc pages", () => {
  test("the sidebar lists exactly the pages that exist", () => {
    expect([...nav].sort()).toEqual([...pages].sort());
  });

  test("no page is a pasted server header", () => {
    for (const page of pages) {
      const text = read(`site/content/docs/tools/${page}.mdx`);
      expect(text, page).not.toContain("auto-generated from the server source");
      expect(/^description: .*MCP server\.$/m.test(text), page).toBe(false);
    }
  });

  test("a page's source file is the one that implements its tool", () => {
    let checked = 0;
    for (const page of pages) {
      const text = read(`site/content/docs/tools/${page}.mdx`);
      const source = /^\*\*(?:Server|Source):\*\* .*`(servers\/[\w-]+)\.ts`/m.exec(text)?.[1];
      if (!source) continue;
      expect(existsSync(join(root, `${source}.ts`)), `${page}: ${source}.ts`).toBe(true);
      const tool = /^title: (ashlr__\w+)/m.exec(text)?.[1];
      if (!tool || !catalog.has(tool)) continue;
      expect(catalog.get(tool), `${page}: ${tool}`).toBe(`./${source.slice("servers/".length)}-handlers`);
      checked++;
    }
    expect(checked).toBeGreaterThan(10);
  });

  test("every default tool is named on a hand-written page", () => {
    const handWritten = pages
      .filter((page) => page !== "index" && page !== "capabilities")
      .map((page) => read(`site/content/docs/tools/${page}.mdx`))
      .join("\n");
    const missing = [...catalog.keys()].filter((tool) => !new RegExp(`\\b${tool}\\b`).test(handWritten));
    expect(missing).toEqual([]);
  });

  test("merged pages redirect to a page that exists", () => {
    expect(Object.keys(merged).length).toBeGreaterThan(0);
    for (const [from, to] of Object.entries(merged)) {
      expect(pages, `${from} was merged, so it has no page`).not.toContain(from);
      expect(pages, `${from} redirects to ${to}`).toContain(to);
    }
  });

  test("links between docs pages point at a tool page that exists", () => {
    const bad: string[] = [];
    const walk = (dir: string): string[] =>
      readdirSync(join(root, dir), { withFileTypes: true }).flatMap((entry) =>
        entry.isDirectory() ? walk(`${dir}/${entry.name}`) : entry.name.endsWith(".mdx") ? [`${dir}/${entry.name}`] : [],
      );
    for (const file of walk("site/content/docs")) {
      for (const link of read(file).matchAll(/\]\(\/docs\/tools\/([\w-]+)/g)) {
        if (!pages.includes(link[1]!)) bad.push(`${file}: /docs/tools/${link[1]}`);
      }
    }
    expect(bad).toEqual([]);
  });
});
