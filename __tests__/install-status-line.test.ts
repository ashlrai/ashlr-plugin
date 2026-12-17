/**
 * install-status-line.test.ts — behavior contract for scripts/install-status-line.ts.
 *
 * The installer edits the user's own ~/.claude/settings.json, so the contract
 * is about what it must never do: clobber another statusLine, drop unrelated
 * keys, overwrite an ashlr toggle the user already chose, or touch a file it
 * cannot parse. Runs as a subprocess against a mkdtemp HOME.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const SCRIPT = resolve(import.meta.dir, "..", "scripts", "install-status-line.ts");
const STATUS_LINE = resolve(import.meta.dir, "..", "scripts", "savings-status-line.ts");
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

function setup(settings?: string) {
  const home = mkdtempSync(join(tmpdir(), "ashlr-install-sl-"));
  dirs.push(home);
  const file = join(home, ".claude", "settings.json");
  if (settings !== undefined) {
    mkdirSync(join(home, ".claude"), { recursive: true });
    writeFileSync(file, settings);
  }
  const run = (...args: string[]) => {
    const r = Bun.spawnSync([process.execPath, "run", SCRIPT, ...args], {
      env: { PATH: process.env.PATH ?? "", HOME: home, USERPROFILE: home, NO_COLOR: "1" },
    });
    return { code: r.exitCode, stdout: r.stdout.toString(), stderr: r.stderr.toString() };
  };
  const read = () => JSON.parse(readFileSync(file, "utf-8"));
  const backups = () =>
    existsSync(join(home, ".claude")) ? readdirSync(join(home, ".claude")).filter((f) => f.includes(".bak-")) : [];
  return { home, file, run, read, backups };
}

describe("install-status-line", () => {
  test.each(["--help", "-h"])("%s prints usage and writes nothing", (flag) => {
    const t = setup();
    const r = t.run(flag);
    expect(r.code).toBe(0);
    expect(r.stdout).toStartWith("usage: bun run scripts/install-status-line.ts");
    expect(existsSync(t.file)).toBe(false);
  });

  test("creates settings.json with the status line and default toggles when none exists", () => {
    const t = setup();
    const r = t.run();
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("created");
    const s = t.read();
    expect(s.statusLine.type).toBe("command");
    expect(s.statusLine.command).toBe(`bun run ${STATUS_LINE}`);
    expect(s.ashlr).toEqual({
      statusLine: true,
      statusLineSession: true,
      statusLineLifetime: true,
      statusLineTips: true,
    });
    expect(t.backups()).toEqual([]);
  });

  test("keeps every unrelated key and backs up the original before writing", () => {
    const original = JSON.stringify({ theme: "dark", permissions: { allow: ["Bash(ls)"] } });
    const t = setup(original);
    expect(t.run().code).toBe(0);
    const s = t.read();
    expect(s.theme).toBe("dark");
    expect(s.permissions).toEqual({ allow: ["Bash(ls)"] });
    const [backup] = t.backups();
    expect(backup).toBeDefined();
    expect(readFileSync(join(t.home, ".claude", backup!), "utf-8")).toBe(original);
  });

  test("never replaces a statusLine the user pointed somewhere else", () => {
    const custom = { type: "command", command: "my-own-status.sh" };
    const t = setup(JSON.stringify({ statusLine: custom }));
    const r = t.run();
    expect(r.code).toBe(0);
    expect(t.read().statusLine).toEqual(custom);
    expect(r.stderr).toContain("leaving it alone");
    expect(r.stderr).toContain(`bun run ${STATUS_LINE}`);
  });

  test("keeps toggles the user already set and only fills the missing ones", () => {
    const t = setup(JSON.stringify({ ashlr: { statusLineTips: false } }));
    expect(t.run().code).toBe(0);
    const { ashlr } = t.read();
    expect(ashlr.statusLineTips).toBe(false);
    expect(ashlr.statusLine).toBe(true);
    expect(ashlr.statusLineSession).toBe(true);
    expect(ashlr.statusLineLifetime).toBe(true);
  });

  test("refreshes a moved ashlr install path but is otherwise idempotent", () => {
    const stale = { type: "command", command: "bun run /old/place/savings-status-line.ts", padding: 0 };
    const t = setup(JSON.stringify({ statusLine: stale }));
    expect(t.run().stdout).toContain("refreshed statusLine command path");
    const after = t.read();
    expect(after.statusLine.command).toBe(`bun run ${STATUS_LINE}`);

    const second = t.run();
    expect(second.stdout).toContain("already installed (no change)");
    expect(t.read()).toEqual(after);
  });

  test("refuses to touch a settings file it cannot parse", () => {
    const t = setup("{ not json");
    const r = t.run();
    expect(r.code).not.toBe(0);
    expect(r.stderr).toContain("not valid JSON");
    expect(readFileSync(t.file, "utf-8")).toBe("{ not json");
    expect(t.backups()).toEqual([]);
  });
});
