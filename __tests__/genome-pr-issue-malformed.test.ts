/**
 * PR and issue sections are written out-of-band by cloud sync, so a file can
 * be well-formed JSON yet miss fields. One such file must not blank retrieval
 * for every other PR / issue (it used to throw into the catch-all and return []).
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";

import { retrievePrSections } from "../servers/_genome-prs";
import { retrieveIssueSections } from "../servers/_genome-issues";
import { issuesDir, prsDir } from "../servers/_manifest-v2";

let repo: string;
beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), "ashlr-genome-malformed-"));
  mkdirSync(join(repo, ".ashlrcode", "genome", "sections"), { recursive: true });
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

function put(dir: string, name: string, body: unknown): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), JSON.stringify(body));
}

describe("retrievePrSections with a partial PR file", () => {
  it("still returns the healthy PRs", async () => {
    put(prsDir(repo), "1.json", {
      id: "1", title: "Fix auth bug", mergedAt: "2026-12-01T00:00:00Z",
      author: "a", filesChanged: ["auth.ts"], summary: "auth fix", url: "u",
    });
    put(prsDir(repo), "2.json", { id: "2", title: "auth partial" }); // no filesChanged/summary
    put(prsDir(repo), "3.json", { id: "3" }); // no title at all
    const r = await retrievePrSections(repo, "auth");
    expect(r.map((p) => p.id)).toContain("1");
    const partial = r.find((p) => p.id === "2");
    if (partial) {
      expect(Array.isArray(partial.filesChanged)).toBe(true);
      expect(typeof partial.summary).toBe("string");
    }
  });
});

describe("retrieveIssueSections with a partial issue file", () => {
  it("still returns the healthy issues", async () => {
    put(issuesDir(repo), "1.json", {
      id: "1", title: "Login crash", closedAt: "2026-12-01T00:00:00Z",
      author: "a", labels: ["bug"], summary: "login crash", url: "u",
    });
    put(issuesDir(repo), "2.json", { id: "2", title: "login partial" }); // no labels/summary
    put(issuesDir(repo), "3.json", { id: "3" });
    const r = await retrieveIssueSections(repo, "login");
    expect(r.map((i) => i.id)).toContain("1");
    const partial = r.find((i) => i.id === "2");
    if (partial) {
      expect(Array.isArray(partial.labels)).toBe(true);
      expect(typeof partial.summary).toBe("string");
    }
  });
});
