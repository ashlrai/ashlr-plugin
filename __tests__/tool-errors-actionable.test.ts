/**
 * MCP tool errors say what happened, why, and what to do next, and a caller's
 * mistake (bad path, missing file, no match) is never recorded as a crash.
 * Real crashes keep the `handler crashed` first line, drop the rest of the
 * message, and never carry a stack. (`script-errors-more.test.ts` covers the
 * CLI scripts.)
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawn } from "bun";
import { existsSync } from "fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join, resolve } from "path";

import { CliError } from "../scripts/lib/cli-errors";
import { clampToCwd, isPathRefusal } from "../servers/_cwd-clamp";
import { describeToolFailure, unknownToolResult } from "../servers/_tool-base";
import { ashlrEdit } from "../servers/edit-server";
import { ashlrMultiEdit, multiEditErrorText } from "../servers/multi-edit-server";

const ROOT = resolve(import.meta.dir, "..");
const STACK_FRAME = /\n\s+at .*:\d+:\d+\)?/;

/** Error text from a rejected call, rendered the way the router shows it. */
async function failureText(tool: string, call: Promise<unknown>): Promise<{ text: string; expected: boolean }> {
  try {
    await call;
  } catch (err) {
    return describeToolFailure(tool, err);
  }
  throw new Error("expected the call to fail");
}

function expectWhyFix(text: string) {
  expect(text).toContain("\n  why: ");
  expect(text).toContain("\n  fix: ");
  expect(text).not.toMatch(STACK_FRAME);
}

describe("unknownToolResult", () => {
  test("names the closest real tool", () => {
    const r = unknownToolResult("ashlr__raed", ["ashlr__read", "ashlr__grep"]);
    expect(r.isError).toBe(true);
    expect(r.content[0]!.text).toStartWith("Unknown tool: ashlr__raed\n");
    expectWhyFix(r.content[0]!.text);
    expect(r.content[0]!.text).toContain("fix: call ashlr__read instead");
    expect(r.content[0]!.text).toContain("ashlr-plugin tools --json");
  });

  test("with no near match it points at the tool list", () => {
    const text = unknownToolResult("zzzz", ["ashlr__read"]).content[0]!.text;
    expect(text).toContain("fix: call one of the tools this server lists");
  });

  test("an opt-in tool names its flag", () => {
    const text = unknownToolResult("ashlr__pipe", []).content[0]!.text;
    expect(text).toStartWith("Unknown tool: ashlr__pipe\n");
    expect(text).toContain("ASHLR_PIPE_ENABLE=1");
  });
});

