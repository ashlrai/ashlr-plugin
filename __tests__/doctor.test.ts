/**
 * Unit tests for scripts/doctor.ts — exercise buildReport() with mocked
 * probe/fetch/bun deps so we don't actually spawn MCP servers or hit GitHub.
 * One end-to-end test runs the real script against the real install.
 */

import { describe, expect, test } from "bun:test";
import { spawn } from "bun";
import { mkdtemp, writeFile, mkdir, chmod, utimes } from "fs/promises";
import { tmpdir } from "os";
import { join, dirname } from "path";
import { fileURLToPath } from "url";

import { buildReport, formatReport, probeAll, fetchLatestRelease, hasAshlrAllowEntry, checkProjectHint, type ProbeResult } from "../scripts/doctor.ts";
import { resolvePluginRoot } from "../scripts/lib/plugin-root";

const PLUGIN_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

async function scratchHome(): Promise<string> {
  return await mkdtemp(join(tmpdir(), "ashlr-doctor-"));
}

async function writePluginSkeleton(root: string, version = "0.4.0") {
  await mkdir(join(root, ".claude-plugin"), { recursive: true });
  await writeFile(
    join(root, ".claude-plugin/plugin.json"),
    JSON.stringify({ name: "ashlr", version }),
  );
  await mkdir(join(root, "hooks"), { recursive: true });
  for (const h of ["session-start.ts", "pretooluse-read.ts", "pretooluse-grep.ts", "pretooluse-edit.ts", "commit-attribution.ts", "edit-batching-nudge.ts"]) {
    const p = join(root, "hooks", h);
    await writeFile(p, "#!/usr/bin/env bun\n");
    await chmod(p, 0o755);
  }
  await mkdir(join(root, "servers"), { recursive: true });
  for (const s of ["efficiency-server.ts", "sql-server.ts", "bash-server.ts", "tree-server.ts"]) {
    await writeFile(join(root, "servers", s), "// stub\n");
  }
}

const fakeSuccessfulProbe = async (): Promise<ProbeResult[]> => [
  { server: "efficiency", ok: true, tools: ["ashlr__read", "ashlr__grep", "ashlr__edit", "ashlr__savings"] },
  { server: "sql",        ok: true, tools: ["ashlr__sql"] },
  { server: "bash",       ok: true, tools: ["ashlr__bash"] },
  { server: "tree",       ok: true, tools: ["ashlr__tree"] },
];

const fakeFailedProbe = async (): Promise<ProbeResult[]> => [
  { server: "efficiency", ok: false, tools: [], error: "spawn failed" },
  { server: "sql",        ok: false, tools: [], error: "spawn failed" },
  { server: "bash",       ok: false, tools: [], error: "spawn failed" },
  { server: "tree",       ok: false, tools: [], error: "spawn failed" },
];

describe("resolvePluginRoot", () => {
  test("respects CLAUDE_PLUGIN_ROOT env var when valid", () => {
    const r = resolvePluginRoot("/tmp", { CLAUDE_PLUGIN_ROOT: PLUGIN_ROOT });
    expect(r).toBe(PLUGIN_ROOT);
  });
  test("ignores CLAUDE_PLUGIN_ROOT when invalid and walks up", () => {
    const r = resolvePluginRoot(PLUGIN_ROOT, { CLAUDE_PLUGIN_ROOT: "/nonexistent-123" });
    expect(r).toBe(PLUGIN_ROOT);
  });
  test("returns null when not found", () => {
    const r = resolvePluginRoot("/", {});
    expect(r).toBe(null);
  });
});

describe("fetchLatestRelease", () => {
  test("returns null when the endpoint is unreachable", async () => {
    const v = await fetchLatestRelease("http://127.0.0.1:1/not-a-real-host", 500);
    expect(v).toBe(null);
  });
  test("parses tag_name via injected fetch", async () => {
    const fakeFetch = (async () =>
      new Response(JSON.stringify({ tag_name: "v1.2.3" }), { status: 200 })) as unknown as typeof fetch;
    const v = await fetchLatestRelease("http://example.invalid", 1000, fakeFetch);
    expect(v).toBe("1.2.3");
  });
});

