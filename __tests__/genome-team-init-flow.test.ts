/**
 * Behavior tests for scripts/genome-team-init.ts, the script behind
 * /ashlr-genome-team-init. The existing genome-team-init.test.ts covers only
 * two private helpers; this file drives the real script as a subprocess against
 * a loopback Bun.serve stub of the Ashlr API and pins the public contract:
 *
 *   init:      exit 2 when signed out / no keypair / no origin remote / not on
 *              the Team plan, exit 3 on account or server errors; on success
 *              the DEK envelope is wrapped to the caller's own public key
 *              (recoverable with their private key) and .cloud-id is written.
 *              A malformed server genome id or a failed envelope upload leaves
 *              no .cloud-id behind. An existing .cloud-id is a no-op without
 *              --force.
 *   --wrap-all: re-wraps the recovered team DEK for every member that has a
 *              pubkey, skips (and names) those without, refuses a missing or
 *              poisoned .cloud-id, and exits 3 when any envelope upload fails
 *              so automation can tell a partial run from a complete one.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";

import {
  ENVELOPE_ALG,
  generateKeyPair,
  unwrapDek,
  wrapDek,
  type StoredKeypair,
} from "../servers/_genome-crypto-v2";

const SCRIPT = resolve(import.meta.dir, "..", "scripts", "genome-team-init.ts");
const USER_ID = "u_admin";
const TOKEN = "pro-token-canary-0123456789abcdef";
const GENOME_ID = "gen_123";
const REPO_URL = "https://github.com/acme/widgets.git";

interface Hit {
  method: string;
  path: string;
  auth: string | null;
  json: any;
}

interface Member {
  userId: string;
  email: string;
  role: string;
  pubkey: string | null;
  alg: string | null;
}

interface StubOpts {
  meStatus?: number;
  initStatus?: number;
  genomeId?: string;
  envelopePostStatus?: (memberUserId: string) => number;
  /** Envelope the server returns for GET key-envelope (wrap-all path). */
  ownEnvelope?: string;
  members?: Member[];
}

interface Stub {
  root: string;
  hits: Hit[];
  stop: () => void;
}

const stubs: Stub[] = [];

function stubApi(opts: StubOpts = {}): Stub {
  const hits: Hit[] = [];
  const srv = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url);
      const text = await req.text();
      let json: any = null;
      try { json = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
      hits.push({ method: req.method, path: url.pathname, auth: req.headers.get("authorization"), json });
      if (url.pathname === "/user/me") {
        if ((opts.meStatus ?? 200) !== 200) return new Response("nope", { status: opts.meStatus });
        return Response.json({ userId: USER_ID, email: "admin@example.com" });
      }
      if (url.pathname === "/genome/init" && req.method === "POST") {
        const status = opts.initStatus ?? 200;
        if (status !== 200) return new Response("denied", { status });
        return Response.json({ genomeId: opts.genomeId ?? GENOME_ID });
      }
      if (/^\/genome\/[^/]+\/key-envelope$/.test(url.pathname)) {
        if (req.method === "GET") {
          return Response.json({ wrappedDek: opts.ownEnvelope ?? "", alg: ENVELOPE_ALG });
        }
        const status = opts.envelopePostStatus?.(json?.memberUserId) ?? 200;
        return status === 200 ? Response.json({ ok: true }) : new Response("boom", { status });
      }
      if (/^\/genome\/[^/]+\/members$/.test(url.pathname)) {
        return Response.json({ members: opts.members ?? [] });
      }
      return new Response("unexpected", { status: 500 });
    },
  });
  const stub = { root: `http://127.0.0.1:${srv.port}`, hits, stop: () => srv.stop(true) };
  stubs.push(stub);
  return stub;
}

let home: string;
let repo: string;
let admin: StoredKeypair;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "ashlr-team-init-home-"));
  repo = mkdtempSync(join(tmpdir(), "ashlr-team-init-repo-"));
  mkdirSync(join(home, ".ashlr"), { recursive: true });
  admin = makeKeypair(USER_ID);
});

afterEach(() => {
  while (stubs.length) stubs.pop()!.stop();
  rmSync(home, { recursive: true, force: true });
  rmSync(repo, { recursive: true, force: true });
});

function makeKeypair(userId: string): StoredKeypair {
  const { publicKey, privateKey } = generateKeyPair();
  return { userId, publicKey, privateKey, alg: "x25519-v1", createdAt: new Date().toISOString() };
}

function signIn(): void {
  writeFileSync(join(home, ".ashlr", "pro-token"), `${TOKEN}\n`);
}

function seedKeypair(kp: StoredKeypair = admin): void {
  mkdirSync(join(home, ".ashlr", "member-keys"), { recursive: true });
  writeFileSync(join(home, ".ashlr", "member-keys", `${kp.userId}.json`), JSON.stringify(kp));
}

