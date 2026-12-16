#!/usr/bin/env bun
// bump-version.ts — single source of truth for the plugin manifest version.
//
// Writes <new-version> into the public-facing manifests that must always agree
// (package.json, .claude-plugin/plugin.json, .claude-plugin/marketplace.json,
// .codex-plugin/plugin.json, server.json).
// Does NOT touch git, tags, or the CHANGELOG — release sequencing stays human/CI
// controlled. Sub-workspaces (server/, site/, vscode/) version independently and
// are intentionally excluded.
//
// Usage: bun run scripts/bump-version.ts <version>
//   e.g. bun run scripts/bump-version.ts 1.34.0
//
// See check-version-sync.ts for the CI gate that enforces agreement.

import { readFileSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

// SemVer with optional pre-release/build metadata (e.g. 1.34.0, 1.34.0-rc.1).
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

function readJson(file: string): { file: string; data: any } {
  return { file, data: JSON.parse(readFileSync(join(ROOT, file), "utf8")) };
}

export function bumpVersion(version: string): string[] {
  if (!SEMVER.test(version)) {
    throw new Error(`invalid SemVer: "${version}" (expected e.g. 1.34.0)`);
  }

  const plugins = ["package.json", ".claude-plugin/plugin.json", ".codex-plugin/plugin.json"].map(readJson);
  const registry = readJson("server.json");
  const mkt = readJson(".claude-plugin/marketplace.json");

  const packages = registry.data.packages;
  if (!Array.isArray(packages) || !packages.length) {
    throw new Error("server.json must declare at least one package");
  }
  for (const manifest of [...plugins, registry]) manifest.data.version = version;
  for (const pkg of packages) pkg.version = version;
  if (mkt.data.metadata) mkt.data.metadata.version = version;
  if (Array.isArray(mkt.data.plugins)) {
    for (const p of mkt.data.plugins) p.version = version;
  }
  const manifests = [...plugins, mkt, registry];
  for (const { file, data } of manifests) {
    writeFileSync(join(ROOT, file), JSON.stringify(data, null, 2) + "\n");
  }
  return manifests.map(({ file }) => file);
}

if (import.meta.main) {
  const version = process.argv[2];
  if (!version) {
    console.error("usage: bun run scripts/bump-version.ts <version>");
    process.exit(1);
  }
  try {
    const touched = bumpVersion(version);
    console.log(`✓ bumped to ${version}:`);
    for (const f of touched) console.log(`  - ${f}`);
  } catch (e) {
    console.error(`✗ ${(e as Error).message}`);
    process.exit(1);
  }
}
