/**
 * Behavior tests for the shipped bash summarizers in
 * servers/_bash-summarizers-registry.ts. ashlr__bash runs every docker ps,
 * kubectl get and npm audit through these, so fixtures mirror what the real
 * tools print (tabwriter-aligned tables, the npm >= 7 text report).
 */

import { describe, expect, test } from "bun:test";

import {
  summarizeDockerPs,
  summarizeKubectlGet,
  summarizeNpmAudit,
  summarizeGitLog,
  summarizeTestRunner,
  summarizeTsc,
  summarizePackageInstall,
  findSummarizer,
  isLargeDiffCommand,
  DIFF_LLM_THRESHOLD_BYTES,
} from "../servers/_bash-summarizers-registry.js";

/** Pad cells the way Go's tabwriter does for docker and kubectl (3-space gap). */
function table(rows: string[][]): string {
  const widths = rows[0]!.map((_, c) => Math.max(...rows.map((r) => (r[c] ?? "").length)));
  return rows
    .map((r) => r.map((cell, c) => (c === r.length - 1 ? cell : cell.padEnd(widths[c]! + 3))).join("").trimEnd())
    .join("\n");
}

describe("summarizeDockerPs", () => {
  const HEADER = ["CONTAINER ID", "IMAGE", "COMMAND", "CREATED", "STATUS", "PORTS", "NAMES"];
  const web = (id: string, port: string, name: string) =>
    [id, "nginx:1.27", '"/docker-entrypoint.…"', "5 minutes ago", "Up 5 minutes", port, name];

  test("returns null for fewer than 3 lines", () => {
    expect(summarizeDockerPs("")).toBeNull();
    expect(summarizeDockerPs(table([HEADER, web("3f1a2b3c4d5e", "0.0.0.0:8080->80/tcp", "web-1")]))).toBeNull();
  });

  test("collapses replicas sharing image and status, keeps the odd ones verbatim", () => {
    const exited = ["1b2c3d4e5f6a", "nginx:1.27", '"/docker-entrypoint.…"', "5 minutes ago", "Exited (1) 2 minutes ago", "", "web-3"];
    const db = ["7c6d5e4f3a2b", "postgres:16", '"docker-entrypoint.s…"', "2 hours ago", "Up 2 hours", "5432/tcp", "db"];
    const stdout = table([
      HEADER,
      web("3f1a2b3c4d5e", "0.0.0.0:8080->80/tcp", "web-1"),
      web("9a8b7c6d5e4f", "0.0.0.0:8081->80/tcp", "web-2"),
      exited,
      db,
    ]);
    const lines = stdout.split("\n");
    expect(summarizeDockerPs(stdout)).toBe([
      lines[0],
      "nginx:1.27  ×2 containers  Up 5 minutes  ports: 0.0.0.0:8080->80/tcp, 0.0.0.0:8081->80/tcp",
      lines[3],
      lines[4],
      "· 4 containers total (3 distinct image/status groups)",
    ].join("\n"));
  });

  test("reads columns by header name when --format reorders them", () => {
    // docker ps --format "table {{.Names}}\t{{.Image}}\t{{.Status}}"
    const stdout = table([
      ["NAMES", "IMAGE", "STATUS"],
      ["web-1", "nginx:1.27", "Up 5 minutes"],
      ["web-2", "nginx:1.27", "Up 5 minutes"],
      ["web-3", "nginx:1.27", "Exited (1) 2 minutes ago"],
    ]);
    const result = summarizeDockerPs(stdout)!;
    // The exited replica must not be folded into the running ones.
    expect(result).toContain("nginx:1.27  ×2 containers  Up 5 minutes");
    expect(result).toContain(stdout.split("\n")[3]!);
    expect(result).toContain("· 3 containers total (2 distinct image/status groups)");
  });

  test("handles docker compose ps (NAME first, SERVICE column)", () => {
    const stdout = table([
      ["NAME", "IMAGE", "COMMAND", "SERVICE", "CREATED", "STATUS", "PORTS"],
      ["app-worker-1", "app-worker", '"node worker.js"', "worker", "2 minutes ago", "Up 2 minutes", ""],
      ["app-worker-2", "app-worker", '"node worker.js"', "worker", "2 minutes ago", "Up 2 minutes", ""],
      ["app-worker-3", "app-worker", '"node worker.js"', "worker", "2 minutes ago", "Up 2 minutes", ""],
    ]);
    expect(summarizeDockerPs(stdout)).toBe([
      stdout.split("\n")[0],
      "app-worker  ×3 containers  Up 2 minutes",
      "· 3 containers total (1 distinct image/status groups)",
    ].join("\n"));
  });

  test("returns null when nothing collapses or the table has no IMAGE/STATUS", () => {
    const distinct = table([
      HEADER,
      web("3f1a2b3c4d5e", "0.0.0.0:8080->80/tcp", "web-1"),
      ["7c6d5e4f3a2b", "postgres:16", '"docker-entrypoint.s…"', "2 hours ago", "Up 2 hours", "5432/tcp", "db"],
    ]);
    expect(summarizeDockerPs(distinct)).toBeNull();
    expect(summarizeDockerPs(table([["NAMES"], ["a"], ["a"], ["a"]]))).toBeNull();
  });
});