function addOrigin(url = REPO_URL): void {
  expect(spawnSync("git", ["-C", repo, "init", "-q"]).status).toBe(0);
  expect(spawnSync("git", ["-C", repo, "remote", "add", "origin", url]).status).toBe(0);
}

const cloudIdFile = () => join(repo, ".ashlrcode", "genome", ".cloud-id");

function writeCloudId(value: string): void {
  mkdirSync(join(repo, ".ashlrcode", "genome"), { recursive: true });
  writeFileSync(cloudIdFile(), value + "\n");
}

// Async spawn: a sync spawn would block the loop the loopback stub needs.
async function run(stub: Stub | null, args: string[] = []) {
  const proc = Bun.spawn({
    cmd: [process.execPath, "run", SCRIPT, "--cwd", repo, ...(stub ? ["--endpoint", stub.root] : []), ...args],
    env: { PATH: process.env.PATH ?? "", HOME: home, USERPROFILE: home, NO_COLOR: "1" },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { stdout, stderr, code, out: stdout + stderr };
}

const posts = (stub: Stub, suffix: string) =>
  stub.hits.filter((h) => h.method === "POST" && h.path.endsWith(suffix));

describe("genome-team-init: prerequisites", () => {
  test("signed out: exit 2 and no network call", async () => {
    const stub = stubApi();
    const r = await run(stub);
    expect(r.code).toBe(2);
    expect(r.out).toContain("not signed in");
    expect(stub.hits).toEqual([]);
  });

  test("account lookup failure: exit 3, nothing created", async () => {
    signIn();
    const stub = stubApi({ meStatus: 401 });
    const r = await run(stub);
    expect(r.code).toBe(3);
    expect(posts(stub, "/genome/init")).toHaveLength(0);
  });

  test("no local keypair: exit 2 and points at /ashlr-genome-keygen", async () => {
    signIn();
    addOrigin();
    const stub = stubApi();
    const r = await run(stub);
    expect(r.code).toBe(2);
    expect(r.out).toContain("/ashlr-genome-keygen");
    expect(posts(stub, "/genome/init")).toHaveLength(0);
  });

  test("no origin remote: exit 2 naming the folder, no genome created", async () => {
    signIn();
    seedKeypair();
    expect(spawnSync("git", ["-C", repo, "init", "-q"]).status).toBe(0);
    const stub = stubApi();
    const r = await run(stub);
    expect(r.code).toBe(2);
    expect(r.out).toContain("no git remote named origin");
    expect(posts(stub, "/genome/init")).toHaveLength(0);
    expect(existsSync(cloudIdFile())).toBe(false);
  });
});

describe("genome-team-init: init", () => {
  test("creates the genome, wraps the DEK to the caller's own key and writes .cloud-id", async () => {
    signIn();
    seedKeypair();
    addOrigin();
    const stub = stubApi();
    const r = await run(stub);
    expect(r.code).toBe(0);
    expect(r.out).toContain("Team-cloud genome initialized");

    const init = posts(stub, "/genome/init");
    expect(init).toHaveLength(1);
    expect(init[0]!.json).toEqual({ orgId: "self", repoUrl: REPO_URL });
    expect(stub.hits.every((h) => h.auth === `Bearer ${TOKEN}`)).toBe(true);

    const env = posts(stub, `/genome/${GENOME_ID}/key-envelope`);
    expect(env).toHaveLength(1);
    expect(env[0]!.json.memberUserId).toBe(USER_ID);
    expect(env[0]!.json.alg).toBe(ENVELOPE_ALG);
    expect(unwrapDek(env[0]!.json.wrappedDek, admin.privateKey)).toHaveLength(32);

    expect(readFileSync(cloudIdFile(), "utf-8")).toBe(`${GENOME_ID}\n`);
  });

  test("an existing .cloud-id is a no-op without --force", async () => {
    signIn();
    seedKeypair();
    addOrigin();
    writeCloudId("gen_existing");
    const stub = stubApi();
    const r = await run(stub);
    expect(r.code).toBe(0);
    expect(r.out).toContain("already initialized");
    expect(r.out).toContain("gen_existing");
    expect(posts(stub, "/genome/init")).toHaveLength(0);
    expect(readFileSync(cloudIdFile(), "utf-8")).toBe("gen_existing\n");
  });

  test("--force reinitializes and replaces .cloud-id", async () => {
    signIn();
    seedKeypair();
    addOrigin();
    writeCloudId("gen_existing");
    const stub = stubApi();
    const r = await run(stub, ["--force"]);
    expect(r.code).toBe(0);
    expect(posts(stub, "/genome/init")).toHaveLength(1);
    expect(readFileSync(cloudIdFile(), "utf-8")).toBe(`${GENOME_ID}\n`);
  });

  test("HTTP 403 means not on the Team plan: exit 2, nothing written", async () => {
    signIn();
    seedKeypair();
    addOrigin();
    const stub = stubApi({ initStatus: 403 });
    const r = await run(stub);
    expect(r.code).toBe(2);
    expect(r.out).toContain("Team plan");
    expect(existsSync(cloudIdFile())).toBe(false);
  });

  test("other server failure: exit 3, nothing written", async () => {
    signIn();
    seedKeypair();
    addOrigin();
    const stub = stubApi({ initStatus: 500 });
    const r = await run(stub);
    expect(r.code).toBe(3);
    expect(existsSync(cloudIdFile())).toBe(false);
  });

  test("a malformed server genome id is rejected: no envelope, no .cloud-id", async () => {
    signIn();
    seedKeypair();
    addOrigin();
    const stub = stubApi({ genomeId: "../../etc/passwd" });
    const r = await run(stub);
    expect(r.code).toBe(3);
    expect(r.out).toContain("malformed genome id");
    expect(stub.hits.some((h) => h.path.includes("key-envelope"))).toBe(false);
    expect(existsSync(cloudIdFile())).toBe(false);
  });

  test("a failed envelope upload: exit 3 and no .cloud-id for an unusable genome", async () => {
    signIn();
    seedKeypair();
    addOrigin();
    const stub = stubApi({ envelopePostStatus: () => 500 });
    const r = await run(stub);
    expect(r.code).toBe(3);
    expect(r.out).toContain("key envelope");
    expect(existsSync(cloudIdFile())).toBe(false);
  });
});

describe("genome-team-init --wrap-all", () => {
  const bob = makeKeypair("u_bob");
  const members = (): Member[] => [
    { userId: USER_ID, email: "admin@example.com", role: "admin", pubkey: admin.publicKey, alg: "x25519-v1" },
    { userId: "u_bob", email: "bob@example.com", role: "member", pubkey: bob.publicKey, alg: "x25519-v1" },
    { userId: "u_carol", email: "carol@example.com", role: "member", pubkey: null, alg: null },
  ];

  test("without .cloud-id: exit 2 and says to run init first", async () => {
    signIn();
    seedKeypair();
    const stub = stubApi();
    const r = await run(stub, ["--wrap-all"]);
    expect(r.code).toBe(2);
    expect(r.out).toContain("No .cloud-id");
    expect(posts(stub, "key-envelope")).toHaveLength(0);
  });

  test("a poisoned .cloud-id never reaches a URL", async () => {
    signIn();
    seedKeypair();
    writeCloudId("../../admin");
    const stub = stubApi();
    const r = await run(stub, ["--wrap-all"]);
    expect(r.code).toBe(2);
    expect(r.out).toContain(".cloud-id is malformed");
    expect(stub.hits.some((h) => h.path.includes("genome/"))).toBe(false);
  });

  test("wraps the recovered DEK for every member with a pubkey and names the rest", async () => {
    signIn();
    seedKeypair();
    writeCloudId(GENOME_ID);
    const dek = randomBytes(32);
    const stub = stubApi({ ownEnvelope: wrapDek(dek, admin.publicKey), members: members() });
    const r = await run(stub, ["--wrap-all"]);
    expect(r.code).toBe(0);

    const env = posts(stub, `/genome/${GENOME_ID}/key-envelope`);
    expect(env.map((h) => h.json.memberUserId).sort()).toEqual([USER_ID, "u_bob"]);
    const forBob = env.find((h) => h.json.memberUserId === "u_bob")!;
    expect(forBob.json.alg).toBe(ENVELOPE_ALG);
    // Bob can recover exactly the team DEK; nobody else's key is involved.
    expect(unwrapDek(forBob.json.wrappedDek, bob.privateKey).equals(dek)).toBe(true);

    expect(r.out).toContain("wrapped → bob@example.com");
    expect(r.out).toContain("skipped → carol@example.com");
    expect(r.out).toContain("Wrapped 2 envelope(s). Skipped 1 member(s)");
  });

  test("an envelope made for another key: exit 3 and no member is wrapped", async () => {
    signIn();
    seedKeypair();
    writeCloudId(GENOME_ID);
    const stub = stubApi({ ownEnvelope: wrapDek(randomBytes(32), bob.publicKey), members: members() });
    const r = await run(stub, ["--wrap-all"]);
    expect(r.code).toBe(3);
    expect(r.out).toContain("could not unwrap");
    expect(posts(stub, "key-envelope")).toHaveLength(0);
  });

  test("a failed upload for one member is reported and the exit code is 3", async () => {
    signIn();
    seedKeypair();
    writeCloudId(GENOME_ID);
    const stub = stubApi({
      ownEnvelope: wrapDek(randomBytes(32), admin.publicKey),
      members: members(),
      envelopePostStatus: (id) => (id === "u_bob" ? 500 : 200),
    });
    const r = await run(stub, ["--wrap-all"]);
    expect(r.out).toContain("FAILED  → bob@example.com: HTTP 500");
    expect(r.code).toBe(3);
  });
});
