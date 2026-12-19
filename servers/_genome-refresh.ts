/**
 * Lazy front for _genome-live.ts. The edit tools call this after every
 * successful edit, fire-and-forget; most projects have no genome, so loading
 * the genome modules (nine files from @ashlr/core-efficiency) at handler load
 * only to return early is wasted startup. The import happens on the first
 * edit instead, off the edit's critical path.
 */

import type { RefreshResult } from "./_genome-live";

export async function refreshGenomeAfterEdit(
  absolutePath: string,
  editBefore: string,
  editAfter: string,
): Promise<RefreshResult> {
  const live = await import("./_genome-live");
  return live.refreshGenomeAfterEdit(absolutePath, editBefore, editAfter);
}
