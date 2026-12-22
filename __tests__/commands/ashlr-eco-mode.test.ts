/**
 * Verifies ashlr-eco-mode.md content and on/off/status modes.
 */

import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "fs";
import { readFile } from "fs/promises";
import { join, dirname } from "path";
import { fileURLToPath } from "url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const commandsDir = join(__dirname, "../../commands");

async function readCommand(name: string): Promise<string> {
  return readFile(join(commandsDir, `${name}.md`), "utf8");
}

describe("ashlr-eco-mode.md: file existence", () => {
  test("file exists and is non-empty", async () => {
    const content = await readCommand("ashlr-eco-mode");
    expect(content.length).toBeGreaterThan(0);
  });

  test("has YAML frontmatter with name field", async () => {
    const content = await readCommand("ashlr-eco-mode");
    expect(content).toContain("name: ashlr-eco-mode");
  });
});

describe("ashlr-eco-mode.md: usage modes", () => {
  test("documents on mode", async () => {
    const content = await readCommand("ashlr-eco-mode");
    expect(content).toContain("on");
  });

  test("documents off mode", async () => {
    const content = await readCommand("ashlr-eco-mode");
    expect(content).toContain("off");
  });

  test("documents status mode", async () => {
    const content = await readCommand("ashlr-eco-mode");
    expect(content).toContain("status");
  });
});

describe("ashlr-eco-mode.md: env var", () => {
  test("documents ASHLR_ECO env var", async () => {
    const content = await readCommand("ashlr-eco-mode");
    expect(content).toContain("ASHLR_ECO");
  });

  test("documents ASHLR_ECO=1 value", async () => {
    const content = await readCommand("ashlr-eco-mode");
    expect(content).toContain("ASHLR_ECO=1");
  });
});

describe("ashlr-eco-mode.md: eco behaviors", () => {
  test("documents smart Task routing behavior", async () => {
    const content = await readCommand("ashlr-eco-mode");
    expect(content).toMatch(/Task.*routing|route.*Task|ashlr:ashlr:explore/i);
  });

  test("references pretooluse-eco-router hook", async () => {
    const content = await readCommand("ashlr-eco-mode");
    expect(content).toContain("pretooluse-eco-router");
  });

  test("documents the brief default and its hook", async () => {
    const content = await readCommand("ashlr-eco-mode");
    expect(content).toContain("sessionstart-brief");
    expect(content).toContain("standard");
  });

  // Every ASHLR_ECO reader has to be documented, and nothing else may be
  // promised. The file once listed auto-compact, forced genome grep, a lower
  // summarization threshold, image stripping and a status-line badge; no code
  // ever read ASHLR_ECO for any of them.
  test("documents exactly the hooks that read ASHLR_ECO", async () => {
    const content = await readCommand("ashlr-eco-mode");
    const root = join(__dirname, "../..");
    const readers: string[] = [];
    for (const dir of ["hooks", "servers", "scripts"]) {
      for (const name of readdirSync(join(root, dir))) {
        if (!/\.(ts|mjs)$/.test(name) || name.endsWith(".test.ts")) continue;
        const source = readFileSync(join(root, dir, name), "utf8");
        if (/process\.env(\.ASHLR_ECO\b|\[["']ASHLR_ECO["']\])/.test(source)) readers.push(`${dir}/${name}`);
      }
    }
    expect(readers.sort()).toEqual(["hooks/pretooluse-eco-router.ts", "hooks/sessionstart-brief.ts"]);
    for (const reader of readers) expect(content).toContain(reader);
    expect(content).not.toContain("12288");
    expect(content).not.toMatch(/Auto-compact every|Force genome grep|Suppress image|`eco` badge/i);
  });
});

describe("ashlr-eco-mode.md: activation", () => {
  // Hooks inherit Claude Code's environment. An `export` in a Bash tool call
  // dies with that shell, so the steps must write the settings.json env block.
  test("on/off steps edit the settings.json env block, not a Bash export", async () => {
    const content = await readCommand("ashlr-eco-mode");
    const steps = content.split("## Steps")[1];
    expect(steps).toContain("~/.claude/settings.json");
    expect(steps).toContain("env.ASHLR_ECO");
    expect(steps).not.toMatch(/^\s*(export|unset) ASHLR_ECO/m);
    expect(steps).toContain("next Claude Code session");
  });
});

describe("ashlr-eco-mode.md: question-word routing", () => {
  test("documents question-shaped prompt routing", async () => {
    const content = await readCommand("ashlr-eco-mode");
    expect(content).toMatch(/what|where|how|explain|why/i);
  });
});
