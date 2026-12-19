/** validateIdentifier: the gate that stops a rename from bricking a file. */
import { describe, expect, test } from "bun:test";
import { validateIdentifier } from "../servers/_ast-refactor/_shared";

describe("validateIdentifier", () => {
  test.each(["foo", "_x", "$el", "camelCase", "a1", "café", "π", "日本語", "a‍b"])(
    "accepts %p",
    (name) => expect(validateIdentifier(name)).toBeNull(),
  );

  test("rejects empty", () => {
    expect(validateIdentifier("")).toMatch(/empty/);
  });

  test.each(["1a", "a-b", "a b", "a.b", "foo()", "😀", "‍a"])(
    "rejects non-identifier %p",
    (name) => expect(validateIdentifier(name)).toMatch(/not a valid JS identifier/),
  );

  test.each(["class", "const", "new", "await", "static", "null", "true"])(
    "rejects reserved word %p",
    (name) => expect(validateIdentifier(name)).toMatch(/reserved word/),
  );

  test("near-miss of a reserved word is fine", () => {
    expect(validateIdentifier("classes")).toBeNull();
    expect(validateIdentifier("Class")).toBeNull();
  });
});
