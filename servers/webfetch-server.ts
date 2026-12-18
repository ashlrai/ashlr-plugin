#!/usr/bin/env bun
/**
 * ashlr-webfetch MCP server — standalone entry point.
 *
 * Imports webfetch-server-handlers (registers ashlr__webfetch into the shared
 * registry) then runs as a standalone stdio MCP server. Existing plugin.json
 * entries continue to work unchanged through the v1.12 migration window.
 *
 * For in-process router use, import webfetch-server-handlers directly.
 */

import "./webfetch-server-handlers";
import { runStandalone } from "./_tool-base";
import { exitWithError } from "../scripts/lib/cli-errors.ts";

if (import.meta.main) {
  await runStandalone("ashlr-webfetch", "0.1.0").catch(exitWithError("ashlr-webfetch", 1));
}
