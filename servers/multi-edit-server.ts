#!/usr/bin/env bun
/**
 * ashlr-multi-edit MCP server.
 *
 * Exposes ashlr__multi_edit — atomic batched edits across N files in one
 * roundtrip. Each edit is like ashlr__edit (path + search + replace + strict),
 * but all N edits are applied atomically: if any fails, every prior edit is
 * rolled back using the cached original content. Files are read once per path
 * and written once per path at the end, after all edits succeed.
 *
 * Savings: baseline = sum(original.length + updated.length) across all files,
 * which is what N naive Edit calls would have shipped. We record savings via
 * the shared recordSaving from _stats.
 */

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { readFile, rename, unlink, writeFile } from "fs/promises";
import { basename, dirname, join } from "path";
import { recordSaving } from "./_stats";
import { refreshGenomeAfterEdit } from "./_genome-live";
import { clampToCwd } from "./_cwd-clamp";
import { ToolError, expectedToolError, fsErrorParts } from "./_tool-errors";
import { findFuzzyMatch } from "./_edit-match";
import { validateEdit } from "./_edit-validate";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface SingleEdit {
  path: string;
  search: string;
  replace: string;
  /** Default true: require exactly one match. Pass false to replace all. */
  strict?: boolean;
}

export interface MultiEditArgs {
  edits: SingleEdit[];
}

// ---------------------------------------------------------------------------
// Token estimation (same formula as efficiency-server)
// ---------------------------------------------------------------------------

function estimateTokens(s: string): number {
  return Math.ceil(s.length / 4);
}

function firstLine(s: string): string {
  return (s.split("\n")[0] ?? "").slice(0, 72);
}

async function removeTemp(path: string): Promise<void> {
  try {
    await unlink(path);
  } catch {
    // Best effort only. A failed edit should report the original write error,
    // not a cleanup miss for a temp file that may already be gone.
  }
}

async function atomicWriteFile(path: string, content: string): Promise<void> {
  const tempPath = join(
    dirname(path),
    `.${basename(path)}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`,
  );

  try {
    await writeFile(tempPath, content, "utf-8");
    await rename(tempPath, path);
  } catch (err) {
    await removeTemp(tempPath);
    throw err;
  }
}

async function writeChangedFilesAtomically(
  changes: Array<{ path: string; original: string; updated: string }>,
): Promise<void> {
  const staged: Array<{ path: string; tempPath: string; original: string }> = [];
  const committed: Array<{ path: string; original: string }> = [];

  try {
    // Stage every new file image before replacing any original file. If a
    // later file cannot be written, no earlier original has changed.
    for (const change of changes) {
      const tempPath = join(
        dirname(change.path),
        `.${basename(change.path)}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`,
      );
      await writeFile(tempPath, change.updated, "utf-8");
      staged.push({ path: change.path, tempPath, original: change.original });
    }

    for (const item of staged) {
      await rename(item.tempPath, item.path);
      committed.push({ path: item.path, original: item.original });
    }
  } catch (err) {
    for (const item of staged) {
      await removeTemp(item.tempPath);
    }

    const rollbackErrors: string[] = [];
    for (const item of committed.reverse()) {
      try {
        await atomicWriteFile(item.path, item.original);
      } catch (rollbackErr) {
        const msg = rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr);
        rollbackErrors.push(`${item.path}: ${msg}`);
      }
    }

    const msg = err instanceof Error ? err.message : String(err);
    const rollbackNote =
      rollbackErrors.length > 0
        ? `; rollback failed for ${rollbackErrors.join("; ")}`
        : "";
    throw new Error(`ashlr__multi_edit: failed to write changes: ${msg}${rollbackNote}`);
  }
}

const FUZZY_SIZE_LIMIT = 2 * 1024 * 1024; // 2 MB

// ---------------------------------------------------------------------------
// Core logic
// ---------------------------------------------------------------------------

