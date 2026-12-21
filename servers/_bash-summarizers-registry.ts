/**
 * Registry of command-specific stdout summarizers extracted from bash-server.ts.
 *
 * Each entry maps a command key to a summarizer function. The key is either:
 *   - a single word (e.g. "ls", "find", "ps")
 *   - a two-word prefix joined by "-" (e.g. "git-status", "npm-ls", "npm-audit")
 *   - a three-word prefix for docker/kubectl variants
 *
 * `findSummarizer` parses a raw command string and returns the matching fn or null.
 *
 * Summarizers are purely synchronous and size-bounded — they do head/tail slicing,
 * count aggregation, and regex extraction only. For LLM-grade summarization of
 * large diff-like outputs (git diff, git show), callers should route through
 * `summarizeIfLarge` with `PROMPTS.diff` instead; those commands are flagged by
 * the `isLargeDiffCommand` helper below.
 */

import { basename } from "path";

// ---------------------------------------------------------------------------
// Individual summarizer functions (exact copies from bash-server.ts)
// ---------------------------------------------------------------------------

function summarizeGitStatus(stdout: string, branchHint?: string): string {
  const lines = stdout.split("\n").filter((l) => l.length > 0);
  const counts = new Map<string, number>();
  for (const line of lines) {
    const code = line.slice(0, 2).trim() || line.slice(0, 2);
    const key = code === "" ? "?" : code;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const parts: string[] = [];
  for (const [k, v] of [...counts.entries()].sort(([a], [b]) => Number(a > b) - Number(a < b))) {
    parts.push(`${k}: ${v}`);
  }
  const branch = branchHint ? ` · branch ${branchHint}` : "";
  return parts.length === 0
    ? `clean${branch}`
    : `${parts.join(", ")}${branch}`;
}

function summarizeLs(stdout: string): string | null {
  const lines = stdout.split("\n").filter((l) => l.length > 0);
  if (lines.length <= 40) return null;
  const head = lines.slice(0, 20).join("\n");
  const tail = lines.slice(-10).join("\n");
  return `${head}\n[... ${lines.length - 30} more entries elided ...]\n${tail}\n· ${lines.length} entries total`;
}

function summarizeFind(stdout: string): string | null {
  const lines = stdout.split("\n").filter((l) => l.length > 0);
  if (lines.length <= 100) return null;
  const head = lines.slice(0, 50).join("\n");
  return `${head}\n[... ${lines.length - 50} more matches elided ...]\n· ${lines.length} matches total`;
}

function summarizePs(stdout: string, cwd: string): string | null {
  const lines = stdout.split("\n").filter((l) => l.length > 0);
  if (lines.length <= 100) return null;
  const cwdName = basename(cwd);
  const header = lines[0]!;
  const filtered = lines.slice(1).filter((l) => cwdName && l.includes(cwdName));
  if (filtered.length > 0 && filtered.length < lines.length - 1) {
    return `${header}\n${filtered.join("\n")}\n· filtered ${filtered.length} of ${lines.length - 1} processes by cwd name '${cwdName}'`;
  }
  return null;
}

function summarizeNpmLs(stdout: string): string | null {
  const lines = stdout.split("\n");
  if (lines.length < 50) return null;
  const seenWarn = new Set<string>();
  const kept: string[] = [];
  for (const line of lines) {
    const w = line.match(/(deduped|UNMET|invalid)/);
    if (w) {
      const sig = line.trim();
      if (seenWarn.has(sig)) continue;
      seenWarn.add(sig);
    }
    const depth = (line.match(/[│├└]\s/g) ?? []).length;
    if (depth > 2) continue;
    kept.push(line);
  }
  if (kept.length >= lines.length) return null;
  return `${kept.join("\n")}\n· collapsed depth>2 and deduped warnings (${lines.length} → ${kept.length} lines)`;
}

/**
 * Column layout of a padded table (docker ps, kubectl get). Both tools align
 * every cell to its header's start offset and separate columns with 2+
 * spaces, so a header like "CONTAINER ID" stays one column. Cells are sliced
 * by offset rather than split on whitespace because values contain spaces
 * ("Up 5 minutes", "12 (2m ago)") and columns appear in any order
 * (`docker ps --format "table {{.Names}}\t{{.Status}}"`).
 */
function tableColumns(header: string): Array<{ name: string; start: number }> {
  return [...header.matchAll(/\S+(?: \S+)*/g)].map((m) => ({ name: m[0].toUpperCase(), start: m.index! }));
}

function tableCell(row: string, cols: Array<{ name: string; start: number }>, name: string): string {
  const i = cols.findIndex((c) => c.name === name);
  if (i < 0) return "";
  return row.slice(cols[i]!.start, cols[i + 1]?.start ?? row.length).trim();
}

function summarizeDockerPs(stdout: string): string | null {
  const lines = stdout.split("\n").filter((l) => l.length > 0);
  if (lines.length < 3) return null;

  const header = lines[0]!;
  const rows = lines.slice(1);
  const cols = tableColumns(header);
  if (!cols.some((c) => c.name === "IMAGE") || !cols.some((c) => c.name === "STATUS")) return null;

  const groups = new Map<string, { rows: string[]; image: string; status: string; ports: Set<string> }>();
  for (const raw of rows) {
    const image = tableCell(raw, cols, "IMAGE");
    const status = tableCell(raw, cols, "STATUS");
    const ports = tableCell(raw, cols, "PORTS");
    const key = `${image}||${status}`;
    const g = groups.get(key) ?? { rows: [], image, status, ports: new Set<string>() };
    g.rows.push(raw);
    if (ports) g.ports.add(ports);
    groups.set(key, g);
  }

  const out: string[] = [header];
  for (const g of groups.values()) {
    if (g.rows.length === 1) {
      out.push(g.rows[0]!);
    } else {
      const ports = g.ports.size > 0 ? `  ports: ${[...g.ports].join(", ")}` : "";
      out.push(`${g.image}  ×${g.rows.length} containers  ${g.status}${ports}`);
    }
  }
  if (out.length >= lines.length) return null;
  out.push(`· ${rows.length} containers total (${groups.size} distinct image/status groups)`);
  return out.join("\n");
}

/** kubectl AGE ("45s", "3h20m", "30d", "2y") in seconds; NaN for "<unknown>". */
function kubectlAgeSeconds(age: string): number {
  if (!/^(\d+[smhdy])+$/.test(age)) return NaN;
  const unit: Record<string, number> = { s: 1, m: 60, h: 3600, d: 86_400, y: 31_536_000 };
  let total = 0;
  for (const [, n, u] of age.matchAll(/(\d+)([smhdy])/g)) total += Number(n) * unit[u!]!;
  return total;
}

function summarizeKubectlGet(stdout: string): string | null {
  const lines = stdout.split("\n").filter((l) => l.length > 0);
  if (lines.length < 4) return null;

  const header = lines[0]!;
  const cols = tableColumns(header);
  if (!cols.some((c) => c.name === "NAMESPACE")) return null;
  // Pods have READY ("1/1") before STATUS ("Running"); prefer the phase and
  // fall back to READY for resources without a STATUS column (deployments).
  const statusCol = cols.some((c) => c.name === "STATUS") ? "STATUS" : "READY";
  const rows = lines.slice(1);

  const byNs = new Map<string, string[]>();
  for (const row of rows) {
    const ns = tableCell(row, cols, "NAMESPACE") || "default";
    const arr = byNs.get(ns) ?? [];
    arr.push(row);
    byNs.set(ns, arr);
  }

  if (byNs.size === 1) return null;

  const out: string[] = [header];
  for (const [ns, nsRows] of byNs) {
    const statusCounts = new Map<string, number>();
    const ages: Array<{ age: string; seconds: number }> = [];
    for (const row of nsRows) {
      const st = tableCell(row, cols, statusCol) || "?";
      statusCounts.set(st, (statusCounts.get(st) ?? 0) + 1);
      const age = tableCell(row, cols, "AGE");
      const seconds = kubectlAgeSeconds(age);
      if (!Number.isNaN(seconds)) ages.push({ age, seconds });
    }
    const statusSummary = [...statusCounts.entries()]
      .map(([st, n]) => `${st}: ${n}`)
      .join(", ");

    let ageNote = "";
    if (ages.length > 0) {
      ages.sort((a, b) => b.seconds - a.seconds);
      const oldest = ages[0]!.age;
      const newest = ages[ages.length - 1]!.age;
      ageNote = oldest === newest ? `  age: ${oldest}` : `  age: oldest ${oldest}/newest ${newest}`;
    }
    out.push(`namespace=${ns}  ${nsRows.length} resources  [${statusSummary}]${ageNote}`);
  }
  out.push(`· ${rows.length} resources total across ${byNs.size} namespace(s)`);
  return out.join("\n");
}

const NPM_SEVERITY_RANK = ["critical", "high", "moderate", "low", "info"];

function severitySummary(counts: Record<string, number>): string {
  return NPM_SEVERITY_RANK.filter((sev) => (counts[sev] ?? 0) > 0)
    .map((sev) => `${sev}: ${counts[sev]}`)
    .join(", ");
}

function summarizeNpmAudit(stdout: string): string | null {
  const lines = stdout.split("\n");
  if (lines.length < 10) return null;

  if (stdout.trimStart().startsWith("{")) {
    try {
      const j = JSON.parse(stdout) as {
        metadata?: { vulnerabilities?: Record<string, number> };
        vulnerabilities?: Record<string, { severity: string; via: Array<string | { url?: string; title?: string }> }>;
      };
      const all = Object.entries(j.vulnerabilities ?? {});
      const advisories = all.slice(0, 10).map(([pkg, v]) => {
        const via = v.via.find((x) => typeof x === "object") as { title?: string; url?: string } | undefined;
        // Transitive entries list only the packages they depend on ("node-fetch").
        const deps = v.via.filter((x): x is string => typeof x === "string");
        const title = via?.title ?? (deps.length > 0 ? `via ${deps.join(", ")}` : v.severity);
        return `  ${pkg} (${v.severity}): ${title}`;
      });
      const summary = severitySummary(j.metadata?.vulnerabilities ?? {});
      const lines2: string[] = [];
      if (summary) lines2.push(`npm audit: ${summary}`);
      lines2.push(...advisories);
      if (advisories.length < all.length) lines2.push(`  … ${all.length - advisories.length} more`);
      return lines2.length > 1 ? lines2.join("\n") : null;
    } catch {
      // Fall through to text parsing.
    }
  }

  // npm >= 7 text report: one block per vulnerable package.
  //   lodash  <=4.17.23
  //   Severity: high
  //   Command Injection in lodash - https://github.com/advisories/GHSA-...
  //   fix available via `npm audit fix`
  //   node_modules/lodash
  // ending in "2 vulnerabilities (1 high, 1 critical)".
  const counts: Record<string, number> = {};
  const vulns: string[] = [];
  const fixes = new Set<string>();
  let totalLine = "";
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trim();
    const fix = line.match(/^fix available via `([^`]+)`/);
    if (fix) fixes.add(fix[1]!);
    if (/^(found )?\d+ (\w+ severity )?vulnerabilit(y|ies)\b/i.test(line)) totalLine = line;
    const sev = line.match(/^Severity: (\w+)/i);
    if (!sev) continue;
    const severity = sev[1]!.toLowerCase();
    counts[severity] = (counts[severity] ?? 0) + 1;
    const pkg = (lines[i - 1] ?? "").trim().replace(/\s{2,}/, " ");
    const advisories: string[] = [];
    for (let k = i + 1; k < lines.length; k++) {
      const next = lines[k]!.trim();
      if (!next || /^(fix available|No fix available|Will install|node_modules\/)/.test(next)) break;
      advisories.push(next.replace(/ - https?:\/\/\S+$/, ""));
    }
    if (vulns.length < 10) {
      const more = advisories.length > 1
        ? ` (+${advisories.length - 1} more ${advisories.length === 2 ? "advisory" : "advisories"})`
        : "";
      vulns.push(`  ${severity}: ${pkg}${advisories[0] ? ` — ${advisories[0]}${more}` : ""}`);
    }
  }

  const summary = severitySummary(counts);
  if (!summary) return null;
  const vulnTotal = Object.values(counts).reduce((a, b) => a + b, 0);
  const out = [`npm audit: ${summary}`, ...vulns];
  if (vulnTotal > vulns.length) out.push(`  … ${vulnTotal - vulns.length} more`);
  if (totalLine) out.push(totalLine);
  for (const fix of fixes) out.push(`· fix available via \`${fix}\``);
  return out.join("\n");
}

