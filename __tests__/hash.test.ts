import { describe, expect, test } from "bun:test";
import { sha256Hex } from "../servers/_hash";

describe("sha256Hex", () => {
  test("matches the known digest of 'abc'", () => {
    expect(sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
  test("is lowercase 64-char hex and accepts bytes", () => {
    expect(sha256Hex("")).toMatch(/^[0-9a-f]{64}$/);
    expect(sha256Hex(new TextEncoder().encode("abc"))).toBe(sha256Hex("abc"));
  });
});
