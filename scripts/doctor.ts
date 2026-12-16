#!/usr/bin/env bun
/**
 * ashlr doctor — single-shot diagnostics for an ashlr-plugin install.
 *
 * Designed to run in under 10 seconds and produce an output block that's
 * safe to paste into a GitHub issue. Every ⚠ / ✗ line carries a one-line
 * copy-pastable fix.
 *
 * Exported helpers are consumed by __tests__/doctor.test.ts — keep their
 * signatures stable.
 */

import { describePhantomExec, detectPhantomExec } from "../servers/_phantom-exec.ts";
import { type CompanionResult, type CompanionRunner, detectCompanions } from "../servers/_companions.ts";
import { preflightMode, runPhantomPreflight, type PreflightRunner } from "../servers/_phantom-preflight.ts";
import { spawn } from "bun";
import { runWithTimeout } from "../servers/_run-with-timeout.ts";
import { existsSync, statSync } from "fs";
import { readFile } from "fs/promises";
import { devNull, homedir } from "os";
import { basename, dirname, join, resolve } from "path";
import { fileURLToPath } from "url";
import { c, sym, box, isColorEnabled } from "./ui.ts";
import { bunBinaryOnDisk } from "./bun-resolve.mjs";
import { isModelPresent, modelDir, modelSizeBytes } from "../servers/_llm-providers/onnx.ts";
import { selectProvider } from "../servers/_llm-providers/index.ts";
import { proTokenCachePath, isProAssumeEnabled } from "../servers/_pro.ts";
import { getDoctorHookHealth } from "./hook-timings-report.ts";
import { debugEnabled, formatCliError, formatError, pluginRootNotFound } from "./lib/cli-errors.ts";

/** `info` is shown with its fix hint but never counted as a warning or failure. */
export type Status = "ok" | "warn" | "fail" | "info";
export interface Line {
  status: Status;
  label: string;
  detail: string;
  fix?: string;
}
export interface Section {
  title: string;
  lines: Line[];
}
export interface Report {
  header: string;
  sections: Section[];
  companions: CompanionResult[];
  warnings: number;
  failures: number;
}

/**
 * The shared `ashlr.doctor` v1 wrapper (ashlr-stack docs/ashlr-handshake.md,
 * "Doctor JSON") for `--json`. Additive: header, sections, companions,
 * warnings and failures stay, and the exit code does not change. Mapping:
 * failures > 0 is fail, else warnings > 0 is warn. `checks` flatten the
 * section lines (`id` is the section and label in kebab case).
 */
export function withDoctorEnvelope(report: Report) {
  const kebab = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "check";
  const checks = report.sections.flatMap((sec) =>
    sec.lines.map((l) => ({
      id: kebab(`${sec.title}-${l.label}`),
      status: l.status,
      summary: l.detail ? `${l.label}: ${l.detail}` : l.label,
    })),
  );
  const status = report.failures > 0 ? "fail" : report.warnings > 0 ? "warn" : "ok";
  return {
    ...report,
    kind: "ashlr.doctor" as const,
    schema_version: 1 as const,
    tool: "ashlr-plugin",
    status,
    native_status: report.failures > 0 ? "failures" : report.warnings > 0 ? "warnings" : "ok",
    checks,
  };
}

const GLYPH: Record<Status, string> = { ok: sym.check, warn: sym.warn, fail: sym.cross, info: sym.dot };

/** Colored glyph for TTY rendering; falls back to the plain glyph otherwise. */
function coloredGlyph(status: Status): string {
  const g = GLYPH[status];
  if (!isColorEnabled()) return g;
  if (status === "ok") return c.green(g);
  if (status === "warn") return c.yellow(g);
  if (status === "info") return c.dim(g);
  return c.red(g);
}

// ---------- plugin root resolution ----------

