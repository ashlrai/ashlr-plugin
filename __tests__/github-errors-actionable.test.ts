/**
 * GitHub tool errors (ashlr__pr, ashlr__issue and the four write ops) say what
 * happened, why, and the exact command or argument that fixes it. They are
 * caller errors, not crashes, and never carry a stack. Rendered here the way
 * the MCP dispatch shows them (`describeToolFailure`).
 * `github-server.test.ts` covers the same tools end to end over stdio.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { describeToolFailure } from "../servers/_tool-base";
import {
  ashlrIssue,
  ashlrIssueClose,
  ashlrIssueCreate,
  ashlrPr,
  ashlrPrApprove,
  ashlrPrComment,
  ghFailure,
} from "../servers/github-server";

const STACK_FRAME = /\n\s+at .*:\d+:\d+\)?/;

/** The text a host sees for a failure, checked for the what/why/fix shape. */
function shown(tool: string, err: unknown): string {
  const { text, expected } = describeToolFailure(tool, err);
  expect(expected).toBe(true);
  expect(text).toStartWith(`${tool}: `);
  expect(text).toContain("\n  why: ");
  expect(text).toContain("\n  fix: ");
  expect(text).not.toContain("handler crashed");
  expect(text).not.toMatch(STACK_FRAME);
  return text;
}

async function rejected(tool: string, call: Promise<unknown>): Promise<string> {
  try {
    await call;
  } catch (err) {
    return shown(tool, err);
  }
  throw new Error("expected the call to fail");
}

const VIEW = ["pr", "view", "142", "--repo", "acme/widgets", "--json", "number"];

