/**
 * Behaviour contracts for the ashlr__pr / ashlr__issue renderers and the
 * GitHub write tools, called in-process against a fake `gh` on PATH.
 *
 * github-server.test.ts drives the same tools over JSON-RPC in a child
 * process; these cases pin the parts of the rendered output a reviewer agent
 * acts on (the review badge, the checks line, comment truncation) and the
 * argument guards that run before any `gh` call.
 *
 * POSIX only: the fake gh is a `#!/bin/sh` script.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";

import {
  ashlrIssue,
  ashlrIssueClose,
  ashlrPr,
  ashlrPrApprove,
  ashlrPrComment,
} from "../servers/github-server";

const describePosix = process.platform === "win32" ? describe.skip : describe;

let work = "";
let fixtures = "";
let callLog = "";
const saved = { PATH: process.env.PATH, HOME: process.env.HOME, CONFIRM: process.env.ASHLR_REQUIRE_GH_CONFIRM };

/** Every argv the fake gh saw, one array per call. */
async function ghCalls(): Promise<string[][]> {
  const raw = await readFile(callLog, "utf-8");
  return raw
    .split("\n")
    .filter(Boolean)
    .map((line) => line.split("\u0000").filter(Boolean));
}

async function servePr(pr: Record<string, unknown>): Promise<void> {
  await writeFile(join(fixtures, "pr.json"), JSON.stringify({ ...basePr(), ...pr }));
}

function basePr(): Record<string, unknown> {
  return {
    number: 9,
    title: "Contract fixture",
    state: "OPEN",
    author: { login: "alice" },
    createdAt: "2026-12-01T00:00:00Z",
    updatedAt: "2026-12-02T00:00:00Z",
    reviewDecision: "",
    reviews: [],
    comments: [],
    statusCheckRollup: [],
  };
}

/** The review badge is the third field of the header line. */
async function badge(pr: Record<string, unknown>): Promise<string> {
  await servePr(pr);
  const out = await ashlrPr({ number: 9, repo: "acme/widgets" });
  return out.split("\n")[0]!.split(" · ")[2]!;
}

async function checksLine(rollup: unknown[]): Promise<string> {
  await servePr({ statusCheckRollup: rollup });
  const out = await ashlrPr({ number: 9, repo: "acme/widgets" });
  return out.split("\n").find((l) => l.startsWith("checks:"))!;
}

beforeAll(async () => {
  work = await mkdtemp(join(tmpdir(), "ashlr-gh-contract-"));
  fixtures = join(work, "fixtures");
  callLog = join(work, "gh-calls.log");
  const bin = join(work, "bin");
  await mkdir(fixtures, { recursive: true });
  await mkdir(bin, { recursive: true });
  await mkdir(join(work, "home"), { recursive: true });
  // argv is logged NUL-separated, one call per line.
  await writeFile(
    join(bin, "gh"),
    `#!/bin/sh
{ for a in "$@"; do printf '%s\\0' "$a"; done; printf '\\n'; } >> "${callLog}"
case "$1 $2" in
  "pr view")
    case "$3" in
      --*) echo '{"number":31,"author":{"login":"alice"}}' ;;
      *) cat "${fixtures}/pr.json" ;;
    esac ;;
  "issue view") cat "${fixtures}/issue.json" ;;
  "api user") echo "viewer" ;;
  "pr comment") echo "https://github.com/acme/widgets/pull/$3#issuecomment-1" ;;
  "pr review") echo "Approved pull request #$3" ;;
  "issue close") echo "Closed issue #$3" ;;
  *) echo "fake gh: unhandled: $*" >&2; exit 2 ;;
esac
`,
  );
  await chmod(join(bin, "gh"), 0o755);
  process.env.PATH = `${bin}:/usr/bin:/bin`;
  process.env.HOME = join(work, "home");
  delete process.env.ASHLR_REQUIRE_GH_CONFIRM;
});

afterAll(async () => {
  process.env.PATH = saved.PATH;
  if (saved.HOME === undefined) delete process.env.HOME;
  else process.env.HOME = saved.HOME;
  if (saved.CONFIRM === undefined) delete process.env.ASHLR_REQUIRE_GH_CONFIRM;
  else process.env.ASHLR_REQUIRE_GH_CONFIRM = saved.CONFIRM;
  await rm(work, { recursive: true, force: true });
});

beforeEach(async () => {
  await writeFile(callLog, "");
});

