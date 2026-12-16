/** _hash — the one sha256-hex helper shared by servers, hooks and scripts. */
import { createHash } from "node:crypto";

/** Lowercase 64-char sha256 hex digest of `input`. */
export function sha256Hex(input: string | Uint8Array): string {
  return createHash("sha256").update(input).digest("hex");
}

/** Stable 8-char project hash from an absolute cwd path or canonical id. */
export function projectHash(input: string): string {
  return sha256Hex(input).slice(0, 8);
}
