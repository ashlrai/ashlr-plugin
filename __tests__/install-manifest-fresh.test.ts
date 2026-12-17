import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { buildInstallManifest } from "../scripts/lib/install-manifest.ts";

// `ashlr-plugin doctor` fails every install when this inventory lags the shipped
// skills, commands and hooks. Run `bun run doctor:sync` after editing them.
test("committed install manifest matches shipped skills, commands and hooks", () => {
  const root = resolve(import.meta.dir, "..");
  const committed = JSON.parse(readFileSync(resolve(root, ".claude-plugin/install-manifest.json"), "utf8"));
  expect(committed).toEqual(buildInstallManifest(root));
});