// ---------------------------------------------------------------------------
// v1.18 high-frequency additions
// ---------------------------------------------------------------------------

/**
 * `git log` — keep last 10 commits (SHA + subject) plus a total-count footer
 * when the log runs longer than 10 entries. Works against the common one-line
 * formats (`--oneline`, default `commit <sha>` / `Author:` / blank / subject).
 *
 * Recognized shapes:
 *   "<sha> subject line"           (--oneline / --format=%h %s)
 *   "commit <sha>\nAuthor: …\n\n    subject"   (default porcelain log)
 */
function summarizeGitLog(stdout: string): string | null {
  const text = stdout.replace(/\r\n/g, "\n");
  if (text.length === 0) return null;

  // Try parse default log shape: blocks separated by "commit <sha>" boundaries.
  const commits: Array<{ sha: string; subject: string }> = [];
  if (/^commit\s+[0-9a-f]{7,40}\b/m.test(text)) {
    const blocks = text.split(/^commit\s+/m).slice(1);
    for (const block of blocks) {
      const shaMatch = block.match(/^([0-9a-f]{7,40})/);
      if (!shaMatch) continue;
      const sha = shaMatch[1]!.slice(0, 7);
      // Subject is the first non-empty indented or trailing line.
      const lines = block.split("\n").map((l) => l.trim());
      // Skip headers (Author:, Date:, Merge:, etc.), pick first line after blank.
      let subject = "";
      let inBody = false;
      for (const l of lines.slice(1)) {
        if (!inBody) {
          if (l === "") { inBody = true; continue; }
          continue;
        }
        if (l.length > 0) { subject = l; break; }
      }
      commits.push({ sha, subject });
    }
  } else {
    // Assume --oneline shape: "<sha> <subject>"
    const lines = text.split("\n").filter((l) => l.length > 0);
    for (const line of lines) {
      const m = line.match(/^([0-9a-f]{7,40})\s+(.+)$/);
      if (m) commits.push({ sha: m[1]!.slice(0, 7), subject: m[2]! });
    }
  }

  if (commits.length <= 10) return null;
  const keep = commits.slice(0, 10);
  const rendered = keep.map((c) => `${c.sha} ${c.subject}`).join("\n");
  return `${rendered}\n· ${commits.length} commits total (showing 10 most recent)`;
}