describe("buildReport", () => {
  test("empty node_modules reports the install step", async () => {
    const root = await scratchHome();
    await writePluginSkeleton(root);
    const home = await scratchHome();
    const report = await buildReport({
      root,
      home,
      cwd: home,
      fetchLatest: async () => "0.4.0",
      probe: fakeSuccessfulProbe,
      bunVersion: async () => "1.3.10",
    });
    const install = report.sections.find((s) => s.title === "install")!;
    const nm = install.lines.find((l) => l.label === "node_modules")!;
    expect(nm.status).toBe("fail");
    expect(nm.fix).toContain("bun install");
    expect(nm.fix).toContain(root);
    expect(report.failures).toBeGreaterThan(0);
  });

  test("corrupt stats.json reports unreadable, does not crash", async () => {
    const root = await scratchHome();
    await writePluginSkeleton(root);
    const home = await scratchHome();
    await mkdir(join(home, ".ashlr"), { recursive: true });
    await writeFile(join(home, ".ashlr/stats.json"), "{not json");
    const report = await buildReport({
      root,
      home,
      cwd: home,
      fetchLatest: async () => "0.4.0",
      probe: fakeSuccessfulProbe,
      bunVersion: async () => "1.3.10",
    });
    const stats = report.sections
      .find((s) => s.title === "runtime state")!
      .lines.find((l) => l.label === "stats.json")!;
    expect(stats.status).toBe("warn");
    expect(stats.detail).toContain("unreadable");
    expect(stats.fix).toContain(".corrupt");
  });

  test("all MCP servers fail → 4 failures, still renders cleanly", async () => {
    const root = await scratchHome();
    await writePluginSkeleton(root);
    const home = await scratchHome();
    const report = await buildReport({
      root,
      home,
      cwd: home,
      fetchLatest: async () => "0.4.0",
      probe: fakeFailedProbe,
      bunVersion: async () => "1.3.10",
    });
    const mcp = report.sections.find((s) => s.title === "mcp servers")!;
    expect(mcp.lines.every((l) => l.status === "fail")).toBe(true);
    expect(mcp.lines).toHaveLength(4);
    // formatting must succeed
    const text = formatReport(report);
    expect(text).toContain("mcp servers");
    expect(text).toContain("unreachable");
  });

  test("successful probes report correct tool names", async () => {
    const root = await scratchHome();
    await writePluginSkeleton(root);
    const home = await scratchHome();
    const report = await buildReport({
      root,
      home,
      cwd: home,
      fetchLatest: async () => "0.4.0",
      probe: fakeSuccessfulProbe,
      bunVersion: async () => "1.3.10",
    });
    const mcp = report.sections.find((s) => s.title === "mcp servers")!;
    const eff = mcp.lines.find((l) => l.label === "efficiency")!;
    expect(eff.status).toBe("ok");
    expect(eff.detail).toContain("ashlr__read");
    expect(eff.detail).toContain("4 tools");
    const sql = mcp.lines.find((l) => l.label === "sql")!;
    expect(sql.detail).toContain("1 tool:");
  });

  test("unreachable latest-release API → reports unknown", async () => {
    const root = await scratchHome();
    await writePluginSkeleton(root);
    const home = await scratchHome();
    const report = await buildReport({
      root,
      home,
      cwd: home,
      fetchLatest: async () => null,
      probe: fakeSuccessfulProbe,
      bunVersion: async () => "1.3.10",
    });
    expect(report.header).toContain("latest: unknown");
  });

  test("missing ~/.claude/settings.json reports defaults", async () => {
    const root = await scratchHome();
    await writePluginSkeleton(root);
    const home = await scratchHome();
    const report = await buildReport({
      root,
      home,
      cwd: home,
      fetchLatest: async () => "0.4.0",
      probe: fakeSuccessfulProbe,
      bunVersion: async () => "1.3.10",
    });
    const settings = report.sections
      .find((s) => s.title === "runtime state")!
      .lines.find((l) => l.label === "settings")!;
    expect(settings.status).toBe("warn");
    expect(settings.detail).toContain("defaults");
    // toolRedirect was retired — doctor reports the remaining toggles only.
    expect(settings.detail).toContain("attribution:");
    expect(settings.detail).toContain("editBatchingNudge:");
  });

  test("status line not installed warns with fix", async () => {
    const root = await scratchHome();
    await writePluginSkeleton(root);
    const home = await scratchHome();
    await mkdir(join(home, ".claude"), { recursive: true });
    await writeFile(join(home, ".claude/settings.json"), JSON.stringify({ ashlr: {} }));
    const report = await buildReport({
      root,
      home,
      cwd: home,
      fetchLatest: async () => "0.4.0",
      probe: fakeSuccessfulProbe,
      bunVersion: async () => "1.3.10",
    });
    const sl = report.sections
      .find((s) => s.title === "runtime state")!
      .lines.find((l) => l.label === "status line")!;
    expect(sl.status).toBe("warn");
    expect(sl.fix).toContain("install-status-line.ts");
  });

  test("status line wired is ok", async () => {
    const root = await scratchHome();
    await writePluginSkeleton(root);
    const home = await scratchHome();
    await mkdir(join(home, ".claude"), { recursive: true });
    await writeFile(
      join(home, ".claude/settings.json"),
      JSON.stringify({
        ashlr: { attribution: true, editBatchingNudge: true },
        statusLine: { command: "bun run /x/savings-status-line.ts" },
      }),
    );
    const report = await buildReport({
      root,
      home,
      cwd: home,
      fetchLatest: async () => "0.4.0",
      probe: fakeSuccessfulProbe,
      bunVersion: async () => "1.3.10",
    });
    const sl = report.sections
      .find((s) => s.title === "runtime state")!
      .lines.find((l) => l.label === "status line")!;
    expect(sl.status).toBe("ok");
  });

  // The `toolRedirect` setting was retired together with hooks/tool-redirect.ts;
  // the doctor no longer reports a warning for that key. Nudge-mode / kill-switch
  // behavior is now covered by __tests__/pretooluse-nudge.test.ts instead.

  // Windows does not use POSIX execute bits — chmod 0o644 has no effect and the
  // "chmod +x" fix suggestion is irrelevant on that platform.
  test.skipIf(process.platform === "win32")("non-executable hooks produce warnings with chmod fix", async () => {
    const root = await scratchHome();
    await writePluginSkeleton(root);
    // Strip exec bit
    for (const h of ["session-start.ts", "pretooluse-read.ts", "pretooluse-grep.ts", "pretooluse-edit.ts", "commit-attribution.ts", "edit-batching-nudge.ts"]) {
      await chmod(join(root, "hooks", h), 0o644);
    }
    const home = await scratchHome();
    const report = await buildReport({
      root,
      home,
      cwd: home,
      fetchLatest: async () => "0.4.0",
      probe: fakeSuccessfulProbe,
      bunVersion: async () => "1.3.10",
    });
    const hooks = report.sections.find((s) => s.title === "hooks")!;
    const warns = hooks.lines.filter((l) => l.status === "warn");
    expect(warns.length).toBeGreaterThanOrEqual(4);
    expect(warns[0]!.fix).toContain("chmod +x");
  });
});

