/**
 * bearer-json.test.ts — the one bearer-token JSON request used by the genome
 * cloud scripts (keygen, team-init, push).
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";

import { bearerJson } from "../scripts/lib/bearer-json";

interface Seen { method: string; auth: string | null; contentType: string | null; body: string }

let server: ReturnType<typeof Bun.serve>;
let base: string;
const seen: Seen[] = [];

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      seen.push({
        method: req.method,
        auth: req.headers.get("authorization"),
        contentType: req.headers.get("content-type"),
        body: await req.text(),
      });
      if (url.pathname === "/json") return Response.json({ ok: true });
      if (url.pathname === "/empty") return new Response(null, { status: 204 });
      if (url.pathname === "/html") return new Response("<h1>bad gateway</h1>", { status: 502 });
      return Response.json({ error: "nope" }, { status: 404 });
    },
  });
  base = `http://localhost:${server.port}`;
});
afterAll(() => server.stop(true));

describe("bearerJson", () => {
  test("sends the bearer token and no body or content-type on a GET", async () => {
    seen.length = 0;
    const res = await bearerJson<{ ok: boolean }>("GET", `${base}/json`, "tok-1");
    expect(res).toEqual({ status: 200, body: { ok: true }, text: '{"ok":true}' });
    expect(seen).toEqual([{ method: "GET", auth: "Bearer tok-1", contentType: null, body: "" }]);
  });

  test("serializes a body as JSON", async () => {
    seen.length = 0;
    await bearerJson("POST", `${base}/json`, "tok-2", { a: 1 });
    expect(seen[0]).toEqual({ method: "POST", auth: "Bearer tok-2", contentType: "application/json", body: '{"a":1}' });
  });

  test("returns the parsed error body with the status instead of throwing", async () => {
    const res = await bearerJson<{ error: string }>("GET", `${base}/missing`, "t");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "nope" });
  });

  test("body is null for an empty or non-JSON response, text is kept", async () => {
    expect(await bearerJson("DELETE", `${base}/empty`, "t")).toEqual({ status: 204, body: null, text: "" });
    expect(await bearerJson("GET", `${base}/html`, "t")).toEqual({ status: 502, body: null, text: "<h1>bad gateway</h1>" });
  });

  test("the genome cloud scripts share the one copy", () => {
    const root = join(import.meta.dir, "..");
    for (const rel of ["scripts/genome-keygen.ts", "scripts/genome-team-init.ts", "scripts/genome-cloud-push.ts"]) {
      const src = readFileSync(join(root, rel), "utf8");
      expect(src).toContain('from "./lib/bearer-json.ts"');
      expect(src).not.toMatch(/function api</);
    }
  });
});
