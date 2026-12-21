import { describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "fs/promises";
import { join } from "path";
import { validateEdit } from "../servers/_edit-validate.ts";
import { ashlrEdit } from "../servers/edit-server.ts";

const SAFE = { introducedError: false, detail: "" };

test("empty edit requests are rejected without changing the target file", async () => {
  const dir = await mkdtemp(join(process.cwd(), ".edit-validation-test-"));
  try {
    const file = join(dir, "target.json");
    const original = '{"value":1}\n';
    await writeFile(file, original);

    for (const request of [
      { path: file, search: "", replace: "" },
      { path: file, search: "", replace: "inserted", strict: false },
    ]) {
      await expect(ashlrEdit(request)).rejects.toThrow("'search' must not be empty");
      expect(await readFile(file, "utf-8")).toBe(original);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

describe("validateEdit: JSON", () => {
  test("valid to valid is safe", async () => {
    expect(await validateEdit("/p/a.json", '{"a":1}', '{"a":2}')).toEqual(SAFE);
  });
  test("an edit that breaks valid JSON is reported with a bounded detail", async () => {
    const r = await validateEdit("/p/a.json", '{"a":1}', '{"a":');
    expect(r.introducedError).toBe(true);
    expect(r.detail.startsWith("JSON parse error: ")).toBe(true);
    expect(r.detail.length).toBeLessThanOrEqual("JSON parse error: ".length + 120);
  });
  test("an original that was already broken is not blamed on the edit", async () => {
    expect(await validateEdit("/p/a.json", '{"a":', '{"a":,}')).toEqual(SAFE);
  });
  test("the extension check is case-insensitive", async () => {
    const r = await validateEdit("/p/A.JSON", "{}", "{");
    expect(r.introducedError).toBe(true);
  });
});

describe("validateEdit: skipped and safe cases", () => {
  test("unwired extensions are skipped even when the content is garbage", async () => {
    for (const f of ["/p/a.py", "/p/a.yaml", "/p/README.md", "/p/Makefile", "/p/noext"]) {
      expect(await validateEdit(f, "ok", "(((")).toEqual(SAFE);
    }
  });
  test("never throws on odd input", async () => {
    await expect(validateEdit("", "", "")).resolves.toBeDefined();
    await expect(validateEdit("/p/a.json", "", "")).resolves.toBeDefined();
  });
  test("a JS or TS file with an unchanged clean body is safe", async () => {
    const src = "export const a = 1;\n";
    expect(await validateEdit("/p/a.ts", src, src)).toEqual(SAFE);
    expect(await validateEdit("/p/a.js", src, src)).toEqual(SAFE);
  });
});

describe("validateEdit: JS and TS syntax", () => {
  const clean = "export function add(a: number, b: number) {\n  return a + b;\n}\n";

  test("an edit that breaks a clean TypeScript file is reported with the line of the first error", async () => {
    const broken = "export function add(a: number, b: number) {\n  return a + b;\n\nconst x = ;\n";
    const r = await validateEdit("/p/math.ts", clean, broken);
    expect(r.introducedError).toBe(true);
    expect(r.detail).toMatch(/^typescript parse error at line \d+$/);
  });

  test("the reported line points at the broken statement, not the top of the file", async () => {
    const before = "const a = 1;\nconst b = 2;\nconst c = 3;\n";
    const after = "const a = 1;\nconst b = 2;\nconst c = (;\n";
    expect(await validateEdit("/p/x.js", before, after)).toEqual({
      introducedError: true,
      detail: "javascript parse error at line 3",
    });
  });

  test("a TypeScript file that was already broken is not blamed on the edit", async () => {
    expect(await validateEdit("/p/a.ts", "const = ;\n", "const = ;\nlet y = (\n")).toEqual(SAFE);
  });

  test("a well-formed edit to a TypeScript file is safe", async () => {
    const edited = clean.replace("a + b", "a + b + 0");
    expect(await validateEdit("/p/math.ts", clean, edited)).toEqual(SAFE);
  });

  test("TSX and JSX markup parse as valid", async () => {
    const tsx = "export const A = (p: { n: number }) => <div className=\"x\">{p.n}</div>;\n";
    expect(await validateEdit("/p/A.tsx", "export {};\n", tsx)).toEqual(SAFE);
    const jsx = "export const A = (p) => <span>{p.n}</span>;\n";
    expect(await validateEdit("/p/A.jsx", "export {};\n", jsx)).toEqual(SAFE);
  });

  test("an unclosed TSX element is reported as a tsx error", async () => {
    const r = await validateEdit("/p/A.tsx", "export {};\n", "export const A = () => <div>;\n");
    expect(r.introducedError).toBe(true);
    expect(r.detail.startsWith("tsx parse error")).toBe(true);
  });

  test(".mjs and .cjs files are validated as JavaScript", async () => {
    for (const f of ["/p/a.mjs", "/p/a.cjs", "/p/A.JS"]) {
      const r = await validateEdit(f, "export const a = 1;\n", "export const a = ;\n");
      expect(r).toEqual({ introducedError: true, detail: "javascript parse error at line 1" });
    }
  });
});
