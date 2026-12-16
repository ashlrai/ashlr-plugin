/**
 * Shared MCP server scaffold.
 *
 * Tools migrate from per-server boilerplate (stdio setup, ListTools/CallTool
 * request handlers, lookup-by-name switch) to this handler-style registration
 * so they can be composed into a single router process (see `_router.ts`) or
 * continue running as standalone MCP servers via `runStandalone()`.
 *
 * Adoption is incremental. Existing servers keep working unchanged; they can
 * opt-in by switching their `new Server(...)` + `setRequestHandler(...)`
 * boilerplate to `registerTool({...})` + `runStandalone(name)`.
 *
 * Cross-track contract: all four tracks (router, context-db, ast, compression)
 * target this interface so handlers can be hoisted into `_router.ts` without
 * per-track refactors.
 */

import { createRequire } from "node:module";

import type { ContextDb } from "./_embedding-cache";
import { detectMcpHost, type McpHost } from "./_mcp-host";
import { isPathRefusal } from "./_cwd-clamp";
import { CliError, formatCliError, suggestCommand } from "../scripts/lib/cli-errors";

const require = createRequire(import.meta.url);

/**
 * Crash logging, telemetry, the embedding cache, and the MCP SDK are only
 * needed once a tool runs or the stdio server starts. Importing them here
 * would pull stats, sqlite, the embedder, and ~100 ms of SDK/zod module eval
 * into every process that only registers or lists tools (`ashlr-plugin
 * tools`, handler-module unit tests). The cache opener stays synchronous for
 * existing callers. The router always runs under Bun, and Bun can require
 * this .ts file. Node's require cannot. Do not import _tool-base from Node.
 * The async pieces use dynamic import (the SDK loads inside runStandalone).
 */
type CallDeps = {
  logEvent: typeof import("./_events").logEvent;
  drainEvents: typeof import("./_events")._drainEvents;
  drainStats: typeof import("./_stats")._drainWrites;
  writeCrashDump: typeof import("./_crash-dump").writeCrashDump;
  recordTelemetryEvent: typeof import("./_telemetry").recordTelemetryEvent;
  isTelemetryEnabled: typeof import("./_telemetry").isTelemetryEnabled;
};

let callDepsPromise: Promise<CallDeps> | null = null;
let loadedCallDeps: CallDeps | null = null;

const NO_CALL_DEPS: CallDeps = {
  logEvent: async () => {},
  drainEvents: async () => {},
  drainStats: async () => {},
  writeCrashDump: async () => {},
  recordTelemetryEvent: () => {},
  isTelemetryEnabled: () => false,
};

function loadCallDeps(): Promise<CallDeps> {
  if (!callDepsPromise) {
    callDepsPromise = (async () => {
      try {
        const [events, stats, crash, telemetry] = await Promise.all([
          import("./_events"),
          import("./_stats"),
          import("./_crash-dump"),
          import("./_telemetry"),
        ]);
        const deps: CallDeps = {
          logEvent: events.logEvent,
          drainEvents: events._drainEvents,
          drainStats: stats._drainWrites,
          writeCrashDump: crash.writeCrashDump,
          recordTelemetryEvent: telemetry.recordTelemetryEvent,
          isTelemetryEnabled: telemetry.isTelemetryEnabled,
        };
        loadedCallDeps = deps;
        return deps;
      } catch (err) {
        callDepsPromise = null;
        throw err;
      }
    })();
  }
  return callDepsPromise;
}

let _openContextDb: ((home?: string) => ContextDb) | null = null;

function openContextDb(home?: string): ContextDb {
  if (!_openContextDb) {
    _openContextDb = (
      require("./_embedding-cache.ts") as typeof import("./_embedding-cache")
    ).openContextDb;
  }
  return _openContextDb(home);
}

/** Protocol-native guidance applies to every MCP host without host-specific hooks. */
export const MCP_EFFICIENCY_INSTRUCTIONS = [
  "Use Ashlr tools for scoped, token-efficient repository retrieval: orient/tree for structure, grep for relevant symbols, then read the required files or ranges.",
  "Compact or summarized results are navigation aids. Retrieve omitted source before editing or verifying behavior; never treat omitted content as absent.",
  "Preserve task requirements, AGENTS.md instructions, authorization boundaries, citations, exact error details and verification evidence. Expand retrieval when any of these are missing.",
  "Use diff-format edits and focused tests. Savings estimates apply only to the tool output actually shortened; model quality, task success and token savings require separate evidence.",
].join("\n");

