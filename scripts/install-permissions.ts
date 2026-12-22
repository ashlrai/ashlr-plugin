#!/usr/bin/env bun
/**
 * install-permissions.ts — add ashlr MCP tool wildcards to ~/.claude/settings.json
 * so Claude Code stops prompting on every mcp__ashlr-*__ call in bypassPermissions mode.
 *
 * Usage:
 *   bun run scripts/install-permissions.ts            # add entries
 *   bun run scripts/install-permissions.ts --dry-run  # preview without writing
 *   bun run scripts/install-permissions.ts --remove   # undo (strip ashlr entries)
 *   bun run scripts/install-permissions.ts --settings /path/to/settings.json
 *
 * Exits 0 on success; 1 only on unrecoverable I/O errors.
 */

import { mkdir, readFile, realpath, rename, writeFile } from "fs/promises";
import { homedir } from "os";
import { dirname, join } from "path";
import { randomBytes } from "crypto";
import { fileURLToPath } from "url";
import { CliError, exitWithError, guardFlags } from "./lib/cli-errors.ts";
import { claudeSettingsPath } from "../servers/_ashlr-config.ts";
import { resolvePluginRoot } from "./lib/plugin-root.ts";

// ---------- types ----------

export interface PermissionsResult {
  added: string[];
  alreadyPresent: string[];
  removed: string[];
  dryRun: boolean;
  settingsPath: string;
}

// ---------- plugin.json helpers ----------

export async function readMcpServerNames(pluginRoot: string): Promise<string[]> {
  try {
    const raw = await readFile(join(pluginRoot, ".claude-plugin/plugin.json"), "utf8");
    const parsed = JSON.parse(raw) as { mcpServers?: Record<string, unknown> };
    if (parsed.mcpServers && typeof parsed.mcpServers === "object") {
      const keys = Object.keys(parsed.mcpServers);
      // v1.13 router consolidation: a single "ashlr" entry fronts every tool.
      // Existing user settings.json blocks (mcp__ashlr-efficiency__*, etc.)
      // still need the per-server wildcards to match, so fall through to the
      // hardcoded list below when the manifest is collapsed.
      if (!(keys.length === 1 && keys[0] === "ashlr")) {
        return keys;
      }
    }
  } catch {
    // fall through to default list
  }
  // fallback: hard-coded list in case plugin.json is unreadable
  return [
    "ashlr-efficiency",
    "ashlr-sql",
    "ashlr-bash",
    "ashlr-tree",
    "ashlr-http",
    "ashlr-diff",
    "ashlr-logs",
    "ashlr-genome",
    "ashlr-orient",
    "ashlr-github",
    "ashlr-glob",
    "ashlr-webfetch",
  ];
}

/** Build the full list of allow entries we manage: per-server wildcards + catch-all. */
export function buildAshlrEntries(serverNames: string[]): string[] {
  const entries: string[] = serverNames.map((name) => `mcp__${name}__*`);
  // Legacy catch-all for pre-router `mcp__ashlr-<server>__*` names.
  entries.push("mcp__ashlr-*");
  // v1.13+ router canonical names are `mcp__plugin_ashlr_ashlr__ashlr__<tool>`.
  // Without this entry /ashlr-allow silently fails to stop Claude Code from
  // prompting on every tool call. Covers every future router-exposed tool.
  entries.push("mcp__plugin_ashlr_*");
  return entries;
}

/** Returns true if `entry` is one we own (matches ashlr pattern). */
export function isAshlrEntry(entry: string): boolean {
  // Both catch-all literals (`mcp__ashlr-*`, `mcp__plugin_ashlr_*`) are covered
  // by these prefix regexes — no need for explicit string equality checks.
  return /^mcp__ashlr(-|__)/.test(entry) || /^mcp__plugin_ashlr_/.test(entry);
}

// ---------- settings.json I/O ----------

export async function readSettings(settingsPath: string): Promise<Record<string, unknown>> {
  // Resolve symlinks so rename() lands at the real path
  const resolved = await realpath(settingsPath).catch(() => settingsPath);
  let raw: string;
  try {
    raw = await readFile(resolved, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return {}; // no settings yet: start fresh
    throw new CliError({
      what: `${settingsPath} could not be read`,
      why: (err as Error).message,
      fix: `check the file's permissions (ls -l "${settingsPath}"), then rerun this`,
    });
  }
  // Starting fresh on a file that exists would overwrite the user's own settings.
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new CliError({
      what: `${settingsPath} is not valid JSON, so it was left untouched`,
      why: (err as Error).message,
      fix: `repair the JSON in that file (or move it aside: mv "${settingsPath}" "${settingsPath}.bad"), then rerun this`,
    });
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new CliError({
      what: `${settingsPath} is not a JSON object, so it was left untouched`,
      why: "Claude Code settings are an object like {\"permissions\": {...}}",
      fix: `repair that file (or move it aside: mv "${settingsPath}" "${settingsPath}.bad"), then rerun this`,
    });
  }
  return parsed as Record<string, unknown>;
}

async function writeSettingsAtomic(settingsPath: string, data: Record<string, unknown>): Promise<void> {
  await mkdir(dirname(settingsPath), { recursive: true });
  const tmp = settingsPath + ".tmp." + process.pid + "." + randomBytes(3).toString("hex");
  await writeFile(tmp, JSON.stringify(data, null, 2) + "\n", "utf8");
  try {
    // If the file is a symlink resolve to target for the rename
    const target = await realpath(settingsPath).catch(() => settingsPath);
    await rename(tmp, target);
  } catch (err) {
    // best-effort: temp file cleanup on a failed rename — if unlink itself fails (e.g. file already gone) the original rename error is still what the caller needs to see, so swallow this.
    await import("fs/promises").then((m) => m.unlink(tmp)).catch(() => {});
    throw err;
  }
}

