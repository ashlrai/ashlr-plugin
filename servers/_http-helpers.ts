/**
 * Shared HTTP helpers used by both ashlr-http and ashlr-webfetch servers.
 * Extracted here so webfetch-server.ts can import without triggering
 * http-server's standalone startup.
 */

import { CliError } from "../scripts/lib/cli-errors";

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
/** Strip credentials and query strings from a URL before echoing it in a fix hint. */
export function safeUrlLabel(raw: string): string {
  const firstLine = String(raw ?? "").split("\n")[0] ?? "";
  try {
    const u = new URL(firstLine);
    return `${u.protocol}//${u.host}${u.pathname}`;
  } catch {
    return firstLine.replace(/^([a-z][a-z0-9+.-]*:\/\/[^:/@\s]+):[^@\s]*@/i, "$1:***@").slice(0, 160);
  }
}

/** Throw unless an optional numeric limit (timeoutMs, maxBytes) is a number above 0. */
export function requirePositive(tool: string, name: string, value: unknown, example: number): void {
  if (value === undefined || (typeof value === "number" && Number.isFinite(value) && value > 0)) return;
  throw new CliError({
    what: `${name} must be a number above 0 (got ${JSON.stringify(value) ?? String(value)})`,
    why: `${name} is a limit; zero, a negative value or a string would end the request before any data arrives`,
    fix: `call ${tool} again with {"${name}": ${example}}, or leave ${name} out for the default`,
  });
}

/** Turn a safeFetch / fetch failure into an actionable what/why/fix CliError. */
export function wrapFetchError(
  url: unknown,
  err: unknown,
  opts: { timedOut: boolean; timeoutMs: number; tool: "ashlr__http" | "ashlr__webfetch" },
): CliError {
  if (err instanceof CliError) {
    // A missing argument never reached the network, so it is not a "fetch failed".
    if (err.parts.what === "'url' is required") return err;
    const what = err.parts.what.startsWith("fetch failed:")
      ? err.parts.what
      : `fetch failed: ${err.parts.what}`;
    return new CliError({ what, why: err.parts.why, fix: err.parts.fix });
  }
  const label = safeUrlLabel(typeof url === "string" ? url : "");
  if (opts.timedOut) {
    const retryHint =
      opts.tool === "ashlr__http"
        ? ` or retry with a larger timeoutMs (e.g. ashlr__http {"url": ${JSON.stringify(label)}, "timeoutMs": ${Math.max(opts.timeoutMs * 2, 30_000)}})`
        : "";
    return new CliError({
      what: `fetch failed: timed out after ${opts.timeoutMs} ms`,
      why: `the remote host did not finish responding within ${opts.timeoutMs} ms`,
      fix: `check that the endpoint responds with: curl -sS -I --max-time 10 "${label}"${retryHint}`,
    });
  }
  const rawMsg = err instanceof Error ? err.message : String(err);
  const firstLine = (rawMsg.split("\n")[0] ?? rawMsg).slice(0, 240);
  return new CliError({
    what: `fetch failed: ${firstLine}`,
    why: "the HTTP request could not complete (DNS lookup failed, connection refused, TLS error, or network offline)",
    fix: `test reachability from a terminal with: curl -sS -I "${label}"   and verify the hostname, port, and network`,
  });
}

export async function safeFetch(
  url: string,
  opts: SafeFetchOptions = {},
): Promise<Response> {
  if (typeof url !== "string" || url.trim().length === 0) {
    throw new CliError({
      what: "'url' is required",
      why: "no HTTP or HTTPS URL was provided to fetch",
      fix: 'pass an http:// or https:// URL, for example {"url": "https://example.com"}',
    });
  }
  const maxRedirects = opts.maxRedirects ?? 5;
  let currentUrl = url;
  const { maxRedirects: _drop, ...fetchOpts } = opts;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    let parsed: URL;
    try {
      parsed = new URL(currentUrl);
    } catch {
      throw new CliError({
        what: `invalid URL: ${safeUrlLabel(currentUrl)}`,
        why: "the URL could not be parsed (missing http:// or https:// scheme, spaces, or malformed host)",
        fix: 'pass a full http:// or https:// URL, for example {"url": "https://example.com"}',
      });
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new CliError({
        what: `unsupported scheme: ${parsed.protocol} (http/https only)`,
        why: "only http:// and https:// URLs are allowed to prevent local file reads or protocol abuse",
        fix: "use an http:// or https:// URL; to read a local file, call ashlr__read instead",
      });
    }
    if (isPrivateHost(parsed.hostname)) {
      const originLabel = safeUrlLabel(url);
      throw new CliError(
        hop === 0
          ? {
              what: `refusing private host ${parsed.hostname}`,
              why: "private, loopback, and link-local hosts are blocked by default to prevent SSRF",
              fix: "if you intend to reach a local or internal service, set ASHLR_HTTP_ALLOW_PRIVATE=1 in the MCP server env and restart the host",
            }
          : {
              what: `refusing redirect to private host ${parsed.hostname} (hop ${hop})`,
              why: "the URL redirected to a private or loopback address, which is blocked by default to prevent SSRF",
              fix: `inspect the redirect with: curl -sS -I "${originLabel}"   — or set ASHLR_HTTP_ALLOW_PRIVATE=1 and restart the host if this internal target is intentional`,
            },
      );
    }

    const res = await fetch(currentUrl, { ...fetchOpts, redirect: "manual" });
    if (![301, 302, 303, 307, 308].includes(res.status)) return res;
    const location = res.headers.get("location");
    if (!location) return res; // malformed 3xx, return as-is
    await res.body?.cancel();
    let next: URL;
    try {
      next = new URL(location, parsed);
    } catch {
      throw new CliError({
        what: `invalid redirect location: ${safeUrlLabel(location)}`,
        why: "the server returned a 3xx Location header that could not be resolved as a URL",
        fix: `inspect the response headers with: curl -sS -I "${safeUrlLabel(url)}"`,
      });
    }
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
        throw new CliError({
          what: `refusing cross-origin redirect for ${method}`,
          why: `replaying a ${method} request body to a different origin (${next.origin}) could leak credentials or mutate the wrong host`,
          fix: `confirm the redirect target and call the final URL directly (${safeUrlLabel(next.href)})`,
        });
      }
      // Caller headers, including custom authentication, belong to the original origin.
      delete fetchOpts.headers;
      fetchOpts.credentials = "omit";
    }
    currentUrl = next.href;
  }
  throw new CliError({
    what: `too many redirects (> ${maxRedirects})`,
    why: `the server kept redirecting past the ${maxRedirects}-hop limit (likely a redirect loop or auth bounce)`,
    fix: `trace the redirects with: curl -sS -I -L --max-redirs 10 "${safeUrlLabel(url)}"   then fetch the final URL directly`,
  });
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
