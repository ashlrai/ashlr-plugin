/**
 * Registry-level contract for ashlr__edit and ashlr__multi_edit: what a host
 * sees when it calls the tool by name. A failed batch is an isError answer
 * with the files untouched, never a thrown crash.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import "../servers/edit-server-handlers";
import "../servers/multi-edit-server-handlers";
import { getTool, type ToolCallContext } from "../servers/_tool-base";

const ctx: ToolCallContext = { sessionId: "t", env: process.env } as ToolCallContext;
let dir: string;
let home: string;
let prevCwd: string;
let prevHome: string | undefined;

beforeEach(async () => {
  prevCwd = process.cwd();
  prevHome = process.env.HOME;
  dir = await mkdtemp(join(tmpdir(), "ashlr-edit-handlers-"));
  home = await mkdtemp(join(tmpdir(), "ashlr-edit-handlers-home-"));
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

const call = (name: string, args: Record<string, unknown>) => getTool(name)!.handler(args, ctx);

describe("ashlr__edit handler", () => {
  test("is registered with path/search/replace required", () => {
    expect((getTool("ashlr__edit")?.inputSchema as { required?: string[] }).required).toEqual(["path", "search", "replace"]);
  });

  test("applies a unique match and reports it as text", async () => {
    await writeFile(join(dir, "a.txt"), "hello world\n");
    const r = await call("ashlr__edit", { path: "a.txt", search: "world", replace: "there" });
    expect(r.isError).toBeFalsy();
    expect(r.content[0]!.text).toContain("a.txt");
    expect(await readFile(join(dir, "a.txt"), "utf-8")).toBe("hello there\n");
  });
});

describe("ashlr__multi_edit handler", () => {
  test("applies a batch across files", async () => {
    await writeFile(join(dir, "a.txt"), "one\n");
    await writeFile(join(dir, "b.txt"), "two\n");
    const r = await call("ashlr__multi_edit", {
      edits: [
        { path: "a.txt", search: "one", replace: "1" },
        { path: "b.txt", search: "two", replace: "2" },
      ],
    });
    expect(r.isError).toBeFalsy();
    expect(await readFile(join(dir, "a.txt"), "utf-8")).toBe("1\n");
    expect(await readFile(join(dir, "b.txt"), "utf-8")).toBe("2\n");
  });

  test("a failing edit answers isError and leaves every file untouched", async () => {
    await writeFile(join(dir, "a.txt"), "one\n");
    await writeFile(join(dir, "b.txt"), "two\n");
    const r = await call("ashlr__multi_edit", {
      edits: [
        { path: "a.txt", search: "one", replace: "1" },
        { path: "b.txt", search: "absent", replace: "2" },
      ],
    });
    expect(r.isError).toBe(true);
    expect(r.content[0]!.text.length).toBeGreaterThan(0);
    expect(await readFile(join(dir, "a.txt"), "utf-8")).toBe("one\n");
    expect(await readFile(join(dir, "b.txt"), "utf-8")).toBe("two\n");
  });

  test("an empty or missing edits list is an actionable error, not a throw", async () => {
    for (const args of [{ edits: [] }, {}]) {
      const r = await call("ashlr__multi_edit", args);
      expect(r.isError).toBe(true);
      expect(r.content[0]!.text).toContain("edits");
    }
  });
});
