#!/usr/bin/env bun
/**
 * ashlr-plugin CLI. Run `ashlr-plugin help` for the terminal command list.
 * The launcher handles --ashlr-handshake before invoking this file.
 */

import { existsSync, readFileSync } from "fs";
import { homedir } from "os";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import { jsonText } from "./lib/json-output.ts";
import { buildCodexDoctorReport, formatCodexDoctorText } from "./lib/codex-doctor.ts";
import { formatActionableError } from "./lib/actionable-error.ts";

const STATS_PATH = join(homedir(), ".ashlr", "stats.json");

function usage(exitCode = 1): never {
  process.stderr.write(
    `usage:\n` +
    `  ashlr-plugin stats --json [--session <id>] [--since <YYYY-MM-DD>] [--tool <name>]\n` +
    `      print the local savings ledger (or one slice of it) as JSON\n` +
    `  ashlr-plugin tools [--json]\n` +
    `      list the MCP tools the router registers\n` +
    `  ashlr-plugin manifest [--json]\n` +
    `      list every shipped skill and slash command; add --json for names, descriptions, and source paths\n` +
    `  ashlr-plugin mcp\n` +
    `      start the stdio MCP router\n` +
    `  ashlr-plugin codex-start [--json]\n` +
    `  ashlr-plugin codex-resume [--json]\n` +
    `  ashlr-plugin codex-end [--json]\n` +
    `      print Codex session start, resume, and end guidance (no hooks run)\n` +
    `  ashlr-plugin codex-doctor [--json]\n` +
    `      check the plugin's install and Codex packaging\n` +
    `  ashlr-plugin doctor [--json] [--root <plugin-folder>]\n` +
    `      check installed skills, commands, and hooks; show fixes for missing or stale files\n` +
    `  ashlr-plugin codex-install --dry-run [--json]\n` +
    `      show the Codex config changes an install would make\n` +
    `  ashlr-plugin genome-refresh [--json] [--full] [--dry-run] [--quiet] [--debounce <ms>]\n` +
    `      refresh genome sections for changed files\n` +
    `  ashlr-plugin selftest [--json] [--only <id|command,...>] [--keep-tmp] [--timeout-ms <n>]\n` +
    `      run every command's entry point against a fixture repo\n` +
    `  ashlr-plugin recut-plan --base <ref> [--head <ref>]\n` +
    `      print a read-only JSON merge diagnosis for local Git refs\n` +
    `  ashlr-plugin version\n` +
    `      print the plugin version\n`,
  );
  process.exit(exitCode);
}

function repoRootFromCli(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  return join(here, "..");
}

function loadStats(): Record<string, unknown> {
  if (!existsSync(STATS_PATH)) {
    // No savings recorded yet: answer with an empty ledger so `--json`
    // callers always get JSON.
    return {
      schemaVersion: 2,
      sessions: {},
      lifetime: { calls: 0, tokensSaved: 0, rawTotal: 0, byTool: {}, byDay: {} },
    };
  }
  try {
    return JSON.parse(readFileSync(STATS_PATH, "utf-8"));
  } catch (err) {
    process.stderr.write(
      formatActionableError({
        prefix: "ashlr-plugin",
        summary: "could not read the local savings ledger",
        happened: `The stats file at ${STATS_PATH} is not valid JSON.`,
        why: "ashlr-plugin stats --json can only read a valid ~/.ashlr/stats.json ledger.",
        fix: `Move the broken file aside and retry: mv ${JSON.stringify(STATS_PATH)} ${JSON.stringify(`${STATS_PATH}.bad`)} && ashlr-plugin stats --json`,
        error: err,
      }),
    );
    process.exit(1);
  }
}

function readPluginVersion(): string {
  const candidates = [
    join(repoRootFromCli(), "package.json"),
    join(repoRootFromCli(), "..", "package.json"),
  ];
  for (const c of candidates) {
    try {
      const pkg = JSON.parse(readFileSync(c, "utf-8")) as { version?: string };
      if (pkg.version) return pkg.version;
    } catch { /* try next */ }
  }
  return "unknown";
}

