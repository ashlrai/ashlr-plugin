#!/usr/bin/env bun
/**
 * Bun-native MCP server entrypoint. Replaces `scripts/mcp-entrypoint.sh`
 * so the plugin works on Windows without Git Bash.
 *
 * Responsibilities (in order):
 *   1. Resolve PLUGIN_ROOT from __dirname (never trust cwd).
 *   2. Self-install deps if the MCP SDK cannot be resolved from the plugin.
 *   3. Opportunistically drop stale sibling versioned cache dirs.
 *   4. Forward CLAUDE_SESSION_ID so savings bucket to the right session.
 *   5. Start the server. The router (`servers/_router.ts`, what every host
 *      manifest launches) runs in this process via its exported
 *      `startRouter()`. Any other server script is spawned as
 *      `bun run <server.ts>` with stdio forwarded 1:1.
 *
 * Why in-process for the router? A child would be a second bun runtime that
 * only waits on its grandchild: about 40 ms more before the first MCP reply and
 * about 30 MB resident for the whole session. The router reads no argv, and
 * this module writes nothing to stdout, so the MCP protocol still owns stdio.
 * Legacy per-tool servers start from `import.meta.main`, so they keep the
 * dedicated child.
 *
 * Usage (in .claude-plugin/plugin.json mcpServers entries):
 *   "command": "bun",
 *   "args": ["run", "${CLAUDE_PLUGIN_ROOT}/scripts/mcp-entrypoint.ts", "servers/_router.ts"]
 */

import { existsSync, readdirSync, rmSync, statSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { formatCliError } from "./lib/cli-errors.ts";

const __filename = fileURLToPath(import.meta.url);
const PLUGIN_ROOT = resolve(dirname(__filename), "..");
// Record the folder the host launched us in (the user's project) before
// moving to PLUGIN_ROOT; the router adopts it once dependencies resolve.
process.env.ASHLR_LAUNCH_CWD ||= process.cwd();
process.chdir(PLUGIN_ROOT);

// 1. Self-install deps if missing. Idempotent — `bun install` is a no-op once
//    node_modules is populated.
// npm may hoist dependencies into an ancestor node_modules directory. Resolve
// the exact SDK modules used by the router, from this plugin's location, rather
// than treating the absence of a nested directory as a missing dependency.
// Resolution does not execute third-party code or consult a caller-selected cwd.
let sdkReady = false;
try {
  for (const specifier of [
    "@modelcontextprotocol/sdk/server/index.js",
    "@modelcontextprotocol/sdk/server/stdio.js",
    "@modelcontextprotocol/sdk/types.js",
  ]) {
    Bun.resolveSync(specifier, PLUGIN_ROOT);
  }
  sdkReady = true;
} catch {
  // Preserve the existing first-run recovery for genuinely missing SDK modules.
}
if (!sdkReady) {
  console.error(`[ashlr] first-run: installing dependencies in ${PLUGIN_ROOT}`);
  const result = Bun.spawnSync(["bun", "install", "--silent"], {
    cwd: PLUGIN_ROOT,
    stdio: ["ignore", "inherit", "inherit"],
  });
  if (!result.success) {
    process.stderr.write(formatCliError({
      what: "the ashlr MCP server could not install its dependencies",
      why: `\`bun install\` failed in ${PLUGIN_ROOT}; bun is missing from PATH or the network is unreachable`,
      fix: `cd "${PLUGIN_ROOT}" && bun install   (no bun? curl -fsSL https://bun.sh/install | bash), then restart your host`,
    }, "ashlr-mcp"));
    process.exit(1);
  }
}

// 2. Opportunistically drop stale sibling version caches. Safe: strict semver
//    guard + skip current dir. Non-version dirs (latest, dev-branch) survive.
//    Handles both Unix and Windows path separators for the "plugins/cache"
//    marker so it fires correctly inside %USERPROFILE%\.claude\plugins\cache\.
const currentVersion = basename(PLUGIN_ROOT);
const parent = dirname(PLUGIN_ROOT);
const SEMVER = /^\d+\.\d+\.\d+$/;
const inCacheDir =
  parent.includes(`${resolve("/").slice(0, 1)}plugins${resolve("/").slice(0, 1)}cache`) ||
  parent.includes("/plugins/cache/") ||
  parent.includes("\\plugins\\cache\\");
if (SEMVER.test(currentVersion) && existsSync(parent) && inCacheDir) {
  try {
    for (const sib of readdirSync(parent)) {
      if (!SEMVER.test(sib) || sib === currentVersion) continue;
      const sibPath = resolve(parent, sib);
      try {
        if (statSync(sibPath).isDirectory()) {
          rmSync(sibPath, { recursive: true, force: true });
          console.error(`[ashlr] removed stale cache: ${sib}`);
        }
      } catch {
        // Best-effort — if a rm fails (permissions, busy files on Windows),
        // skip it. The cache still works; just keeps a bit of extra disk.
      }
    }
  } catch {
    // readdirSync of the parent failed — not fatal; proceed.
  }
}

// 3. Forward Claude Code's session id so MCP servers attribute savings to the
//    correct per-session bucket in ~/.ashlr/stats.json. Without this, the
//    status-line "session +N" number gets clobbered across concurrent
//    terminals. Mirror under ASHLR_SESSION_ID for subprocesses to read.
if (process.env["CLAUDE_SESSION_ID"]) {
  process.env["ASHLR_SESSION_ID"] = process.env["CLAUDE_SESSION_ID"];
}

// 4. Start the requested server script. The router runs in this process (see
//    the header). Anything else, or the router with extra argv, keeps the
//    `bun run <script> [...args]` child that the bash entrypoint's
//    `exec bun run "$@"` behavior set.
const args = process.argv.slice(2);
if (args.length === 0) {
  process.stderr.write(formatCliError({
    what: "no server script was given to mcp-entrypoint.ts",
    why: "the host's MCP config passes the server to start as the first argument",
    fix: "set args to [\"run\", \"<plugin>/scripts/mcp-entrypoint.ts\", \"servers/_router.ts\"], or run /ashlr-doctor to repair the config",
  }, "ashlr-mcp"));
  process.exit(1);
}

const ROUTER = resolve(PLUGIN_ROOT, "servers", "_router.ts");
if (args.length === 1 && resolve(PLUGIN_ROOT, args[0]!) === ROUTER) {
  const { startRouter } = (await import(ROUTER)) as typeof import("../servers/_router.ts");
  await startRouter();
} else {
  await runChild(args);
}

async function runChild(argv: string[]): Promise<never> {
  const child = Bun.spawn(["bun", "run", ...argv], {
    cwd: PLUGIN_ROOT,
    stdio: ["inherit", "inherit", "inherit"],
    env: process.env,
  });

  // Propagate SIGINT/SIGTERM so a plugin reload or shutdown cleans up cleanly.
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
      try {
        child.kill(signal);
      } catch {
        // Child may already be gone; ignore.
      }
    });
  }

  const exitCode = await child.exited;
  process.exit(exitCode);
}
