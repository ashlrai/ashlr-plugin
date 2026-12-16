/**
 * servers/_mcp-stdio.ts: the router's dependency-free MCP stdio server.
 *
 * The router no longer loads @modelcontextprotocol/sdk at startup, so these
 * tests hold the wire behaviour to what the SDK server did, and hold the
 * startup import graph free of the SDK.
 */

import { describe, expect, test } from "bun:test";
import { PassThrough } from "node:stream";
import { join, resolve } from "node:path";
import {
  LATEST_PROTOCOL_VERSION as SDK_LATEST,
  SUPPORTED_PROTOCOL_VERSIONS as SDK_SUPPORTED,
} from "@modelcontextprotocol/sdk/types.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  createMcpDispatcher,
  LATEST_PROTOCOL_VERSION,
  serveMcpStdio,
  SUPPORTED_PROTOCOL_VERSIONS,
  type McpToolServer,
} from "../servers/_mcp-stdio";

const ROOT = resolve(import.meta.dir, "..");

function fakeServer(overrides: Partial<McpToolServer> = {}): McpToolServer {
  return {
    serverInfo: { name: "test-server", version: "9.9.9" },
    instructions: "be brief",
    listTools: () => [{ name: "echo", description: "Echo", inputSchema: { type: "object" } }],
    callTool: async (name, args) => ({ content: [{ type: "text", text: `${name}:${JSON.stringify(args)}` }] }),
    ...overrides,
  };
}

const request = (id: number | string, method: string, params?: unknown) => ({ jsonrpc: "2.0", id, method, params });

describe("_mcp-stdio · dispatcher", () => {
  test("protocol versions match the installed SDK", () => {
    expect(LATEST_PROTOCOL_VERSION).toBe(SDK_LATEST);
    expect([...SUPPORTED_PROTOCOL_VERSIONS]).toEqual([...SDK_SUPPORTED]);
  });

  test("initialize echoes a supported version and reports tools, serverInfo and instructions", async () => {
    const dispatch = createMcpDispatcher(fakeServer());
    const reply = await dispatch(request(1, "initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "c", version: "1" } }));
    expect(reply).toEqual({
      jsonrpc: "2.0",
      id: 1,
      result: {
        protocolVersion: "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "test-server", version: "9.9.9" },
        instructions: "be brief",
      },
    });
  });

  test("initialize answers an unknown or missing version with the latest one", async () => {
    const dispatch = createMcpDispatcher(fakeServer({ instructions: undefined }));
    for (const params of [{ protocolVersion: "1999-01-01" }, {}, undefined]) {
      const reply = await dispatch(request("a", "initialize", params));
      const result = reply?.result as Record<string, unknown>;
      expect(result.protocolVersion).toBe(LATEST_PROTOCOL_VERSION);
      expect("instructions" in result).toBe(false);
    }
  });

  test("ping and tools/list", async () => {
    const dispatch = createMcpDispatcher(fakeServer());
    expect(await dispatch(request(1, "ping"))).toEqual({ jsonrpc: "2.0", id: 1, result: {} });
    expect((await dispatch(request(2, "tools/list", {})))?.result).toEqual({
      tools: [{ name: "echo", description: "Echo", inputSchema: { type: "object" } }],
    });
  });

  test("tools/call forwards name and arguments, defaulting arguments to {}", async () => {
    const dispatch = createMcpDispatcher(fakeServer());
    expect((await dispatch(request(1, "tools/call", { name: "echo", arguments: { a: 1 } })))?.result).toEqual({
      content: [{ type: "text", text: 'echo:{"a":1}' }],
    });
    expect((await dispatch(request(2, "tools/call", { name: "echo" })))?.result).toEqual({
      content: [{ type: "text", text: "echo:{}" }],
    });
  });

  test("a malformed tools/call is -32602 and never reaches the tool", async () => {
    let calls = 0;
    const dispatch = createMcpDispatcher(fakeServer({ callTool: async () => (calls++, { content: [] }) }));
    for (const params of [undefined, {}, { name: 7 }, { name: "echo", arguments: [1] }, { name: "echo", arguments: "x" }]) {
      const reply = await dispatch(request(1, "tools/call", params));
      expect(reply?.error?.code).toBe(-32602);
      expect(reply?.error?.message).toStartWith("Invalid tools/call request");
    }
    expect(calls).toBe(0);
  });

  test("a tool result without content gets an empty content array; a non-array content is -32602", async () => {
    const noContent = createMcpDispatcher(fakeServer({ callTool: async () => ({ isError: true }) }));
    expect((await noContent(request(1, "tools/call", { name: "echo" })))?.result).toEqual({ isError: true, content: [] });
    for (const bad of [null, "text", { content: "text" }]) {
      const dispatch = createMcpDispatcher(fakeServer({ callTool: async () => bad }));
      const reply = await dispatch(request(1, "tools/call", { name: "echo" }));
      expect(reply?.error?.code).toBe(-32602);
      expect(reply?.error?.message).toStartWith("Invalid tools/call result");
    }
  });

  test("an unknown method is -32601; a throwing callTool is -32603 with its message", async () => {
    const dispatch = createMcpDispatcher(fakeServer({ callTool: async () => { throw new Error("boom"); } }));
    expect(await dispatch(request(1, "resources/list"))).toEqual({
      jsonrpc: "2.0", id: 1, error: { code: -32601, message: "Method not found" },
    });
    expect(await dispatch(request(2, "tools/call", { name: "echo" }))).toEqual({
      jsonrpc: "2.0", id: 2, error: { code: -32603, message: "boom" },
    });
  });

  test("notifications, client responses and malformed messages get no reply", async () => {
    const dispatch = createMcpDispatcher(fakeServer());
    for (const message of [
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", method: "tools/list" },
      { jsonrpc: "2.0", id: 1, result: {} },
      { jsonrpc: "1.0", id: 1, method: "ping" },
      { jsonrpc: "2.0", id: null, method: "ping" },
      { jsonrpc: "2.0", id: {}, method: "ping" },
      { id: 1, method: "ping" },
      [request(1, "ping")],
      "ping",
      null,
      42,
    ]) {
      expect(await dispatch(message)).toBeUndefined();
    }
  });

  test("a cancelled in-flight request gets no reply; later requests still do", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const dispatch = createMcpDispatcher(fakeServer({ callTool: async () => (await gate, { content: [] }) }));
    const pending = dispatch(request(7, "tools/call", { name: "echo" }));
    await dispatch({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 7 } });
    // Cancelling an id that is not in flight is ignored.
    await dispatch({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 99 } });
    release();
    expect(await pending).toBeUndefined();
    expect((await dispatch(request(7, "ping")))?.result).toEqual({});
    expect((await dispatch(request(99, "ping")))?.result).toEqual({});
  });
});