/**
 * Test-runner output — unified summarizer matching jest / vitest / bun test /
 * pytest / mocha / jasmine output shapes. Preserves: first ≤3 failing test
 * descriptions (with file:line where available), final pass/fail line, total
 * count. Drops verbose per-test "PASS" output.
 *
 * Detection is output-shape based, not command-arg based, so the same
 * summarizer handles `jest`, `vitest`, `bun test`, `pytest`, `npm test`, etc.
 */
function summarizeTestRunner(stdout: string): string | null {
  if (stdout.length < 200) return null;
  const lines = stdout.split("\n");

  // Runner-specific final-line patterns.
  const patterns: Array<{ re: RegExp; runner: string }> = [
    { re: /^Tests?:\s+.*(?:passed|failed|skipped)/i, runner: "jest" },
    { re: /^Test\s+Suites?:/i, runner: "jest" },
    { re: /^Ran\s+\d+\s+tests?\s+in\s+[\d.]+s/, runner: "pytest" },
    { re: /^=+\s+\d+\s+(?:passed|failed|error)/, runner: "pytest" },
    { re: /^\s*\d+\s+pass(?:ed|ing)?\b/i, runner: "bun/mocha" },
    { re: /^\s*\d+\s+fail(?:ed|ing)?\b/i, runner: "bun/mocha" },
    { re: /^\s*✓\s+\d+\s+tests?\s+passed/i, runner: "vitest" },
  ];
  const isTestOutput = lines.some((l) => patterns.some((p) => p.re.test(l)));
  if (!isTestOutput) return null;

  // Collect failure indicators.
  const failures: string[] = [];
  const failRe = /^\s*(?:FAIL|✗|×|✘|✖|\[FAIL\])\s+(.+)$/;
  const assertionRe = /^\s*(?:Error|AssertionError|Expected|FAIL):\s+(.+)$/i;
  for (let i = 0; i < lines.length && failures.length < 3; i++) {
    const line = lines[i]!;
    let m = line.match(failRe);
    if (!m) m = line.match(assertionRe);
    if (m) {
      const desc = m[1]!.trim();
      // If a file:line marker is on an adjacent line, attach it.
      const near = (lines[i + 1] ?? "") + " " + (lines[i - 1] ?? "");
      const loc = near.match(/([^\s:]+\.[a-z]{1,5}):(\d+)/);
      failures.push(loc ? `${desc}  (${loc[1]}:${loc[2]})` : desc);
    }
  }

  // Find the final summary line (last matching pattern line wins).
  let finalLine = "";
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!;
    if (patterns.some((p) => p.re.test(line))) {
      finalLine = line.trim();
      break;
    }
  }

  const out: string[] = [];
  if (failures.length > 0) {
    out.push(`failures (${failures.length}):`);
    for (const f of failures) out.push(`  ✗ ${f}`);
  }
  if (finalLine) out.push(finalLine);

  // Only return a summary if we actually reduced something.
  if (out.length === 0) return null;
  const summary = out.join("\n");
  if (summary.length >= stdout.length) return null;
  return summary;
}

/**
 * `tsc --noEmit` — return error count + first 3 errors with file:line.
 * Matches the standard "path(line,col): error TSxxxx: message" shape.
 */
