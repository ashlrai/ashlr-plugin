/**
 * Router / _tool-base crash-isolation contract.
 *
 * A single handler's thrown exception must not propagate past the dispatch
 * boundary. The caller gets a structured `isError: true` response and the
 * observability channel records a `tool_crashed` event. Sibling handlers
 * registered alongside the faulty one must remain responsive.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";

import {
  __resetRegistryForTests,
  __snapshotRegistryForTests,
  __restoreRegistryForTests,
  getTool,
  registerTool,
  type ToolCallContext,
  type ToolResult,
  type ToolHandler,
} from "../servers/_tool-base";

// Re-derive the same dispatcher _tool-base.runStandalone installs, so we can
// exercise the crash-catch branch without spawning an MCP stdio process.
async function dispatch(
  name: string,
  args: Record<string, unknown>,
): Promise<{ content: Array<{ type: "text"; text: string }>; isError?: boolean }> {
  const { logEvent } = await import("../servers/_events");
  const tool = getTool(name);
  if (!tool) {
    return {
      content: [{ type: "text", text: `Unknown tool: ${name}` }],
      isError: true,
    };
  }
  const ctx: ToolCallContext = {
    sessionId: process.env.CLAUDE_SESSION_ID || process.env.ASHLR_SESSION_ID || undefined,
    env: process.env,
  };
  try {
    const result = (await tool.handler(args, ctx)) as ToolResult;
    return result as { content: Array<{ type: "text"; text: string }>; isError?: boolean };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const stack = err instanceof Error ? err.stack : undefined;
    await logEvent("tool_crashed", {
      tool: tool.name,
      reason: msg,
      extra: stack ? { stack: stack.split("\n").slice(0, 5).join("\n") } : undefined,
    }).catch(() => undefined);
    return {
      content: [{ type: "text", text: `[ashlr:${tool.name}] handler crashed: ${msg}` }],
      isError: true,
    };
  }
}

const ENV_KEYS = ["HOME", "ASHLR_STATS_SYNC", "ASHLR_SESSION_LOG"] as const;
let home: string;
let savedEnv: Record<string, string | undefined>;
let registrySnapshot: ReadonlyMap<string, ToolHandler>;

beforeEach(async () => {
  savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  home = await mkdtemp(join(tmpdir(), "ashlr-crash-"));
  process.env.HOME = home;
  process.env.ASHLR_STATS_SYNC = "1";
  process.env.ASHLR_SESSION_LOG = "1";
  await mkdir(join(home, ".ashlr"), { recursive: true });
  // Snapshot the production handler registry so we can restore it after this
  // test wipes it — other tests in the suite expect the core tools to stay
  // registered (module-level side-effects fire once per process).
  registrySnapshot = __snapshotRegistryForTests();
  __resetRegistryForTests();
});

afterEach(async () => {
  __restoreRegistryForTests(registrySnapshot);
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  await rm(home, { recursive: true, force: true }).catch(() => {});
});

describe("_tool-base · per-handler crash isolation", () => {
  test("a throwing handler returns isError=true instead of propagating", async () => {
    registerTool({
      name: "ashlr__boom",
      description: "test handler that throws",
      inputSchema: { type: "object" },
      handler: async () => {
        throw new Error("kaboom");
      },
    });

    const result = await dispatch("ashlr__boom", {});
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("ashlr__boom");
    expect(result.content[0]!.text).toContain("crashed");
    expect(result.content[0]!.text).toContain("kaboom");
  });

  test("sibling handlers remain responsive after a peer crashes", async () => {
    registerTool({
      name: "ashlr__boom",
      description: "throws",
      inputSchema: { type: "object" },
      handler: async () => {
        throw new Error("boom");
      },
    });
    registerTool({
      name: "ashlr__ok",
      description: "returns fine",
      inputSchema: { type: "object" },
      handler: async () => ({ content: [{ type: "text", text: "hello" }] }),
    });

    const bad = await dispatch("ashlr__boom", {});
    expect(bad.isError).toBe(true);

    const good = await dispatch("ashlr__ok", {});
    expect(good.isError).toBeFalsy();
    expect(good.content[0]!.text).toBe("hello");
  });

  test("crashes emit a tool_crashed event to the session log", async () => {
    registerTool({
      name: "ashlr__boom",
      description: "throws",
      inputSchema: { type: "object" },
      handler: async () => {
        throw new Error("observable failure");
      },
    });

    await dispatch("ashlr__boom", {});

    // Session log is append-only JSONL; dispatch() awaits logEvent().
    const logFile = join(home, ".ashlr", "session-log.jsonl");
    const raw = await readFile(logFile, "utf-8").catch(() => "");
    const events = raw
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l));
    const crashEvents = events.filter((e: any) => e.event === "tool_crashed");
    expect(crashEvents.length).toBeGreaterThan(0);
    const last = crashEvents[crashEvents.length - 1];
    expect(last.tool).toBe("ashlr__boom");
    expect(last.reason).toBe("observable failure");
  });

  test("non-Error throws still produce a structured response", async () => {
    registerTool({
      name: "ashlr__weird",
      description: "throws a string",
      inputSchema: { type: "object" },
      handler: async () => {
        // eslint-disable-next-line @typescript-eslint/no-throw-literal
        throw "raw string";
      },
    });

    const result = await dispatch("ashlr__weird", {});
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("raw string");
  });
});
