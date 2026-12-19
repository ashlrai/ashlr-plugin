import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// `bun-version: latest` makes setup-bun query GitHub for the newest release on
// every job. That lookup failed twice in a row on main run 42568245722 and
// failed the whole gate before any repo code ran. Keep the version pinned.
describe("ci.yml bun pin", () => {
  const yml = readFileSync(join(import.meta.dir, "..", ".github", "workflows", "ci.yml"), "utf8");
  const versions = [...yml.matchAll(/bun-version:\s*(\S+)/g)].map((m) => m[1]);

  test("every setup-bun step is present", () => {
    expect(versions.length).toBeGreaterThan(0);
  });

  test("no setup-bun step floats on latest", () => {
    for (const v of versions) expect(v).toMatch(/^\d+\.\d+\.\d+$/);
  });
});

test("the root lockfile uses the format supported by the guardian's Bun 1.1.42", () => {
  const lockfile = readFileSync(join(import.meta.dir, "..", "bun.lock"), "utf8");
  expect(lockfile.match(/"lockfileVersion"\s*:\s*(\d+)\s*[,}]/)?.[1]).toBe("0");
});

// The release job re-runs the root suite before publishing. On `latest` it ran
// Bun 1.5.0 while the qualifying ci.yml run used the pinned Bun, and refused
// v1.38.20 on a test that passed under the qualified version. Releases must test
// with exactly the Bun that qualified them.
describe("release.yml bun pin", () => {
  const root = join(import.meta.dir, "..", ".github", "workflows");
  const ci = readFileSync(join(root, "ci.yml"), "utf8");
  const release = readFileSync(join(root, "release.yml"), "utf8");
  const pinned = new Set([...ci.matchAll(/bun-version:\s*(\S+)/g)].map((m) => m[1]));
  const versions = [...release.matchAll(/bun-version:\s*(\S+)/g)].map((m) => m[1]);

  test("ci.yml pins one Bun version", () => {
    expect(pinned.size).toBe(1);
  });

  test("every release setup-bun step uses the version ci.yml qualifies", () => {
    expect(versions.length).toBeGreaterThan(0);
    for (const v of versions) expect(v).toBe([...pinned][0]);
  });
});