// ---------- core logic ----------

export interface InstallOptions {
  dryRun?: boolean;
  remove?: boolean;
  settingsPath?: string;
  pluginRoot?: string;
  /**
   * When true, suppress any stdin prompts and proceed with the write
   * unconditionally. Used by `hooks/session-start.ts` first-run
   * auto-consent flow so the hook never blocks waiting for input.
   */
  nonInteractive?: boolean;
}

export async function installPermissions(opts: InstallOptions = {}): Promise<PermissionsResult> {
  const here = dirname(fileURLToPath(import.meta.url));
  const resolvedRoot = opts.pluginRoot ?? resolvePluginRoot(here) ?? here;
  const settingsPath = opts.settingsPath ?? claudeSettingsPath(homedir());

  const serverNames = await readMcpServerNames(resolvedRoot);
  const ashlrEntries = buildAshlrEntries(serverNames);

  const settings = await readSettings(settingsPath);

  // Ensure permissions.allow exists
  if (!settings.permissions || typeof settings.permissions !== "object" || Array.isArray(settings.permissions)) {
    settings.permissions = {};
  }
  const perms = settings.permissions as Record<string, unknown>;
  if (!Array.isArray(perms.allow)) {
    perms.allow = [];
  }
  const allow = perms.allow as string[];

  const result: PermissionsResult = {
    added: [],
    alreadyPresent: [],
    removed: [],
    dryRun: opts.dryRun ?? false,
    settingsPath,
  };

  if (opts.remove) {
    // Strip all ashlr entries
    const kept = allow.filter((e) => !isAshlrEntry(e));
    result.removed = allow.filter((e) => isAshlrEntry(e));
    if (!opts.dryRun && result.removed.length > 0) {
      perms.allow = kept;
      await writeSettingsAtomic(settingsPath, settings);
    }
    return result;
  }

  // Add mode: idempotent. Per-server wildcards (e.g. `mcp__ashlr-foo__*`) are
  // subsumed by the catch-alls `mcp__ashlr-*` / `mcp__plugin_ashlr_*` — when
  // a catch-all is already present, skip the per-server entries it covers
  // instead of re-adding them on every invocation.
  const hasAshlrCatchAll = allow.includes("mcp__ashlr-*");
  const hasPluginCatchAll = allow.includes("mcp__plugin_ashlr_*");
  for (const entry of ashlrEntries) {
    const isCatchAll = entry === "mcp__ashlr-*" || entry === "mcp__plugin_ashlr_*";
    const subsumed =
      !isCatchAll &&
      ((hasAshlrCatchAll && entry.startsWith("mcp__ashlr-")) ||
        (hasPluginCatchAll && entry.startsWith("mcp__plugin_ashlr_")));
    if (allow.includes(entry) || subsumed) {
      result.alreadyPresent.push(entry);
    } else {
      result.added.push(entry);
    }
  }

  if (!opts.dryRun && result.added.length > 0) {
    for (const entry of result.added) {
      allow.push(entry);
    }
    await writeSettingsAtomic(settingsPath, settings);
  }

  return result;
}

// ---------- main ----------

function formatResult(r: PermissionsResult): string {
  const lines: string[] = [];
  const prefix = r.dryRun ? "[dry-run] " : "";

  if (r.removed.length > 0) {
    lines.push(`${prefix}Removed ${r.removed.length} ashlr permission entr${r.removed.length === 1 ? "y" : "ies"}:`);
    for (const e of r.removed) lines.push(`  - ${e}`);
  } else if (r.added.length === 0 && r.alreadyPresent.length === 0 && !r.removed.length) {
    // remove mode, nothing to do
    lines.push(`${prefix}No ashlr permission entries found to remove.`);
  }

  if (r.added.length > 0) {
    lines.push(`${prefix}Added ${r.added.length} entr${r.added.length === 1 ? "y" : "ies"} to ${r.settingsPath}:`);
    for (const e of r.added) lines.push(`  + ${e}`);
  }

  if (r.alreadyPresent.length > 0) {
    lines.push(`Already present (${r.alreadyPresent.length}): ${r.alreadyPresent.join(", ")}`);
  }

  if (r.added.length === 0 && r.alreadyPresent.length > 0 && r.removed.length === 0) {
    lines.push("All ashlr MCP tool entries already in allowlist. Nothing to do.");
  }

  if (!r.dryRun && r.added.length > 0) {
    lines.push("");
    lines.push("Restart Claude Code (or run /reload-plugins) to pick up the new permissions.");
  }

  return lines.join("\n");
}

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  guardFlags("ashlr install-permissions", "install-permissions", args, { flags: ["--dry-run", "--remove", "--json", "-h", "--help"], valued: { "--settings": "string" } });
  const dryRun = args.includes("--dry-run");
  const remove = args.includes("--remove");

  let settingsPath: string | undefined;
  const settingsIdx = args.indexOf("--settings");
  if (settingsIdx !== -1 && args[settingsIdx + 1]) {
    settingsPath = args[settingsIdx + 1];
  }

  const result = await installPermissions({ dryRun, remove, settingsPath });
  process.stdout.write(formatResult(result) + "\n");
  return 0;
}

if (import.meta.main) {
  main()
    .then((code) => process.exit(code))
    .catch(exitWithError("ashlr install-permissions", 1));
}
