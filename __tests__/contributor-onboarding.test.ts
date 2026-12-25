import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const read = (path: string) => readFileSync(join(root, path), "utf8");

describe("community front door", () => {
  test("the public community links point to Ashlr Engineering Lab", () => {
    const invite = "https://discord.gg/rtBcPuDJxG";
    const readme = read("README.md");
    expect(readme).not.toContain("TODO(discord)");
    expect(readme).toContain("https://github.com/ashlrai/spool");
    expect(readme).toContain("https://spoolsf.com");
    expect(readme.split(invite)).toHaveLength(3); // Header badge and Join the mission.
    for (const path of ["README.md", "CONTRIBUTING.md", "SUPPORT.md"]) {
      const text = read(path);
      expect(text).toContain(invite);
      expect(text).toContain("Ashlr Engineering Lab");
      expect(text).not.toContain("https://discord.gg/jBQrSU6XeD");
      expect(text).not.toMatch(/The(?: |%20)Dev(?: |%20)Shack/);
    }
  });

  test("the code of conduct is Contributor Covenant 2.1 and names a real contact", () => {
    const text = read("CODE_OF_CONDUCT.md");
    expect(text).toContain("Contributor Covenant");
    expect(text).toContain("version 2.1");
    expect(text).toContain("SECURITY.md");
    expect(text).toContain("https://github.com/ashlrai/ashlr-plugin/issues");
    expect(text).not.toContain("INSERT CONTACT METHOD");
    expect(text).not.toMatch(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
  });
});

describe("one-command setup", () => {
  test("node setup is the shared implementation", () => {
    const setup = read("scripts/setup.mjs");
    expect(setup).toContain('run(["install", "--frozen-lockfile", "--ignore-scripts"])');
    expect(setup).toContain('run(["run", "smoke:tools"])');
    expect(setup).toContain("shell: false");
    expect(setup).toContain('"win32"');
    expect(setup).not.toMatch(/\bread\b/);
    expect(read("scripts/setup.sh")).toContain("exec node scripts/setup.mjs");
    expect(read("scripts/setup.ps1")).toContain("setup.mjs");
    expect(read("CONTRIBUTING.md")).toContain("node scripts/setup.mjs");
    expect(read("CONTRIBUTING.md")).toContain("on macOS, Linux, or Windows");
    expect(read("README.md")).toContain("npm install -g ashlr-plugin");
    expect(read("README.md")).toContain("works on macOS, Linux, and Windows");
    expect(read("AGENTS.md")).toContain("node scripts/setup.mjs");
    expect(read(".devcontainer/devcontainer.json")).toContain("bash scripts/setup.sh");
  });

  test("setup.mjs succeeds twice, including when the source has CRLF", () => {
    const run = () => Bun.spawnSync(["node", "scripts/setup.mjs"], { cwd: root, stdout: "pipe", stderr: "pipe" });
    const first = run();
    const second = run();
    expect(first.exitCode, first.stderr.toString()).toBe(0);
    expect(second.exitCode, second.stderr.toString()).toBe(0);
    expect(first.stdout.toString()).toContain("ashlr smoke:");
    expect(first.stdout.toString()).toContain("MCP tools registered");
    expect(second.stdout.toString()).toContain("MCP tools registered");

    const dir = mkdtempSync(join(tmpdir(), "ashlr-setup-crlf-"));
    try {
      const crlfPath = join(dir, "setup.mjs");
      writeFileSync(crlfPath, read("scripts/setup.mjs").replace(/\n/g, "\r\n"));
      const check = Bun.spawnSync(["node", "--check", crlfPath], { stdout: "pipe", stderr: "pipe" });
      expect(check.exitCode, check.stderr.toString()).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("install smoke patch", () => {
  test("the hosted workflow is a patch, not a file under .github", () => {
    expect(existsSync(join(root, ".github/workflows/install-smoke.yml"))).toBe(false);
    const patch = read("docs/handoff/install-smoke.patch");
    expect(patch).toContain("macos-latest");
    expect(patch).toContain("windows-latest");
    expect(patch).toContain("ashlr-plugin --version");
    expect(patch).toContain("types: [published]");
    const check = spawnSync("git", ["apply", "--check", "docs/handoff/install-smoke.patch"], {
      cwd: root,
      encoding: "utf8",
    });
    expect(check.status, check.stderr).toBe(0);
    expect(existsSync(join(root, ".github/workflows/install-smoke.yml"))).toBe(false);
  });
});

describe("onnxruntime-node is not a default install", () => {
  test("package.json does not depend on onnxruntime-node", () => {
    const pkg = JSON.parse(read("package.json")) as {
      dependencies?: Record<string, string>;
      optionalDependencies?: Record<string, string>;
    };
    expect(pkg.dependencies?.["onnxruntime-node"]).toBeUndefined();
    expect(pkg.optionalDependencies?.["onnxruntime-node"]).toBeUndefined();
  });

  test("the ONNX docs name the npm 11 allowScripts entry", () => {
    const docs = read("docs/llm-providers.md");
    expect(docs).toContain('"allowScripts"');
    expect(docs).toContain('"onnxruntime-node": true');
    expect(docs).toContain("npm install -g onnxruntime-node --allow-scripts=onnxruntime-node");
    expect(read("AGENTS.md")).toContain('"allowScripts": { "onnxruntime-node": true }');
  });
});