describe("summarizeKubectlGet", () => {
  test("returns null for fewer than 4 lines or a single namespace", () => {
    expect(summarizeKubectlGet("")).toBeNull();
    const oneNs = table([
      ["NAME", "READY", "STATUS", "RESTARTS", "AGE"],
      ["pod-1", "1/1", "Running", "0", "1d"],
      ["pod-2", "1/1", "Running", "0", "2d"],
      ["pod-3", "1/1", "Running", "0", "3d"],
    ]);
    expect(summarizeKubectlGet(oneNs)).toBeNull();
  });

  test("kubectl get pods -A: counts pod phases and real oldest/newest per namespace", () => {
    const stdout = table([
      ["NAMESPACE", "NAME", "READY", "STATUS", "RESTARTS", "AGE"],
      ["default", "web-7d4b9c6f5-abcde", "1/1", "Running", "0", "3h"],
      ["default", "web-7d4b9c6f5-fghij", "0/1", "CrashLoopBackOff", "12 (2m ago)", "5d"],
      ["kube-system", "coredns-5d78c9869d-xyz12", "1/1", "Running", "3 (10d ago)", "30d"],
      ["kube-system", "etcd-control-plane", "1/1", "Running", "0", "45m"],
      ["monitoring", "prometheus-0", "2/2", "Running", "0", "2d4h"],
    ]);
    expect(summarizeKubectlGet(stdout)).toBe([
      stdout.split("\n")[0],
      "namespace=default  2 resources  [Running: 1, CrashLoopBackOff: 1]  age: oldest 5d/newest 3h",
      "namespace=kube-system  2 resources  [Running: 2]  age: oldest 30d/newest 45m",
      "namespace=monitoring  1 resources  [Running: 1]  age: 2d4h",
      "· 5 resources total across 3 namespace(s)",
    ].join("\n"));
  });

  test("falls back to READY when the resource has no STATUS column", () => {
    const stdout = table([
      ["NAMESPACE", "NAME", "READY", "UP-TO-DATE", "AVAILABLE", "AGE"],
      ["default", "web", "3/3", "3", "3", "5d"],
      ["default", "api", "1/2", "2", "1", "5d"],
      ["kube-system", "coredns", "2/2", "2", "2", "<unknown>"],
    ]);
    const result = summarizeKubectlGet(stdout)!;
    expect(result).toContain("namespace=default  2 resources  [3/3: 1, 1/2: 1]  age: 5d");
    expect(result).toContain("namespace=kube-system  1 resources  [2/2: 1]\n");
  });
});