export interface ToolCallContext {
  /** CLAUDE_SESSION_ID (or ASHLR_SESSION_ID override) when present. */
  sessionId?: string;
  /** Raw process env — handlers should prefer this over globals for testability. */
  env: NodeJS.ProcessEnv;
  /** Which MCP host invoked this tool. Defaults to "claude-code" for backwards compat. */
  host?: McpHost;
  /**
   * When true, the handler should skip savings accounting (recordSaving).
   * Set by ashlr__pipe on intermediate ctx calls so that only the pipe
   * itself records ONE aggregate saving — not each sub-call individually.
   * Handlers that call recordSaving unconditionally may ignore this field;
   * the savings-server and stats helpers check it in the pipe's call path.
   */
  _noAccounting?: boolean;
}

export interface ToolTextContent {
  type: "text";
  text: string;
}

export interface ToolResult {
  content: ToolTextContent[];
  isError?: boolean;
}

export interface ToolHandler {
  name: string;
  description: string;
  inputSchema: unknown;
  handler: (args: Record<string, unknown>, ctx: ToolCallContext) => Promise<ToolResult>;
}

const registry = new Map<string, ToolHandler>();

/**
 * Register a tool handler. Safe to call multiple times per-name (last
 * registration wins — useful for tests and for track overrides during the
 * router rollout).
 */
export function registerTool(tool: ToolHandler): void {
  registry.set(tool.name, tool);
}

/** Return all currently registered handlers. */
export function listTools(): ToolHandler[] {
  return Array.from(registry.values());
}

/** Lookup a registered handler by name. */
export function getTool(name: string): ToolHandler | undefined {
  return registry.get(name);
}

/** Test helper: drop all registrations. Do not call from production code. */
export function __resetRegistryForTests(): void {
  registry.clear();
}

/**
 * Test helper: return a snapshot of the current registry so a caller can
 * restore it after a scoped reset. Pair with `__restoreRegistryForTests`
 * to keep the crash-isolation suite from leaking a wiped registry into
 * tests that depend on the production handler set being present.
 */
export function __snapshotRegistryForTests(): ReadonlyMap<string, ToolHandler> {
  return new Map(registry);
}

/** Test helper: overwrite the current registry with a previously snapshotted map. */
export function __restoreRegistryForTests(snap: ReadonlyMap<string, ToolHandler>): void {
  registry.clear();
  for (const [k, v] of snap) registry.set(k, v);
}

// ---------------------------------------------------------------------------
// Shared process-wide resources
// ---------------------------------------------------------------------------
//
// Handlers registered on a single router process share the expensive
// resources (SQLite handles, LLM clients) via the getters below. Before
// router consolidation, every server opened its own context.db handle —
// fine standalone, wasteful once N handlers live in one process. These
// getters are lazy so importing `_tool-base` stays cheap for tests that
// don't touch embedding infra.

let _sharedCtxDb: ContextDb | null = null;

/**
 * Process-wide embedding cache handle. Migrated handlers should call this
 * instead of `openContextDb()` directly so the router keeps one SQLite
 * handle per process. Honors `ASHLR_CONTEXT_DB_DISABLE=1` (returns a
 * no-op stub) since the underlying factory already does.
 *
 * Concurrency note: this check-then-set is safe only while `openContextDb()`
 * is synchronous (which it is today — bun:sqlite opens on the main thread).
 * If the factory ever becomes async, two concurrent awaits will each observe
 * `null` and open two handles. At that point, replace the lazy init with a
 * `Promise<ContextDb>` memo so the first caller owns the open.
 */
export function getEmbeddingCache(): ContextDb {
  if (!_sharedCtxDb) _sharedCtxDb = openContextDb();
  return _sharedCtxDb;
}

/**
 * Build an `isError: true` ToolResult for a caught exception with a
 * tool-specific prefix. Handlers that want to surface expected errors as
 * first-class results (rather than letting the dispatch catch emit a
 * `tool_crashed` event) use this to keep the boilerplate in one place.
 */
export function toErrorResult(prefix: string, err: unknown): ToolResult {
  const message = err instanceof Error ? err.message : String(err);
  return {
    content: [{ type: "text", text: `${prefix}: ${message}` }],
    isError: true,
  };
}

