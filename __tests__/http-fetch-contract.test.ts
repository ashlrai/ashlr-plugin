/**
 * Behavior contract for ashlr__http (doFetch), in-process against a local
 * Bun.serve. Pins the two bounds users rely on: `timeoutMs` covers the whole
 * response (headers AND body), and `maxBytes` caps what is downloaded rather
 * than trimming after a full buffer. Plus the refusals and mode routing.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { doFetch } from "../servers/http-server";

let base = "";
let srv: ReturnType<typeof Bun.serve>;
let lastMethod = "";
let lastBody = "";
let lastHeader = "";

beforeAll(() => {
  srv = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    idleTimeout: 30,
    async fetch(req) {
      const path = new URL(req.url).pathname;
      if (path === "/stall") {
        // Headers and a first chunk, then the body never finishes.
        return new Response(
          new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode("partial")); } }),
          { headers: { "content-type": "text/plain" } },
        );
      }
      if (path === "/endless") {
        // Paced so the in-process server does not starve the event loop.
        return new Response(
          new ReadableStream({
            async pull(c) {
              await Bun.sleep(1);
              c.enqueue(new Uint8Array(64 * 1024).fill(97));
            },
          }),
          { headers: { "content-type": "text/plain" } },
        );
      }
      if (path === "/json") {
        return Response.json({ items: Array.from({ length: 60 }, (_, i) => ({ id: i })) });
      }
      if (path === "/html") {
        return new Response("<html><body><script>evil()</script><main><p>Main text here</p></main></body></html>", {
          headers: { "content-type": "text/html" },
        });
      }
      if (path === "/echo") {
        lastMethod = req.method;
        lastBody = await req.text();
        lastHeader = req.headers.get("x-probe") ?? "";
        return new Response("echoed", { status: 201, headers: { "content-type": "text/plain", etag: '"v1"' } });
      }
      return new Response("ok", { headers: { "content-type": "text/plain" } });
    },
  });
  base = `http://127.0.0.1:${srv.port}`;
});
afterAll(() => srv.stop(true));

let home: string;
const saved: Record<string, string | undefined> = {};
beforeEach(() => {
  for (const k of ["HOME", "ASHLR_HTTP_ALLOW_PRIVATE"]) saved[k] = process.env[k];
  home = mkdtempSync(join(tmpdir(), "ashlr-http-contract-"));
  process.env.HOME = home;
  process.env.ASHLR_HTTP_ALLOW_PRIVATE = "1";
});
afterEach(() => {
  for (const [k, v] of Object.entries(saved)) v === undefined ? delete process.env[k] : (process.env[k] = v);
  rmSync(home, { recursive: true, force: true });
});

describe("bounds", () => {
  test("timeoutMs also covers a body that stalls after the headers", async () => {
    const t0 = Date.now();
    const err = await doFetch({ url: `${base}/stall`, timeoutMs: 300 }).catch((e: Error) => e);
    const elapsed = Date.now() - t0;
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toBe("fetch failed: timed out after 300 ms");
    expect(elapsed).toBeLessThan(3_000);
  });

  test("maxBytes stops the download instead of buffering the whole body", async () => {
    const out = await doFetch({ url: `${base}/endless`, mode: "raw", maxBytes: 100_000, timeoutMs: 5_000 });
    const [header, , body] = out.split("\n");
    expect(header).toContain(" · 200 · text/plain · ");
    expect(body!.startsWith("a".repeat(1000))).toBe(true);
    // An endless stream returns at all only because reading stopped at the
    // cap; the header reports exactly 100_000 bytes kept.
    expect(header).toContain("97.7 KB →");
  });
});

describe("modes", () => {
  test("JSON is detected from content-type and long arrays are elided", async () => {
    const out = await doFetch({ url: `${base}/json` });
    expect(out).toContain("application/json");
    expect(out).toContain('"id": 0');
    expect(out).not.toContain('"id": 59,');
    expect(out.length).toBeLessThan(JSON.stringify({ items: Array.from({ length: 60 }, (_, i) => ({ id: i })) }, null, 2).length);
  });

  test("HTML is reduced to readable main content without scripts", async () => {
    const out = await doFetch({ url: `${base}/html` });
    expect(out).toContain("Main text here");
    expect(out).not.toContain("evil()");
  });

  test("headers mode returns status and selected headers, no body", async () => {
    const out = await doFetch({ url: `${base}/echo`, mode: "headers" });
    expect(out.split("\n")[0]).toBe(`GET ${base}/echo · 201`);
    expect(out).toContain('etag: "v1"');
    expect(out).not.toContain("echoed");
  });

  test("method, body and custom headers reach the server", async () => {
    const out = await doFetch({
      url: `${base}/echo`,
      method: "POST",
      body: "payload",
      headers: { "x-probe": "yes" },
    });
    expect(lastMethod).toBe("POST");
    expect(lastBody).toBe("payload");
    expect(lastHeader).toBe("yes");
    expect(out.split("\n")[0]).toContain(`POST ${base}/echo · 201`);
    expect(out).toContain("echoed");
  });
});

describe("refusals", () => {
  test("non-http schemes are refused", async () => {
    await expect(doFetch({ url: "file:///etc/passwd" })).rejects.toThrow(/unsupported scheme: file:/);
  });

  test("private hosts are refused unless explicitly allowed", async () => {
    delete process.env.ASHLR_HTTP_ALLOW_PRIVATE;
    await expect(doFetch({ url: `${base}/` })).rejects.toThrow(/refusing private host 127\.0\.0\.1/);
  });
});
