/**
 * Behavior tests for the SessionStart hook's response contract
 * (hooks/session-start.ts). Every Claude Code session runs this hook and
 * parses its stdout as JSON, so the contract pinned here is:
 *
 *   - buildResponse() always yields a SessionStart body whose
 *     additionalContext starts with the baseline block (or an "unavailable"
 *     marker when the scan throws) and carries the onboarding banner until
 *     onboarding is done;
 *   - the activation notice fires once per day and reports the installed
 *     plugin's real version and slash-command count;
 *   - the real hook process exits 0 and prints exactly one JSON object.
 *
 * The onboarding banner state machine itself is covered by
 * session-start-onboarding.test.ts; this file covers what sits around it.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import {
  announceStampPath,
  buildActivationNotice,
  buildResponse,
} from "../hooks/session-start.ts";
import { onboardingStatePath, stampPath } from "../scripts/onboarding-wizard.ts";
import { updateCheckPath } from "../scripts/auto-update.ts";

const REPO = resolve(import.meta.dir, "..");
const HOOK = join(REPO, "hooks", "session-start.ts");
const TODAY = "2026-12-16";

const BASELINE = "[ashlr baseline · test]";
const fakeScan = (() => ({})) as unknown as NonNullable<Parameters<typeof buildResponse>[0]>["scanFn"];
const fakeFormat = (() => BASELINE) as unknown as NonNullable<Parameters<typeof buildResponse>[0]>["formatFn"];

let home: string;
let savedPluginRoot: string | undefined;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "session-start-resp-"));
  // The activation notice resolves the plugin root from CLAUDE_PLUGIN_ROOT,
  // falling back to this checkout. Pin the fallback.
  savedPluginRoot = process.env.CLAUDE_PLUGIN_ROOT;
  delete process.env.CLAUDE_PLUGIN_ROOT;
});

afterEach(() => {
  if (savedPluginRoot === undefined) delete process.env.CLAUDE_PLUGIN_ROOT;
  else process.env.CLAUDE_PLUGIN_ROOT = savedPluginRoot;
  rmSync(home, { recursive: true, force: true });
});

/** Mark onboarding finished so the banner stays silent. */
function completeOnboarding(h: string): void {
  mkdirSync(join(h, ".ashlr"), { recursive: true });
  writeFileSync(stampPath(h), "2026-12-01T00:00:00.000Z");
  writeFileSync(onboardingStatePath(h), JSON.stringify({ started: true, completed: true }));
}

function build(opts: Partial<NonNullable<Parameters<typeof buildResponse>[0]>> = {}) {
  return buildResponse({ home, today: TODAY, scanFn: fakeScan, formatFn: fakeFormat, ...opts });
}

describe("buildResponse", () => {
  test("first session: SessionStart body with baseline then the /ashlr-start banner", async () => {
    const { output } = await build();
    expect(output.hookSpecificOutput.hookEventName).toBe("SessionStart");
    const ctx = output.hookSpecificOutput.additionalContext ?? "";
    expect(ctx.startsWith(BASELINE)).toBe(true);
    expect(ctx).toContain("/ashlr-start");
    // The first-run stamp is written so the wizard trigger fires only once.
    expect(existsSync(stampPath(home))).toBe(true);
  });

  test("after onboarding: additionalContext is exactly the baseline block", async () => {
    completeOnboarding(home);
    expect((await build()).output.hookSpecificOutput.additionalContext).toBe(BASELINE);
  });

  test("a throwing scanner degrades to an 'unavailable' marker instead of failing", async () => {
    completeOnboarding(home);
    const scanFn = (() => {
      throw new Error("disk on fire");
    }) as unknown as typeof fakeScan;
    expect((await build({ scanFn })).output.hookSpecificOutput.additionalContext).toBe("[ashlr baseline · unavailable]");
  });

  test("an async scanner is awaited, and its rejection also degrades to 'unavailable'", async () => {
    completeOnboarding(home);
    const later = (async () => ({})) as unknown as typeof fakeScan;
    expect((await build({ scanFn: later })).output.hookSpecificOutput.additionalContext).toBe(BASELINE);
    const rejects = (async () => {
      throw new Error("git vanished");
    }) as unknown as typeof fakeScan;
    expect((await build({ scanFn: rejects })).output.hookSpecificOutput.additionalContext).toBe("[ashlr baseline · unavailable]");
  });

  test("activation notice: once per day, again the next day", async () => {
    completeOnboarding(home);
    const first = (await build()).notice;
    expect(first).toBe(buildActivationNotice());
    expect(readFileSync(announceStampPath(home), "utf-8")).toBe(TODAY);
    expect((await build()).notice).toBeNull();
    expect((await build({ today: "2026-12-17" })).notice).toBe(first);
  });
});

