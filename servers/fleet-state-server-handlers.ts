/** Read-only fleet state with bounded, link-resistant file reads. */
import { join } from "node:path";
import { defaultFleetRoot } from "../scripts/lib/fleet-common";
import { checkFleetSchema, fleetSource, readBoundedText, readRunsText, runsRootFor, stripFleetEnvelope, type FleetDeps } from "./_fleet-source";
import { refusalResult, registerTool } from "./_tool-base";

const FILES = ["targets.json", "holds.json", "jobs.jsonl", "leader-events.jsonl"] as const;

/** Bounded read of a fixed fleet-relative file; never follows links. */
export function readFleetText(root: string, name: string): string {
  if (!(FILES as readonly string[]).includes(name) && !/^logs\/[A-Za-z0-9][A-Za-z0-9_-]{0,127}\.log$/.test(name)) throw new Error("unsafe");
  return readBoundedText(root, name);
}

/** Full job log: the fleet jobs.jsonl, else the router's metrics/jobs.jsonl. */
export function readFleetJobsText(root: string, runsRoot = runsRootFor(root)): string {
  try {
    return readFleetText(root, "jobs.jsonl");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return readRunsText(runsRoot, "metrics/jobs.jsonl");
  }
}

/** Internal directory injection supports isolated fixtures; MCP accepts no paths.
 * When every fleet file is absent, state comes from the ~/.ashlr-runs router
 * queue (queue/slots.json, HOLD, metrics/jobs.jsonl, queue/dispatch-events.log)
 * plus the queue/run/ job split into live, ghost and held. */
export function fleetState(root = defaultFleetRoot(), runsRoot = runsRootFor(root), deps: FleetDeps = {}) {
  const errors: Record<string, string> = {};
  function read(name: typeof FILES[number]): unknown {
    try {
      const text = readFleetText(root, name);
      let value: unknown;
      if (name.endsWith(".jsonl")) {
        value = text.split("\n").filter(line => line.trim()).map(line => {
          const parsed: unknown = JSON.parse(line);
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("invalid");
          return parsed;
        });
      } else {
        value = JSON.parse(text);
        if (!value || typeof value !== "object") throw new Error("invalid");
      }
      checkFleetSchema(join(root, name), value, deps.warn);
      stripFleetEnvelope(value);
      return value;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      errors[name] = code === "ENOENT" ? "missing" : error instanceof SyntaxError ? "invalid" :
        error instanceof Error && ["unsafe", "too_large", "invalid"].includes(error.message) ? error.message : "unavailable";
      return null;
    }
  }
  const [targets, holds, jobs, events] = FILES.map(read);
  // The old layout wins whenever any fleet file exists; a fully absent fleet
  // falls back to the router queue so the workbench sees live state.
  if (FILES.every(name => errors[name] === "missing")) return fleetSource(runsRoot, deps);
  return {
    targets, holds,
    jobs: Array.isArray(jobs) ? jobs.slice(-20) : null,
    leader_event: Array.isArray(events) ? events.at(-1) ?? null : null,
    errors,
  };
}

registerTool({
  name: "ashlr__fleet_state",
  description:
    "Read fleet targets, holds, last 20 jobs and leader event; ~/.ashlr-runs fallback splits queue/run/ jobs into live, ghost and held (phdrip markers). Read-only; reports unavailable sources; no secrets.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  handler: async (args) => {
    if (Object.keys(args).length) return refusalResult("ashlr__fleet_state", {
      what: "fleet_state accepts no arguments",
      why: "it reads the whole fleet state under ~/.ashlr/fleet (with a ~/.ashlr-runs fallback); there is nothing to narrow",
      fix: "call ashlr__fleet_state with {}",
    });
    return { content: [{ type: "text", text: JSON.stringify(fleetState()) }] };
  },
});