describePosix("ashlr__pr review badge", () => {
  test("GitHub's reviewDecision wins over the review list", async () => {
    expect(
      await badge({
        reviewDecision: "APPROVED",
        reviews: [{ author: { login: "bob" }, state: "CHANGES_REQUESTED" }],
      }),
    ).toBe("APPROVED");
  });

  test("without reviewDecision, a reviewer who requested changes and then approved counts as approved", async () => {
    expect(
      await badge({
        reviews: [
          { author: { login: "bob" }, state: "CHANGES_REQUESTED", submittedAt: "2026-12-01T01:00:00Z" },
          { author: { login: "bob" }, state: "APPROVED", submittedAt: "2026-12-01T02:00:00Z" },
        ],
      }),
    ).toBe("APPROVED");
  });

  test("a later comment does not clear a reviewer's requested changes", async () => {
    expect(
      await badge({
        reviews: [
          { author: { login: "bob" }, state: "CHANGES_REQUESTED" },
          { author: { login: "bob" }, state: "COMMENTED" },
        ],
      }),
    ).toBe("CHANGES_REQUESTED");
  });

  test("one reviewer's outstanding changes outrank another's approval", async () => {
    expect(
      await badge({
        reviews: [
          { author: { login: "bob" }, state: "APPROVED" },
          { author: { login: "carol" }, state: "CHANGES_REQUESTED" },
        ],
      }),
    ).toBe("CHANGES_REQUESTED");
  });

  test("a dismissed review no longer blocks", async () => {
    expect(
      await badge({
        reviews: [
          { author: { login: "carol" }, state: "CHANGES_REQUESTED" },
          { author: { login: "carol" }, state: "DISMISSED" },
          { author: { login: "bob" }, state: "COMMENTED" },
        ],
      }),
    ).toBe("COMMENTED");
  });

  test("no reviews at all reads as review required", async () => {
    expect(await badge({ reviews: [] })).toBe("REVIEW_REQUIRED");
  });
});

describePosix("ashlr__pr checks line", () => {
  test("no checks", async () => {
    expect(await checksLine([])).toBe("checks: (none)");
  });

  test("check runs and legacy status contexts are counted together", async () => {
    expect(
      await checksLine([
        { name: "unit", status: "COMPLETED", conclusion: "SUCCESS" },
        { name: "docs", status: "COMPLETED", conclusion: "SKIPPED" },
        { name: "ci/legacy", state: "SUCCESS" },
        { name: "e2e", status: "IN_PROGRESS", conclusion: "" },
        { name: "deploy", state: "PENDING" },
      ]),
    ).toBe("checks: ✓ 3 pass · ⋯ 2 pending");
  });

  test("every failing conclusion counts as a failure, and only the first three are named", async () => {
    expect(
      await checksLine([
        { name: "a", conclusion: "FAILURE" },
        { name: "b", conclusion: "TIMED_OUT" },
        { name: "c", conclusion: "CANCELLED" },
        { name: "d", conclusion: "STARTUP_FAILURE" },
        { name: "e", state: "ERROR" },
        { name: "f", conclusion: "SUCCESS" },
      ]),
    ).toBe("checks: ✓ 1 pass · ✗ 5 fail (a, b, c…)");
  });
});

describePosix("ashlr__pr comments", () => {
  const many = Array.from({ length: 12 }, (_, i) => ({
    author: { login: `u${i}` },
    body: `note ${i}`,
    path: "src/x.ts",
    line: i + 1,
  }));

  test("summary lists ten unresolved comments and says how many more", async () => {
    await servePr({ comments: [...many, { author: { login: "z" }, body: "done", isResolved: true }] });
    const out = await ashlrPr({ number: 9, repo: "acme/widgets" });
    expect(out).toContain("unresolved comments (12):");
    expect(out).toContain('  · u0 · src/x.ts:1 · "note 0"');
    expect(out).not.toContain("note 10");
    expect(out).toContain('(+2 more — pass mode:"thread" to see all)');
    expect(out).not.toContain('"done"');
  });

  test("thread mode lists every unresolved comment and omits the body", async () => {
    await servePr({ body: "BODY-MARKER body text", comments: many });
    const out = await ashlrPr({ number: 9, repo: "acme/widgets", mode: "thread" });
    expect(out).toContain("comments (12):");
    expect(out).toContain('"note 11"');
    expect(out).not.toContain("more —");
    expect(out).not.toContain("BODY-MARKER");
  });
});

describePosix("ashlr__issue", () => {
  test("summary caps the comment list at ten", async () => {
    await writeFile(
      join(fixtures, "issue.json"),
      JSON.stringify({
        number: 4,
        title: "Crash",
        state: "OPEN",
        author: { login: "zed" },
        labels: [{ name: "bug" }],
        body: "short body",
        comments: Array.from({ length: 11 }, (_, i) => ({ author: { login: `c${i}` }, body: `hi ${i}` })),
      }),
    );
    const out = await ashlrIssue({ number: 4, repo: "acme/widgets" });
    expect(out.split("\n").slice(0, 2)).toEqual(["Issue #4 · OPEN · by zed · ? → ?", "title: Crash"]);
    expect(out).toContain("labels: bug");
    expect(out).toContain("body:\nshort body");
    expect(out).toContain('  · c9 · "hi 9"');
    expect(out).not.toContain("hi 10");
    expect(out).toContain("(+1 more");
  });
});

