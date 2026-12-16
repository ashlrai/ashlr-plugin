/**
 * post-tool-use-embedding.test.ts — behavior contract for
 * hooks/post-tool-use-embedding.ts.
 *
 * The hook is the PostToolUse re-embed trigger: after an ashlr__edit /
 * ashlr__multi_edit completes, it must return instantly (the agent's tool
 * chain cannot wait on embedding) while a detached `embed-file-worker.ts`
 * child re-embeds the touched file(s) in the background.
 *
 * Pinned contract, exercised end-to-end as a subprocess:
 *   - extracts `tool_input.path` (single edit) and `tool_input.edits[].path`
 *     (multi-edit), skipping non-string entries
 *   - spawns `bun run $CLAUDE_PLUGIN_ROOT/scripts/embed-file-worker.ts <paths>`
 *     detached — hook exit does not wait for the worker
 *   - ASHLR_CONTEXT_DB_DISABLE=1 → immediate exit, no worker
 *   - malformed stdin / no extractable paths → exit 0, no worker
 *   - every run records a "post-tool-use-embedding" hook timing row
 *
 * A fake plugin root carries a stub worker that appends its argv to a marker
 * file; the real worker is never run, so no test writes to a real context.db.
 */

import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join, resolve } from "path";

import { runHook } from "./_pulse-emit-harness";

const HOOK = resolve(import.meta.dir, "..", "hooks", "post-tool-use-embedding.ts");

setDefaultTimeout(15_000);

const STUB_WORKER = `import { appendFileSync } from "fs";
const delay = Number(process.env.EMBED_STUB_DELAY_MS ?? "0");
if (delay > 0) await new Promise((r) => setTimeout(r, delay));
appendFileSync(process.env.EMBED_MARKER!, process.argv.slice(2).join("\\n") + "\\n", "utf-8");
process.exit(0);
`;

interface Fixture {
  home: string;
  root: string;
  marker: string;
  cleanup: () => void;
}

function fixture(): Fixture {
  const home = mkdtempSync(join(tmpdir(), "ashlr-embed-home-"));
  const root = mkdtempSync(join(tmpdir(), "ashlr-embed-root-"));
  mkdirSync(join(root, "scripts"), { recursive: true });
  writeFileSync(join(root, "scripts", "embed-file-worker.ts"), STUB_WORKER);
  const marker = join(mkdtempSync(join(tmpdir(), "ashlr-embed-mark-")), "argv.txt");
  return {
    home,
    root,
    marker,
    cleanup: () => {
      rmSync(home, { recursive: true, force: true });
      rmSync(root, { recursive: true, force: true });
      rmSync(join(marker, ".."), { recursive: true, force: true });
    },
  };
}

function env(f: Fixture, extra: Record<string, string> = {}): Record<string, string> {
  return {
    HOME: f.home,
    CLAUDE_PLUGIN_ROOT: f.root,
    EMBED_MARKER: f.marker,
    ...extra,
  };
}

/** The worker is detached: poll for its marker rather than blocking on it. */
async function waitForMarker(path: string, timeoutMs = 8_000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (existsSync(path)) return readFileSync(path, "utf-8");
    await new Promise((r) => setTimeout(r, 75));
  }
  return "";
}

/** Negative-path settle: long enough for a hypothetical spawn to write. */
async function settle(): Promise<void> {
  await new Promise((r) => setTimeout(r, 1_500));
}

