/** Record fleet requests for controller review; never execute them. */
import { closeSync, fsyncSync, lstatSync, mkdirSync, writeSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join, parse, relative, resolve, sep } from "node:path";
import { defaultFleetRoot } from "../scripts/lib/fleet-common";
import { refusalResult, registerTool } from "./_tool-base";
import { openVerifiedFleetWrite } from "./_fleet-write-custody";

const fields: Record<string, string[]> = {
  pause: ["lane"], resume: ["lane"], kill: ["job_id"],
  reassign: ["job_id", "lane"], "set-slot": ["lane", "slots"],
};
const identifier = { type: "string", pattern: "^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$" };
const text = { type: "string", minLength: 1, maxLength: 512, pattern: "\\S" };
const inputSchema = {
  type: "object",
  properties: {
    action: { type: "string", enum: Object.keys(fields) }, lane: identifier, job_id: identifier,
    slots: { type: "integer", minimum: 0, maximum: 1024 }, requested_by: text, reason: text,
  },
  required: ["action", "requested_by", "reason"], additionalProperties: false,
  oneOf: Object.entries(fields).map(([action, required]) => ({
    properties: { action: { const: action } }, required,
    not: { anyOf: ["lane", "job_id", "slots"].filter(key => !required.includes(key)).map(key => ({ required: [key] })) },
  })),
};

/** Internal root injection is for fixtures only; callers cannot choose paths. */
export function fleetIntent(args: unknown, root = defaultFleetRoot()) {
  if (!args || typeof args !== "object" || Array.isArray(args)) throw new Error("invalid fleet intent");
  const value = args as Record<string, unknown>;
  const action = value.action;
  if (typeof action !== "string" || !Object.hasOwn(fields, action)) throw new Error("invalid fleet action");
  const required = ["action", "requested_by", "reason", ...fields[action]!];
  if (Object.keys(value).some(key => !required.includes(key)) || required.some(key => !Object.hasOwn(value, key))) {
    throw new Error("invalid fleet intent fields");
  }
  for (const key of required.filter(key => key !== "action")) {
    const item = value[key];
    const valid = key === "slots" ? Number.isInteger(item) && (item as number) >= 0 && (item as number) <= 1024 :
      typeof item === "string" && (key === "lane" || key === "job_id" ?
        /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(item) : item.length <= 512 && /\S/.test(item));
    if (!valid) throw new Error(`invalid fleet intent ${key}`);
  }
  const intent = { ...value, id: randomUUID(), requested_at: new Date().toISOString(), status: "pending" };
  appendFleetRecord(root, "intents.jsonl", intent);
  return intent;
}

/** Append and sync a private fleet journal, rejecting links and special files. */
export function appendFleetRecord(root: string, file: "intents.jsonl" | "actions.jsonl" | "steer-proposals.jsonl", record: unknown) {
  const line = Buffer.from(JSON.stringify(record) + "\n");
  if (line.length > 1024 * 1024) throw new Error("fleet record exceeds its bound");
  const absolute = resolve(root);
  let parent = parse(absolute).root;
  // Reject symlink parents before creating or opening anything beneath them.
  for (const part of relative(parent, absolute).split(sep).filter(Boolean)) {
    parent = join(parent, part);
    try { mkdirSync(parent, { mode: 0o700 }); } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw new Error("fleet intent log unavailable");
    }
    if (!lstatSync(parent).isDirectory()) throw new Error("unsafe fleet intent directory");
  }
  let fd: number | undefined;
  try {
    fd = openVerifiedFleetWrite(join(absolute, file), "append");
    if (writeSync(fd, line) !== line.length) throw new Error("incomplete fleet intent append");
    fsyncSync(fd);
  } catch {
    throw new Error("fleet intent log unavailable");
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

registerTool({
  name: "ashlr__fleet_intent",
  description:
    "Queue audited intents; never execute. pause/resume: lane; kill: job_id; reassign: job_id+lane; set-slot: lane+slots(0–1024). Require reason+requested_by (caller attribution). No other fields/paths.",
  inputSchema,
  handler: async args => {
    try { return { content: [{ type: "text", text: JSON.stringify(fleetIntent(args)) }] }; }
    catch (error) {
      const message = error instanceof Error ? error.message : "";
      return message.startsWith("invalid fleet")
        ? refusalResult("ashlr__fleet_intent", {
            what: message,
            why: "action is pause|resume (lane), kill (job_id), reassign (job_id+lane) or set-slot (lane+slots); every call also needs requested_by and reason",
            fix: 'retry with only that action\'s fields, e.g. {"action":"set-slot","lane":"dev","slots":2,"requested_by":"you","reason":"caught up"}',
          })
        : refusalResult("ashlr__fleet_intent", {
            what: "the fleet intent log could not be written",
            why: "~/.ashlr/fleet is missing, unwritable, or failed the link checks",
            fix: "check it exists and is writable by you (ls -ld ~/.ashlr/fleet), then retry; `ashlr-plugin doctor` checks the install",
          });
    }
  },
});
