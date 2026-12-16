/**
 * write-server-handlers — registers ashlr__write into the shared tool registry.
 */

import { registerTool, type ToolCallContext, type ToolResult } from "./_tool-base";
import { ashlrWrite, formatWriteResult, type WriteArgs } from "./write-server";
import { formatCliError } from "../scripts/lib/cli-errors";

registerTool({
  name: "ashlr__write",
  description:
    "Write a file without echoing its contents. Existing files use ashlr__edit for compact full-file replacement; new files return path, byte count and hash.",
  inputSchema: {
    type: "object",
    properties: {
      filePath: { type: "string", description: "Absolute or cwd-relative path to write (`path` is accepted too)" },
      content: { type: "string", description: "File content to write" },
    },
    required: ["filePath", "content"],
  },
  handler: async (args: Record<string, unknown>, _ctx: ToolCallContext): Promise<ToolResult> => {
    // ashlr__read and ashlr__edit take `path`, so callers often pass it here too.
    const filePath = args.filePath ?? args.path;
    if (typeof filePath !== "string" || filePath === "") {
      return {
        content: [{
          type: "text",
          text: formatCliError({
            what: "filePath must be a non-empty string",
            why: "ashlr__write needs a destination path relative to the project root (or an allowed absolute path)",
            fix: 'pass filePath (or path), for example ashlr__write {"filePath": "src/example.ts", "content": "..."}',
          }, "ashlr__write").trimEnd(),
        }],
        isError: true,
      };
    }
    if (typeof args.content !== "string") {
      return {
        content: [{
          type: "text",
          text: formatCliError({
            what: "content must be a string",
            why: "ashlr__write writes raw UTF-8 text and requires a string value (empty string is allowed)",
            fix: `pass content as a string, for example ashlr__write {"filePath": ${JSON.stringify(filePath)}, "content": ""}`,
          }, "ashlr__write").trimEnd(),
        }],
        isError: true,
      };
    }
    const result = await ashlrWrite({ filePath, content: args.content } satisfies WriteArgs);
    return { content: [{ type: "text", text: formatWriteResult(result) }] };
  },
});
