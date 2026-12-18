import { describe, expect, test } from "bun:test";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const sources = {
  command: "commands/ashlr-parallelize.md",
  site: "site/content/docs/skills/parallelize.mdx",
} as const;

const TODO_TASK = "find all TODO comments and summarize them";
const EXPECTED_HOOKS = ["hooks/pretooluse-read.ts", "hooks/pretooluse-bash.ts"];

const read = (path: string) => readFileSync(join(root, path), "utf8");

/**
 * Offline parser for the TODO-comment example inside the `## Examples` fenced block.
 * Acceptance: both docs must advertise the same /ashlr-parallelize invocation and
 * the same two hook file paths.
 */
function todoCommentExample(doc: string) {
  const section = doc.split("## Examples\n")[1]?.split(/\n## /)[0] ?? "";
  const line = section
    .match(/```\n([\s\S]*?)\n```/)?.[1]
    .split("\n")
    .find((candidate) => candidate.includes(`"${TODO_TASK}"`));
  const match = line?.match(/^\/ashlr-parallelize "([^"]+)" (.+)$/);
  if (!match) throw new Error("missing TODO-comment /ashlr-parallelize example");
  return { line: match[0], task: match[1], files: match[2].split(/\s+/) };
}

describe("parallelize TODO-comment offline consistency", () => {
  test("command and site docs advertise the identical TODO-comment command", () => {
    const command = todoCommentExample(read(sources.command));
    const site = todoCommentExample(read(sources.site));

    expect(command.task).toBe(TODO_TASK);
    expect(site.task).toBe(TODO_TASK);
    expect(site.line).toBe(command.line);
  });

  test("both TODO-comment examples point at the same hook paths", () => {
    const command = todoCommentExample(read(sources.command));
    const site = todoCommentExample(read(sources.site));

    expect(command.files).toEqual(EXPECTED_HOOKS);
    expect(site.files).toEqual(EXPECTED_HOOKS);
    expect(site.files).toEqual(command.files);

    for (const file of command.files) {
      expect(statSync(join(root, file)).isFile()).toBe(true);
    }
  });
});
