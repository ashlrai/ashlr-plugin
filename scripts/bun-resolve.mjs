/**
 * bun-resolve.mjs — shared primitives for locating bun across:
 *   - scripts/bootstrap.mjs        (MCP server trampoline; also installs)
 *   - scripts/hook-bootstrap.mjs   (hook trampoline; never installs)
 *   - scripts/doctor.ts            (status reporting)
 *
 * scripts/locus-resolve.ts reuses `findExecutable` and `userHome` for the
 * `locus` CLI, so there is one execvp-style PATH search in the repo's launchers.
 *
 * Rationale: all three need the same "is bun reachable, and if not is it
 * already on disk under ~/.bun/bin" logic. Keeping that in one place means
 * the hook trampoline and doctor agree with bootstrap about what counts as
 * "installed" — otherwise doctor could falsely report missing while the
 * trampoline silently succeeds (or vice versa).
 */

import { accessSync, constants, existsSync, statSync } from "node:fs";
import { homedir, platform } from "node:os";
import { delimiter, join, resolve } from "node:path";

const IS_WINDOWS = platform() === "win32";

/** `$HOME`, then `%USERPROFILE%`, then `os.homedir()`. Re-read on every call. */
export function userHome() {
  return process.env.HOME || process.env.USERPROFILE || homedir();
}

export const BUN_BIN_DIR = join(userHome(), ".bun", "bin");

/** Absolute path to where the bun binary lives under ~/.bun/bin (.exe on Windows). */
export function bunBinaryPath() {
  return join(BUN_BIN_DIR, IS_WINDOWS ? "bun.exe" : "bun");
}

/**
 * True when an executable `bun` file is on the current PATH.
 *
 * This only looks; it does not run `bun --version`. That probe cost every MCP
 * start and CLI run one extra bun process (about 15 to 30 ms, blocking) to
 * re-confirm a file this lookup already found. A bun that is present but
 * cannot run now fails at the real spawn, where the launchers report it.
 */
export function hasBun() {
  return resolveBunExecutable({ includeUserBin: false }) !== null;
}

/**
 * If ~/.bun/bin exists on disk, prepend it to process.env.PATH (only if not
 * already present). Safe to call multiple times. No-op if the dir is missing.
 */
export function prependBunToPath() {
  if (!existsSync(BUN_BIN_DIR)) return;
  const current = process.env.PATH || "";
  const parts = current.split(delimiter);
  if (!parts.includes(BUN_BIN_DIR)) {
    process.env.PATH = `${BUN_BIN_DIR}${delimiter}${current}`;
  }
}

/**
 * Returns the absolute path to the bun binary on disk if it exists there,
 * otherwise null. Used by doctor to distinguish "missing" from
 * "installed-but-not-on-PATH".
 */
export function bunBinaryOnDisk() {
  const p = bunBinaryPath();
  return existsSync(p) ? p : null;
}

// Extensions spawnable without a shell. PATHEXT would also launch cmd and bat
// shims. Those need a shell, so this search skips them and uses bun.exe.
const BUN_EXE_NAMES = IS_WINDOWS ? ["bun.exe", "bun.com"] : ["bun"];

/** True for a regular file this process may execute (any regular file on Windows). */
function isExecutableFile(path) {
  try {
    if (!statSync(path).isFile()) return false;
    if (IS_WINDOWS) return true;
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Absolute path to the bun executable, or null when none is reachable.
 * Searches the directories on process.env.PATH in order, then ~/.bun/bin —
 * the same places execvp would look, except the search happens up front and
 * the winner is invoked by its absolute path instead of relying on the
 * child's PATH lookup.
 *
 * Pass `includeUserBin: false` to check PATH only (e.g. when deciding
 * whether ~/.bun/bin needs to be installed to or prepended).
 */
export function resolveBunExecutable({ includeUserBin = true } = {}) {
  return findExecutable(includeUserBin ? [BUN_BIN_DIR] : [], BUN_EXE_NAMES);
}

/**
 * First executable `<dir>/<name>` across the PATH directories in order, then
 * each `fallbackDirs` entry not already on PATH. `names` are tried in order
 * inside each directory. Returns the absolute path, or null.
 */
export function findExecutable(fallbackDirs, names) {
  const dirs = (process.env.PATH || "").split(delimiter).filter(Boolean);
  for (const dir of fallbackDirs) {
    if (!dirs.includes(dir)) dirs.push(dir);
  }
  for (const dir of dirs) {
    for (const name of names) {
      const candidate = resolve(dir, name);
      if (isExecutableFile(candidate)) return candidate;
    }
  }
  return null;
}

/** The fix line both node launchers print when bun is missing. */
export const BUN_INSTALL_FIX =
  "curl -fsSL https://bun.sh/install | bash   (Windows: irm bun.sh/install.ps1 | iex)  then open a new terminal";