function summarizeTsc(stdout: string): string | null {
  const lines = stdout.split("\n");
  const errorRe = /^(.+?)\((\d+),(\d+)\):\s+error\s+TS(\d+):\s+(.+)$/;
  const errors: Array<{ file: string; line: string; code: string; msg: string }> = [];
  for (const line of lines) {
    const m = line.match(errorRe);
    if (m) errors.push({ file: m[1]!, line: m[2]!, code: m[4]!, msg: m[5]! });
  }
  if (errors.length === 0) return null;
  if (errors.length <= 3 && stdout.length < 2000) return null;

  const keep = errors.slice(0, 3).map(
    (e) => `  ${e.file}:${e.line}: TS${e.code}: ${e.msg}`,
  );
  const tail = errors.length > 3 ? `  … ${errors.length - 3} more errors` : "";
  const out = [`tsc: ${errors.length} error${errors.length === 1 ? "" : "s"}`, ...keep];
  if (tail) out.push(tail);
  return out.join("\n");
}

/**
 * `npm install` / `bun install` / `yarn install` / `pnpm install` — extract
 * just the final "added N packages" / "Packages installed" line; drop all
 * per-package progress chatter.
 */
function summarizePackageInstall(stdout: string): string | null {
  if (stdout.length < 200) return null;
  const lines = stdout.split("\n");
  const signalRe = new RegExp(
    // npm:  "added 42 packages, and audited 1234 packages in 3s"
    // yarn: "Done in 4.12s." / "✨  Done in X"
    // bun:  "42 packages installed" / "Packages installed"
    // pnpm: "Progress: resolved N, reused N, downloaded N"
    "^(?:" +
      "\\s*added\\s+\\d+\\s+packages?" +
      "|\\s*changed\\s+\\d+\\s+packages?" +
      "|\\s*removed\\s+\\d+\\s+packages?" +
      "|\\s*up\\s+to\\s+date" +
      "|\\s*\\d+\\s+packages?\\s+installed" +
      "|\\s*Packages?\\s+installed" +
      "|\\s*Done\\s+in\\s+[\\d.]+s" +
      "|\\s*[✨🚀]\\s*Done\\s+in\\s+[\\d.]+s" +
      "|\\s*Progress:\\s+resolved" +
    ")",
    "iu",
  );
  const kept: string[] = [];
  for (const line of lines) {
    if (signalRe.test(line)) {
      const trimmed = line.trim();
      if (trimmed && !kept.includes(trimmed)) kept.push(trimmed);
    }
  }
  if (kept.length === 0) return null;
  if (kept.join("\n").length >= stdout.length) return null;
  return kept.join("\n");
}

// ---------------------------------------------------------------------------
// v1.27 track-2 additions — 4 new lightweight pattern-match summarizers
// ---------------------------------------------------------------------------

/**
 * `find` output — groups results by basename pattern, head 10 + tail 5 + total count.
 * Replaces the existing stub (which only head-sliced) with richer grouping.
 *
 * NOTE: The registry entry for "find" already points to the old `summarizeFind`
 * stub. These new summarizers are registered under more-specific two-word keys
 * (e.g. "find-name") and the improved standalone entry replaces the old one.
 */
function summarizeFindExpanded(stdout: string): string | null {
  const lines = stdout.split("\n").filter((l) => l.length > 0);
  if (lines.length <= 20) return null;

  // Group by extension / basename pattern (last component after last dot, or no-ext).
  const byExt = new Map<string, number>();
  for (const line of lines) {
    const base = line.split("/").pop() ?? line;
    const dotIdx = base.lastIndexOf(".");
    const ext = dotIdx > 0 ? base.slice(dotIdx) : "(no-ext)";
    byExt.set(ext, (byExt.get(ext) ?? 0) + 1);
  }

  const topExts = [...byExt.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([ext, n]) => `${ext}: ${n}`)
    .join(", ");

  const head = lines.slice(0, 10).join("\n");
  const tail = lines.slice(-5).join("\n");
  const elided = lines.length - 15;
  // Always emit the by-type breakdown — single-bucket (e.g. all (no-ext))
  // is still useful signal and is what the v1.27.1 tests assert.
  const extNote = byExt.size > 0 ? `\n· by type: ${topExts}` : "";

  return (
    `${head}\n[... ${elided} more matches elided ...]\n${tail}` +
    `\n· ${lines.length} matches total${extNote}`
  );
}

/**
 * Raw `grep` / `rg` output — head 30 + tail 10 + total match count + unique-files count.
 * Only activates when output exceeds 50 lines.
 */
function summarizeGrepOutput(stdout: string): string | null {
  const lines = stdout.split("\n").filter((l) => l.length > 0);
  if (lines.length <= 50) return null;

  // Count unique files (lines that contain ":" separator from grep -n / rg default).
  const fileSet = new Set<string>();
  for (const line of lines) {
    const colonIdx = line.indexOf(":");
    if (colonIdx > 0) {
      const maybeFile = line.slice(0, colonIdx);
      // Avoid treating line-number prefixes as filenames.
      if (maybeFile.length > 0 && !/^\d+$/.test(maybeFile)) {
        fileSet.add(maybeFile);
      }
    }
  }

  const head = lines.slice(0, 30).join("\n");
  const tail = lines.slice(-10).join("\n");
  const elided = lines.length - 40;
  const fileNote = fileSet.size > 0 ? `, ${fileSet.size} file${fileSet.size === 1 ? "" : "s"}` : "";

  return (
    `${head}\n[... ${elided} more matches elided ...]\n${tail}` +
    `\n· ${lines.length} matches total${fileNote}`
  );
}

/**
 * `bun install` / `npm install` — extract failures, count packages, head + tail.
 * Supplements the existing `summarizePackageInstall` with richer error extraction.
 */
