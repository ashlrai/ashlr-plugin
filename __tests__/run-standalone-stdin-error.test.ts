/**
 * A stdin read error (EIO / ECONNRESET when the host dies or a Windows pipe
 * is torn down) must shut runStandalone down the same way EOF does. The MCP
 * SDK transport it replaced listened for 'error'; without a listener the
 * event is unhandled and the server crashes with a stack trace.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
const home = mkdtempSync(join(tmpdir(), "run-standalone-stdin-error-"));
let stubDir: string;

beforeAll(() => {
  stubDir = mkdtempSync(join(import.meta.dir, ".stub-"));
  writeFileSync(
    join(stubDir, "srv.ts"),
    [
      `import { runStandalone } from ${JSON.stringify(resolve(root, "servers/_tool-base.ts"))};`,
      `await runStandalone("stub", "1");`,
      `setTimeout(() => process.stdin.emit("error", Object.assign(new Error("read EIO"), { code: "EIO" })), 50);`,
      "",
    ].join("\n"),
  );
});
afterAll(() => {
  rmSync(stubDir, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

describe("runStandalone stdin errors", () => {
  test("a stdin read error exits cleanly instead of crashing", async () => {
    const proc = Bun.spawn([process.execPath, join(stubDir, "srv.ts")], {
      cwd: root,
      env: { PATH: process.env.PATH ?? "", HOME: home, USERPROFILE: home },
      // Keep stdin open so only the injected error can end the server.
      stdin: "pipe", stdout: "pipe", stderr: "pipe",
    });
    // A hang is caught by the per-test timeout below; kill in finally so it
    // never outlives the test.
    try {
      const [code, stderr] = await Promise.all([proc.exited, new Response(proc.stderr).text()]);
      expect(stderr).not.toContain("read EIO");
      expect(code).toBe(0);
    } finally {
      proc.kill("SIGKILL");
    }
  }, 20_000);
});
