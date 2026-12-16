import { afterAll, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { readReplies } from "./_rpc-replies";

// The router answers MCP over stdio with its own JSON-RPC loop (no SDK), so
// check it against the SDK's own client, and pin the wire errors.
const root = resolve(import.meta.dir, "..");
const home = mkdtempSync(join(tmpdir(), "router-stdio-"));
afterAll(() => rmSync(home, { recursive: true, force: true }));
const env = {
  PATH: process.env.PATH ?? "", HOME: home, ASHLR_MCP_HOST: "generic",
  ASHLR_CONTEXT_DB_DISABLE: "1", ASHLR_SESSION_LOG: "0", ASHLR_STATS_SYNC: "1",
};

test("SDK client connects, lists tools, pings, and gets a tool error for an unknown tool", async () => {
  const client = new Client({ name: "router-stdio-protocol", version: "1" });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [join(root, "scripts/mcp-entrypoint.ts"), "servers/_router.ts"],
    cwd: root, env, stderr: "pipe",
  });
  try {
    await client.connect(transport);
    expect(client.getServerVersion()?.name).toBe("ashlr-router");
    expect(client.getServerCapabilities()).toEqual({ tools: {} });
    expect(client.getInstructions()).toContain("Ashlr tools");
    await client.ping();
    expect((await client.listTools()).tools.length).toBeGreaterThan(20);
    const res = await client.callTool({ name: "ashlr__no_such_tool", arguments: {} });
    expect(res.isError).toBe(true);
  } finally {
    await client.close();
  }
});

function raw(lines: string[]) {
  const proc = Bun.spawn([process.execPath, "scripts/mcp-entrypoint.ts", "servers/_router.ts"], {
    cwd: root, env, stdin: "pipe", stdout: "pipe", stderr: "pipe",
  });
  proc.stdin.write(`${lines.join("\n")}\n`);
  proc.stdin.flush();
  return proc;
}
const rpc = (id: number, method: string, params?: unknown) => JSON.stringify({ jsonrpc: "2.0", id, method, params });

test("protocol version is negotiated, and wire errors carry JSON-RPC codes", async () => {
  const proc = raw([
    rpc(1, "initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t", version: "1" } }),
    rpc(2, "initialize", { protocolVersion: "1999-01-01" }),
    JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    "this is not json",
    rpc(3, "no/such/method"),
    rpc(4, "tools/call", {}),
    rpc(5, "tools/call", { name: "ashlr__x", arguments: [] }),
  ]);
  const byId = new Map((await readReplies(proc as never, 5)).map((r) => [r.id, r]));
  expect(byId.get(1).result.protocolVersion).toBe("2024-11-05");
  expect(byId.get(2).result.protocolVersion).toBe("2025-11-25");
  expect(byId.get(3).error).toEqual({ code: -32601, message: "Method not found" });
  expect(byId.get(4).error.code).toBe(-32602);
  expect(byId.get(5).error.code).toBe(-32602);
});

test("the server exits on its own after stdin closes", async () => {
  const proc = raw([rpc(1, "ping")]);
  proc.stdin.end();
  expect(await proc.exited).toBe(0);
});
