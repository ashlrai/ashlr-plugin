import { expect, test } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const readVersion = (path: string): unknown =>
  JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8")).version;

test("Claude plugin version matches package version", () => {
  const packageVersion = readVersion("../package.json");
  const pluginVersion = readVersion("../.claude-plugin/plugin.json");

  expect(typeof packageVersion).toBe("string");
  expect(packageVersion).not.toBe("");
  expect(pluginVersion).toBe(packageVersion);
});

// The MCP Registry workflow publishes server.json on every release. If either
// version lags package.json, the registry rejects it ("version not found" on npm).
test("server.json versions match package version", () => {
  const packageVersion = readVersion("../package.json");
  const server = JSON.parse(readFileSync(new URL("../server.json", import.meta.url), "utf8"));

  expect(server.version).toBe(packageVersion);
  expect(server.packages.length).toBeGreaterThan(0);
  for (const pkg of server.packages) expect(pkg.version).toBe(packageVersion);
});

test("version:check reports registry drift and version:bump repairs every package", () => {
  const root = mkdtempSync(join(tmpdir(), "registry-version-"));
  try {
    for (const file of [
      "package.json", ".claude-plugin/plugin.json", ".codex-plugin/plugin.json",
      ".claude-plugin/marketplace.json", "scripts/bump-version.ts", "scripts/check-version-sync.ts", "scripts/lib/cli-errors.ts",
    ]) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      copyFileSync(new URL(`../${file}`, import.meta.url), join(root, file));
    }
    const registry = join(root, "server.json");
    const packages = [{ identifier: "first" }, { identifier: "second", version: "0.0.1" }];
    writeFileSync(registry, JSON.stringify({ version: "0.0.1", packages }));
    const check = () => Bun.spawnSync([process.execPath, "scripts/check-version-sync.ts"], { cwd: root });
    const bump = (v: string) => Bun.spawnSync([process.execPath, "scripts/bump-version.ts", v], { cwd: root });

    const before = check();
    expect(before.exitCode).toBe(1);
    for (const field of ["version", "packages[0].version", "packages[1].version"]) {
      expect(before.stderr.toString()).toContain(`server.json#${field}`);
    }
    const version = "2.0.0-rc.1";
    expect(bump(version).exitCode).toBe(0);
    expect(JSON.parse(readFileSync(registry, "utf8"))).toEqual({
      version, packages: packages.map(pkg => ({ ...pkg, version })),
    });
    expect(check().exitCode).toBe(0);

    writeFileSync(registry, JSON.stringify({ version, packages: [] }));
    expect(check().exitCode).toBe(1);
    expect(bump("2.0.0").exitCode).toBe(1);
    expect(JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version).toBe(version);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
