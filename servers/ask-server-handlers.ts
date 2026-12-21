/**
 * ask-server-handlers — registers ashlr__ask on the shared registry.
 *
 * Routing decisions are delegated to _ask-router.ts (pure, no tool imports).
 * Dispatch today still calls the underlying tool functions directly; once
 * every downstream server (efficiency, orient, tree, glob) lives on the
 * registry, the dispatch can switch to `getTool(...).handler(...)` and drop
 * those imports entirely. Until then, this module imports ask-server's
 * existing `askHandler` which does the direct calls.
 */

import { registerTool, toErrorResult, type ToolCallContext, type ToolResult } from "./_tool-base";
import { askHandler } from "./ask-server";
import { CliError } from "../scripts/lib/cli-errors";

registerTool({
  name: "ashlr__ask",
  description:
    "Ask a natural-language question; deterministically routes to ashlr__read, ashlr__grep, ashlr__orient, ashlr__tree or ashlr__glob. Output starts with the chosen tool and reason; routing uses no LLM.",
  inputSchema: {
    type: "object",
    properties: {
      question: {
        type: "string",
        description: "Natural-language question about the codebase",
      },
      cwd: {
        type: "string",
        description: "Working directory context (default: process.cwd())",
      },
    },
    required: ["question"],
  },
  handler: async (args: Record<string, unknown>, _ctx: ToolCallContext): Promise<ToolResult> => {
    const a = (args ?? {}) as { question?: string; cwd?: string };
    try {
      const question = typeof a.question === "string" ? a.question.trim() : "";
      if (!question) {
        throw new CliError({
          what: "'question' is required",
          why: "ashlr__ask routes a question to the right search tool, and an empty one has nothing to route",
          fix: 'pass a question, for example ashlr__ask {"question": "where is the retry logic defined"}',
        });
      }
      const text = await askHandler({
        question,
        cwd: typeof a.cwd === "string" ? a.cwd : undefined,
      });
      return { content: [{ type: "text", text }] };
    } catch (err) {
      return toErrorResult("ashlr__ask error", err);
    }
  },
});