describe("hasAshlrAllowEntry", () => {
  test("returns false for missing/null/non-array", () => {
    expect(hasAshlrAllowEntry(undefined)).toBe(false);
    expect(hasAshlrAllowEntry(null)).toBe(false);
    expect(hasAshlrAllowEntry("mcp__ashlr-*")).toBe(false);
    expect(hasAshlrAllowEntry({})).toBe(false);
  });
  test("returns true when catch-all is present", () => {
    expect(hasAshlrAllowEntry(["mcp__ashlr-*"])).toBe(true);
  });
  test("returns true when per-server wildcard is present", () => {
    expect(hasAshlrAllowEntry(["mcp__ashlr-efficiency__*"])).toBe(true);
    expect(hasAshlrAllowEntry(["Bash(git diff:*)", "mcp__ashlr-bash__*"])).toBe(true);
  });
  test("returns false when only unrelated entries present", () => {
    expect(hasAshlrAllowEntry(["Bash(npm run test:*)", "mcp__webfetch__fetch"])).toBe(false);
  });
});

describe("buildReport — allowlist check", () => {
  test("fails (red) when permissions.allow has no ashlr entry", async () => {
    const root = await scratchHome();
    await writePluginSkeleton(root);
    const home = await scratchHome();
    await mkdir(join(home, ".claude"), { recursive: true });
    await writeFile(
      join(home, ".claude/settings.json"),
      JSON.stringify({ permissions: { allow: ["Bash(git diff:*)"] } }),
    );
    const report = await buildReport({
      root,
      home,
      cwd: home,
      fetchLatest: async () => "0.4.0",
      probe: fakeSuccessfulProbe,
      bunVersion: async () => "1.3.10",
    });
    const line = report.sections
      .find((s) => s.title === "runtime state")!
      .lines.find((l) => l.label === "allowlist")!;
    expect(line.status).toBe("fail");
    expect(line.detail).toContain("not in allowlist");
    expect(line.fix).toContain("/ashlr-allow");
  });

  test("ok (green) when catch-all is present", async () => {
    const root = await scratchHome();
    await writePluginSkeleton(root);
    const home = await scratchHome();
    await mkdir(join(home, ".claude"), { recursive: true });
    await writeFile(
      join(home, ".claude/settings.json"),
      JSON.stringify({ permissions: { allow: ["mcp__ashlr-*"] } }),
    );
    const report = await buildReport({
      root,
      home,
      cwd: home,
      fetchLatest: async () => "0.4.0",
      probe: fakeSuccessfulProbe,
      bunVersion: async () => "1.3.10",
    });
    const line = report.sections
      .find((s) => s.title === "runtime state")!
      .lines.find((l) => l.label === "allowlist")!;
    expect(line.status).toBe("ok");
    expect(line.detail).toContain("pre-approved");
  });

  test("ok (green) when per-server wildcard is present", async () => {
    const root = await scratchHome();
    await writePluginSkeleton(root);
    const home = await scratchHome();
    await mkdir(join(home, ".claude"), { recursive: true });
    await writeFile(
      join(home, ".claude/settings.json"),
      JSON.stringify({ permissions: { allow: ["mcp__ashlr-efficiency__*", "mcp__ashlr-bash__*"] } }),
    );
    const report = await buildReport({
      root,
      home,
      cwd: home,
      fetchLatest: async () => "0.4.0",
      probe: fakeSuccessfulProbe,
      bunVersion: async () => "1.3.10",
    });
    const line = report.sections
      .find((s) => s.title === "runtime state")!
      .lines.find((l) => l.label === "allowlist")!;
    expect(line.status).toBe("ok");
  });

  test("fails (red) when settings.json is missing", async () => {
    const root = await scratchHome();
    await writePluginSkeleton(root);
    const home = await scratchHome();
    // No settings.json written
    const report = await buildReport({
      root,
      home,
      cwd: home,
      fetchLatest: async () => "0.4.0",
      probe: fakeSuccessfulProbe,
      bunVersion: async () => "1.3.10",
    });
    const line = report.sections
      .find((s) => s.title === "runtime state")!
      .lines.find((l) => l.label === "allowlist")!;
    expect(line.status).toBe("fail");
    expect(line.fix).toContain("/ashlr-allow");
  });
});

