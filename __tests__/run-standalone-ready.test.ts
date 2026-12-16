/**
 * runStandalone's onClientReady option must fire exactly once, on the
 * `notifications/initialized` notification — never on requests, never on
 * other notifications, and never twice. The router uses that hook to warm
 * hot handler modules in the idle window after the handshake.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
const home = mkdtempSync(join(tmpdir(), "run-standalone-ready-"));
let stubDir: string;

beforeAll(() => {
  stubDir = mkdtempSync(join(import.meta.dir, ".stub-"));
  writeFileSync(
    join(stubDir, "srv.ts"),
    [
      `import { registerTool, runStandalone } from ${JSON.stringify(resolve(root, "servers/_tool-base.ts"))};`,
      `registerTool({ name: "t", description: "t", inputSchema: { type: "object" },`,
      `  handler: async () => ({ content: [{ type: "text" as const, text: "ok" }] }) });`,
      `await runStandalone("stub", "1",`,
      `  { onClientReady: () => process.stdout.write(JSON.stringify({ marker: "ready" }) + "\\n") });`,
      "",
    ].join("\n"),
  );
});
afterAll(() => {
  rmSync(stubDir, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

const rpc = (id: number, method: string, params?: unknown) =>
  JSON.stringify({ jsonrpc: "2.0", id, method, params });
const notif = (method: string) => JSON.stringify({ jsonrpc: "2.0", method });

describe("runStandalone onClientReady", () => {
  test("fires once, on notifications/initialized only", async () => {
    const proc = Bun.spawn([process.execPath, join(stubDir, "srv.ts")], {
      cwd: root,
      env: { PATH: process.env.PATH ?? "", HOME: home, USERPROFILE: home },
      stdin: "pipe", stdout: "pipe", stderr: "pipe",
    });
    // A request and an unrelated notification must NOT fire the hook.
    proc.stdin.write([
      rpc(1, "initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t", version: "1" } }),
      notif("notifications/cancelled"),
      notif("notifications/initialized"),
      notif("notifications/initialized"),
      rpc(2, "ping"),
    ].join("\n") + "\n");
    proc.stdin.flush();

    const lines: string[] = [];
    const reader = proc.stdout.getReader();
    const dec = new TextDecoder();
    let buf = "";
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline && lines.length < 3) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) { lines.push(buf.slice(0, nl)); buf = buf.slice(nl + 1); }
    }
    proc.kill();
    const msgs = lines.filter(Boolean).map((l) => JSON.parse(l));
    expect(msgs.filter((m) => m.marker === "ready")).toHaveLength(1);
    // Marker arrives after the initialize reply and before the ping reply.
    const order = msgs.map((m) => (m.marker ? "marker" : `id${m.id}`));
    expect(order).toEqual(["id1", "marker", "id2"]);
  });
});