function summarizeInstallExpanded(stdout: string): string | null {
  if (stdout.length < 300) return null;
  const lines = stdout.split("\n");

  // Note: word-boundary after `ERR!` doesn't match because `!` is non-word
  // and what follows is a space — so we accept ERR! without trailing \b.
  const errorRe = /(\berror\b|ERR!|\bpanic\b|\bENOENT\b|\bEACCES\b|\bfailed\b)/i;
  const errors: string[] = [];
  for (const line of lines) {
    if (errorRe.test(line) && errors.length < 5) {
      errors.push(line.trim());
    }
  }

  // Extract install count lines.
  const countRe = /(\d+)\s+packages?(?:\s+(?:installed|added|removed|changed))?/i;
  const counts: string[] = [];
  for (const line of lines) {
    if (countRe.test(line)) {
      const trimmed = line.trim();
      if (trimmed && !counts.includes(trimmed)) counts.push(trimmed);
    }
  }

  if (errors.length === 0 && counts.length === 0) return null;
  if (lines.length < 20 && errors.length === 0) return null;

  const out: string[] = [];
  if (errors.length > 0) {
    out.push(`errors (${errors.length}):`);
    for (const e of errors) out.push(`  ! ${e}`);
  }
  if (counts.length > 0) {
    out.push(...counts);
  }

  // Include head + tail context when output is long.
  if (lines.length > 30) {
    const head = lines.slice(0, 5).map((l) => l.trim()).filter(Boolean).join("\n");
    const tail = lines.slice(-5).map((l) => l.trim()).filter(Boolean).join("\n");
    if (head) out.unshift(head);
    if (tail && tail !== head) out.push(tail);
  }

  out.push(`· ${lines.length} lines total`);
  const summary = out.join("\n");
  if (summary.length >= stdout.length) return null;
  return summary;
}

/**
 * CI matrix output — pivots by status (PASS/FAIL/SKIP/ok/not ok), samples failures.
 * Recognises TAP, bun test, jest, pytest, and generic PASS/FAIL header lines.
 */
function summarizeCiMatrix(stdout: string): string | null {
  // 100-byte floor lets short CI/TAP runs (e.g. 8-10 status lines of "PASS suite-N")
  // hit the summarizer; the >=3 status-line guard below remains the real gate.
  if (stdout.length < 100) return null;
  const lines = stdout.split("\n");

  // Detect CI matrix shape: lines starting with PASS/FAIL/SKIP/ok/not ok.
  const statusRe = /^(PASS|FAIL|SKIP|ok|not ok)\b/;
  const statusLines = lines.filter((l) => statusRe.test(l.trim()));
  if (statusLines.length < 3) return null;

  // Pivot by status.
  const counts = new Map<string, number>();
  const failures: string[] = [];

  for (const line of statusLines) {
    const m = line.trim().match(/^(PASS|FAIL|SKIP|ok|not ok)\b\s*(.*)/);
    if (!m) continue;
    const status = m[1]!.toUpperCase().replace("NOT OK", "FAIL");
    counts.set(status, (counts.get(status) ?? 0) + 1);
    if ((status === "FAIL" || m[1] === "not ok") && failures.length < 5) {
      const desc = m[2]!.trim().replace(/^-\s*/, "");
      if (desc) failures.push(desc);
    }
  }

  if (counts.size === 0) return null;

  const pivot = [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([s, n]) => `${s}: ${n}`)
    .join(", ");

  const out: string[] = [`CI: ${pivot}`];
  if (failures.length > 0) {
    out.push(`failures:`);
    for (const f of failures) out.push(`  ✗ ${f}`);
  }
  out.push(`· ${statusLines.length} test entries, ${lines.length} lines total`);

  const summary = out.join("\n");
  if (summary.length >= stdout.length) return null;
  return summary;
}

// ---------------------------------------------------------------------------
// v1.28 additions — language-toolchain summarizers
// ---------------------------------------------------------------------------

/**
 * Cargo test runner — Rust's test output. Pivot pass/fail counts, surface
 * up to 5 failure paths.
 *
 * Looks for the standard `test result: ok. N passed; M failed; ...` line.
 * Returns null if the output doesn't match cargo test shape.
 */
function summarizeCargoTest(stdout: string): string | null {
  if (stdout.length < 100) return null;
  const resultRe = /test result:\s+(\w+)\.\s+(\d+)\s+passed;\s+(\d+)\s+failed(?:;\s+(\d+)\s+ignored)?/;
  const lines = stdout.split("\n");
  const failures: string[] = [];
  let passed = 0, failed = 0, ignored = 0, status = "";
  for (const line of lines) {
    const m = line.match(resultRe);
    if (m) {
      status = m[1]!;
      passed += Number(m[2]);
      failed += Number(m[3]);
      ignored += Number(m[4] ?? 0);
    }
    const failMatch = line.match(/^test\s+(\S+)\s+\.\.\.\s+FAILED/);
    if (failMatch && failures.length < 5) failures.push(failMatch[1]!);
  }
  if (status === "") return null;
  const out: string[] = [`cargo test: ${status} · ${passed} passed, ${failed} failed${ignored ? `, ${ignored} ignored` : ""}`];
  if (failures.length > 0) {
    out.push("failures:");
    for (const f of failures) out.push(`  ✗ ${f}`);
  }
  out.push(`· ${lines.length} lines total`);
  const summary = out.join("\n");
  return summary.length < stdout.length ? summary : null;
}

/**
 * Cargo check / cargo build — surfaces error/warning counts and up to 5
 * unique error messages with file:line citations.
 */
function summarizeCargoCheck(stdout: string): string | null {
  if (stdout.length < 100) return null;
  const lines = stdout.split("\n");
  const errors: string[] = [];
  const warnings: string[] = [];
  for (const line of lines) {
    const errMatch = line.match(/^error(?:\[[A-Z0-9]+\])?:\s+(.+)/);
    const warnMatch = line.match(/^warning:\s+(.+)/);
    if (errMatch && errors.length < 5) errors.push(errMatch[1]!);
    else if (warnMatch && warnings.length < 5) warnings.push(warnMatch[1]!);
  }
  // Find the "Compiling" / "Finished" indicator
  const finished = lines.find((l) => /^\s*(Finished|Compiling)\b/.test(l)) ?? "";
  if (errors.length === 0 && warnings.length === 0 && !finished) return null;

  const out: string[] = [];
  if (finished) out.push(finished.trim());
  out.push(`cargo: ${errors.length} errors, ${warnings.length} warnings`);
  if (errors.length > 0) {
    out.push("errors:");
    for (const e of errors) out.push(`  ✗ ${e}`);
  }
  if (warnings.length > 0) {
    out.push("warnings:");
    for (const w of warnings) out.push(`  ⚠ ${w}`);
  }
  out.push(`· ${lines.length} lines total`);
  const summary = out.join("\n");
  return summary.length < stdout.length ? summary : null;
}