/** Tools that exist but register only behind an opt-in flag. */
const GATED_TOOLS: Record<string, { env: string; why: string }> = {
  ashlr__pipe: { env: "ASHLR_PIPE_ENABLE=1", why: "it runs model-written JavaScript on this machine" },
};

/**
 * Result for a call to a tool name this process does not register: names the
 * closest real tool (a typo or a renamed tool) and how to list them all.
 */
export function unknownToolResult(name: string, known: readonly string[] = listTools().map((t) => t.name)): ToolResult {
  const gate = GATED_TOOLS[name];
  if (gate) {
    return {
      content: [{
        type: "text",
        text:
          `Unknown tool: ${name}\n` +
          `  why: ${name} is off by default (${gate.why})\n` +
          `  fix: use the regular ashlr tools; if the user wants it, they set ${gate.env} in the MCP server env and restart the host`,
      }],
      isError: true,
    };
  }
  const near = suggestCommand(name, known);
  return {
    content: [{
      type: "text",
      text:
        `Unknown tool: ${name}\n` +
        `  why: this ashlr MCP server does not register a tool with that name (a typo, or a plugin older than the caller expects)\n` +
        `  fix: ${near ? `call ${near} instead` : "call one of the tools this server lists"}; run \`ashlr-plugin tools --json\` to see every tool, and restart the host after /ashlr-update`,
    }],
    isError: true,
  };
}

/** Filesystem codes that mean the caller asked for a bad path, not that ashlr broke. */
const PATH_ERROR_FIXES: Record<string, { what: (p: string) => string; why: string; fix: (p: string) => string }> = {
  ENOENT: {
    what: (p) => `${p} does not exist`,
    why: "no file or folder is at that path (relative paths resolve from the project root)",
    fix: (p) => `check the spelling, or list the parent folder with ashlr__ls {"path": "${dirnameOf(p)}"} or ashlr__glob`,
  },
  ENOTDIR: {
    what: (p) => `${p} is not a valid path`,
    why: "a part of the path that should be a folder is a file",
    fix: (p) => `list the parent folder with ashlr__ls {"path": "${dirnameOf(p)}"} and pick the right entry`,
  },
  EISDIR: {
    what: (p) => `${p} is a folder, not a file`,
    why: "this tool reads or writes one file",
    fix: (p) => `list it with ashlr__ls {"path": "${p}"}, then call this tool on a file inside it`,
  },
  EACCES: {
    what: (p) => `permission denied on ${p}`,
    why: "the operating system refused the read or write",
    fix: (p) => `check who owns it with: ls -ld "${p}"  then make it readable/writable by you (chmod u+rw) and retry`,
  },
  EPERM: {
    what: (p) => `operation not permitted on ${p}`,
    why: "the operating system refused the read or write (locked, protected, or owned by another user)",
    fix: (p) => `check it with: ls -ld "${p}"  then fix the owner or permissions and retry`,
  },
};

function dirnameOf(p: string): string {
  const i = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"));
  return i > 0 ? p.slice(0, i) : ".";
}

/**
 * Map a handler exception to the text the caller sees. A CliError, a path
 * refusal, or a filesystem error on a named path is the caller's problem
 * (`expected: true`): it gets a what/why/fix message and is not recorded as a
 * crash. Anything else is a bug: the first line keeps the `handler crashed`
 * shape errors-report and hosts recognise, then says where the redacted record
 * goes and what to do now. Only that first line of the message is shown, and
 * stack traces never reach the caller; they live in the crash dump.
 */
export function describeToolFailure(toolName: string, err: unknown): { text: string; expected: boolean } {
  if (err instanceof CliError) return { expected: true, text: formatCliError(err.parts, toolName).trimEnd() };
  // clampToCwd refusals carry their own fix line; handlers that throw them
  // (edit, write, notebook_edit) must not turn a refused path into a crash.
  if (err instanceof Error && isPathRefusal(err.message)) return { expected: true, text: err.message };
  const { code, path } = (err ?? {}) as { code?: unknown; path?: unknown };
  const known = typeof code === "string" ? PATH_ERROR_FIXES[code] : undefined;
  if (known && typeof path === "string" && path) {
    return {
      expected: true,
      text: `${toolName}: ${known.what(path)}\n  why: ${known.why}\n  fix: ${known.fix(path)}`,
    };
  }
  const msg = err instanceof Error ? err.message : String(err);
  const first = msg.split("\n")[0] ?? msg;
  return {
    expected: false,
    text:
      `[ashlr:${toolName}] handler crashed: ${first}\n` +
      `  why: this is a bug in ashlr, not in your arguments; ashlr keeps a redacted record under ~/.ashlr/crashes/\n` +
      `  fix: use the matching built-in tool for this step, then run /ashlr-doctor; /ashlr-report-crash --dry-run shows the record before you send it`,
  };
}

