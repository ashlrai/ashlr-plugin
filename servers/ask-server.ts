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
import { getTool, runStandalone } from "./_tool-base";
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
// Standalone entry point. The tool metadata and dispatch live in
// ask-server-handlers.ts; the routed-to tools (read/grep/edit/flush/savings/
// orient/tree/glob) are registered by the handler modules imported above, so
// a standalone ask server can answer everything askHandler routes to.
// runStandalone serves the registry on stdio without the MCP SDK.
// ---------------------------------------------------------------------------

if (import.meta.main) {
  await import("./ask-server-handlers");
  await runStandalone("ashlr-ask", "0.1.0");
}