/**
 * `go test` summarizer — pivots PASS/FAIL/SKIP per package, surfaces up to 5
 * failing test names.
 */
function summarizeGoTest(stdout: string): string | null {
  if (stdout.length < 100) return null;
  const lines = stdout.split("\n");
  const counts = new Map<string, number>();
  const failures: string[] = [];
  for (const line of lines) {
    const m = line.match(/^(ok|FAIL|---\s+(?:PASS|FAIL|SKIP):\s+(\S+))/);
    if (!m) continue;
    if (line.startsWith("---")) {
      const status = line.match(/---\s+(\w+):/)?.[1] ?? "";
      counts.set(status, (counts.get(status) ?? 0) + 1);
      const failName = line.match(/---\s+FAIL:\s+(\S+)/)?.[1];
      if (failName && failures.length < 5) failures.push(failName);
    } else if (line.startsWith("ok")) counts.set("PASS", (counts.get("PASS") ?? 0) + 1);
    else if (line.startsWith("FAIL")) counts.set("FAIL", (counts.get("FAIL") ?? 0) + 1);
  }
  if (counts.size === 0) return null;
  const pivot = [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([s, n]) => `${s}: ${n}`)
    .join(", ");
  const out: string[] = [`go test: ${pivot}`];
  if (failures.length > 0) {
    out.push("failures:");
    for (const f of failures) out.push(`  ✗ ${f}`);
  }
  out.push(`· ${lines.length} lines total`);
  const summary = out.join("\n");
  return summary.length < stdout.length ? summary : null;
}

/**
 * `terraform plan` summarizer — extracts the resource-action header
 * (Plan: N to add, M to change, K to destroy) and lists up to 10 resource
 * actions with their addresses.
 */
