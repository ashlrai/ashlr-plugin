/**
 * telemetry-status-contract.test.ts — what /ashlr-status --telemetry reports
 * for the genome, the grep fire-rate and the embed cache, given data files
 * in the shapes the plugin really writes.
 *
 * Two bugs this pins:
 *   - Genome sections live in subfolders (knowledge/, vision/, …). A
 *     top-level-only count reported "0 sections" for every real genome.
 *   - The PostToolUse hook logs grep calls as `mcp__plugin_ashlr_ashlr__ashlr__grep`.
 *     Matching only the bare `ashlr__grep` never counted a real call, so the
 *     fire-rate was computed from server events alone.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { readEmbedCacheStats, readGenomeStats } from "../scripts/telemetry-status";

const SCRIPT = join(import.meta.dir, "..", "scripts", "telemetry-status.ts");
const HOOK_GREP = "mcp__plugin_ashlr_ashlr__ashlr__grep";

let root: string;
let project: string;
let ashlrDir: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ashlr-telemetry-status-"));
  project = join(root, "project");
  ashlrDir = join(root, "home", ".ashlr");
  mkdirSync(project, { recursive: true });
  mkdirSync(ashlrDir, { recursive: true });
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function writeGenome(files: string[]): void {
  for (const f of files) {
    const p = join(project, ".ashlrcode", "genome", f);
    mkdirSync(join(p, ".."), { recursive: true });
    writeFileSync(p, `# ${f}\n`);
  }
}

function writeLog(records: object[], extra = ""): void {
  writeFileSync(
    join(ashlrDir, "session-log.jsonl"),
    records.map((r) => JSON.stringify(r)).join("\n") + "\n" + extra,
  );
}

const call = (tool = HOOK_GREP) => ({ event: "tool_call", tool, agent: "claude-code" });
const routed = () => ({ event: "genome_route_taken", tool: "ashlr__grep", agent: "ashlr-mcp" });

describe("genome sections", () => {
  test("counts .md sections in subfolders, the layout /ashlr-genome-init writes", () => {
    writeGenome([
      "vision/north-star.md",
      "vision/architecture.md",
      "knowledge/decisions.md",
      "milestones/current.md",
      "strategies/active.md",
    ]);
    writeFileSync(join(project, ".ashlrcode", "genome", "manifest.json"), "{}");
    writeFileSync(join(project, ".ashlrcode", "genome", "proposals.jsonl"), "");
    expect(readGenomeStats(project, ashlrDir).sections).toBe("5");
  });

  test("no genome folder points at /ashlr-genome-init", () => {
    expect(readGenomeStats(project, ashlrDir).sections).toBe("0 (no genome — run /ashlr-genome-init)");
  });
});

describe("grep fire-rate", () => {
  test("counts hook-logged grep calls under their full MCP name", () => {
    // 4 grep calls, 3 routed through the genome. Each route event lands just
    // before the hook's call record, as in a real session.
    writeLog([routed(), call(), routed(), call(), call(), routed(), call(), call("Read")]);
    expect(readGenomeStats(project, ashlrDir).fireRate).toBe("75%");
  });

  test("server events alone do not count as grep calls", () => {
    writeLog([routed(), routed(), { event: "tool_fallback", tool: "ashlr__grep" }]);
    expect(readGenomeStats(project, ashlrDir).fireRate).toBe("—");
  });

  test("only the last 50 grep calls count", () => {
    const old = Array.from({ length: 30 }, () => [routed(), call()]).flat();
    const recent = Array.from({ length: 50 }, () => call());
    writeLog([...old, ...recent]);
    expect(readGenomeStats(project, ashlrDir).fireRate).toBe("0%");
  });

  test("never reads above 100% and skips malformed lines", () => {
    writeLog([routed(), routed(), call()], "{not json\n");
    expect(readGenomeStats(project, ashlrDir).fireRate).toBe("100%");
  });

  test("no session log reads as unknown", () => {
    expect(readGenomeStats(project, ashlrDir).fireRate).toBe("—");
  });
});

describe("embed cache", () => {
  test("counts lookups and the hit rate of the last 100", () => {
    const rows = [
      ...Array.from({ length: 50 }, () => ({ hit: false })),
      ...Array.from({ length: 25 }, () => ({ hit: true })),
      ...Array.from({ length: 75 }, () => ({ hit: false })),
    ];
    writeFileSync(join(ashlrDir, "embed-calibration.jsonl"), rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
    expect(readEmbedCacheStats(ashlrDir)).toEqual({ totalEntries: 150, last100HitRate: "25%" });
  });

  test("no calibration file reads as zero entries, unknown rate", () => {
    expect(readEmbedCacheStats(ashlrDir)).toEqual({ totalEntries: 0, last100HitRate: "—" });
  });
});

describe("CLI", () => {
  test("prints the snapshot with real genome and log shapes and exits 0", () => {
    writeGenome(["knowledge/a.md", "knowledge/b.md", "vision/c.md"]);
    writeLog([routed(), call(), call()]);
    const r = Bun.spawnSync([process.execPath, "run", SCRIPT], {
      cwd: project,
      env: { HOME: join(root, "home"), PATH: process.env.PATH ?? "" },
    });
    expect(r.exitCode).toBe(0);
    const out = r.stdout.toString();
    expect(out).toStartWith("## Telemetry snapshot\n");
    expect(out).toContain("  genome:         3 sections · last-50 grep fire-rate 50%\n");
    expect(out).toContain("  embed-cache:    0 entries · —\n");
  });

  test("exits 0 with every data file missing", () => {
    const r = Bun.spawnSync([process.execPath, "run", SCRIPT], {
      cwd: project,
      env: { HOME: join(root, "home"), PATH: process.env.PATH ?? "" },
    });
    expect(r.exitCode).toBe(0);
    expect(r.stdout.toString()).toContain("genome:         0 (no genome — run /ashlr-genome-init) sections");
  });
});
