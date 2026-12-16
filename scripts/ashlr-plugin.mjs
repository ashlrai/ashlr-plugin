#!/usr/bin/env node
/**
 * ashlr-plugin package bin — node launcher for scripts/cli.ts.
 *
 * npm installs this as `ashlr-plugin`. The CLI itself runs under bun; this
 * shim finds bun (PATH, then ~/.bun/bin) and otherwise explains how to get it,
 * instead of failing with `/usr/bin/env: 'bun': No such file or directory`.
 * It never installs anything.
 */

import { spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { BUN_INSTALL_FIX, hasBun, prependBunToPath, resolveBunExecutable } from "./bun-resolve.mjs";
import { buildHandshake, wantsHandshake } from "./handshake.mjs";

/** Same shape as scripts/lib/cli-errors.ts, which node cannot import. */
function fail({ what, why, fix }) {
  process.stderr.write(`ashlr-plugin: ${what}\n  why: ${why}\n  fix: ${fix}\n`);
  process.exit(1);
}

// hasBun() only looks for the file; re-probe after adding ~/.bun/bin to PATH.
let bunAvailable = hasBun();
if (!bunAvailable) {
  prependBunToPath();
  bunAvailable = hasBun();
}

// Companion handshake (docs/ashlr-handshake.md): answered here, before the
// bun check, so a machine without bun still gets an answer saying so.
if (wantsHandshake(process.argv.slice(2))) {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const phantom = spawnSync("phantom", ["--version"], { stdio: "ignore" }).status === 0;
  process.stdout.write(`${JSON.stringify(buildHandshake(version, { bun: bunAvailable, phantom }))}\n`);
  process.exit(0);
}
if (!bunAvailable) {
  fail({
    what: "ashlr-plugin needs Bun 1.3 or newer, and bun was not found",
    why: "the CLI runs on Bun; it looked on PATH and in ~/.bun/bin",
    fix: `${BUN_INSTALL_FIX} and run ashlr-plugin again`,
  });
}

const bun = resolveBunExecutable();
if (!bun) {
  fail({
    what: "bun answered `bun --version` but its path could not be resolved",
    why: "PATH changed under this shell, usually during a Bun install or upgrade",
    fix: "open a new terminal and run ashlr-plugin again; if it repeats, check `which bun`",
  });
}

const cli = join(dirname(fileURLToPath(import.meta.url)), "cli.ts");
const child = spawn(bun, ["run", "--", cli, ...process.argv.slice(2)], { stdio: "inherit", env: process.env });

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