describePosix("GitHub tools refuse bad arguments before calling gh", () => {
  test("a repo that is not owner/name never reaches gh", async () => {
    await expect(ashlrPr({ number: 1, repo: "--config=/tmp/x" })).rejects.toThrow(/not in owner\/name form/);
    await expect(ashlrIssue({ number: 1, repo: "https://github.com/a/b" })).rejects.toThrow(/owner\/name/);
    expect(await ghCalls()).toEqual([]);
  });

  test("an unknown mode is refused", async () => {
    await expect(ashlrIssue({ number: 1, repo: "acme/widgets", mode: "full" })).rejects.toThrow(/invalid mode 'full'/);
    expect(await ghCalls()).toEqual([]);
  });

  test("ASHLR_REQUIRE_GH_CONFIRM=1 blocks writes that lack confirm:true", async () => {
    process.env.ASHLR_REQUIRE_GH_CONFIRM = "1";
    try {
      await expect(ashlrPrComment({ pr: 3, body: "hi", repo: "acme/widgets" })).rejects.toThrow(/confirm: true/);
      await expect(ashlrIssueClose({ issue: 3, repo: "acme/widgets", confirm: false })).rejects.toThrow(/confirm: true/);
      expect(await ghCalls()).toEqual([]);
    } finally {
      delete process.env.ASHLR_REQUIRE_GH_CONFIRM;
    }
  });
});

describePosix("GitHub write tools", () => {
  test("pr_comment accepts the PR number as a numeric string, like ashlr__pr does", async () => {
    const out = await ashlrPrComment({ pr: "31", body: "looks good", repo: "acme/widgets" });
    expect(out).toBe("commented on PR #31 (acme/widgets) · https://github.com/acme/widgets/pull/31#issuecomment-1");
    expect(await ghCalls()).toEqual([["pr", "comment", "31", "--body", "looks good", "--repo", "acme/widgets"]]);
  });

  test('pr:"current" resolves the checked-out branch\'s PR first', async () => {
    await ashlrPrComment({ pr: "current", body: "ping", repo: "acme/widgets" });
    const calls = await ghCalls();
    expect(calls[0]).toEqual(["pr", "view", "--repo", "acme/widgets", "--json", "number,author"]);
    expect(calls[1]!.slice(0, 3)).toEqual(["pr", "comment", "31"]);
  });

  test("pr numbers that are not positive integers are refused", async () => {
    await expect(ashlrPrComment({ pr: "1.5", body: "x", repo: "acme/widgets" })).rejects.toThrow(/positive integer/);
    await expect(ashlrPrApprove({ pr: 0, repo: "acme/widgets" })).rejects.toThrow(/positive integer/);
    // Number(true) is 1: a boolean must not quietly target PR #1.
    await expect(ashlrPrComment({ pr: true as never, body: "x", repo: "acme/widgets" })).rejects.toThrow(/positive integer/);
    await expect(ashlrPr({ number: true as never, repo: "acme/widgets" })).rejects.toThrow(/positive integer/);
    await expect(ashlrIssueClose({ issue: " " as never, repo: "acme/widgets" })).rejects.toThrow(/positive integer/);
    expect(await ghCalls()).toEqual([]);
  });

  test("pr_approve with a blank body sends no --body and quotes nothing", async () => {
    const out = await ashlrPrApprove({ pr: 31, body: "   ", repo: "acme/widgets" });
    expect(out).toBe("approved PR #31 (acme/widgets)");
    const review = (await ghCalls()).find((c) => c[1] === "review")!;
    expect(review).toEqual(["pr", "review", "31", "--approve", "--repo", "acme/widgets"]);
  });

  test("issue_close with blank comment and reason sends neither and echoes neither", async () => {
    const out = await ashlrIssueClose({ issue: 8, comment: " ", reason: " ", repo: "acme/widgets" });
    expect(out).toBe("closed issue #8 (acme/widgets)");
    expect(await ghCalls()).toEqual([["issue", "close", "8", "--repo", "acme/widgets"]]);
  });

  test("issue_close echoes the reason and a one-line comment", async () => {
    const out = await ashlrIssueClose({ issue: 8, comment: "fixed\nin #9", reason: "completed", repo: "acme/widgets" });
    expect(out).toBe('closed issue #8 (acme/widgets) · completed · "fixed in #9"');
  });
});
