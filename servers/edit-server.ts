/**
 * edit-server — ashlr__edit tool implementation.
 *
 * Owns the search/replace + diff-summary pipeline. Three post-edit
 * side-effects (in order):
 *   1. readCache invalidate  — so subsequent ashlr__read sees fresh content
 *   2. refreshGenomeAfterEdit (fire-and-forget) — keeps genome in sync
 *   3. editLog append        — feeds ashlr__flush summary
 */

import { readFile, writeFile } from "fs/promises";
import { estimateTokensFromString } from "@ashlr/core-efficiency";
import { refreshGenomeAfterEdit } from "./_genome-live";
import { recordSaving } from "./_stats";
import { clampToCwd } from "./_cwd-clamp";
import { invalidateCached } from "./_read-cache";
import { appendEdit } from "./_edit-log";
import { levenshtein as _levenshtein, fuzzyTopLines, findFuzzyMatch } from "./_edit-match";
import { validateEdit } from "./_edit-validate";
import { CliError } from "../scripts/lib/cli-errors";

// Re-export levenshtein so tests / other modules that may import it from here
// continue to work (backwards-compat shim).
export { _levenshtein as levenshtein };

export interface EditArgs {
  path: string;
  search: string;
  replace: string;
  /** When true (default), require exactly one match of `search` for safety. */
  strict?: boolean;
}

export interface EditResult {
  text: string;
  hunksApplied: number;
}

const FUZZY_SIZE_LIMIT = 2 * 1024 * 1024; // 2 MB

const TINY_EDIT_CHARS = 120;

function summarizeEdit(
  relPath: string,
  search: string,
  replace: string,
  matchCount: number,
  strict: boolean,
  /** Echo the first line of what was removed and added. Only worth its tokens when the match was not exact. */
  echo = false,
): string {
  const first = (s: string) => s.split("\n")[0]?.slice(0, 72) ?? "";
  // Tiny edits: the removed/added detail lines cost more than the edit itself,
  // and the caller already knows what it sent. Return the header only.
  // Same for an exact, unique match: the hunk applied exactly as sent, so the
  // echo is the caller's own text played back. Fuzzy matches and replace-all
  // edits keep the detail lines.
  // `echo` (fuzzy) always keeps them: the caller cannot know what was replaced.
  if (!echo && (search.length + replace.length < TINY_EDIT_CHARS || (strict && matchCount === 1))) {
    return `[ashlr__edit] ${relPath}  ·  ${strict ? "1 of " + matchCount : matchCount + " of " + matchCount} hunks applied`;
  }
  return [
    `[ashlr__edit] ${relPath}  ·  ${strict ? "1 of " + matchCount : matchCount + " of " + matchCount} hunks applied`,
    `  - removed (${estimateTokensFromString(search)} tok):  ${first(search)}${search.length > 72 ? "…" : ""}`,
    `  + added   (${estimateTokensFromString(replace)} tok):  ${first(replace)}${replace.length > 72 ? "…" : ""}`,
  ].join("\n");
}

/** ASHLR_EDIT_VALIDATE=block refused an edit that breaks the file's syntax; nothing was written. */
function syntaxRefusal(relPath: string, detail: string): CliError {
  return new CliError({
    what: `refused — edit introduces a syntax error in ${relPath} (${detail}); the file was not changed`,
    why: "ASHLR_EDIT_VALIDATE=block rejects edits that make the file fail to parse",
    fix: "correct the replacement text and retry, or set ASHLR_EDIT_VALIDATE=warn to write it with a warning",
  });
}

