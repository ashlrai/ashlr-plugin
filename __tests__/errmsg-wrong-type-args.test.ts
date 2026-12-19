/**
 * A wrong-typed argument is the caller's mistake: the router names the
 * argument and the corrected value instead of reporting "handler crashed ...
 * a bug in ashlr". Calls a handler tolerates keep working, because the check
 * runs only after a call has already failed without a fix line.
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { wrongTypeArgument, type ToolHandler } from "../servers/_tool-base";

const ROOT = resolve(import.meta.dir, "..");
const STACK_FRAME = /\n\s+at .*:\d+:\d+\)?/;

const tool: ToolHandler = {
  name: "ashlr__demo",
  description: "",
  inputSchema: {
    type: "object",
    properties: {
      path: { type: "string" },
      exclude: { type: "array", items: { type: "string" } },
      limit: { type: "integer" },
      dryRun: { type: "boolean" },
      number: { oneOf: [{ type: "number" }, { type: "string" }] },
    },
  },
  handler: async () => ({ content: [] }),
};
const check = (args: Record<string, unknown>) => wrongTypeArgument(tool, args, "x.trim is not a function");

describe("wrongTypeArgument", () => {
  test("a number for a string names the argument and the corrected value", () => {
    const parts = check({ path: 42 })!;
    expect(parts.what).toBe("'path' must be a string (got number)");
    expect(parts.why).toContain("ashlr__demo schema");
    expect(parts.why).toContain("x.trim is not a function");
    expect(parts.fix).toBe('call ashlr__demo again with "path": "42"');
  });

  test("a scalar for an array is wrapped in the fix", () => {
    const parts = check({ exclude: "dist" })!;
    expect(parts.what).toBe("'exclude' must be an array of strings (got string)");
    expect(parts.fix).toContain('"exclude": ["dist"]');
  });

  test("a non-string item in a string array is reported", () => {
    const parts = check({ exclude: ["a", 3] })!;
    expect(parts.what).toBe("'exclude' must be an array of strings (got an item of type number)");
    expect(parts.fix).toContain('"exclude": ["a","3"]');
  });

  test("number, boolean and object-for-string mismatches are reported without echoing the object", () => {
    expect(check({ limit: "ten" })!.what).toBe("'limit' must be a number (got string)");
    expect(check({ dryRun: "yes" })!.what).toBe("'dryRun' must be a boolean (got string)");
    const parts = check({ path: { secret: "hunter2" } })!;
    expect(parts.what).toBe("'path' must be a string (got object)");
    expect(parts.fix).not.toContain("hunter2");
  });

  test("matching, absent, null, undeclared and union-typed arguments are left alone", () => {
    expect(check({ path: "a.ts", exclude: ["x"], limit: 3, dryRun: false })).toBeUndefined();
    expect(check({ path: null, exclude: undefined })).toBeUndefined();
    expect(check({ extra: 42, number: "current" })).toBeUndefined();
    expect(wrongTypeArgument({ ...tool, inputSchema: undefined }, { path: 42 }, "x")).toBeUndefined();
  });
});

describe("router tools/call with wrong-typed arguments", () => {
  test("names the argument, never 'handler crashed', and writes no crash dump", async () => {
    const home = mkdtempSync(join(tmpdir(), "errmsg-home-"));
    const cwd = mkdtempSync(join(tmpdir(), "errmsg-cwd-"));
    try {
      writeFileSync(join(cwd, "a.txt"), "hi\n");
      const call = (id: number, name: string, args: unknown) =>
        JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });
      const proc = Bun.spawn(["bun", "run", join(ROOT, "servers/_router.ts")], {
        cwd,
        env: { ...process.env, HOME: home, USERPROFILE: home, ASHLR_DEBUG: "" },
        stdin: "pipe", stdout: "pipe", stderr: "ignore",
      });
      proc.stdin.write([
        call(1, "ashlr__ls", { path: 42 }),
        call(2, "ashlr__tree", { exclude: 3 }),
        call(3, "ashlr__search_replace_regex", { pattern: "a", replacement: "b", roots: [3] }),
        call(4, "ashlr__ls", { path: "." }),
        call(5, "ashlr__multi_edit", {}),
      ].join("\n") + "\n");
      await proc.stdin.end();
      const out = await new Response(proc.stdout).text();
      await proc.exited;
      const byId = new Map<number, { isError?: boolean; content: Array<{ text: string }> }>();
      for (const line of out.split("\n").filter(Boolean)) {
        const msg = JSON.parse(line) as { id: number; result: { isError?: boolean; content: Array<{ text: string }> } };
        byId.set(msg.id, msg.result);
      }
      const refusal = (id: number, tool: string, what: string, fix: string) => {
        const result = byId.get(id)!;
        const text = result.content[0]!.text;
        expect(result.isError).toBe(true);
        expect(text).toStartWith(`${tool}: ${what}\n  why: `);
        expect(text.slice(text.indexOf("\n  fix: "))).toContain(fix);
        expect(text).not.toContain("handler crashed");
        expect(text).not.toMatch(STACK_FRAME);
      };
      refusal(1, "ashlr__ls", "'path' must be a string (got number)", '"path": "42"');
      refusal(2, "ashlr__tree", "'exclude' must be an array of strings (got number)", '"exclude": ["3"]');
      refusal(3, "ashlr__search_replace_regex", "'roots' must be an array of strings (got an item of type number)", '"roots": ["3"]');
      refusal(5, "ashlr__multi_edit", "'edits' must be a non-empty array", "pass edits: [");
      // A well-typed call is untouched.
      expect(byId.get(4)!.isError).toBeFalsy();
      expect(byId.get(4)!.content[0]!.text).toContain("a.txt");
      expect(existsSync(join(home, ".ashlr", "crashes"))).toBe(false);
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(cwd, { recursive: true, force: true });
    }
  }, 60_000);
});
