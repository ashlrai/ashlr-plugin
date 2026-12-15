import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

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
