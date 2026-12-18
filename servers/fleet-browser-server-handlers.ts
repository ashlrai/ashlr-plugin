/** Read-only fleet browser view; the job names a fixed artifact directory, never a path. */
import { lstatSync } from "node:fs";
import { join } from "node:path";
import { fleetBrowserView } from "../scripts/fleet-browser-view";
import { defaultAshlrRoot } from "../scripts/lib/fleet-common";
import { refusalResult, registerTool } from "./_tool-base";

const JOB_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

/** Root injection is internal only; MCP callers pass a job id, never paths. */
export function fleetBrowserCall(args: unknown, root = defaultAshlrRoot()) {
  if (!args || typeof args !== "object" || Array.isArray(args)) throw new Error("invalid fleet browser arguments");
  const value = args as Record<string, unknown>;
  if (Object.keys(value).some(key => !["job", "cursor", "limit"].includes(key))) throw new Error("invalid fleet browser arguments");
  const { job, cursor, limit } = value;
  if (typeof job !== "string" || !JOB_ID.test(job)) throw new Error("invalid fleet browser job");
  if (cursor !== undefined && typeof cursor !== "string") throw new Error("invalid fleet browser cursor");
  if (limit !== undefined && (typeof limit !== "number" || !Number.isInteger(limit))) throw new Error("invalid fleet browser limit");
  // Same checks as GET /api/browser: the job id names a fixed artifact directory;
  // every component must be a real directory, so linked parents are refused.
  let dir = root;
  for (const part of ["fleet", "browser", job]) {
    dir = join(dir, part);
    try {
      if (!lstatSync(dir).isDirectory()) throw new Error("browser view unavailable");
    } catch { throw new Error("browser view unavailable"); }
  }
  return fleetBrowserView(dir, { cursor, limit });
}

registerTool({
  name: "ashlr__fleet_browser",
  description:
    "Read paged browser frames, latest frame and URL for a validated fleet job ID. Pass cursor for polling; limit defaults to 100, maximum 200. Read-only; accepts a job ID, never a path.",
  inputSchema: {
    type: "object", additionalProperties: false,
    properties: {
      job: { type: "string", pattern: JOB_ID.source, maxLength: 128 },
      cursor: { type: "string", maxLength: 512 },
      limit: { type: "integer", minimum: 1, maximum: 200, default: 100 },
    },
    required: ["job"],
  },
  handler: async args => {
    try { return { content: [{ type: "text", text: JSON.stringify(fleetBrowserCall(args)) }] }; }
    catch (error) {
      const message = error instanceof Error ? error.message : "";
      const invalid = ["invalid fleet browser", "invalid limit", "invalid or stale cursor"].some(prefix => message.startsWith(prefix));
      if (invalid) {
        return refusalResult("ashlr__fleet_browser", {
          what: message,
          why: "it takes a required \"job\" id plus an optional \"cursor\" (verbatim from the previous response) and integer \"limit\" 1-200",
          fix: 'call ashlr__fleet_browser {"job":"RQ-..."} for the first page; ashlr__fleet_state lists job ids',
        });
      }
      return refusalResult("ashlr__fleet_browser", {
        what: message === "browser view unavailable" ? message : "fleet browser view unavailable",
        why: "no readable browser-artifact directory exists for that job under ~/.ashlr/fleet/browser/<job>",
        fix: "check the job id with ashlr__fleet_state — frames exist only for jobs that ran a browser task",
      });
    }
  },
});
