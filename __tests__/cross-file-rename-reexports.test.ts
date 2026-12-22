/**
 * Contract for anchor-scoped cross-file rename (ashlr__edit_structural
 * operation "rename-cross-file" with anchorFile) across barrel files.
 *
 * A barrel (`export { foo } from "./a"`) is how most TS projects expose a
 * symbol. When `a.ts` renames `foo`, the barrel and every file that imports
 * `foo` through it must follow, or the rename leaves code that no longer
 * compiles. Each test writes a small project, runs the real planner + apply,
 * and checks the files on disk.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { dirname, join } from "path";

import { applyCrossFileRenameEdits, planCrossFileRename } from "../servers/_ast-refactor";

let root: string;

function write(rel: string, body: string): string {
  const abs = join(root, rel);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, body);
  return abs;
}
const read = (rel: string) => readFileSync(join(root, rel), "utf-8");

async function renameFromAnchor(anchorRel: string, oldName: string, newName: string) {
  const plan = await planCrossFileRename(root, oldName, newName, { anchorFile: join(root, anchorRel) });
  if (!plan.ok) throw new Error(`plan refused: ${plan.reason}`);
  await applyCrossFileRenameEdits(plan.fileEdits);
  return plan;
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ashlr-xfile-reexport-"));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("rename-cross-file · barrel re-exports", () => {
  test("a named re-export and its importers follow the rename", async () => {
    write("src/a.ts", "export function foo() { return 1; }\n");
    write("src/index.ts", 'export { foo } from "./a";\n');
    write("app.ts", 'import { foo } from "./src/index";\nfoo();\n');
    write("dir.ts", 'import { foo } from "./src";\nexport const y = foo();\n');

    const plan = await renameFromAnchor("src/a.ts", "foo", "bar");

    expect(read("src/a.ts")).toBe("export function bar() { return 1; }\n");
    expect(read("src/index.ts")).toBe('export { bar } from "./a";\n');
    expect(read("app.ts")).toBe('import { bar } from "./src/index";\nbar();\n');
    expect(read("dir.ts")).toBe('import { bar } from "./src";\nexport const y = bar();\n');
    expect(plan.skipped).toBe(0);
  });

  test("re-exports chain through more than one barrel", async () => {
    write("lib/core.ts", "export const foo = 1;\n");
    write("lib/index.ts", 'export { foo } from "./core";\n');
    write("public.ts", 'export { foo } from "./lib/index";\n');
    write("consumer.ts", 'import { foo } from "./public";\nconsole.log(foo);\n');

    await renameFromAnchor("lib/core.ts", "foo", "bar");

    expect(read("lib/index.ts")).toBe('export { bar } from "./core";\n');
    expect(read("public.ts")).toBe('export { bar } from "./lib/index";\n');
    expect(read("consumer.ts")).toBe('import { bar } from "./public";\nconsole.log(bar);\n');
  });

  test("an aliased re-export renames only the source half and stops there", async () => {
    write("a.ts", "export function foo() {}\n");
    write("barrel.ts", 'export { foo as legacyFoo } from "./a";\n');
    write("user.ts", 'import { legacyFoo } from "./barrel";\nlegacyFoo();\n');

    await renameFromAnchor("a.ts", "foo", "bar");

    expect(read("barrel.ts")).toBe('export { bar as legacyFoo } from "./a";\n');
    // The public name `legacyFoo` did not change, so its importers are untouched.
    expect(read("user.ts")).toBe('import { legacyFoo } from "./barrel";\nlegacyFoo();\n');
  });

  test("an imported symbol exported again by name makes that file a barrel too", async () => {
    write("a.ts", "export const foo = 1;\n");
    write("mid.ts", 'import { foo } from "./a";\nexport { foo };\n');
    write("end.ts", 'import { foo } from "./mid";\nfoo;\n');

    await renameFromAnchor("a.ts", "foo", "bar");

    expect(read("mid.ts")).toBe('import { bar } from "./a";\nexport { bar };\n');
    expect(read("end.ts")).toBe('import { bar } from "./mid";\nbar;\n');
  });

  test("a barrel that re-exports a different symbol is left alone", async () => {
    write("a.ts", "export const foo = 1;\nexport const other = 2;\n");
    write("barrel.ts", 'export { other } from "./a";\n');
    // Same name, different origin: must not be renamed.
    write("elsewhere.ts", "export const foo = 3;\n");
    write("user.ts", 'import { foo } from "./elsewhere";\nfoo;\n');

    const plan = await renameFromAnchor("a.ts", "foo", "bar");

    expect(read("barrel.ts")).toBe('export { other } from "./a";\n');
    expect(read("elsewhere.ts")).toBe("export const foo = 3;\n");
    expect(read("user.ts")).toBe('import { foo } from "./elsewhere";\nfoo;\n');
    expect(plan.fileEdits.map((f) => f.path)).toEqual([join(root, "a.ts")]);
  });
});
