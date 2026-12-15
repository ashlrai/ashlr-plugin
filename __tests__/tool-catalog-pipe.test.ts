/**
 * servers/_tool-catalog.json: the experimental pipe tool entry.
 *
 * Offline assertions only: the catalog entry must keep its experimental
 * status and name the opt-in setting that gates registration, and the
 * handler module it points at must gate on that same variable.
 */

import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import catalog from "../servers/_tool-catalog.json" with { type: "json" };

const root = join(import.meta.dir, "..");
const pipe = catalog.find((tool) => tool.name === "ashlr__pipe");

describe("servers/_tool-catalog.json ashlr__pipe", () => {
  test("has exactly one entry with an experimental, default-off description", () => {
    expect(catalog.filter((tool) => tool.name === "ashlr__pipe")).toHaveLength(1);
    expect(pipe).toBeDefined();
    expect(pipe!.description).toMatch(/^\[EXPERIMENTAL\]/);
    expect(pipe!.description).toMatch(/\bexperimental\b/i);
    expect(pipe!.description).toMatch(/\boff by default\b/i);
  });

  test("names the opt-in setting that enables the tool", () => {
    expect(pipe!.enableEnv).toBe("ASHLR_PIPE_ENABLE");
    expect(pipe!.description).toContain(`${pipe!.enableEnv}=1`);
  });

  test("module points at the pipe handler, which gates on the same variable", () => {
    expect(pipe!.module).toBe("./pipe-server-handlers");
    const handlerPath = join(root, "servers", `${pipe!.module!.slice(2)}.ts`);
    expect(existsSync(handlerPath)).toBe(true);
    const source = readFileSync(handlerPath, "utf8");
    expect(source).toContain(`process.env.${pipe!.enableEnv} === "1"`);
  });

  test("input schema requires the expression the tool executes", () => {
    expect(pipe!.inputSchema.required).toContain("expr");
  });
});
