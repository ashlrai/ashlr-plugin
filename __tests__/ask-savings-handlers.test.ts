/**
 * Registry-level contract for ashlr__ask and ashlr__savings.
 * ask: output always opens with the routing trace; savings: never throws.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import "../servers/ask-server-handlers";
import "../servers/savings-server-handlers";
import { getTool, type ToolCallContext } from "../servers/_tool-base";

const ctx: ToolCallContext = { sessionId: "t", env: process.env } as ToolCallContext;
let dir: string;
let home: string;
let prevHome: string | undefined;
let prevCwd: string;

beforeEach(async () => {
  prevHome = process.env.HOME;
  prevCwd = process.cwd();
  dir = await mkdtemp(join(tmpdir(), "ashlr-ask-handlers-"));
  home = await mkdtemp(join(tmpdir(), "ashlr-ask-handlers-home-"));
  process.env.HOME = home;
  process.chdir(dir);
});

afterEach(async () => {
  process.chdir(prevCwd);
  if (prevHome === undefined) delete process.env.HOME;
  else process.env.HOME = prevHome;
  await rm(dir, { recursive: true, force: true });
  await rm(home, { recursive: true, force: true });
});

describe("ashlr__ask handler", () => {
  test("requires a question", () => {
    expect((getTool("ashlr__ask")?.inputSchema as { required?: string[] }).required).toEqual(["question"]);
  });

  test("a glob question routes to glob and lists matching files", async () => {
    await writeFile(join(dir, "alpha.ts"), "export {};\n");
    const r = await getTool("ashlr__ask")!.handler({ question: "**/*.ts", cwd: dir }, ctx);
    expect(r.isError).toBeFalsy();
    const text = r.content[0]!.text;
    expect(text.startsWith("[ashlr__ask] routed to ashlr__glob")).toBe(true);
    expect(text).toContain("alpha.ts");
  });

  test("a non-string question does not crash the handler", async () => {
    const r = await getTool("ashlr__ask")!.handler({ question: 42 as unknown as string, cwd: dir }, ctx);
    // It is refused with what/why/fix instead of being routed as an empty query.
    expect(r.isError).toBe(true);
    expect(r.content[0]!.text).toStartWith("ashlr__ask: 'question' is required");
    expect(r.content[0]!.text).toContain("\n  fix: pass a question");
  });
});

describe("ashlr__savings handler", () => {
  test("returns a text report with an empty HOME and never throws", async () => {
    const r = await getTool("ashlr__savings")!.handler({}, ctx);
    expect(r.isError).toBeFalsy();
    expect(r.content[0]!.type).toBe("text");
    expect(r.content[0]!.text.length).toBeGreaterThan(0);
  });
});