export function resolvePluginRoot(startDir: string, env = process.env): string | null {
  if (env.CLAUDE_PLUGIN_ROOT && existsSync(join(env.CLAUDE_PLUGIN_ROOT, ".claude-plugin/plugin.json"))) {
    return env.CLAUDE_PLUGIN_ROOT;
  }
  let dir = resolve(startDir);
  for (let i = 0; i < 10; i++) {
    if (existsSync(join(dir, ".claude-plugin/plugin.json"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

// ---------- plugin.json ----------

async function readPluginJson(root: string): Promise<{ name?: string; version?: string } | null> {
  try {
    return JSON.parse(await readFile(join(root, ".claude-plugin/plugin.json"), "utf8"));
  } catch {
    return null;
  }
}

// ---------- latest release ----------

export async function fetchLatestRelease(
  url = "https://api.github.com/repos/ashlrai/ashlr-plugin/releases/latest",
  timeoutMs = 3000,
  fetchImpl: typeof fetch = fetch,
): Promise<string | null> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, { signal: ctrl.signal, headers: { "user-agent": "ashlr-doctor" } });
    if (!res.ok) return null;
    const j = (await res.json()) as { tag_name?: string; name?: string };
    return (j.tag_name || j.name || "").replace(/^v/, "") || null;
  } catch {
    return null;
  } finally {
    clearTimeout(t);
  }
}

// ---------- MCP probe ----------

export interface ProbeResult {
  server: string;
  ok: boolean;
  tools: string[];
  error?: string;
}

/**
 * The bun binary to run probes with. Prefer the binary running doctor right
 * now (`process.execPath`) over a PATH lookup: a PATH `bun` can be a shell
 * shim that runs the real binary as a grandchild. Falls back to "bun" when
 * doctor itself is not running under bun.
 */
export function realBunBinary(execPath: string = process.execPath): string {
  const base = basename(execPath).toLowerCase();
  return base === "bun" || base === "bun.exe" || base.startsWith("bun-") ? execPath : "bun";
}

export async function probeServer(
  name: string,
  scriptPath: string,
  perServerTimeoutMs = 2000,
  signal?: AbortSignal,
): Promise<ProbeResult> {
  if (!existsSync(scriptPath)) {
    return { server: name, ok: false, tools: [], error: "server script missing" };
  }
  const initReq = {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "ashlr-doctor", version: "1" } },
  };
  const listReq = { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} };
  const payload = JSON.stringify(initReq) + "\n" + JSON.stringify(listReq) + "\n";

  // runWithTimeout spawns the probe in its own process group and kills the
  // whole group on timeout or abort. `proc.kill()` on a Bun.spawn child only
  // reached the direct child, so when `bun` on PATH is a shell shim (pnpm and
  // npm global installs) the real bun ran as a grandchild and survived,
  // spinning at full CPU long after doctor or the test runner exited.
  const res = await runWithTimeout({
    command: realBunBinary(),
    args: ["run", scriptPath],
    env: { ...process.env } as Record<string, string>,
    input: payload,
    timeoutMs: perServerTimeoutMs,
    signal,
  });
  const out = res.stdout;

  const tools: string[] = [];
  let sawListResult = false;
  for (const line of out.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const msg = JSON.parse(trimmed);
      if (msg.id === 2 && msg.result && Array.isArray(msg.result.tools)) {
        sawListResult = true;
        for (const t of msg.result.tools) if (t && t.name) tools.push(String(t.name));
      }
    } catch {
      // non-JSON log line
    }
  }

  if (!sawListResult) return { server: name, ok: false, tools: [], error: "no tools/list response" };
  return { server: name, ok: true, tools };
}

export async function probeAll(
  servers: Array<{ name: string; script: string }>,
  totalCapMs = 5000,
  perServerTimeoutMs = 2000,
): Promise<ProbeResult[]> {
  // When the total cap wins the race, abort every probe still running so no
  // server process (or its descendants) outlives this call.
  const abort = new AbortController();
  const work = Promise.all(
    servers.map((s) => probeServer(s.name, s.script, perServerTimeoutMs, abort.signal)),
  );
  let capTimer: ReturnType<typeof setTimeout> | undefined;
  const cap = new Promise<ProbeResult[]>((resolveP) => {
    capTimer = setTimeout(() => {
      abort.abort();
      resolveP(
        servers.map((s) => ({ server: s.name, ok: false, tools: [], error: "total probe cap exceeded" })),
      );
    }, totalCapMs);
  });
  try {
    return await Promise.race([work, cap]);
  } finally {
    clearTimeout(capTimer);
  }
}

// ---------- project hint check ----------

const PROJECT_HINT_STALE_MS = 24 * 60 * 60 * 1000;

export interface ProjectHintResult {
  state: "ok" | "stale" | "missing" | "invalid";
  projectDir?: string;
  updatedAt?: string;
  /** ms since updatedAt; undefined when not parseable */
  ageMs?: number;
}

/**
 * Inspect `~/.ashlr/last-project.json` and return a structured result.
 * Never throws — any parse / stat failure maps to "missing" or "invalid".
 *
 * Mirrors the logic in servers/_cwd-clamp.ts:_readLastProjectHintForTest but
 * is intentionally self-contained here so scripts/ doesn't import from servers/.
 */
export function checkProjectHint(home: string): ProjectHintResult {
  const hintPath = join(home, ".ashlr", "last-project.json");
  let raw: string;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    raw = (require("fs") as typeof import("fs")).readFileSync(hintPath, "utf-8");
  } catch {
    return { state: "missing" };
  }

  let parsed: { projectDir?: unknown; updatedAt?: unknown };
  try {
    parsed = JSON.parse(raw) as { projectDir?: unknown; updatedAt?: unknown };
  } catch {
    return { state: "missing" };
  }

  const projectDir = typeof parsed.projectDir === "string" && parsed.projectDir ? parsed.projectDir : undefined;
  const updatedAtRaw = typeof parsed.updatedAt === "string" ? parsed.updatedAt : undefined;

  if (!projectDir) return { state: "missing" };

  // Check whether the directory currently exists.
  let dirExists = false;
  try {
    const st = (require("fs") as typeof import("fs")).statSync(projectDir);
    dirExists = st.isDirectory();
  } catch {
    dirExists = false;
  }

  if (!dirExists) return { state: "invalid", projectDir, updatedAt: updatedAtRaw };

  const parsedAge = updatedAtRaw ? Date.now() - Date.parse(updatedAtRaw) : NaN;
  const ageMs = Number.isFinite(parsedAge) ? parsedAge : undefined;

  if (ageMs === undefined || ageMs > PROJECT_HINT_STALE_MS) {
    return { state: "stale", projectDir, updatedAt: updatedAtRaw, ageMs };
  }

  return { state: "ok", projectDir, updatedAt: updatedAtRaw, ageMs };
}