describe("describeToolFailure", () => {
  const fsError = (code: string, path: string) =>
    Object.assign(new Error(`${code}: boom, open '${path}'`), { code, path });

  test("missing file is the caller's error, with a way to find the right path", () => {
    const f = describeToolFailure("ashlr__read", fsError("ENOENT", "/p/src/a.ts"));
    expect(f.expected).toBe(true);
    expect(f.text).toStartWith("ashlr__read: /p/src/a.ts does not exist\n");
    expectWhyFix(f.text);
    expect(f.text).toContain('ashlr__ls {"path": "/p/src"}');
  });

  test("a folder where a file was expected", () => {
    const f = describeToolFailure("ashlr__read", fsError("EISDIR", "/p/src"));
    expect(f.expected).toBe(true);
    expect(f.text).toContain("/p/src is a folder, not a file");
    expect(f.text).toContain('ashlr__ls {"path": "/p/src"}');
  });

  test("permission denied gives the inspect command", () => {
    const f = describeToolFailure("ashlr__write", fsError("EACCES", "/p/locked.ts"));
    expect(f.expected).toBe(true);
    expect(f.text).toContain('ls -ld "/p/locked.ts"');
  });

  test("a CliError renders under the tool name", () => {
    const f = describeToolFailure("ashlr__edit", new CliError({ what: "w", why: "y", fix: "f" }));
    expect(f).toEqual({ expected: true, text: "ashlr__edit: w\n  why: y\n  fix: f" });
  });

  test("a thrown path refusal is passed through, not treated as a crash", () => {
    const msg = "ashlr__write: refused path outside working directory: /etc/x\n(cwd is /p)";
    expect(describeToolFailure("ashlr__write", new Error(msg))).toEqual({ expected: true, text: msg });
  });

  test("a real crash keeps the first line only, says where the record went, and has no stack", () => {
    const err = new TypeError("cannot read properties of undefined\nsecret-ish detail line");
    const f = describeToolFailure("ashlr__grep", err);
    expect(f.expected).toBe(false);
    expect(f.text).toStartWith("[ashlr:ashlr__grep] handler crashed: cannot read properties of undefined\n");
    expect(f.text).not.toContain("secret-ish detail line");
    expect(f.text).not.toContain(err.stack!.split("\n")[1]!);
    expect(f.text).toContain("~/.ashlr/crashes/");
    expect(f.text).toContain("/ashlr-doctor");
    expectWhyFix(f.text);
  });

  test("an fs error without a path is still the caller's problem, with a fix", () => {
    // Bun's read/write-family fs errors carry `code` but no `path`; the caller
    // still named a missing file, so the answer is expected + fix, not a crash.
    const f = describeToolFailure("t", Object.assign(new Error("x"), { code: "ENOENT" }));
    expect(f.expected).toBe(true);
    expect(f.text).toContain("does not exist");
    expect(f.text).toContain("fix: ");
  });
});

describe("clampToCwd refusal", () => {
  test("adds a fix line, keeps the refusal shape, and never suggests a concrete folder to allow", () => {
    const r = clampToCwd("/etc/passwd", "ashlr__read");
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(isPathRefusal(r.message)).toBe(true);
    expect(r.message).toContain("\n  fix: use a path inside ");
    expect(r.message).toContain("ASHLR_ALLOW_PROJECT_PATHS=<absolute folder>");
    expect(r.message).not.toContain("ASHLR_ALLOW_PROJECT_PATHS=/etc");
  });
});

describe("ashlr__edit and ashlr__multi_edit errors", () => {
  let dir: string;
  let cwd: string;
  beforeEach(async () => {
    cwd = process.cwd();
    dir = await mkdtemp(join(tmpdir(), "ashlr-tool-errors-"));
    process.chdir(dir);
    await writeFile(join(dir, "a.ts"), "const a = 1;\nconst a2 = 1;\n");
  });
  afterEach(async () => {
    process.chdir(cwd);
    await rm(dir, { recursive: true, force: true });
  });

  test("empty search", async () => {
    const f = await failureText("ashlr__edit", ashlrEdit({ path: "a.ts", search: "", replace: "x" }));
    expect(f.expected).toBe(true);
    expect(f.text).toStartWith("ashlr__edit: 'search' must not be empty\n");
    expect(f.text).toContain("ashlr__write");
  });

  test("no match tells the caller to re-read and copy exactly, keeping the closest lines", async () => {
    const f = await failureText("ashlr__edit", ashlrEdit({ path: "a.ts", search: "const b = 2;", replace: "x" }));
    expect(f.expected).toBe(true);
    expect(f.text).toStartWith("ashlr__edit: no match for search string in a.ts (strict mode)\n");
    expect(f.text).toContain("Closest lines in file:");
    expect(f.text).toContain('fix: re-read the span with ashlr__read {"path": "a.ts"}');
  });

  test("ambiguous match says how to make it unique", async () => {
    const f = await failureText("ashlr__edit", ashlrEdit({ path: "a.ts", search: "= 1;", replace: "= 2;" }));
    expect(f.text).toStartWith("ashlr__edit: search string matched 2 times in a.ts\n");
    expect(f.text).toContain("strict:false");
    expect(await readFile(join(dir, "a.ts"), "utf-8")).toBe("const a = 1;\nconst a2 = 1;\n");
  });

  test("missing file is answered, not crashed", async () => {
    const f = await failureText("ashlr__edit", ashlrEdit({ path: "nope.ts", search: "x", replace: "y" }));
    expect(f.expected).toBe(true);
    expect(f.text).toContain("nope.ts does not exist");
  });

  test("multi_edit names the failing edit and says nothing was changed", async () => {
    let text = "";
    try {
      await ashlrMultiEdit({ edits: [
        { path: "a.ts", search: "const a = 1;", replace: "const a = 3;" },
        { path: "a.ts", search: "missing", replace: "y" },
      ] });
    } catch (err) {
      text = multiEditErrorText(err);
    }
    expect(text).toStartWith("ashlr__multi_edit: edit[1] search string not found in a.ts\n");
    expect(text).toContain("no file was changed");
    expect(text).toContain("edit[1].search");
    expect(await readFile(join(dir, "a.ts"), "utf-8")).toBe("const a = 1;\nconst a2 = 1;\n");
  });

  test("multi_edit missing field and missing file", async () => {
    const missingField = await ashlrMultiEdit({ edits: [{ path: "a.ts", search: "", replace: "" }] }).catch(multiEditErrorText);
    expect(missingField).toStartWith("ashlr__multi_edit: edit[0] missing 'search'\n");
    expect(missingField).toContain("\n  fix: ");
    const missingFile = await ashlrMultiEdit({ edits: [{ path: "gone.ts", search: "x", replace: "y" }] }).catch(multiEditErrorText);
    expect(missingFile).toContain("gone.ts does not exist");
    expect(missingFile).toContain("\n  fix: ");
  });
});

