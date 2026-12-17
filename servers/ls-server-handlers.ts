/**
 * ls-server-handlers — side-effect module.
 *
 * Importing this file registers the ashlr__ls tool into the shared registry
 * (_tool-base.ts). Used by both the standalone entry point (ls-server.ts)
 * and the router (_router.ts via _router-handlers.ts).
 */

import { registerTool, type ToolCallContext, type ToolResult } from "./_tool-base";
import { existsSync, readdirSync, statSync } from "fs";
import { dirname, resolve } from "path";
import { spawnSync } from "child_process";
import { recordSaving as recordSavingCore } from "./_stats";
import { clampToCwd } from "./_cwd-clamp";
import { CliError } from "../scripts/lib/cli-errors";

// ---------------------------------------------------------------------------
// Types + constants
// ---------------------------------------------------------------------------

interface LsOptions {
  path?: string;
  maxEntries?: number;
  sizes?: boolean;
  bypassSummary?: boolean;
}

interface Entry {
  name: string;
  dir: boolean;
  size: number;
}

const DEFAULT_MAX = 80;

// ---------------------------------------------------------------------------
// Core logic (exported for tests)
// ---------------------------------------------------------------------------

function listDir(rootAbs: string): Entry[] {
  let names: string[];
  if (!existsSync(rootAbs)) {
    throw new CliError({
      what: `No such path: ${rootAbs}`,
      why: "no file or folder is at that path (relative paths resolve from the project root)",
      fix: `check the spelling, or list the parent with ashlr__ls {"path": "${dirname(rootAbs)}"} and pick the right entry`,
    });
  }
  const st = statSync(rootAbs);
  if (!st.isDirectory()) {
    throw new CliError({
      what: `Not a directory: ${rootAbs}`,
      why: "ashlr__ls lists the entries of a folder; this path resolves to a file",
      fix: `read the file with ashlr__read {"path": "${rootAbs}"}, or pass its parent directory`,
    });
  }

  // One git call does the whole probe: it exits non-zero outside a work tree
  // (the same signal the old `rev-parse --is-inside-work-tree` pre-check
  // produced) and lists tracked + non-ignored untracked paths in a single
  // spawn. -z keeps filenames with newlines as one record. Same command as
  // tree-server and glob-server use.
  const git = spawnSync(
    "git",
    ["-C", rootAbs, "ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    { encoding: "utf-8", timeout: 5000, maxBuffer: 50 * 1024 * 1024 },
  );
  if (git.status === 0) {
    const set = new Set<string>();
    for (const line of git.stdout.split("\0")) {
      const first = line.split("/")[0];
      if (first) set.add(first);
    }
    if (set.size > 0) {
      names = Array.from(set);
    } else {
      // Fallback for an empty index (fresh repo / all files ignored). Exclude
      // ".git" so the fallback can't leak the repo internals the git-aware
      // path never lists. A thrown fs error keeps its code + path so the
      // caller sees the shared permission/missing-path fix text.
      names = readdirSync(rootAbs).filter((n) => n !== ".git");
    }
    // An empty listing (fresh repo / all files ignored) falls back to the
    // directory itself, minus ".git" so the fallback can't leak the repo
    // internals the git-aware path never lists. A thrown fs error keeps its
    // code + path so the caller sees the shared permission/missing-path fix text.
    names = set.size > 0 ? Array.from(set) : readdirSync(rootAbs).filter((n) => n !== ".git");
  } else {
    names = readdirSync(rootAbs);
  }

  const entries: Entry[] = [];
  for (const name of names) {
    if (name === ".DS_Store") continue;
    try {
      const st = statSync(resolve(rootAbs, name));
      entries.push({ name, dir: st.isDirectory(), size: st.size });
    } catch {
      // Broken symlink / permission denied — skip.
    }
  }
  entries.sort((a, b) => {
    if (a.dir !== b.dir) return a.dir ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
  return entries;
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}K`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)}M`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(1)}G`;
}

function renderEntries(entries: Entry[], sizes: boolean, maxEntries: number, elided = 0): string {
  const shown = entries.slice(0, maxEntries);
  const lines: string[] = [];
  for (const e of shown) {
    const name = e.dir ? `${e.name}/` : e.name;
    if (sizes && !e.dir) {
      lines.push(`${formatSize(e.size).padStart(7)}  ${name}`);
    } else if (sizes) {
      lines.push(`${"—".padStart(7)}  ${name}`);
    } else {
      lines.push(name);
    }
  }
  if (elided > 0) {
    lines.push(`[… ${elided} ${elided === 1 ? "entry" : "entries"} elided — pass bypassSummary:true to see the full list]`);
  }
  return lines.join("\n");
}

export async function handleLs(args: LsOptions): Promise<string> {
  const maxEntries = Math.max(1, Math.min(1000, args.maxEntries ?? DEFAULT_MAX));
  const sizes = args.sizes === true;
  const bypass = args.bypassSummary === true;

  const clamp = clampToCwd(args.path, "ashlr__ls");
  if (!clamp.ok) return clamp.message;
  const rootAbs = clamp.abs;

  const result = listDir(rootAbs);

  const total = result.length;
  const max = bypass ? total : maxEntries;
  const elided = Math.max(0, total - max);
  const rendered = renderEntries(result, sizes, max, elided);

  const baseline = result.reduce((acc, e) => acc + e.name.length + 12, 0);
  await recordSavingCore(baseline, rendered.length, "ashlr__ls");

  const header = `${rootAbs}  ·  ${total} ${total === 1 ? "entry" : "entries"}${elided ? ` (${max} shown)` : ""}`;
  return `${header}\n${rendered}`;
}

// ---------------------------------------------------------------------------
// Registration (side-effect on import)
// ---------------------------------------------------------------------------

registerTool({
  name: "ashlr__ls",
  description:
    "Gitignore-aware directory listing. Compact columnar output with elision past maxEntries (default 80). Set bypassSummary:true to see all entries.",
  inputSchema: {
    type: "object",
    properties: {
      path:          { type: "string",  description: "Directory to list (absolute or cwd-relative). Default '.'" },
      maxEntries:    { type: "number",  description: "Cap on entries shown (default 80, max 1000)" },
      sizes:         { type: "boolean", description: "Include human-readable file sizes" },
      bypassSummary: { type: "boolean", description: "Return every entry without elision" },
    },
    additionalProperties: false,
  },
  handler: async (args: Record<string, unknown>, _ctx: ToolCallContext): Promise<ToolResult> => {
    const text = await handleLs(args as unknown as LsOptions);
    return { content: [{ type: "text", text }] };
  },
});
