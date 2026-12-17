/**
 * The scripts behind the slash commands and the two node launchers print
 * errors as: what happened, why, and the exact command that fixes it. Stack
 * traces stay behind ASHLR_DEBUG=1. (`__tests__/cli-errors.test.ts` covers the
 * `ashlr-plugin` CLI itself.)
 */
import { describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join, resolve } from "path";

import { CliError, formatCliError, formatError } from "../scripts/lib/cli-errors.ts";

const ROOT = resolve(import.meta.dir, "..");
const script = (name: string) => join(ROOT, "scripts", name);
const tmp = () => mkdtempSync(join(tmpdir(), "ashlr-script-errors-"));

async function run(cmd: string[], env: Record<string, string> = {}, cwd = ROOT) {
  const home = env.HOME ?? tmp();
  const proc = Bun.spawn(cmd, {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
    env: { PATH: process.env.PATH ?? "", NO_COLOR: "1", HOME: home, USERPROFILE: home, ...env },
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { code, stdout, stderr };
}
const bunRun = (name: string, args: string[] = [], env: Record<string, string> = {}) =>
  run([process.execPath, "run", script(name), ...args], env);

const STACK_FRAME = /\n\s+at .*:\d+:\d+\)?/;

/** `<name>: <what>`, then a why line, then a fix line, and no stack frame. */
function expectActionable(stderr: string, name: string, what: string, fix: string) {
  expect(stderr).toContain(`${name}${name.endsWith("]") ? "" : ":"} ${what}`);
  expect(stderr).toContain("\n  why: ");
  expect(stderr).toContain("\n  fix: ");
  expect(stderr.slice(stderr.indexOf("\n  fix: "))).toContain(fix);
  expect(stderr).not.toMatch(STACK_FRAME);
}

describe("formatError", () => {
  test("names the program that was run", () => {
    expect(formatCliError({ what: "a", fix: "c" }, "ashlr genome-init")).toBe("ashlr genome-init: a\n  fix: c\n");
  });

  test("renders a CliError as written, with no bug-report text", () => {
    const out = formatError(new CliError({ what: "w", why: "y", fix: "f" }), true, "ashlr x");
    expect(out).toBe("ashlr x: w\n  why: y\n  fix: f\n");
  });

  test("a refused write names the file and how to inspect it", () => {
    const err = Object.assign(new Error("EACCES: permission denied, open '/x/settings.json'"), {
      code: "EACCES",
      path: "/x/settings.json",
    });
    const out = formatError(err, false, "ashlr install-permissions");
    expectActionable(out, "ashlr install-permissions", "permission denied on /x/settings.json", 'ls -ld "/x/settings.json"');
    expect(out).not.toContain("this is a bug");
  });

  test("anything else is unexpected and points at the doctor", () => {
    const out = formatError(new Error("boom"), false, "ashlr x");
    expectActionable(out, "ashlr x", "unexpected error: boom", "/ashlr-doctor");
    expect(out).toContain("ASHLR_DEBUG=1");
  });
});

describe("script entry points hide the stack unless ASHLR_DEBUG=1", () => {
  const crash = `import { exitWithError } from ${JSON.stringify(script("lib/cli-errors.ts"))};
    Promise.reject(new Error("boom")).catch(exitWithError("ashlr demo", 3));`;

  test("default: one actionable message, the script's own exit code", async () => {
    const r = await run([process.execPath, "-e", crash]);
    expect(r.code).toBe(3);
    expectActionable(r.stderr, "ashlr demo", "unexpected error: boom", "/ashlr-doctor");
  });

  test("ASHLR_DEBUG=1 adds the stack", async () => {
    const r = await run([process.execPath, "-e", crash], { ASHLR_DEBUG: "1" });
    expect(r.code).toBe(3);
    expect(r.stderr).toStartWith("ashlr demo: unexpected error: boom\n");
    expect(r.stderr).toContain("Error: boom\n");
    expect(r.stderr).toMatch(STACK_FRAME);
  });
});

describe("genome-init", () => {
  const cmd = `bun run "${script("genome-init.ts")}"`;

  test("no --dir", async () => {
    const r = await bunRun("genome-init.ts");
    expect(r.code).toBe(1);
    expectActionable(r.stderr, "ashlr genome-init", "no project folder given", `${cmd} --dir "$(pwd)"`);
    expect(r.stderr).toContain("/ashlr-genome-init");
  });

  test("--dir that does not exist", async () => {
    const missing = join(tmp(), "nope");
    const r = await bunRun("genome-init.ts", ["--dir", missing]);
    expect(r.code).toBe(1);
    expectActionable(r.stderr, "ashlr genome-init", `project folder not found: ${missing}`, `${cmd} --dir "$(pwd)"`);
  });

  test("existing genome is left alone and the overwrite command is spelled out", async () => {
    const dir = tmp();
    const marker = join(dir, ".ashlrcode", "genome", "manifest.json");
    mkdirSync(join(dir, ".ashlrcode", "genome"), { recursive: true });
    writeFileSync(marker, "{}");
    const r = await bunRun("genome-init.ts", ["--dir", dir]);
    expect(r.code).toBe(1);
    expectActionable(r.stderr, "ashlr genome-init", "a genome already exists at ", `${cmd} --dir "${dir}" --force`);
    expect(readFileSync(marker, "utf8")).toBe("{}");
  });
});

describe("set-hook-mode", () => {
  const fix = `bun run "${script("set-hook-mode.ts")}" redirect`;

  test("unknown mode lists the valid ones", async () => {
    const r = await bunRun("set-hook-mode.ts", ["bogus"]);
    expect(r.code).toBe(1);
    expectActionable(r.stderr, "ashlr set-hook-mode", 'invalid hook mode "bogus"', fix);
    expect(r.stderr).toContain("why: the mode must be one of: redirect, nudge, off");
  });

  test("no mode", async () => {
    const r = await bunRun("set-hook-mode.ts");
    expect(r.code).toBe(1);
    expectActionable(r.stderr, "ashlr set-hook-mode", "no hook mode given", fix);
  });
});

describe("install-status-line", () => {
  test("malformed settings.json is left untouched and the rerun command is given", async () => {
    const home = tmp();
    const settings = join(home, ".claude", "settings.json");
    mkdirSync(join(home, ".claude"));
    writeFileSync(settings, "{nope");
    const r = await bunRun("install-status-line.ts", [], { HOME: home });
    expect(r.code).toBe(1);
    expectActionable(
      r.stderr,
      "ashlr install-status-line",
      `${settings} is not valid JSON, so it was left untouched`,
      `bun run "${script("install-status-line.ts")}"`,
    );
    expect(r.stderr).not.toContain("this is a bug");
    expect(readFileSync(settings, "utf8")).toBe("{nope");
  });
});

describe("team genome scripts without a sign-in", () => {
  test("genome-keygen says to sign in", async () => {
    const r = await bunRun("genome-keygen.ts");
    expect(r.code).toBe(2);
    expectActionable(r.stderr, "ashlr genome-keygen", "you are not signed in to Ashlr on this machine", "/ashlr-upgrade");
  });

  test("genome-team-init says to sign in", async () => {
    const r = await bunRun("genome-team-init.ts", ["--cwd", tmp()]);
    expect(r.code).toBe(2);
    expectActionable(r.stderr, "ashlr genome-team-init", "you are not signed in to Ashlr on this machine", "/ashlr-upgrade");
  });

  test("genome-team-init with an empty token file says so", async () => {
    const home = tmp();
    mkdirSync(join(home, ".ashlr"));
    writeFileSync(join(home, ".ashlr", "pro-token"), "\n");
    const r = await bunRun("genome-team-init.ts", ["--cwd", tmp()], { HOME: home });
    expect(r.code).toBe(2);
    expectActionable(r.stderr, "ashlr genome-team-init", "the stored Ashlr sign-in is empty", "/ashlr-upgrade");
  });
});

describe("node launchers without bun", () => {
  // PATH is empty and HOME has no ~/.bun, so neither launcher can find bun.
  const noBun = { PATH: "" };

  test("ashlr-plugin gives the install command", async () => {
    const r = await run([process.execPath, script("ashlr-plugin.mjs"), "stats", "--json"], noBun);
    expect(r.code).toBe(1);
    expect(r.stdout).toBe("");
    expectActionable(r.stderr, "ashlr-plugin", "ashlr-plugin needs Bun 1.3 or newer", "curl -fsSL https://bun.sh/install | bash");
    expect(r.stderr).toContain("run ashlr-plugin again");
  });

  test("the MCP bootstrap says the server did not start and why nothing was installed", async () => {
    const r = await run([process.execPath, script("bootstrap.mjs")], { ...noBun, ASHLR_NO_AUTO_INSTALL: "1" });
    expect(r.code).toBe(1);
    expect(r.stdout).toBe("");
    expectActionable(r.stderr, "[ashlr:bootstrap]", "bun not found, so the ashlr MCP server did not start", "curl -fsSL https://bun.sh/install | bash");
    expect(r.stderr).toContain("why: ASHLR_NO_AUTO_INSTALL=1 is set");
  });

  const posix = process.platform === "win32" ? test.skip : test;

  posix("a failed bun install reports the exit status and the command to run by hand", async () => {
    const bin = tmp();
    writeFileSync(join(bin, "bash"), "#!/bin/sh\nexit 7\n");
    chmodSync(join(bin, "bash"), 0o755);
    const r = await run([process.execPath, script("bootstrap.mjs")], { PATH: bin });
    expect(r.code).toBe(1);
    expectActionable(r.stderr, "[ashlr:bootstrap]", "the bun installer failed", "curl -fsSL https://bun.sh/install | bash");
    expect(r.stderr).toContain("why: the install command exited 7");
  });

  posix("bun installed but not visible says how to confirm it", async () => {
    const bin = tmp();
    writeFileSync(join(bin, "bash"), "#!/bin/sh\nexit 0\n");
    chmodSync(join(bin, "bash"), 0o755);
    const r = await run([process.execPath, script("bootstrap.mjs")], { PATH: bin });
    expect(r.code).toBe(1);
    expectActionable(r.stderr, "[ashlr:bootstrap]", "bun installed but still not visible", "bun --version");
  });
});
