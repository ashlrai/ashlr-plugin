/** _hash — the one sha256-hex helper shared by servers, hooks and scripts. */
import { createHash, randomBytes } from "node:crypto";

/** Lowercase 64-char sha256 hex digest of `input`. */
export function sha256Hex(input: string | Uint8Array): string {
  return createHash("sha256").update(input).digest("hex");
}

/** Short random hex id (8 chars) for in-process job/process tracking. */
export function newId(): string {
  return randomBytes(4).toString("hex");
}