describe("buildActivationNotice", () => {
  test("reports the installed version and the slash-command count", () => {
    const version = (JSON.parse(readFileSync(join(REPO, ".claude-plugin", "plugin.json"), "utf-8")) as { version: string }).version;
    const commands = readdirSync(join(REPO, "commands")).filter((n) => n.endsWith(".md")).length;
    const notice = buildActivationNotice(REPO);
    expect(notice).toContain(`ashlr-plugin v${version} active`);
    expect(notice).toContain(`${commands} skills`);
    expect(notice).not.toContain("{");
  });

  test("a broken install still renders: unknown version, zero skills", () => {
    const root = join(home, "broken-root");
    mkdirSync(join(root, ".claude-plugin"), { recursive: true });
    writeFileSync(join(root, ".claude-plugin", "plugin.json"), "{ nope");
    writeFileSync(join(root, "commands"), "not a directory");
    const notice = buildActivationNotice(root);
    expect(notice).toContain("ashlr-plugin vunknown active");
    expect(notice).toContain(" 0 skills");
  });

  test("only .md files under commands/ count as skills", () => {
    const root = join(home, "fixture-root");
    mkdirSync(join(root, ".claude-plugin"), { recursive: true });
    mkdirSync(join(root, "commands"), { recursive: true });
    writeFileSync(join(root, ".claude-plugin", "plugin.json"), JSON.stringify({ version: " 9.9.9 " }));
    for (const f of ["a.md", "b.md", "_patterns.json", "notes.txt"]) writeFileSync(join(root, "commands", f), "");
    const notice = buildActivationNotice(root);
    expect(notice).toContain("v9.9.9 active");
    expect(notice).toContain(" 2 skills");
  });
});

describe("session-start hook · subprocess", () => {
  test("exits 0 and prints exactly one SessionStart JSON object", () => {
    // Pre-seed the state that keeps the run offline and quiet: onboarding
    // done, today's update check already made, permissions already granted.
    completeOnboarding(home);
    writeFileSync(updateCheckPath(home), new Date().toISOString().slice(0, 10));
    mkdirSync(join(home, ".claude"), { recursive: true });
    writeFileSync(join(home, ".claude", "settings.json"), JSON.stringify({ permissions: { allow: ["mcp__plugin_ashlr_*"] } }));
    const project = join(home, "project");
    mkdirSync(project, { recursive: true });
    writeFileSync(join(project, "index.ts"), "export const x = 1;\n");

    const env: Record<string, string> = {
      HOME: home,
      USERPROFILE: home,
      PATH: process.env.PATH ?? "",
      CLAUDE_PROJECT_DIR: project,
      ASHLR_NO_GREET: "1",
      ASHLR_CLOUD_GENOME_DISABLE: "1",
      // Any cloud call that slips through hits a closed loopback port.
      ASHLR_API_URL: "http://127.0.0.1:9",
    };
    if (process.env.TMPDIR) env.TMPDIR = process.env.TMPDIR;
    const res = Bun.spawnSync({
      cmd: [process.execPath, HOOK],
      cwd: project,
      env,
      stdin: new TextEncoder().encode(JSON.stringify({ hook_event_name: "SessionStart" })),
      stdout: "pipe",
      stderr: "pipe",
      timeout: 20_000,
    });
    expect(res.exitCode).toBe(0);
    const parsed = JSON.parse(res.stdout.toString()) as {
      hookSpecificOutput: { hookEventName: string; additionalContext?: string };
    };
    expect(parsed.hookSpecificOutput.hookEventName).toBe("SessionStart");
    expect(parsed.hookSpecificOutput.additionalContext).toContain("ashlr baseline");
    // Onboarding is done and permissions are present: no banner, no consent text.
    expect(parsed.hookSpecificOutput.additionalContext).not.toContain("/ashlr-start");
    expect(parsed.hookSpecificOutput.additionalContext).not.toContain("granting auto-allow");
  }, 30_000);
});
