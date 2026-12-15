import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const readme = readFileSync(join(root, "README.md"), "utf8");
const section = (name: string) => {
  const match = readme.match(new RegExp(`^## ${name}\\n([\\s\\S]*?)(?=^## |(?![\\s\\S]))`, "m"));
  expect(match).not.toBeNull();
  return match![1];
};

describe("README status line and command samples", () => {
  test("quickstart CLI commands return the documented tool list and fresh ledger", () => {
    const home = mkdtempSync(join(tmpdir(), "ashlr-readme-"));
    const start = section("Get started");
    try {
      const run = (command: string) => {
        expect(start).toContain(`\`ashlr-plugin ${command}\``);
        const result = spawnSync(process.execPath, [
          join(root, "scripts/ashlr-plugin.mjs"), ...command.split(" "),
        ], {
          cwd: home,
          env: { ...process.env, HOME: home, USERPROFILE: home },
          encoding: "utf8",
          timeout: 10_000,
        });
        expect(result.status, command).toBe(0);
        return JSON.parse(result.stdout);
      };

      const list = run("tools --json");
      expect(list.schema).toBe("ashlr-plugin.tools.v1");
      expect(list.count).toBe(list.tools.length);
      expect(list.tools.map((tool: { name: string }) => tool.name)).toEqual(
        expect.arrayContaining(["ashlr__read", "ashlr__grep"]),
      );
      const stats = run("stats --json");
      expect(stats.schema).toBe("ashlr-plugin.stats.v1");
      expect(stats.lifetime.calls).toBe(0);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  }, 25_000);

  test("explains every status line field", () => {
    const status = section("Status-line");
    const table = status.split("| Field | Meaning |")[1]?.split("\n\n")[0] ?? "";
    const fields = ["`ashlr`", "Heartbeat and `7d` sparkline", "`ctx:", "`session ", "`≈$", "`lifetime ", "streak`", "machines`", "`brief:", "`last:", "`tip:"];
    for (const field of fields) {
      const row = table.split("\n").find((line) => line.includes(field));
      expect(row).toBeDefined();
      expect(row!.split("|")[2].trim().length).toBeGreaterThan(20);
    }
  });

  test("every command in the Commands table has a nonempty output sample", () => {
    const commands = section("Commands");
    const table = commands.split("| Task | Terminal | Claude Code |")[1]?.split("\n\n")[0] ?? "";
    const rows = table.split("\n").filter((line) => /^\|[^-]/.test(line));
    expect(rows.length).toBeGreaterThan(0);
    const listed = new Set<string>();
    for (const row of rows) {
      const matches = [...row.matchAll(/`(ashlr-plugin [^`]+|\/ashlr-[\w-]+)`/g)];
      expect(matches.length).toBeGreaterThan(0);
      for (const match of matches) listed.add(match[1]);
    }
    expect(listed.size).toBeGreaterThan(0);
    const examples = readFileSync(join(root, "docs/command-examples.md"), "utf8");
    for (const command of listed) {
      const heading = `### \`${command}\`\n`;
      expect(examples).toContain(heading);
      const sample = examples.split(heading)[1]?.match(/^\s*```(?:text|json)\n([\s\S]*?)\n```/);
      expect(sample?.[1].trim().length ?? 0).toBeGreaterThan(0);
    }
  });
});
