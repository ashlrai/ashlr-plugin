/**
 * Library code that used to throw a bare Error, which the CLI rendered as
 * "unexpected error ... this is a bug". Each of these is something a user can
 * cause and fix: a bad --repo, a damaged plugin file, an unset HOME, a
 * truncated team key. They now say what happened, why, and the command to run.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { formatError } from "../scripts/lib/cli-errors.ts";
import { buildPluginManifest } from "../scripts/lib/plugin-manifest.ts";
import { userHome } from "../scripts/lib/user-home.ts";
import { runBenchmark } from "../scripts/run-benchmark.ts";
import { loadKey } from "../servers/_genome-crypto.ts";

async function caught(fn: () => unknown): Promise<string> {
  try {
    await fn();
  } catch (err) {
    return formatError(err, false);
  }
  throw new Error("expected the call to throw");
}

function expectActionable(text: string): void {
  expect(text).toContain("  why: ");
  expect(text).toContain("  fix: ");
  expect(text).not.toContain("unexpected error");
  expect(text).not.toMatch(/\n\s+at \S+/);
}

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ashlr-errmsg-lib-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("errmsg: library throws are actionable", () => {
  test("benchmark --repo that does not exist names the folder and how to check it", async () => {
    const missing = join(dir, "nope");
    const text = await caught(() => runBenchmark({ repo: missing, out: join(dir, "out.json"), dryRun: true }));
    expect(text).toContain(`Repo path does not exist: ${missing}`);
    expect(text).toContain(`ls -ld "${missing}"`);
    expectActionable(text);
  });

  test("benchmark --repo that is not a git checkout gives the git command to run", async () => {
    const text = await caught(() => runBenchmark({ repo: dir, out: join(dir, "out.json"), dryRun: true }));
    expect(text).toContain("git ls-files failed");
    expect(text).toContain(`git -C "${dir}" status`);
    expectActionable(text);
  });

  test("manifest with bad instruction front matter names the file and the reinstall command", async () => {
    mkdirSync(join(dir, ".claude-plugin"), { recursive: true });
    mkdirSync(join(dir, "commands"));
    mkdirSync(join(dir, "skills"));
    writeFileSync(join(dir, ".claude-plugin/plugin.json"), JSON.stringify({ name: "x", version: "1.0.0" }));
    writeFileSync(join(dir, "commands/broken.md"), "---\nname: wrong\ndescription: d\n---\n");
    const text = await caught(() => buildPluginManifest(dir));
    expect(text).toContain("Invalid instruction metadata: commands/broken.md");
    expect(text).toContain("npm install -g ashlr-plugin@latest");
    expectActionable(text);
  });

  test("manifest with a plugin.json missing its version says which fields it needs", async () => {
    mkdirSync(join(dir, ".claude-plugin"), { recursive: true });
    writeFileSync(join(dir, ".claude-plugin/plugin.json"), JSON.stringify({ name: "x" }));
    const text = await caught(() => buildPluginManifest(dir));
    expect(text).toContain("Invalid plugin name or version");
    expect(text).toContain("`name` and `version`");
    expect(text).toContain("npm install -g ashlr-plugin@latest");
    expectActionable(text);
  });

  test("an unresolvable home directory says which variable to set", async () => {
    const text = await caught(() => userHome({ HOME: "~" }, "linux"));
    expect(text).toContain("Could not resolve the user home directory");
    expect(text).toContain("export HOME=");
    expectActionable(text);
  });

  test("a truncated team key says how to replace it", async () => {
    const prev = process.env.HOME;
    process.env.HOME = dir;
    try {
      mkdirSync(join(dir, ".ashlr", "team-keys"), { recursive: true });
      const keyPath = join(dir, ".ashlr", "team-keys", "g1.key");
      writeFileSync(keyPath, Buffer.alloc(5));
      const text = await caught(() => loadKey("g1"));
      expect(text).toContain("has wrong length (5 bytes, expected 32)");
      expect(text).toContain(`mv "${keyPath}" "${keyPath}.bad"`);
      expect(text).toContain("/ashlr-genome-keygen --force");
      expectActionable(text);
    } finally {
      if (prev === undefined) delete process.env.HOME;
      else process.env.HOME = prev;
    }
  });
});
