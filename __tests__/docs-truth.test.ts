/**
 * Guards public and contributor docs against drift from real code, routes,
 * env vars, and command paths.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { snipCompact } from "@ashlr/core-efficiency/compression";
import { AST_THRESHOLD } from "../servers/read-server";
import { DEFAULT_THRESHOLD_BYTES } from "../servers/_summarize";

const root = join(import.meta.dir, "..");
const read = (rel: string) => readFileSync(join(root, rel), "utf8");

function walk(dir: string, exts: string[]): string[] {
  const out: string[] = [];
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    if (["node_modules", ".git", ".next", "dist", "out", "coverage"].includes(ent.name)) continue;
    const p = join(dir, ent.name);
    if (ent.isDirectory()) out.push(...walk(p, exts));
    else if (exts.some((ext) => ent.name.endsWith(ext))) out.push(p);
  }
  return out;
}

describe("docs truth against repository reality", () => {
  test("every ASHLR_* env var in env-vars.mdx is referenced in code", () => {
    const doc = read("site/content/docs/concepts/env-vars.mdx");
    const documented = [...doc.matchAll(/^\|\s*`(ASHLR_[A-Z0-9_]+)`\s*\|/gm)].map((m) => m[1]!);
    expect(documented.length).toBeGreaterThan(20);

    const codeRoots = ["servers", "hooks", "scripts", "mods", "server", "site", "vscode"];
    const codeText = codeRoots
      .flatMap((dir) => walk(join(root, dir), [".ts", ".tsx", ".mjs", ".js", ".sh", ".ps1"]))
      .map((file) => readFileSync(file, "utf8"))
      .join("\n");

    const dead = documented.filter((name) => !codeText.includes(name));
    expect(dead).toEqual([]);
  });

  test("every /docs/... link in site/content/docs resolves to an MDX page", () => {
    const pages = walk(join(root, "site/content/docs"), [".mdx"]);
    const broken: string[] = [];

    for (const page of pages) {
      const text = readFileSync(page, "utf8")
        .replace(/^[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?^[ \t]*\1\s*$/gm, "")
        .replace(/`[^`]+`/g, "");
      for (const match of text.matchAll(/\]\(\/docs\/([^)#\s]+)/g)) {
        const slug = match[1]!.replace(/\/$/, "");
        const direct = join(root, "site/content/docs", `${slug}.mdx`);
        const index = join(root, "site/content/docs", slug, "index.mdx");
        if (!existsSync(direct) && !existsSync(index)) {
          broken.push(`${page}: /docs/${slug}`);
        }
      }
    }

    expect(broken).toEqual([]);
  });

  test("commands/*.md do not invoke scripts through the legacy ~/.claude/plugins/ashlr-plugin/ path", () => {
    const offenders: string[] = [];
    for (const file of readdirSync(join(root, "commands")).filter((f) => f.endsWith(".md"))) {
      const content = read(`commands/${file}`);
      if (/bun\s+run\s+["']?~\/\.claude\/plugins\/ashlr-plugin\/scripts\//.test(content)) {
        offenders.push(`commands/${file}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  test("Pro and deployment docs match real site and API routes", () => {
    const setup = read("site/content/docs/pro/setup.mdx");
    expect(setup).not.toContain("/ashlr-settings proToken");
    expect(setup).not.toContain("plugin.ashlr.ai/leaderboard");
    expect(setup).toContain("plugin.ashlr.ai/community");

    const backend = read("site/content/docs/pro/backend.mdx");
    expect(backend).not.toContain("/v1/stats");
    expect(backend).toContain("/stats/sync");
    expect(backend).toContain("/u/:userId/badge.svg");

    const cloudGenome = read("site/content/docs/pro/cloud-genome.mdx");
    expect(cloudGenome).not.toContain("/v1/genome/push");
    expect(cloudGenome).toContain("/genome/:id/push");

    const railway = read("server/docs/railway-deployment.md");
    expect(railway).not.toContain("/webhooks/stripe");
    expect(railway).not.toContain("/v1/llm/summarize");
    expect(railway).not.toContain("/v1/stats/aggregate");
    expect(railway).toContain("/billing/webhook");
  });

  test("read bypassSummary, team genome, and mods verification commands stay accurate", () => {
    expect(read("site/content/docs/concepts/snipcompact.mdx")).not.toMatch(
      /bypassSummary:\s*true.*get snipCompact/i,
    );
    // The page once described an 80/40-line budget and an "N lines elided"
    // marker. snipCompact keeps 800 characters at each end around a fixed marker.
    const snipDoc = read("site/content/docs/concepts/snipcompact.mdx");
    const block = "x".repeat(3000);
    const snipped = snipCompact([
      { role: "user", content: [{ type: "tool_result", tool_use_id: "t", content: `HEAD${block}TAIL` }] },
    ])[0]!.content as { content: string }[];
    expect(snipped[0]!.content).toBe(`HEAD${"x".repeat(796)}\n\n[... truncated ...]\n\n${"x".repeat(796)}TAIL`);
    expect(snipDoc).toContain("first 800 characters");
    expect(snipDoc).toContain("[... truncated ...]");
    expect(snipDoc).toContain("last 800 characters");
    expect(snipDoc).not.toMatch(/\d+ lines elided|HEAD = \d+ lines/);
    expect(snipDoc).toContain(`${AST_THRESHOLD.toLocaleString("en-US")} characters`);
    expect(snipDoc).toContain(`${DEFAULT_THRESHOLD_BYTES.toLocaleString("en-US")} bytes`);
    expect(read("site/content/docs/pro/hosted-summarization.mdx")).not.toMatch(
      /bypassSummary:\s*true.*snipCompact/i,
    );
    expect(read("docs/team-genome.md")).not.toContain("ASHLR_TEAM_GENOME_ID");

    const modsReadme = read("mods/README.md");
    expect(modsReadme).not.toContain("hooks/phantom-policy.test.ts");
    expect(modsReadme).toContain("__tests__/phantom-policy.test.ts");
    expect(existsSync(join(root, "__tests__/phantom-policy.test.ts"))).toBe(true);
  });
});
