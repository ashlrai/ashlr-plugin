#!/usr/bin/env bun
/**
 * ashlr-efficiency MCP server.
 *
 * Exposes token-efficient replacements for Claude Code's built-in file tools:
 *   - ashlr__read  - snipCompact on file contents > 2KB
 *   - ashlr__grep  - genome-aware retrieval when .ashlrcode/genome/ exists,
 *                    ripgrep fallback otherwise
 *   - ashlr__edit  - diff-format edits that avoid sending full file contents
 *
 * Also tracks estimated tokens saved, persisted at ~/.ashlr/stats.json.
 */

import { runStandalone } from "./_tool-base";
import { exitWithError } from "../scripts/lib/cli-errors.ts";
export { ashlrRead, ashlrEdit } from "./efficiency-files";
export { ashlrGrep } from "./efficiency-search";
export { SAVINGS_BANNER, renderSavings } from "./efficiency-savings";

// ---------------------------------------------------------------------------
// Standalone entry point for stale plugin.json entries that still spawn this
// file. The five tools it historically served are registered by the per-tool
// handler modules the in-process router also loads; runStandalone serves the
// registry on stdio without the MCP SDK.
// ---------------------------------------------------------------------------

if (import.meta.main) {
  // Sequential imports keep registration order stable (read, grep, edit,
  // flush, savings) so tools/list matches what this server always listed.
  await import("./read-server-handlers");
  await import("./grep-server-handlers");
  await import("./edit-server-handlers");
  await import("./flush-server-handlers");
  await import("./savings-server-handlers");
  await runStandalone("ashlr-efficiency", "0.1.0").catch(exitWithError("ashlr-efficiency", 1));
}
