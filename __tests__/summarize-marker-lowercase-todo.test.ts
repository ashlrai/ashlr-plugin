import { expect, test } from "bun:test";
import { PROMPTS } from "../servers/_summarize";

test("read prompt lists uppercase TODO, not lowercase todo, as a marker", () => {
  const clause = PROMPTS.read.match(/every ([A-Z|\-]+) marker;/);
  expect(clause).not.toBeNull();
  const markers = clause![1]!.split("|");

  expect(markers).toContain("TODO");
  expect(markers).not.toContain("todo");
  const markerPattern = new RegExp(`\\b(?:${markers.join("|")})\\b`);
  expect(markerPattern.test("// TODO: finish this")).toBe(true);
  expect(markerPattern.test("// todo: finish this")).toBe(false);
});
