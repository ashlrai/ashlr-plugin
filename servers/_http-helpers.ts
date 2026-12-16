/**
 * Shared HTTP helpers used by both ashlr-http and ashlr-webfetch servers.
 * Extracted here so webfetch-server.ts can import without triggering
 * http-server's top-level `await server.connect(transport)`.
 */

// ---------- safety ----------

export function isPrivateHost(host: string): boolean {
  if (process.env.ASHLR_HTTP_ALLOW_PRIVATE === "1") return false;
  // URL.hostname keeps brackets on IPv6 literals ("[::1]") and a trailing dot
  // on FQDNs ("localhost."); normalise both before matching.
  let h = host.toLowerCase().replace(/\.$/, "");
  if (h.startsWith("[") && h.endsWith("]")) h = h.slice(1, -1);
  if (h === "localhost" || h.endsWith(".localhost")) return true;
  if (h.includes(":")) return isPrivateIPv6(h);
  const v4 = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(h);
  if (v4) {
    const [a, b] = [parseInt(v4[1]!, 10), parseInt(v4[2]!, 10)];
    if (a === 10) return true;
    if (a === 127) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 169 && b === 254) return true; // link-local (metadata endpoint)
    if (a === 0) return true;                 // RFC 1122 "this network"
    if (a >= 224) return true;                // multicast + reserved
  }
  return false;
}

function isPrivateIPv6(h: string): boolean {
  // Expand to 8 hextets (handles "::" compression).
  const [head, tail] = h.split("::") as [string, string | undefined];
  const toParts = (s: string) => (s === "" ? [] : s.split(":"));
  const a = toParts(head);
  const b = tail === undefined ? [] : toParts(tail);
  const fill = tail === undefined ? 0 : 8 - a.length - b.length;
  const parts = [...a, ...Array<string>(Math.max(fill, 0)).fill("0"), ...b];
  if (parts.length !== 8) return true; // unparseable: fail closed
  const w = parts.map((p) => parseInt(p, 16));
  if (w.some((n) => !Number.isFinite(n))) return true;
  if (w.every((n) => n === 0)) return true;                      // ::
  if (w.slice(0, 7).every((n) => n === 0) && w[7] === 1) return true; // ::1
  if ((w[0]! & 0xfe00) === 0xfc00) return true;                  // fc00::/7 ULA
  if ((w[0]! & 0xffc0) === 0xfe80) return true;                  // fe80::/10 link-local
  if ((w[0]! & 0xff00) === 0xff00) return true;                  // ff00::/8 multicast
  // IPv4-mapped (::ffff:a.b.c.d) → apply the IPv4 rules to the embedded address.
  if (w.slice(0, 5).every((n) => n === 0) && w[5] === 0xffff) {
    const v4 = `${w[6]! >> 8}.${w[6]! & 255}.${w[7]! >> 8}.${w[7]! & 255}`;
    return isPrivateHost(v4);
  }
  return false;
}

// ---------- safe fetch with manual redirect validation ----------

export interface SafeFetchOptions extends RequestInit {
  /** Max redirect hops. Default 5. */
  maxRedirects?: number;
  /** AbortSignal to cancel the whole chain (not just one hop). */
  signal?: AbortSignal;
}

/**
 * fetch() with SSRF-safe manual redirect handling.
 *
 * The native `fetch(url, { redirect: "follow" })` silently follows 3xx
 * redirects without re-checking the target - an attacker can hand us a
 * public URL that redirects to 127.0.0.1 or 169.254.169.254 (cloud
 * metadata) and bypass `isPrivateHost` entirely. This wrapper validates
 * every hop: if any redirect Location points at a private host (and
 * `ASHLR_HTTP_ALLOW_PRIVATE` isn't set), it throws before any bytes are
 * read from the internal target.
 *
 * Callers should use this in place of fetch() anywhere user-supplied URLs
 * are involved.
 */
