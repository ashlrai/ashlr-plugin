/**
 * MCP over stdio for a tools-only server, with no dependencies.
 *
 * The router answers four methods: initialize, ping, tools/list and
 * tools/call. `@modelcontextprotocol/sdk` covers the whole protocol (client
 * requests, tasks, elicitation, sampling) and builds a zod schema for every
 * message plus an ajv validator when it is imported: about 75 ms of the
 * router's 110 ms cold start, on every host launch. This module speaks the
 * same wire format for the four methods and loads in under a millisecond.
 *
 * Wire behaviour matches the SDK's stdio server:
 *   - one JSON-RPC 2.0 message per line (a trailing \r is dropped);
 *   - a line that is not JSON, or not a JSON-RPC request or notification, is
 *     dropped without a reply;
 *   - an unknown method gets -32601, a malformed tools/call gets -32602;
 *   - a request the client cancels (`notifications/cancelled`) gets no reply;
 *   - a stdin buffer over 10 MB with no newline closes the transport.
 *
 * `__tests__/mcp-stdio.test.ts` pins the protocol versions to the SDK's list.
 */

export const LATEST_PROTOCOL_VERSION = "2025-11-25";
export const SUPPORTED_PROTOCOL_VERSIONS: readonly string[] = [
  LATEST_PROTOCOL_VERSION,
  "2025-06-18",
  "2025-03-26",
  "2024-11-05",
  "2024-10-07",
];

const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;
const INTERNAL_ERROR = -32603;
const MAX_BUFFER_BYTES = 10 * 1024 * 1024;

type RequestId = string | number;

export interface McpToolServer {
  serverInfo: { name: string; version: string };
  instructions?: string;
  /** Entries for `tools/list`: `{ name, description, inputSchema }`. */
  listTools(): unknown[];
  /** Runs one tool. Resolves to a CallToolResult (`{ content, isError? }`). */
  callTool(name: string, args: Record<string, unknown>): Promise<unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: RequestId;
  result?: unknown;
  error?: { code: number; message: string };
}

class RpcError extends Error {
  constructor(readonly code: number, message: string) {
    super(message);
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function answer(server: McpToolServer, method: string, params: unknown): Promise<unknown> {
  switch (method) {
    case "initialize": {
      const requested = isPlainObject(params) ? params.protocolVersion : undefined;
      return {
        protocolVersion:
          typeof requested === "string" && SUPPORTED_PROTOCOL_VERSIONS.includes(requested)
            ? requested
            : LATEST_PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: server.serverInfo,
        ...(server.instructions && { instructions: server.instructions }),
      };
    }
    case "ping":
      return {};
    case "tools/list":
      return { tools: server.listTools() };
    case "tools/call": {
      if (!isPlainObject(params) || typeof params.name !== "string") {
        throw new RpcError(INVALID_PARAMS, "Invalid tools/call request: params.name must be a string");
      }
      const args = params.arguments ?? {};
      if (!isPlainObject(args)) {
        throw new RpcError(INVALID_PARAMS, "Invalid tools/call request: params.arguments must be an object");
      }
      const result = await server.callTool(params.name, args);
      if (!isPlainObject(result) || (result.content !== undefined && !Array.isArray(result.content))) {
        throw new RpcError(INVALID_PARAMS, "Invalid tools/call result: content must be an array");
      }
      return result.content === undefined ? { ...result, content: [] } : result;
    }
    default:
      throw new RpcError(METHOD_NOT_FOUND, "Method not found");
  }
}

/**
 * Build the message handler: one parsed JSON value in, the reply out, or
 * `undefined` when nothing is sent (notifications, client responses,
 * malformed messages, cancelled requests).
 */
export function createMcpDispatcher(server: McpToolServer): (message: unknown) => Promise<JsonRpcResponse | undefined> {
  // Requests whose handler is still running; false once the client cancels.
  const inFlight = new Map<RequestId, boolean>();

  return async (message) => {
    if (!isPlainObject(message) || message.jsonrpc !== "2.0" || typeof message.method !== "string") return undefined;
    const { id, method, params } = message;
    if (id === undefined) {
      if (method === "notifications/cancelled" && isPlainObject(params)) {
        const target = params.requestId as RequestId;
        if (inFlight.has(target)) inFlight.set(target, false);
      }
      return undefined;
    }
    if (typeof id !== "string" && typeof id !== "number") return undefined;

    inFlight.set(id, true);
    let reply: JsonRpcResponse;
    try {
      reply = { jsonrpc: "2.0", id, result: await answer(server, method, params) };
    } catch (err) {
      const code = (err as { code?: unknown } | null)?.code;
      reply = {
        jsonrpc: "2.0",
        id,
        error: {
          code: Number.isSafeInteger(code) ? (code as number) : INTERNAL_ERROR,
          message: (err instanceof Error && err.message) || "Internal error",
        },
      };
    }
    const live = inFlight.get(id);
    inFlight.delete(id);
    return live ? reply : undefined;
  };
}

/**
 * Serve `server` on stdin/stdout. Returns `close`, which stops reading; the
 * caller owns process exit (see `runStandalone` for the EOF grace period).
 */
export function serveMcpStdio(
  server: McpToolServer,
  stdin: NodeJS.ReadableStream = process.stdin,
  stdout: NodeJS.WritableStream = process.stdout,
): { close(): void } {
  const dispatch = createMcpDispatcher(server);
  let buffer: Buffer | undefined;

  // A stdin error with no listener would be an uncaught exception. EOF is
  // what ends the session, so the error itself needs no action.
  const onError = (): void => {};

  const close = (): void => {
    stdin.off("data", onData);
    stdin.off("error", onError);
    // Leave stdin flowing for any other reader still attached to it.
    if (stdin.listenerCount("data") === 0) stdin.pause();
    buffer = undefined;
  };

  const onLine = (line: string): void => {
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    void dispatch(message).then((reply) => {
      if (reply) stdout.write(`${JSON.stringify(reply)}\n`);
    });
  };

  function onData(chunk: Buffer | string): void {
    const bytes = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
    buffer = buffer ? Buffer.concat([buffer, bytes]) : bytes;
    for (let newline = buffer.indexOf(10); newline !== -1; newline = buffer.indexOf(10)) {
      const line = buffer.toString("utf8", 0, newline).replace(/\r$/, "");
      buffer = buffer.subarray(newline + 1);
      onLine(line);
    }
    if (buffer.length > MAX_BUFFER_BYTES) {
      process.stderr.write(`[ashlr] MCP stdin: a message exceeded ${MAX_BUFFER_BYTES} bytes; closing the transport\n`);
      close();
    }
  }

  stdin.on("data", onData);
  stdin.on("error", onError);
  return { close };
}
