/**
 * The read and edit handlers are imported on the first tool call (or warmed
 * after the MCP handshake). They must not drag in the genome modules of
 * @ashlr/core-efficiency or servers/_genome-live.ts: most projects have no
 * genome, and those modules were pure startup cost for them. Each case loads
 * the handler in a child bun with a loader tracer and lists the files it
 * evaluated.
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");

const TRACER = `
import { plugin } from "bun";
import { readFileSync } from "node:fs";
const loaded = [];
plugin({ name: "trace", setup(b) {
  b.onLoad({ filter: /\\.[cm]?[jt]s$/ }, (a) => {
    loaded.push(a.path);
    return { contents: readFileSync(a.path, "utf8"), loader: /\\.[cm]?ts$/.test(a.path) ? "ts" : "js" };
  });
} });
await import(process.argv[1]);
process.stdout.write(JSON.stringify(loaded));
`;

function closureOf(handler: string): string[] {
  const home = mkdtempSync(join(tmpdir(), "ashlr-closure-"));
  const proc = Bun.spawnSync(["bun", "-e", TRACER, join(ROOT, "servers", handler)], {
    cwd: ROOT,
    env: { ...process.env, HOME: home, ASHLR_HOME_OVERRIDE: home },
  });
  expect(proc.exitCode).toBe(0);
  return JSON.parse(proc.stdout.toString()) as string[];
}

const GENOME = /core-efficiency\/src\/genome\/|servers\/_genome-live\.ts$/;

describe("handler import closure", () => {
  for (const handler of ["read-server-handlers.ts", "edit-server-handlers.ts", "multi-edit-server-handlers.ts"]) {
    test(`${handler} does not load genome modules at import`, () => {
      const files = closureOf(handler);
      expect(files.length).toBeGreaterThan(5); // the tracer saw the handler's real imports
      expect(files.filter((f) => GENOME.test(f))).toEqual([]);
    });
  }
});
