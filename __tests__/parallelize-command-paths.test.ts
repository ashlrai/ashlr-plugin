import { expect, test } from "bun:test";
import { readFileSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

const root = join(import.meta.dir, "..");

test("parallelize TODO example references existing hook files", () => {
  const command = readFileSync(join(root, "commands/ashlr-parallelize.md"), "utf8");
  const example = command.match(/^\/ashlr-parallelize "find all TODO comments and summarize them" (.+)$/m);
  expect(example).not.toBeNull();

  const paths = example![1].split(/\s+/);
  expect(paths).toEqual(["hooks/pretooluse-read.ts", "hooks/pretooluse-bash.ts"]);
  for (const path of paths) {
    expect(statSync(join(root, path)).isFile()).toBe(true);
  }
});

test("every parallelize example references existing repository files", () => {
  const command = readFileSync(join(root, "commands/ashlr-parallelize.md"), "utf8");
  const section = command.split("## Examples\n")[1]?.split("\n## ")[0];
  const block = section?.match(/^```(?:text)?\n([\s\S]*?)\n```$/m)?.[1];
  expect(block?.trim(), "Missing parallelize Examples block").toBeTruthy();

  for (const line of block!.trim().split("\n")) {
    const invocation = line.match(/^\/ashlr-parallelize\s+(?:--code\s+)?"[^"]+"\s+(.+)$/);
    expect(invocation, `Malformed example: ${line}`).not.toBeNull();

    const files = invocation![1].trim().split(/\s+/).filter((arg) => arg !== "--code");
    expect(files.length, `Missing file arguments: ${line}`).toBeGreaterThan(0);
    for (const file of files) {
      const path = resolve(root, file);
      const rel = relative(root, path);
      expect(isAbsolute(file) || isAbsolute(rel) || rel === ".." || rel.startsWith(`..${sep}`), file).toBe(false);
      expect(statSync(path, { throwIfNoEntry: false })?.isFile() ?? false, `Missing example file: ${file}`).toBe(true);
    }
  }
});
