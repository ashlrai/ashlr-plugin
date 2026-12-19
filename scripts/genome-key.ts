#!/usr/bin/env bun
/**
 * genome-key.ts — CLI for managing team genome encryption keys.
 *
 * Usage:
 *   bun run scripts/genome-key.ts generate <genomeId>
 *   bun run scripts/genome-key.ts export   <genomeId>
 *   bun run scripts/genome-key.ts import   <genomeId>          (key from stdin: paste, or pipe it)
 *   bun run scripts/genome-key.ts rotate   <genomeId>
 *
 * Keys are stored at ~/.ashlr/team-keys/<genomeId>.key (mode 0600, 32 raw bytes).
 * Export/import uses base32 (RFC 4648) for human-friendly sharing over Signal,
 * 1Password, etc. `import` reads the key from stdin (hidden when typed or
 * pasted at a terminal) so it never lands in argv or shell history. A key
 * given as a third argument still works but prints a warning.
 *
 * Key rotation procedure:
 *   1. Reads all sections from the remote genome via the API.
 *   2. Decrypts each section with the current key.
 *   3. Generates a new key, encrypts all sections with it.
 *   4. Pushes all re-encrypted sections to the remote.
 *   5. Saves the new key file.
 *   After rotation, share the new key with all team members via a secure channel.
 *   Members who do not receive the new key will be unable to decrypt future sections.
 */

import {
  generateKey,
  keyFilePath,
  loadKey,
  saveKey,
  encryptSection,
  decryptSection,
  serializeBlob,
  parseBlob,
  encodeBase32,
  decodeBase32,
} from "../servers/_genome-crypto.ts";
import { genomeIdPathSegment, isSafeGenomeId } from "../servers/_genome-id.ts";
import { formatCliError, suggestCommand, type CliErrorParts } from "./lib/cli-errors.ts";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const NAME = "ashlr genome-key";
const SCRIPT = "bun run scripts/genome-key.ts";
const COMMANDS = ["generate", "export", "import", "rotate"] as const;

function die(parts: CliErrorParts): never {
  process.stderr.write(formatCliError(parts, NAME));
  process.exit(1);
}

function aborted(): never {
  process.stderr.write(`${NAME}: aborted, nothing was changed\n`);
  process.exit(1);
}

const noKey = (genomeId: string, why: string): CliErrorParts => ({
  what: `no team key for genome ${genomeId} (looked in ${keyFilePath(genomeId)})`,
  why,
  fix: `${SCRIPT} import ${genomeId}   (paste the key a teammate exported), or start a new key: ${SCRIPT} generate ${genomeId}`,
});

const badKey = (detail: string): CliErrorParts => ({
  what: `that is not a valid team genome key (${detail})`,
  why: "the key was cut off or mistyped while copying; nothing was saved",
  fix: "ask the teammate to rerun export, copy the whole line between the === markers, and import it again",
});

/** An upstream error body may echo credentials or encrypted section data. */
function syncFailed(step: string, status: number): CliErrorParts {
  const auth = status === 401 || status === 403;
  return {
    what: `${step} failed: HTTP ${status}`,
    why: auth ? "the server did not accept ASHLR_PRO_TOKEN" : "the genome server could not complete the request",
    fix: auth
      ? "run /ashlr-upgrade to sign in again and export the new ASHLR_PRO_TOKEN"
      : "check your connection and the status of any uploaded batches before retrying rotation",
  };
}

function info(msg: string): void {
  process.stdout.write(`${msg}\n`);
}

async function promptConfirm(question: string): Promise<boolean> {
  process.stdout.write(`${question} [y/N] `);
  // Use process.stdin — works on Windows, macOS, and Linux without /dev/tty.
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    const onData = (c: Buffer) => {
      chunks.push(c);
      const s = Buffer.concat(chunks).toString("utf-8");
      if (s.includes("\n") || s.includes("\r")) {
        process.stdin.removeListener("data", onData);
        process.stdin.pause();
        const answer = s.trim().toLowerCase();
        resolve(answer === "y" || answer === "yes");
      }
    };
    process.stdin.resume();
    process.stdin.setEncoding("utf-8");
    process.stdin.on("data", onData);
    process.stdin.once("end", () => resolve(false));
  });
}

/**
 * Read one key line from stdin. At a terminal the input is not echoed (raw
 * mode); piped input is read to the first newline. The key never touches
 * argv, the environment or any output.
 */
