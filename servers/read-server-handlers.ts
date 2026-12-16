/**
 * read-server-handlers — registers ashlr__read into the shared tool registry.
 */

import { registerTool, type ToolCallContext, type ToolResult } from "./_tool-base";
import { ashlrRead } from "./read-server";
import { ToolError } from "./_tool-errors";

registerTool({
  name: "ashlr__read",
  description:
    "Read files instead of native Read with compact head/tail or AST summaries. Pass bypassSummary:true for full content, or startLine/endLine for an unsummarized range.",
  inputSchema: {
    type: "object",
    properties: {
      path: { type: "string", description: "Absolute or cwd-relative file path" },
      bypassSummary: {
        type: "boolean",
        description: "Return full file content without AST or LLM summarization; may include line numbers and accounting notes (default: false)",
      },
      startLine: { type: "number", description: "1-based first line of a range read (floored and clamped to at least 1)" },
      endLine: { type: "number", description: "Inclusive last line; defaults to startLine + 199 and is capped at the file end" },
      mode: {
        type: "string",
        enum: ["auto", "ast", "snip"],
        description: "auto (default): use AST skeleton for large wired-lang files; ast: force skeleton; snip: force snipCompact head+tail",
      },
    },
    required: ["path"],
  },
  handler: async (args: Record<string, unknown>, _ctx: ToolCallContext): Promise<ToolResult> => {
    if (typeof args.path !== "string" || args.path === "") {
      throw new ToolError({
        what: "'path' is required",
        why: "the call named no file to read",
        fix: 'pass a file path, for example ashlr__read { "path": "README.md" }; to list a directory use ashlr__ls',
      });
    }
    const text = await ashlrRead({
      path: args.path,
      bypassSummary: args.bypassSummary === true,
      startLine: args.startLine,
      endLine: args.endLine,
      mode: ["auto", "ast", "snip"].includes(String(args.mode ?? ""))
        ? (args.mode as "auto" | "ast" | "snip")
        : undefined,
    });
    return { content: [{ type: "text", text }] };
  },
});