export async function ashlrMultiEdit(input: MultiEditArgs): Promise<string> {
  const { edits } = input;
  if (!Array.isArray(edits) || edits.length === 0) {
    throw new ToolError({
      what: "'edits' must be a non-empty array",
      why: "the call named no edits to apply",
      fix: 'pass at least one edit, for example ashlr__multi_edit { "edits": [{ "path": "src/app.ts", "search": "old", "replace": "new" }] }',
    });
  }

  // Validate fields + clamp each path to cwd before any FS I/O. Fail-fast so
  // we never partially apply a batch on an out-of-cwd path.
  const clampedPaths: string[] = [];
  for (let i = 0; i < edits.length; i++) {
    const e = edits[i]!;
    for (const field of ["path", "search"] as const) {
      if (e[field]) continue;
      throw new ToolError({
        what: `edit[${i}] missing '${field}'`,
        why: "every edit needs path, search and replace; no file was changed",
        fix: `add a non-empty '${field}' to edits[${i}] and resend the whole batch`,
      });
    }
    const clamp = clampToCwd(e.path, "ashlr__multi_edit");
    if (!clamp.ok) throw new Error(clamp.message);
    clampedPaths.push(clamp.abs);
  }

  // --- Phase 1: read each file once, coalescing by resolved path ---
  const pathToOriginal = new Map<string, string>();
  for (let i = 0; i < edits.length; i++) {
    const e = edits[i]!;
    const abs = clampedPaths[i]!;
    if (pathToOriginal.has(abs)) continue;
    let content: string;
    try {
      content = await readFile(abs, "utf-8");
    } catch (err) {
      const parts = fsErrorParts(err, e.path);
      if (parts) {
        throw new ToolError({ ...parts, what: `edit[${i}] cannot read ${e.path}: ${parts.what}`, why: `${parts.why}; no file was changed` });
      }
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`ashlr__multi_edit: cannot read ${e.path}: ${msg}`);
    }
    pathToOriginal.set(abs, content);
  }

  // --- Phase 2: apply edits in-memory, atomically ---
  // Working copies — rolled back on any failure.
  const working = new Map<string, string>(pathToOriginal);

  // Per-path edit list for the summary (path → list of hunk summaries).
  const perPathHunks = new Map<string, Array<{ search: string; replace: string; count: number; strict: boolean; fuzzy?: boolean }>>();

  // Track per-path fuzzy notes for the summary.
  const fuzzyNotes: string[] = [];

  for (let i = 0; i < edits.length; i++) {
    const e = edits[i]!;
    const abs = clampedPaths[i]!;
    const strict = e.strict !== false; // default true
    const current = working.get(abs)!;

    // Count occurrences.
    let count = 0;
    let idx = 0;
    while ((idx = current.indexOf(e.search, idx)) !== -1) {
      count++;
      idx += e.search.length;
    }

    if (count === 0) {
      // Try fuzzy fallback when in strict mode, file <= 2MB, fuzzy not disabled.
      const fuzzyEnabled =
        strict &&
        current.length <= FUZZY_SIZE_LIMIT &&
        process.env.ASHLR_EDIT_FUZZY !== "off";

      if (fuzzyEnabled) {
        const fuzzyMatch = findFuzzyMatch(current, e.search);
        if (fuzzyMatch !== null) {
          const updated =
            current.slice(0, fuzzyMatch.start) +
            e.replace +
            current.slice(fuzzyMatch.end);
          working.set(abs, updated);

          const hunks = perPathHunks.get(abs) ?? [];
          hunks.push({ search: e.search, replace: e.replace, count: 1, strict, fuzzy: true });
          perPathHunks.set(abs, hunks);
          fuzzyNotes.push(`edit[${i}] applied via fuzzy match (sim=${fuzzyMatch.score.toFixed(2)})`);
          continue;
        }
      }

      // Rollback: working map is already in-memory only, nothing written yet.
      throw new ToolError({
        what: `edit[${i}] search string not found in ${e.path}`,
        why: "'search' must equal the file text exactly; the batch is atomic, so no file was changed",
        fix: `copy the exact text (whitespace included) from ashlr__read { "path": ${JSON.stringify(e.path)}, "bypassSummary": true } and resend the whole batch`,
      });
    }
    if (strict && count > 1) {
      throw new ToolError({
        what: `edit[${i}] search matched ${count} times in ${e.path}`,
        why: "strict mode replaces exactly one match; the batch is atomic, so no file was changed",
        fix: "widen that edit's 'search' with surrounding lines until it is unique, or set strict:false on it to replace all, then resend the whole batch",
      });
    }

    // Use slice/concat (strict) or split/join (non-strict) to treat `e.replace`
    // as a literal string. String.prototype.replace(string, string) would
    // interpret `$&`, `$1`, `$'`, `$` in the replacement — silently
    // corrupting any edit whose replacement contains a `$` followed by a
    // digit, ampersand, backtick, or apostrophe.
    let updated: string;
    if (strict) {
      const idx = current.indexOf(e.search);
      updated = current.slice(0, idx) + e.replace + current.slice(idx + e.search.length);
    } else {
      updated = current.split(e.search).join(e.replace);
    }

    working.set(abs, updated);

    const hunks = perPathHunks.get(abs) ?? [];
    hunks.push({ search: e.search, replace: e.replace, count, strict });
    perPathHunks.set(abs, hunks);
  }

  // --- Phase 2.5: validate each changed file before writing (Feature 3) ---
  const validationWarnings: string[] = [];

  for (const [abs, updatedContent] of working) {
    const original = pathToOriginal.get(abs)!;
    if (updatedContent === original) continue; // unchanged

    const validation = await validateEdit(abs, original, updatedContent).catch(() => ({
      introducedError: false,
      detail: "",
    }));

    if (!validation.introducedError) continue;

    if (process.env.ASHLR_EDIT_VALIDATE === "block") {
      // Atomic block: throw before ANY file is written. Nothing is persisted.
      let displayPath = abs;
      try {
        const rel = abs.startsWith(process.cwd()) ? abs.slice(process.cwd().length + 1) : abs;
        displayPath = rel || abs;
      } catch { /* use abs */ }
      throw new Error(
        `ashlr__multi_edit: refused — edit introduces a syntax error in ${displayPath} ` +
          `(${validation.detail}); set ASHLR_EDIT_VALIDATE=warn to override`,
      );
    }

    // Warn mode: collect for summary but still write.
    let displayPath = abs;
    try {
      const rel = abs.startsWith(process.cwd()) ? abs.slice(process.cwd().length + 1) : abs;
      displayPath = rel || abs;
    } catch { /* use abs */ }
    validationWarnings.push(`${displayPath}: ⚠ syntax — ${validation.detail}`);
  }

  // --- Phase 3: write each file once ---
  const changedFiles: Array<{ path: string; original: string; updated: string }> = [];
  for (const [abs, content] of working) {
    // Only write files that changed.
    const original = pathToOriginal.get(abs)!;
    if (content !== original) {
      changedFiles.push({ path: abs, original, updated: content });
    }
  }

  await writeChangedFilesAtomically(changedFiles);

  for (const file of changedFiles) {
    // best-effort: refreshGenomeAfterEdit already swallows internally and never rejects; this outer catch is belt-and-braces against a pre-try sync throw (e.g. import init failure) so edits never fail because of observability.
    refreshGenomeAfterEdit(file.path, file.original, file.updated).catch(() => {});
  }

  // --- Phase 4: build summary and record savings ---
  // v1.22 Trust Pass: baseline is what N naive Edits would have SHIPPED — the
  // sum of each hunk's (search + replace) bytes, NOT the full file contents
  // twice. Aligns multi_edit accounting with the v1.18 single-edit fix
  // (edit-server.ts uses `search.length + replace.length`). Previously this
  // counted full file before+after for each touched file, which inflated the
  // recorded savings 5-10× on small-hunk-into-large-file mass refactors.
  let baseline = 0;
  for (const [, hunks] of perPathHunks) {
    for (const h of hunks) {
      baseline += h.search.length + h.replace.length;
    }
  }

  const fileCount = perPathHunks.size;
  const totalEdits = edits.length;

  const lines: string[] = [
    `[ashlr__multi_edit] applied ${totalEdits} edit${totalEdits === 1 ? "" : "s"} across ${fileCount} file${fileCount === 1 ? "" : "s"}:`,
  ];

  for (const [abs, hunks] of perPathHunks) {
    // Find a display path: relative to cwd if possible.
    let displayPath = abs;
    try {
      const rel = abs.startsWith(process.cwd()) ? abs.slice(process.cwd().length + 1) : abs;
      displayPath = rel || abs;
    } catch { /* use abs */ }

    lines.push(`  ${displayPath} (${hunks.length} edit${hunks.length === 1 ? "" : "s"})`);
    for (const h of hunks) {
      lines.push(`    - removed (${estimateTokens(h.search)} tok): ${firstLine(h.search)}${h.search.length > 72 ? "…" : ""}`);
      lines.push(`    + added   (${estimateTokens(h.replace)} tok): ${firstLine(h.replace)}${h.replace.length > 72 ? "…" : ""}`);
    }
  }

  const rawKB = Math.round(baseline / 1024);
  const summaryLength = lines.join("\n").length;
  const compactKB = Math.max(1, Math.round(summaryLength / 1024));
  const savedTok = Math.max(0, Math.ceil((baseline - summaryLength) / 4));

  lines.push(
    `· total: ${totalEdits} hunk${totalEdits === 1 ? "" : "s"} · raw would have been ${rawKB} KB · compressed to ${compactKB} KB · saved ~${savedTok.toLocaleString()} tok`,
  );

  // Append fuzzy match notes.
  for (const note of fuzzyNotes) {
    lines.push(`[ashlr__multi_edit: ${note}]`);
  }

  // Append validation warnings.
  for (const warn of validationWarnings) {
    lines.push(`[ashlr__multi_edit: ⚠ syntax — ${warn}; review or fix in your next edit]`);
  }

  const summary = lines.join("\n");
  await recordSaving(baseline, summary.length, "ashlr__multi_edit");
  return summary;
}