// ---------- helpers ----------

async function readJson<T = any>(p: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(p, "utf8"));
  } catch {
    return null;
  }
}

function versionCompare(a: string, b: string): number {
  const pa = a.split(".").map((n) => parseInt(n, 10) || 0);
  const pb = b.split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d > 0 ? 1 : -1;
  }
  return 0;
}

function isExecutable(path: string): boolean {
  // NTFS has no POSIX execute bit — statSync().mode & 0o100 always returns 0
  // on Windows, which would make doctor report every hook as "not executable"
  // and print meaningless `chmod +x` advice. Skip the check on win32 and
  // assume executable if the file exists.
  if (process.platform === "win32") {
    return existsSync(path);
  }
  try {
    const st = statSync(path);
    // owner-execute bit
    return (st.mode & 0o100) !== 0;
  } catch {
    return false;
  }
}

// ---------- build report ----------

export interface CloudPingResult {
  ok: boolean;
  ms: number;
  error?: string;
}

/**
 * Metadata-only probe for the optional Phantom CLI. Runs `phantom --version`
 * and nothing else: it never runs reveal, never reads the vault or .env
 * files, and never touches secret values. Returns the first line of output,
 * or null when the binary is missing or fails.
 */
type PhantomVersionSpawn = (
  command: string[],
  options: { stdout: "pipe"; stderr: "ignore"; stdin: "ignore" },
) => { stdout: ReadableStream<Uint8Array>; exited: Promise<number> };

export async function getPhantomVersion(
  bin = "phantom",
  // Internal dependency for exact-argv tests on platforms without shell-script
  // executables. The production path still uses the same native Bun spawn.
  run: PhantomVersionSpawn = (command, options) => spawn(command, options),
): Promise<string | null> {
  try {
    const proc = run([bin, "--version"], { stdout: "pipe", stderr: "ignore", stdin: "ignore" });
    const out = await new Response(proc.stdout).text();
    const code = await proc.exited;
    if (code !== 0) return null;
    const line = out.trim().split("\n")[0]?.trim();
    return line ? line.slice(0, 80) : null;
  } catch {
    return null;
  }
}

export interface BuildOpts {
  root: string;
  home?: string;
  cwd?: string;
  claudeSettingsPath?: string;
  statsPath?: string;
  fetchLatest?: () => Promise<string | null>;
  probe?: (servers: Array<{ name: string; script: string }>) => Promise<ProbeResult[]>;
  bunVersion?: () => Promise<string | null>;
  bunOffPath?: () => Promise<string | null>;
  /** Override for testing the phantom check (returns version string or null). */
  phantomVersion?: () => Promise<string | null>;
  /** Environment to inspect for a phantom exec session (defaults to process.env). */
  env?: Record<string, string | undefined>;
  /** Runner for the opt-in `phantom agent doctor --json --strict` preflight (tests). */
  phantomPreflight?: PreflightRunner;
  /** Runner for the `--ashlr-handshake` companion probes (tests). */
  companionRunner?: CompanionRunner;
  /** Override for testing cloud ping without real network calls */
  pingCloud?: (url: string, timeoutMs: number) => Promise<CloudPingResult>;
}

/** Returns true if the allow array contains at least one ashlr MCP wildcard. */
export function hasAshlrAllowEntry(allow: unknown): boolean {
  if (!Array.isArray(allow)) return false;
  return (allow as string[]).some((e) => /^mcp__ashlr(-|__)/.test(e) || e === "mcp__ashlr-*");
}

export async function pingCloud(
  apiUrl: string,
  timeoutMs = 3000,
  fetchImpl: typeof fetch = fetch,
): Promise<CloudPingResult> {
  const start = Date.now();
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(`${apiUrl}/healthz`, {
      signal: ctrl.signal,
      headers: { "user-agent": "ashlr-doctor" },
    });
    const ms = Date.now() - start;
    if (!res.ok) return { ok: false, ms, error: `HTTP ${res.status}` };
    return { ok: true, ms };
  } catch (err: unknown) {
    const ms = Date.now() - start;
    const msg = err instanceof Error ? err.message : String(err);
    const isTimeout = msg.includes("abort") || msg.includes("timeout") || msg.includes("signal");
    return { ok: false, ms, error: isTimeout ? "timeout" : msg };
  } finally {
    clearTimeout(t);
  }
}

async function getBunVersion(): Promise<string | null> {
  try {
    const proc = spawn({ cmd: ["bun", "--version"], stdout: "pipe", stderr: "pipe" });
    const out = await new Response(proc.stdout).text();
    await proc.exited;
    const v = out.trim();
    return v || null;
  } catch {
    return null;
  }
}

/**
 * Returns the absolute path to ~/.bun/bin/bun(.exe) if the binary is on disk,
 * else null. Used to distinguish the "installed but the parent Claude Code
 * session's PATH predates the install" case from "genuinely missing".
 */
async function getBunOffPath(): Promise<string | null> {
  return bunBinaryOnDisk();
}

