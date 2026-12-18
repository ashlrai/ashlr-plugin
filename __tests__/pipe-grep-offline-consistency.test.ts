/**
 * pipe-grep-offline-consistency.test.ts — offline consistency check between
 * the ctx.grep example in docs/ashlr-pipe.md and the example advertised by
 * the ashlr__pipe tool description in servers/pipe-server-handlers.ts.
 *
 * The test parses both sources directly (no network, no registry needed for
 * the static half) and then runs the documented expressions through the
 * real ashlrPipe evaluator with a stubbed ashlr__grep to prove the string
 * return type the prose advertises.
 *
 * Acceptance: both examples must call ctx.grep with the documented `pattern`
 * and `cwd` arguments, keep `bypassSummary: true` on the documented example,
 * and both surfaces must describe a string result.
 */

import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import {
  __restoreRegistryForTests,
  __snapshotRegistryForTests,
  registerTool,
} from "../servers/_tool-base";
import { ashlrPipe } from "../servers/pipe-server";
import catalog from "../servers/_tool-catalog.json" with { type: "json" };

const GUIDE = new URL("../docs/ashlr-pipe.md", import.meta.url);
const HANDLERS = new URL("../servers/pipe-server-handlers.ts", import.meta.url);

const DOC_HEADING = "### Return grep output from a working directory";
const STRING_RESULT_PHRASE = "returns the grep tool's text output as a string";

interface CatalogTool {
  name: string;
  description: string;
  inputSchema: {
    properties?: Record<string, unknown>;
    required?: string[];
  };
}

function grepCatalogTool(): CatalogTool {
  const matches = (catalog as CatalogTool[]).filter((tool) => tool.name === "ashlr__grep");
  expect(matches).toHaveLength(1);
  return matches[0];
}

/** The documented worked example: its JSON request plus surrounding prose. */
async function documentedExample(): Promise<{ section: string; expr: string }> {
  const guide = await readFile(GUIDE, "utf8");
  const section = guide.split(`${DOC_HEADING}\n`)[1]?.split("\n### ")[0];
  if (!section) throw new Error(`Missing section: ${DOC_HEADING}`);
  const request = section.match(/```json\n([\s\S]*?)\n```/)?.[1];
  if (!request) throw new Error(`Missing JSON example in ${DOC_HEADING}`);
  const expr = (JSON.parse(request) as { expr?: unknown }).expr;
  if (typeof expr !== "string") throw new Error("Example request has no expr string");
  return { section, expr };
}