describe("summarizeNpmAudit", () => {
  // Captured from npm 11.19 (`npm audit` on lodash@4.17.20 + minimist@1.2.0).
  const NPM_TEXT = [
    "# npm audit report",
    "",
    "lodash  <=4.17.23",
    "Severity: high",
    "Command Injection in lodash - https://github.com/advisories/GHSA-35jh-r3h4-6jhm",
    "Regular Expression Denial of Service (ReDoS) in lodash - https://github.com/advisories/GHSA-29mw-wpgm-hmr9",
    "lodash vulnerable to Code Injection via `_.template` imports key names - https://github.com/advisories/GHSA-r5fr-rjxr-66jc",
    "Lodash has Prototype Pollution Vulnerability in `_.unset`, `_.omit`, and `_.pullAt` functions - https://github.com/advisories/GHSA-xxjr-mmjv-4gpg",
    "fix available via `npm audit fix`",
    "node_modules/lodash",
    "",
    "minimist  1.0.0 - 1.2.5",
    "Severity: critical",
    "Prototype Pollution in minimist - https://github.com/advisories/GHSA-vh95-rmgr-6w4m",
    "Prototype Pollution in minimist - https://github.com/advisories/GHSA-xvch-5gv4-984h",
    "fix available via `npm audit fix`",
    "node_modules/minimist",
    "",
    "2 vulnerabilities (1 high, 1 critical)",
    "",
    "To address all issues, run:",
    "  npm audit fix",
    "",
  ].join("\n");

  test("returns null for short output", () => {
    expect(summarizeNpmAudit("")).toBeNull();
    expect(summarizeNpmAudit("found 0 vulnerabilities\n")).toBeNull();
  });

  test("summarizes the npm >= 7 text report", () => {
    expect(summarizeNpmAudit(NPM_TEXT)).toBe([
      "npm audit: critical: 1, high: 1",
      "  high: lodash <=4.17.23 — Command Injection in lodash (+3 more advisories)",
      "  critical: minimist 1.0.0 - 1.2.5 — Prototype Pollution in minimist (+1 more advisory)",
      "2 vulnerabilities (1 high, 1 critical)",
      "· fix available via `npm audit fix`",
    ].join("\n"));
  });

  test("caps the per-package list at 10 and says how many it dropped", () => {
    const blocks = Array.from({ length: 12 }, (_, i) =>
      [`pkg-${i}  <1.0.0`, "Severity: low", `Bug ${i} - https://github.com/advisories/GHSA-${i}`, `node_modules/pkg-${i}`, ""].join("\n"),
    );
    const result = summarizeNpmAudit(["# npm audit report", "", ...blocks, "12 low severity vulnerabilities", ""].join("\n"))!;
    expect(result.split("\n").filter((l) => l.startsWith("  low: "))).toHaveLength(10);
    expect(result).toContain("  … 2 more");
    expect(result).toContain("npm audit: low: 12");
    expect(result).toContain("12 low severity vulnerabilities");
  });

  test("summarizes --json output without the metadata total", () => {
    const stdout = JSON.stringify({
      auditReportVersion: 2,
      vulnerabilities: {
        lodash: { name: "lodash", severity: "high", via: [{ title: "Command Injection in lodash", url: "https://github.com/advisories/GHSA-35jh-r3h4-6jhm" }] },
        minimist: { name: "minimist", severity: "critical", via: [{ title: "Prototype Pollution in minimist", url: "https://github.com/advisories/GHSA-vh95-rmgr-6w4m" }] },
        "isomorphic-fetch": { name: "isomorphic-fetch", severity: "high", via: ["node-fetch"] },
      },
      metadata: { vulnerabilities: { info: 0, low: 0, moderate: 0, high: 2, critical: 1, total: 3 } },
    }, null, 2);
    expect(summarizeNpmAudit(stdout)).toBe([
      "npm audit: critical: 1, high: 2",
      "  lodash (high): Command Injection in lodash",
      "  minimist (critical): Prototype Pollution in minimist",
      "  isomorphic-fetch (high): via node-fetch",
    ].join("\n"));
  });

  test("returns null when no severity lines are present", () => {
    const stdout = Array.from({ length: 15 }, (_, i) => `  package-${i} has some text`).join("\n");
    expect(summarizeNpmAudit(stdout)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// v1.18 additions
// ---------------------------------------------------------------------------

describe("summarizeGitLog", () => {
  test("returns null for empty input", () => {
    expect(summarizeGitLog("")).toBeNull();
  });

  test("returns null when ≤ 10 commits (oneline)", () => {
    const stdout = Array.from({ length: 5 }, (_, i) =>
      `${"abcdef0".slice(0, 7).replace(/./g, (c, j) => "0123456789abcdef"[(i + j) % 16]!)} commit subject ${i}`,
    ).join("\n");
    expect(summarizeGitLog(stdout)).toBeNull();
  });

  test("keeps first 10 SHAs + total count when > 10 oneline commits", () => {
    const lines: string[] = [];
    for (let i = 0; i < 25; i++) {
      const sha = (i.toString(16).padStart(7, "0")).slice(0, 7);
      lines.push(`${sha} subject number ${i}`);
    }
    const result = summarizeGitLog(lines.join("\n"));
    expect(result).not.toBeNull();
    expect(result).toContain("25 commits total");
    expect(result).toContain("subject number 0");
    expect(result).toContain("subject number 9");
    // Should NOT include entry 10+ (only first 10).
    expect(result).not.toContain("subject number 15");
  });

  test("parses default (non-oneline) git log block shape", () => {
    let stdout = "";
    for (let i = 0; i < 12; i++) {
      const sha = "a".repeat(6) + i.toString(16);
      stdout +=
        `commit ${sha}0000000000000000000\n` +
        `Author: Dev <dev@example.com>\n` +
        `Date:   Tue Jan 1 00:00:00 2026 +0000\n` +
        `\n` +
        `    subject line ${i}\n` +
        `\n`;
    }
    const result = summarizeGitLog(stdout);
    expect(result).not.toBeNull();
    expect(result).toContain("12 commits total");
    expect(result).toContain("subject line 0");
  });

  test("large input produces small output", () => {
    const lines: string[] = [];
    for (let i = 0; i < 500; i++) {
      const sha = (i.toString(16).padStart(7, "0")).slice(0, 7);
      lines.push(`${sha} commit message that is reasonably long and repeats ${i}`);
    }
    const stdout = lines.join("\n");
    const result = summarizeGitLog(stdout);
    expect(result).not.toBeNull();
    // Output should be dramatically smaller than input.
    expect(result!.length).toBeLessThan(stdout.length / 10);
    expect(result).toContain("500 commits total");
  });
});

describe("summarizeTestRunner", () => {
  test("returns null for short output", () => {
    expect(summarizeTestRunner("")).toBeNull();
    expect(summarizeTestRunner("hi")).toBeNull();
  });

  test("returns null for non-test-runner output", () => {
    const stdout = "hello world\n".repeat(50);
    expect(summarizeTestRunner(stdout)).toBeNull();
  });

  test("summarizes jest output with failures", () => {
    const stdout = [
      "PASS  src/foo.test.ts",
      "PASS  src/bar.test.ts",
      "FAIL  src/baz.test.ts > suite > case",
      "  Error: expected 1 to equal 2",
      "  at src/baz.test.ts:42:9",
      "FAIL  src/qux.test.ts > another",
      "  Expected: true",
      "Tests:  2 failed, 17 passed, 19 total",
      "Snapshots:  0 total",
      "Time:  3.456 s",
    ].join("\n");
    // pad to ensure >200 bytes
    const padded = stdout + "\n" + "x".repeat(300);
    const result = summarizeTestRunner(padded);
    expect(result).not.toBeNull();
    expect(result).toContain("Tests:");
    expect(result).toMatch(/fail/i);
  });

  test("summarizes pytest output", () => {
    const stdout = [
      "============================= test session starts ==============================",
      "collected 15 items",
      "tests/test_foo.py::test_one PASSED",
      "tests/test_bar.py::test_two FAILED",
      "  AssertionError: expected 42",
      "  tests/test_bar.py:17",
      ...Array.from({ length: 10 }, (_, i) => `tests/test_n_${i}.py PASSED`),
      "============================= 1 failed, 14 passed in 2.34s ===================",
      "Ran 15 tests in 2.34s",
    ].join("\n");
    const result = summarizeTestRunner(stdout);
    expect(result).not.toBeNull();
    expect(result!.length).toBeLessThan(stdout.length);
  });

  test("summarizes bun test / mocha output", () => {
    const lines = ["Running tests..."];
    for (let i = 0; i < 30; i++) lines.push(`  ✓ passing test ${i}`);
    lines.push("  ✗ failing test: expected A to equal B");
    lines.push("  at /repo/file.test.ts:123");
    lines.push(" 30 passing");
    lines.push(" 1 failing");
    const stdout = lines.join("\n");
    const result = summarizeTestRunner(stdout);
    expect(result).not.toBeNull();
    expect(result!.length).toBeLessThan(stdout.length);
  });

  test("large input produces small output", () => {
    const lines: string[] = [];
    for (let i = 0; i < 500; i++) lines.push(`PASS test/file_${i}.ts`);
    lines.push("Tests:  500 passed, 500 total");
    const stdout = lines.join("\n");
    const result = summarizeTestRunner(stdout);
    expect(result).not.toBeNull();
    expect(result!.length).toBeLessThan(stdout.length / 5);
    expect(result).toContain("500");
  });
});

describe("summarizeTsc", () => {
  test("returns null when no errors", () => {
    expect(summarizeTsc("")).toBeNull();
    expect(summarizeTsc("Found 0 errors.\n")).toBeNull();
  });

  test("returns null on small outputs with ≤3 errors (pass-through)", () => {
    const stdout =
      "src/foo.ts(10,5): error TS2322: Type 'string' is not assignable to type 'number'.\n" +
      "src/bar.ts(22,1): error TS2345: Argument of type '...' is not assignable.\n";
    // Only 2 errors & short — pass-through (null).
    expect(summarizeTsc(stdout)).toBeNull();
  });

  test("summarizes many errors: count + first 3", () => {
    const errs: string[] = [];
    for (let i = 0; i < 20; i++) {
      errs.push(`src/file_${i}.ts(${i + 1},5): error TS2322: Type mismatch at site ${i}.`);
    }
    const stdout = errs.join("\n");
    const result = summarizeTsc(stdout);
    expect(result).not.toBeNull();
    expect(result).toContain("tsc: 20 errors");
    expect(result).toContain("src/file_0.ts:1");
    expect(result).toContain("src/file_1.ts:2");
    expect(result).toContain("src/file_2.ts:3");
    expect(result).toContain("17 more errors");
  });

  test("large input produces small output", () => {
    const errs: string[] = [];
    for (let i = 0; i < 200; i++) {
      errs.push(`src/file_${i}.ts(${i},5): error TS2322: Type mismatch with long description that repeats ${i}.`);
    }
    const stdout = errs.join("\n");
    const result = summarizeTsc(stdout);
    expect(result).not.toBeNull();
    expect(result!.length).toBeLessThan(stdout.length / 5);
    expect(result).toContain("200 errors");
  });
});

describe("summarizePackageInstall", () => {
  test("returns null for short output", () => {
    expect(summarizePackageInstall("")).toBeNull();
    expect(summarizePackageInstall("hi")).toBeNull();
  });

  test("keeps npm install final line, drops chatter", () => {
    const lines: string[] = [];
    for (let i = 0; i < 300; i++) lines.push(`npm warn deprecated package-${i}@1.0.0: use x`);
    lines.push("");
    lines.push("added 428 packages, and audited 429 packages in 12s");
    lines.push("5 packages are looking for funding");
    const stdout = lines.join("\n");
    const result = summarizePackageInstall(stdout);
    expect(result).not.toBeNull();
    expect(result).toContain("added 428 packages");
    // Output is tiny vs input
    expect(result!.length).toBeLessThan(stdout.length / 20);
  });

  test("keeps bun install signal line", () => {
    const lines: string[] = [];
    for (let i = 0; i < 100; i++) lines.push(`  + lib-${i}@1.2.3`);
    lines.push("");
    lines.push(" 42 packages installed [1.23s]");
    const stdout = lines.join("\n");
    const result = summarizePackageInstall(stdout);
    expect(result).not.toBeNull();
    expect(result).toContain("42 packages installed");
  });

  test("keeps yarn 'Done in' line", () => {
    const lines: string[] = [];
    for (let i = 0; i < 80; i++) lines.push(`[1/4] Resolving packages... ${i}/200`);
    lines.push("✨  Done in 3.45s.");
    const stdout = lines.join("\n");
    const result = summarizePackageInstall(stdout);
    expect(result).not.toBeNull();
    expect(result).toContain("Done in 3.45s");
  });

  test("returns null when no signal lines present", () => {
    const stdout = Array.from({ length: 50 }, (_, i) => `random line ${i}`).join("\n");
    expect(summarizePackageInstall(stdout)).toBeNull();
  });
});

describe("findSummarizer — v1.18 routing", () => {
  test("matches git log, test runners, tsc, installs", () => {
    expect(findSummarizer("git log")).not.toBeNull();
    expect(findSummarizer("git log --oneline -n 30")).not.toBeNull();
    expect(findSummarizer("jest --watch")).not.toBeNull();
    expect(findSummarizer("vitest run")).not.toBeNull();
    expect(findSummarizer("pytest -xvs")).not.toBeNull();
    expect(findSummarizer("bun test")).not.toBeNull();
    expect(findSummarizer("npm test")).not.toBeNull();
    expect(findSummarizer("tsc --noEmit")).not.toBeNull();
    expect(findSummarizer("npx tsc --noEmit")).not.toBeNull();
    expect(findSummarizer("bunx tsc --noEmit")).not.toBeNull();
    expect(findSummarizer("npm install")).not.toBeNull();
    expect(findSummarizer("npm ci")).not.toBeNull();
    expect(findSummarizer("bun install")).not.toBeNull();
    expect(findSummarizer("yarn install")).not.toBeNull();
    expect(findSummarizer("pnpm install")).not.toBeNull();
  });

  test("non-matching commands fall through to null (→ raw snipBytes by caller)", () => {
    expect(findSummarizer("echo hello")).toBeNull();
    expect(findSummarizer("cat README.md")).toBeNull();
    expect(findSummarizer("awk '{print $1}' file")).toBeNull();
    expect(findSummarizer("sed -i 's/a/b/g' x")).toBeNull();
  });
});

describe("isLargeDiffCommand — routes git diff/show to LLM summarizer", () => {
  test("detects git diff variants", () => {
    expect(isLargeDiffCommand("git diff")).toBe(true);
    expect(isLargeDiffCommand("git diff HEAD~3")).toBe(true);
    expect(isLargeDiffCommand("git diff --stat")).toBe(true);
    expect(isLargeDiffCommand("git show HEAD")).toBe(true);
    expect(isLargeDiffCommand("git show abc123")).toBe(true);
  });

  test("does NOT match other git commands", () => {
    expect(isLargeDiffCommand("git status")).toBe(false);
    expect(isLargeDiffCommand("git log")).toBe(false);
    expect(isLargeDiffCommand("git commit")).toBe(false);
    expect(isLargeDiffCommand("echo git diff")).toBe(false);
  });

  test("exposes a 4 KB threshold constant", () => {
    expect(DIFF_LLM_THRESHOLD_BYTES).toBe(4 * 1024);
  });
});
