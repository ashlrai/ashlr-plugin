/**
 * runPostToolUseHook is the stdio wrapper every PostToolUse hook shares. The
 * contract: it always prints exactly one valid PostToolUse JSON object and
 * never throws, whatever arrives on stdin or whatever `decide` does.
 */
import { describe, expect, test } from "bun:test";
import { join } from "path";

const COMMON = join(import.meta.dir, "..", "hooks", "pretooluse-common.ts");

async function run(stdin: string, decideBody: string, onError = ""): Promise<{ out: string; code: number | null; err: string }> {
  const script = `
    import { runPostToolUseHook } from ${JSON.stringify(COMMON)};
    await runPostToolUseHook((p) => { ${decideBody} }, ${onError || "undefined"});
  `;
  const proc = Bun.spawn([process.execPath, "-e", script], {
    stdin: new Blob([stdin]),
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, ASHLR_SESSION_LOG: "0" },
  });
  const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  return { out, err, code: await proc.exited };
}

const PASS = { hookSpecificOutput: { hookEventName: "PostToolUse" } };

describe("runPostToolUseHook", () => {
  test("prints what decide returns for a valid payload", async () => {
    const r = await run(
      JSON.stringify({ tool_name: "Edit" }),
      `return { hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: "saw " + p.tool_name } };`,
    );
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out)).toEqual({ hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: "saw Edit" } });
  });

  test("malformed JSON on stdin degrades to a bare pass-through and never calls decide", async () => {
    const r = await run("{not json", `throw new Error("decide must not run");`);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out)).toEqual(PASS);
  });

  test("empty stdin still runs decide with an empty payload", async () => {
    const r = await run("   \n", `return { hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: String(Object.keys(p).length) } };`);
    expect(JSON.parse(r.out).hookSpecificOutput.additionalContext).toBe("0");
  });

  test("a throwing decide degrades to pass-through and reports the error to onDecideError", async () => {
    const r = await run(
      "{}",
      `throw new Error("boom");`,
      `(e) => console.error("reported:" + e.message)`,
    );
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out)).toEqual(PASS);
    expect(r.err).toContain("reported:boom");
  });
});
