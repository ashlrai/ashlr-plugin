/**
 * genome-cloud-pull — pull a cloud-built genome for the current repo.
 *
 * Called from hooks/session-start.ts as a best-effort, fire-and-forget step.
 * Never throws. Always exits 0 (when run as a script). The whole thing is
 * wrapped in a top-level try/catch so a network error or bad response can
 * never break session-start.
 *
 * Auth: reads ~/.ashlr/pro-token (file mode 0o600). Absent or empty → no-op.
 * Kill switch: ASHLR_CLOUD_GENOME_DISABLE=1 → silent no-op.
 *
 * Phase 7B MVP: assumes contentEncrypted=0 (plaintext sections).
 * Phase 7C will add per-user AES-GCM key negotiation.
 */

import { appendFileSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from "fs";
import { homedir } from "os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "path";
import { spawnSync } from "child_process";
import { createDecipheriv } from "crypto";
import { genomeIdPathSegment, isSafeGenomeId } from "../servers/_genome-id.ts";
import { projectHash } from "../servers/_embed-calibration.ts";
import { readProTokenFile } from "../servers/_pro.ts";
import { ashlrDir } from "../servers/_ashlr-config.ts";
import { debugEnabled, formatError } from "./lib/cli-errors.ts";

const API_URL = process.env["ASHLR_API_URL"] ?? "https://api.ashlr.ai";
const ASHLR_DIR = ashlrDir(homedir());

// ---------------------------------------------------------------------------
// URL canonicalization — must match Phase 7B.4 server-side rules exactly.
// ---------------------------------------------------------------------------

/**
 * Normalize a git remote URL to a canonical https form:
 *   - lowercase host + path
 *   - strip trailing .git
 *   - strip trailing /
 *   - convert ssh `git@github.com:foo/bar` → `https://github.com/foo/bar`
 *
 * Exported so tests and server-side can share the same fixture.
 */
export function canonicalizeRepoUrl(raw: string): string {
  let url = raw.trim();

  // Convert SSH shorthand: git@github.com:owner/repo[.git]
  const sshMatch = url.match(/^git@([^:]+):(.+)$/);
  if (sshMatch) {
    url = `https://${sshMatch[1]}/${sshMatch[2]}`;
  }

  // Lowercase everything
  url = url.toLowerCase();

  // Strip trailing / first, then .git, then trailing / again
  // (handles cases like "repo.git/" where slash comes after .git)
  url = url.replace(/\/+$/, "");
  if (url.endsWith(".git")) {
    url = url.slice(0, -4);
  }
  url = url.replace(/\/+$/, "");

  return url;
}

/**
 * The trimmed `origin` remote URL of the repo at `cwd`, or null when git
 * exits non-zero or prints nothing. `spawn` is injectable for tests; a throw
 * from it propagates so each caller keeps its own fail-open handling.
 */
export function readOriginUrl(cwd: string, spawn: typeof spawnSync = spawnSync): string | null {
  const res = spawn("git", ["remote", "get-url", "origin"], {
    cwd,
    timeout: 2000,
    encoding: "utf-8",
  });
  if (res.status !== 0 || !res.stdout) return null;
  return (res.stdout as string).trim();
}

/** Marker file a completed cloud pull writes inside the genome dir; it names the genome id. */
export const CLOUD_GENOME_MARKER = ".ashlr-cloud-genome";

/** `~/.ashlr/genomes/<hash>` for a canonical repo URL: where cloud pull writes and sync looks. */
export function cloudGenomeDir(home: string, canonUrl: string): string {
  return join(home, ".ashlr", "genomes", projectHash(canonUrl));
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

interface GenomeFindResponse {
  genomeId: string;
  status: string;
  builtAt: string;
  visibility: string;
}

interface GenomeSection {
  path: string;
  content: string;
  vclock: number;
  // Backend returns snake_case `content_encrypted`; accept both for safety.
  content_encrypted?: number;
  contentEncrypted?: number;
}

interface GenomePullResponse {
  sections: GenomeSection[];
  // Backend returns `serverSeqNum` (not `serverSeq`) at the top level.
  serverSeqNum?: number;
  serverSeq?: number;
}

interface CloudGenomeMarker {
  repoUrl: string;
  genomeId: string;
  builtAt: string;
  pulledAt: string;
  serverSeq: number;
}

/**
 * Join a server-supplied section path under `root`, or null when it escapes
 * (absolute paths, ".." segments, drive-letter tricks). A hostile pull
 * response must never write outside the genome cache dir.
 */
function sectionPathInside(root: string, sectionPath: string): string | null {
  const resolved = resolve(root, sectionPath);
  const rel = relative(root, resolved);
  if (!rel || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return null;
  return resolved;
}

/**
 * Decrypt a section encrypted by encryptWithUserKey (nonce|tag|ct, base64).
 * rawKey is the 32-byte Buffer from the user genome-key endpoint.
 */
function decryptSection(encryptedBase64: string, rawKey: Buffer): string {
  const buf = Buffer.from(encryptedBase64, "base64");
  const nonce = buf.subarray(0, 12);
  const tag = buf.subarray(12, 28);
  const ct = buf.subarray(28);
  const decipher = createDecipheriv("aes-256-gcm", rawKey, nonce);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]).toString("utf8");
}

/**
 * Fetch the per-user genome key from the server and cache it at
 * ~/.ashlr/genome-key (mode 0o600). Returns the raw 32-byte Buffer,
 * or null if the request fails.
 */
async function fetchAndCacheGenomeKey(
  token: string,
  home: string,
  doFetch: FetchFn,
  apiUrl: string = API_URL,
): Promise<Buffer | null> {
  const keyPath = join(home, ".ashlr", "genome-key");

  // Try cached copy first
  try {
    const cached = readFileSync(keyPath, "utf-8").trim();
    if (cached) return Buffer.from(cached, "base64");
  } catch {
    // not cached yet
  }

  try {
    const res = await doFetch(`${apiUrl}/user/genome-key`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return null;
    const body = await res.json() as { key?: string };
    if (!body.key) return null;
    // Cache to disk at 0o600
    writeFileSync(keyPath, body.key, { encoding: "utf-8", mode: 0o600 });
    try { chmodSync(keyPath, 0o600); } catch { /* best-effort */ }
    return Buffer.from(body.key, "base64");
  } catch {
    return null;
  }
}

function emitEvent(event: Record<string, unknown>, ashlrDir: string = ASHLR_DIR): void {
  try {
    const logPath = join(ashlrDir, "session-log.jsonl");
    appendFileSync(logPath, JSON.stringify({ ts: new Date().toISOString(), ...event }) + "\n");
  } catch {
    /* log is decoration — never throw */
  }
}

// ---------------------------------------------------------------------------
// Main pull function
// ---------------------------------------------------------------------------

/**
 * Pull the cloud genome for the current repo into ~/.ashlr/genomes/<hash>/.
 *
 * Semantics:
 *  - No-op (silent) when: kill switch set, no pro-token, not a git repo,
 *    no remote, API 404, network error.
 *  - Logs one line to stderr when genome is still building.
 *  - Writes sections + marker file on success.
 *
 * @param opts - Dependency injection for testing (cwd, fetch, spawnSync).
 */
type FetchFn = (url: string | URL | Request, init?: RequestInit) => Promise<Response>;

export async function runCloudPull(opts?: {
  cwd?: string;
  fetchFn?: FetchFn;
  spawnFn?: typeof spawnSync;
  home?: string;
  /** Override the API base URL (default: ASHLR_API_URL env or https://api.ashlr.ai). */
  apiUrl?: string;
}): Promise<void> {
  try {
    // Kill switch
    if (process.env["ASHLR_CLOUD_GENOME_DISABLE"] === "1") return;

    const home = opts?.home ?? homedir();
    const cwd = opts?.cwd ?? process.cwd();
    const doFetch: FetchFn = opts?.fetchFn ?? fetch;
    const doSpawn = opts?.spawnFn ?? spawnSync;
    // Allow tests (and future CLI callers) to override the endpoint.
    const apiUrl = opts?.apiUrl ?? API_URL;

    // Read pro-token; missing, empty or unreadable → silent exit.
    const token = readProTokenFile(home);
    if (!token) return;

    // Get git remote
    let rawRemote: string | null;
    try {
      rawRemote = readOriginUrl(cwd, doSpawn);
    } catch {
      return; // not a git repo → silent exit
    }
    if (!rawRemote) return;

    const canonUrl = canonicalizeRepoUrl(rawRemote);
    const genomeDir = cloudGenomeDir(home, canonUrl);

    // Find genome by repo URL
    let findRes: Response;
    try {
      findRes = await doFetch(
        `${apiUrl}/genome/personal/find?repo_url=${encodeURIComponent(canonUrl)}`,
        { headers: { Authorization: `Bearer ${token}` } },
      );
    } catch {
      return; // network error → silent exit
    }

    if (findRes.status === 404) return; // no genome for this repo → silent exit
    if (!findRes.ok) return; // other error → silent exit

    const findData = (await findRes.json()) as GenomeFindResponse;
    const { genomeId, status, builtAt } = findData;

    // genomeId is server-supplied — it becomes a URL path segment below and
    // lands in the marker file, so a malformed value is a rejected response.
    if (!isSafeGenomeId(genomeId)) return;

    if (status !== "ready") {
      process.stderr.write(
        "[ashlr] cloud genome is still being built\n  why: the first upload has not finished processing on the server\n  fix: nothing needed — it is pulled at your next session start\n",
      );
      return;
    }

    // Pull sections
    let pullRes: Response;
    try {
      pullRes = await doFetch(
        `${apiUrl}/genome/${genomeIdPathSegment(genomeId)}/pull?since=0`,
        { headers: { Authorization: `Bearer ${token}` } },
      );
    } catch {
      return; // network error → silent exit
    }
    if (!pullRes.ok) return;

    const pullData = (await pullRes.json()) as GenomePullResponse;
    const { sections } = pullData;
    // Normalize: backend emits `serverSeqNum`; tolerate both spellings.
    const serverSeq = pullData.serverSeqNum ?? pullData.serverSeq ?? 0;

    // Write sections to disk
    mkdirSync(genomeDir, { recursive: true });

    // Fetch per-user key lazily — only if any section is encrypted
    // Normalize: backend emits `content_encrypted` (snake_case); tolerate both spellings.
    const hasEncrypted = sections.some((s) => (s.content_encrypted ?? s.contentEncrypted) === 1);
    let userKey: Buffer | null = null;
    if (hasEncrypted) {
      userKey = await fetchAndCacheGenomeKey(token, home, doFetch, apiUrl);
      if (!userKey) {
        process.stderr.write(
          "[ashlr] could not fetch the genome decryption key; encrypted sections were skipped\n  why: this machine has no registered key, or the key request failed\n  fix: run /ashlr-genome-keygen, ask a team admin to run /ashlr-genome-rewrap, then pull again\n",
        );
      }
    }

    for (const section of sections) {
      let content: string;
      if ((section.content_encrypted ?? section.contentEncrypted) === 1) {
        if (!userKey) continue; // skip — key unavailable
        try {
          content = decryptSection(section.content, userKey);
        } catch {
          process.stderr.write(
            `[ashlr] could not decrypt section ${section.path}; skipped\n  why: it was encrypted for a different key than this machine\'s\n  fix: run /ashlr-genome-keygen, ask a team admin to run /ashlr-genome-rewrap, then pull again\n`,
          );
          continue;
        }
      } else {
        content = section.content;
      }

      const sectionPath = sectionPathInside(genomeDir, section.path);
      if (!sectionPath) {
        process.stderr.write(
          `[ashlr] skipped section with unsafe path ${JSON.stringify(section.path)}\n  why: the path would write outside .ashlrcode/genome, so it was refused\n  fix: nothing written; report it at https://github.com/ashlrai/ashlr-plugin/issues if your team did not create it\n`,
        );
        continue;
      }
      // Use `dirname` instead of indexOf("/") — on Windows join() emits
      // backslashes so a slash-based split returns -1 and mkdir is skipped,
      // causing ENOENT on the subsequent writeFileSync.
      const sectionDir = dirname(sectionPath);
      if (sectionDir && sectionDir !== genomeDir) {
        mkdirSync(sectionDir, { recursive: true });
      }
      writeFileSync(sectionPath, content, "utf-8");
    }

    // Write marker file
    const marker: CloudGenomeMarker = {
      repoUrl: canonUrl,
      genomeId,
      builtAt,
      pulledAt: new Date().toISOString(),
      serverSeq,
    };
    writeFileSync(join(genomeDir, CLOUD_GENOME_MARKER), JSON.stringify(marker, null, 2), "utf-8");

    // Emit event
    emitEvent({
      event: "cloud_genome_pulled",
      genomeId,
      sections: sections.length,
    }, ashlrDir(home));
  } catch (err) {
    // Never propagate — session-start must always succeed.
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(`[ashlr] cloud genome pull failed: ${msg}\n  fix: your local genome is unchanged; check \`ashlr-plugin doctor\` — the pull retries at your next session start\n`);
  }
}

// ---------------------------------------------------------------------------
// Script entry point
// ---------------------------------------------------------------------------

if (import.meta.main) {
  try {
    await runCloudPull();
    process.exit(0);
  } catch (err) {
    process.stderr.write(formatError(err, debugEnabled(), "ashlr genome-cloud-pull"));
    process.exit(1);
  }
}
