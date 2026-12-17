import { describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const RESOLVE = join(import.meta.dir, "../scripts/bun-resolve.mjs");
// Absolute path: the probe runs with a PATH that deliberately lacks node.
const NODE = Bun.which("node") ?? "node";
const posix = process.platform === "win32" ? test.skip : test;

/** Run hasBun() in a fresh node with PATH set to `path`; returns what it printed. */
function probe(path: string): string {
  const r = spawnSync(
    NODE,
    ["--input-type=module", "-e", `import { hasBun } from ${JSON.stringify(RESOLVE)}; console.log(hasBun());`],
    { encoding: "utf8", env: { PATH: path, HOME: mkdtempSync(join(tmpdir(), "ashlr-hasbun-home-")) } },
  );
  return r.stdout.trim();
}

describe("hasBun", () => {
  posix("finds an executable bun without running it", () => {
    const dir = mkdtempSync(join(tmpdir(), "ashlr-hasbun-"));
    const ran = join(dir, "ran");
    writeFileSync(join(dir, "bun"), `#!/bin/sh\ntouch "${ran}"\nexit 0\n`);
    chmodSync(join(dir, "bun"), 0o755);
    expect(probe(`${dir}:/usr/bin:/bin`)).toBe("true");
    // The old probe ran `bun --version`, which would have created this file.
    expect(existsSync(ran)).toBe(false);
  });

  posix("is false when no bun is on PATH", () => {
    expect(probe(mkdtempSync(join(tmpdir(), "ashlr-hasbun-empty-")))).toBe("false");
  });
});
