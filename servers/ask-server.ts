#!/usr/bin/env bun
/**
 * ashlr-ask MCP server.
 *
 * Exposes a single tool (ashlr__ask) that accepts a natural-language question
 * and routes it to the correct underlying ashlr tool via deterministic rules —
 * no LLM involved in routing.
 *
 * Routing table (first match wins):
 *  1. glob token (e.g. **\/*.ts)          → ashlr__glob
 *  2. read/show-me/file + path token      → ashlr__read
 *  3. grep/find/search/where-is/which     → ashlr__grep
 *  4. structural (how does/explain/why)   → ashlr__orient
 *  5. list/tree/structure/directory       → ashlr__tree
 *  fallback                               → ashlr__orient
 */

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";

// Register the four tools askHandler dispatches to. Import only the specific
// handler modules — not _router-handlers — to avoid the circular dep chain:
// _router-handlers → ask-server-handlers → ask-server → _router-handlers.
// v1.21 Track B: efficiency-server decomposed; import 5 per-tool handlers.
import "./read-server-handlers";
import "./grep-server-handlers";
import "./edit-server-handlers";
import "./flush-server-handlers";
import "./savings-server-handlers";
import "./orient-server-handlers";
import "./tree-server-handlers";
import "./glob-server-handlers";
import { logEvent } from "./_events";
import { getTool, toErrorResult, unknownToolResult } from "./_tool-base";
import { CliError } from "../scripts/lib/cli-errors";
import { extractKeywords } from "./_text-helpers";
import { routeQuestion, type RouteDecision, type RoutedTool } from "./_ask-router";

// Re-export for callers that historically imported these from ask-server.
export { routeQuestion, extractKeywords };
export type { RouteDecision, RoutedTool };

// ---------------------------------------------------------------------------
// Dispatch
// ---------------------------------------------------------------------------

/** Arguments each routed tool takes: `target` is the extracted path or pattern, else the question. */
const ASK_ARGS: Record<string, (target: string, question: string, cwd?: string) => Record<string, unknown>> = {
  ashlr__read: (target) => ({ path: target }),
  ashlr__grep: (target, _q, cwd) => ({ pattern: target, cwd }),
  ashlr__glob: (target, _q, cwd) => ({ pattern: target, cwd }),
  ashlr__tree: (_t, _q, cwd) => ({ path: cwd }),
  ashlr__orient: (_t, question, cwd) => ({ query: question, dir: cwd }),
};

export async function askHandler(input: { question: string; cwd?: string }): Promise<string> {
  const { question, cwd } = input;
  const decision = routeQuestion(question);

  // Log the routing decision for /ashlr-usage analytics.
  await logEvent("tool_call", {
    tool: "ashlr__ask",
    reason: `routed-to=${decision.tool}`,
    extra: { routeReason: decision.reason, extracted: decision.extracted ?? null },
  });

  const trace = `[ashlr__ask] routed to ${decision.tool} (${decision.reason})`;

  const ctx = {
    sessionId: process.env.CLAUDE_SESSION_ID || process.env.ASHLR_SESSION_ID || undefined,
    env: process.env,
  };

  // Anything the router cannot place goes to orient.
  const target = decision.tool in ASK_ARGS ? decision.tool : "ashlr__orient";
  const toolH = getTool(target);
  if (!toolH) {
    throw new CliError({
      what: `${target} is not registered`,
      why: `ashlr__ask routed this question to ${target}, and this MCP server did not load that tool (a partial or out-of-date install)`,
      fix: `call ${target === "ashlr__orient" ? "ashlr__grep" : "ashlr__orient"} directly for this question; the user can run /ashlr-doctor, then /ashlr-update and restart the host`,
    });
  }
  const r = await toolH.handler(ASK_ARGS[target]!(decision.extracted ?? question, question, cwd), ctx);
  const result = r.content.map((c) => c.text).join("\n");

  return `${trace}\n${result}`;
}

// ---------------------------------------------------------------------------
// MCP server wiring
// ---------------------------------------------------------------------------

const server = new Server(
  { name: "ashlr-ask", version: "0.1.0" },
  { capabilities: { tools: {} } },
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: "ashlr__ask",
      description:
        "Single-tool entry point for ashlr. Accepts a natural-language question and " +
        "auto-routes to the correct underlying tool (ashlr__read, ashlr__grep, " +
        "ashlr__orient, ashlr__tree, or ashlr__glob) using deterministic rules — no " +
        "LLM in the routing step. Output always starts with a one-line trace showing " +
        "which tool fired and why.",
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
    },
  ],
}));

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const { name, arguments: args } = req.params;
  try {
    if (name !== "ashlr__ask") {
      return { content: unknownToolResult(name, ["ashlr__ask"]).content, isError: true };
    }
    const a = (args ?? {}) as { question?: string; cwd?: string };
    const text = await askHandler({
      question: typeof a.question === "string" ? a.question : "",
      cwd: typeof a.cwd === "string" ? a.cwd : undefined,
    });
    return { content: [{ type: "text", text }] };
  } catch (err) {
    return { content: toErrorResult("ashlr__ask error", err).content, isError: true };
  }
});

if (import.meta.main) {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