/**
 * Run the current tool registry as a standalone MCP server on stdio. Used by
 * per-server entry points during the v1.12 → v1.13 migration so stale
 * `plugin.json` files keep working. After router migration completes, most
 * callers will go through `_router.ts` instead.
 */
export async function runStandalone(
  serverName: string,
  serverVersion: string = "1.0.0",
): Promise<void> {
  // The SDK (~100 ms of module eval, mostly zod schemas) loads here — only a
  // process that actually serves stdio pays for it.
  const [{ Server }, { StdioServerTransport }, { CallToolRequestSchema, ListToolsRequestSchema }] =
    await Promise.all([
      import("@modelcontextprotocol/sdk/server/index.js"),
      import("@modelcontextprotocol/sdk/server/stdio.js"),
      import("@modelcontextprotocol/sdk/types.js"),
    ]);
  const server = new Server(
    { name: serverName, version: serverVersion },
    { capabilities: { tools: {} }, instructions: MCP_EFFICIENCY_INSTRUCTIONS },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: listTools().map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: t.inputSchema,
    })),
  }));

  // Matches the inline pattern every per-server uses today: TS infers the
  // object-literal return as a valid variant of the SDK's ServerResult union.
  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const tool = getTool(req.params.name);
    if (!tool) return unknownToolResult(req.params.name) as { content: unknown[] };
    const ctx: ToolCallContext = {
      sessionId:
        process.env.CLAUDE_SESSION_ID || process.env.ASHLR_SESSION_ID || undefined,
      env: process.env,
      host: detectMcpHost(),
    };
    // Stats, telemetry, and crash dumps load on the first call, not at startup.
    // The load is inside the try. A failed import returns isError and uses
    // no-op logging when those modules themselves failed to load.
    let deps: CallDeps = NO_CALL_DEPS;
    try {
      deps = await loadCallDeps();
      // SDK's ServerResult is a union that includes a task-based variant; a
      // typed ToolResult does not widen to the union from a variable, so we
      // cast at the call site (same effective shape, glob-server-style).
      const dispatchStart = Date.now();
      const result = (await tool.handler(req.params.arguments ?? {}, ctx)) as unknown;
      const dispatchMs = Date.now() - dispatchStart;

      // 1.1 — Emit tool_name on every MCP tool dispatch (opt-in, privacy-safe).
      // tool.name is the MCP tool name (e.g. "ashlr__grep"). No args/paths logged.
      if (deps.isTelemetryEnabled()) {
        deps.recordTelemetryEvent({
          kind: "tool_call",
          tool: tool.name,
          tool_name: tool.name,
          rawBytes: 0,       // byte accounting happens inside each handler
          compactBytes: 0,
          fellBack: false,
          providerUsed: "local",
          durationMs: dispatchMs,
        });
      }

      // Path refusals come back from many handlers as plain text; flag them so
      // hosts and agents see a failed call, not a successful read of a message.
      const first = (result as { content?: Array<{ text?: unknown }> })?.content?.[0];
      if (first && isPathRefusal(first.text)) (result as { isError?: boolean }).isError = true;

      return result as { content: unknown[] };
    } catch (err) {
      // Per-handler crash isolation: one handler's throw must not take the
      // whole router down. A bad path is the caller's error, not a crash:
      // answer it with a fix and log tool_error. A real crash emits
      // tool_crashed, writes a redacted on-disk crash dump for post-mortem,
      // then returns a structured error response.
      const failure = describeToolFailure(tool.name, err);
      const msg = err instanceof Error ? err.message : String(err);
      if (failure.expected) {
        await deps.logEvent("tool_error", { tool: tool.name, reason: msg }).catch(() => undefined);
        return { content: [{ type: "text" as const, text: failure.text }], isError: true };
      }
      const stack = err instanceof Error ? err.stack : undefined;
      await deps.logEvent("tool_crashed", {
        tool: tool.name,
        reason: msg,
        extra: stack ? { stack: stack.split("\n").slice(0, 5).join("\n") } : undefined,
      }).catch(() => undefined);
      await deps.writeCrashDump({
        tool: tool.name,
        args: req.params.arguments ?? {},
        error: err,
      });
      return { content: [{ type: "text" as const, text: failure.text }], isError: true };
    }
  });

  const transport = new StdioServerTransport();
  // Track in-flight JSON-RPC requests and stdout writes so stdin EOF exits
  // promptly once all buffered requests have replied and drained observability
  // writes, rather than stalling every short-lived session on a fixed sleep.
  let stdinEnded = false;
  let shuttingDown = false;
  let shutdownScheduled = false;
  let eofFallbackTimer: ReturnType<typeof setTimeout> | null = null;
  const pendingRequestIds = new Map<string | number, number>();
  let pendingSends = 0;

  const trackInbound = (msg: unknown) => {
    const rec = msg as { id?: unknown; method?: unknown } | null;
    if (rec && typeof rec.method === "string" && (typeof rec.id === "string" || typeof rec.id === "number")) {
      pendingRequestIds.set(rec.id, (pendingRequestIds.get(rec.id) ?? 0) + 1);
    }
  };

  const resolveOutbound = (msg: unknown) => {
    const rec = msg as { id?: unknown } | null;
    if (rec && (typeof rec.id === "string" || typeof rec.id === "number")) {
      const remaining = (pendingRequestIds.get(rec.id) ?? 0) - 1;
      if (remaining > 0) pendingRequestIds.set(rec.id, remaining);
      else pendingRequestIds.delete(rec.id);
    }
  };

  const shutdownNow = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    if (eofFallbackTimer) {
      clearTimeout(eofFallbackTimer);
      eofFallbackTimer = null;
    }
    // Bound cleanup even if a handler left background timers or connections alive.
    const deadline = setTimeout(() => process.exit(0), 3_000);
    deadline.unref();
    const drain = loadedCallDeps
      ? Promise.all([loadedCallDeps.drainEvents(), loadedCallDeps.drainStats()]).catch(() => undefined)
      : Promise.resolve();
    void drain.finally(() => server.close().finally(() => process.exit(0)));
  };

  const maybeShutdown = () => {
    if (!stdinEnded || shuttingDown || shutdownScheduled) return;
    if (pendingRequestIds.size > 0 || pendingSends > 0) return;
    shutdownScheduled = true;
    // Defer one macrotask turn so any synchronously dispatched requests from the
    // final stdin chunk or fire-and-forget post-reply callbacks settle first.
    setImmediate(() => {
      shutdownScheduled = false;
      if (stdinEnded && !shuttingDown && pendingRequestIds.size === 0 && pendingSends === 0) {
        shutdownNow();
      }
    });
  };

  const origSend = transport.send.bind(transport);
  transport.send = (message) => {
    pendingSends++;
    return origSend(message).finally(() => {
      pendingSends--;
      if (Array.isArray(message)) {
        for (const item of message) resolveOutbound(item);
      } else {
        resolveOutbound(message);
      }
      maybeShutdown();
    });
  };

  const origStart = transport.start.bind(transport);
  transport.start = () => {
    const origOnMessage = transport.onmessage;
    if (origOnMessage) {
      transport.onmessage = (message) => {
        if (Array.isArray(message)) {
          for (const item of message) trackInbound(item);
        } else {
          trackInbound(message);
        }
        return origOnMessage(message);
      };
    }
    return origStart();
  };

  // Warm the per-call deps (events/crash-dump/telemetry) in the background so
  // the first tools/call does not pay their dynamic imports on the hot path.
  // A failed warm-up is retried by the call path's own loadCallDeps().
  void loadCallDeps().catch(() => undefined);
  const onStdinEnd = () => {
    if (stdinEnded) return;
    stdinEnded = true;
    // Hard cap in case an in-flight request never produces a response after EOF.
    eofFallbackTimer = setTimeout(shutdownNow, 15_000);
    eofFallbackTimer.unref();
    maybeShutdown();
  };
  process.stdin.once("end", onStdinEnd);
  try {
    await server.connect(transport);
    if (process.stdin.readableEnded) onStdinEnd();
  } catch (err) {
    process.stdin.off("end", onStdinEnd);
    throw err;
  }
}
