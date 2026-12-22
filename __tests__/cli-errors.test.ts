import { describe, expect, test } from "bun:test";
import { mkdtemp, mkdir, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";

import { debugEnabled, formatCliError, formatUnexpected, reportAs, suggestCommand } from "../scripts/lib/cli-errors.ts";

async function runCli(args: readonly string[], home?: string) {
  const h = home ?? (await mkdtemp(join(tmpdir(), "ashlr-errmsg-")));
  const proc = Bun.spawn(["bun", "run", "scripts/cli.ts", ...args], {
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, HOME: h, USERPROFILE: h, ASHLR_CONTEXT_DB_DISABLE: "1" },
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { code, stdout, stderr };
}

/** Every actionable error says what happened and gives a fix line; none leaks a stack. */
function expectActionable(stderr: string, fixContains: string) {
  expect(stderr).toStartWith("ashlr-plugin: ");
  expect(stderr).toContain("\n  fix: ");
  expect(stderr).toContain(fixContains);
  expect(stderr).not.toMatch(/\n\s+at .*\(.*:\d+:\d+\)/);
}

describe("cli-errors helpers", () => {
  test("reportAs writes the named formatCliError to stderr", () => {
    const orig = process.stderr.write;
    let got = "";
    process.stderr.write = ((s: string) => { got += s; return true; }) as typeof process.stderr.write;
    try { reportAs("ashlr x")({ what: "a", fix: "c" }); } finally { process.stderr.write = orig; }
    expect(got).toBe(formatCliError({ what: "a", fix: "c" }, "ashlr x"));
  });

  test("formatCliError renders what / why / fix", () => {
    expect(formatCliError({ what: "a", why: "b", fix: "c" })).toBe("ashlr-plugin: a\n  why: b\n  fix: c\n");
    expect(formatCliError({ what: "a", fix: "c" })).toBe("ashlr-plugin: a\n  fix: c\n");
  });

  test("suggestCommand finds near misses only", () => {
    expect(suggestCommand("stat", ["stats", "tools"])).toBe("stats");
    expect(suggestCommand("docter", ["doctor"])).toBe("doctor");
    expect(suggestCommand("zzzzzz", ["stats", "tools"])).toBeNull();
  });

  test("stack traces only appear under --debug", () => {
    const err = new Error("boom\nsecond line");
    expect(formatUnexpected(err, false)).not.toContain(err.stack!);
    expect(formatUnexpected(err, false)).toContain("unexpected error: boom");
    expect(formatUnexpected(err, false)).not.toContain("second line");
    expect(formatUnexpected(err, true)).toContain(err.stack!);
    expect(debugEnabled(["x", "--debug"], {})).toBe(true);
    expect(debugEnabled(["x"], { ASHLR_DEBUG: "1" })).toBe(true);
    expect(debugEnabled(["x"], {})).toBe(false);
  });
});

describe("ashlr-plugin CLI errors are actionable", () => {
  test("unknown subcommand suggests the nearest command", async () => {
    const r = await runCli(["docter"]);
    expect(r.code).toBe(1);
    expect(r.stderr).toStartWith('ashlr-plugin: unknown subcommand "docter"\n');
    expectActionable(r.stderr, "ashlr-plugin doctor");
  });

  test("unknown subcommand with no near match points at help", async () => {
    const r = await runCli(["zzzzzzzz"]);
    expectActionable(r.stderr, "fix: ashlr-plugin help");
  });

  test("a slash command typed in the terminal says where to run it", async () => {
    for (const [typed, slash] of [["update", "/ashlr-update"], ["status", "/ashlr-status"], ["benchmark", "/ashlr-benchmark"]] as const) {
      const r = await runCli([typed]);
      expect(r.code).toBe(1);
      expect(r.stderr).toStartWith(`ashlr-plugin: unknown subcommand "${typed}"\n`);
      expect(r.stderr).toContain("why: it is a Claude Code slash command");
      expectActionable(r.stderr, `${slash} is a slash command: run it inside Claude Code`);
    }
    const family = await runCli(["genome"]);
    expectActionable(family.stderr, "/ashlr-genome-init");
  });

  test("stats without --json names the command", async () => {
    const r = await runCli(["stats"]);
    expect(r.code).toBe(1);
    expectActionable(r.stderr, "fix: ashlr-plugin stats --json");
  });

  test("stats flag with no value says which flag", async () => {
    const r = await runCli(["stats", "--json", "--tool"]);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("--tool needs a value");
    expectActionable(r.stderr, "ashlr-plugin stats --json --tool <tool>");
  });

  test("bad --since shows the format and an example", async () => {
    const r = await runCli(["stats", "--json", "--since", "yesterday"]);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('got "yesterday"');
    expectActionable(r.stderr, "--since 2026-01-01");
  });

  test("corrupt ledger gives a move-aside fix and no stack", async () => {
    const home = await mkdtemp(join(tmpdir(), "ashlr-errmsg-"));
    await mkdir(join(home, ".ashlr"), { recursive: true });
    await writeFile(join(home, ".ashlr", "stats.json"), "{nope");
    const r = await runCli(["stats", "--json"], home);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("is not valid JSON");
    expectActionable(r.stderr, `mv "${join(home, ".ashlr", "stats.json")}"`);
  });

  test("codex-install without --dry-run explains and shows the command", async () => {
    const r = await runCli(["codex-install"]);
    expect(r.code).toBe(1);
    expectActionable(r.stderr, "ashlr-plugin codex-install --dry-run");
  });

  test("doctor --root without a folder explains", async () => {
    const r = await runCli(["doctor", "--root"]);
    expect(r.code).toBe(1);
    expectActionable(r.stderr, "ashlr-plugin doctor --root <plugin-folder>");
  });

  test("recut-plan with bad args shows a complete example", async () => {
    const r = await runCli(["recut-plan"]);
    expect(r.code).toBe(2);
    expectActionable(r.stderr, "ashlr-plugin recut-plan --base origin/main --head HEAD");
  });

  test("recut-plan outside a repo names the refs and the git fix", async () => {
    const r = await runCli(["recut-plan", "--base", "no-such-ref-xyz"]);
    // Either the diagnosis reports unavailable (exit 2, JSON) or the catch fires.
    expect(r.code).toBe(2);
    if (r.stderr) expectActionable(r.stderr, "git rev-parse --verify");
  });
});
