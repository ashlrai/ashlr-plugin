/**
 * notebook-edit-server — ashlr__notebook_edit tool implementation.
 *
 * Edits a single cell in a Jupyter notebook (.ipynb) and returns a
 * compressed response that includes only the edited cell and its immediate
 * neighbors. The full notebook is never echoed back — only a surroundingCells
 * window of 3 entries (above, edited, below).
 *
 * Savings baseline: raw = full notebook JSON bytes; compact = response JSON bytes.
 */

import { readFile, writeFile } from "fs/promises";
import { recordSaving } from "./_stats";
import { clampToCwd } from "./_cwd-clamp";
import { CliError } from "../scripts/lib/cli-errors";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface NotebookEditArgs {
  notebookPath: string;
  cellIndex: number;
  newSource: string;
  cellType?: "code" | "markdown";
}

interface NotebookCell {
  cell_type: string;
  source: string | string[];
  metadata?: Record<string, unknown>;
  outputs?: unknown[];
  execution_count?: number | null;
}

interface NotebookJson {
  cells: NotebookCell[];
  metadata?: Record<string, unknown>;
  nbformat?: number;
  nbformat_minor?: number;
}

interface SurroundingCell {
  index: number;
  type: string;
  sourcePreview: string;
}

export interface NotebookEditResult {
  notebookPath: string;
  editedCellIndex: number;
  totalCells: number;
  unchangedCellCount: number;
  surroundingCells: SurroundingCell[];
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const PREVIEW_MAX = 120;

/** Truncate a cell source string for preview output. */
function previewSource(source: string | string[]): string {
  const flat = Array.isArray(source) ? source.join("") : source;
  if (flat.length <= PREVIEW_MAX) return flat;
  return flat.slice(0, PREVIEW_MAX) + `… (${flat.length - PREVIEW_MAX} more chars)`;
}

/**
 * Store new source back in the notebook cell, preserving the original format
 * (array or string). Most tooling writes arrays; we match the original style.
 */
function encodeSource(newSource: string, originalCell: NotebookCell): string | string[] {
  if (Array.isArray(originalCell.source)) {
    // Split on newlines, keep trailing newline chars on each line except last.
    const lines = newSource.split("\n");
    return lines.map((line, i) => (i < lines.length - 1 ? line + "\n" : line));
  }
  return newSource;
}

// ---------------------------------------------------------------------------
// Core implementation
// ---------------------------------------------------------------------------

export async function ashlrNotebookEdit(input: NotebookEditArgs): Promise<NotebookEditResult> {
  const { notebookPath, cellIndex, newSource, cellType } = input;

  if (typeof notebookPath !== "string" || notebookPath.length === 0) {
    throw new CliError({
      what: "notebookPath must be a non-empty string",
      why: "ashlr__notebook_edit needs the path to the .ipynb file to edit",
      fix: 'pass notebookPath, for example ashlr__notebook_edit {"notebookPath": "analysis.ipynb", "cellIndex": 0, "newSource": "..."}',
    });
  }
  if (!Number.isInteger(cellIndex)) {
    throw new CliError({
      what: "cellIndex must be an integer",
      why: `cells are addressed by zero-based integer index (got ${String(cellIndex)})`,
      fix: 'pass a zero-based integer cellIndex, for example {"cellIndex": 0} (inspect cells with ashlr__read)',
    });
  }
  if (typeof newSource !== "string") {
    throw new CliError({
      what: "newSource must be a string",
      why: "replacement cell content must be provided as a string",
      fix: 'pass newSource as a string, for example {"newSource": "print(1)"}',
    });
  }
  if (cellType !== undefined && cellType !== "code" && cellType !== "markdown") {
    throw new CliError({
      what: `cellType must be code or markdown (got ${JSON.stringify(cellType)})`,
      why: 'ashlr__notebook_edit supports "code" and "markdown" cell types only',
      fix: 'pass cellType: "code" or "markdown", or omit cellType to keep the cell\'s current type',
    });
  }

  const clamp = clampToCwd(notebookPath, "ashlr__notebook_edit");
  if (!clamp.ok) throw new Error(clamp.message);
  const abs = clamp.abs;

  const raw = await readFile(abs, "utf-8");
  const rawBytes = raw.length;

  let nb: NotebookJson;
  try {
    nb = JSON.parse(raw) as NotebookJson;
  } catch {
    throw new CliError({
      what: `failed to parse notebook JSON at ${notebookPath}`,
      why: "the file is not valid JSON, so its cells cannot be updated safely",
      fix: `locate the syntax error with: python3 -m json.tool "${notebookPath}" > /dev/null   (or inspect it with ashlr__read {"path": ${JSON.stringify(notebookPath)}})`,
    });
  }

  if (!Array.isArray(nb.cells)) {
    throw new CliError({
      what: `notebook has no 'cells' array: ${notebookPath}`,
      why: "the JSON object is missing the top-level 'cells' array required by the .ipynb format",
      fix: `inspect the file with ashlr__read {"path": ${JSON.stringify(notebookPath)}} and confirm it is a valid Jupyter notebook`,
    });
  }

  const totalCells = nb.cells.length;

  if (cellIndex < 0 || cellIndex >= totalCells) {
    throw new CliError({
      what: `cellIndex ${cellIndex} out of range (notebook has ${totalCells} cell${totalCells === 1 ? "" : "s"})`,
      why:
        totalCells === 0
          ? "this notebook has no cells yet, so no existing cell can be replaced"
          : `valid zero-based indices for this notebook are 0..${totalCells - 1}`,
      fix:
        totalCells === 0
          ? `inspect or initialize the notebook with ashlr__read {"path": ${JSON.stringify(notebookPath)}}`
          : `pass a cellIndex between 0 and ${totalCells - 1} (inspect cells with ashlr__read {"path": ${JSON.stringify(notebookPath)}})`,
    });
  }

  const cell = nb.cells[cellIndex]!;

  // Apply the edit — direct array assignment (no applyRangeEdits abstraction
  // needed; cell-content edits are a full-cell replacement, not a char-level
  // range operation).
  cell.source = encodeSource(newSource, cell);
  if (cellType) {
    cell.cell_type = cellType;
    // Markdown cells don't carry outputs or execution_count.
    if (cellType === "markdown") {
      delete cell.outputs;
      delete cell.execution_count;
    }
  }

  const updated = JSON.stringify(nb, null, 1);
  await writeFile(abs, updated, "utf-8");

  // Build surroundingCells: edited cell + 1 above + 1 below.
  const surroundingCells: SurroundingCell[] = [];
  const indices = [cellIndex - 1, cellIndex, cellIndex + 1].filter(
    (i) => i >= 0 && i < totalCells,
  );
  for (const idx of indices) {
    const c = nb.cells[idx]!;
    surroundingCells.push({
      index: idx,
      type: c.cell_type,
      sourcePreview: previewSource(c.source),
    });
  }

  const result: NotebookEditResult = {
    notebookPath: abs,
    editedCellIndex: cellIndex,
    totalCells,
    unchangedCellCount: totalCells - 1,
    surroundingCells,
  };

  const compactBytes = JSON.stringify(result).length;
  await recordSaving(rawBytes, compactBytes, "ashlr__notebook_edit");

  return result;
}

/**
 * Format the result as a human-readable text response for the MCP tool.
 */
export function formatNotebookEditResult(result: NotebookEditResult): string {
  const lines: string[] = [
    `[ashlr__notebook_edit] ${result.notebookPath}`,
    `  edited cell ${result.editedCellIndex} of ${result.totalCells} (${result.unchangedCellCount} unchanged cells elided)`,
    `  surrounding cells:`,
  ];
  for (const cell of result.surroundingCells) {
    const marker = cell.index === result.editedCellIndex ? " ← edited" : "";
    lines.push(`    [${cell.index}] ${cell.type}${marker}: ${cell.sourcePreview.replace(/\n/g, "↵")}`);
  }
  return lines.join("\n");
}
