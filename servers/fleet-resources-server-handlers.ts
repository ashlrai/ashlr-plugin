/** Read-only fleet resource ledger; scripts retain ownership of ledger semantics. */
import { ensureFleetResources } from "../scripts/fleet-resources";
import { defaultRunsRoot } from "../scripts/lib/fleet-common";
import { refusalResult, registerTool, type ToolResult } from "./_tool-base";

const INVALID = "invalid fleet resources arguments";

/** Runs/clock/monitor injection is internal only; MCP callers cannot select paths. */
export function fleetResourcesCall(
  args: unknown,
  runs = defaultRunsRoot(),
  now = Date.now(),
  monitor?: () => string,
): ToolResult {
  try {
    if (!args || typeof args !== "object" || Array.isArray(args) || Object.keys(args).length > 0) throw new Error(INVALID);
    const { ledger, refreshed } = ensureFleetResources(runs, 6, now, monitor);
    return { content: [{ type: "text", text: JSON.stringify({ ...ledger, refreshed }) }] };
  } catch (error) {
    return error instanceof Error && error.message === INVALID
      ? refusalResult("ashlr__fleet_resources", {
          what: INVALID,
          why: "it reads the whole fleet resource ledger; there is nothing to narrow",
          fix: "call ashlr__fleet_resources with {}",
        })
      : refusalResult("ashlr__fleet_resources", {
          what: "fleet resources unavailable",
          why: "the resource ledger under ~/.ashlr-runs could not be read or refreshed",
          fix: "check ~/.ashlr-runs exists and is readable (ls -la ~/.ashlr-runs), then retry; `ashlr-plugin doctor` checks the install",
        });
  }
}

registerTool({
  name: "ashlr__fleet_resources",
  description:
    "Read fleet resource availability, cap headroom, slot targets, throughput and exhaustion estimates. Refreshes missing or stale (>60s) ledger via ashlr resources --json. No arguments or paths.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  handler: async args => fleetResourcesCall(args),
});
