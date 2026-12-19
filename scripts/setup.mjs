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

/** Same shape as scripts/lib/cli-errors.ts, which node cannot import. */
function fail({ what, why, fix }) {
  process.stderr.write(`setup: ${what}\n  why: ${why}\n  fix: ${fix}\n`);
  process.exit(1);
}

if (os !== "darwin" && os !== "win32" && os !== "linux") {
  fail({
    what: `this operating system (${os}) is not supported`,
    why: "setup runs on macOS, Windows, and Linux only",
    fix: "run it on one of those, or in the repo's Dev Container (.devcontainer/devcontainer.json)",
  });
}

prependBunToPath();
if (!hasBun()) {
  const hint = os === "win32"
    ? "Install it: irm bun.sh/install.ps1 | iex"
    : "Install it: curl -fsSL https://bun.sh/install | bash";
  fail({
    what: "bun was not found",
    why: "it is not on PATH or in ~/.bun/bin",
    fix: `${hint.replace("Install it: ", "")}, then run: node scripts/setup.mjs`,
  });
}

const bun = resolveBunExecutable();
if (!bun) {
  fail({
    what: "bun was found but its path could not be resolved",
    why: "PATH changed under this shell, usually during a Bun install",
    fix: "open a new terminal and run: node scripts/setup.mjs",
  });
}

function run(args) {
  const result = spawnSync(bun, args, {
    cwd: root,
    stdio: "inherit",
    env: process.env,
    shell: false,
  });
  if (result.error) {
    fail({
      what: "bun could not be started",
      why: result.error.message,
      fix: "run `bun --version`; if it fails, reinstall bun, then run: node scripts/setup.mjs",
    });
  }
  if (result.status !== 0) process.exit(result.status ?? 1);
}

run(["install", "--frozen-lockfile", "--ignore-scripts"]);
run(["run", "smoke:tools"]);
