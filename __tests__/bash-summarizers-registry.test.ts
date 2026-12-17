/**
 * Tests for _bash-summarizers-registry.ts
 * Verifies the registry exposes every summarizer and findSummarizer matches expected commands.
 */

import { describe, expect, test } from "bun:test";
import {
  BASH_SUMMARIZERS,
  findSummarizer,
} from "../servers/_bash-summarizers-registry.js";

// ---------------------------------------------------------------------------
// Registry completeness
// ---------------------------------------------------------------------------

const EXPECTED_KEYS = [
  "git-status",
  "ls",
  "find",
  "ps",
  "npm-ls",
  "bun-pm-ls",
  "docker-ps",
  "docker-compose-ps",
  "docker-container-ls",
  "kubectl-get",
  "npm-audit",
  // v1.18 additions
  "git-log",
  "jest",
  "vitest",
  "pytest",
  "mocha",
  "bun-test",
  "npm-test",
  "yarn-test",
  "pnpm-test",
  "tsc",
  "npx-tsc",
  "bunx-tsc",
  "npm-install",
  "npm-i",
  "npm-ci",
  "bun-install",
  "bun-i",
  "yarn-install",
  "pnpm-install",
  "pnpm-i",
  // v1.27 Track 2 additions (multi-turn savings — bash summarizer expansion)
  "grep",
  "rg",
  "npm-install-expanded",
  "bun-add",
  "yarn-add",
  "pnpm-add",
  "tap",
  "prove",
  // v1.28 additions — language toolchain summarizers
  "cargo-test",
  "cargo-check",
  "cargo-build",
  "cargo-clippy",
  "go-test",
  "terraform-plan",
  "tofu-plan",
  "kubectl-logs",
  "k-logs",
  "kubectl-describe",
  "k-describe",
  // v1.30 additions — docker (logs/stats) + gh (pr/issue list/view)
  "docker-logs",
  "docker-stats",
  "gh-pr-list",
  "gh-issue-list",
  "gh-pr-view",
  "gh-issue-view",
];

describe("BASH_SUMMARIZERS registry", () => {
  test("contains all expected keys", () => {
    for (const key of EXPECTED_KEYS) {
      expect(BASH_SUMMARIZERS.has(key)).toBe(true);
    }
  });

  test("every value is a function", () => {
    for (const fn of BASH_SUMMARIZERS.values()) {
      expect(typeof fn).toBe("function");
    }
  });

  test("has exactly the expected number of entries", () => {
    expect(BASH_SUMMARIZERS.size).toBe(EXPECTED_KEYS.length);
  });
});

// ---------------------------------------------------------------------------
// findSummarizer — command matching
// ---------------------------------------------------------------------------

describe("findSummarizer", () => {
  const cases: Array<[string, string | null]> = [
    // git status variants
    ["git status", "git-status"],
    ["git status --porcelain", "git-status"],
    ["git status -s", "git-status"],

    // ls variants
    ["ls", "ls"],
    ["ls -la", "ls"],
    ["ls -l /tmp", "ls"],

    // find
    ["find . -name '*.ts'", "find"],
    ["find /tmp -type f", "find"],

    // ps
    ["ps aux", "ps"],
    ["ps -ef", "ps"],

    // npm ls
    ["npm ls", "npm-ls"],
    ["npm ls --depth=0", "npm-ls"],

    // bun pm ls
    ["bun pm ls", "bun-pm-ls"],

    // docker ps
    ["docker ps", "docker-ps"],
    ["docker ps -a", "docker-ps"],

    // docker-compose ps
    ["docker-compose ps", "docker-compose-ps"],

    // docker container ls
    ["docker container ls", "docker-container-ls"],

    // kubectl get
    ["kubectl get pods", "kubectl-get"],
    ["kubectl get pods -n default", "kubectl-get"],

    // npm audit
    ["npm audit", "npm-audit"],
    ["npm audit --json", "npm-audit"],

    // v1.18 additions
    ["git log", "git-log"],
    ["git log --oneline", "git-log"],
    ["jest", "jest"],
    ["jest --coverage", "jest"],
    ["vitest run", "vitest"],
    ["pytest tests/", "pytest"],
    ["bun test", "bun-test"],
    ["bun test __tests__/foo.test.ts", "bun-test"],
    ["npm test", "npm-test"],
    ["tsc --noEmit", "tsc"],
    ["npx tsc --noEmit", "npx-tsc"],
    ["bunx tsc --noEmit", "bunx-tsc"],
    ["npm install", "npm-install"],
    ["npm install --save-dev foo", "npm-install"],
    ["npm ci", "npm-ci"],
    ["bun install", "bun-install"],
    ["yarn install", "yarn-install"],
    ["pnpm install", "pnpm-install"],

    // non-matching commands
    ["echo hello", null],
    ["cat file.txt", null],
    ["git diff", null],
    ["", null],
  ];

  for (const [cmd, expectedKey] of cases) {
    test(`"${cmd}" → ${expectedKey ?? "null"}`, () => {
      const fn = findSummarizer(cmd);
      if (expectedKey === null) {
        expect(fn).toBeNull();
      } else {
        expect(fn).not.toBeNull();
        expect(fn).toBe(BASH_SUMMARIZERS.get(expectedKey) ?? null);
      }
    });
  }
});

