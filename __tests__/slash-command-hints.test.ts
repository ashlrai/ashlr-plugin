/**
 * Contract: every `/ashlr-<name>` or `/ashlr:ashlr-<name>` hint that product
 * code prints at a user must name a command that ships in commands/ (or a
 * skill). Users copy these strings; a dead hint ("run /ashlr-demo") sends them
 * to a command that does not exist.
 */
import { expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");
const SOURCE_DIRS = ["scripts", "servers", "hooks"];
const HINT = /(?<![\w/.:-])\/(?:ashlr:)?(ashlr-[a-z0-9][a-z0-9-]*)/g;

function sources(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "fleet-ui") continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...sources(p));
    else if (/\.(ts|mjs)$/.test(name)) out.push(p);
  }
  return out;
}

test("slash-command hints in product code resolve to shipped commands or skills", () => {
  const dead: string[] = [];
  for (const dir of SOURCE_DIRS) {
    for (const file of sources(join(ROOT, dir))) {
      const text = readFileSync(file, "utf8");
      for (const m of text.matchAll(HINT)) {
        const name = m[1]!;
        if (!existsSync(join(ROOT, "commands", `${name}.md`)) && !existsSync(join(ROOT, "skills", name))) {
          dead.push(`${file.slice(ROOT.length + 1)}: /${name}`);
        }
      }
    }
  }
  expect(dead).toEqual([]);
});
