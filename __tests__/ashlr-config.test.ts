import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import {
  ashlrConfigPath,
  ashlrDir,
  readAshlrConfig,
  writeAshlrConfig,
} from "../servers/_ashlr-config";

const home = () => mkdtempSync(join(tmpdir(), "ashlr-config-test-"));

describe("ashlrDir / ashlrConfigPath", () => {
  test("join under the given home", () => {
    expect(ashlrDir("/h")).toBe(join("/h", ".ashlr"));
    expect(ashlrConfigPath("/h")).toBe(join("/h", ".ashlr", "config.json"));
  });
});

describe("readAshlrConfig", () => {
  test("returns {} when the file is missing", () => {
    expect(readAshlrConfig(home())).toEqual({});
  });
  test("returns {} on invalid JSON and non-object values", () => {
    const h = home();
    writeFileSync(join(h, "bad"), "x");
    writeAshlrConfig({ seed: 1 }, h); // creates .ashlr dir
    writeFileSync(ashlrConfigPath(h), "not json");
    expect(readAshlrConfig(h)).toEqual({});
    writeFileSync(ashlrConfigPath(h), "[1,2]");
    expect(readAshlrConfig(h)).toEqual({});
  });
  test("parses an object config", () => {
    const h = home();
    writeAshlrConfig({ a: 1, b: "x" }, h);
    expect(readAshlrConfig(h)).toEqual({ a: 1, b: "x" });
  });
});

describe("writeAshlrConfig", () => {
  test("merges a patch over the existing file", () => {
    const h = home();
    writeAshlrConfig({ a: 1, keep: true }, h);
    writeAshlrConfig({ a: 2, added: "y" }, h);
    expect(JSON.parse(readFileSync(ashlrConfigPath(h), "utf-8"))).toEqual({
      a: 2,
      keep: true,
      added: "y",
    });
  });
  test("writes trailing newline and never throws", () => {
    const h = home();
    writeAshlrConfig({ x: 1 }, h);
    expect(readFileSync(ashlrConfigPath(h), "utf-8").endsWith("}\n")).toBe(true);
    expect(() => writeAshlrConfig({ x: 1 }, "/proc/nonexistent-dir/")).not.toThrow();
  });
});
