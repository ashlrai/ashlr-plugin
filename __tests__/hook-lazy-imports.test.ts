/**
 * Hooks run once per tool call, so module load time is paid on the hot path.
 * These hooks keep rarely-used dependencies out of their static import graph;
 * this guards against someone hoisting them back to the top of the file.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const HOOKS = join(import.meta.dir, "..", "hooks");
const staticImports = (file: string): string[] =>
  [...readFileSync(join(HOOKS, file), "utf8").matchAll(/^import [^;]*?from "([^"]+)";/gms)].map((m) => m[1]!);

describe("hook cold-start imports", () => {
  test("policy-enforce loads minimatch and hook-errors only when needed", () => {
    const imports = staticImports("policy-enforce.ts");
    expect(imports).not.toContain("minimatch");
    expect(imports).not.toContain("./_hook-errors");
  });

  test("posttooluse-stale-result loads the tuner and telemetry only when needed", () => {
    const imports = staticImports("posttooluse-stale-result.ts");
    expect(imports).not.toContain("../servers/_tuner");
    expect(imports).not.toContain("../servers/_telemetry");
  });
});