describe("router answers caller mistakes without writing crash dumps", () => {
  test("missing file on read and a no-match edit", async () => {
    const home = await mkdtemp(join(tmpdir(), "ashlr-tool-errors-home-"));
    const project = await mkdtemp(join(tmpdir(), "ashlr-tool-errors-proj-"));
    await mkdir(join(home, ".ashlr"), { recursive: true });
    await writeFile(join(project, "a.ts"), "const a = 1;\n");
    const call = (id: number, name: string, args: unknown) =>
      ({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });
    const reqs = [
      { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t", version: "1" } } },
      call(2, "ashlr__read", { path: "missing.ts" }),
      call(3, "ashlr__edit", { path: "a.ts", search: "nope", replace: "x" }),
    ];
    try {
      const env: Record<string, string | undefined> = {
        ...process.env, HOME: home, USERPROFILE: home, ASHLR_LAUNCH_CWD: project,
        ASHLR_STATS_SYNC: "1", ASHLR_SESSION_LOG: "0", ASHLR_MCP_HOST: "generic", ASHLR_CONTEXT_DB_DISABLE: "1",
      };
      delete env.CLAUDE_PROJECT_DIR;
      delete env.ASHLR_ALLOW_PROJECT_PATHS;
      const proc = spawn({ cmd: ["bun", "run", join(ROOT, "servers", "_router.ts")], cwd: ROOT, stdin: "pipe", stdout: "pipe", stderr: "pipe", env });
      proc.stdin.write(reqs.map((r) => JSON.stringify(r)).join("\n") + "\n");
      await proc.stdin.end();
      const out = await new Response(proc.stdout).text();
      await proc.exited;
      const byId = new Map(out.split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l)).map((m) => [m.id, m.result]));

      const read = byId.get(2);
      expect(read.isError).toBe(true);
      expect(read.content[0].text).toContain("missing.ts does not exist");
      expect(read.content[0].text).not.toContain("handler crashed");

      const edit = byId.get(3);
      expect(edit.isError).toBe(true);
      expect(edit.content[0].text).toStartWith("ashlr__edit: no match for search string in a.ts");
      expect(edit.content[0].text).toContain("\n  fix: ");

      expect(existsSync(join(home, ".ashlr", "crashes"))).toBe(false);
    } finally {
      await rm(home, { recursive: true, force: true });
      await rm(project, { recursive: true, force: true });
    }
  }, 30_000);
});
