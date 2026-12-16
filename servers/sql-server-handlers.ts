/**
 * sql-server-handlers — registers ashlr__sql on the shared registry.
 */

import { registerTool, type ToolCallContext, type ToolResult } from "./_tool-base";
import { callSqlTool, SQL_INPUT_SCHEMA } from "./sql-server";

registerTool({
  name: "ashlr__sql",
  description:
    "Run SQLite or Postgres queries and return compact text results. Supports SELECT, DDL, DML, EXPLAIN and schema introspection in one call.",
  inputSchema: SQL_INPUT_SCHEMA,
  handler: async (args: Record<string, unknown>, _ctx: ToolCallContext): Promise<ToolResult> =>
    callSqlTool(args),
});