describe("probeAll timing", () => {
  test("total cap exceeded even if a server hangs", async () => {
    // Use a probe that sleeps forever by spawning a fake script that reads stdin and never writes.
    const hang = join(await scratchHome(), "hang.ts");
    // Loop forever keeps the stdout pipe open past our cap
    await writeFile(hang, "await new Promise(() => {});\n");
    const t0 = Date.now();
    const results = await probeAll(
      [{ name: "hanger", script: hang }],
      /* totalCapMs */ 1500,
      /* perServerTimeoutMs */ 5000,
    );
    const elapsed = Date.now() - t0;
    expect(elapsed).toBeLessThan(3000);
    expect(results[0]!.ok).toBe(false);
  }, 10000);
});

describe("checkProjectHint", () => {
  test("missing — no hint file → state:missing", async () => {
    const home = await scratchHome();
    // No .ashlr dir written at all
    const result = checkProjectHint(home);
    expect(result.state).toBe("missing");
    expect(result.projectDir).toBeUndefined();
  });

  test("ok — fresh hint pointing at existing dir → state:ok", async () => {
    const home = await scratchHome();
    // Use home itself as the projectDir — guaranteed to exist
    const projectDir = home;
    const updatedAt = new Date().toISOString();
    await mkdir(join(home, ".ashlr"), { recursive: true });
    await writeFile(
      join(home, ".ashlr/last-project.json"),
      JSON.stringify({ projectDir, updatedAt }),
    );
    const result = checkProjectHint(home);
    expect(result.state).toBe("ok");
    expect(result.projectDir).toBe(projectDir);
    expect(result.ageMs).toBeDefined();
    expect(result.ageMs!).toBeLessThan(5000); // written moments ago
  });

  test("stale — hint older than 24h → state:stale with warning", async () => {
    const home = await scratchHome();
    const projectDir = home;
    // 25 hours ago
    const updatedAt = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString();
    await mkdir(join(home, ".ashlr"), { recursive: true });
    await writeFile(
      join(home, ".ashlr/last-project.json"),
      JSON.stringify({ projectDir, updatedAt }),
    );
    const result = checkProjectHint(home);
    expect(result.state).toBe("stale");
    expect(result.projectDir).toBe(projectDir);
    expect(result.ageMs).toBeDefined();
    expect(result.ageMs!).toBeGreaterThan(24 * 60 * 60 * 1000);
  });

  test("invalid — hint points at deleted/nonexistent dir → state:invalid", async () => {
    const home = await scratchHome();
    const projectDir = join(home, "no-such-dir-xyz");
    const updatedAt = new Date().toISOString();
    await mkdir(join(home, ".ashlr"), { recursive: true });
    await writeFile(
      join(home, ".ashlr/last-project.json"),
      JSON.stringify({ projectDir, updatedAt }),
    );
    const result = checkProjectHint(home);
    expect(result.state).toBe("invalid");
    expect(result.projectDir).toBe(projectDir);
  });

  test("buildReport includes project hint line in runtime state", async () => {
    const root = await scratchHome();
    await writePluginSkeleton(root);
    const home = await scratchHome();
    // Write a fresh hint
    const projectDir = home;
    const updatedAt = new Date().toISOString();
    await mkdir(join(home, ".ashlr"), { recursive: true });
    await writeFile(
      join(home, ".ashlr/last-project.json"),
      JSON.stringify({ projectDir, updatedAt }),
    );
    const report = await buildReport({
      root,
      home,
      cwd: home,
      fetchLatest: async () => "0.4.0",
      probe: fakeSuccessfulProbe,
      bunVersion: async () => "1.3.10",
    });
    const runtime = report.sections.find((s) => s.title === "runtime state")!;
    const hintLine = runtime.lines.find((l) => l.label === "project hint")!;
    expect(hintLine).toBeDefined();
    expect(hintLine.status).toBe("ok");
    expect(hintLine.detail).toContain(projectDir);
  });

  test("buildReport project hint warn when missing", async () => {
    const root = await scratchHome();
    await writePluginSkeleton(root);
    const home = await scratchHome();
    // No hint file written
    const report = await buildReport({
      root,
      home,
      cwd: home,
      fetchLatest: async () => "0.4.0",
      probe: fakeSuccessfulProbe,
      bunVersion: async () => "1.3.10",
    });
    const runtime = report.sections.find((s) => s.title === "runtime state")!;
    const hintLine = runtime.lines.find((l) => l.label === "project hint")!;
    expect(hintLine).toBeDefined();
    expect(hintLine.status).toBe("warn");
    expect(hintLine.detail).toContain("absent");
    expect(hintLine.fix).toContain("SessionStart");
  });
});

