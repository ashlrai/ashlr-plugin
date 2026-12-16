#!/usr/bin/env node
/**
 * One-command dev setup for macOS, Windows, and Linux.
 * Safe to run again. No prompts.
 *
 *   node scripts/setup.mjs
 *
 * Finds bun without a shell, so Windows does not need PATHEXT or a .cmd shim.
 * Then installs from the lockfile and runs the tool smoke check.
 */

import { spawnSync } from "node:child_process";
import { platform } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { hasBun, prependBunToPath, resolveBunExecutable } from "./bun-resolve.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const os = platform();

if (os !== "darwin" && os !== "win32" && os !== "linux") {
  process.stderr.write(`scripts/setup.mjs supports macOS, Windows, and Linux. This machine reports ${os}.\n`);
  process.exit(1);
}

prependBunToPath();
if (!hasBun()) {
  const hint = os === "win32"
    ? "Install it: irm bun.sh/install.ps1 | iex"
    : "Install it: curl -fsSL https://bun.sh/install | bash";
  process.stderr.write(`setup: bun was not found\n  why: it is not on PATH or in ~/.bun/bin\n  fix: ${hint.replace("Install it: ", "")}, then run: node scripts/setup.mjs\n`);
  process.exit(1);
}

const bun = resolveBunExecutable();
if (!bun) {
  process.stderr.write("setup: bun was found but its path could not be resolved\n  why: PATH changed under this shell, usually during a Bun install\n  fix: open a new terminal and run: node scripts/setup.mjs\n");
  process.exit(1);
}

function run(args) {
  const result = spawnSync(bun, args, {
    cwd: root,
    stdio: "inherit",
    env: process.env,
    shell: false,
  });
  if (result.error) {
    process.stderr.write(`setup: bun could not be started: ${result.error.message}\n  fix: run \`bun --version\`; if it fails, reinstall bun, then run: node scripts/setup.mjs\n`);
    process.exit(1);
  }
  if (result.status !== 0) process.exit(result.status ?? 1);
}

run(["install", "--frozen-lockfile", "--ignore-scripts"]);
run(["run", "smoke:tools"]);
