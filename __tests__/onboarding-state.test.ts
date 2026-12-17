/**
 * Behavior contracts for the onboarding state machine in
 * scripts/onboarding-wizard.ts: the on-disk state that decides whether the
 * SessionStart banner nags, resumes, or stays silent, plus the restart hint.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import {
  isFirstRun,
  markOnboardingCompleted,
  markOnboardingStarted,
  markOnboardingStep,
  onboardingStatePath,
  readOnboardingState,
  readPackageVersionSafe,
  restartRequiredPath,
  stampPath,
  writeOnboardingState,
  writeRestartRequired,
  writeStamp,
} from "../scripts/onboarding-wizard";

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "ashlr-onboard-state-"));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

function writeRaw(text: string) {
  mkdirSync(join(home, ".ashlr"), { recursive: true });
  writeFileSync(onboardingStatePath(home), text);
}

describe("readOnboardingState", () => {
  test("returns null when nothing has been written", () => {
    expect(readOnboardingState(home)).toBeNull();
  });

  test("returns null for corrupt, empty or non-object content", () => {
    for (const raw of ["", "{oops", "null", "42", '"s"', "[]", "[1,2]"]) {
      writeRaw(raw);
      expect(readOnboardingState(home)).toBeNull();
    }
  });

  test("round-trips a written state", () => {
    writeOnboardingState({ started: true, completed: false, lastStep: 3 }, home);
    expect(readOnboardingState(home)).toEqual({ started: true, completed: false, lastStep: 3 });
  });
});

describe("progress markers", () => {
  test("markOnboardingStarted creates a started, incomplete state", () => {
    markOnboardingStarted(home);
    expect(readOnboardingState(home)).toEqual({ started: true, completed: false });
  });

  test("markOnboardingStarted is idempotent and never rewinds progress", () => {
    markOnboardingStep(4, home);
    markOnboardingStarted(home);
    expect(readOnboardingState(home)?.lastStep).toBe(4);
  });

  test("markOnboardingStep records the last completed step and keeps it started", () => {
    markOnboardingStep(2, home);
    markOnboardingStep(5, home);
    expect(readOnboardingState(home)).toMatchObject({ started: true, completed: false, lastStep: 5 });
  });

  test("markOnboardingStep recovers from a corrupt state file", () => {
    writeRaw("{oops");
    markOnboardingStep(1, home);
    expect(readOnboardingState(home)).toMatchObject({ started: true, lastStep: 1 });
  });

  test("markOnboardingCompleted sets completed with an ISO timestamp", () => {
    markOnboardingStep(3, home);
    markOnboardingCompleted(home);
    const s = readOnboardingState(home)!;
    expect(s.started).toBe(true);
    expect(s.completed).toBe(true);
    expect(new Date(s.completedAt!).toISOString()).toBe(s.completedAt!);
  });

  test("state files end with a newline and are valid JSON", () => {
    markOnboardingStarted(home);
    const raw = readFileSync(onboardingStatePath(home), "utf-8");
    expect(raw.endsWith("\n")).toBe(true);
    expect(() => JSON.parse(raw)).not.toThrow();
  });
});

describe("install stamp", () => {
  test("first run until a stamp is written, then never again", () => {
    expect(isFirstRun(home)).toBe(true);
    writeStamp(home);
    expect(isFirstRun(home)).toBe(false);
    expect(new Date(readFileSync(stampPath(home), "utf-8")).getTime()).not.toBeNaN();
  });
});

describe("restart-required hint", () => {
  test("records an ISO time, this pid and the plugin version", () => {
    writeRestartRequired(home);
    const hint = JSON.parse(readFileSync(restartRequiredPath(home), "utf-8"));
    expect(new Date(hint.writtenAt).toISOString()).toBe(hint.writtenAt);
    expect(hint.pid).toBe(process.pid);
    expect(hint.wizardVersion).toBe(readPackageVersionSafe());
  });

  test("an unwritable HOME never throws", () => {
    const blocker = join(home, "file");
    writeFileSync(blocker, "x");
    // `.ashlr` cannot be created beneath a regular file.
    expect(() => writeRestartRequired(blocker)).not.toThrow();
    expect(() => writeOnboardingState({ started: true, completed: false }, blocker)).not.toThrow();
    expect(() => writeStamp(blocker)).not.toThrow();
    expect(existsSync(join(blocker, ".ashlr"))).toBe(false);
  });

  test("readPackageVersionSafe returns a semver-looking version for this checkout", () => {
    expect(readPackageVersionSafe()).toMatch(/^\d+\.\d+\.\d+/);
  });
});