// ---------------------------------------------------------------------------
// MCP wiring
// ---------------------------------------------------------------------------

const server = new Server(
  { name: "ashlr-multi-edit", version: "0.1.0" },
  { capabilities: { tools: {} } },
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: "ashlr__multi_edit",
      description:
        "Atomic refactors across files — apply N edits in ONE roundtrip instead of N. " +
        "Either ALL edits succeed or NONE are written (full rollback on any failure). " +
        "Reads each target file once and writes it once regardless of how many edits target it. " +
        "Use this instead of calling ashlr__edit N times for multi-file refactors; saves (N−1) × tool-call overhead and returns one consolidated diff summary.",
      inputSchema: {
        type: "object",
        properties: {
          edits: {
            type: "array",
            description: "Ordered list of edits to apply atomically.",
            items: {
              type: "object",
              properties: {
                path: { type: "string", description: "Absolute or cwd-relative file path. File must exist." },
                search: { type: "string", description: "Exact string to find in the file." },
                replace: { type: "string", description: "String to replace it with." },
                strict: {
                  type: "boolean",
                  description: "Default true: require exactly one match (error if 0 or 2+). Pass false to replace all occurrences.",
                },
              },
              required: ["path", "search", "replace"],
            },
          },
        },
        required: ["edits"],
      },
    },
  ],
}));

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const { name, arguments: args } = req.params;
  try {
    if (name === "ashlr__multi_edit") {
      const text = await ashlrMultiEdit((args ?? {}) as unknown as MultiEditArgs);
      return { content: [{ type: "text", text }] };
    }
    return { content: [{ type: "text", text: `Unknown tool: ${name}` }], isError: true };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { content: [{ type: "text", text: expectedToolError("ashlr__multi_edit", err) ?? message }], isError: true };
  }
});

if (import.meta.main) {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
