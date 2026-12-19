/**
 * hooks/_hook-stdin.ts: a finished hook must exit at once, not wait out the
 * timeout it raced against. Measured before the fix: SubagentStop 258ms,
 * Stop 104ms, against ~40ms for a hook that only does its work.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { raceWithTimeout, readStdinWithin } from "../hooks/_hook-stdin";

const HOOKS = join(import.meta.dir, "..", "hooks");
const HELPER = join(HOOKS, "_hook-stdin.ts");

async function runChild(stdin: "closed" | "open", body: string) {
  const script = `import { raceWithTimeout, readStdinWithin } from ${JSON.stringify(HELPER)};\n${body}`;
  const proc = Bun.spawn(["bun", "-e", script], {
    stdin: stdin === "closed" ? new Blob(['{"session_id":"s1"}']) : "pipe",
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, HOME: process.env.HOME ?? "" },
  });
  const start = performance.now();
  if (stdin === "open") setTimeout(() => proc.kill(), 8000);
  const out = await new Response(proc.stdout).text();
  await proc.exited;
  return { out: out.trim(), ms: performance.now() - start };
}

describe("raceWithTimeout", () => {
  test("returns the work result and clears its timer", async () => {
    expect(await raceWithTimeout(Promise.resolve(7), 10_000, "late")).toBe(7);
  });

  test("returns the fallback when the work is slower than the ceiling", async () => {
    expect(await raceWithTimeout(new Promise(() => {}), 20, "late")).toBe("late");
  });

  test("a process whose work finished does not wait out the timeout", async () => {
    const { out, ms } = await runChild(
      "closed",
      `console.log(await raceWithTimeout(Promise.resolve("done"), 5000, "late"));`,
    );
    expect(out).toBe("done");
    expect(ms).toBeLessThan(2500);
  });
});

describe("readStdinWithin", () => {
  test("reads a closed pipe in full, trimmed", async () => {
    const { out, ms } = await runChild("closed", `console.log(await readStdinWithin(5000));`);
    expect(out).toBe('{"session_id":"s1"}');
    expect(ms).toBeLessThan(2500);
  });

  test("gives up on a pipe that never closes", async () => {
    const { out } = await runChild("open", `console.log(JSON.stringify(await readStdinWithin(50))); process.exit(0);`);
    expect(out).toBe('""');
  });

  test("is exported for in-process use", () => {
    expect(typeof readStdinWithin).toBe("function");
  });
});

describe("hooks do not race against a bare timer", () => {
  // `Promise.race([work, new Promise(r => setTimeout(r, N))])` keeps the hook
  // alive for N ms after the work is done. Use raceWithTimeout instead.
  test("no hook builds an uncleared timeout promise", () => {
    const bareTimerRace = /Promise\.race\(\[[\s\S]{0,400}?new Promise[^\n]*setTimeout\(/;
    const offenders = readdirSync(HOOKS)
      .filter((f) => f.endsWith(".ts") && f !== "_hook-stdin.ts")
      .filter((f) => bareTimerRace.test(readFileSync(join(HOOKS, f), "utf8")));
    expect(offenders).toEqual([]);
  });
});
