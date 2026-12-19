/**
 * locus-resolve.ts — locate the `locus` CLI ourselves instead of letting
 * child_process search PATH at exec time (Sonar S4036). The lookup mirrors
 * execvp semantics — PATH directories in order — then falls back to the
 * standard install locations, and the winner is spawned by absolute path.
 *
 * The PATH walk is the shared `findExecutable` in scripts/bun-resolve.mjs,
 * which does the same for `bun`.
 */
import { platform } from "node:os";
import { join } from "node:path";

import { findExecutable, userHome } from "./bun-resolve.mjs";

const IS_WINDOWS = platform() === "win32";
// `.cmd`/`.bat` shims are intentionally excluded: exec'ing them requires a
// shell, which is a worse trade than skipping that PATH entry.
const LOCUS_EXE_NAMES = IS_WINDOWS ? ["locus.exe", "locus.com"] : ["locus"];

/** `cargo install` / package-manager locations searched after PATH. */
function fallbackDirs(): string[] {
  const dirs = [join(userHome(), ".cargo", "bin"), join(userHome(), ".local", "bin")];
  if (!IS_WINDOWS) dirs.push("/usr/local/bin", "/opt/homebrew/bin");
  return dirs;
}

/** Absolute path to the locus executable, or null when none is reachable. */
export function resolveLocusExecutable(): string | null {
  return findExecutable(fallbackDirs(), LOCUS_EXE_NAMES);
}