/** The advertised example expression and the description text after it. */
async function advertisedExample(): Promise<{ expr: string; tail: string }> {
  const source = await readFile(HANDLERS, "utf8");
  const match = source.match(/Example: `([^`]+)`([\s\S]*?)(?:inputSchema|"\s*\+\s*"Example:|$)/);
  if (!match) throw new Error("Missing advertised example in pipe-server-handlers.ts");
  return { expr: match[1], tail: match[2] };
}

interface GrepArgs {
  /** `pattern` value when it is a string literal, else undefined. */
  pattern?: string;
  /** Top-level argument names used in the call. */
  keys: string[];
  /** Whether the call spells `bypassSummary: true` at top level. */
  bypassSummaryTrue: boolean;
}

/** Extract the args object of the first `ctx.grep({...})` call in `expr`. */
function grepArgs(expr: string): GrepArgs {
  const at = expr.search(/\bctx\.grep\(/);
  if (at === -1) throw new Error(`No ctx.grep call in: ${expr}`);
  let i = at + "ctx.grep(".length;
  while (i < expr.length && /\s/.test(expr[i])) i++;
  if (expr[i] !== "{") throw new Error(`ctx.grep call has no object literal: ${expr}`);
  const start = i;
  let depth = 0;
  let quote: string | null = null;
  for (; i < expr.length; i++) {
    const ch = expr[i];
    if (quote) {
      if (ch === "\\") i++;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") quote = ch;
    else if (ch === "{") depth++;
    else if (ch === "}" && --depth === 0) break;
  }
  const literal = expr.slice(start, i + 1);

  // Top-level `key: 'value'` pairs: find `pattern:` then its quoted value.
  const keys: string[] = [];
  const patternMatch = literal.match(/\bpattern\s*:\s*(['"])((?:\\.|(?!\1).)*)\1/);
  const bypassSummaryTrue = /\bbypassSummary\s*:\s*true\b/.test(literal);
  let d = 0;
  let q: string | null = null;
  for (let j = 0; j < literal.length; j++) {
    const ch = literal[j];
    if (q) {
      if (ch === "\\") j++;
      else if (ch === q) q = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") q = ch;
    else if ("{[(".includes(ch)) d++;
    else if ("}])".includes(ch)) d--;
    else if (d === 1 && /[A-Za-z_$]/.test(ch)) {
      let end = j + 1;
      while (end < literal.length && /[\w$]/.test(literal[end])) end++;
      let after = end;
      while (after < literal.length && /\s/.test(literal[after])) after++;
      if (literal[after] === ":") keys.push(literal.slice(j, end));
      j = end - 1;
    }
  }
  return { pattern: patternMatch?.[2], keys, bypassSummaryTrue };
}

test("both ctx.grep examples use the grep tool surface documented in the catalog", async () => {
  const [doc, ad] = await Promise.all([documentedExample(), advertisedExample()]);
  const grep = grepCatalogTool();
  const supported = new Set(Object.keys(grep.inputSchema.properties ?? {}));
  const required = grep.inputSchema.required ?? [];

  expect(required).toEqual(["pattern"]);
  expect(supported).toContain("pattern");
  expect(supported).toContain("cwd");
  expect(supported).toContain("bypassSummary");

  for (const [source, example] of [["guide", doc.expr], ["handler", ad.expr]] as const) {
    const args = grepArgs(example);
    for (const name of required) {
      expect(args.keys, `${source} example must include required arg ${name}`).toContain(name);
    }
    expect(args.keys, `${source} example must name the documented working-directory arg`).toContain("cwd");
    expect(args.pattern, `${source} example must search the documented TODO pattern`).toBe("TODO");
    expect(args.bypassSummaryTrue, `${source} example must keep bypassSummary: true`).toBe(true);
    for (const key of args.keys) {
      expect(supported, `${source} example uses unsupported grep arg ${key}`).toContain(key);
    }
  }
});

test("both surfaces describe the grep example as returning a string", async () => {
  const [doc, ad] = await Promise.all([documentedExample(), advertisedExample()]);
  expect(doc.section).toContain(STRING_RESULT_PHRASE);
  expect(ad.tail).toContain(STRING_RESULT_PHRASE);
});

test("the handler example matches the documented grep call and catalog schema", async () => {
  const [doc, ad] = await Promise.all([documentedExample(), advertisedExample()]);
  const grep = grepCatalogTool();
  const pattern = grep.inputSchema.properties?.pattern as { description?: string } | undefined;
  expect(ad.expr.replace(/\s+/g, "")).toBe(doc.expr.replace(/\s+/g, ""));
  expect(pattern?.description).toBe("Query or regex");
});

test("both grep examples return a string offline with the exact TODO arguments", async () => {
  const [doc, ad] = await Promise.all([documentedExample(), advertisedExample()]);
  const output = "my project/src/app.ts:3:TODO fix this\n";
  const registry = __snapshotRegistryForTests();
  const calls: Record<string, unknown>[] = [];
  try {
    registerTool({
      name: "ashlr__grep",
      description: "fixture",
      inputSchema: {},
      handler: async (args) => {
        calls.push(args);
        return { content: [{ type: "text", text: output }] };
      },
    });
    for (const [source, expr] of [["guide", doc.expr], ["handler", ad.expr]] as const) {
      calls.length = 0;
      const result = await ashlrPipe(
        { expr },
        { sessionId: "pipe-grep-offline-consistency", env: {} },
      );
      const value = JSON.parse(result.text);
      expect(typeof value, `${source} example return type`).toBe("string");
      expect(value, `${source} example output`).toBe(output);
      expect(calls, `${source} example grep arguments`).toEqual([
        { pattern: "TODO", cwd: "my project", bypassSummary: true },
      ]);
    }
  } finally {
    __restoreRegistryForTests(registry);
  }
});
