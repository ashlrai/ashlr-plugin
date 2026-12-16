/**
 * hooks/_stdin.ts is the one stdin reader for hook scripts. Under Bun it
 * reads with Bun.stdin.text(), which skips loading Bun's node:stream layer
 * (~20 ms CPU per hook process). These tests pin the bytes it returns and
 * keep per-hook copies of the old process.stdin loop from coming back.
 */
import { describe, expect, test } from "bun:test";
import { spawn } from "bun";
import { readdirSync, readFileSync } from "fs";
import { join, resolve } from "path";

const ROOT = resolve(__dirname, "..");
const HOOKS = join(ROOT, "hooks");
const READER = join(HOOKS, "_stdin.ts");

async function echoThroughReader(stdin: "pipe" | "ignore", input?: string): Promise<string> {
  const child = spawn({
    cmd: [
      "bun",
      "-e",
      `const { readStdinText } = await import(${JSON.stringify(READER)}); process.stdout.write(JSON.stringify(await readStdinText()));`,
    ],
    stdin,
    stdout: "pipe",
    stderr: "pipe",
  });
  if (stdin === "pipe" && child.stdin) {
    child.stdin.write(input ?? "");
    await child.stdin.end();
  }
  const out = await new Response(child.stdout).text();
  expect(await child.exited).toBe(0);
  return JSON.parse(out) as string;
}

describe("readStdinText", () => {
  test("returns the payload byte-for-byte, untrimmed, including multibyte text", async () => {
    const payload = `  {"tool_name":"Read","tool_input":{"file_path":"/tmp/naïve-文件.md"}}\n`;
    expect(await echoThroughReader("pipe", payload)).toBe(payload);
  });

  test("returns a payload larger than one pipe buffer intact", async () => {
    const payload = JSON.stringify({ tool_response: "x".repeat(300_000) });
    expect(await echoThroughReader("pipe", payload)).toBe(payload);
  });

  test("returns an empty string when stdin is closed", async () => {
    expect(await echoThroughReader("ignore")).toBe("");
  });
});

describe("hook scripts share one stdin reader", () => {
  test("no hook defines its own process.stdin readStdin loop", () => {
    const offenders = readdirSync(HOOKS)
      .filter((name) => name.endsWith(".ts") && name !== "_stdin.ts")
      .filter((name) => {
        const source = readFileSync(join(HOOKS, name), "utf8");
        return /function\s+readStdin\s*\(/.test(source) && source.includes("process.stdin");
      });
    expect(offenders).toEqual([]);
  });
});
