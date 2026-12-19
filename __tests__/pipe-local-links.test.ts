import { expect, test } from "bun:test";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const site = fileURLToPath(new URL("../site/", import.meta.url));
const pipePage = new URL("/docs/tools/pipe", "https://site.invalid");

function localLinks(source: string): string[] {
  const prose = source
    .replace(/^[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?^[ \t]*\1\s*$/gm, "")
    .replace(/<!--[\s\S]*?-->|\{\/\*[\s\S]*?\*\/\}/g, "");
  return [...prose.matchAll(/\[[^\]\n]*\]\(\s*(?:<([^>\n]+)>|([^\s)]+))(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*\)/g)]
    .map((match) => match[1] ?? match[2])
    .filter((target) => !/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(target));
}

function isFile(path: string): boolean {
  return existsSync(path) && statSync(path).isFile();
}

function resolves(target: string): boolean {
  // Resolve against the rendered page URL, using the site's extensionless routes.
  const path = decodeURIComponent(new URL(target, pipePage).pathname).replace(/\/$/, "");
  if (path === "/docs" || path.startsWith("/docs/")) {
    const doc = join(site, "content", path);
    // Fumadocs maps foo.mdx to /docs/foo and foo/index.mdx to /docs/foo.
    return isFile(join(doc, "index.mdx")) || (!path.endsWith("/index") && isFile(`${doc}.mdx`));
  }
  return isFile(join(site, "public", path))
    || isFile(join(site, "app", path, "page.tsx"))
    || isFile(join(site, "app", path, "route.ts"));
}

test("pipe guide local links resolve to site routes or public files offline", () => {
  const guide = readFileSync(join(site, "content/docs/tools/pipe.mdx"), "utf8");
  const targets = localLinks(guide);
  expect(targets.length).toBeGreaterThan(0);
  expect(targets.filter((target) => !resolves(target))).toEqual([]);
});

test("pipe link check follows the site's URL and index conventions", () => {
  for (const target of [
    "/docs/tools/grep", "./read", "../concepts/env-vars", "/docs/tools/",
    "/docs", "/install.sh", "/pricing", "#usage", "grep?view=docs#usage",
  ]) {
    expect(resolves(target), target).toBe(true);
  }
  for (const target of [
    "/docs/tools/missing-page", "/docs/tools/index", "/docs/tools/grep.mdx",
    "/logos", "/missing-file.svg",
  ]) {
    expect(resolves(target), target).toBe(false);
  }
});

test("pipe link check ignores remote URLs and non-rendered examples", () => {
  expect(localLinks([
    "[local](/docs/tools/read)",
    '[local with title](<../concepts/env-vars> "Environment variables")',
    "[remote](https://example.com)",
    "[protocol-relative](//example.com)",
    "[email](mailto:docs@example.com)",
    "```md",
    "[example](/missing)",
    "```",
    "<!-- [comment](/missing) -->",
    "{/* [MDX comment](/missing) */}",
  ].join("\n"))).toEqual(["/docs/tools/read", "../concepts/env-vars"]);
});
