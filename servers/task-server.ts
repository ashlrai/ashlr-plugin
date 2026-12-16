#!/usr/bin/env bun
/**
 * ashlr-task MCP server — standalone entry point.
 *
 * Imports task-server-handlers (registers ashlr__task_list + ashlr__task_get
 * into the shared registry) then runs as a standalone stdio MCP server.
 *
 * For in-process router use, import task-server-handlers directly.
 */

import "./task-server-handlers";
import { runStandalone } from "./_tool-base";

if (import.meta.main) {
  await runStandalone("ashlr-task", "0.1.0");
}
