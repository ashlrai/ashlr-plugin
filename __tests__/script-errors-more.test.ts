/**
 * More script errors in the what / why / fix shape, with no stack by default:
 * genome-key, the ONNX model installer, and the plugin-root lookup shared by
 * doctor and selftest. (`script-errors.test.ts` covers the earlier set.)
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join, resolve } from "path";

import { formatCliError, pluginRootNotFound, REINSTALL_FIX } from "../scripts/lib/cli-errors.ts";
import { downloadFailureError } from "../scripts/install-onnx-model.ts";

const ROOT = resolve(import.meta.dir, "..");
const STACK_FRAME = /\n\s+at .*:\d+:\d+\)?/;

async function genomeKey(args: string[], env: Record<string, string> = {}, preload?: string) {
  const home = mkdtempSync(join(tmpdir(), "ashlr-genome-key-err-"));
  try {
    const fixture = join(home, "fixture.ts");
    if (preload) writeFileSync(fixture, preload);
    const options = preload ? ["--preload", fixture] : [];
    const proc = Bun.spawn([process.execPath, "run", ...options, join(ROOT, "scripts", "genome-key.ts"), ...args], {
      cwd: ROOT,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      env: { PATH: process.env.PATH ?? "", NO_COLOR: "1", HOME: home, USERPROFILE: home, ...env },
    });
    const [stdout, stderr, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    return { code, stdout, stderr };
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

function expectActionable(stderr: string, what: string, fix: string) {
  expect(stderr).toStartWith(`ashlr genome-key: ${what}`);
  expect(stderr).toContain("\n  why: ");
  expect(stderr.slice(stderr.indexOf("\n  fix: "))).toContain(fix);
  expect(stderr).not.toMatch(STACK_FRAME);
}

describe("genome-key", () => {
  test("invalid genome id", async () => {
    const r = await genomeKey(["export", "../evil"]);
    expect(r.code).toBe(1);
    expectActionable(r.stderr, 'invalid genome id "../evil"', "bun run scripts/genome-key.ts export <genome-id>");
  });

  test("unknown command suggests the nearest one", async () => {
    const r = await genomeKey(["exprot", "team-a"]);
    expect(r.code).toBe(1);
    expectActionable(r.stderr, 'unknown command "exprot"', "bun run scripts/genome-key.ts export team-a");
  });

  test("export with no saved key says how to get one", async () => {
    const r = await genomeKey(["export", "team-a"]);
    expect(r.code).toBe(1);
    expectActionable(r.stderr, "no team key for genome team-a", "bun run scripts/genome-key.ts import team-a");
  });

  test("rotate without a token says to sign in", async () => {
    const r = await genomeKey(["rotate", "team-a"], { ASHLR_PRO_TOKEN: "" });
    expect(r.code).toBe(1);
    expectActionable(r.stderr, "ASHLR_PRO_TOKEN is not set", "/ashlr-upgrade");
  });

  test("rotate reports the HTTP status without reading the remote error body", async () => {
    const fixture = `
      import { mock } from "bun:test";
      const path = ${JSON.stringify(join(ROOT, "servers/_genome-crypto.ts"))};
      const crypto = { ...await import(path) };
      mock.module(path, () => ({ ...crypto, loadKey: async () => Buffer.alloc(0) }));
      globalThis.fetch = async () => ({
        ok: false, status: 403,
        text() { throw new Error("unexpected body read"); }
      });
    `;
    const r = await genomeKey(["rotate", "team-a"], { ASHLR_PRO_TOKEN: "fixture" }, fixture);
    expect(r.code).toBe(1);
    expectActionable(r.stderr, "pull failed: HTTP 403", "/ashlr-upgrade");
  });
});

describe("install-onnx-model download failures", () => {
  test("a network failure names the file and the rerun command", () => {
    const err = downloadFailureError([{ file: "onnx/encoder_model.onnx", reason: "Unable to connect" }], 5);
    const text = formatCliError(err.parts, "ashlr install-onnx-model");
    expect(text).toStartWith("ashlr install-onnx-model: 1 of 5 model files failed to download\n");
    expect(text).toContain("onnx/encoder_model.onnx: Unable to connect");
    expect(text).toContain("fix: check that https://huggingface.co opens");
    expect(text).toContain("bun run install-onnx-model");
  });

  test("a 404 means the script is out of date, so the fix is to update", () => {
    const err = downloadFailureError([{ file: "config.json", reason: "HTTP 404 Not Found for https://x" }], 5);
    expect(err.parts.why).toContain("HTTP 404");
    expect(err.parts.fix).toBe(REINSTALL_FIX);
  });
});

describe("plugin root not found (doctor, selftest)", () => {
  test("says what to set and how to reinstall", () => {
    const text = formatCliError(pluginRootNotFound().parts, "ashlr doctor");
    expect(text).toStartWith("ashlr doctor: could not locate the ashlr plugin folder\n");
    expect(text).toContain("CLAUDE_PLUGIN_ROOT");
    expect(text).toContain(REINSTALL_FIX);
  });
});
