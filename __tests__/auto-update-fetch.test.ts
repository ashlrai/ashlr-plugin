/**
 * Behavior contract for the release lookup behind the "update available" notice:
 * it must answer with a release or null, never throw, and never hang a hook.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkForUpdate, fetchLatestRelease, readUpdateStamp } from "../scripts/auto-update";

const realFetch = globalThis.fetch;
let calls: Array<{ url: string; init?: RequestInit }>;
function stubFetch(impl: () => Promise<Response> | Response): void {
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    return impl();
  }) as typeof fetch;
}
beforeEach(() => { calls = []; });
afterEach(() => { globalThis.fetch = realFetch; });

describe("fetchLatestRelease", () => {
  test("returns the release and asks GitHub for the latest release of the repo", async () => {
    stubFetch(() => Response.json({ tag_name: "v9.9.9", extra: 1 }));
    expect(await fetchLatestRelease("acme/widget")).toMatchObject({ tag_name: "v9.9.9" });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://api.github.com/repos/acme/widget/releases/latest");
    expect((calls[0]!.init!.headers as Record<string, string>)["User-Agent"]).toBe("ashlr-plugin");
  });
  test("HTTP errors give null", async () => {
    stubFetch(() => new Response("rate limited", { status: 403 }));
    expect(await fetchLatestRelease()).toBeNull();
  });
  test("malformed bodies give null", async () => {
    for (const body of ["not json", "null", "[]", '"v1"', "{}", '{"tag_name":1}']) {
      stubFetch(() => new Response(body, { status: 200 }));
      const r = await fetchLatestRelease();
      // An array has no tag_name either, so it is rejected by the same rule.
      expect(r).toBeNull();
    }
  });
  test("network failures give null instead of throwing", async () => {
    stubFetch(() => { throw new Error("offline"); });
    expect(await fetchLatestRelease()).toBeNull();
  });
  test("a request aborted by the timeout signal gives null", async () => {
    globalThis.fetch = ((_u: unknown, init?: RequestInit) => new Promise((_res, rej) => {
      init!.signal!.addEventListener("abort", () => rej(new DOMException("aborted", "AbortError")));
    })) as typeof fetch;
    const t0 = Date.now();
    expect(await fetchLatestRelease()).toBeNull();
    expect(Date.now() - t0).toBeLessThan(4000);
  });
});

describe("checkForUpdate through the real lookup", () => {
  let home: string;
  beforeEach(() => { home = mkdtempSync(join(tmpdir(), "ashlr-update-fetch-")); });
  afterEach(() => rmSync(home, { recursive: true, force: true }));

  test("announces a newer release once, then stays quiet for the rest of the day", async () => {
    stubFetch(() => Response.json({ tag_name: "v2.0.0" }));
    const out: string[] = [];
    const run = () => checkForUpdate({ currentVersion: "1.0.0", home, today: "2026-12-16", logger: (m) => out.push(m) });
    await run();
    await run();
    expect(out).toHaveLength(1);
    expect(out[0]).toContain("v2.0.0");
    expect(out[0]).toContain("v1.0.0");
    expect(calls).toHaveLength(1); // second run never touched the network
    expect(readUpdateStamp(home)).toBe("2026-12-16/2.0.0");
  });
  test("a failed lookup is silent and is retried next time", async () => {
    stubFetch(() => new Response("", { status: 500 }));
    const out: string[] = [];
    await checkForUpdate({ currentVersion: "1.0.0", home, today: "2026-12-16", logger: (m) => out.push(m) });
    expect(out).toEqual([]);
    stubFetch(() => Response.json({ tag_name: "v1.0.1" }));
    await checkForUpdate({ currentVersion: "1.0.0", home, today: "2026-12-16", logger: (m) => out.push(m) });
    expect(out).toHaveLength(1);
  });
  test("being up to date or ahead says nothing", async () => {
    stubFetch(() => Response.json({ tag_name: "v1.0.0" }));
    const out: string[] = [];
    await checkForUpdate({ currentVersion: "1.0.0", home, today: "2026-12-16", logger: (m) => out.push(m) });
    await checkForUpdate({ currentVersion: "1.2.0", home, today: "2026-12-17", logger: (m) => out.push(m) });
    expect(out).toEqual([]);
  });
});