export async function ashlrEdit(input: EditArgs): Promise<EditResult> {
  const { path: relPath, search, replace, strict = true } = input;
  if (!search || typeof search !== "string") {
    throw new CliError({
      what: "'search' must not be empty",
      why: "an empty search string matches everywhere, so the edit has no single target",
      fix: "pass the exact text to replace as `search`; to create or overwrite a whole file use ashlr__write",
    });
  }
  // Checked before the file is read: an absent replace used to be written into
  // the file as the literal text "undefined" before the tool reported an error.
  if (typeof replace !== "string") {
    throw new CliError({
      what: "'replace' must be a string",
      why: "the edit needs replacement text; nothing was changed",
      fix: 'pass the new text as `replace` (use "" to delete the match)',
    });
  }

  const clamp = clampToCwd(relPath, "ashlr__edit");
  if (!clamp.ok) throw new Error(clamp.message);
  const abs = clamp.abs;
  const original = await readFile(abs, "utf-8");

  let count = 0;
  let idx = 0;
  while ((idx = original.indexOf(search, idx)) !== -1) { count++; idx += search.length; }

  // -------------------------------------------------------------------------
  // Zero-match: try fuzzy fallback (Feature 2) before throwing.
  // -------------------------------------------------------------------------
  if (count === 0) {
    // Fuzzy is only attempted in strict mode, for files <= 2 MB, when not disabled.
    const fuzzyEnabled =
      strict &&
      original.length <= FUZZY_SIZE_LIMIT &&
      process.env.ASHLR_EDIT_FUZZY !== "off";

    if (fuzzyEnabled) {
      const fuzzyMatch = findFuzzyMatch(original, search);
      if (fuzzyMatch !== null) {
        // Confident, unique match found — apply it.
        const updated =
          original.slice(0, fuzzyMatch.start) +
          replace +
          original.slice(fuzzyMatch.end);

        // Validate before write (Feature 3).
        const validation = await validateEdit(abs, original, updated).catch(() => ({
          introducedError: false,
          detail: "",
        }));

        if (
          validation.introducedError &&
          process.env.ASHLR_EDIT_VALIDATE === "block"
        ) {
          throw syntaxRefusal(relPath, validation.detail);
        }

        await writeFile(abs, updated, "utf-8");
        invalidateCached(abs);
        refreshGenomeAfterEdit(abs, original, updated).catch(() => {});

        const baseBytes = search.length + replace.length;
        // Echo the file text the fuzzy match actually replaced, not the caller's search.
        const matched = original.slice(fuzzyMatch.start, fuzzyMatch.end);
        const compactSummary = summarizeEdit(relPath, matched, replace, 1, true, true);
        await recordSaving(baseBytes, compactSummary.length, "ashlr__edit");

        appendEdit({ relPath, hunksApplied: 1 });

        let resultText =
          compactSummary +
          `\n[ashlr__edit: applied via fuzzy match (sim=${fuzzyMatch.score.toFixed(2)}) — verify the diff]`;

        if (validation.introducedError) {
          resultText +=
            `\n[ashlr__edit: ⚠ syntax — this edit introduces a parse error (${validation.detail}); review or fix in your next edit]`;
        }

        return { text: resultText, hunksApplied: 1 };
      }
    }

    // No fuzzy match (or fuzzy disabled) — throw the existing enriched error.
    if (strict && original.length <= FUZZY_SIZE_LIMIT) {
      const candidates = fuzzyTopLines(search, original);
      const hint = candidates.length
        ? "\nClosest lines in file:\n" +
          candidates.map(c => `  ${c.lineNo}:  ${c.text.slice(0, 120)}  (sim=${c.sim.toFixed(2)})`).join("\n")
        : "";
      throw new CliError({
        what: `no match for search string in ${relPath} (strict mode)`,
        why: `the file has no exact copy of that text (whitespace and indentation must match)${hint}`,
        fix: `re-read the span with ashlr__read {"path": "${relPath}"} and copy the text exactly into \`search\``,
      });
    }
    throw new CliError({
      what: `search string not found in ${relPath}`,
      why: "the file has no exact copy of that text (whitespace and indentation must match)",
      fix: `re-read the span with ashlr__read {"path": "${relPath}"} and copy the text exactly into \`search\``,
    });
  }

  // Strict uniqueness must count overlapping occurrences too: "}\n}" occurs
  // twice in "}\n}\n}" even though a non-overlapping scan finds it once.
  if (strict && count === 1 && original.indexOf(search, original.indexOf(search) + 1) !== -1) {
    let overlapping = 0;
    for (let i = original.indexOf(search); i !== -1; i = original.indexOf(search, i + 1)) overlapping++;
    count = overlapping;
  }

  if (strict && count > 1) {
    throw new CliError({
      what: `search string matched ${count} times in ${relPath}`,
      why: "strict mode edits exactly one occurrence, and the target is ambiguous",
      fix: "add surrounding lines to `search` until it is unique, or pass strict:false to replace every occurrence",
    });
  }

  // -------------------------------------------------------------------------
  // Normal exact-match path (unchanged semantics).
  // -------------------------------------------------------------------------

  // Treat replacement as literal text. String.prototype.replace(string, string)
  // interprets `$&`, `$1`, `$'`, and `$` sequences in the replacement.
  const matchIdx = original.indexOf(search);
  const updated = strict
    ? original.slice(0, matchIdx) + replace + original.slice(matchIdx + search.length)
    : original.split(search).join(replace);

  // Feature 3: validate before writing.
  const validation = await validateEdit(abs, original, updated).catch(() => ({
    introducedError: false,
    detail: "",
  }));

  if (
    validation.introducedError &&
    process.env.ASHLR_EDIT_VALIDATE === "block"
  ) {
    throw syntaxRefusal(relPath, validation.detail);
  }

  await writeFile(abs, updated, "utf-8");

  // Post-edit side-effects (order preserved from efficiency-server.ts:847-902):

  // 1. Invalidate read-cache so subsequent ashlr__read calls see new content.
  invalidateCached(abs);

  // 2. best-effort: refreshGenomeAfterEdit already swallows internally; this
  //    outer catch guards against a pre-try sync throw.
  refreshGenomeAfterEdit(abs, original, updated).catch(() => {});

  // v1.18 Trust Pass: baseline is what Claude Code would have SENT for a
  // native Edit — search + replace, NOT the full file twice.
  // v1.22 refinement: multi-hunk strict=false edits replace ALL N matches in
  // a single ashlr call. Native equivalent is one Edit with replace_all=true
  // (still 1 call) but Claude must reason about all N occurrences when crafting
  // the call — add a small file-context premium (+500 bytes) so multi-hunk
  // savings reflect the cognitive overhead of the original LLM call without
  // multiplying by `count` (which would inflate 5-10×).
  const baseBytes = search.length + replace.length;
  const naiveBytes = !strict && count > 1 ? baseBytes + 500 : baseBytes;
  const compactSummary = summarizeEdit(relPath, search, replace, count, strict);
  await recordSaving(naiveBytes, compactSummary.length, "ashlr__edit");

  const hunksApplied = strict ? 1 : count;

  // 3. Append to edit log (feeds ashlr__flush summary).
  appendEdit({ relPath, hunksApplied });

  let resultText = compactSummary;

  // Feature 3: append warning if edit introduced a syntax error (warn mode).
  if (validation.introducedError) {
    resultText +=
      `\n[ashlr__edit: ⚠ syntax — this edit introduces a parse error (${validation.detail}); review or fix in your next edit]`;
  }

  return { text: resultText, hunksApplied };
}
