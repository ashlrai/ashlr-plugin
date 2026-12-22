#!/usr/bin/env bun
// Maintained product copy only: historical releases and usage examples are not current claims.
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CliError, debugEnabled, formatError } from "./lib/cli-errors.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
export const countFiles = [
  ".claude-plugin/plugin.json", ".claude-plugin/marketplace.json", ".codex-plugin/plugin.json",
  "CONTRIBUTING.md", "README.md", "docs/architecture.md", "docs/billing.md",
  "docs/command-examples.md", "docs/competitive-wozcode.md", "docs/index.html", "docs/launch-post.md",
  "docs/launch/hn.md", "docs/launch/reddit.md", "docs/launch/x.md",
  "docs/multi-host-mcp.md", "docs/press-kit/fact-sheet.md", "docs/pricing.md",
  "docs/producthunt.md", "docs/social.md", "examples/mcp-client/README.md",
  "ports/README.md", "ports/goose/recipe.yaml", "scripts/smoke-tools.ts",
  "site/content/docs/contributing/architecture.mdx", "site/content/docs/getting-started/index.mdx",
  "site/content/docs/index.mdx", "site/content/docs/pro/index.mdx", "site/content/docs/pro/pricing.mdx",
  "site/content/docs/tools/capabilities.mdx", "site/content/docs/tools/index.mdx",
  "site/content/docs/tools/pipe.mdx", "site/lib/docs.generated.json", "site/lib/product.generated.json",
  "video/src/compositions/BrowserFrame.tsx",
];

export function syncToolCounts(root: string, check: boolean): { count: number; changed: string[] } {
  const catalog: unknown = JSON.parse(readFileSync(resolve(root, "servers/_tool-catalog.json"), "utf8"));
  if (!Array.isArray(catalog) || !catalog.length || catalog.some((tool) =>
    !tool || typeof tool.name !== "string" || (tool.enableEnv !== undefined && typeof tool.enableEnv !== "string")
  ) || new Set(catalog.map((tool) => tool.name)).size !== catalog.length) {
    throw new CliError({
      what: "servers/_tool-catalog.json is not a valid tool catalog",
      why: "it must be a non-empty array of tools with unique string names (and a string enableEnv where present)",
      fix: "regenerate it with: bun run scripts/gen-tool-catalog.ts   then rerun this",
    });
  }
  const count = catalog.filter((tool) => !tool.enableEnv).length;
  if (!count) {
    throw new CliError({
      what: "the tool catalog has no default tools",
      why: "every entry in servers/_tool-catalog.json carries enableEnv, so there is no count to write",
      fix: "regenerate it with: bun run scripts/gen-tool-catalog.ts   then rerun this",
    });
  }
  const changed: string[] = [];
  const updates: Array<{ path: string; text: string }> = [];
  for (const file of countFiles) {
    const path = resolve(root, file);
    const before = readFileSync(path, "utf8");
    let matches = 0;
    const replace = (pattern: RegExp, numberGroup: "first" | "last" = "first") => {
      after = after.replace(pattern, (_match, a: string, b: string) => {
        matches++;
        return numberGroup === "first" ? `${count}${b}` : `${a}${count}`;
      });
    };
    let after = before;
    replace(/\b(\d+)( (?:token-efficient |default )?MCP tools\b)/g);
    replace(/(\b(?:all |exposes |exposes \*\*|server: |with all ))(\d+)(?= (?:default )?tools\b)/gi, "last");
    if (file === "docs/social.md") replace(/\b(\d+)( tools\. Reproducible)/g);
    replace(/(\bMCP tools \()(\d+)(?=\)| total\))/g, "last");
    replace(/("mcpTools":\s*)(\d+)/g, "last");
    replace(/(EXPECTED_TOOL_COUNT = )(\d+)/g, "last");
    if (!matches) {
      throw new CliError({
        what: `no tool count found in ${file}`,
        why: "the file is on this script's list, but none of its count patterns (for example \"53 MCP tools\") matches any more",
        fix: `restore a count phrase in ${file}, or remove it from countFiles in scripts/sync-tool-counts.ts`,
      });
    }
    if (before !== after) {
      changed.push(file);
      updates.push({ path, text: after });
    }
  }
  if (!check) for (const update of updates) writeFileSync(update.path, update.text);
  return { count, changed };
}

if (import.meta.main) {
  try {
    const args = process.argv.slice(2);
    if (args.some((arg) => arg !== "--check")) {
      throw new CliError({
        what: `unknown argument ${JSON.stringify(args.find((arg) => arg !== "--check"))}`,
        why: "the only flag is --check, which reports drift without writing",
        fix: "bun run scripts/sync-tool-counts.ts --check",
      });
    }
    const check = args.includes("--check");
    const result = syncToolCounts(ROOT, check);
    console.log(`Default MCP tools: ${result.count}; ${result.changed.length} file(s) ${check ? "out of sync" : "updated"}`);
    for (const file of result.changed) console.log(file);
    if (check && result.changed.length) process.exitCode = 1;
  } catch (error) {
    process.stderr.write(formatError(error, debugEnabled(), "sync-tool-counts"));
    process.exitCode = 1;
  }
}
