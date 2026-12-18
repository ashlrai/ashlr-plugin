/**
 * Register every MCP tool from _tool-catalog.json without importing handlers.
 *
 * tools/list reads the catalog. The first tools/call for a tool dynamic-imports
 * its handler module, which registerTool()s the real implementation over this
 * placeholder, then the call is forwarded. Regenerate the catalog with
 * `bun run gen:tool-catalog`.
 */

import {
  getTool,
  registerTool,
  type ToolCallContext,
  type ToolResult,
} from "./_tool-base";
import { CliError, REINSTALL_FIX } from "../scripts/lib/cli-errors";
import catalog from "./_tool-catalog.json" with { type: "json" };

export interface LazyToolSpec {
  name: string;
  description: string;
  inputSchema: unknown;
  /** Specifier resolved from this file. */
  module: string;
  /** Registered only when process.env[enableEnv] === "1". */
  enableEnv?: string;
}

export const LAZY_TOOLS = catalog as LazyToolSpec[];

const loads = new Map<string, Promise<void>>();

/** The lazy stub could not even import the handler module — the shipped files are missing, moved, or corrupt. */
export function moduleLoadError(specifier: string, err: unknown): CliError {
  const msg = ((err instanceof Error ? err.message : String(err)).split("\n")[0] ?? "unknown").slice(0, 160);
  return new CliError({
    what: `the handler module ${specifier} could not be loaded`,
    why: `the plugin install is incomplete or a shipped file is corrupt (${msg})`,
    fix: REINSTALL_FIX,
  });
}

function loadModule(specifier: string): Promise<void> {
  const existing = loads.get(specifier);
  if (existing) return existing;
  const pending = import(specifier).then(
    () => undefined,
    (err: unknown) => {
      loads.delete(specifier);
      throw moduleLoadError(specifier, err);
    },
  );
  loads.set(specifier, pending);
  return pending;
}

function toolEnabled(spec: LazyToolSpec): boolean {
  return !spec.enableEnv || process.env[spec.enableEnv] === "1";
}

/** The lazy stub loaded a handler module but nothing registered under the tool's name — the install is inconsistent. */
export function unregisteredToolError(name: string, specifier: string): CliError {
  return new CliError({
    what: `${name} did not register a handler from ${specifier}`,
    why: "the handler module loaded but never registered — the catalog and the shipped files disagree (a partial or stale install)",
    fix: REINSTALL_FIX,
  });
}

/** Register catalog tools. Call once, before the stdio server accepts requests. */
export function registerLazyTools(): void {
  for (const spec of LAZY_TOOLS) {
    if (!toolEnabled(spec)) continue;
    const specifier = spec.module;
    const name = spec.name;
    const handler = async (
      args: Record<string, unknown>,
      ctx: ToolCallContext,
    ): Promise<ToolResult> => {
      await loadModule(specifier);
      const real = getTool(name);
      if (!real || real.handler === handler) {
        throw unregisteredToolError(name, specifier);
      }
      return real.handler(args, ctx);
    };
    registerTool({
      name: spec.name,
      description: spec.description,
      inputSchema: spec.inputSchema,
      handler,
    });
  }
}

/**
 * Import the most-called tools' handler modules in the background so the
 * first real tools/call skips their lazy import. The caller picks the moment
 * (the router fires it on `notifications/initialized`, when the host is done
 * with the handshake and an idle window opens). A failed warm is harmless —
 * loadModule drops the rejected promise and the call path imports on demand.
 */
export function warmTools(names: readonly string[]): void {
  const wanted = new Set(names);
  // Sequential awaits: a request arriving mid-warm can interleave between
  // modules instead of waiting behind one synchronous import burst.
  void (async () => {
    for (const spec of LAZY_TOOLS) {
      if (!wanted.has(spec.name) || !toolEnabled(spec)) continue;
      await loadModule(spec.module).catch(() => undefined);
    }
  })();
}
