/**
 * diff-semantic-signature.test.ts — the "signature changes" contract of
 * ashlr__diff_semantic: a hunk whose only edit is one declaration line is
 * reported as `file: old -> new`; body edits, whitespace-only reflows and
 * non-declaration lines are not.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawn, spawnSync } from "bun";
import { mkdtemp, rm, writeFile } from "fs/promises";
import { realpathSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { readReplies } from "./_rpc-replies";

const SERVER = join(import.meta.dir, "../servers/diff-semantic-server.ts");

function git(cwd: string, args: string[]): void {
  const res = spawnSync({ cmd: ["git", ...args], cwd, stdout: "pipe", stderr: "pipe" });
  if (res.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${res.stderr.toString()}`);
}

async function semanticDiff(cwd: string, home: string): Promise<string> {
  const msgs = [
    {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t", version: "1" } },
    },
    {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "ashlr__diff_semantic", arguments: { cwd, bypassSummary: true } },
    },
  ];
  const proc = spawn({
    cmd: [process.execPath, "run", SERVER],
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
    // cwd is clamped to allow-listed roots; the fixture repo is under tmpdir.
    env: { ...process.env, HOME: home, USERPROFILE: home, ASHLR_ALLOW_PROJECT_PATHS: realpathSync(tmpdir()) },
  });
  proc.stdin.write(msgs.map((m) => JSON.stringify(m)).join("\n") + "\n");
  proc.stdin.flush();
  const replies = await readReplies(proc, msgs.length);
  const reply = replies.find((m) => m.id === 2);
  return reply.result.content[0].text as string;
}

let repo: string;
let home: string;

beforeEach(async () => {
  repo = await mkdtemp(join(tmpdir(), "ashlr-dsig-repo-"));
  home = await mkdtemp(join(tmpdir(), "ashlr-dsig-home-"));
  git(repo, ["init", "-q", "-b", "main"]);
  git(repo, ["config", "user.email", "t@t"]);
  git(repo, ["config", "user.name", "t"]);
  git(repo, ["config", "commit.gpgsign", "false"]);
});

afterEach(async () => {
  await rm(repo, { recursive: true, force: true });
  await rm(home, { recursive: true, force: true });
});

async function commitThenEdit(file: string, before: string, after: string): Promise<void> {
  await writeFile(join(repo, file), before);
  git(repo, ["add", "."]);
  git(repo, ["commit", "-q", "-m", "base"]);
  await writeFile(join(repo, file), after);
}

const BODY = `  const a = 1;\n  const b = 2;\n  const c = 3;\n  return a + b + c;\n}\n`;

describe("ashlr__diff_semantic · signature changes", () => {
  test("a changed declaration line over an untouched body is reported old -> new", async () => {
    await commitThenEdit(
      "api.ts",
      `export function total(x: number) {\n${BODY}`,
      `export function total(x: number, y: number) {\n${BODY}`,
    );
    const text = await semanticDiff(repo, home);
    expect(text).toContain("signature changes: 1");
    expect(text).toContain("api.ts: export function total(x: number) { -> export function total(x: number, y: number) {");
    expect(text).not.toContain("other changes:");
  });

  test("a body-only edit is not a signature change", async () => {
    await commitThenEdit(
      "api.ts",
      `export function total(x: number) {\n${BODY}`,
      `export function total(x: number) {\n${BODY.replace("a + b + c", "a * b * c")}`,
    );
    const text = await semanticDiff(repo, home);
    expect(text).not.toContain("signature changes");
    expect(text).toContain("api.ts");
  });

  test("a whitespace-only reflow of a declaration is formatting, not a signature change", async () => {
    await commitThenEdit(
      "api.ts",
      `export function total(x: number) {\n${BODY}`,
      `export function total( x:number ) {\n${BODY}`,
    );
    const text = await semanticDiff(repo, home);
    expect(text).not.toContain("signature changes");
  });

  test("a changed non-declaration line is not reported as a signature", async () => {
    await commitThenEdit(
      "api.ts",
      `export function total(x: number) {\n${BODY}`,
      `export function total(x: number) {\n${BODY.replace("const b = 2", "const b = 20")}`,
    );
    const text = await semanticDiff(repo, home);
    expect(text).not.toContain("signature changes");
  });

  test("long signatures are truncated to 80 characters with an ellipsis", async () => {
    const params = (n: number) => Array.from({ length: n }, (_, i) => `argument${i}: string`).join(", ");
    await commitThenEdit(
      "api.ts",
      `export function longName(${params(8)}) {\n${BODY}`,
      `export function longName(${params(9)}) {\n${BODY}`,
    );
    const text = await semanticDiff(repo, home);
    const line = text.split("\n").find((l) => l.includes("api.ts: "));
    expect(line).toBeDefined();
    const [from, to] = line!.replace("  api.ts: ", "").split(" -> ");
    expect(from!.length).toBe(80);
    expect(from!.endsWith("...")).toBe(true);
    expect(to!.length).toBe(80);
  });

  test("two files with signature changes are both listed", async () => {
    await writeFile(join(repo, "a.ts"), `export function one(x: number) {\n${BODY}`);
    await writeFile(join(repo, "b.ts"), `export function two(x: number) {\n${BODY}`);
    git(repo, ["add", "."]);
    git(repo, ["commit", "-q", "-m", "base"]);
    await writeFile(join(repo, "a.ts"), `export function one(x: string) {\n${BODY}`);
    await writeFile(join(repo, "b.ts"), `export function two(x: boolean) {\n${BODY}`);
    const text = await semanticDiff(repo, home);
    expect(text).toContain("signature changes: 2");
    expect(text).toContain("a.ts:");
    expect(text).toContain("b.ts:");
  });
});