describe("_mcp-stdio · stdio framing", () => {
  async function exchange(chunks: Array<string | Buffer>, expectReplies: number): Promise<unknown[]> {
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const transport = serveMcpStdio(fakeServer(), stdin, stdout);
    let out = "";
    const done = new Promise<void>((resolveDone) => {
      stdout.on("data", (d) => {
        out += d;
        if (out.split("\n").length - 1 >= expectReplies) resolveDone();
      });
    });
    for (const chunk of chunks) stdin.write(chunk);
    await done;
    transport.close();
    return out.trimEnd().split("\n").map((l) => JSON.parse(l));
  }

  test("handles several messages in one chunk, CRLF line ends and bad JSON lines", async () => {
    const replies = await exchange(
      [`${JSON.stringify(request(1, "ping"))}\r\nnot json\n\n${JSON.stringify(request(2, "tools/list"))}\n`],
      2,
    );
    expect(replies.map((r) => (r as { id: number }).id)).toEqual([1, 2]);
  });

  test("reassembles a message split across chunks, including inside a multi-byte character", async () => {
    const line = Buffer.from(`${JSON.stringify(request(1, "tools/call", { name: "echo", arguments: { s: "héllo ✓" } }))}\n`);
    const cut = line.indexOf(Buffer.from("✓")) + 1; // inside the 3-byte sequence
    const [reply] = await exchange([line.subarray(0, cut), line.subarray(cut)], 1);
    expect(reply).toEqual({
      jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: 'echo:{"s":"héllo ✓"}' }] },
    });
  });

  test("close() stops reading and detaches the listener", () => {
    const stdin = new PassThrough();
    const transport = serveMcpStdio(fakeServer(), stdin, new PassThrough());
    expect(stdin.listenerCount("data")).toBe(1);
    // A stream error must not become an uncaught exception.
    expect(() => stdin.emit("error", new Error("EIO"))).not.toThrow();
    transport.close();
    expect(stdin.listenerCount("data")).toBe(0);
    expect(stdin.listenerCount("error")).toBe(0);
    expect(stdin.isPaused()).toBe(true);
  });

  test("the SDK client completes a handshake, tools/list and tools/call against the dispatcher", async () => {
    const dispatch = createMcpDispatcher(fakeServer());
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    serverSide.onmessage = (message) => {
      void dispatch(message).then((reply) => reply && serverSide.send(reply as never));
    };
    await serverSide.start();
    const client = new Client({ name: "conformance", version: "1" });
    await client.connect(clientSide);
    expect(client.getServerVersion()).toEqual({ name: "test-server", version: "9.9.9" });
    expect(client.getInstructions()).toBe("be brief");
    expect((await client.listTools()).tools.map((t) => t.name)).toEqual(["echo"]);
    const result = await client.callTool({ name: "echo", arguments: { q: "x" } });
    expect(result.content).toEqual([{ type: "text", text: 'echo:{"q":"x"}' }]);
    await expect(client.callTool({ name: "echo", arguments: {} }, undefined, { timeout: 2_000 })).resolves.toBeDefined();
    await client.close();
  });
});

describe("router startup import graph", () => {
  test("initialize and tools/list load neither the MCP SDK nor zod nor ajv", async () => {
    // Import the router's startup modules in a fresh process and list what
    // was loaded. The SDK costs about 75 ms of module evaluation per launch.
    const script = `
      await import(${JSON.stringify(join(ROOT, "servers", "_tool-base.ts"))});
      await import(${JSON.stringify(join(ROOT, "servers", "_lazy-tools.ts"))});
      const loaded = Object.keys(require.cache);
      const heavy = loaded.filter((p) => /node_modules[\\\\/](@modelcontextprotocol|zod|ajv)/.test(p));
      process.stdout.write(JSON.stringify({ sawToolBase: loaded.some((p) => p.endsWith("_tool-base.ts")), heavy }));
    `;
    const proc = Bun.spawnSync([process.execPath, "-e", script], { cwd: ROOT, stdout: "pipe", stderr: "pipe" });
    expect(proc.stderr.toString()).toBe("");
    const report = JSON.parse(proc.stdout.toString()) as { sawToolBase: boolean; heavy: string[] };
    // Guards the probe itself: Bun lists ES modules in require.cache.
    expect(report.sawToolBase).toBe(true);
    expect(report.heavy).toEqual([]);
  });
});