function summarizeTerraformPlan(stdout: string): string | null {
  if (stdout.length < 200) return null;
  const lines = stdout.split("\n");
  const planLine = lines.find((l) => /^Plan:\s+\d+\s+to add/.test(l.trim()));
  if (!planLine) return null;

  const actions: string[] = [];
  for (const line of lines) {
    // Match "  # module.foo.aws_s3_bucket.bar will be created"
    const m = line.match(/^\s*#\s+(\S+)\s+will be (created|updated|destroyed|read|replaced)/);
    if (m && actions.length < 10) actions.push(`  ${m[2]}: ${m[1]}`);
  }

  const out: string[] = [planLine.trim()];
  if (actions.length > 0) {
    out.push("actions (up to 10):");
    out.push(...actions);
  }
  out.push(`· ${lines.length} lines total`);
  const summary = out.join("\n");
  return summary.length < stdout.length ? summary : null;
}

/**
 * `kubectl logs` summarizer — long log streams. Returns head 50 + tail 30 +
 * a "first N error lines" extraction. Only triggers above 80 lines.
 */
function summarizeKubectlLogs(stdout: string): string | null {
  const lines = stdout.split("\n");
  if (lines.length <= 80) return null;
  const head = lines.slice(0, 50).join("\n");
  const tail = lines.slice(-30).join("\n");
  const errorLines = lines.filter((l) => /\b(ERROR|WARN|FATAL|Exception|panic:)\b/.test(l)).slice(0, 5);
  const errorBlock = errorLines.length > 0 ? `\nfirst ${errorLines.length} error/warn lines:\n${errorLines.map((l) => `  ${l.trim()}`).join("\n")}\n` : "";
  return `${head}\n[... ${lines.length - 80} lines elided ...]${errorBlock}\n${tail}\n· ${lines.length} log lines total`;
}

/**
 * `kubectl describe` summarizer — verbose resource description. Returns
 * the top section (up to 20 lines) + the Events: section if present.
 */
function summarizeKubectlDescribe(stdout: string): string | null {
  const lines = stdout.split("\n");
  if (lines.length <= 30) return null;
  const eventsIdx = lines.findIndex((l) => /^Events:\s*$/.test(l));
  const head = lines.slice(0, 20).join("\n");
  let eventsBlock = "";
  if (eventsIdx >= 0) {
    const eventLines = lines.slice(eventsIdx).filter((l) => l.trim().length > 0);
    eventsBlock = `\n${eventLines.slice(0, 15).join("\n")}\n`;
  }
  return `${head}\n[... ${lines.length - 20} description lines elided ...]${eventsBlock}\n· ${lines.length} lines total`;
}

/**
 * `docker logs` — head 5 + tail 30 + extracted error/warn lines.
 * Container logs are notoriously large; the recent tail + error lines
 * answer "is it healthy and what's the latest?" in <1KB.
 */
function summarizeDockerLogs(stdout: string): string | null {
  const lines = stdout.split("\n");
  if (lines.length <= 40) return null;

  const head = lines.slice(0, 5);
  const tail = lines.slice(-30);

  const errorRe = /\b(ERROR|FATAL|PANIC|CRITICAL|EXCEPTION|TRACEBACK)\b/i;
  const errorLines: string[] = [];
  for (let i = 5; i < lines.length - 30 && errorLines.length < 10; i++) {
    if (errorRe.test(lines[i]!)) errorLines.push(lines[i]!);
  }

  const parts = [head.join("\n")];
  if (errorLines.length > 0) {
    parts.push(`\n[... ${errorLines.length} error/fatal lines extracted ...]`);
    parts.push(errorLines.join("\n"));
  }
  parts.push(`\n[... ${lines.length - 35} lines elided ...]`);
  parts.push(tail.join("\n"));
  parts.push(`· ${lines.length} log lines total`);
  return parts.join("\n");
}

/**
 * `docker stats --no-stream` — top 5 by CPU + top 5 by MEM, deduped.
 * Output shape (header + rows of: CONTAINER  CPU%  MEM USAGE  MEM%  NET I/O  …).
 */
function summarizeDockerStats(stdout: string): string | null {
  const lines = stdout.split("\n").filter((l) => l.trim().length > 0);
  if (lines.length < 6) return null; // header + few rows isn't worth compressing
  const header = lines[0]!;
  const rows = lines.slice(1);

  // Parse CPU% and MEM% (columns 1 and 3 typically) — tab/multi-space separated.
  type Row = { line: string; cpu: number; mem: number };
  const parsed: Row[] = rows.map((line) => {
    const fields = line.split(/\s{2,}|\t/).map((s) => s.trim());
    const cpu = parseFloat((fields[1] ?? "").replace("%", ""));
    const mem = parseFloat((fields[3] ?? "").replace("%", ""));
    return { line, cpu: isNaN(cpu) ? -1 : cpu, mem: isNaN(mem) ? -1 : mem };
  });

  const topCpu = [...parsed].sort((a, b) => b.cpu - a.cpu).slice(0, 5);
  const topMem = [...parsed].sort((a, b) => b.mem - a.mem).slice(0, 5);
  const seen = new Set<string>();
  const merged: Row[] = [];
  for (const r of [...topCpu, ...topMem]) {
    if (!seen.has(r.line)) { seen.add(r.line); merged.push(r); }
  }

  if (merged.length >= rows.length) return null; // not worth compressing
  return [
    header,
    ...merged.map((r) => r.line),
    `· ${rows.length} containers total (top by CPU/MEM shown)`,
  ].join("\n");
}

/**
 * `gh pr list` (or `gh issue list`) — count by state + show first 10.
 * GitHub CLI defaults to listing up to 30 PRs in a table; large repos can
 * return huge tables. Pivot by state then head-10.
 */
function summarizeGhPrList(stdout: string): string | null {
  const lines = stdout.split("\n").filter((l) => l.trim().length > 0);
  if (lines.length <= 12) return null;

  // gh pr list output is tab-separated: NUMBER\tTITLE\tBRANCH\tSTATE...
  // Detect the state column heuristically.
  type Row = { line: string; state: string };
  const parsed: Row[] = lines.map((line) => {
    const fields = line.split("\t");
    // The state field is one of: OPEN, CLOSED, MERGED, DRAFT (case-insensitive).
    const stateField = fields.find((f) => /^(OPEN|CLOSED|MERGED|DRAFT)$/i.test(f.trim()));
    return { line, state: (stateField ?? "OPEN").toUpperCase() };
  });

  const byState = new Map<string, number>();
  for (const r of parsed) byState.set(r.state, (byState.get(r.state) ?? 0) + 1);

  const counts = [...byState.entries()].sort((a, b) => b[1] - a[1]);
  const summary = counts.map(([s, n]) => `${s}: ${n}`).join("  ");

  return [
    `gh list — ${lines.length} rows · ${summary}`,
    ...lines.slice(0, 10),
    `[... ${lines.length - 10} rows elided ...]`,
  ].join("\n");
}

/**
 * `gh pr view` — large PR descriptions + nested comments balloon fast.
 * Strategy: keep the header block (everything before the first comment) +
 * a count of comments + the latest 3 comments.
 */
function summarizeGhPrView(stdout: string): string | null {
  const lines = stdout.split("\n");
  if (lines.length <= 60) return null;

  // The header block ends where "-- " comment dividers begin in `gh pr view`,
  // OR after the body section. Use a heuristic: first occurrence of a line
  // that is just "--" or starts with "[Comment #" / "Comment by".
  const commentMarker = /^(--+|\[Comment\b|Comment by\b|@\w+ commented\b)/;
  let headerEnd = lines.findIndex((l) => commentMarker.test(l.trim()));
  if (headerEnd === -1) headerEnd = Math.min(40, lines.length);

  const header = lines.slice(0, headerEnd);
  const commentSection = lines.slice(headerEnd);

  // Count distinct comment markers in the comment section.
  const commentCount = commentSection.filter((l) =>
    /^(--+|\[Comment\b|Comment by\b|@\w+ commented\b)/.test(l.trim()),
  ).length;

  // Keep the last 3 comment-equivalent slices (after the last 2 markers each
  // up to 10 lines).
  const tailLines = commentSection.slice(-30);

  return [
    ...header,
    `[... ${commentCount} comment${commentCount === 1 ? "" : "s"}, showing the latest ...]`,
    ...tailLines,
    `· ${lines.length} lines total`,
  ].join("\n");
}

// ---------------------------------------------------------------------------
// Helper: flag commands whose output should flow through the LLM diff
// summarizer instead of a synchronous registry entry. bash-server can use
// this to short-circuit registry matching before invoking summarizeIfLarge.
// ---------------------------------------------------------------------------

/**
 * True if `command` is a git diff-like command whose stdout should be piped
 * through `summarizeIfLarge` with `PROMPTS.diff` when it exceeds 4 KB.
 * (Pure check — no I/O; safe to call anywhere.)
 */
export function isLargeDiffCommand(command: string): boolean {
  const t = command.trim();
  return /^git\s+(diff|show)\b/.test(t);
}

/** Byte threshold at which git diff / git show output should be LLM-summarized. */
export const DIFF_LLM_THRESHOLD_BYTES = 4 * 1024;

// ---------------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------------

/**
 * Map of command key → summarizer.
 * Keys use "-" to join multi-word prefixes (e.g. "git-status", "npm-ls").
 *
 * Note: summarizePs and summarizeGitStatus need extra context (cwd / branch).
 * Their registry entries receive only stdout; callers that need the full
 * behaviour (branch lookup, cwd filtering) use tryStructuredSummary directly.
 * These entries are included so findSummarizer can report a match exists.
 */
export const BASH_SUMMARIZERS: Map<string, (stdout: string) => string | null> = new Map([
  ["git-status", (stdout) => summarizeGitStatus(stdout)],
  ["ls", summarizeLs],
  ["find", summarizeFind],
  ["ps", (stdout) => summarizePs(stdout, process.cwd())],
  ["npm-ls", summarizeNpmLs],
  ["bun-pm-ls", summarizeNpmLs],
  ["docker-ps", summarizeDockerPs],
  ["docker-compose-ps", summarizeDockerPs],
  ["docker-container-ls", summarizeDockerPs],
  ["kubectl-get", summarizeKubectlGet],
  ["npm-audit", summarizeNpmAudit],

  // v1.18 high-frequency additions (token-compression-wins):
  ["git-log", summarizeGitLog],
  // Test runners — detect by output shape; the key matches the common
  // first-word invocation so findSummarizer routes correctly.
  ["jest", summarizeTestRunner],
  ["vitest", summarizeTestRunner],
  ["pytest", summarizeTestRunner],
  ["mocha", summarizeTestRunner],
  ["bun-test", summarizeTestRunner],
  ["npm-test", summarizeTestRunner],
  ["yarn-test", summarizeTestRunner],
  ["pnpm-test", summarizeTestRunner],
  // `tsc --noEmit` — match on bare `tsc` and `npx tsc`.
  ["tsc", summarizeTsc],
  ["npx-tsc", summarizeTsc],
  ["bunx-tsc", summarizeTsc],
  // Package installs — drop per-package chatter, keep the final line.
  ["npm-install", summarizePackageInstall],
  ["npm-i", summarizePackageInstall],
  ["npm-ci", summarizePackageInstall],
  ["bun-install", summarizePackageInstall],
  ["bun-i", summarizePackageInstall],
  ["yarn-install", summarizePackageInstall],
  ["pnpm-install", summarizePackageInstall],
  ["pnpm-i", summarizePackageInstall],

  // v1.27 track-2 additions:
  // find — richer grouping by extension + head/tail (overrides old stub).
  ["find", summarizeFindExpanded],
  // grep / rg — head 30 + tail 10 + unique-file count.
  ["grep", summarizeGrepOutput],
  ["rg", summarizeGrepOutput],
  // install with error extraction (higher-specificity keys shadow the bare install key).
  ["npm-install-expanded", summarizeInstallExpanded],
  ["bun-add", summarizeInstallExpanded],
  ["yarn-add", summarizeInstallExpanded],
  ["pnpm-add", summarizeInstallExpanded],
  // CI matrix — TAP / jest / bun test pivot by status.
  ["tap", summarizeCiMatrix],
  ["prove", summarizeCiMatrix],

  // v1.28 additions — language toolchain summarizers.
  ["cargo-test", summarizeCargoTest],
  ["cargo-check", summarizeCargoCheck],
  ["cargo-build", summarizeCargoCheck],
  ["cargo-clippy", summarizeCargoCheck],
  ["go-test", summarizeGoTest],
  ["terraform-plan", summarizeTerraformPlan],
  ["tofu-plan", summarizeTerraformPlan],   // OpenTofu fork uses identical plan format
  ["kubectl-logs", summarizeKubectlLogs],
  ["k-logs", summarizeKubectlLogs],
  ["kubectl-describe", summarizeKubectlDescribe],
  ["k-describe", summarizeKubectlDescribe],

  // v1.30 additions — docker (logs/stats) and gh (pr list/view).
  ["docker-logs", summarizeDockerLogs],
  ["docker-stats", summarizeDockerStats],
  ["gh-pr-list", summarizeGhPrList],
  ["gh-issue-list", summarizeGhPrList],
  ["gh-pr-view", summarizeGhPrView],
  ["gh-issue-view", summarizeGhPrView],
]);

// ---------------------------------------------------------------------------
// Helper
// ---------------------------------------------------------------------------

/**
 * Parse a raw command string and return the matching summarizer, or null.
 *
 * Matching order (most-specific first):
 *   1. Three-word prefix: word0-word1-word2  (e.g. "docker container ls")
 *   2. Two-word prefix:   word0-word1        (e.g. "git status", "npm audit")
 *   3. One-word prefix:   word0              (e.g. "ls", "find")
 */
export function findSummarizer(
  command: string,
): ((stdout: string) => string | null) | null {
  const words = command.trim().split(/\s+/);
  if (words.length === 0) return null;

  const w0 = words[0] ?? "";
  const w1 = words[1] ?? "";
  const w2 = words[2] ?? "";

  // Three-word key.
  if (w2) {
    const key3 = `${w0}-${w1}-${w2}`;
    const fn3 = BASH_SUMMARIZERS.get(key3);
    if (fn3) return fn3;
  }

  // Two-word key.
  if (w1) {
    const key2 = `${w0}-${w1}`;
    const fn2 = BASH_SUMMARIZERS.get(key2);
    if (fn2) return fn2;
  }

  // One-word key.
  return BASH_SUMMARIZERS.get(w0) ?? null;
}

// Re-export internals for testing.
export {
  summarizeGitStatus,
  summarizeLs,
  summarizeFind,
  summarizePs,
  summarizeNpmLs,
  summarizeDockerPs,
  summarizeKubectlGet,
  summarizeNpmAudit,
  summarizeGitLog,
  summarizeTestRunner,
  summarizeTsc,
  summarizePackageInstall,
  // v1.27 track-2 additions
  summarizeFindExpanded,
  summarizeGrepOutput,
  summarizeInstallExpanded,
  summarizeCiMatrix,
  // v1.28 additions — language toolchain summarizers
  summarizeCargoTest,
  summarizeCargoCheck,
  summarizeGoTest,
  summarizeTerraformPlan,
  summarizeKubectlLogs,
  summarizeKubectlDescribe,
  // v1.30 additions — docker (logs/stats) + gh (pr list/view)
  summarizeDockerLogs,
  summarizeDockerStats,
  summarizeGhPrList,
  summarizeGhPrView,
};
