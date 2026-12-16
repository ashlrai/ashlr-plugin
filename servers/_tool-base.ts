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
 * Crash logging, telemetry, and the embedding cache are only needed once a
 * tool runs or the stdio server starts. Importing them here would pull
 * stats, sqlite, and the embedder into every process that only registers or
 * lists tools (`ashlr-plugin tools`, handler-module unit tests). The cache
 * opener stays synchronous for existing callers. The router always runs
 * under Bun, and Bun can require this .ts file. Node's require cannot. Do
 * not import _tool-base from Node. The async pieces use dynamic import.
 * (runStandalone is hand-rolled; nothing on the server path imports the MCP
 * SDK — importing it once cost ~100 ms of zod/ajv eval.)
 */
type CallDeps = {
  logEvent: typeof import("./_events").logEvent;
  writeCrashDump: typeof import("./_crash-dump").writeCrashDump;
  recordTelemetryEvent: typeof import("./_telemetry").recordTelemetryEvent;
  isTelemetryEnabled: typeof import("./_telemetry").isTelemetryEnabled;
};

let callDepsPromise: Promise<CallDeps> | null = null;

const NO_CALL_DEPS: CallDeps = {
  logEvent: async () => {},
  writeCrashDump: async () => {},
  recordTelemetryEvent: () => {},
  isTelemetryEnabled: () => false,
};

