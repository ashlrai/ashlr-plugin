/**
 * ui-helpers.test.ts — behavior contract for scripts/ui.ts, the terminal
 * helpers behind `doctor`, `genome-init`, `ollama-setup` and the status line.
 *
 * ui.ts snapshots NO_COLOR / FORCE_COLOR when first used, so each case runs
 * in a fresh `bun -e` child with an explicit environment. stdout/stderr are
 * pipes there, i.e. "not a TTY" unless FORCE_COLOR says otherwise.
 */

import { describe, expect, test } from "bun:test";
import { join } from "path";

const UI = join(import.meta.dir, "../scripts/ui.ts");

/** Run `body` (which may `return` a JSON-able value) with ui.ts as `ui`. */
function run(body: string, env: Record<string, string> = {}): any {
  const code = `
    const ui = await import(${JSON.stringify(UI)});
    const out = await (async () => { ${body} })();
    process.stdout.write(JSON.stringify(out));
  `;
  const clean: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && k !== "NO_COLOR" && k !== "FORCE_COLOR") clean[k] = v;
  }
  const res = Bun.spawnSync({
    cmd: [process.execPath, "-e", code],
    env: { ...clean, LANG: "en_US.UTF-8", LC_ALL: "en_US.UTF-8", ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  if (res.exitCode !== 0) throw new Error(`child failed: ${res.stderr.toString()}`);
  return JSON.parse(res.stdout.toString());
}

describe("color gating", () => {
  test("piped output is plain: colors return the input verbatim", () => {
    const out = run(`return [ui.isColorEnabled(), ui.c.red("x"), ui.c.bold("y"), ui.prefix.ok("done")];`);
    expect(out[0]).toBe(false);
    expect(out[1]).toBe("x");
    expect(out[2]).toBe("y");
    expect(out[3]).toBe("✓ done");
  });

  test("FORCE_COLOR wraps text in matched open/close escapes", () => {
    const out = run(`return [ui.isColorEnabled(), ui.c.red("x"), ui.c.bold("y")];`, { FORCE_COLOR: "1" });
    expect(out[0]).toBe(true);
    expect(out[1]).toBe("\u001b[31mx\u001b[39m");
    expect(out[2]).toBe("\u001b[1my\u001b[22m");
  });

  test("NO_COLOR beats FORCE_COLOR", () => {
    const out = run(`return [ui.isColorEnabled(), ui.isStderrTTY(), ui.c.green("ok")];`, {
      NO_COLOR: "1",
      FORCE_COLOR: "1",
    });
    expect(out).toEqual([false, false, "ok"]);
  });

  test("prefix helpers keep their message and a distinct glyph each", () => {
    const out: string[] = run(
      `return [ui.prefix.ok("a"), ui.prefix.fail("a"), ui.prefix.warn("a"), ui.prefix.info("a"), ui.prefix.arrow("a")];`,
    );
    for (const line of out) expect(line.endsWith(" a")).toBe(true);
    expect(new Set(out).size).toBe(5);
  });
});

describe("symbols", () => {
  test("UTF-8 locales get glyphs, a C locale falls back to ASCII", () => {
    const utf = run(`return [ui.sym.check, ui.sym.arrow, ui.sym.ellipsis];`, { LC_ALL: "en_US.UTF-8" });
    expect(utf).toEqual(["✓", "→", "…"]);
    if (process.platform !== "win32") {
      const ascii = run(`return [ui.sym.check, ui.sym.arrow, ui.sym.ellipsis, ui.sym.tl];`, {
        LC_ALL: "C",
        LC_CTYPE: "C",
        LANG: "C",
      });
      expect(ascii).toEqual(["v", "->", "...", "+"]);
    }
  });
});

describe("box", () => {
  test("every line has the same visible width", () => {
    const out: string = run(`return ui.box("short\\na much longer line\\nmid", { title: "T" });`);
    const widths = new Set(out.split("\n").map((l) => [...l].length));
    expect(widths.size).toBe(1);
    expect(out).toContain("a much longer line");
    expect(out.split("\n")).toHaveLength(5);
  });

  test("title wider than the body widens the box instead of breaking the border", () => {
    for (const padding of [0, 1, 3]) {
      const out: string = run(
        `return ui.box("ab", { title: "a very long title", padding: ${padding} });`,
      );
      const lines = out.split("\n");
      expect(lines[0]).toContain(" a very long title ");
      expect(new Set(lines.map((l) => [...l].length)).size).toBe(1);
    }
  });

  test("colored boxes measure width without counting escape codes", () => {
    const out: string = run(
      `return ui.box(ui.c.red("red") + "\\nplain!", { color: ui.c.cyan });`,
      { FORCE_COLOR: "1" },
    );
    // eslint-disable-next-line no-control-regex
    const stripped = out.replace(/\u001b\[[0-9;]*m/g, "");
    expect(new Set(stripped.split("\n").map((l) => [...l].length)).size).toBe(1);
  });
});

describe("Spinner", () => {
  const FAKE = `const w = []; const stream = { write: (s) => { w.push(s); return true; } };`;

  test("off a TTY it stays silent except for failures, which are actionable", () => {
    const out = run(`
      ${FAKE}
      const s = new ui.Spinner("working", { stream });
      s.start(); s.update("still"); s.succeed("fine");
      const quiet = w.slice();
      new ui.Spinner("x", { stream }).start().fail("boom");
      return { quiet, all: w };
    `);
    expect(out.quiet).toEqual([]);
    expect(out.all).toEqual(["✗ boom\n"]);
  });

  test("on a TTY it hides the cursor, animates, then restores it and prints a result line", () => {
    const out: string[] = run(
      `
      ${FAKE}
      const s = new ui.Spinner("loading", { stream });
      s.start();
      s.succeed("loaded");
      return w;
    `,
      { FORCE_COLOR: "1" },
    );
    expect(out[0]).toBe("\u001b[?25l");
    expect(out.join("")).toContain("loading");
    const showAt = out.indexOf("\u001b[?25h");
    expect(showAt).toBeGreaterThan(0);
    expect(out[out.length - 1]).toContain("loaded\n");
    // Cursor is restored before the final line is written.
    expect(out.length - 1).toBeGreaterThan(showAt);
  });

  test("stop() ends the animation without printing a result line", () => {
    const out: string[] = run(
      `
      ${FAKE}
      const s = new ui.Spinner("a", { stream });
      s.start(); s.stop(); s.stop();
      return w;
    `,
      { FORCE_COLOR: "1" },
    );
    expect(out.some((s) => s.endsWith("\n"))).toBe(false);
    expect(out.filter((s) => s === "\u001b[?25h")).toHaveLength(1);
  });
});

describe("ProgressBar", () => {
  const FAKE = `const w = []; const stream = { write: (s) => { w.push(s); return true; } };`;

  test("is silent off a TTY", () => {
    const out = run(`
      ${FAKE}
      new ui.ProgressBar({ stream }).start(10, "files").increment(3).finish("done");
      return w;
    `);
    expect(out).toEqual([]);
  });

  test("clamps progress to [0, total] and reports count and percent", () => {
    const out: string[] = run(
      `
      ${FAKE}
      const p = new ui.ProgressBar({ width: 10, stream });
      p.start(4, "files");
      p.increment(99);
      p.update(-5);
      p.update(2);
      return w;
    `,
      { FORCE_COLOR: "1", NO_COLOR: "" },
    );
    const text = out.join("").replace(/\u001b\[[0-9;?]*[a-zA-Z]/g, "").replace(/\r/g, "\n");
    expect(text).toContain("4/4");
    expect(text).toContain("100%");
    expect(text).toContain("0/4");
    expect(text).toContain("2/4");
    expect(text).toContain("50%");
    expect(text).not.toContain("5/4");
  });

  test("a zero total never divides by zero", () => {
    const out: string[] = run(
      `
      ${FAKE}
      new ui.ProgressBar({ stream }).start(0).increment();
      return w;
    `,
      { FORCE_COLOR: "1" },
    );
    expect(out.join("")).toContain("0/0");
    expect(out.join("")).not.toContain("NaN");
  });

  test("finish() restores the cursor and prints the completion message", () => {
    const out: string[] = run(
      `
      ${FAKE}
      new ui.ProgressBar({ stream }).start(1).finish("indexed");
      return w;
    `,
      { FORCE_COLOR: "1" },
    );
    expect(out).toContain("\u001b[?25h");
    expect(out[out.length - 1]).toContain("indexed\n");
  });
});