// ---------------------------------------------------------------------------
// Smoke tests — summarizers return expected shapes
// ---------------------------------------------------------------------------

describe("summarizer smoke tests via registry", () => {
  test("git-status: clean working tree", () => {
    const fn = BASH_SUMMARIZERS.get("git-status")!;
    expect(fn("")).toBe("clean");
  });

  test("git-status: counts modified files", () => {
    const fn = BASH_SUMMARIZERS.get("git-status")!;
    const porcelain = "M  foo.ts\nM  bar.ts\n?? baz.ts\n";
    const result = fn(porcelain);
    expect(result).toContain("M");
    expect(result).toContain("??");
  });

  test("ls: returns null for short output", () => {
    const fn = BASH_SUMMARIZERS.get("ls")!;
    const short = Array.from({ length: 10 }, (_, i) => `file${i}.ts`).join("\n");
    expect(fn(short)).toBeNull();
  });

  test("ls: truncates long output", () => {
    const fn = BASH_SUMMARIZERS.get("ls")!;
    const long = Array.from({ length: 50 }, (_, i) => `file${i}.ts`).join("\n");
    const result = fn(long);
    expect(result).not.toBeNull();
    expect(result).toContain("entries total");
  });

  test("find: returns null for short output", () => {
    const fn = BASH_SUMMARIZERS.get("find")!;
    const short = Array.from({ length: 20 }, (_, i) => `./file${i}.ts`).join("\n");
    expect(fn(short)).toBeNull();
  });

  test("find: truncates long output", () => {
    const fn = BASH_SUMMARIZERS.get("find")!;
    const long = Array.from({ length: 150 }, (_, i) => `./file${i}.ts`).join("\n");
    const result = fn(long);
    expect(result).not.toBeNull();
    expect(result).toContain("matches total");
  });

  test("npm-audit: returns null for short output", () => {
    const fn = BASH_SUMMARIZERS.get("npm-audit")!;
    expect(fn("no vulnerabilities found\n")).toBeNull();
  });

  test("npm-audit: summarizes JSON output", () => {
    const fn = BASH_SUMMARIZERS.get("npm-audit")!;
    // JSON must have >= 10 lines to pass the early-exit guard.
    const json = JSON.stringify(
      {
        metadata: { vulnerabilities: { high: 2, low: 1 } },
        vulnerabilities: {
          lodash: { severity: "high", via: [{ title: "Prototype Pollution", url: "https://example.com" }] },
          minimist: { severity: "low", via: [{ title: "ReDOS", url: "https://example.com" }] },
        },
      },
      null,
      2,
    );
    // Pad to >= 10 lines if needed.
    const padded = json + "\n".repeat(Math.max(0, 10 - json.split("\n").length));
    const result = fn(padded);
    expect(result).not.toBeNull();
    expect(result).toContain("npm audit:");
    expect(result).toContain("high: 2");
  });
});

// Exact line windows catch off-by-one changes at each truncation boundary.
describe("registry truncation boundaries", () => {
  const windows = [
    { command: "ls", threshold: 40, head: 20, tail: 10, noun: "entries" },
    { command: "find", threshold: 20, head: 10, tail: 5, noun: "matches" },
    { command: "rg", threshold: 50, head: 30, tail: 10, noun: "matches" },
    { command: "grep", threshold: 50, head: 30, tail: 10, noun: "matches" },
  ];

  for (const { command, threshold, head, tail, noun } of windows) {
    for (const count of [threshold - 1, threshold, threshold + 1, threshold * 3]) {
      test(`${command}: ${count} nonempty lines`, () => {
        const lines = Array.from({ length: count }, (_, i) => `file-${i}.ts`);
        const summarize = findSummarizer(command)!;
        // Blank lines and the final newline must not inflate totals.
        const result = summarize(`\n${lines.join("\n\n")}\n`);
        if (count <= threshold) {
          expect(result).toBeNull();
          return;
        }
        const expected = [
          ...lines.slice(0, head),
          `[... ${count - head - tail} more ${noun} elided ...]`,
          ...lines.slice(-tail),
          `· ${count} ${noun} total`,
        ];
        if (command === "find") expected.push(`· by type: .ts: ${count}`);
        expect(result).toBe(expected.join("\n"));
      });
    }
  }
});

describe("registry opaque and very long output", () => {
  for (const command of ["ls", "find", "rg", "git log", "tsc", "npm audit"]) {
    for (const [label, output] of [
      ["binary controls", "\u0000\u0001\u0002\ufffd".repeat(1024)],
      ["long single line", "x".repeat(100_000)],
    ]) {
      test(`${command}: leaves ${label} to the caller's fallback`, () => {
        expect(findSummarizer(command)!(output!)).toBeNull();
      });
    }
  }

  for (const command of ["ls", "find", "rg"]) {
    test(`${command}: preserves long retained lines exactly`, () => {
      const first = `HEAD:${"x".repeat(50_000)}`;
      const last = `TAIL:${"y".repeat(50_000)}`;
      const middle = Array.from({ length: 60 }, (_, i) => `row-${i}`);
      const result = findSummarizer(command)!([first, ...middle, last].join("\n"));
      expect(result).not.toBeNull();
      expect(result!.split("\n")[0]).toBe(first);
      expect(result!.split("\n")).toContain(last);
      expect(result).toContain("elided");
      expect(result).not.toContain("\nrow-30\n");
    });
  }
});