function parseArgs(argv: string[]): { subcommand: string; flags: Record<string, string | boolean> } {
  if (argv.length === 0) usage();
  const subcommand = argv[0]!;
  const flags: Record<string, string | boolean> = {};
  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i]!;
    if (!arg.startsWith("--")) continue;
    const name = arg.slice(2);
    const next = argv[i + 1];
    if (next && !next.startsWith("--")) {
      flags[name] = next;
      i++;
    } else {
      flags[name] = true;
    }
  }
  return { subcommand, flags };
}

// ---------------------------------------------------------------------------
// Subcommand dispatch
// ---------------------------------------------------------------------------

function runStats(flags: Record<string, string | boolean>): void {
  if (!flags.json) usage();

  const stats = loadStats();
  let output: unknown = stats;

  const session = typeof flags.session === "string" ? flags.session : null;
  const since = typeof flags.since === "string" ? flags.since : null;
  const tool = typeof flags.tool === "string" ? flags.tool : null;

  if (session) {
    const sessions = (stats.sessions ?? {}) as Record<string, unknown>;
    output = sessions[session] ?? null;
  } else if (tool) {
    const lifetime = (stats.lifetime ?? {}) as { byTool?: Record<string, unknown> };
    const byTool = lifetime.byTool ?? {};
    output = byTool[tool] ?? null;
  } else if (since) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(since)) {
      process.stderr.write(
        formatActionableError({
          prefix: "ashlr-plugin",
          summary: "invalid --since value",
          happened: `You passed --since ${JSON.stringify(since)}.`,
          why: "The stats filter only accepts calendar dates in YYYY-MM-DD format.",
          fix: `Run: ashlr-plugin stats --json --since ${new Date().toISOString().slice(0, 10)}`,
        }),
      );
      process.exit(1);
    }
    // The ledger keeps per-day totals in lifetime.byDay (older builds of this
    // command read a `daily` key that the ledger never had).
    const lifetime = (stats.lifetime ?? {}) as { byDay?: Record<string, unknown> };
    const daily = lifetime.byDay ?? {};
    const filtered: Record<string, unknown> = {};
    for (const [date, entry] of Object.entries(daily)) {
      if (date >= since) filtered[date] = entry;
    }
    output = { daily: filtered };
  }

  process.stdout.write(jsonText("stats", output));
}

function runVersion(): void {
  process.stdout.write(`ashlr-plugin ${readPluginVersion()}\n`);
}

async function runMcp(): Promise<void> {
  const root = repoRootFromCli();
  process.env.ASHLR_MCP_HOST ||= "generic";
  // The router runs from the plugin root; keep the caller's folder (the
  // user's project) so the router can move back into it.
  process.env.ASHLR_LAUNCH_CWD ||= process.cwd();
  const proc = Bun.spawn(
    ["bun", "run", join(root, "scripts", "mcp-entrypoint.ts"), "servers/_router.ts"],
    {
      cwd: root,
      stdio: ["inherit", "inherit", "inherit"],
      env: process.env,
    },
  );
  const code = await proc.exited;
  process.exit(code);
}

async function runTools(flags: Record<string, string | boolean>): Promise<void> {
  await import("../servers/_router-handlers");
  const { listTools } = await import("../servers/_tool-base");
  const tools = listTools()
    .map((tool) => ({ name: tool.name, description: tool.description }))
    .sort((a, b) => a.name.localeCompare(b.name));

  if (flags.json) {
    process.stdout.write(jsonText("tools", { count: tools.length, tools }));
    return;
  }

  const width = Math.max(...tools.map((t) => t.name.length));
  const lines = [`ashlr MCP tools (${tools.length})`, ""];
  for (const tool of tools) {
    lines.push(`${tool.name.padEnd(width)}  ${tool.description}`);
  }
  process.stdout.write(lines.join("\n") + "\n");
}

type JsonFlagMap = Record<string, string | boolean>;