describe("end-to-end", () => {
  test("script runs against the real plugin install and prints a report", async () => {
    const proc = spawn({
      cmd: ["bun", "run", join(PLUGIN_ROOT, "scripts/doctor.ts")],
      stdout: "pipe",
      stderr: "pipe",
      // Offline: skip the ashlr cloud ping and route the GitHub release lookup
      // to a closed local port so the run never waits on the real network.
      env: {
        ...process.env,
        CLAUDE_PLUGIN_ROOT: PLUGIN_ROOT,
        ASHLR_API_URL_DISABLE: "1",
        HTTPS_PROXY: "http://127.0.0.1:9",
        https_proxy: "http://127.0.0.1:9",
      },
    });
    const out = await new Response(proc.stdout).text();
    await proc.exited;
    expect(out).toContain("ashlr doctor");
    expect(out).toContain("install");
    expect(out).toContain("mcp servers");
    expect(out).toContain("runtime state");
    expect(out).toContain("hooks");
    expect(out).toMatch(/\d+ warnings? · \d+ failures?/);
  }, 30000);
});

describe("buildReport — genome manifest freshness", () => {
  test("fresh manifest (<48h) → genome manifest line is ok with fresh detail", async () => {
    const root = await scratchHome();
    await writePluginSkeleton(root);
    const home = await scratchHome();
    const cwd = await scratchHome();
    const genomeDir = join(cwd, ".ashlrcode/genome");
    await mkdir(genomeDir, { recursive: true });
    const manifestPath = join(genomeDir, "manifest.json");
    await writeFile(manifestPath, JSON.stringify({ version: 1 }));
    // mtime: 2 hours ago — clearly fresh
    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
    await utimes(manifestPath, twoHoursAgo, twoHoursAgo);

    const report = await buildReport({
      root,
      home,
      cwd,
      fetchLatest: async () => "0.4.0",
      probe: fakeSuccessfulProbe,
      bunVersion: async () => "1.3.10",
    });
    const runtime = report.sections.find((s) => s.title === "runtime state")!;
    const manifestLine = runtime.lines.find((l) => l.label === "genome manifest")!;
    expect(manifestLine).toBeDefined();
    expect(manifestLine.status).toBe("ok");
    expect(manifestLine.detail).toContain("fresh");
  });

  test("stale manifest (>48h) → genome manifest line is warn with refresh fix", async () => {
    const root = await scratchHome();
    await writePluginSkeleton(root);
    const home = await scratchHome();
    const cwd = await scratchHome();
    const genomeDir = join(cwd, ".ashlrcode/genome");
    await mkdir(genomeDir, { recursive: true });
    const manifestPath = join(genomeDir, "manifest.json");
    await writeFile(manifestPath, JSON.stringify({ version: 1 }));
    // mtime: 72 hours ago — well past 48h threshold
    const seventyTwoHoursAgo = new Date(Date.now() - 72 * 60 * 60 * 1000);
    await utimes(manifestPath, seventyTwoHoursAgo, seventyTwoHoursAgo);

    const report = await buildReport({
      root,
      home,
      cwd,
      fetchLatest: async () => "0.4.0",
      probe: fakeSuccessfulProbe,
      bunVersion: async () => "1.3.10",
    });
    const runtime = report.sections.find((s) => s.title === "runtime state")!;
    const manifestLine = runtime.lines.find((l) => l.label === "genome manifest")!;
    expect(manifestLine).toBeDefined();
    expect(manifestLine.status).toBe("warn");
    expect(manifestLine.detail).toContain("stale");
    expect(manifestLine.fix).toContain("genome-refresh-worker.ts --full");
  });

  test("missing manifest → genome manifest line is silently skipped", async () => {
    const root = await scratchHome();
    await writePluginSkeleton(root);
    const home = await scratchHome();
    const cwd = await scratchHome();
    // Create genome dir but no manifest.json
    await mkdir(join(cwd, ".ashlrcode/genome"), { recursive: true });

    const report = await buildReport({
      root,
      home,
      cwd,
      fetchLatest: async () => "0.4.0",
      probe: fakeSuccessfulProbe,
      bunVersion: async () => "1.3.10",
    });
    const runtime = report.sections.find((s) => s.title === "runtime state")!;
    const manifestLine = runtime.lines.find((l) => l.label === "genome manifest");
    expect(manifestLine).toBeUndefined();
    // Sanity check: the existing genome line is still present and ok
    const genomeLine = runtime.lines.find((l) => l.label === "genome")!;
    expect(genomeLine.status).toBe("ok");
  });
});

