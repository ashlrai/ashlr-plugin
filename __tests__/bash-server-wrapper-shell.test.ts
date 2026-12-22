/**
 * The lost-exit trailer wrapper runs on every ashlr__bash call, so its
 * interpreter is a per-call cost. This pins the choice and checks the trailer
 * still reports real exit codes through it.
 */
import { describe, expect, test } from "bun:test";
import { existsSync } from "fs";
import { ashlrBash, TRAILER_WRAPPER_SHELL } from "../servers/bash-server";

describe("bash trailer wrapper shell", () => {
  test("is an existing POSIX shell, /bin/bash on macOS", () => {
    expect(existsSync(TRAILER_WRAPPER_SHELL)).toBe(true);
    if (process.platform === "darwin") expect(TRAILER_WRAPPER_SHELL).toBe("/bin/bash");
    else expect(TRAILER_WRAPPER_SHELL).toBe("/bin/sh");
  });

  test.skipIf(process.platform === "win32")("reports exit codes and keeps the trailer out of stderr", async () => {
    const out = await ashlrBash({ command: "echo out; echo err >&2; exit 3" });
    expect(out).toContain("out");
    expect(out).toContain("exit 3");
    expect(out).toContain("err");
    expect(out).not.toContain("__ASHLR_BASH_RAW");
  });
});