async function readKeyFromStdin(): Promise<string> {
  const stdin = process.stdin;
  const tty = stdin.isTTY === true && typeof stdin.setRawMode === "function";
  if (tty) process.stderr.write("Paste the team genome key, then press Enter (input is hidden): ");
  return new Promise((resolve) => {
    let buf = "";
    const finish = () => {
      stdin.removeListener("data", onData);
      stdin.removeListener("end", finish);
      if (tty) {
        stdin.setRawMode(false);
        process.stderr.write("\n");
      }
      stdin.pause();
      resolve(buf.trim());
    };
    const onData = (chunk: Buffer | string) => {
      for (const ch of String(chunk)) {
        if (ch === "\n" || ch === "\r") return finish();
        if (tty && ch === "\u0003") {
          stdin.setRawMode(false);
          process.stderr.write("\n");
          process.exit(130);
        }
        if (tty && (ch === "\u007f" || ch === "\b")) {
          buf = buf.slice(0, -1);
          continue;
        }
        buf += ch;
      }
    };
    if (tty) stdin.setRawMode(true);
    stdin.setEncoding("utf-8");
    stdin.on("data", onData);
    stdin.once("end", finish);
    stdin.resume();
  });
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

async function cmdGenerate(genomeId: string): Promise<void> {
  const existing = await loadKey(genomeId);
  if (existing) {
    const ok = await promptConfirm(
      `A key already exists at ${keyFilePath(genomeId)}. Overwrite?`,
    );
    if (!ok) aborted();
  }
  const key = generateKey();
  await saveKey(genomeId, key);
  info(`Key generated and saved to ${keyFilePath(genomeId)} (mode 0600).`);
  info(`Share it with team members using: bun run scripts/genome-key.ts export ${genomeId}`);
}

async function cmdExport(genomeId: string): Promise<void> {
  const key = await loadKey(genomeId);
  if (!key) die(noKey(genomeId, "export prints a key saved on this machine, and none is saved for this genome"));

  const ok = await promptConfirm(
    "This will print your team encryption key to stdout. Only share over a secure channel (Signal, 1Password, etc.). Continue?",
  );
  if (!ok) aborted();

  const encoded = encodeBase32(key);
  info("");
  info("=== TEAM GENOME KEY (keep secret) ===");
  info(encoded);
  info("=====================================");
  info("");
  info("Share this with team members. They import it with:");
  info(`  bun run scripts/genome-key.ts import ${genomeId}`);
  info("  (then paste the key; or pipe it in, e.g. from a password manager CLI)");
}

async function cmdImport(genomeId: string, base32Key: string): Promise<void> {
  let key: Buffer;
  try {
    key = decodeBase32(base32Key);
  } catch (err) {
    // The decoder's message quotes the offending character; never echo key material.
    void err;
    die(badKey("not base32"));
  }
  if (key.length !== 32) {
    die(badKey(`decodes to ${key.length} bytes, expected 32`));
  }
  await saveKey(genomeId, key);
  info(`Key imported and saved to ${keyFilePath(genomeId)} (mode 0600).`);
}

async function cmdRotate(genomeId: string): Promise<void> {
  const apiUrl   = process.env["ASHLR_API_URL"]        ?? "https://api.ashlr.ai";
  const proToken = process.env["ASHLR_PRO_TOKEN"]      ?? "";
  if (!proToken) {
    die({
      what: "ASHLR_PRO_TOKEN is not set",
      why: "rotate re-encrypts every synced section, so it must pull and push them with your sign-in token",
      fix: `run /ashlr-upgrade to sign in, export ASHLR_PRO_TOKEN in this shell, then: ${SCRIPT} rotate ${genomeId}`,
    });
  }

  const currentKey = await loadKey(genomeId);
  if (!currentKey) die(noKey(genomeId, "rotate must decrypt the existing sections with the current key"));

  info(`Rotating key for genome ${genomeId}...`);
  info("Step 1/4: Fetching all sections from remote...");

  const pullRes = await fetch(`${apiUrl}/genome/${genomeIdPathSegment(genomeId)}/pull?since=0`, {
    headers: { Authorization: `Bearer ${proToken}` },
  });
  if (!pullRes.ok) die(syncFailed("pull", pullRes.status));

  const pullData = await pullRes.json() as {
    sections: Array<{ path: string; content: string; content_encrypted: boolean; vclock: Record<string, number> }>;
  };

  info(`Step 2/4: Decrypting ${pullData.sections.length} section(s) with current key...`);
  const decrypted: Array<{ path: string; plaintext: string; vclock: Record<string, number> }> = [];
  for (const sec of pullData.sections) {
    if (!sec.content_encrypted) {
      // Plaintext section — carry forward as-is
      decrypted.push({ path: sec.path, plaintext: sec.content, vclock: sec.vclock });
      continue;
    }
    try {
      const blob      = parseBlob(sec.content);
      const plaintext = decryptSection(blob, currentKey);
      decrypted.push({ path: sec.path, plaintext, vclock: sec.vclock });
    } catch {
      process.stderr.write(formatCliError({
        what: `could not decrypt ${sec.path}; it is left out of the rotation`,
        why: "it was encrypted with a different key than the one on this machine, or the stored blob is corrupt",
        fix: `the remote copy keeps its old encryption: have a teammate who can read it export their key, import it with ${SCRIPT} import ${genomeId}, and rotate again`,
      }, NAME));
    }
  }

  info("Step 3/4: Generating new key and re-encrypting sections...");
  const newKey = generateKey();
  const reencrypted = decrypted.map((sec) => ({
    path:    sec.path,
    content: serializeBlob(encryptSection(sec.plaintext, newKey)),
    vclock:  sec.vclock,
  }));

  if (reencrypted.length > 0) {
    info(`Step 4/4: Pushing ${reencrypted.length} re-encrypted section(s)...`);
    const clientId = `genome-key-rotate-${process.pid}`;
    // Push in batches of 10 (rate limit)
    for (let i = 0; i < reencrypted.length; i += 10) {
      const batch = reencrypted.slice(i, i + 10);
      const pushRes = await fetch(`${apiUrl}/genome/${genomeIdPathSegment(genomeId)}/push`, {
        method:  "POST",
        headers: { Authorization: `Bearer ${proToken}`, "Content-Type": "application/json" },
        body:    JSON.stringify({ clientId, sections: batch }),
      });
      if (!pushRes.ok) die(syncFailed(`push of batch ${i / 10 + 1}`, pushRes.status));
    }
  } else {
    info("Step 4/4: No sections to push.");
  }

  await saveKey(genomeId, newKey);
  info(`\nRotation complete. New key saved to ${keyFilePath(genomeId)} (mode 0600).`);
  info("IMPORTANT: Share the new key with all active team members:");
  info(`  bun run scripts/genome-key.ts export ${genomeId}`);
  info("Team members who do not receive the new key will be unable to read future encrypted sections.");
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

const [,, command, genomeId, ...rest] = process.argv;

if (!command || !genomeId) {
  const known = command && (COMMANDS as readonly string[]).includes(command);
  die({
    what: known ? `${command} needs a genome id` : command ? `unknown command ${JSON.stringify(command)}` : "no command was given",
    why: `usage is ${SCRIPT} <${COMMANDS.join("|")}> <genome-id>; the id is the repo's team genome (import reads the key from stdin)`,
    fix: `${SCRIPT} ${known ? command : (command && suggestCommand(command, COMMANDS)) || "generate"} <genome-id>   (for example: my-team-repo)`,
  });
}

// genomeId is a CLI arg — it becomes a filename under team-keys/ and a URL
// path segment, so reject anything that isn't a safe identifier up front.
if (!isSafeGenomeId(genomeId)) {
  die({
    what: `invalid genome id ${JSON.stringify(genomeId)}`,
    why: "the id becomes a file name and a URL segment, so only letters, digits, '.', '_' and '-' are allowed (max 128 chars)",
    fix: `${SCRIPT} ${command} <genome-id>   (for example: my-team-repo)`,
  });
}

switch (command) {
  case "generate":
    await cmdGenerate(genomeId);
    break;
  case "export":
    await cmdExport(genomeId);
    break;
  case "import": {
    let b32 = rest[0];
    if (b32) {
      process.stderr.write(
        "warning: a key passed as an argument is visible to other local users (ps) and is kept in shell history. " +
        `Next time run \`bun run scripts/genome-key.ts import ${genomeId}\` and paste or pipe the key on stdin.\n`,
      );
    } else {
      b32 = await readKeyFromStdin();
    }
    if (!b32) {
      die({
        what: "no key given",
        why: "import reads the key from stdin and got an empty line",
        fix: `${SCRIPT} import ${genomeId}   then paste the key and press Enter (or pipe it in from a password manager CLI)`,
      });
    }
    await cmdImport(genomeId, b32);
    break;
  }
  case "rotate":
    await cmdRotate(genomeId);
    break;
  default: {
    const near = suggestCommand(command, COMMANDS);
    die({
      what: `unknown command "${command}"`,
      why: `genome-key knows ${COMMANDS.join(", ")}`,
      fix: `${SCRIPT} ${near ?? `<${COMMANDS.join("|")}>`} ${genomeId}`,
    });
  }
}
