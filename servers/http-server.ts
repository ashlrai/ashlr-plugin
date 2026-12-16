#!/usr/bin/env bun
/**
 * ashlr-http MCP server — compressed HTTP fetch.
 *
 * Exposes a single tool `ashlr__http` that fetches a URL and returns a
 * compressed representation (default for HTML: extract main content; JSON:
 * pretty + array-elide; raw: no compression beyond byte cap; headers: just
 * response headers). Tracks savings in ~/.ashlr/stats.json.
 */

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { confidenceBadge, confidenceTier, summarizeIfLarge, PROMPTS } from "./_summarize";
import { recordSavingAccurate } from "./_accounting";
import { logEvent } from "./_events";
export { isPrivateHost, compressHtml, compressJson } from "./_http-helpers";
import { compressHtml, compressJson, safeFetch } from "./_http-helpers";

// ---------- fetch ----------

export interface HttpArgs {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  mode?: "readable" | "raw" | "json" | "headers";
  maxBytes?: number;
  timeoutMs?: number;
}

/**
 * Read at most `maxBytes` of the body, then cancel the stream. Reading the
 * whole body first (arrayBuffer) let a huge or endless response exhaust memory
 * even though the cap was documented as bounding it.
 */
async function readCappedBody(res: Response, maxBytes: number): Promise<Uint8Array> {
  if (!res.body) return new Uint8Array(0);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (total < maxBytes) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.byteLength;
  }
  if (total >= maxBytes) await reader.cancel().catch(() => {});
  const out = new Uint8Array(Math.min(total, maxBytes));
  let off = 0;
  for (const c of chunks) {
    const n = Math.min(c.byteLength, out.length - off);
    out.set(c.subarray(0, n), off);
    off += n;
    if (off >= out.length) break;
  }
  return out;
}

export async function doFetch(args: HttpArgs): Promise<string> {
  const { url, method = "GET", headers = {}, body, mode: reqMode, maxBytes = 2_000_000, timeoutMs = 15_000 } = args;

  // One deadline covers headers AND body. It used to be cleared once headers
  // arrived, so a server that stalled mid-body hung the tool indefinitely.
  const ctl = new AbortController();
  let timedOut = false;
  const t = setTimeout(() => { timedOut = true; ctl.abort(); }, timeoutMs);
  let res: Response;
  let bytes: Uint8Array | null = null;
  try {
    // safeFetch handles URL validation + scheme + isPrivateHost + SSRF-safe
    // manual redirect validation (each hop re-checked against isPrivateHost).
    res = await safeFetch(url, {
      method,
      headers: { "user-agent": "ashlr-plugin/0.9.2 (+https://plugin.ashlr.ai)", ...headers },
      body,
      signal: ctl.signal,
    });
    if (reqMode === "headers") await res.body?.cancel().catch(() => {});
    else bytes = await readCappedBody(res, maxBytes);
  } catch (err) {
    throw new Error(timedOut ? `fetch failed: timed out after ${timeoutMs} ms` : `fetch failed: ${(err as Error).message}`);
  } finally {
    clearTimeout(t);
  }

  const ct = res.headers.get("content-type") ?? "";

  if (bytes === null) {
    const wanted = ["content-type", "content-length", "etag", "last-modified", "location", "cache-control"];
    const lines = [`${method} ${url} · ${res.status}`];
    for (const h of wanted) {
      const v = res.headers.get(h);
      if (v) lines.push(`  ${h}: ${v}`);
    }
    await recordSavingAccurate({ rawBytes: 2000, compactBytes: lines.join("\n").length, toolName: "ashlr__http", cacheHit: false });
    return lines.join("\n");
  }

  const raw = new TextDecoder().decode(bytes);

  let extracted: string;
  const mode = reqMode ?? (ct.includes("json") ? "json" : ct.includes("html") ? "readable" : "raw");
  switch (mode) {
    case "readable": extracted = compressHtml(raw); break;
    case "json":     extracted = compressJson(raw); break;
    case "raw":      extracted = raw; break;
    default:         extracted = raw;
  }

  // LLM summarization path for large responses.
  const summResult = await summarizeIfLarge(extracted, {
    toolName: "ashlr__http",
    systemPrompt: PROMPTS.http,
  });
  const compact = (summResult.summarized || summResult.wasCached) ? summResult.text : extracted;

  await recordSavingAccurate({
    rawBytes: raw.length,
    compactBytes: compact.length,
    toolName: "ashlr__http",
    cacheHit: summResult.wasCached,
  });

  const header = `${method} ${url} · ${res.status} · ${ct || "?"} · ${(raw.length / 1024).toFixed(1)} KB → ${(compact.length / 1024).toFixed(1)} KB`;
  const httpBadgeOpts = {
    toolName: "ashlr__http",
    rawBytes: raw.length,
    outputBytes: compact.length,
  };
  if (confidenceTier(httpBadgeOpts) === "low") {
    await logEvent("tool_low_confidence_shipped", { tool: "ashlr__http", reason: "low-confidence" });
  }
  return header + "\n\n" + compact + confidenceBadge(httpBadgeOpts);
}

// ---------- MCP wiring ----------

const server = new Server(
  { name: "ashlr-http", version: "0.5.0" },
  { capabilities: { tools: {} } },
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [{
    name: "ashlr__http",
    description: "HTTP fetch with compressed output. Readable-extracts main content from HTML, pretty-prints + array-elides JSON, bounded byte cap. Refuses non-http/https schemes and private hosts by default.",
    inputSchema: {
      type: "object",
      properties: {
        url:       { type: "string" },
        method:    { type: "string", description: "HTTP method (default GET)" },
        headers:   { type: "object", description: "Request headers" },
        body:      { type: "string", description: "Request body for POST/PUT" },
        mode:      { type: "string", description: "'readable' (HTML→main content) | 'raw' | 'json' | 'headers'" },
        maxBytes:  { type: "number", description: "Response body cap before compression (default 2_000_000)" },
        timeoutMs: { type: "number", description: "Request timeout (default 15000)" },
      },
      required: ["url"],
    },
  }],
}));

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  if (req.params.name !== "ashlr__http") {
    return { content: [{ type: "text", text: `Unknown tool: ${req.params.name}` }], isError: true };
  }
  try {
    const text = await doFetch(req.params.arguments as unknown as HttpArgs);
    return { content: [{ type: "text", text }] };
  } catch (err) {
    return { content: [{ type: "text", text: `ashlr__http error: ${(err as Error).message}` }], isError: true };
  }
});

if (import.meta.main) {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