function timings(home: string): Array<Record<string, unknown>> {
  const p = join(home, ".ashlr", "hook-timings.jsonl");
  if (!existsSync(p)) return [];
  return readFileSync(p, "utf-8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
}

describe("hooks/post-tool-use-embedding.ts", () => {
  test("ashlr__edit → detached worker receives the edited path", async () => {
    const f = fixture();
    try {
      const r = await runHook(
        env(f),
        JSON.stringify({ tool_name: "ashlr__edit", tool_input: { path: "/repo/src/app.ts" } }),
        { script: HOOK },
      );
      expect(r.code).toBe(0);

      const out = await waitForMarker(f.marker);
      expect(out.split("\n").filter(Boolean)).toEqual(["/repo/src/app.ts"]);
    } finally {
      f.cleanup();
    }
  });

  test("ashlr__multi_edit → worker receives every string path, skips non-strings", async () => {
    const f = fixture();
    try {
      const r = await runHook(
        env(f),
        JSON.stringify({
          tool_name: "ashlr__multi_edit",
          tool_input: {
            edits: [
              { path: "/repo/a.ts" },
              { path: "/repo/b.ts" },
              { path: 42 },
              { note: "no path key" },
            ],
          },
        }),
        { script: HOOK },
      );
      expect(r.code).toBe(0);

      const out = await waitForMarker(f.marker);
      expect(out.split("\n").filter(Boolean)).toEqual(["/repo/a.ts", "/repo/b.ts"]);
    } finally {
      f.cleanup();
    }
  });

  test("the hook does not wait for the worker (fire-and-forget)", async () => {
    const f = fixture();
    try {
      const started = Date.now();
      const r = await runHook(
        env(f, { EMBED_STUB_DELAY_MS: "2500" }),
        JSON.stringify({ tool_name: "ashlr__edit", tool_input: { path: "/repo/slow.ts" } }),
        { script: HOOK },
      );
      const elapsed = Date.now() - started;
      expect(r.code).toBe(0);
      // The worker sleeps 2.5 s before writing; the hook must return far sooner.
      expect(elapsed).toBeLessThan(2_300);
      // ...and the worker still completes afterwards.
      expect(await waitForMarker(f.marker, 8_000)).toContain("/repo/slow.ts");
    } finally {
      f.cleanup();
    }
  });

  test("ASHLR_CONTEXT_DB_DISABLE=1 → exit 0, worker never spawned", async () => {
    const f = fixture();
    try {
      const r = await runHook(
        env(f, { ASHLR_CONTEXT_DB_DISABLE: "1" }),
        JSON.stringify({ tool_name: "ashlr__edit", tool_input: { path: "/repo/a.ts" } }),
        { script: HOOK },
      );
      expect(r.code).toBe(0);
      await settle();
      expect(existsSync(f.marker)).toBe(false);
    } finally {
      f.cleanup();
    }
  });

  test("malformed stdin → exit 0, worker never spawned", async () => {
    const f = fixture();
    try {
      const r = await runHook(env(f), "not-json{", { script: HOOK });
      expect(r.code).toBe(0);
      await settle();
      expect(existsSync(f.marker)).toBe(false);
    } finally {
      f.cleanup();
    }
  });

  test("payload without extractable paths → exit 0, worker never spawned", async () => {
    const f = fixture();
    try {
      const r = await runHook(
        env(f),
        JSON.stringify({ tool_name: "ashlr__edit", tool_input: { search: "x" } }),
        { script: HOOK },
      );
      expect(r.code).toBe(0);
      await settle();
      expect(existsSync(f.marker)).toBe(false);
    } finally {
      f.cleanup();
    }
  });

  test("empty stdin → exit 0, worker never spawned", async () => {
    const f = fixture();
    try {
      const r = await runHook(env(f), "", { script: HOOK });
      expect(r.code).toBe(0);
      await settle();
      expect(existsSync(f.marker)).toBe(false);
    } finally {
      f.cleanup();
    }
  });

  test("records a post-tool-use-embedding timing row on every run", async () => {
    const f = fixture();
    try {
      const r = await runHook(
        env(f, { ASHLR_CONTEXT_DB_DISABLE: "1" }),
        JSON.stringify({ tool_name: "ashlr__edit", tool_input: { path: "/repo/a.ts" } }),
        { script: HOOK },
      );
      expect(r.code).toBe(0);
      const rows = timings(f.home);
      expect(rows.length).toBeGreaterThan(0);
      expect(rows[0]!.hook).toBe("post-tool-use-embedding");
      expect(rows[0]!.outcome).toBe("ok");
    } finally {
      f.cleanup();
    }
  });
});
