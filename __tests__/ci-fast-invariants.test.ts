/**
 * Regression guards for CI speed, cache hygiene, sharding, and fast MCP/pipe
 * shutdown paths. Keeps workflows from regressing back to unpinned Bun
 * lookups, colliding cache keys, unconditional installs/ripgrep downloads,
 * duplicate builds/tests, or fixed post-EOF/deadline sleeps.
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..");
const WORKFLOWS_DIR = join(ROOT, ".github", "workflows");

interface Step {
  id?: string;
  name?: string;
  if?: string;
  uses?: string;
  run?: string;
  with?: Record<string, string>;
}

interface Job {
  name?: string;
  if?: string;
  needs?: string | string[];
  permissions?: Record<string, string>;
  strategy?: { matrix?: Record<string, unknown> };
  steps?: Step[];
}

interface Workflow {
  jobs?: Record<string, Job>;
}

function loadWorkflows(): Array<{ file: string; raw: string; doc: Workflow }> {
  return readdirSync(WORKFLOWS_DIR)
    .filter((f) => f.endsWith(".yml") || f.endsWith(".yaml"))
    .sort()
    .map((file) => {
      const raw = readFileSync(join(WORKFLOWS_DIR, file), "utf8");
      return { file, raw, doc: Bun.YAML.parse(raw) as Workflow };
    });
}

describe("workflow speed and cache hygiene", () => {
  const workflows = loadWorkflows();

  test("every setup-bun step across all workflows pins an exact semver", () => {
    let count = 0;
    for (const { file, doc } of workflows) {
      for (const [jobId, job] of Object.entries(doc.jobs ?? {})) {
        for (const step of job.steps ?? []) {
          if (step.uses?.startsWith("oven-sh/setup-bun@")) {
            count++;
            expect(step.with?.["bun-version"], `${file}:${jobId}`).toMatch(/^\d+\.\d+\.\d+$/);
          }
        }
      }
    }
    expect(count).toBeGreaterThanOrEqual(10);
  });

  test("no two cache steps share a key prefix for incompatible paths", () => {
    // Normalize OS-specific npm cache locations so npm-smoke-* sharing a prefix
    // across Linux/macOS (~/.npm) and Windows (~/AppData/Local/npm-cache) is valid.
    const normalizePath = (p: string) =>
      p
        .trim()
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => (line === "~/AppData/Local/npm-cache" ? "~/.npm" : line))
        .sort()
        .join("\n");

    const seen = new Map<string, { path: string; source: string }>();
    for (const { file, doc } of workflows) {
      for (const [jobId, job] of Object.entries(doc.jobs ?? {})) {
        for (const step of job.steps ?? []) {
          if (!step.uses?.startsWith("actions/cache")) continue;
          const key = step.with?.key ?? "";
          const prefix = key.split("${{")[0]!;
          const path = normalizePath(step.with?.path ?? "");
          expect(prefix.length, `${file}:${jobId} cache key missing prefix`).toBeGreaterThan(0);
          expect(path.length, `${file}:${jobId} cache missing path`).toBeGreaterThan(0);
          const prev = seen.get(prefix);
          if (prev) {
            expect(path, `cache key prefix "${prefix}" collides between ${prev.source} and ${file}:${jobId}`).toBe(
              prev.path,
            );
          } else {
            seen.set(prefix, { path, source: `${file}:${jobId}` });
          }
        }
      }
    }
    expect(seen.size).toBeGreaterThanOrEqual(6);
  });

  test("node_modules caches include runner.arch and package.json + bun.lock and skip install on hit", () => {
    for (const { file, doc } of workflows) {
      for (const [jobId, job] of Object.entries(doc.jobs ?? {})) {
        const steps = job.steps ?? [];
        for (let i = 0; i < steps.length; i++) {
          const step = steps[i]!;
          if (!step.uses?.startsWith("actions/cache") || step.uses.startsWith("actions/cache/save")) continue;
          const path = step.with?.path ?? "";
          if (!path.includes("node_modules")) continue;
          const key = step.with?.key ?? "";
          expect(key, `${file}:${jobId}`).toContain("${{ runner.arch }}");
          expect(key, `${file}:${jobId}`).toContain("package.json");
          expect(key, `${file}:${jobId}`).toContain("bun.lock");
          expect(step.id, `${file}:${jobId} cache step must set an id`).toBeTruthy();

          const install = steps
            .slice(i + 1)
            .find((s) => typeof s.run === "string" && s.run.includes("bun install --frozen-lockfile"));
          expect(install, `${file}:${jobId} missing bun install after cache`).toBeDefined();
          expect(install?.if ?? "", `${file}:${jobId} install must skip on cache hit`).toContain(
            `steps.${step.id}.outputs.cache-hit != 'true'`,
          );
        }
      }
    }
  });

  test("root node_modules jobs share one unified cache key across ci, coverage and bench", () => {
    const expected = "bun-root-${{ runner.os }}-${{ runner.arch }}-${{ hashFiles('package.json', 'bun.lock') }}";
    const byFile = new Map(workflows.map((w) => [w.file, w.doc]));
    const targets: Array<[string, string]> = [
      ["ci.yml", "fast"],
      ["ci.yml", "other-os"],
      ["ci.yml", "benchmark"],
      ["ci.yml", "integration-windows"],
      ["coverage.yml", "test"],
      ["bench.yml", "benchmark-refs"],
    ];
    for (const [file, jobId] of targets) {
      const steps = byFile.get(file)?.jobs?.[jobId]?.steps ?? [];
      const cache = steps.find(
        (s) => s.uses?.startsWith("actions/cache") && !s.uses.startsWith("actions/cache/save") && s.with?.path === "node_modules",
      );
      expect(cache?.with?.key, `${file}:${jobId}`).toBe(expected);
    }
  });

  test("ripgrep install steps check whether rg is already available first", () => {
    let checked = 0;
    for (const { file, doc } of workflows) {
      for (const [jobId, job] of Object.entries(doc.jobs ?? {})) {
        for (const step of job.steps ?? []) {
          if (!step.run?.includes("ripgrep")) continue;
          checked++;
          expect(step.run, `${file}:${jobId}:${step.name}`).toMatch(/command -v rg|Get-Command rg/);
          if (step.run.includes("brew install")) {
            expect(step.run, `${file}:${jobId}:${step.name}`).toContain("HOMEBREW_NO_AUTO_UPDATE=1");
          }
        }
      }
    }
    expect(checked).toBeGreaterThanOrEqual(6);
  });

  test("coverage.yml shards unit tests across 4 parallel jobs while keeping OIDC isolated", () => {
    const cov = workflows.find((w) => w.file === "coverage.yml")!.doc;
    const testJob = cov.jobs!.test!;
    const uploadJob = cov.jobs!.upload!;

    expect(testJob.strategy?.matrix?.shard).toEqual([1, 2, 3, 4]);
    expect(testJob.permissions?.["id-token"]).toBeUndefined();
    expect(uploadJob.permissions?.["id-token"]).toBe("write");

    const runStep = testJob.steps!.find((s) => s.run?.includes("--coverage-reporter=lcov"));
    expect(runStep?.run).toContain("--shard=${{ matrix.shard }}/4");
    expect(runStep?.run).toContain("bun scripts/prepare-root-test-docs.ts");

    const codecov = uploadJob.steps!.find((s) => s.uses?.startsWith("codecov/codecov-action@"));
    const files = (codecov?.with?.files ?? "").split(",");
    expect(files).toEqual([
      "coverage/coverage-lcov-1/lcov.info",
      "coverage/coverage-lcov-2/lcov.info",
      "coverage/coverage-lcov-3/lcov.info",
      "coverage/coverage-lcov-4/lcov.info",
    ]);
  });

  test("redundant jobs, waits, builds and steps stay removed", () => {
    const byFile = new Map(workflows.map((w) => [w.file, w.doc]));

    // ci.yml: Windows/macOS install smokes start in parallel; other-os does not re-run typecheck;
    // linux installs subpackages concurrently on cache miss.
    const ci = byFile.get("ci.yml")!;
    expect(ci.jobs!["install-smoke-windows"]!.needs).toBeUndefined();
    expect(ci.jobs!["install-smoke-macos"]!.needs).toBeUndefined();
    expect(ci.jobs!["other-os"]!.steps!.some((s) => s.run === "bun run typecheck")).toBe(false);
    const linuxInstall = ci.jobs!.linux!.steps!.find((s) => s.name?.startsWith("Install deps"));
    expect(linuxInstall?.run).toContain("pids+=($!)");

    // release.yml: release job relies on qualify and does not re-run root tests/typecheck.
    const releaseSteps = byFile.get("release.yml")!.jobs!.release!.steps!;
    expect(releaseSteps.some((s) => s.run?.includes("bun run test"))).toBe(false);
    expect(releaseSteps.some((s) => s.run?.includes("bun run typecheck"))).toBe(false);
    expect(releaseSteps.some((s) => s.run?.includes("ripgrep"))).toBe(false);

    // deploy-site.yml: standalone build runs only when Vercel secrets are absent.
    const siteBuild = byFile.get("deploy-site.yml")!.jobs!["build-and-deploy"]!.steps!.find((s) => s.name === "Build");
    expect(siteBuild?.if).toBe("env.HAS_VERCEL != 'true'");

    // bench.yml: shallow checkout and no duplicated git init loop.
    const benchSteps = byFile.get("bench.yml")!.jobs!["benchmark-refs"]!.steps!;
    expect(benchSteps[0]?.with?.["fetch-depth"]).toBeUndefined();
    expect(benchSteps.some((s) => s.name === "Initialize ref git repos")).toBe(false);
  });
});

describe("fast shutdown regression guards", () => {
  test("ashlrPipe clears its deadline timer so a short-lived process exits without waiting for timeout_ms", async () => {
    const pipeMod = new URL("../servers/pipe-server.ts", import.meta.url).href;
    const script = `
      const { ashlrPipe } = await import(${JSON.stringify(pipeMod)});
      const res = await ashlrPipe(
        { expr: "return 42;", timeout_ms: 10000 },
        { sessionId: "timer-clear-test", env: process.env },
      );
      console.log(res.text);
    `;
    const home = mkdtempSync(join(tmpdir(), "ashlr-pipe-timer-"));
    try {
      const started = performance.now();
      const proc = Bun.spawn({
        cmd: [process.execPath, "-e", script],
        env: { ...process.env, HOME: home, USERPROFILE: home, ASHLR_STATS_SYNC: "1", ASHLR_SESSION_LOG: "0" },
        stdout: "pipe",
        stderr: "pipe",
      });
      const [stdout, stderr, code] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
        proc.exited,
      ]);
      const elapsed = performance.now() - started;
      expect({ code, stderr }).toEqual({ code: 0, stderr: "" });
      expect(stdout.trim()).toBe("42");
      // Without clearTimeout this would block for the full 10,000ms timeout_ms.
      expect(elapsed).toBeLessThan(5_000);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  }, 15_000);

  test("runStandalone exits promptly on stdin EOF once buffered requests reply", async () => {
    const home = mkdtempSync(join(tmpdir(), "ashlr-eof-fast-"));
    try {
      const proc = Bun.spawn({
        cmd: [process.execPath, "run", join(ROOT, "servers", "tree-server.ts")],
        env: { ...process.env, HOME: home, USERPROFILE: home, ASHLR_STATS_SYNC: "1", ASHLR_SESSION_LOG: "0" },
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
      });
      const reader = proc.stdout.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      const readLine = async (): Promise<{ id: number; result?: unknown }> => {
        while (!buf.includes("\n")) {
          const chunk = await reader.read();
          if (chunk.done) throw new Error("server exited before replying");
          buf += decoder.decode(chunk.value, { stream: true });
        }
        const nl = buf.indexOf("\n");
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        return JSON.parse(line) as { id: number; result?: unknown };
      };
      try {
        // Complete initialize first so Bun/SDK startup is excluded from EOF shutdown timing.
        proc.stdin.write(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "initialize",
            params: {
              protocolVersion: "2024-11-05",
              capabilities: {},
              clientInfo: { name: "eof-fast-test", version: "1" },
            },
          }) + "\n",
        );
        expect((await readLine()).id).toBe(1);

        // Send a final request immediately followed by EOF; reply must arrive and exit must not stall 2s.
        const closedAt = performance.now();
        proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }) + "\n");
        await proc.stdin.end();
        expect((await readLine()).id).toBe(2);
        const code = await proc.exited;
        const postEofMs = performance.now() - closedAt;
        expect(code).toBe(0);
        // Previously every stdio exit stalled on a fixed 2,000ms EOF timer.
        expect(postEofMs).toBeLessThan(1_500);
      } finally {
        reader.releaseLock();
        proc.kill();
      }
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  }, 15_000);
});
