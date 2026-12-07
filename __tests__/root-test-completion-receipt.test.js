import { createHash } from "node:crypto";
import { expect, test } from "bun:test";
import { completionReceipt } from "../scripts/release-ci-gate.mjs";
import { emitRootTestCompletion, finishStdoutWrite } from "../scripts/root-test-completion.ts";

const digest = value => createHash("sha256").update(value).digest("hex");
const inventory = { files: 1, inventorySha256: digest("__tests__/only.test.ts\n") };

function receipt(platform) {
  return {
    schema: "ashlr.root-test-completion.v1", ...inventory, platform,
    tests: 2, assertions: 2, skipped: 0, failures: 0, errors: 0, bunVersion: "1.4.4",
    reportSha256: "d".repeat(64),
  };
}

test("completion receipt starts on its own line after child output with no trailing newline", async () => {
  const child = "(pass) POSIX process collection";
  expect(child.endsWith("\n")).toBe(false);
  const data = receipt("linux");
  const glued = `${child}ROOT_TEST_COMPLETION ${JSON.stringify(data)}\n`;
  expect(() => completionReceipt(glued, inventory, "linux")).toThrow("missing-or-duplicate-parent-completion-receipt");

  let log = "";
  let release;
  const pending = (async () => {
    await finishStdoutWrite((chunk, callback) => {
      if (chunk === child) {
        release = error => {
          log += chunk;
          callback(error);
        };
        return;
      }
      log += chunk;
      callback();
    }, child);
    await emitRootTestCompletion((chunk, callback) => {
      log += chunk;
      callback();
    }, data);
  })();
  if (!release) throw new Error("child write did not start");
  expect(log).not.toContain("ROOT_TEST_COMPLETION");
  release(undefined);
  await pending;
  expect(completionReceipt(log, inventory, "linux")).toEqual(data);
});