export async function buildReport(opts: BuildOpts): Promise<Report> {
  const root = opts.root;
  const home = opts.home ?? homedir();
  const cwd = opts.cwd ?? process.cwd();
  const settingsPath = opts.claudeSettingsPath ?? join(home, ".claude/settings.json");
  const statsPath = opts.statsPath ?? join(home, ".ashlr/stats.json");
  const fetchLatest = opts.fetchLatest ?? (() => fetchLatestRelease());
  const probe = opts.probe ?? ((servers) => probeAll(servers));
  const bunVersionFn = opts.bunVersion ?? getBunVersion;
  const bunOffPathFn = opts.bunOffPath ?? getBunOffPath;
  const phantomVersionFn = opts.phantomVersion ?? (() => getPhantomVersion());

  const plugin = await readPluginJson(root);
  const currentVersion = plugin?.version ?? "unknown";
  const [latestVersion, bunVersion, bunOffPath] = await Promise.all([
    fetchLatest(),
    bunVersionFn(),
    bunOffPathFn(),
  ]);

  let versionTag: string;
  if (!latestVersion) versionTag = "latest: unknown";
  else {
    const cmp = versionCompare(currentVersion, latestVersion);
    if (cmp === 0) versionTag = `latest: v${latestVersion} · up to date`;
    else if (cmp < 0) versionTag = `latest: v${latestVersion} · update available`;
    else versionTag = `latest: v${latestVersion} · ahead of release`;
  }
  const header = `ashlr doctor · plugin v${currentVersion} (${versionTag})`;

  const sections: Section[] = [];

  // ----- install -----
  const install: Line[] = [];
  install.push({ status: "ok", label: "plugin root", detail: root });

  if (bunVersion) {
    install.push({ status: "ok", label: "bun", detail: bunVersion });
  } else if (bunOffPath) {
    // Bun exists on disk but the parent Claude Code session's PATH predates
    // the install. Ashlr's MCP server + hooks still work via their trampolines,
    // which prepend ~/.bun/bin to the child process PATH at spawn time.
    install.push({
      status: "warn",
      label: "bun",
      detail: `installed at ${bunOffPath} but not on this session's PATH`,
      fix: "ashlr hooks + MCP work via trampoline; restart Claude Code so other tools that call `bun` directly will see it too",
    });
  } else {
    install.push({
      status: "fail",
      label: "bun",
      detail: "not found on PATH",
      fix: "install: curl -fsSL https://bun.sh/install | bash",
    });
  }

  const mcpSdkPkg = await readJson<{ version?: string }>(
    join(root, "node_modules/@modelcontextprotocol/sdk/package.json"),
  );
  const corePkg = await readJson<{ version?: string }>(
    join(root, "node_modules/@ashlr/core-efficiency/package.json"),
  );
  if (!mcpSdkPkg || !corePkg) {
    const missing: string[] = [];
    if (!mcpSdkPkg) missing.push("@modelcontextprotocol/sdk");
    if (!corePkg) missing.push("@ashlr/core-efficiency");
    install.push({
      status: "fail",
      label: "node_modules",
      detail: `missing: ${missing.join(", ")}`,
      fix: `cd ${root} && bun install`,
    });
  } else {
    install.push({
      status: "ok",
      label: "node_modules",
      detail: `@modelcontextprotocol/sdk@${mcpSdkPkg.version ?? "?"} · @ashlr/core-efficiency@${corePkg.version ?? "?"}`,
    });
  }
  // Optional Phantom CLI: presence and version only, never secret values.
  const phantomVersion = await phantomVersionFn();
  install.push(
    phantomVersion
      ? { status: "ok", label: "phantom", detail: `${phantomVersion} (installed; run tools via \`phantom exec -- <cmd>\`)` }
      : { status: "ok", label: "phantom", detail: "not installed (optional)" },
  );
  // Value-free: names, phm prefixes and proxy host/port only; never reveals.
  {
    const pe = detectPhantomExec(opts.env ?? process.env);
    install.push({
      status: pe.warnings.length ? "warn" : "ok",
      label: "phantom exec",
      detail: describePhantomExec(pe),
      ...(pe.warnings.length ? { fix: pe.warnings.join(" ") } : {}),
    });
  }
  // Opt-in (ASHLR_PHANTOM_PREFLIGHT=1 or strict): Phantom's value-free agent
  // preflight. Verdict and check ids only.
  {
    const pf = runPhantomPreflight(preflightMode(opts.env ?? process.env), opts.phantomPreflight);
    if (pf) {
      install.push({
        status: pf.status,
        label: "phantom preflight",
        detail: pf.detail,
        ...(pf.status !== "ok" ? { fix: "run `phantom agent doctor` for details and fix commands" } : {}),
      });
    }
  }
  sections.push({ title: "install", lines: install });

  // ----- ashlr companions (informational, never warn/fail) -----
  const companions = await detectCompanions(opts.companionRunner);
  sections.push({
    title: "companions",
    lines: companions.map((cmp): Line => {
      const caps = cmp.capabilities.length ? ` [${cmp.capabilities.join(", ")}]` : "";
      const detail =
        cmp.state === "ready" ? `${cmp.version ?? "?"} ready${caps}`
        : cmp.state === "degraded" ? `${cmp.version ?? "?"} health: ${cmp.health ?? "unknown"}${caps}`
        : cmp.state === "outdated" ? "installed, too old for --ashlr-handshake"
        : cmp.state === "unknown" ? "installed, handshake unreadable or timed out"
        : "not installed";
      return {
        status: cmp.state === "ready" ? "ok" : "info",
        label: cmp.name,
        detail,
        ...(cmp.fix ? { fix: cmp.fix } : {}),
      };
    }),
  });

  // ----- mcp servers -----
  const servers = [
    { name: "efficiency", script: join(root, "servers/efficiency-server.ts") },
    { name: "sql",        script: join(root, "servers/sql-server.ts") },
    { name: "bash",       script: join(root, "servers/bash-server.ts") },
    { name: "tree",       script: join(root, "servers/tree-server.ts") },
    { name: "http",       script: join(root, "servers/http-server.ts") },
    { name: "diff",       script: join(root, "servers/diff-server.ts") },
    { name: "logs",       script: join(root, "servers/logs-server.ts") },
    { name: "genome",     script: join(root, "servers/genome-server.ts") },
  ];
  const mcpLines: Line[] = [];
  const results = await probe(servers);
  for (const r of results) {
    if (r.ok) {
      const count = r.tools.length;
      mcpLines.push({
        status: "ok",
        label: r.server,
        detail: `${count} tool${count === 1 ? "" : "s"}: ${r.tools.join(", ") || "(none)"}`,
      });
    } else {
      mcpLines.push({
        status: "fail",
        label: r.server,
        detail: `unreachable (${r.error ?? "unknown error"})`,
        fix: `bun run ${join(root, `servers/${r.server === "efficiency" ? "efficiency-server" : r.server + "-server"}.ts`)} < ${devNull}  # check startup errors`,
      });
    }
  }
  sections.push({ title: "mcp servers", lines: mcpLines });

  // ----- runtime state -----
  const runtime: Line[] = [];

  // stats
  let statsLine: Line;
  if (!existsSync(statsPath)) {
    statsLine = {
      status: "warn",
      label: "stats.json",
      detail: "not found (will be created on first tool call)",
      fix: `mkdir -p ${dirname(statsPath)}  # harmless; created automatically`,
    };
  } else {
    const stats = await readJson<any>(statsPath);
    if (!stats) {
      statsLine = {
        status: "warn",
        label: "stats.json",
        detail: "unreadable — file exists but won't parse",
        fix: `mv ${statsPath} ${statsPath}.corrupt  # preserves the file; a fresh one is created on next call`,
      };
    } else {
      const life = stats.lifetime ?? {};
      const sess = stats.session ?? {};
      const calls = life.calls ?? sess.calls ?? 0;
      const saved = life.tokensSaved ?? sess.tokensSaved ?? 0;
      statsLine = {
        status: "ok",
        label: "stats.json",
        detail: `${calls.toLocaleString()} lifetime calls · ${saved.toLocaleString()} tokens saved`,
      };
    }
  }
  runtime.push(statsLine);

  // genome
  const genomeDir = join(cwd, ".ashlrcode/genome");
  if (existsSync(genomeDir)) {
    runtime.push({ status: "ok", label: "genome", detail: `found at ${genomeDir}` });

    // genome manifest freshness — warn if >48h stale so retrieval quality
    // doesn't silently degrade. Missing manifest is a soft skip (the genome
    // dir exists but may be mid-init or partial).
    const manifestPath = join(genomeDir, "manifest.json");
    if (existsSync(manifestPath)) {
      try {
        const mtimeMs = statSync(manifestPath).mtimeMs;
        const ageMs = Date.now() - mtimeMs;
        const STALE_MS = 48 * 60 * 60 * 1000;
        const ageHours = Math.round(ageMs / (60 * 60 * 1000));
        if (ageMs > STALE_MS) {
          runtime.push({
            status: "warn",
            label: "genome manifest",
            detail: `stale — last refreshed ${ageHours}h ago (>48h); retrieval quality may degrade`,
            fix: "run: bun run scripts/genome-refresh-worker.ts --full  # or /ashlr-genome-init --force",
          });
        } else {
          runtime.push({
            status: "ok",
            label: "genome manifest",
            detail: `fresh — last refreshed ${ageHours}h ago`,
          });
        }
      } catch {
        // unreadable manifest — silent skip (existing genome check covers presence)
      }
    }
  } else {
    runtime.push({
      status: "warn",
      label: "genome",
      detail: "no .ashlrcode/genome in cwd",
      fix: "run: /ashlr-genome-init",
    });
  }

  // settings
  // Note: `toolRedirect` was retired along with hooks/tool-redirect.ts —
  // the Read/Grep/Edit routing is now handled by pretooluse-{read,grep,edit}.ts
  // and gated by `ASHLR_HOOK_MODE` / `~/.ashlr/settings.json` instead of the
  // old `~/.claude/settings.json { ashlr: { toolRedirect } }` toggle.
  const settings = existsSync(settingsPath) ? await readJson<any>(settingsPath) : null;
  const ashlr = settings?.ashlr ?? {};
  const attribution = ashlr.attribution ?? true;
  const editBatchingNudge = ashlr.editBatchingNudge ?? true;
  const toggles = `attribution:${attribution ? "on" : "off"} editBatchingNudge:${editBatchingNudge ? "on" : "off"}`;
  if (!settings) {
    runtime.push({
      status: "warn",
      label: "settings",
      detail: `no ~/.claude/settings.json — using defaults (${toggles})`,
      fix: "run: /ashlr-settings  # creates and edits the file",
    });
  } else {
    runtime.push({ status: "ok", label: "settings", detail: toggles });
  }

  // allowlist check
  const allowList = settings?.permissions?.allow;
  if (hasAshlrAllowEntry(allowList)) {
    runtime.push({
      status: "ok",
      label: "allowlist",
      detail: "ashlr MCP tools pre-approved in ~/.claude/settings.json",
    });
  } else {
    runtime.push({
      status: "fail",
      label: "allowlist",
      detail: "ashlr MCP tools not in allowlist — Claude Code will prompt on every ashlr__ call",
      fix: "run: /ashlr-allow",
    });
  }

  // status line
  const statusLineCmd: string | undefined = settings?.statusLine?.command;
  if (statusLineCmd && statusLineCmd.includes("savings-status-line.ts")) {
    runtime.push({ status: "ok", label: "status line", detail: "savings-status-line.ts wired" });
  } else {
    runtime.push({
      status: "warn",
      label: "status line",
      detail: "not installed",
      fix: `bun run ${join(root, "scripts/install-status-line.ts")}`,
    });
  }

  // pro status
  {
    const cachePath = proTokenCachePath(home);
    const tokenPath = join(home, ".ashlr", "pro-token");
    const tokenExists = existsSync(tokenPath);

    // Surface the ASHLR_PRO_ASSUME offline / air-gapped override before the
    // normal token+cache reporting so users can see why Pro features are
    // active even without a valid token / fresh cache.
    if (isProAssumeEnabled()) {
      runtime.push({
        status: "ok",
        label: "pro status",
        detail: "assumed (ASHLR_PRO_ASSUME=true) · offline / air-gapped override",
      });
    } else if (!tokenExists) {
      runtime.push({
        status: "warn",
        label: "pro status",
        detail: "not signed in",
        fix: "run: /ashlr-upgrade",
      });
    } else {
      let proLine: Line;
      try {
        const cacheRaw = await readFile(cachePath, "utf-8");
        const cache = JSON.parse(cacheRaw) as {
          valid?: boolean;
          plan?: string | null;
          trialEndsAt?: string | null;
          validatedAt?: string;
        };
        const validatedAt = cache.validatedAt
          ? new Date(cache.validatedAt).toLocaleString()
          : "unknown";
        if (cache.valid) {
          const planStr = cache.plan ?? "pro";
          const trialStr = cache.trialEndsAt
            ? ` · trial ends ${new Date(cache.trialEndsAt).toLocaleDateString()}`
            : "";
          proLine = {
            status: "ok",
            label: "pro status",
            detail: `plan: ${planStr}${trialStr} · last validated: ${validatedAt}`,
          };
        } else {
          proLine = {
            status: "warn",
            label: "pro status",
            detail: `token present but plan is free · last validated: ${validatedAt}`,
            fix: "run: /ashlr-upgrade to subscribe, or re-run to refresh validation",
          };
        }
      } catch {
        // Cache missing or unreadable — token exists but never validated
        proLine = {
          status: "warn",
          label: "pro status",
          detail: "token present, not yet validated (run a tool to trigger validation)",
          fix: "run: /ashlr-upgrade to verify your subscription",
        };
      }
      runtime.push(proLine);
    }
  }

  // onnx model
  let onnxLine: Line;
  if (isModelPresent()) {
    const sizeBytes = modelSizeBytes();
    const sizeMB = sizeBytes != null ? ` · ${(sizeBytes / 1_000_000).toFixed(0)} MB` : "";
    // Check if onnxruntime-node is also installed
    let onnxRtInstalled = false;
    try { require("onnxruntime-node"); onnxRtInstalled = true; } catch { /* not installed */ }
    if (onnxRtInstalled) {
      onnxLine = {
        status: "ok",
        label: "onnx model",
        detail: `distilbart-cnn-6-6 present${sizeMB} · onnxruntime-node installed`,
      };
    } else {
      onnxLine = {
        status: "warn",
        label: "onnx model",
        detail: `distilbart-cnn-6-6 present${sizeMB} · onnxruntime-node NOT installed`,
        fix: "bun add onnxruntime-node. npm 11 also needs allowScripts onnxruntime-node true. See docs/llm-providers.md",
      };
    }
  } else {
    // Only warn (not fail) — most users with ANTHROPIC_API_KEY don't need ONNX.
    const hasAnthropicKey =
      !!(process.env.ANTHROPIC_API_KEY) ||
      existsSync(join(home, ".claude", ".credentials.json"));
    if (hasAnthropicKey) {
      onnxLine = {
        status: "ok",
        label: "onnx model",
        detail: `not installed · using Anthropic provider (${modelDir()} absent)`,
      };
    } else {
      onnxLine = {
        status: "warn",
        label: "onnx model",
        detail: `not installed · no Anthropic key found — offline summarization unavailable`,
        fix: `bun run ${join(root, "scripts/install-onnx-model.ts")}  # downloads ~300MB`,
      };
    }
  }
  runtime.push(onnxLine);

  // project hint (cwd-clamp)
  {
    const hint = checkProjectHint(home);
    let hintLine: Line;
    switch (hint.state) {
      case "ok": {
        const ageH = hint.ageMs !== undefined ? ` · updated ${(hint.ageMs / 3600_000).toFixed(1)}h ago` : "";
        hintLine = { status: "ok", label: "project hint", detail: `${hint.projectDir}${ageH}` };
        break;
      }
      case "stale": {
        const ageH = hint.ageMs !== undefined ? ` (${(hint.ageMs / 3600_000).toFixed(1)}h ago)` : "";
        hintLine = {
          status: "warn",
          label: "project hint",
          detail: `stale${ageH} · cwd-clamp only allows paths under ${hint.projectDir}; if you've moved to a different project this session, ashlr__* tool calls will be refused`,
          fix: "restart Claude Code or run /ashlr-update to refresh the project hint",
        };
        break;
      }
      case "invalid":
        hintLine = {
          status: "warn",
          label: "project hint",
          detail: `projectDir no longer exists (${hint.projectDir}) — cwd-clamp falls back to MCP server cwd; all project paths refused`,
          fix: "restart Claude Code so the SessionStart hook writes a fresh hint",
        };
        break;
      case "missing":
      default:
        hintLine = {
          status: "warn",
          label: "project hint",
          detail: "~/.ashlr/last-project.json absent — cwd-clamp falls back to MCP server cwd; ashlr__* calls to project paths will be refused until SessionStart hook fires",
          fix: "restart Claude Code to trigger the SessionStart hook",
        };
        break;
    }
    runtime.push(hintLine);
  }

  sections.push({ title: "runtime state", lines: runtime });

  // ----- cloud -----
  {
    const cloudLines: Line[] = [];
    const apiUrl = process.env["ASHLR_API_URL"] ?? "https://api.ashlr.ai";
    const disabled = process.env["ASHLR_API_URL_DISABLE"] === "1";

    if (disabled) {
      cloudLines.push({
        status: "warn",
        label: "cloud",
        detail: "disabled (ASHLR_API_URL_DISABLE=1)",
      });
    } else {
      const pingFn = opts.pingCloud ?? ((url, ms) => pingCloud(url, ms));
      const result = await pingFn(apiUrl, 3000);
      if (result.ok) {
        cloudLines.push({
          status: "ok",
          label: "cloud",
          detail: `healthy (${result.ms}ms) · ${apiUrl}`,
        });
      } else {
        cloudLines.push({
          status: "warn",
          label: "cloud",
          detail: `unreachable (${result.error ?? "error"}) · ${apiUrl}`,
          fix: "set ASHLR_API_URL_DISABLE=1 to suppress, or check https://status.ashlr.ai",
        });
      }
    }
    sections.push({ title: "cloud", lines: cloudLines });
  }

  // ----- summarizer routing -----
  // Surface which LLM provider would be selected for this user *right now*,
  // so it's clear whether the cloud LLM (Pro) is in use, Anthropic-direct,
  // ONNX, or local (LM Studio / Ollama). Falls back silently on any error so
  // the doctor stays robust.
  {
    const routingLines: Line[] = [];
    try {
      const provider = await selectProvider();
      const overrideEnv = process.env["ASHLR_LLM_PROVIDER"];
      const overrideNote = overrideEnv ? ` (ASHLR_LLM_PROVIDER=${overrideEnv})` : "";
      let detail: string;
      let status: Status = "ok";
      let fix: string | undefined;
      switch (provider.name) {
        case "anthropic":
          detail = `provider: anthropic (your ANTHROPIC_API_KEY)${overrideNote}`;
          break;
        case "cloud":
          detail = `provider: cloud (Pro · /llm/summarize)${overrideNote}`;
          break;
        case "onnx":
          detail = `provider: onnx (offline summarizer)${overrideNote}`;
          break;
        case "local":
          detail = `provider: local (${process.env.ASHLR_LLM_URL ?? "http://127.0.0.1:1234/v1"})${overrideNote}`;
          break;
        case "none":
        default:
          status = "warn";
          detail = `provider: none — summaries fall back to byte-truncation${overrideNote}`;
          fix = "run /ashlr-upgrade for cloud LLM (Pro), or /ashlr-ollama-setup for local";
          break;
      }
      routingLines.push({ status, label: "summarizer", detail, ...(fix ? { fix } : {}) });
    } catch {
      routingLines.push({
        status: "warn",
        label: "summarizer",
        detail: "provider selection failed — see logs",
      });
    }
    sections.push({ title: "summarizer routing", lines: routingLines });
  }

  // ----- hooks -----
  // tool-redirect.ts was retired in v1.18+: its functionality (nudge mode,
  // kill-switch, Read/Grep/Edit messages) is now absorbed into
  // pretooluse-{read,grep,edit}.ts via hooks/pretooluse-common.ts.
  const hookFiles = [
    "session-start.ts",
    "pretooluse-read.ts",
    "pretooluse-grep.ts",
    "pretooluse-edit.ts",
    "commit-attribution.ts",
    "edit-batching-nudge.ts",
  ];
  const hookLines: Line[] = [];
  const notExec: string[] = [];
  for (const h of hookFiles) {
    const p = join(root, "hooks", h);
    if (!existsSync(p)) {
      hookLines.push({
        status: "fail",
        label: h,
        detail: "missing",
        fix: `cd ${root} && git checkout hooks/${h}`,
      });
      continue;
    }
    if (!isExecutable(p)) {
      notExec.push(p);
      hookLines.push({
        status: "warn",
        label: h,
        detail: "not executable",
        fix: `chmod +x ${p}`,
      });
    } else {
      hookLines.push({ status: "ok", label: h, detail: "" });
    }
  }
  if (notExec.length > 1) {
    // Collapse into a single combined fix for convenience (still keep per-line fixes too)
    hookLines.push({
      status: "warn",
      label: "fix all",
      detail: `${notExec.length} hooks not executable`,
      fix: `chmod +x ${notExec.join(" ")}`,
    });
  }
  sections.push({ title: "hooks", lines: hookLines });

  // ----- hook performance (new in v1.30) -----
  // Reads ~/.ashlr/hook-timings.jsonl to surface slow / erroring hooks. Honors
  // the v1.29 "timeout" outcome — a hook hitting the 2s safety net surfaces
  // here so the user can investigate via ~/.ashlr/hook-errors.jsonl.
  try {
    const { findings, totalCalls } = getDoctorHookHealth({});
    if (totalCalls > 0) {
      const perfLines: Line[] = findings.length > 0
        ? findings
        : [{
            status: "ok",
            label: "all hooks",
            detail: `${totalCalls} calls in last 24h, all under 50ms p95`,
          }];
      sections.push({ title: "hook performance", lines: perfLines });
    }
    // When totalCalls === 0 we skip the section entirely — a fresh install
    // shouldn't see a confusing "no records yet" line.
  } catch {
    /* hook-timings is best-effort — never fail doctor on it */
  }

  let warnings = 0;
  let failures = 0;
  for (const s of sections) {
    for (const l of s.lines) {
      if (l.status === "warn") warnings++;
      else if (l.status === "fail") failures++;
    }
  }

  return { header, sections, companions, warnings, failures };
}