function runCodexLifecycle(name: "codex-start" | "codex-resume" | "codex-end", flags: JsonFlagMap): void {
  const payload = {
    ok: true,
    command: name,
    host: "codex-cli",
    next:
      name === "codex-end"
        ? "Review ashlr savings with `ashlr-plugin stats --json`."
        : "Use ashlr__orient, ashlr__grep, and ashlr__read for token-efficient context gathering.",
  };
  if (flags.json) {
    process.stdout.write(jsonText(name, payload));
    return;
  }
  process.stdout.write(`[ashlr] ${payload.command}: ${payload.next}\n`);
}

function runCodexDoctor(flags: JsonFlagMap): void {
  const report = buildCodexDoctorReport(repoRootFromCli());
  if (flags.json) {
    process.stdout.write(jsonText("codex-doctor", report));
    return;
  }
  process.stdout.write(formatCodexDoctorText(report));
}

function runCodexInstall(flags: JsonFlagMap): void {
  if (!flags["dry-run"]) {
    process.stderr.write(
      formatActionableError({
        prefix: "ashlr-plugin",
        summary: "codex-install needs --dry-run",
        happened: "You ran ashlr-plugin codex-install without --dry-run.",
        why: "This command is currently a preview-only install planner and does not write Codex config directly.",
        fix: "Run: ashlr-plugin codex-install --dry-run",
      }),
    );
    process.exit(1);
  }
  const root = repoRootFromCli();
  const plan = {
    dryRun: true,
    writes: [
      {
        path: "~/.codex/config.toml",
        action: "add_or_update_mcp_server",
        server: "ashlr",
        command: "ashlr-mcp",
        cwd: ".",
        env: { ASHLR_MCP_HOST: "codex-cli", ASHLR_CODEX_HOOK_MODE: "nudge" },
      },
    ],
    plugin: {
      manifest: join(root, ".codex-plugin", "plugin.json"),
      marketplace: join(root, ".agents", "plugins", "marketplace.json"),
      agents: join(root, ".codex", "agents"),
    },
  };
  if (flags.json) {
    process.stdout.write(jsonText("codex-install", plan));
    return;
  }
  process.stdout.write(
    "ashlr Codex install dry run:\n" +
      "- would add mcp_servers.ashlr to ~/.codex/config.toml\n" +
      "- command: ashlr-mcp\n" +
      "- env: ASHLR_MCP_HOST=codex-cli\n" +
      "- agents: .codex/agents/ashlr-explorer.md and ashlr-worker.md\n",
  );
}

async function runGenomeRefresh(flags: JsonFlagMap): Promise<void> {
  const root = repoRootFromCli();
  const worker = join(root, "scripts", "genome-refresh-worker.ts");
  if (!existsSync(worker)) {
    process.stderr.write("ashlr: genome refresh worker missing\n");
    process.exit(1);
  }
  const { run } = await import("./genome-refresh-worker");
  const debounceRaw = typeof flags.debounce === "string" ? parseInt(flags.debounce, 10) : NaN;
  const summary = await run({
    full: flags.full === true,
    dryRun: flags["dry-run"] === true,
    quiet: flags.json === true || flags.quiet === true,
    debounceMs: Number.isFinite(debounceRaw) ? debounceRaw : 0,
    home: process.env.ASHLR_HOME_OVERRIDE ?? process.env.HOME ?? homedir(),
  });
  if (flags.json) {
    process.stdout.write(jsonText("genome-refresh", { ok: true, command: "genome-refresh", worker, summary }));
    return;
  }
  process.stdout.write(
    `[ashlr] genome refresh: ${summary.filesProcessed} files, ` +
      `${summary.sectionsUpdated} updated, ${summary.sectionsInvalidated} invalidated, ` +
      `${summary.genomeRoots.length} genome root(s)\n`,
  );
}

