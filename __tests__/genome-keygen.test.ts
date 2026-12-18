/**
 * Behavior tests for scripts/genome-keygen.ts — the script behind
 * /ashlr-genome-keygen. It generates an X25519 keypair for team-cloud genome
 * v2 and uploads the public half to the Ashlr server.
 *
 * Public contract pinned here:
 *   - --help/-h → usage on stderr, exit 0, no token read, no network
 *   - no ~/.ashlr/pro-token → actionable error, exit 2, no network
 *   - GET /user/me non-200 → actionable error, exit 3
 *   - local keypair + server pubkey in sync → "Already registered.", exit 0,
 *     no POST and no file write
 *   - --force → rotates: fresh keypair saved at
 *     ~/.ashlr/member-keys/<userId>.json (mode 0600) and POSTed with
 *     { pubkey, alg: "x25519-v1" }, exit 0
 *   - local absent or server absent → same generate+upload path
 *   - --dry-run → says what would happen, no POST, no file write, exit 0
 *   - upload failure → exit 3, but the keypair still lands on disk (documented
 *     behavior: the key exists locally even though the server rejected it)
 *   - every request carries `authorization: Bearer <trimmed token>`
 *   - ASHLR_API_URL / --endpoint pick the API root
 *
 * The server is a loopback Bun.serve stub; the script runs as a real
 * subprocess with HOME pointed at a temp dir.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { generateKeyPair, type StoredKeypair } from "../servers/_genome-crypto-v2";

const SCRIPT = resolve(import.meta.dir, "..", "scripts", "genome-keygen.ts");
const USER_ID = "u_test";
const TOKEN = "pro-token-canary-0123456789abcdef";

interface Hit {
  method: string;
  path: string;
  auth: string | null;
  body: string;
}

interface StubOpts {
  meStatus?: number;
  pubkeyStatus?: number;
  pubkey?: string;
  uploadStatus?: number;
}

interface Stub {
  root: string;
  hits: Hit[];
  stop: () => void;
}

const stubs: Stub[] = [];

function stubApi(opts: StubOpts = {}): Stub {
  const {
    meStatus = 200,
    pubkeyStatus = 200,
    pubkey = "srv-pubkey",
    uploadStatus = 200,
  } = opts;
  const hits: Hit[] = [];
  const srv = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url);
      const body = await req.text();
      hits.push({ method: req.method, path: url.pathname, auth: req.headers.get("authorization"), body });
      if (url.pathname === "/user/me") {
        if (meStatus !== 200) return new Response("nope", { status: meStatus });
        return Response.json({ userId: USER_ID, email: "t@example.com" });
      }
      if (url.pathname === "/user/genome-pubkey" && req.method === "GET") {
        if (pubkeyStatus !== 200) return new Response("not found", { status: pubkeyStatus });
        return Response.json({ pubkey, alg: "x25519-v1" });
      }
      if (url.pathname === "/user/genome-pubkey" && req.method === "POST") {
        if (uploadStatus !== 200) return new Response("server exploded", { status: uploadStatus });
        return Response.json({ ok: true });
      }
      return new Response("unexpected", { status: 500 });
    },
  });
  const stub = { root: `http://127.0.0.1:${srv.port}`, hits, stop: () => srv.stop(true) };
  stubs.push(stub);
  return stub;
}

let home: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "ashlr-keygen-"));
  mkdirSync(join(home, ".ashlr"), { recursive: true });
});

afterEach(() => {
  while (stubs.length) stubs.pop()!.stop();
  rmSync(home, { recursive: true, force: true });
});

function writeToken(token = TOKEN): void {
  writeFileSync(join(home, ".ashlr", "pro-token"), `  ${token}\n`);
}

function keypairPath(userId = USER_ID): string {
  return join(home, ".ashlr", "member-keys", `${userId}.json`);
}

function seedKeypair(kp: StoredKeypair): void {
  mkdirSync(join(home, ".ashlr", "member-keys"), { recursive: true });
  writeFileSync(keypairPath(kp.userId), JSON.stringify(kp, null, 2));
}

function readStored(userId = USER_ID): StoredKeypair {
  return JSON.parse(readFileSync(keypairPath(userId), "utf-8")) as StoredKeypair;
}

function makeStored(userId = USER_ID): StoredKeypair {
  const { publicKey, privateKey } = generateKeyPair();
  return { userId, publicKey, privateKey, alg: "x25519-v1", createdAt: new Date().toISOString() };
}

// Async spawn, not spawnSync: a sync spawn blocks this process's event loop,
// and the loopback stub server needs that loop to accept the connection.
async function run(args: string[], env: Record<string, string> = {}) {
  const proc = Bun.spawn({
    cmd: [process.execPath, "run", SCRIPT, ...args],
    env: {
      PATH: process.env.PATH ?? "",
      HOME: home,
      USERPROFILE: home,
      NO_COLOR: "1",
      ...env,
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { code, stdout, stderr };
}

describe("genome-keygen", () => {
  test("--help prints usage to stderr, exits 0, touches nothing", async () => {
    const s = stubApi();
    const res = await run(["--help", "--endpoint", s.root]);
    expect(res.code).toBe(0);
    expect(res.stderr).toContain("Usage: /ashlr-genome-keygen");
    expect(res.stderr).toContain("--force");
    expect(res.stderr).toContain("--dry-run");
    expect(res.stderr).toContain("--endpoint");
    // help short-circuits before the token check and any network call.
    expect(s.hits).toHaveLength(0);
    expect(existsSync(keypairPath())).toBe(false);
  });

  test("no pro-token → actionable not-signed-in error, exit 2, no network", async () => {
    const s = stubApi();
    const res = await run(["--endpoint", s.root]);
    expect(res.code).toBe(2);
    expect(res.stderr).toContain("not signed in");
    expect(res.stderr).toContain("ashlr genome-keygen");
    expect(s.hits).toHaveLength(0);
  });

  test("/user/me failure → actionable account-lookup error, exit 3", async () => {
    const s = stubApi({ meStatus: 401 });
    writeToken();
    const res = await run(["--endpoint", s.root]);
    expect(res.code).toBe(3);
    expect(res.stderr).toContain("ashlr genome-keygen");
    expect(s.hits).toHaveLength(1);
    expect(s.hits[0]).toMatchObject({ method: "GET", path: "/user/me", auth: `Bearer ${TOKEN}` });
  });

  test("local keypair + server pubkey in sync → Already registered, exit 0, no POST", async () => {
    const stored = makeStored();
    seedKeypair(stored);
    const s = stubApi({ pubkey: stored.publicKey });
    writeToken();

    const res = await run(["--endpoint", s.root]);
    expect(res.code).toBe(0);
    expect(res.stdout).toContain("Already registered.");
    expect(res.stdout).toContain(stored.publicKey);
    expect(res.stdout).toContain("x25519-v1");
    // Only the two lookups — no upload.
    expect(s.hits.map((h) => `${h.method} ${h.path}`)).toEqual([
      "GET /user/me",
      "GET /user/genome-pubkey",
    ]);
    expect(readStored().privateKey).toBe(stored.privateKey);
  });

  test("--force rotates: fresh keypair saved locally and uploaded", async () => {
    const stored = makeStored();
    seedKeypair(stored);
    const s = stubApi({ pubkey: stored.publicKey });
    writeToken();

    const res = await run(["--force", "--endpoint", s.root]);
    expect(res.code).toBe(0);
    expect(res.stdout).toContain("Generated X25519 keypair.");

    const post = s.hits.find((h) => h.method === "POST");
    expect(post).toBeTruthy();
    expect(post!.path).toBe("/user/genome-pubkey");
    expect(post!.auth).toBe(`Bearer ${TOKEN}`);
    const body = JSON.parse(post!.body) as { pubkey: string; alg: string };
    expect(body.alg).toBe("x25519-v1");
    // The rotation must actually produce a different key.
    expect(body.pubkey).not.toBe(stored.publicKey);

    const now = readStored();
    expect(now.publicKey).toBe(body.pubkey);
    expect(now.privateKey).not.toBe(stored.privateKey);
    expect(now.alg).toBe("x25519-v1");
  });

  test("no local key and none on the server → generates, saves 0600, uploads", async () => {
    const s = stubApi({ pubkeyStatus: 404 });
    writeToken();

    const res = await run(["--endpoint", s.root]);
    expect(res.code).toBe(0);
    expect(res.stdout).toContain("Generated X25519 keypair.");
    expect(res.stdout).toContain("pubkey:");
    expect(res.stdout).toContain("alg:    x25519-v1");

    const path = keypairPath();
    expect(existsSync(path)).toBe(true);
    const stored = readStored();
    expect(stored.userId).toBe(USER_ID);
    expect(stored.alg).toBe("x25519-v1");
    if (process.platform !== "win32") {
      expect(statSync(path).mode & 0o777).toBe(0o600);
    }

    const post = s.hits.find((h) => h.method === "POST");
    expect(post).toBeTruthy();
    expect(JSON.parse(post!.body)).toEqual({ pubkey: stored.publicKey, alg: "x25519-v1" });
    // The bearer token went out on every request, trimmed.
    for (const h of s.hits) expect(h.auth).toBe(`Bearer ${TOKEN}`);
  });

  test("local key exists but server has none → regenerates and uploads", async () => {
    const stored = makeStored();
    seedKeypair(stored);
    const s = stubApi({ pubkeyStatus: 404 });
    writeToken();

    const res = await run(["--endpoint", s.root]);
    expect(res.code).toBe(0);
    expect(res.stdout).toContain("Generated X25519 keypair.");
    expect(s.hits.some((h) => h.method === "POST")).toBe(true);
  });

  test("--dry-run prints the plan, writes nothing, posts nothing", async () => {
    const s = stubApi({ pubkeyStatus: 404 });
    writeToken();

    const res = await run(["--dry-run", "--endpoint", s.root]);
    expect(res.code).toBe(0);
    expect(res.stderr).toContain("--dry-run");
    expect(res.stderr).toContain("X25519");
    expect(existsSync(keypairPath())).toBe(false);
    expect(s.hits.every((h) => h.method === "GET")).toBe(true);
  });

  test("upload failure → exit 3 but the generated keypair stays on disk", async () => {
    const s = stubApi({ pubkeyStatus: 404, uploadStatus: 500 });
    writeToken();

    const res = await run(["--endpoint", s.root]);
    expect(res.code).toBe(3);
    expect(res.stderr).toContain("ashlr genome-keygen");
    // Contract documented in the error's `why`: the key was saved so the next
    // run can retry the upload.
    expect(existsSync(keypairPath())).toBe(true);
    const stored = readStored();
    expect(stored.userId).toBe(USER_ID);
  });

  test("ASHLR_API_URL picks the API root when --endpoint is absent", async () => {
    const s = stubApi({ pubkey: "x", pubkeyStatus: 404 });
    writeToken();
    const res = await run([], { ASHLR_API_URL: s.root });
    expect(res.code).toBe(0);
    expect(s.hits.length).toBeGreaterThan(0);
    expect(s.hits[0]!.path).toBe("/user/me");
  });
});
