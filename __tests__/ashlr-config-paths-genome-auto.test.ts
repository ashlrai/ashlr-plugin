/**
 * Contracts for the parts of _ashlr-config not covered by ashlr-config.test.ts:
 * where the per-user state files live, and the genome auto-pipeline gate that
 * honors both its env and config switches.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import {
  ashlrConfigPath,
  ashlrDir,
  ashlrSettingsPath,
  briefConfigPath,
  claudeSettingsPath,
  genomeAutoEnabled,
  proTokenPath,
} from "../servers/_ashlr-config";

let home: string;
let savedAuto: string | undefined;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "ashlr-config-gate-"));
  savedAuto = process.env.ASHLR_GENOME_AUTO;
  delete process.env.ASHLR_GENOME_AUTO;
});
afterEach(() => {
  if (savedAuto === undefined) delete process.env.ASHLR_GENOME_AUTO;
  else process.env.ASHLR_GENOME_AUTO = savedAuto;
  rmSync(home, { recursive: true, force: true });
});

function seed(raw: string): void {
  mkdirSync(ashlrDir(home), { recursive: true });
  writeFileSync(ashlrConfigPath(home), raw);
}

test("state files live where users and docs expect them", () => {
  expect(ashlrSettingsPath(home)).toBe(join(home, ".ashlr", "settings.json"));
  expect(briefConfigPath(home)).toBe(join(home, ".ashlr", "brief.json"));
  expect(proTokenPath(home)).toBe(join(home, ".ashlr", "pro-token"));
  expect(claudeSettingsPath(home)).toBe(join(home, ".claude", "settings.json"));
});

test("genomeAutoEnabled is on by default", () => {
  expect(genomeAutoEnabled(home)).toBe(true);
});

test("ASHLR_GENOME_AUTO=0 turns it off; other values do not", () => {
  process.env.ASHLR_GENOME_AUTO = "0";
  expect(genomeAutoEnabled(home)).toBe(false);
  process.env.ASHLR_GENOME_AUTO = "1";
  expect(genomeAutoEnabled(home)).toBe(true);
});

test("only an explicit boolean genomeAuto:false in config turns it off", () => {
  seed('{"genomeAuto":false}');
  expect(genomeAutoEnabled(home)).toBe(false);
  seed('{"genomeAuto":"false"}');
  expect(genomeAutoEnabled(home)).toBe(true);
  seed('{"genomeAuto":true}');
  expect(genomeAutoEnabled(home)).toBe(true);
  seed("{corrupt");
  expect(genomeAutoEnabled(home)).toBe(true);
});
