import { describe, expect, test } from "bun:test";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";

import catalog from "../servers/_tool-catalog.json" with { type: "json" };

const defaultToolCount = (catalog as Array<{ enableEnv?: string }>).filter((tool) => !tool.enableEnv).length;

async function runCli(
  args: readonly string[],
  extraEnv: Record<string, string> = {},
): Promise<{ code: number; stdout: string; stderr: string }> {
  const proc = Bun.spawn(["bun", "run", "scripts/cli.ts", ...args], {
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, ASHLR_CONTEXT_DB_DISABLE: "1", ...extraEnv },
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { code, stdout, stderr };
}

describe("ashlr-plugin CLI", () => {
  test.each(["--help", "-h", "help"])("explicit %s succeeds with the separate Plugin usage", async (arg) => {
    const result = await runCli([arg]);
    expect(result.code).toBe(0);
    // Preserve the existing usage stream and text; only explicit help succeeds.
    expect(result.stdout).toBe("");
    expect(result.stderr).toStartWith("usage:\n");
    expect(result.stderr).toContain("ashlr-plugin stats --json");
    expect(result.stderr).toContain("ashlr-plugin codex-doctor");
    expect(result.stderr).not.toMatch(/\bashlr (?:stats|tools|codex-doctor)\b/);
  });

  test.each([{ args: [] }, { args: ["not-a-command"] }, { args: ["stats"] }])("invalid or incomplete command %j retains failure usage", async ({ args }) => {
    const result = await runCli(args);
    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("usage:\n");
    expect(result.stderr).toContain("ashlr-plugin stats --json");
    if (args[0] === "not-a-command") {
      expect(result.stderr).toContain('ashlr-plugin: unknown subcommand "not-a-command"');
      expect(result.stderr).toContain("What happened: ashlr-plugin does not have a subcommand named \"not-a-command\".");
      expect(result.stderr).toContain("Fix: Run: ashlr-plugin help");
    }
  });

  test("version matches its manifest", async () => {
    const version = await runCli(["--version"]);
    const pkg = await Bun.file("package.json").json();
    expect(version.code).toBe(0);
    expect(version.stdout.trim()).toBe(`ashlr-plugin ${pkg.version}`);
  });

  test("tools --json lists the registered MCP tools", async () => {
    const result = await runCli(["tools", "--json"]);
    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");

    const parsed = JSON.parse(result.stdout) as {
      count: number;
      tools: Array<{ name: string; description: string }>;
    };
    expect(parsed.count).toBe(defaultToolCount);
    expect(parsed.tools.map((t) => t.name)).toContain("ashlr__read");
    expect(parsed.tools.map((t) => t.name)).toContain("ashlr__grep");
    expect(parsed.tools.map((t) => t.name)).toContain("ashlr__write");
  });

  test("tools renders a readable text list by default", async () => {
    const result = await runCli(["tools"]);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain(`ashlr MCP tools (${defaultToolCount})`);
    expect(result.stdout).toContain("ashlr__read");
    expect(result.stdout).toContain("ashlr__search_replace_regex");
  });

  test("help describes each command", async () => {
    const result = await runCli(["--help"]);
    expect(result.stderr).toContain("print the local savings ledger");
    expect(result.stderr).toContain("list the MCP tools the router registers");
    expect(result.stderr).toContain("ashlr-plugin doctor [--json] [--root <plugin-folder>]");
  });

  test("doctor returns versioned JSON even when checks report issues; codex-doctor keeps host diagnostics", async () => {
    const doctor = await runCli(["doctor", "--json"]);
    const codexDoctor = await runCli(["codex-doctor", "--json"]);
    expect([0, 1]).toContain(doctor.code);
    expect(codexDoctor.code).toBe(0);
    expect(doctor.stderr).not.toContain("unknown subcommand");
    const report = JSON.parse(doctor.stdout) as { ok: boolean; checks: Array<{ name: string; status: string }> };
    expect(report).toMatchObject({ schema: "ashlr-plugin.doctor.v1", schemaVersion: 1 });
    expect(typeof report.ok).toBe("boolean");
    expect(doctor.code).toBe(report.ok ? 0 : 1);
    expect(report.checks.length).toBeGreaterThan(0);
    expect(report.checks.some((c) => c.status === "fail" || c.status === "warn" || c.status === "ok")).toBe(true);
    expect(JSON.parse(codexDoctor.stdout)).toHaveProperty("pluginManifest");
  });

  test("stats --json prints an empty ledger as JSON before any savings exist", async () => {
    const home = await mkdtemp(join(tmpdir(), "ashlr-cli-empty-home-"));
    try {
      const result = await runCli(["stats", "--json"], { HOME: home, USERPROFILE: home });
      expect(result.code).toBe(0);
      const parsed = JSON.parse(result.stdout) as { sessions: object; lifetime: { tokensSaved: number } };
      expect(parsed.sessions).toEqual({});
      expect(parsed.lifetime.tokensSaved).toBe(0);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  test("stats --json explains how to recover from a corrupt ledger", async () => {
    const home = await mkdtemp(join(tmpdir(), "ashlr-cli-bad-stats-home-"));
    try {
      await mkdir(join(home, ".ashlr"), { recursive: true });
      await writeFile(join(home, ".ashlr", "stats.json"), "{not json");
      const result = await runCli(["stats", "--json"], { HOME: home, USERPROFILE: home });
      expect(result.code).toBe(1);
      expect(result.stdout).toBe("");
      expect(result.stderr).toContain("ashlr-plugin: could not read the local savings ledger");
      expect(result.stderr).toContain("What happened: The stats file");
      expect(result.stderr).toContain("Fix: Move the broken file aside and retry:");
      expect(result.stderr).toContain("Debug: re-run with --debug to include the stack trace.");
      expect(result.stderr).not.toContain("SyntaxError:");
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  test("stats --json --since filters the ledger's per-day totals", async () => {
    const home = await mkdtemp(join(tmpdir(), "ashlr-cli-since-home-"));
    try {
      await mkdir(join(home, ".ashlr"), { recursive: true });
      await writeFile(
        join(home, ".ashlr", "stats.json"),
        JSON.stringify({
          schemaVersion: 2,
          sessions: {},
          lifetime: {
            calls: 3,
            tokensSaved: 30,
            byTool: {},
            byDay: { "2026-10-01": { calls: 1, tokensSaved: 10 }, "2026-10-16": { calls: 2, tokensSaved: 20 } },
          },
        }),
      );
      const result = await runCli(["stats", "--json", "--since", "2026-10-10"], { HOME: home, USERPROFILE: home });
      expect(result.code).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual({ schema: "ashlr-plugin.stats.v1", daily: { "2026-10-16": { calls: 2, tokensSaved: 20 } } });
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  test("stats --json explains invalid --since usage", async () => {
    const result = await runCli(["stats", "--json", "--since", "2026/10/10"]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("ashlr-plugin: invalid --since value");
    expect(result.stderr).toContain('What happened: You passed --since "2026/10/10".');
    expect(result.stderr).toContain("Why: The stats filter only accepts calendar dates in YYYY-MM-DD format.");
    expect(result.stderr).toContain("Fix: Run: ashlr-plugin stats --json --since");
  });

  test("codex-install explains the required preview flag", async () => {
    const result = await runCli(["codex-install"]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("ashlr-plugin: codex-install needs --dry-run");
    expect(result.stderr).toContain("What happened: You ran ashlr-plugin codex-install without --dry-run.");
    expect(result.stderr).toContain("Fix: Run: ashlr-plugin codex-install --dry-run");
  });

  test("recut-plan explains invalid argument shape", async () => {
    const result = await runCli(["recut-plan"]);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("ashlr-plugin: invalid recut-plan arguments");
    expect(result.stderr).toContain("What happened: The recut-plan command needs a --base Git ref");
    expect(result.stderr).toContain("Fix: Run: ashlr-plugin recut-plan --base origin/main");
  });

});
