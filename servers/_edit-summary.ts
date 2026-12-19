/**
 * _edit-summary.ts — the compact "[ashlr__edit] path · N hunks applied" reply
 * shared by edit-server.ts and efficiency-files.ts.
 */

import { estimateTokensFromString } from "@ashlr/core-efficiency/tokens";

/** Edits shorter than this collapse to the header: the detail lines cost more
 * tokens than the edit itself and the caller already knows what it sent. */
const TINY_EDIT_CHARS = 120;

export interface SummarizeEditOptions {
  /**
   * Echo the first line of what was removed and added. Only worth its tokens
   * when the match was not exact — the caller cannot know what was replaced.
   */
  echo?: boolean;
  /**
   * Also collapse when the match was exact and unique: the hunk applied
   * exactly as sent, so the echo is the caller's own text played back.
   */
  collapseExactSingle?: boolean;
}

export function summarizeEdit(
  relPath: string,
  search: string,
  replace: string,
  matchCount: number,
  strict: boolean,
  opts: SummarizeEditOptions = {},
): string {
  const { echo = false, collapseExactSingle = false } = opts;
  const first = (s: string) => s.split("\n")[0]?.slice(0, 72) ?? "";
  const header = `[ashlr__edit] ${relPath}  ·  ${strict ? "1 of " + matchCount : matchCount + " of " + matchCount} hunks applied`;
  if (!echo && (search.length + replace.length < TINY_EDIT_CHARS || (collapseExactSingle && strict && matchCount === 1))) {
    return header;
  }
  return [
    header,
    `  - removed (${estimateTokensFromString(search)} tok):  ${first(search)}${search.length > 72 ? "…" : ""}`,
    `  + added   (${estimateTokensFromString(replace)} tok):  ${first(replace)}${replace.length > 72 ? "…" : ""}`,
  ].join("\n");
}