describe("gh failures", () => {
  test("not signed in names gh auth login", () => {
    const text = shown("ashlr__pr", ghFailure(VIEW, {
      status: 4,
      stderr: "To get started with GitHub CLI, please run:  gh auth login",
    }));
    expect(text).toStartWith("ashlr__pr: gh is not signed in to GitHub\n");
    expect(text).toContain("fix: run `gh auth login`");
    expect(text).toContain("gh auth status");
  });

  test("an expired token (HTTP 401) is the same sign-in fix", () => {
    const text = shown("ashlr__pr", ghFailure(VIEW, { status: 1, stderr: "HTTP 401: Bad credentials" }));
    expect(text).toContain("gh is not signed in to GitHub");
  });

  test("a missing PR lists what exists in that repo", () => {
    const text = shown("ashlr__pr", ghFailure(VIEW, {
      status: 1,
      stderr: "GraphQL: Could not resolve to a PullRequest with the number of 142. (repository.pullRequest)",
    }));
    expect(text).toStartWith("ashlr__pr: gh pr view found nothing: GraphQL: Could not resolve to a PullRequest");
    expect(text).toContain("fix: list what exists with: gh pr list --repo acme/widgets");
  });

  test("a missing issue lists issues, not PRs", () => {
    const text = shown("ashlr__issue", ghFailure(
      ["issue", "view", "9", "--repo", "acme/widgets"],
      { status: 1, stderr: "GraphQL: Could not resolve to an Issue with the number of 9." },
    ));
    expect(text).toContain("gh issue list --repo acme/widgets");
  });

  test("no PR for the current branch is a not-found, with the list command", () => {
    const text = shown("ashlr__pr_comment", ghFailure(
      ["pr", "view", "--repo", "acme/widgets", "--json", "number,author"],
      { status: 1, stderr: 'no pull requests found for branch "feature/x"' },
    ));
    expect(text).toContain("gh pr view found nothing");
    expect(text).toContain("gh pr list --repo acme/widgets");
  });

  test("a timeout says so instead of `exit null`", () => {
    const text = shown("ashlr__pr", ghFailure(VIEW, { status: null, stderr: "" }));
    expect(text).toStartWith("ashlr__pr: gh pr view timed out after 15s\n");
    expect(text).not.toContain("null");
    expect(text).toContain("fix: check the connection with: gh api user");
  });

  test("a timeout as Bun reports it (ETIMEDOUT) reads the same", () => {
    const error = Object.assign(new Error("spawnSync gh ETIMEDOUT"), { code: "ETIMEDOUT" });
    expect(shown("ashlr__pr", ghFailure(VIEW, { status: null, error }))).toContain("timed out after 15s");
  });

  test("a gh that vanished between lookup and launch is the install fix, not `exit undefined`", () => {
    const error = Object.assign(new Error('Executable not found in $PATH: "gh"'), { code: "ENOENT" });
    const text = shown("ashlr__pr", ghFailure(VIEW, { status: undefined, error }));
    expect(text).toStartWith("ashlr__pr: gh CLI not found on PATH\n");
    expect(text).not.toContain("undefined");
  });

  test("a gh the system will not run names the code and the check", () => {
    const error = Object.assign(new Error("spawnSync gh EACCES"), { code: "EACCES" });
    const text = shown("ashlr__pr", ghFailure(VIEW, { status: undefined, error }));
    expect(text).toStartWith("ashlr__pr: could not start gh (EACCES)\n");
    expect(text).toContain("gh --version");
  });

  test("a rate limit names the reset command", () => {
    const text = shown("ashlr__pr", ghFailure(VIEW, {
      status: 1,
      stderr: "HTTP 403: API rate limit exceeded for user ID 1.",
    }));
    expect(text).toStartWith("ashlr__pr: GitHub rate limit reached\n");
    expect(text).toContain("gh api rate_limit");
  });

  test("a permission refusal names the scope refresh", () => {
    const text = shown("ashlr__pr_approve", ghFailure(
      ["pr", "review", "142", "--approve", "--repo", "acme/widgets"],
      { status: 1, stderr: "GraphQL: Resource not accessible by personal access token (addPullRequestReview)" },
    ));
    expect(text).toStartWith("ashlr__pr_approve: gh pr review was refused: ");
    expect(text).toContain("gh auth refresh -s repo");
  });

  test("anything else keeps gh's first line only", () => {
    const text = shown("ashlr__pr", ghFailure(VIEW, { status: 1, stderr: "something odd\nsecond line with detail" }));
    expect(text).toStartWith("ashlr__pr: gh pr view failed: something odd\n");
    expect(text).not.toContain("second line");
    expect(text).toContain("fix: run `gh auth status`");
  });

  test("an empty stderr falls back to the exit code", () => {
    const text = shown("ashlr__pr", ghFailure(VIEW, { status: 2, stderr: "" }));
    expect(text).toContain("gh pr view failed: exit 2");
  });
});

