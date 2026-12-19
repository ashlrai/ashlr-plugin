/**
 * bash-server-handlers: the five bash tools are registered and failures come
 * back as isError results (never thrown, never a stack).
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";

process.env.HOME = mkdtempSync(join(tmpdir(), "ashlr-bash-handlers-"));
process.env.ASHLR_HOME_OVERRIDE = process.env.HOME;

await import("../servers/bash-server-handlers");
const { getTool } = await import("../servers/_tool-base");

const call = (name: string, args: Record<string, unknown>) =>
  getTool(name)!.handler(args, {} as never);

describe("bash tool registration", () => {
  test.each(["ashlr__bash", "ashlr__bash_start", "ashlr__bash_tail", "ashlr__bash_stop", "ashlr__bash_list"])(
    "%s is registered with an object input schema",
    (name) => {
      const t = getTool(name);
      expect(t).toBeDefined();
      expect((t!.inputSchema as { type: string }).type).toBe("object");
      expect(t!.description.length).toBeGreaterThan(10);
    },
  );

  test("session-addressed tools require an id; command tools require a command", () => {
    const req = (n: string) => (getTool(n)!.inputSchema as { required?: string[] }).required;
    expect(req("ashlr__bash")).toEqual(["command"]);
    expect(req("ashlr__bash_start")).toEqual(["command"]);
    expect(req("ashlr__bash_tail")).toEqual(["id"]);
    expect(req("ashlr__bash_stop")).toEqual(["id"]);
  });
});

describe("bash tool results", () => {
  test("bash_list with no sessions returns text, not an error", async () => {
    const r = await call("ashlr__bash_list", {});
    expect(r.isError).toBeFalsy();
    expect(r.content[0].type).toBe("text");
  });

  test("tail/stop on an unknown session id are isError results without a stack", async () => {
    for (const name of ["ashlr__bash_tail", "ashlr__bash_stop"]) {
      const r = await call(name, { id: "nope-no-such-session" });
      expect(r.isError).toBe(true);
      expect(r.content[0].text).toContain("nope-no-such-session");
      expect(r.content[0].text).not.toMatch(/\n\s+at /);
    }
  });

  test("ashlr__bash runs a command and returns its output", async () => {
    const r = await call("ashlr__bash", { command: "echo handler-contract-ok" });
    expect(r.isError).toBeFalsy();
    expect(r.content[0].text).toContain("handler-contract-ok");
  });

  test("ashlr__bash refuses a catastrophic command with an explanatory result", async () => {
    const r = await call("ashlr__bash", { command: "rm -rf /" });
    expect(r.content[0].text).toContain("refused");
    expect(r.content[0].text).toContain("catastrophic");
  });

  test("bash_start then bash_stop round-trips a background session", async () => {
    const started = await call("ashlr__bash_start", { command: "sleep 30" });
    expect(started.isError).toBeFalsy();
    const id = /\b([a-z0-9]+-[a-z0-9-]+|[a-f0-9]{6,})\b/i.exec(started.content[0].text)?.[1];
    expect(id).toBeDefined();
    const stopped = await call("ashlr__bash_stop", { id });
    expect(stopped.isError).toBeFalsy();
    expect(stopped.content[0].text).toContain("stopped");
  });
});