export async function safeFetch(
  url: string,
  opts: SafeFetchOptions = {},
): Promise<Response> {
  const maxRedirects = opts.maxRedirects ?? 5;
  let currentUrl = url;
  const { maxRedirects: _drop, ...fetchOpts } = opts;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    let parsed: URL;
    try { parsed = new URL(currentUrl); } catch { throw new Error(`invalid URL: ${currentUrl}`); }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error(`unsupported scheme: ${parsed.protocol} (http/https only)`);
    }
    if (isPrivateHost(parsed.hostname)) {
      throw new Error(
        hop === 0
          ? `refusing private host ${parsed.hostname}; set ASHLR_HTTP_ALLOW_PRIVATE=1 to override`
          : `refusing redirect to private host ${parsed.hostname} (hop ${hop}); set ASHLR_HTTP_ALLOW_PRIVATE=1 to override`,
      );
    }

    const res = await fetch(currentUrl, { ...fetchOpts, redirect: "manual" });
    if (![301, 302, 303, 307, 308].includes(res.status)) return res;
    const location = res.headers.get("location");
    if (!location) return res; // malformed 3xx, return as-is
    await res.body?.cancel();
    const next = new URL(location, parsed);
    let method = (fetchOpts.method ?? "GET").toUpperCase();
    if ((res.status === 303 && method !== "GET" && method !== "HEAD") ||
        ((res.status === 301 || res.status === 302) && method === "POST")) {
      method = "GET";
      fetchOpts.method = method;
      delete fetchOpts.body;
      const headers = new Headers(fetchOpts.headers);
      for (const name of ["content-encoding", "content-language", "content-length", "content-location", "content-type", "transfer-encoding"]) {
        headers.delete(name);
      }
      fetchOpts.headers = headers;
    }
    if (next.origin !== parsed.origin) {
      if (method !== "GET" && method !== "HEAD") {
        throw new Error(`refusing cross-origin redirect for ${method}`);
      }
      // Caller headers, including custom authentication, belong to the original origin.
      delete fetchOpts.headers;
      fetchOpts.credentials = "omit";
    }
    currentUrl = next.href;
  }
  throw new Error(`too many redirects (> ${maxRedirects})`);
}

// ---------- HTML compressor ----------

export function compressHtml(raw: string): string {
  let s = raw;
  s = s.replace(/<script[\s\S]*?<\/script>/gi, "");
  s = s.replace(/<style[\s\S]*?<\/style>/gi, "");
  s = s.replace(/<noscript[\s\S]*?<\/noscript>/gi, "");
  s = s.replace(/<svg[\s\S]*?<\/svg>/gi, "");
  s = s.replace(/<(nav|footer|aside|header|form)[^>]*>[\s\S]*?<\/\1>/gi, "");
  const mainMatch = s.match(/<(main|article)\b[^>]*>([\s\S]*?)<\/\1>/i);
  if (mainMatch) s = mainMatch[2]!;
  s = s.replace(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi, (_, lvl, t) => "\n" + "#".repeat(+lvl) + " " + stripTags(t) + "\n");
  s = s.replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, (_, t) => "• " + stripTags(t) + "\n");
  s = s.replace(/<a [^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, (_, href, t) => stripTags(t) + ` (${href})`);
  s = s.replace(/<pre[^>]*>([\s\S]*?)<\/pre>/gi, (_, t) => "\n```\n" + decodeEntities(stripTags(t)) + "\n```\n");
  s = s.replace(/<code[^>]*>([\s\S]*?)<\/code>/gi, (_, t) => "`" + stripTags(t) + "`");
  s = s.replace(/<br\s*\/?>/gi, "\n");
  s = s.replace(/<p[^>]*>/gi, "\n");
  s = s.replace(/<\/p>/gi, "\n");
  s = stripTags(s);
  s = decodeEntities(s);
  s = s.replace(/\n{3,}/g, "\n\n").trim();
  return s;
}

function stripTags(s: string): string {
  return s.replace(/<[^>]+>/g, "");
}

function decodeEntities(s: string): string {
  return s
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n));
}

// ---------- JSON compressor ----------

export function compressJson(raw: string): string {
  try {
    const obj: unknown = JSON.parse(raw);
    return JSON.stringify(elideLongArrays(obj), null, 2);
  } catch {
    return raw;
  }
}

function elideLongArrays(v: unknown): unknown {
  if (Array.isArray(v)) {
    if (v.length > 20) {
      const head = v.slice(0, 10).map(elideLongArrays);
      const tail = v.slice(-5).map(elideLongArrays);
      return [...head, `[... ${v.length - 15} elided ...]`, ...tail];
    }
    return v.map(elideLongArrays);
  }
  if (v && typeof v === "object") {
    const o: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      if (typeof val === "string" && val.length > 300) {
        o[k] = val.slice(0, 280) + "…";
      } else {
        o[k] = elideLongArrays(val);
      }
    }
    return o;
  }
  return v;
}
