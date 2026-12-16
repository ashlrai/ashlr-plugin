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
import { findFuzzyMatch } from "./_edit-match";
import { validateEdit } from "./_edit-validate";
import { CliError } from "../scripts/lib/cli-errors";
import { describeToolFailure, unknownToolResult } from "./_tool-base";
import { estimateTokens } from "./_token-measure";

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
    const failedPath = (err as { path?: unknown } | null)?.path;
    throw new CliError({
      what: `failed to write changes: ${msg}${rollbackNote}`,
      why: "the edits applied cleanly in memory but the filesystem refused a write — usually permissions, a read-only file, or a full disk; already-written files were restored",
      fix: `check the target with: ls -l "${typeof failedPath === "string" ? failedPath : "<file>"}"  make it writable (chmod u+w) and resend the whole batch`,
    });
  }
}

const FUZZY_SIZE_LIMIT = 2 * 1024 * 1024; // 2 MB

/** cwd-relative path for messages; the absolute path when outside cwd. */
function displayPathFor(abs: string): string {
  const cwd = process.cwd();
  return abs.startsWith(cwd) ? abs.slice(cwd.length + 1) || abs : abs;
}

// ---------------------------------------------------------------------------
// Core logic
// ---------------------------------------------------------------------------

/**
 * Text for a failed batch. Bad input, bad paths and refusals get the shared
 * what/why/fix shape; anything else keeps its raw message (it already names
 * the tool, e.g. a write failure with its rollback note).
 */
export function multiEditErrorText(err: unknown): string {
  const failure = describeToolFailure("ashlr__multi_edit", err);
  if (failure.expected) return failure.text;
  return err instanceof Error ? err.message : String(err);
}

export async function ashlrMultiEdit(input: MultiEditArgs): Promise<string> {
  const { edits } = input;
  if (!Array.isArray(edits) || edits.length === 0) {
    throw new CliError({
      what: "'edits' must be a non-empty array",
      fix: 'pass edits: [{"path": "src/a.ts", "search": "old", "replace": "new"}, ...]',
    });
  }

  // Validate fields + clamp each path to cwd before any FS I/O. Fail-fast so
  // we never partially apply a batch on an out-of-cwd path.
  const clampedPaths: string[] = [];
  for (let i = 0; i < edits.length; i++) {
    const e = edits[i]!;
    for (const field of ["path", "search"] as const) {
      if (!e[field] || typeof e[field] !== "string") {
        throw new CliError({
          what: `edit[${i}] missing '${field}'`,
          why: "every edit needs a file path and the exact text to find; nothing was changed",
          fix: `give edit[${i}] a non-empty '${field}' and resend the whole batch`,
        });
      }
    }
    // An absent replace must fail here, before any write. Unchecked, string
    // concatenation wrote the literal text "undefined" into the file (or
    // joined every match with "," when strict:false) and only then threw.
    if (typeof e.replace !== "string") {
      throw new CliError({
        what: `edit[${i}] missing 'replace'`,
        why: "every edit needs the replacement text (use \"\" to delete the match); nothing was changed",
        fix: `give edit[${i}] a string 'replace' and resend the whole batch`,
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
      // A missing or unreadable file keeps its fs code and path so the caller
      // gets the shared what/why/fix text (describeToolFailure).
      if ((err as { code?: unknown } | null)?.code) throw err;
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

    // Count occurrences. Strict uniqueness counts overlapping matches (same
    // rule as ashlr__edit): "}\n}" occurs twice in "}\n}\n}", and a
    // non-overlapping scan let a strict edit hit an ambiguous target.
    // Replace-all keeps the non-overlapping count that split/join applies.
    let count = 0;
    const step = strict ? 1 : e.search.length;
    for (let idx = current.indexOf(e.search); idx !== -1; idx = current.indexOf(e.search, idx + step)) {
      count++;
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
      throw new CliError({
        what: `edit[${i}] search string not found in ${e.path}`,
        why: "the file has no exact copy of that text (whitespace and indentation must match); no file was changed",
        fix: `re-read the span with ashlr__read {"path": "${e.path}"}, copy the text exactly into edit[${i}].search, and resend the batch`,
      });
    }
    if (strict && count > 1) {
      throw new CliError({
        what: `edit[${i}] search matched ${count} times in ${e.path}`,
        why: "strict mode edits exactly one occurrence, and the target is ambiguous; no file was changed",
        fix: `add surrounding lines to edit[${i}].search until it is unique, or set strict:false on that edit to replace every occurrence`,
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
      const displayPath = displayPathFor(abs);
      throw new CliError({
        what: `refused — edit introduces a syntax error in ${displayPath} (${validation.detail}); no file was changed`,
        why: "ASHLR_EDIT_VALIDATE=block rejects edits that make a file fail to parse",
        fix: "correct the replacement text and resend the batch, or set ASHLR_EDIT_VALIDATE=warn to write it with a warning",
      });
    }

    // Warn mode: collect for summary but still write.
    const displayPath = displayPathFor(abs);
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
    const displayPath = displayPathFor(abs);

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
    return unknownToolResult(name, ["ashlr__multi_edit"]) as { content: unknown[] };
  } catch (err) {
    return { content: [{ type: "text", text: multiEditErrorText(err) }], isError: true };
  }
});

if (import.meta.main) {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
