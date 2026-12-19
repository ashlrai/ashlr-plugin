/**
 * Behavior contracts for hooks/session-start.ts: the once-a-day activation
 * notice, the onboarding banner state machine, and buildResponse's promise
 * to always hand back valid SessionStart output.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import {
  ACTIVATION_NOTICE_TEMPLATE,
  announceStampPath,
  buildActivationNotice,
  buildOnboardingBanner,
  buildResponse,
  getOnboardingBannerState,
  maybeActivationNotice,
  maybeWizardTrigger,
  readPluginVersion,
  readToolCount,
} from "../hooks/session-start";
import { markOnboardingCompleted, markOnboardingStep, writeStamp } from "../scripts/onboarding-wizard";

let tmp: string;
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "ashlr-session-start-"));
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

function fakePlugin(version: unknown, commands: string[]) {
  const root = join(tmp, "plugin");
  mkdirSync(join(root, ".claude-plugin"), { recursive: true });
  writeFileSync(join(root, ".claude-plugin", "plugin.json"), JSON.stringify({ version }));
  mkdirSync(join(root, "commands"), { recursive: true });
  for (const c of commands) writeFileSync(join(root, "commands", c), "# c\n");
  return root;
}

describe("readPluginVersion / readToolCount", () => {
  test("reads the trimmed version from .claude-plugin/plugin.json", () => {
    expect(readPluginVersion(fakePlugin(" 1.2.3 ", []))).toBe("1.2.3");
  });

  test("falls back to 'unknown' for a missing, corrupt or non-string version", () => {
    expect(readPluginVersion(join(tmp, "nope"))).toBe("unknown");
    expect(readPluginVersion(fakePlugin(12, []))).toBe("unknown");
    expect(readPluginVersion(fakePlugin("  ", []))).toBe("unknown");
    const bad = join(tmp, "bad");
    mkdirSync(join(bad, ".claude-plugin"), { recursive: true });
    writeFileSync(join(bad, ".claude-plugin", "plugin.json"), "{oops");
    expect(readPluginVersion(bad)).toBe("unknown");
  });

  test("counts only .md files in commands/", () => {
    expect(readToolCount(fakePlugin("1", ["a.md", "b.md", "notes.txt", "c.md.bak"]))).toBe(2);
  });

  test("a missing commands dir or a file in its place counts as zero", () => {
    expect(readToolCount(join(tmp, "nope"))).toBe(0);
    const root = join(tmp, "p2");
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, "commands"), "not a dir");
    expect(readToolCount(root)).toBe(0);
  });

  test("the real checkout reports a real version and at least one command", () => {
    const root = join(import.meta.dir, "..");
    expect(readPluginVersion(root)).toMatch(/^\d+\.\d+\.\d+/);
    expect(readToolCount(root)).toBeGreaterThan(0);
  });
});

describe("buildActivationNotice", () => {
  test("fills in version and skill count and leaves no placeholders", () => {
    const notice = buildActivationNotice(fakePlugin("9.8.7", ["a.md", "b.md", "c.md"]));
    expect(notice).toContain("v9.8.7 active");
    expect(notice).toContain("3 skills");
    expect(notice).not.toContain("{");
    expect(ACTIVATION_NOTICE_TEMPLATE).toContain("{version}");
  });
});

describe("maybeActivationNotice", () => {
  test("fires once per day: shown, then suppressed, then shown again next day", () => {
    expect(maybeActivationNotice(tmp, "2026-12-16")).toContain("active");
    expect(readFileSync(announceStampPath(tmp), "utf-8")).toBe("2026-12-16");
    expect(maybeActivationNotice(tmp, "2026-12-16")).toBeNull();
    expect(maybeActivationNotice(tmp, "2026-12-17")).toContain("active");
  });

  test("an unwritable home still shows the notice and never throws", () => {
    const blocker = join(tmp, "file");
    writeFileSync(blocker, "x");
    expect(maybeActivationNotice(blocker, "2026-12-16")).toContain("active");
  });
});

describe("onboarding banner state machine", () => {
  test("no stamp means first run, with the /ashlr-start call to action", () => {
    expect(getOnboardingBannerState(tmp)).toBe("first");
    expect(buildOnboardingBanner(tmp)).toContain("/ashlr-start");
  });

  test("a stamp without onboarding.json is still treated as first", () => {
    writeStamp(tmp);
    expect(getOnboardingBannerState(tmp)).toBe("first");
  });

  test("a started wizard reports in-progress and names the last step", () => {
    writeStamp(tmp);
    markOnboardingStep(4, tmp);
    expect(getOnboardingBannerState(tmp)).toBe("in-progress");
    expect(buildOnboardingBanner(tmp)).toContain("after step 4");
  });

  test("a completed wizard is silent", () => {
    writeStamp(tmp);
    markOnboardingCompleted(tmp);
    expect(getOnboardingBannerState(tmp)).toBe("done");
    expect(buildOnboardingBanner(tmp)).toBeNull();
  });

  test("maybeWizardTrigger fires on the first session only", () => {
    expect(maybeWizardTrigger(tmp)).toContain("/ashlr-start");
    expect(maybeWizardTrigger(tmp)).toBeNull();
  });
});

describe("buildResponse", () => {
  test("emits SessionStart additionalContext with the baseline block", async () => {
    const { output, notice } = await buildResponse({
      home: tmp,
      today: "2026-12-16",
      scanFn: (() => ({})) as never,
      formatFn: (() => "BASELINE") as never,
    });
    expect(output.hookSpecificOutput.hookEventName).toBe("SessionStart");
    expect(output.hookSpecificOutput.additionalContext?.startsWith("BASELINE")).toBe(true);
    expect(notice).toContain("active");
  });

  test("a throwing scanner degrades to an 'unavailable' marker instead of failing", async () => {
    const { output } = await buildResponse({
      home: tmp,
      today: "2026-12-16",
      scanFn: (() => {
        throw new Error("boom");
      }) as never,
    });
    expect(output.hookSpecificOutput.additionalContext).toContain("unavailable");
  });

  test("a returning, fully onboarded user gets the bare baseline and no repeat notice", async () => {
    writeStamp(tmp);
    markOnboardingCompleted(tmp);
    const opts = {
      home: tmp,
      today: "2026-12-16",
      scanFn: (() => ({})) as never,
      formatFn: (() => "BASELINE") as never,
    };
    await buildResponse(opts);
    const second = await buildResponse(opts);
    expect(second.output.hookSpecificOutput.additionalContext).toBe("BASELINE");
    expect(second.notice).toBeNull();
  });
});