// ---------------------------------------------------------------------------
// Entry
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  const { subcommand, flags } = parseArgs(process.argv.slice(2));

  switch (subcommand) {
    case "stats":
      runStats(flags);
      break;
    case "tools":
      await runTools(flags);
      break;
    case "manifest": {
      const { buildPluginManifest, formatPluginManifest } = await import("./lib/plugin-manifest.ts");
      const manifest = buildPluginManifest(repoRootFromCli());
      process.stdout.write(flags.json ? jsonText("manifest", manifest) : formatPluginManifest(manifest));
      break;
    }
    case "mcp":
      await runMcp();
      break;
    case "codex-start":
    case "codex-resume":
    case "codex-end":
      runCodexLifecycle(subcommand, flags);
      break;
    case "codex-doctor":
      runCodexDoctor(flags);
      break;
    case "doctor": {
      if (flags.root === true) usage();
      const { buildDoctorReport, formatDoctorReport } = await import("./lib/install-doctor.ts");
      const report = await buildDoctorReport(typeof flags.root === "string" ? flags.root : repoRootFromCli());
      process.stdout.write(flags.json ? jsonText("doctor", report) : formatDoctorReport(report));
      process.exitCode = report.ok ? 0 : 1;
      break;
    }
    case "codex-install":
      runCodexInstall(flags);
      break;
    case "genome-refresh":
      await runGenomeRefresh(flags);
      break;
    case "selftest": {
      // Forward the raw tail (selftest parses its own flags: --json, --only,
      // --keep-tmp, --timeout-ms) so cli.ts never has to mirror its options.
      const { runSelftest, formatReport, parseSelftestArgs, SELFTEST_USAGE } = await import("./selftest.ts");
      const opts = parseSelftestArgs(process.argv.slice(3));
      if (opts.help) {
        process.stdout.write(SELFTEST_USAGE);
        process.exit(0);
      }
      const { report, code } = await runSelftest(opts);
      process.stdout.write(
        (opts.json ? jsonText("selftest", report).trimEnd() : formatReport(report)) + "\n",
      );
      process.exit(code);
    }
    case "recut-plan": {
      const args = process.argv.slice(3);
      if (args.some((arg, i) => i % 2 === 0 ? !["--base", "--head"].includes(arg) : arg.startsWith("--")) ||
          args.length % 2 !== 0 || typeof flags.base !== "string" ||
          (flags.head !== undefined && typeof flags.head !== "string") ||
          new Set(args.filter((_, i) => i % 2 === 0)).size !== args.length / 2) {
        process.stderr.write(
          formatActionableError({
            prefix: "ashlr-plugin",
            summary: "invalid recut-plan arguments",
            happened: "The recut-plan command needs a --base Git ref and accepts at most one optional --head ref.",
            why: "ashlr-plugin only knows how to compare two explicit local Git refs for this diagnosis.",
            fix: "Run: ashlr-plugin recut-plan --base origin/main",
          }),
        );
        process.exitCode = 2;
        break;
      }
      const { diagnoseRecut } = await import("./lib/recut-plan.ts");
      try {
        const plan = diagnoseRecut(process.cwd(), flags.base, flags.head as string | undefined);
        process.stdout.write(jsonText("recut-plan", plan));
        if (plan.status === "unavailable") process.exitCode = 2;
      } catch (error) {
        process.stderr.write(
          formatActionableError({
            prefix: "ashlr-plugin",
            summary: "could not diagnose the merge",
            happened: "The recut-plan command could not compare the requested Git refs in the current repository.",
            why: "One of the refs may be missing locally, or the current directory may not be a Git checkout with shared history.",
            fix: `Run: git fetch origin && ashlr-plugin recut-plan --base origin/main${typeof flags.head === "string" ? ` --head ${flags.head}` : ""}`,
            error,
          }),
        );
        process.exitCode = 2;
      }
      break;
    }
    case "version":
    case "--version":
    case "-v":
      runVersion();
      break;
    case "--help":
    case "-h":
    case "help":
      usage(0);
      break;
    default:
      process.stderr.write(
        formatActionableError({
          prefix: "ashlr-plugin",
          summary: `unknown subcommand ${JSON.stringify(subcommand)}`,
          happened: `ashlr-plugin does not have a subcommand named ${JSON.stringify(subcommand)}.`,
          why: "The CLI only accepts the built-in commands listed in its help output.",
          fix: "Run: ashlr-plugin help",
        }),
      );
      usage();
  }
}

await main();