function loadCallDeps(): Promise<CallDeps> {
  if (!callDepsPromise) {
    callDepsPromise = (async () => {
      try {
        const [events, crash, telemetry] = await Promise.all([
          import("./_events"),
          import("./_crash-dump"),
          import("./_telemetry"),
        ]);
        return {
          logEvent: events.logEvent,
          writeCrashDump: crash.writeCrashDump,
          recordTelemetryEvent: telemetry.recordTelemetryEvent,
          isTelemetryEnabled: telemetry.isTelemetryEnabled,
        };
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
 * Build an `isError: true` ToolResult for an exception a handler caught
 * itself. `prefix` is `<tool> error`. A caller mistake (CliError, refused
 * path, bad path on disk) gets the shared what/why/fix text from
 * describeToolFailure under the tool name; anything else stays
 * `<prefix>: <message>`. Never includes a stack.
 */
export function toErrorResult(prefix: string, err: unknown): ToolResult {
  const failure = describeToolFailure(prefix.replace(/ error$/, ""), err);
  const message = err instanceof Error ? err.message : String(err);
  return {
    content: [{ type: "text", text: failure.expected ? failure.text : `${prefix}: ${message}` }],
    isError: true,
  };
}

/** A tool's refusal of its arguments: `reason` is what happened; `why` and `fix` make it actionable. */
export interface ToolRefusal {
  ok: false;
  reason: string;
  why?: string;
  fix?: string;
}

export function refuse(reason: string, why: string, fix: string): ToolRefusal {
  return { ok: false, reason, why, fix };
}

/** Clause for a multi-file write that failed part-way: were the files already written put back? */
export function rolledBack(rollbackWarnings: readonly string[]): string {
  return rollbackWarnings.length === 0
    ? "every file already rewritten was restored, so nothing changed"
    : `restoring failed for: ${rollbackWarnings.join("; ")} (review with git diff)`;
}

/** The error to throw for a refusal. Its message is `reason`; toErrorResult renders the rest. */
export function refusalError(r: ToolRefusal): Error {
  return r.fix ? new CliError({ what: r.reason, why: r.why, fix: r.fix }) : new Error(r.reason);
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
  EEXIST: {
    what: (p) => `${p} already exists`,
    why: "the tool will not overwrite it",
    fix: (p) => `pick a different name, or remove it first if you are sure: rm -r "${p}"`,
  },
  ENOTEMPTY: {
    what: (p) => `${p} is not empty`,
    why: "the folder still has files in it",
    fix: (p) => `list it with ashlr__ls {"path": "${p}"} and move or remove what is inside, then retry`,
  },
  EBUSY: {
    what: (p) => `${p} is in use`,
    why: "another program has it open or locked",
    fix: () => "close the program using it (an editor, a dev server, antivirus), then retry",
  },
  EROFS: {
    what: (p) => `${p} is on a read-only file system`,
    why: "the volume is mounted read-only",
    fix: () => "write to a folder on a writable volume, or remount this one read-write, then retry",
  },
  ENAMETOOLONG: {
    what: (p) => `the path is too long: ${p.slice(0, 80)}${p.length > 80 ? "..." : ""}`,
    why: "the operating system limits file and folder name lengths",
    fix: () => "use a shorter path or file name, then retry",
  },
  ELOOP: {
    what: (p) => `${p} is a symlink loop`,
    why: "following its symlinks never reaches a real file",
    fix: (p) => `inspect it with: ls -l "${p}"  then fix or remove the symlink and retry`,
  },
  EXDEV: {
    what: (p) => `cannot move ${p} across file systems`,
    why: "a rename only works inside one volume",
    fix: () => "copy the file to the destination, then remove the original",
  },
};

function dirnameOf(p: string): string {
  const i = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"));
  return i > 0 ? p.slice(0, i) : ".";
}

/** Path-less machine and network failures: the caller cannot fix the arguments, but can fix the machine. */
const SYSTEM_ERROR_FIXES: Record<string, { what: string; why: string; fix: string }> = {
  ENOSPC: {
    what: "the disk is full",
    why: "the operating system has no space left to write this file",
    fix: "free space (check with: df -h), then retry; nothing was partly written that git status does not show",
  },
  EMFILE: {
    what: "too many open files",
    why: "this process hit the operating system's open-file limit",
    fix: "close other busy programs or raise the limit (ulimit -n 4096), then retry",
  },
  ENFILE: {
    what: "too many open files on this machine",
    why: "the operating system's global open-file table is full",
    fix: "close other busy programs, then retry",
  },
  ECONNREFUSED: {
    what: "the connection was refused",
    why: "nothing is listening at that address and port",
    fix: "start the service (or fix the host and port in the URL), then retry",
  },
  ENOTFOUND: {
    what: "the host name could not be resolved",
    why: "DNS has no record for it, or this machine is offline",
    fix: "check the spelling of the host and your network (ping 1.1.1.1), then retry",
  },
  EAI_AGAIN: {
    what: "the host name could not be resolved right now",
    why: "the DNS lookup timed out, usually a network or VPN hiccup",
    fix: "check your network, then retry",
  },
  ETIMEDOUT: {
    what: "the connection timed out",
    why: "the remote host did not answer in time (offline, firewalled, or slow)",
    fix: "check your network or VPN and retry; for a slow host pass a larger timeout",
  },
  ECONNRESET: {
    what: "the connection was dropped",
    why: "the remote host closed it before replying",
    fix: "retry in a minute; if it keeps happening, check the host's status",
  },
  UND_ERR_CONNECT_TIMEOUT: {
    what: "the connection timed out",
    why: "the remote host did not answer in time (offline, firewalled, or slow)",
    fix: "check your network or VPN and retry",
  },
};

/** Install hints for the programs ashlr tools start. */
const MISSING_PROGRAM_FIXES: Record<string, string> = {
  rg: "install ripgrep (macOS: brew install ripgrep; Debian/Ubuntu: sudo apt install ripgrep)",
  git: "install git (macOS: xcode-select --install; Debian/Ubuntu: sudo apt install git)",
  gh: "install the GitHub CLI (macOS: brew install gh) and run: gh auth login",
  bun: "install Bun: curl -fsSL https://bun.sh/install | bash",
};

function errorCode(err: unknown): string | undefined {
  const { code, cause } = (err ?? {}) as { code?: unknown; cause?: unknown };
  if (typeof code === "string") return code;
  const nested = (cause as { code?: unknown } | undefined)?.code;
  return typeof nested === "string" ? nested : undefined;
}

/** what/why/fix for an error that is the machine's or network's doing, or undefined when it is not one. */
function describeSystemFailure(toolName: string, err: unknown): string | undefined {
  const { path, syscall, name } = (err ?? {}) as { path?: unknown; syscall?: unknown; name?: unknown };
  const code = errorCode(err);
  const at = (what: string, why: string, fix: string) => `${toolName}: ${what}\n  why: ${why}\n  fix: ${fix}`;
  if (code === "ENOENT" && typeof syscall === "string" && syscall.startsWith("spawn")) {
    const program = typeof path === "string" && path ? path : syscall.replace(/^spawn\s*/, "");
    const base = program.split(/[\\/]/).pop() ?? program;
    return at(
      `could not start ${program}`,
      "the program is not installed or not on PATH, or the working directory no longer exists",
      `${MISSING_PROGRAM_FIXES[base] ?? `install ${base} and make sure it is on PATH`}; then retry`,
    );
  }
  if (name === "TimeoutError" || name === "AbortError") {
    return at("the operation timed out", "it did not finish within its time limit", "retry; for a slow target pass a larger timeout, or narrow the request");
  }
  if (err instanceof SyntaxError && /JSON/i.test(err.message)) {
    return at("received text that is not valid JSON", "the file or server response is empty, truncated, or not JSON at all", "open the source and fix or regenerate it, then retry");
  }
  const sys = code ? SYSTEM_ERROR_FIXES[code] : undefined;
  return sys ? at(sys.what, sys.why, sys.fix) : undefined;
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
  const { code, path, syscall } = (err ?? {}) as { code?: unknown; path?: unknown; syscall?: unknown };
  const known = typeof code === "string" ? PATH_ERROR_FIXES[code] : undefined;
  // A failed spawn carries the program name in `path`; that is not a file the caller named.
  const spawned = typeof syscall === "string" && syscall.startsWith("spawn");
  if (known && !spawned && typeof path === "string" && path) {
    return {
      expected: true,
      text: `${toolName}: ${known.what(path)}\n  why: ${known.why}\n  fix: ${known.fix(path)}`,
    };
  }
  const system = describeSystemFailure(toolName, err);
  if (system) return { expected: true, text: system };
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

/** Protocol revisions this server answers `initialize` with, newest first. */
const SUPPORTED_PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05", "2024-10-07"];

/** A JSON-RPC failure with its wire code; any other throw becomes -32603. */
class RpcError extends Error {
  constructor(readonly code: number, message: string) {
    super(message);
  }
}

type RpcRequest = { id?: string | number | null; method?: unknown; params?: unknown };

/** Run one tool call and shape its result. Handler crashes come back as isError, never as a throw. */
async function callTool(params: unknown): Promise<unknown> {
  const p = (params ?? {}) as { name?: unknown; arguments?: unknown };
  if (typeof p.name !== "string") throw new RpcError(-32602, "Invalid params: `name` must be a string");
  if (p.arguments != null && (typeof p.arguments !== "object" || Array.isArray(p.arguments))) {
    throw new RpcError(-32602, "Invalid params: `arguments` must be an object");
  }
  const args = (p.arguments ?? {}) as Record<string, unknown>;
  const tool = getTool(p.name);
  if (!tool) return unknownToolResult(p.name);
  const ctx: ToolCallContext = {
    sessionId: process.env.CLAUDE_SESSION_ID || process.env.ASHLR_SESSION_ID || undefined,
    env: process.env,
    host: detectMcpHost(),
  };
  // Stats, telemetry, and crash dumps load on the first call, not at startup.
  // The load is inside the try. A failed import returns isError and uses
  // no-op logging when those modules themselves failed to load.
  let deps: CallDeps = NO_CALL_DEPS;
  try {
    deps = await loadCallDeps();
    const dispatchStart = Date.now();
    const result = (await tool.handler(args, ctx)) as unknown;
    const dispatchMs = Date.now() - dispatchStart;

    // 1.1 — Emit tool_name on every MCP tool dispatch (opt-in, privacy-safe).
    // tool.name is the MCP tool name (e.g. "ashlr__grep"). No args/paths logged.
    if (deps.isTelemetryEnabled()) {
      deps.recordTelemetryEvent({
        kind: "tool_call",
        tool: tool.name,
        tool_name: tool.name,
        rawBytes: 0, // byte accounting happens inside each handler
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

    return result;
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
    await deps.writeCrashDump({ tool: tool.name, args, error: err });
    return { content: [{ type: "text" as const, text: failure.text }], isError: true };
  }
}

/**
 * Run the current tool registry as an MCP server on stdio (newline-delimited
 * JSON-RPC 2.0). Serves initialize, ping, tools/list and tools/call, which is
 * all this server declares. It is hand-rolled, not the MCP SDK: loading the
 * SDK (zod schemas plus ajv) cost about 100 ms of the ~150 ms cold start and
 * nothing here needs its client features. Used by `_router.ts` and by the
 * per-server entry points that keep stale `plugin.json` files working.
 */
export async function runStandalone(
  serverName: string,
  serverVersion: string = "1.0.0",
  opts: { onClientReady?: () => void } = {},
): Promise<void> {
  const send = (msg: Record<string, unknown>): void => {
    process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...msg })}\n`);
  };

  const dispatch = async (req: RpcRequest): Promise<unknown> => {
    switch (req.method) {
      case "initialize": {
        const asked = (req.params as { protocolVersion?: unknown } | undefined)?.protocolVersion;
        return {
          protocolVersion: SUPPORTED_PROTOCOL_VERSIONS.includes(asked as string)
            ? asked
            : SUPPORTED_PROTOCOL_VERSIONS[0],
          capabilities: { tools: {} },
          serverInfo: { name: serverName, version: serverVersion },
          instructions: MCP_EFFICIENCY_INSTRUCTIONS,
        };
      }
      case "ping":
        return {};
      case "tools/list":
        return { tools: listTools().map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })) };
      case "tools/call":
        return callTool(req.params);
      default:
        throw new RpcError(-32601, "Method not found");
    }
  };

  let clientReadyFired = false;
  const fireClientReady = (): void => {
    if (clientReadyFired) return;
    clientReadyFired = true;
    // Defer past the replies already queued this chunk: a pipelined
    // initialize+initialized write must not let the callback beat the reply.
    queueMicrotask(() => opts.onClientReady?.());
  };

  const handleLine = (line: string): void => {
    let req: RpcRequest;
    try {
      req = JSON.parse(line);
    } catch {
      return; // not JSON: nothing to answer, and no id to answer to
    }
    if (!req || typeof req !== "object" || typeof req.method !== "string") return; // a response or junk
    const id = req.id;
    if (id === undefined || id === null) {
      // `notifications/initialized` means the host got our initialize reply —
      // the one idle window a background warm can use without delaying it.
      if (req.method === "notifications/initialized") fireClientReady();
      return; // notification: no reply
    }
    dispatch(req)
      .then(
        (result) => send({ id, result }),
        (err) => {
          const code = err instanceof RpcError ? err.code : -32603;
          send({ id, error: { code, message: err instanceof Error ? err.message : String(err) } });
        },
      );
  };

  // Warm the per-call deps (events/crash-dump/telemetry) in the background so
  // the first tools/call does not pay their dynamic imports on the hot path.
  // A failed warm-up is retried by the call path's own loadCallDeps().
  void loadCallDeps().catch(() => undefined);

  let buf = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk: string) => {
    buf += chunk;
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line) handleLine(line);
    }
  });
  // EOF means the host is gone. Exit even if a handler left background timers
  // or connections alive. Already-buffered requests get a bounded grace period
  // to flush their replies (some clients send a batch then EOF); it also lets
  // the debounced stats flush land before exit. A stdin read error (EIO,
  // ECONNRESET when the host dies or a Windows pipe is torn down) means the
  // same thing; without a listener it would crash as an unhandled 'error'.
  let shuttingDown = false;
  const shutdown = (): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    setTimeout(() => process.exit(0), 2_000);
  };
  process.stdin.once("end", shutdown);
  process.stdin.on("error", shutdown);
  process.stdin.resume();
}