describe("argument errors (rejected before gh runs)", () => {
  // A PATH holding only an empty directory proves none of these reach gh: a gh
  // call would fail with "gh CLI not found" instead of the argument message.
  // It must not be "": on Linux an empty PATH makes the spawn fall back to the
  // default search path (/usr/bin), where CI runners ship a real gh.
  let emptyBin: string;
  let savedPath: string | undefined;
  let savedConfirm: string | undefined;
  beforeEach(() => {
    savedPath = process.env.PATH;
    savedConfirm = process.env.ASHLR_REQUIRE_GH_CONFIRM;
    emptyBin = mkdtempSync(join(tmpdir(), "ashlr-nogh-"));
    process.env.PATH = emptyBin;
    delete process.env.ASHLR_REQUIRE_GH_CONFIRM;
  });
  afterEach(() => {
    process.env.PATH = savedPath;
    rmSync(emptyBin, { recursive: true, force: true });
    if (savedConfirm === undefined) delete process.env.ASHLR_REQUIRE_GH_CONFIRM;
    else process.env.ASHLR_REQUIRE_GH_CONFIRM = savedConfirm;
  });

  test("a bad PR number shows the value and how to list PRs", async () => {
    const text = await rejected("ashlr__pr", ashlrPr({ number: -3, repo: "acme/widgets" }));
    expect(text).toStartWith("ashlr__pr: `number` must be a positive integer (got -3)\n");
    expect(text).toContain("gh pr list");
  });

  test("a fractional or missing issue number is refused the same way", async () => {
    const frac = await rejected("ashlr__issue", ashlrIssue({ number: 1.5, repo: "acme/widgets" }));
    expect(frac).toContain("(got 1.5)");
    expect(frac).toContain("gh issue list");
    const missing = await rejected(
      "ashlr__issue",
      ashlrIssue({ repo: "acme/widgets" } as unknown as { number: number }),
    );
    expect(missing).toContain("`number` must be a positive integer");
  });

  test("an unknown mode lists the modes that tool accepts", async () => {
    const pr = await rejected("ashlr__pr", ashlrPr({ number: 1, repo: "acme/widgets", mode: "verbose" }));
    expect(pr).toStartWith("ashlr__pr: invalid mode 'verbose'\n");
    expect(pr).toContain('fix: pass mode: "summary" or "full" or "thread"');
    const issue = await rejected("ashlr__issue", ashlrIssue({ number: 1, repo: "acme/widgets", mode: "full" }));
    expect(issue).toContain('fix: pass mode: "summary" or "thread"');
  });

  test("a repo that is not owner/name is refused with the right form", async () => {
    const text = await rejected("ashlr__pr", ashlrPr({ number: 1, repo: "https://github.com/acme/widgets" }));
    expect(text).toStartWith("ashlr__pr: repo 'https://github.com/acme/widgets' is not in owner/name form\n");
    expect(text).toContain('fix: pass repo: "owner/name"');
  });

  test("an empty comment body or issue title names the field", async () => {
    const body = await rejected("ashlr__pr_comment", ashlrPrComment({ pr: 1, body: " ", repo: "acme/widgets" }));
    expect(body).toStartWith("ashlr__pr_comment: `body` is required\n");
    expect(body).toContain('{"body": "..."}');
    const title = await rejected(
      "ashlr__issue_create",
      ashlrIssueCreate({ title: "", body: "b", repo: "acme/widgets" }),
    );
    expect(title).toStartWith("ashlr__issue_create: `title` is required\n");
  });

  test("a pr that is neither a number nor \"current\" shows both forms", async () => {
    const text = await rejected("ashlr__pr_comment", ashlrPrComment({ pr: "latest", body: "hi", repo: "acme/widgets" }));
    expect(text).toStartWith('ashlr__pr_comment: `pr` must be a positive integer or "current" (got "latest")\n');
    expect(text).toContain('{"pr": "current"}');
  });

  test("an unknown close reason lists the two GitHub accepts", async () => {
    const text = await rejected(
      "ashlr__issue_close",
      ashlrIssueClose({ issue: 7, reason: "wontfix", repo: "acme/widgets" }),
    );
    expect(text).toStartWith("ashlr__issue_close: invalid reason 'wontfix'\n");
    expect(text).toContain('fix: pass reason: "completed" or "not_planned"');
  });

  test("the confirm guard says which env var set it and how to proceed", async () => {
    process.env.ASHLR_REQUIRE_GH_CONFIRM = "1";
    const text = await rejected("ashlr__pr_approve", ashlrPrApprove({ pr: 1, repo: "acme/widgets" }));
    expect(text).toStartWith("ashlr__pr_approve: write refused without confirm: true\n");
    expect(text).toContain("why: ASHLR_REQUIRE_GH_CONFIRM=1 is set");
    expect(text).toContain("call again with confirm: true");
  });

  test("with valid arguments and no gh, the install commands are shown", async () => {
    const text = await rejected("ashlr__pr", ashlrPr({ number: 1, repo: "acme/widgets" }));
    expect(text).toStartWith("ashlr__pr: gh CLI not found on PATH\n");
    expect(text).toContain("brew install gh");
    expect(text).toContain("winget install GitHub.cli");
    expect(text).toContain("gh auth login");
  });
});
