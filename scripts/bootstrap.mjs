#!/usr/bin/env node
/**
 * bootstrap.mjs — node-level trampoline that ensures bun is available
 * before handing off to scripts/mcp-entrypoint.ts.
 *
 * Why a node shim? Claude Code's plugin manifest spawns a single `command`.
 * If that command is `bun` and bun isn't installed, the spawn fails before
 * any of our code runs — chicken-and-egg. Node is reliably present because
 * Claude Code itself runs on node, so we use it as the trampoline.
 *
 * Flow:
 *   1. Check for bun on PATH (`bun --version`).
 *   2. If missing, auto-install via the upstream installer (unless
 *      ASHLR_NO_AUTO_INSTALL=1), then prepend the default bun bin dir to
 *      PATH so the current process can find it without a shell restart.
 *   3. Exec `bun run scripts/mcp-entrypoint.ts <forwarded-args>` with stdio
 *      wired through so the MCP protocol owns stdin/stdout.
 *
 * Any diagnostic output goes to stderr — stdout is reserved for MCP traffic.
 */

import { spawn, spawnSync } from "node:child_process";
import { platform } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { BUN_INSTALL_FIX, hasBun, prependBunToPath, resolveBunExecutable } from "./bun-resolve.mjs";

const PLUGIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const IS_WINDOWS = platform() === "win32";

function log(msg) {
  process.stderr.write(`[ashlr:bootstrap] ${msg}\n`);
}

/** Print what happened, why, and the fix, then exit 1. The MCP server never started. */
function fail({ what, why, fix }) {
  log(`${what}\n  why: ${why}\n  fix: ${fix}`);
  process.exit(1);
}

function autoInstallBun() {
  if (process.env.ASHLR_NO_AUTO_INSTALL === "1") {
    fail({
      what: "bun not found, so the ashlr MCP server did not start",
      why: "ASHLR_NO_AUTO_INSTALL=1 is set, so bun was not installed for you",
      fix: `${BUN_INSTALL_FIX} and restart your editor (or unset ASHLR_NO_AUTO_INSTALL)`,
    });
  }
  log("bun not found on PATH — installing from https://bun.sh ...");
  const result = IS_WINDOWS
    ? spawnSync(
        "powershell",
        [
          "-NoProfile",
          "-ExecutionPolicy",
          "Bypass",
          "-Command",
          "irm bun.sh/install.ps1 | iex",
        ],
        // The installer's stdout goes to stderr: our stdout is the MCP
        // channel, and an installer banner there corrupts the first frame.
        { stdio: ["ignore", 2, "inherit"] },
      )
    : spawnSync(
        "bash",
        ["-lc", "curl -fsSL https://bun.sh/install | bash"],
        { stdio: ["ignore", 2, "inherit"] },
      );
  if (result.status !== 0) {
    fail({
      what: "the bun installer failed, so the ashlr MCP server did not start",
      why: `the install command exited ${result.status ?? "without a status"}${result.error ? ` (${result.error.message})` : ""}; its output is above`,
      fix: `run it yourself to see the error: ${BUN_INSTALL_FIX} and restart your editor`,
    });
  }
  prependBunToPath();
  if (!hasBun()) {
    fail({
      what: "bun installed but still not visible, so the ashlr MCP server did not start",
      why: "the installer finished, but bun is not on PATH or in ~/.bun/bin for this process",
      fix: "open a new terminal, confirm `bun --version` prints a version, then restart your editor",
    });
  }
  log("bun installed successfully.");
}

// --- Main ---

// One PATH scan decides both "is bun reachable" and "which binary to exec":
// resolveBunExecutable walks every PATH dir, and hasBun() would walk it again.
let bun = resolveBunExecutable({ includeUserBin: false });
if (!bun) {
  // Default install dir may exist from a prior install that hadn't made it
  // onto PATH yet — try it before downloading anything.
  prependBunToPath();
  bun = resolveBunExecutable({ includeUserBin: false });
}
if (!bun) {
  autoInstallBun();
  // autoInstallBun already prepended ~/.bun/bin; resolve again to pick it up.
  bun = resolveBunExecutable({ includeUserBin: false });
}
if (!bun) {
  fail({
    what: "bun answered `bun --version` but its path could not be resolved",
    why: "PATH changed under this process, usually during a Bun install or upgrade",
    fix: "open a new terminal, confirm `which bun` prints a path, then restart your editor",
  });
}

const entrypoint = join(PLUGIN_ROOT, "scripts", "mcp-entrypoint.ts");
// The router runs from PLUGIN_ROOT, so record the folder the host launched us
// in first: that is the user's project, and the cwd clamp allows it.
process.env.ASHLR_LAUNCH_CWD ||= process.cwd();
const child = spawn(bun, ["run", "--", entrypoint, ...process.argv.slice(2)], {
  cwd: PLUGIN_ROOT,
  stdio: ["inherit", "inherit", "inherit"],
  env: process.env,
});

child.on("error", (e) => {
  fail({
    what: "bun was found but could not be started",
    why: `${bun} failed to launch (${e.code ?? e.message})`,
    fix: "run `bun --version` to see the error, reinstall Bun if it fails, then run this again",
  });
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    try {
      child.kill(signal);
    } catch {
      // Child may already be gone.
    }
  });
}

child.on("exit", (code, signal) => {
  if (signal) {
    // Our own SIGINT/SIGTERM listeners above replace node's default action,
    // so re-raising with them attached would just exit 0. Drop them first so
    // the signal terminates this process the way it terminated the child.
    process.removeAllListeners(signal);
    process.kill(process.pid, signal);
  } else process.exit(code ?? 0);
});