// ---------- formatting ----------

export function formatReport(report: Report): string {
  const out: string[] = [];
  // Header — keep header text intact (tests match "ashlr doctor") but colorize
  // the bits after.
  out.push(isColorEnabled() ? c.bold(c.brightMagenta(report.header)) : report.header);
  out.push("");
  // column width: 17 chars for label inside each section for alignment
  const LABEL_W = 15;
  for (const section of report.sections) {
    out.push(isColorEnabled() ? c.bold(c.cyan(section.title)) : section.title);
    for (const line of section.lines) {
      // pad the raw label first so columns stay aligned regardless of color
      // escape codes.
      const paddedLabel = line.label.padEnd(LABEL_W, " ");
      const label = isColorEnabled() ? c.dim(paddedLabel) : paddedLabel;
      const detail = line.detail ? `  ${line.detail}` : "";
      out.push(`  ${coloredGlyph(line.status)} ${label}${detail}`);
      if (line.fix && line.status !== "ok") {
        const fixLabel = isColorEnabled() ? c.yellow("fix:") : "fix:";
        const fixText = isColorEnabled() ? c.dim(line.fix) : line.fix;
        out.push(`      ${fixLabel} ${fixText}`);
      }
    }
    out.push("");
  }

  // Summary — colored counts, boxed when we have a TTY.
  const wText = `${report.warnings} warning${report.warnings === 1 ? "" : "s"}`;
  const fText = `${report.failures} failure${report.failures === 1 ? "" : "s"}`;
  if (isColorEnabled()) {
    const w = report.warnings === 0 ? c.dim(wText) : c.yellow(wText);
    const f = report.failures === 0 ? c.dim(fText) : c.red(fText);
    const summary = `${w} ${c.dim(sym.dot)} ${f}`;
    // Overall status word ahead of the counts.
    let tone: string;
    let color: (s: string) => string;
    if (report.failures > 0) { tone = "unhealthy"; color = c.red; }
    else if (report.warnings > 0) { tone = "degraded"; color = c.yellow; }
    else { tone = "healthy"; color = c.green; }
    const titleWord = c.bold(color(tone));
    const body = `${titleWord}  ${summary}`;
    out.push(box(body, { title: "summary", color }));
  } else {
    out.push(`${wText} · ${fText}`);
  }
  return out.join("\n");
}

// ---------- main ----------

async function main(): Promise<number> {
  const here = dirname(fileURLToPath(import.meta.url));
  const root = resolvePluginRoot(here);
  if (!root) {
    process.stderr.write(formatCliError(pluginRootNotFound().parts, "ashlr doctor"));
    return 2;
  }
  const report = await buildReport({ root });
  if (process.argv.includes("--json")) {
    process.stdout.write(JSON.stringify(withDoctorEnvelope(report), null, 2) + "\n");
    return report.failures > 0 ? 1 : 0;
  }
  process.stdout.write(formatReport(report) + "\n");
  return report.failures > 0 ? 1 : 0;
}

if (import.meta.main) {
  main()
    .then((code) => process.exit(code))
    .catch((err) => {
      // One actionable line by default; the stack only under --debug / ASHLR_DEBUG=1.
      process.stderr.write(formatError(err, debugEnabled(), "ashlr doctor"));
      process.exit(2);
    });
}
