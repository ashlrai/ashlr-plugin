/**
 * read-server — ashlr__read tool implementation.
 *
 * Owns the snipCompact + summarization pipeline for file reads.
 * Uses _read-cache for per-session mtime-keyed caching.
 */

import { readFile, realpath } from "fs/promises";
import { statSync } from "fs";
import { compactReadContent, isCodeFile, numberCodeLines } from "./_efficiency-shared";
import { summarizeIfLarge, PROMPTS, confidenceBadge, confidenceTier, DEFAULT_THRESHOLD_BYTES } from "./_summarize";
import { tunedThreshold } from "./_tuner";
import { basename, dirname, extname, join } from "path";

const CONTROL_IN_PATH = /[\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]/u;

/** Show a path in a header without letting control characters break the line. */
function displayPath(p: string): string {
  return CONTROL_IN_PATH.test(p)
    ? JSON.stringify(p).replace(/[\x7f-\x9f\u2028-\u202e\u2066-\u2069]/gu, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`)
    : p;
}

/** Long path for a missing file: realpath the parent, then reattach the name.
 * Bun's fs error keeps the 8.3 form (`RUNNER~1`) while `fs.promises.realpath`
 * returns `runneradmin`. Callers compare those and must see one path. */
async function canonicalReadPath(abs: string): Promise<string> {
  try {
    return await realpath(abs);
  } catch {
    try {
      return join(await realpath(dirname(abs)), basename(abs));
    } catch {
      return abs;
    }
  }
}

async function readText(abs: string, reportedPath: string): Promise<string> {
  const opened = await canonicalReadPath(abs);
  try {
    const text = await readFile(opened, "utf-8");
    // A NUL byte never appears in source or prose: this is an image, archive,
    // database or UTF-16 file, and dumping it would only fill the context
    // with replacement characters.
    if (text.includes("\0")) {
      throw new CliError({
        what: `${displayPath(reportedPath)} is a binary file, not text`,
        why: "it contains NUL bytes, so reading it as text would return unreadable characters",
        fix: `check what it is with: file "${reportedPath}"  then open it with a tool made for it (for a text file in UTF-16, convert it first: iconv -f UTF-16 -t UTF-8 "${reportedPath}")`,
      });
    }
    return text;
  } catch (err) {
    if (err instanceof CliError) throw err;
    if (CONTROL_IN_PATH.test(reportedPath)) {
      return `ashlr__read: cannot read ${displayPath(reportedPath)}`;
    }
    const message = err instanceof Error ? err.message : String(err);
    const code = (err as { code?: string } | null)?.code
      ?? (message.startsWith("ENOENT") ? "ENOENT" : undefined);
    // Bun's EISDIR (and some EACCES) carry no `path`; without one the tool
    // boundary cannot tell a bad argument from a crash. Attach the path so a
    // folder or unreadable file gets the shared what/why/fix text.
    if (code === "ENOENT" || (code && typeof (err as { path?: unknown }).path !== "string")) {
      throw Object.assign(new Error(message), { code, path: opened });
    }
    throw err;
  }
}
import { logEvent } from "./_events";
import { recordSaving } from "./_stats";
import { clampToCwd, primaryProjectRoot } from "./_cwd-clamp";
import { getCached, setCached } from "./_read-cache";
import { CliError, formatCliError } from "../scripts/lib/cli-errors";
import type { PrefetchTier } from "./_prefetch";
import { isProSync } from "./_pro";
import { homeWithOverride } from "./_home.ts";

// _prefetch, _ast-languages and _ast-skeleton stay out of the eager import
// graph: prefetch is fire-and-forget anyway, and the AST pair (which pulls in
// web-tree-sitter) is only needed when a read actually renders a skeleton.
// Importing them eagerly cost ~25 ms on the first ashlr__read of a session.
const astLanguage = async (abs: string): Promise<boolean> => {
  try {
    const { resolveLanguage } = await import("./_ast-languages");
    const lang = resolveLanguage(abs);
    return lang === "typescript" || lang === "tsx" || lang === "javascript";
  } catch {
    // A failed AST-language load degrades to the snipCompact path, the same
    // outcome an unsupported language produces.
    return false;
  }
};

/**
 * Minimum content byte-length before AST skeleton rendering is attempted.
 * Below this threshold the full snipCompact path is cheaper.
 */
export const AST_THRESHOLD = 6144;

/** A refused line range: what/why/fix text, returned (not thrown) like the other range answers. */
function rangeError(what: string, why: string, fix: string): string {
  return formatCliError({ what, why, fix }, "ashlr__read").trimEnd();
}

/** NaN and Infinity print as themselves (JSON would say null); strings keep their quotes. */
function shownValue(v: unknown): string {
  return typeof v === "string" ? JSON.stringify(v) : String(v);
}

export async function ashlrRead(input: { path: string; bypassSummary?: boolean; preserveLineNumbers?: boolean; mode?: "auto" | "ast" | "snip"; startLine?: unknown; endLine?: unknown }): Promise<string> {
  // An empty path resolves to the project folder and used to surface as a
  // directory-read crash; say what is missing instead.
  if (input.path.trim() === "") {
    throw new CliError({
      what: "'path' is required",
      why: "ashlr__read reads one file and no path was given",
      fix: 'pass a file path, for example ashlr__read {"path": "src/index.ts"}; to see what is there, call ashlr__ls {"path": "."}',
    });
  }
  const clamp = clampToCwd(input.path, "ashlr__read");
  if (!clamp.ok) return clamp.message;
  const abs = clamp.abs;

  // Keep range reads separate from the whole-file cache and processing pipeline.
  if (input.startLine !== undefined || input.endLine !== undefined) {
    const pathArg = JSON.stringify(input.path);
    if (input.startLine === undefined) {
      return rangeError("endLine requires startLine", "a range read starts at startLine and endLine only bounds it",
        `pass both, for example ashlr__read {"path": ${pathArg}, "startLine": 1, "endLine": ${typeof input.endLine === "number" ? input.endLine : 200}}`);
    }
    if (typeof input.startLine !== "number" || !Number.isFinite(input.startLine)) {
      return rangeError("startLine must be a finite number", `got ${shownValue(input.startLine)}`,
        `pass a 1-based line number, for example ashlr__read {"path": ${pathArg}, "startLine": 1}`);
    }
    if (input.endLine !== undefined && (typeof input.endLine !== "number" || !Number.isFinite(input.endLine))) {
      return rangeError("endLine must be a finite number", `got ${shownValue(input.endLine)}`,
        `pass a line number, or omit endLine to read 200 lines from startLine`);
    }
    const start = Math.max(1, Math.floor(input.startLine));
    const end = input.endLine === undefined ? start + 199 : Math.floor(input.endLine as number);
    if (end < start) {
      return rangeError(`reversed line range (startLine ${start} > endLine ${end})`, "endLine must be at or after startLine",
        `swap them: ashlr__read {"path": ${pathArg}, "startLine": ${end}, "endLine": ${start}}`);
    }
    const content = await readText(abs, input.path);
    const lines = content.split("\n");
    if (start > lines.length) {
      return rangeError(`startLine ${start} is outside the file`, `${displayPath(input.path)} has ${lines.length} line${lines.length === 1 ? "" : "s"}`,
        `read from the top with ashlr__read {"path": ${pathArg}, "startLine": 1}, or omit startLine for the whole file`);
    }
    const cappedEnd = Math.min(lines.length, end);
    const pad = String(cappedEnd).length;
    const pathLabel = displayPath(input.path);
    return `${pathLabel} L${start}-L${cappedEnd} of ${lines.length}\n` +
      lines.slice(start - 1, cappedEnd).map((line, i) => `${String(start + i).padStart(pad, " ")}: ${line}`).join("\n");
  }

  // Cache hit path: same absolute path + unchanged mtime → return cached result.
  let mtimeMs = 0;
  try {
    mtimeMs = statSync(abs).mtimeMs;
    const hit = getCached(abs);
    if (hit && hit.mtimeMs === mtimeMs && input.bypassSummary !== true) {
      // On a repeat read we would otherwise have re-paid the full source bytes.
      // Credit the original-size saving again since the agent received zero new
      // tokens of file content.
      await recordSaving(hit.sourceBytes, 0, "ashlr__read");
      return `(cached)\n${hit.result}`;
    }
  } catch {
    // If stat fails (broken symlink, perms), fall through to the normal read
    // path which will surface a descriptive error.
  }

  const content = await readText(abs, input.path);

  // ------------------------------------------------------------------
  // AST skeleton path: for large wired-language files in auto/ast mode,
  // return signatures-only skeleton instead of snipCompact head+tail.
  // Falls back to snipCompact on ANY failure (null return from skeleton).
  // ------------------------------------------------------------------
  const mode = input.mode ?? "auto";
  const wantAst =
    input.bypassSummary !== true &&
    mode !== "snip" &&
    (mode === "ast" ||
      (isCodeFile(abs) &&
        content.length > AST_THRESHOLD &&
        (await astLanguage(abs))));

  if (wantAst) {
    // Falls back to snipCompact on ANY failure — including the module itself.
    const skel = await import("./_ast-skeleton")
      .then((m) => m.renderAstSkeleton(abs, content))
      .catch(() => null);
    if (skel !== null && skel.length < content.length) {
      await recordSaving(content.length, skel.length, "ashlr__read");
      const skelBadgeOpts = {
        toolName: "ashlr__read",
        rawBytes: content.length,
        outputBytes: skel.length,
        fellBack: false,
        extra: `ast-skeleton${mtimeMs > 0 ? ` · mtime=${mtimeMs}` : ""}`,
      };
      const skelBadge = confidenceBadge(skelBadgeOpts);
      const skelNote =
        "\n// [ast-skeleton] Signatures only. Use bypassSummary:true to get the full file.";
      const skelResult = skel + skelNote + skelBadge;
      if (mtimeMs > 0) {
        setCached(abs, {
          mtimeMs,
          result: skelResult,
          sourceBytes: content.length,
        });
      }
      return skelResult;
    }
    // skeleton was null or not smaller → fall through to snipCompact
  }

  // For code files, prepend 1-based line numbers to every line before
  // snipCompact runs so `file:line` citations survive truncation.
  const preserveLineNumbers =
    input.preserveLineNumbers ?? isCodeFile(abs);
  const renderedContent = preserveLineNumbers
    ? numberCodeLines(content)
    : content;

  const out = compactReadContent(renderedContent);

  if (!(renderedContent.length > out.length)) {
    await logEvent("tool_noop", { tool: "ashlr__read", reason: "small-file" });
  }
  const summarizeInput = renderedContent.length > out.length ? renderedContent : out;
  // Self-tuning: per-repo detail level for ashlr__read on this extension (undefined = unchanged).
  const tunedBytes = tunedThreshold(
    "ashlr__read", extname(abs).toLowerCase(), DEFAULT_THRESHOLD_BYTES,
    homeWithOverride(),
  );
  const summarized = await summarizeIfLarge(summarizeInput, {
    toolName: "ashlr__read",
    ...(tunedBytes === undefined ? {} : { thresholdBytes: tunedBytes }),
    systemPrompt: PROMPTS.read,
    bypass: input.bypassSummary === true,
  });
  const finalText = summarized.summarized || summarized.fellBack || input.bypassSummary ? summarized.text : out;
  const finalBytes = summarized.summarized || summarized.fellBack ? summarized.outputBytes : out.length;
  await recordSaving(content.length, finalBytes, "ashlr__read");

  const badgeOpts = {
    toolName: "ashlr__read",
    rawBytes: content.length,
    outputBytes: finalBytes,
    fellBack: summarized.fellBack,
    extra: mtimeMs > 0 ? `mtime=${mtimeMs}` : undefined,
  };
  if (confidenceTier(badgeOpts) === "low") {
    await logEvent("tool_low_confidence_shipped", { tool: "ashlr__read", reason: "low-confidence" });
  }
  const badge = confidenceBadge(badgeOpts);
  const finalTextWithBadge = finalText + badge;

  // Cache the fully computed result for this (path, mtimeMs). Skip caching
  // when bypassSummary was used — that's an opt-out path and shouldn't
  // poison future non-bypass calls.
  if (input.bypassSummary !== true && mtimeMs > 0) {
    setCached(abs, { mtimeMs, result: finalTextWithBadge, sourceBytes: content.length });
  }

  // Fire-and-forget predictive prefetch — Q3 supporting pillar. Scans X's
  // imports via lightweight regex and pre-caches the top-N neighbours so the
  // next ashlr__read on any of them is instant.
  //
  // MUST NOT be awaited. The module loads lazily so its import cost lands
  // after the reply; setImmediate inside schedulePrefetch then defers the
  // real work to a later tick.
  try {
    const tier: PrefetchTier = isProSync() ? "pro" : "free";
    // Pro tier is the conservative default — team plans get bumped via cap.
    // schedulePrefetch clamps to per-tier cap regardless of what we pass.
    void import("./_prefetch")
      .then(({ schedulePrefetch }) =>
        schedulePrefetch(abs, {
          tier,
          maxNeighbors: 10,
          cwd: primaryProjectRoot(),
        }),
      )
      .catch(() => undefined);
  } catch {
    // Never let prefetch failures touch the read path.
  }

  return finalTextWithBadge;
}
