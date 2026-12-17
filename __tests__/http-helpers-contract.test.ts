import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { compressHtml, compressJson, isPrivateHost, safeFetch } from "../servers/_http-helpers";

const host = (u: string) => new URL(u).hostname;

describe("isPrivateHost", () => {
  const saved = process.env.ASHLR_HTTP_ALLOW_PRIVATE;
  afterEach(() => {
    if (saved === undefined) delete process.env.ASHLR_HTTP_ALLOW_PRIVATE;
    else process.env.ASHLR_HTTP_ALLOW_PRIVATE = saved;
  });

  test.each([
    "http://localhost/", "http://LOCALHOST./", "http://app.localhost/",
    "http://10.1.2.3/", "http://127.0.0.1/", "http://192.168.1.1/",
    "http://172.16.0.1/", "http://172.31.255.255/", "http://169.254.169.254/",
    "http://0.0.0.0/", "http://224.0.0.1/", "http://2130706433/",
    "http://[::1]/", "http://[::]/", "http://[fe80::1]/", "http://[fd00::1]/",
    "http://[ff02::1]/", "http://[::ffff:127.0.0.1]/", "http://[::ffff:169.254.169.254]/",
  ])("blocks %s", (u) => {
    expect(isPrivateHost(host(u))).toBe(true);
  });

  test.each([
    "https://example.com/", "http://8.8.8.8/", "http://172.15.0.1/", "http://172.32.0.1/",
    "http://[2606:4700::1111]/", "http://[::ffff:8.8.8.8]/",
  ])("allows %s", (u) => {
    expect(isPrivateHost(host(u))).toBe(false);
  });

  test("ASHLR_HTTP_ALLOW_PRIVATE=1 opts out", () => {
    process.env.ASHLR_HTTP_ALLOW_PRIVATE = "1";
    expect(isPrivateHost("localhost")).toBe(false);
    expect(isPrivateHost("[::1]")).toBe(false);
  });
});

describe("safeFetch redirects", () => {
  const start = "https://first.invalid/start";
  const other = "https://second.invalid/end";
  const redirect = (location: string, status = 302) => new Response(null, { status, headers: { location } });

  test("keeps caller headers on the same origin and drops them permanently after the origin changes", async () => {
    const fetch = spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(redirect("/next"))
      .mockResolvedValueOnce(redirect(other))
      .mockResolvedValueOnce(redirect(start))
      .mockResolvedValueOnce(new Response("done"));
    try {
      const headers = { "x-fixture": "example" };
      expect(await (await safeFetch(start, { headers })).text()).toBe("done");
      expect(fetch.mock.calls.map(([, init]) => new Headers(init?.headers).has("x-fixture")))
        .toEqual([true, true, false, false]);
    } finally { fetch.mockRestore(); }
  });

  test.each([301, 302, 303])("converts a redirected POST (%i) to a bodyless GET", async status => {
    const fetch = spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(redirect("/result", status))
      .mockResolvedValueOnce(new Response("done"));
    try {
      await safeFetch(start, { method: "POST", body: "fixture", headers: { "content-type": "text/plain" } });
      expect(new Headers(fetch.mock.calls[1]?.[1]?.headers).has("content-type")).toBe(false);
      expect(fetch.mock.calls[1]?.[1]?.method).toBe("GET");
      expect(fetch.mock.calls[1]?.[1]?.body).toBeUndefined();
    } finally { fetch.mockRestore(); }
  });

  test.each([307, 308])("preserves the method and body on a same-origin redirect (%i)", async status => {
    const fetch = spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(redirect("/moved", status))
      .mockResolvedValueOnce(new Response("done"));
    try {
      await safeFetch(start, { method: "PUT", body: "fixture" });
      expect(fetch.mock.calls[1]?.[1]).toMatchObject({ method: "PUT", body: "fixture" });
    } finally { fetch.mockRestore(); }
  });

  test("refuses to replay a write at a different origin", async () => {
    const fetch = spyOn(globalThis, "fetch").mockResolvedValue(redirect(other, 307));
    try {
      await expect(safeFetch(start, { method: "POST", body: "fixture" })).rejects.toThrow("cross-origin");
      expect(fetch).toHaveBeenCalledTimes(1);
    } finally { fetch.mockRestore(); }
  });
});

describe("compressHtml", () => {
  test("drops scripts/styles/nav, keeps main content as markdown-ish text", () => {
    const out = compressHtml(
      `<html><nav>MENU</nav><script>evil()</script><style>a{}</style>
       <main><h2>Title</h2><p>Hello &amp; <a href="/x">link</a></p><ul><li>one</li></ul><code>x&lt;y</code></main></html>`,
    );
    expect(out).toContain("## Title");
    expect(out).toContain("Hello & link (/x)");
    expect(out).toContain("• one");
    expect(out).not.toMatch(/MENU|evil|a\{\}/);
  });
});

describe("compressJson", () => {
  test("elides long arrays and long strings", () => {
    const out = JSON.parse(compressJson(JSON.stringify({ a: Array.from({ length: 40 }, (_, i) => i), s: "x".repeat(500) })));
    expect(out.a).toHaveLength(16);
    expect(out.a[10]).toBe("[... 25 elided ...]");
    expect(out.a[15]).toBe(39);
    expect(out.s.length).toBe(281);
  });
  test("returns non-JSON input unchanged", () => {
    expect(compressJson("not json")).toBe("not json");
  });
});
