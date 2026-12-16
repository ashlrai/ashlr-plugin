/**
 * savings-server.test.ts — behavior contract for ashlr__savings (ashlrSavings).
 *
 * Users run /ashlr-savings to see what the plugin saved them. The report must
 * start empty without crashing, count recorded calls in the session and
 * all-time columns, and break the session down per tool. Runs in a subprocess
 * against a mkdtemp HOME so no real stats are read or written.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..");
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

async function report(setupCode: string): Promise<string> {
  const home = mkdtempSync(join(tmpdir(), "ashlr-savings-"));
  dirs.push(home);
  const code = `
    import { recordSaving } from ${JSON.stringify(join(ROOT, "servers/_stats.ts"))};
    import { ashlrSavings } from ${JSON.stringify(join(ROOT, "servers/savings-server.ts"))};
    ${setupCode}
    process.stdout.write(await ashlrSavings());
  `;
  const proc = Bun.spawn([process.execPath, "-e", code], {
    cwd: ROOT,
    stdout: "pipe",
    stderr: "pipe",
    env: {
      PATH: process.env.PATH ?? "",
      HOME: home,
      USERPROFILE: home,
      NO_COLOR: "1",
      CLAUDE_SESSION_ID: "savings-test-session",
      ASHLR_STATS_SYNC: "0",
    },
  });
  const [out, err, exit] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (exit !== 0) throw new Error(`savings subprocess failed (${exit}): ${err}`);
  return out;
}

describe("ashlr__savings report", () => {
  test("renders a zeroed report with no stats on disk", async () => {
    const out = await report("");
    expect(out).toContain("ashlr savings");
    expect(out).toContain("this session");
    expect(out).toContain("all-time");
    expect(out).toContain("(no calls yet this session)");
    expect(out).toContain("last 7 days");
  });

  test("counts recorded calls and lists the tools that saved tokens", async () => {
    const out = await report(`
      await recordSaving(40000, 2000, "ashlr__read");
      await recordSaving(40000, 2000, "ashlr__read");
      await recordSaving(80000, 1000, "ashlr__grep");
    `);
    expect(out).not.toContain("(no calls yet this session)");
    expect(out).toContain("ashlr__read");
    expect(out).toContain("ashlr__grep");
    // Three calls recorded, in both the session and all-time columns.
    expect(out.match(/calls\s+3/g)?.length).toBe(2);
  });
});
