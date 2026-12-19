/** Read-only fleet diagnostics; scripts retain ownership of report semantics. */
import { join } from "node:path";
import { fleetGhosts, type GhostDeps } from "../scripts/fleet-ghosts";
import { defaultFleetRoot } from "../scripts/lib/fleet-common";
import { fleetDirtyTriage } from "../scripts/fleet-dirty-triage";
import { refusalResult, registerTool, type ToolResult } from "./_tool-base";

const INVALID = "invalid fleet health arguments";
const REPO = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/;
function argumentsOf(args: unknown, keys: string[]): Record<string, unknown> {
  if (!args || typeof args !== "object" || Array.isArray(args) || Object.keys(args).some(key => !keys.includes(key))) throw new Error(INVALID);
  return args as Record<string, unknown>;
}

/** Root/dependency injection is internal only; MCP callers cannot select paths. */
export function fleetGhostsCall(args: unknown, root = join(defaultFleetRoot(), "runs"), deps?: GhostDeps) {
  return result("ashlr__fleet_ghosts", () => {
    argumentsOf(args, []);
    return fleetGhosts(root, deps);
  }, {
    what: "fleet ghosts unavailable",
    why: "the runs data under ~/.ashlr/fleet/runs could not be read",
    fix: "check that directory exists and is readable (ls -la ~/.ashlr/fleet/runs), then retry; `ashlr-plugin doctor` checks the install",
  });
}

export async function fleetDirtyTriageCall(args: unknown, deps?: Parameters<typeof fleetDirtyTriage>[1]) {
  return result("ashlr__fleet_dirty_triage", () => {
    const value = argumentsOf(args, ["repos", "staleDays"]), argv: string[] = [];
    if (Object.hasOwn(value, "repos")) {
      const repos = value.repos;
      if (!Array.isArray(repos) || repos.length > 20 || new Set(repos).size !== repos.length || repos.some(repo => typeof repo !== "string" || !REPO.test(repo))) throw new Error(INVALID);
      for (const repo of repos) argv.push("--repo", repo);
    }
    if (Object.hasOwn(value, "staleDays")) {
      if (!Number.isInteger(value.staleDays) || (value.staleDays as number) < 1 || (value.staleDays as number) > 365) throw new Error(INVALID);
      argv.push("--stale-days", String(value.staleDays));
    }
    return fleetDirtyTriage(argv, deps);
  }, {
    what: "fleet dirty triage unavailable; requires a pinned Locus identity",
    why: "the triage query runs GitHub lookups through a pinned Locus identity that is not reachable here",
    fix: "check the fleet setup with `ashlr-plugin doctor`, then retry; repos defaults to the current repo and staleDays must be an integer 1-365",
  });
}

async function result(tool: string, run: () => unknown, unavailable: { what: string; why: string; fix: string }): Promise<ToolResult> {
  try { return { content: [{ type: "text", text: JSON.stringify(await run()) }] }; }
  catch (error) {
    // Locus/gh errors can contain credentials; never serialize command errors.
    return error instanceof Error && error.message === INVALID
      ? refusalResult(tool, {
          what: INVALID,
          why: `${tool} accepts only the arguments its input schema lists — extra or mistyped fields are refused`,
          fix: "retry with schema-shaped arguments ({} when the tool takes none)",
        })
      : refusalResult(tool, unavailable);
  }
}

registerTool({
  name: "ashlr__fleet_ghosts",
  description:
    "Read ghost slots, stalled jobs and reported versus live counts by lane from ~/.ashlr/fleet/runs. Read-only JSON; unknown liveness and missing sources remain explicit. No arguments or paths.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  handler: async args => fleetGhostsCall(args),
});

registerTool({
  name: "ashlr__fleet_dirty_triage",
  description:
    "Rank DIRTY PRs as recut-worthy, superseded or stale with C1-C6 reasons. repos defaults to current repo; staleDays to 14. Read-only pinned Locus queries; reports partial errors and truncation.",
  inputSchema: {
    type: "object", additionalProperties: false,
    properties: {
      repos: { type: "array", maxItems: 20, uniqueItems: true, items: { type: "string", pattern: REPO.source } },
      staleDays: { type: "integer", minimum: 1, maximum: 365, default: 14 },
    },
  },
  handler: async args => fleetDirtyTriageCall(args),
});
