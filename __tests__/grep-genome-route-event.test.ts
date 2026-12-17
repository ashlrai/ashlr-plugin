/**
 * The live ashlr__grep (servers/grep-server.ts, reached through the router)
 * must log `genome_route_taken` when it answers from the genome. The
 * /ashlr-status genome fire-rate and the dashboard's "genome" mechanism both
 * count that event; only the retired efficiency-search path used to emit it,
 * so the fire-rate always read 0% for router users.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawn } from "bun";
import { existsSync, readFileSync } from "fs";
import { mkdir, mkdtemp, rm } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";

import { initGenome, writeSection } from "@ashlr/core-efficiency/genome";

const ROUTER = join(import.meta.dir, "..", "servers", "_router.ts");

let home: string;
let proj: string;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "ashlr-grep-route-home-"));
  await mkdir(join(home, ".ashlr"), { recursive: true });
  proj = await mkdtemp(join(tmpdir(), "ashlr-grep-route-proj-"));
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
  await rm(proj, { recursive: true, force: true });
});

async function grepThroughRouter(pattern: string): Promise<string> {
  const proc = spawn({
    cmd: [process.execPath, "run", ROUTER],
    cwd: proj,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, HOME: home, ASHLR_SESSION_LOG: "1", ASHLR_GENOME_RETRIEVAL: "on" },
  });
  const reqs = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t", version: "1" } } },
    { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "ashlr__grep", arguments: { pattern, cwd: proj } } },
  ];
  proc.stdin.write(reqs.map((r) => JSON.stringify(r)).join("\n") + "\n");
  await proc.stdin.end();
  const out = await new Response(proc.stdout).text();
  await proc.exited;
  const reply = out.split("\n").filter(Boolean).map((l) => JSON.parse(l)).find((m) => m.id === 2);
  return reply?.result?.content?.[0]?.text ?? "";
}

describe("ashlr__grep genome routing telemetry", () => {
  test("logs genome_route_taken when the answer comes from the genome", async () => {
    const pattern = "GENOME_ROUTE_EVENT_GAMMA";
    await initGenome(proj, { project: "test", vision: "test vision", milestone: "m1" });
    await writeSection(proj, "knowledge/route.md", `# Route\n\nContains reference to ${pattern} pattern.\n`, {
      title: "Route",
      summary: `Contains reference to ${pattern} pattern.`,
      tags: ["genomerouteeventgamma", "test"],
    });

    const text = await grepThroughRouter(pattern);
    expect(text).toMatch(/\[ashlr__grep\] genome-retrieved [1-9]\d* section/);

    const logPath = join(home, ".ashlr", "session-log.jsonl");
    expect(existsSync(logPath)).toBe(true);
    const routes = readFileSync(logPath, "utf-8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as { event?: string; tool?: string; sectionsRetrieved?: number })
      .filter((r) => r.event === "genome_route_taken");
    expect(routes).toHaveLength(1);
    expect(routes[0]!.tool).toBe("ashlr__grep");
    expect(routes[0]!.sectionsRetrieved).toBeGreaterThan(0);
  }, 30_000);
});
