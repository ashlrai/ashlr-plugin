#!/usr/bin/env bun
/**
 * ashlr-plugin CLI. Run `ashlr-plugin help` for the terminal command list.
 * The launcher handles --ashlr-handshake before invoking this file.
 */

import { existsSync, readdirSync, readFileSync } from "fs";
import { homedir } from "os";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import { jsonText } from "./lib/json-output.ts";
import { checkFlags, debugEnabled, formatCliError, type FlagSpec, formatError, REINSTALL_FIX, slashCommandFix, suggestCommand } from "./lib/cli-errors.ts";
import { home as homeDir } from "../servers/_home.ts";

const SUBCOMMANDS = [
  "stats", "tools", "manifest", "mcp", "codex-start", "codex-resume", "codex-end", "codex-doctor",
  "doctor", "codex-install", "genome-refresh", "selftest", "recut-plan", "version", "help",
] as const;

function fail(parts: Parameters<typeof formatCliError>[0], exitCode = 1): never {
  process.stderr.write(formatCliError(parts));
  process.exit(exitCode);
}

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

async function statsPath(): Promise<string> {
  const { ashlrDir } = await import("../servers/_ashlr-config.ts");
  return join(ashlrDir(homedir()), "stats.json");
}

async function loadStats(): Promise<Record<string, unknown>> {
  const path = await statsPath();
  if (!existsSync(path)) {
    // No savings recorded yet: answer with an empty ledger so `--json`
    // callers always get JSON.
    return {
      schemaVersion: 2,
      sessions: {},
      lifetime: { calls: 0, tokensSaved: 0, rawTotal: 0, byTool: {}, byDay: {} },
    };
  }
  try {
    return JSON.parse(readFileSync(path, "utf-8"));
  } catch (err) {
    fail({
      what: `${path} is not valid JSON`,
      why: `the savings ledger is unreadable (${err instanceof Error ? err.message : String(err)})`,
      fix: `mv "${path}" "${path}.bad" && ashlr-plugin stats --json   (a fresh ledger starts empty)`,
    });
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

async function runStats(flags: Record<string, string | boolean>): Promise<void> {
  if (!flags.json) {
    process.stderr.write(formatCliError({
      what: "stats needs --json",
      why: "the savings ledger is only printed as JSON",
      fix: "ashlr-plugin stats --json",
    }));
    usage();
  }
  for (const name of ["session", "since", "tool"] as const) {
    if (flags[name] === true) {
      fail({
        what: `--${name} needs a value`,
        why: `--${name} narrows the ledger to one ${name === "since" ? "start date" : name}, and none was given`,
        fix: `ashlr-plugin stats --json --${name} ${name === "since" ? "2026-01-01" : `<${name}>`}`,
      });
    }
  }

  const stats = await loadStats();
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
    if (!/^\d{4}-\d{2}-\d{2}$/.test(since) || !isRealDate(since)) {
      fail({
        what: `--since must be a real date as YYYY-MM-DD (got "${since}")`,
        why: "the ledger keys its daily totals by ISO date, and that date does not exist on the calendar",
        fix: "ashlr-plugin stats --json --since 2026-01-01",
      });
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

/** True for a YYYY-MM-DD that exists on the calendar (2026-02-30 and 2026-13-01 do not). */
function isRealDate(ymd: string): boolean {
  const d = new Date(`${ymd}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === ymd;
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
  const entry = join(root, "scripts", "mcp-entrypoint.ts");
  if (!existsSync(entry)) {
    fail({
      what: `MCP entrypoint missing: ${entry}`,
      why: "the plugin install is incomplete or partly deleted",
      fix: REINSTALL_FIX,
    });
  }
  let proc;
  try {
    proc = Bun.spawn(["bun", "run", entry, "servers/_router.ts"], {
      cwd: root,
      stdio: ["inherit", "inherit", "inherit"],
      env: process.env,
    });
  } catch {
    fail({
      what: "could not start the MCP router",
      why: "bun is not on PATH for this process",
      fix: "curl -fsSL https://bun.sh/install | bash   (then open a new terminal and rerun: ashlr-plugin mcp)",
    });
  }
  const code = await proc.exited;
  process.exit(code);
}

async function runTools(flags: Record<string, string | boolean>): Promise<void> {
  // Same catalog the stdio router serves: no handler module is imported, so
  // listing tools no longer pays for (or side-effects) every server at load.
  const { registerLazyTools } = await import("../servers/_lazy-tools");
  const { listTools } = await import("../servers/_tool-base");
  registerLazyTools();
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

async function runCodexDoctor(flags: JsonFlagMap): Promise<void> {
  const { buildCodexDoctorReport, formatCodexDoctorText } = await import("./lib/codex-doctor.ts");
  const report = buildCodexDoctorReport(repoRootFromCli());
  if (flags.json) {
    process.stdout.write(jsonText("codex-doctor", report));
    return;
  }
  process.stdout.write(formatCodexDoctorText(report));
}

function runCodexInstall(flags: JsonFlagMap): void {
  if (!flags["dry-run"]) {
    fail({
      what: "codex-install only supports --dry-run",
      why: "it previews the ~/.codex/config.toml change but never writes it",
      fix: "ashlr-plugin codex-install --dry-run   (then add the printed mcp_servers.ashlr block to ~/.codex/config.toml yourself)",
    });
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
  // Render the text preview from the same plan as --json, so the two cannot
  // disagree, and print the block the user is told to paste.
  const [write] = plan.writes;
  const env = Object.entries(write!.env);
  process.stdout.write(
    "ashlr Codex install dry run:\n" +
      `- would add mcp_servers.${write!.server} to ${write!.path}\n` +
      `- command: ${write!.command}\n` +
      `- cwd: ${write!.cwd}\n` +
      `- env: ${env.map(([key, value]) => `${key}=${value}`).join(", ")}\n` +
      "- agents: .codex/agents/ashlr-explorer.md and ashlr-worker.md\n" +
      "\n" +
      `Nothing was written. To install, add this block to ${write!.path}:\n` +
      "\n" +
      `[mcp_servers.${write!.server}]\n` +
      `command = "${write!.command}"\n` +
      "args = []\n" +
      `cwd = "${write!.cwd}"\n` +
      `env = { ${env.map(([key, value]) => `${key} = "${value}"`).join(", ")} }\n`,
  );
}

async function runGenomeRefresh(flags: JsonFlagMap): Promise<void> {
  const root = repoRootFromCli();
  const worker = join(root, "scripts", "genome-refresh-worker.ts");
  if (!existsSync(worker)) {
    fail({
      what: `genome refresh worker missing: ${worker}`,
      why: "the plugin install is incomplete or partly deleted",
      fix: REINSTALL_FIX,
    });
  }
  const { run } = await import("./genome-refresh-worker");
  const debounceRaw = typeof flags.debounce === "string" && /^\d+$/.test(flags.debounce) ? parseInt(flags.debounce, 10) : NaN;
  if (flags.debounce !== undefined && !Number.isFinite(debounceRaw)) {
    fail({
      what: `--debounce must be a whole number of milliseconds (got ${flags.debounce === true ? "no value" : `"${flags.debounce}"`})`,
      why: "it sets how long a refresh waits after the last file change",
      fix: "ashlr-plugin genome-refresh --debounce 2000   (omit --debounce to refresh right away)",
    });
  }
  const summary = await run({
    full: flags.full === true,
    dryRun: flags["dry-run"] === true,
    quiet: flags.json === true || flags.quiet === true,
    debounceMs: Number.isFinite(debounceRaw) ? debounceRaw : 0,
    home: process.env.ASHLR_HOME_OVERRIDE ?? homeDir(),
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

/** Options each read-only subcommand accepts (values are checked where each runs); others keep their own parsing. */
const SUBCOMMAND_FLAGS: Record<string, FlagSpec> = {
  stats: { flags: ["--json", "--session", "--since", "--tool"] },
  tools: { flags: ["--json"] },
  manifest: { flags: ["--json"] },
  doctor: { flags: ["--json", "--root"] },
  "codex-start": { flags: ["--json"] },
  "codex-resume": { flags: ["--json"] },
  "codex-end": { flags: ["--json"] },
  "codex-doctor": { flags: ["--json"] },
  "codex-install": { flags: ["--json", "--dry-run"] },
  // --debounce and its value are checked where it runs (0 is allowed, unlike a posint).
  "genome-refresh": { flags: ["--json", "--full", "--dry-run", "--quiet", "--debounce"] },
};

async function main(): Promise<void> {
  const { subcommand, flags } = parseArgs(process.argv.slice(2));

  // A typo like `stats --json --sesion x` used to print the whole ledger.
  const spec = SUBCOMMAND_FLAGS[subcommand];
  // The value after --debounce is validated by runGenomeRefresh, so "-5" is not read as an option here.
  const tail = process.argv.slice(3).filter((a, i, all) => all[i - 1] !== "--debounce");
  const bad = spec && checkFlags("cli", tail, spec);
  if (bad) fail(bad.parts);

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
      await runCodexDoctor(flags);
      break;
    case "doctor": {
      if (flags.root === true) {
        fail({
          what: "--root needs a folder",
          why: "doctor checks one plugin folder and none was given",
          fix: "ashlr-plugin doctor --root <plugin-folder>   (omit --root to check this install)",
        });
      }
      if (typeof flags.root === "string" && !existsSync(join(flags.root, ".claude-plugin", "plugin.json"))) {
        fail({
          what: `no ashlr plugin at ${flags.root}`,
          why: ".claude-plugin/plugin.json is not in that folder, so it is not a plugin install",
          fix: "pass the folder that holds .claude-plugin/plugin.json (npm root -g shows the global install location), or omit --root to check this install",
        });
      }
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
      const { runSelftest, formatReport, parseSelftestArgs, selftestUsage } = await import("./selftest.ts");
      const opts = parseSelftestArgs(process.argv.slice(3));
      if (opts.help) {
        process.stdout.write(selftestUsage("ashlr-plugin selftest"));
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
        process.stderr.write(formatCliError({
          what: "recut-plan needs --base <ref>, and --head <ref> is optional",
          why: "it diagnoses a merge between two local Git refs; each flag takes exactly one value",
          fix: "ashlr-plugin recut-plan --base origin/main --head HEAD",
        }));
        process.exitCode = 2;
        break;
      }
      const { diagnoseRecut } = await import("./lib/recut-plan.ts");
      try {
        const plan = diagnoseRecut(process.cwd(), flags.base, flags.head as string | undefined);
        process.stdout.write(jsonText("recut-plan", plan));
        if (plan.status === "unavailable") {
          const missing = [!plan.baseCommit && plan.base, !plan.headCommit && plan.head].filter(Boolean).join(" and ");
          process.stderr.write(formatCliError({
            what: missing ? `could not resolve ${missing} to a local commit` : "the two refs share no common ancestor locally",
            why: "the merge is diagnosed from local commits only, and git cannot see what it needs",
            fix: missing ? `git fetch origin && git rev-parse --verify ${missing.split(" and ")[0]}   (then rerun recut-plan)` : "git fetch --unshallow   (then rerun recut-plan)",
          }));
          process.exitCode = 2;
        }
      } catch {
        process.stderr.write(formatCliError({
          what: "unable to diagnose the merge",
          why: `git could not resolve "${flags.base}"${flags.head ? ` or "${flags.head}"` : ""} in ${process.cwd()}`,
          fix: "git fetch origin && git rev-parse --verify <ref>   (run from inside the repository)",
        }));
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
      {
        // A slash command typed in the terminal (`ashlr-plugin update`) beats a
        // spelling guess: "status" is not a typo of "stats".
        let slashNames: string[] = [];
        try {
          slashNames = readdirSync(join(repoRootFromCli(), "commands")).filter((f) => f.endsWith(".md")).map((f) => f.slice(0, -3));
        } catch { /* no commands/ folder: fall through to the spelling guess */ }
        const slash = slashCommandFix(subcommand, slashNames);
        const near = slash ? null : suggestCommand(subcommand, SUBCOMMANDS);
        process.stderr.write(formatCliError({
          what: `unknown subcommand "${subcommand}"`,
          why: slash ? "it is a Claude Code slash command, not a terminal command" : "it is not one of the commands this version ships",
          fix: slash ?? (near ? `ashlr-plugin ${near}   (or: ashlr-plugin help)` : "ashlr-plugin help"),
        }));
        usage();
      }
  }
}

try {
  await main();
} catch (err) {
  // CliError (thrown by subcommand modules) renders as written; bugs get the
  // doctor pointer, with the stack only under --debug.
  process.stderr.write(formatError(err, debugEnabled()));
  process.exit(1);
}
