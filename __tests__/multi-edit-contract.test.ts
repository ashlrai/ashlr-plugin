/**
 * Behavior contract for ashlr__multi_edit (ashlrMultiEdit) and the matching
 * input rules of ashlr__edit (ashlrEdit).
 *
 * The promise to users: a batch either lands completely or leaves every file
 * byte-identical, and a strict edit only ever touches an unambiguous target.
 * Runs in-process against a mkdtemp cwd and HOME; nothing real is touched.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { ashlrMultiEdit, multiEditErrorText } from "../servers/multi-edit-server";
import { ashlrEdit } from "../servers/edit-server";

let dir: string;
let home: string;
let prevCwd: string;
let prevHome: string | undefined;
let prevFuzzy: string | undefined;
let prevValidate: string | undefined;

beforeEach(async () => {
  prevCwd = process.cwd();
  prevHome = process.env.HOME;
  prevFuzzy = process.env.ASHLR_EDIT_FUZZY;
  prevValidate = process.env.ASHLR_EDIT_VALIDATE;
  dir = await mkdtemp(join(tmpdir(), "ashlr-multi-edit-contract-"));
  home = await mkdtemp(join(tmpdir(), "ashlr-multi-edit-home-"));
  process.env.HOME = home;
  process.chdir(dir);
});

afterEach(async () => {
  process.chdir(prevCwd);
  const restore = (k: string, v: string | undefined) => (v === undefined ? delete process.env[k] : (process.env[k] = v));
  restore("HOME", prevHome);
  restore("ASHLR_EDIT_FUZZY", prevFuzzy);
  restore("ASHLR_EDIT_VALIDATE", prevValidate);
  await rm(dir, { recursive: true, force: true });
  await rm(home, { recursive: true, force: true });
});

async function seed(name: string, content: string): Promise<string> {
  const p = join(dir, name);
  await writeFile(p, content);
  return p;
}

const read = (p: string) => readFile(p, "utf-8");

describe("a missing replace never reaches the disk", () => {
  test("strict edit without replace is refused and the file stays byte-identical", async () => {
    const p = await seed("a.ts", "const a = 1;\nconst b = 1;\n");
    const err = await ashlrMultiEdit({ edits: [{ path: "a.ts", search: "const a" } as never] }).catch((e) => e);
    expect(multiEditErrorText(err)).toContain("edit[0] missing 'replace'");
    expect(await read(p)).toBe("const a = 1;\nconst b = 1;\n");
  });

  test("replace-all without replace is refused instead of joining matches with ','", async () => {
    const p = await seed("b.txt", "x 1 y 1\n");
    await expect(
      ashlrMultiEdit({ edits: [{ path: "b.txt", search: "1", strict: false } as never] }),
    ).rejects.toThrow(/missing 'replace'/);
    expect(await read(p)).toBe("x 1 y 1\n");
  });

  test("a bad replace late in the batch leaves earlier files untouched", async () => {
    const p1 = await seed("one.ts", "alpha\n");
    const p2 = await seed("two.ts", "beta\n");
    await expect(
      ashlrMultiEdit({
        edits: [
          { path: "one.ts", search: "alpha", replace: "ALPHA" },
          { path: "two.ts", search: "beta", replace: 42 as unknown as string },
        ],
      }),
    ).rejects.toThrow(/edit\[1\] missing 'replace'/);
    expect(await read(p1)).toBe("alpha\n");
    expect(await read(p2)).toBe("beta\n");
  });

  test("ashlr__edit refuses a missing replace before reading the file", async () => {
    const p = await seed("c.ts", "const a = 1;\n");
    await expect(ashlrEdit({ path: p, search: "const a" } as never)).rejects.toThrow(/'replace' must be a string/);
    expect(await read(p)).toBe("const a = 1;\n");
  });

  test("an empty-string replace is a valid deletion", async () => {
    const p = await seed("d.ts", "keep;\ndrop;\n");
    await ashlrMultiEdit({ edits: [{ path: "d.ts", search: "drop;\n", replace: "" }] });
    expect(await read(p)).toBe("keep;\n");
  });
});

describe("strict mode only edits an unambiguous target", () => {
  test("overlapping occurrences count as ambiguous (same rule as ashlr__edit)", async () => {
    const content = "  }\n}\n}\n";
    const p = await seed("o.ts", content);
    // "}\n}" starts at offset 2 and offset 4; a non-overlapping scan sees one.
    await expect(
      ashlrMultiEdit({ edits: [{ path: "o.ts", search: "}\n}", replace: "}\n}\n// end" }] }),
    ).rejects.toThrow(/matched 2 times/);
    expect(await read(p)).toBe(content);
  });

  test("strict:false replaces every non-overlapping occurrence", async () => {
    const p = await seed("r.ts", "aaa\n");
    const out = await ashlrMultiEdit({ edits: [{ path: "r.ts", search: "aa", replace: "b", strict: false }] });
    expect(await read(p)).toBe("ba\n");
    expect(out).toContain("applied 1 edit across 1 file");
  });

  test("replacement text is literal: $& and $1 are not regex tokens", async () => {
    const p = await seed("s.ts", "price = X;\n");
    await ashlrMultiEdit({ edits: [{ path: "s.ts", search: "X", replace: "$&$1$'" }] });
    expect(await read(p)).toBe("price = $&$1$';\n");
  });
});

describe("batch semantics", () => {
  test("later edits see earlier edits to the same file", async () => {
    const p = await seed("chain.ts", "let v = 1;\n");
    await ashlrMultiEdit({
      edits: [
        { path: "chain.ts", search: "v = 1", replace: "v = 2" },
        { path: "chain.ts", search: "v = 2", replace: "v = 3" },
      ],
    });
    expect(await read(p)).toBe("let v = 3;\n");
  });

  test("absolute and relative spellings of one file coalesce into one entry", async () => {
    const p = await seed("same.ts", "a;\nb;\n");
    const out = await ashlrMultiEdit({
      edits: [
        { path: "same.ts", search: "a;", replace: "A;" },
        { path: p, search: "b;", replace: "B;" },
      ],
    });
    expect(await read(p)).toBe("A;\nB;\n");
    expect(out).toContain("applied 2 edits across 1 file:");
  });

  test("a path outside cwd is refused before any file is written", async () => {
    const p = await seed("in.ts", "x\n");
    await expect(
      ashlrMultiEdit({
        edits: [
          { path: "in.ts", search: "x", replace: "y" },
          { path: "/etc/hosts", search: "localhost", replace: "nope" },
        ],
      }),
    ).rejects.toThrow();
    expect(await read(p)).toBe("x\n");
  });

  test("an empty or missing edits array is refused with a fix", async () => {
    const err = await ashlrMultiEdit({ edits: [] }).catch((e) => e);
    expect(multiEditErrorText(err)).toContain("'edits' must be a non-empty array");
    await expect(ashlrMultiEdit({} as never)).rejects.toThrow(/non-empty array/);
  });

  test("a missing file reports the path and nothing else changes", async () => {
    const p = await seed("ok.ts", "ok\n");
    const err = await ashlrMultiEdit({
      edits: [
        { path: "ok.ts", search: "ok", replace: "OK" },
        { path: "ghost.ts", search: "x", replace: "y" },
      ],
    }).catch((e) => e);
    expect(err).toBeTruthy();
    expect(multiEditErrorText(err)).toContain("ghost.ts");
    expect(await read(p)).toBe("ok\n");
  });

  test("no match with fuzzy off names the failing edit and changes nothing", async () => {
    process.env.ASHLR_EDIT_FUZZY = "off";
    const p = await seed("nf.ts", "const a = 1;\n");
    const err = await ashlrMultiEdit({
      edits: [
        { path: "nf.ts", search: "const a", replace: "let a" },
        { path: "nf.ts", search: "missing text", replace: "z" },
      ],
    }).catch((e) => e);
    const text = multiEditErrorText(err);
    expect(text).toContain("edit[1] search string not found in nf.ts");
    expect(text).toContain("ashlr__read");
    expect(await read(p)).toBe("const a = 1;\n");
  });

  test("ASHLR_EDIT_VALIDATE=block refuses a syntax-breaking batch atomically", async () => {
    process.env.ASHLR_EDIT_VALIDATE = "block";
    const good = await seed("good.json", '{"a": 1}\n');
    const bad = await seed("bad.json", '{"b": 2}\n');
    const err = await ashlrMultiEdit({
      edits: [
        { path: "good.json", search: '"a": 1', replace: '"a": 2' },
        { path: "bad.json", search: '"b": 2}', replace: '"b": 2' },
      ],
    }).catch((e) => e);
    expect(multiEditErrorText(err)).toContain("syntax error in bad.json");
    expect(await read(good)).toBe('{"a": 1}\n');
    expect(await read(bad)).toBe('{"b": 2}\n');
  });

  test("the summary lists each file with removed/added lines", async () => {
    await seed("x.ts", "old();\n");
    await seed("y.ts", "keep();\nold();\n");
    const out = await ashlrMultiEdit({
      edits: [
        { path: "x.ts", search: "old();", replace: "fresh();" },
        { path: "y.ts", search: "old();", replace: "fresh();" },
      ],
    });
    expect(out).toContain("applied 2 edits across 2 files:");
    expect(out).toContain("  x.ts (1 edit)");
    expect(out).toContain("  y.ts (1 edit)");
    expect(out).toContain("- removed");
    expect(out).toContain("+ added");
    expect(out).toMatch(/· total: 2 hunks/);
  });
});
