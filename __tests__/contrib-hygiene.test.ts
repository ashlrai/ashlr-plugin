import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Keeps outside-contributor hygiene intact across manifests, coding-agent
// instruction shims, GitHub issue templates, the Dev Container, and .gitignore.

const root = fileURLToPath(new URL("../", import.meta.url));
const read = (rel: string) => readFileSync(join(root, rel), "utf8");

describe("LICENSE consistency", () => {
  const PACKAGE_MANIFESTS = [
    "package.json",
    "server/package.json",
    "site/package.json",
    "vscode/package.json",
    "video/package.json",
    "integration/package.json",
  ];

  test("every package.json declares MIT license", () => {
    for (const rel of PACKAGE_MANIFESTS) {
      const pkg = JSON.parse(read(rel)) as { license?: string };
      expect(pkg.license, `${rel} must declare license: MIT`).toBe("MIT");
    }
  });

  test("plugin manifests declare MIT and LICENSE files match", () => {
    const claude = JSON.parse(read(".claude-plugin/plugin.json")) as { license?: string };
    const codex = JSON.parse(read(".codex-plugin/plugin.json")) as { license?: string };
    const marketplace = JSON.parse(read(".claude-plugin/marketplace.json")) as {
      plugins?: Array<{ license?: string }>;
    };
    expect(claude.license).toBe("MIT");
    expect(codex.license).toBe("MIT");
    expect(marketplace.plugins?.length).toBeGreaterThan(0);
    for (const plugin of marketplace.plugins ?? []) {
      expect(plugin.license).toBe("MIT");
    }

    const rootLicense = read("LICENSE");
    expect(rootLicense).toContain("MIT License");
    expect(read("vscode/LICENSE")).toBe(rootLicense);
    expect(read("CONTRIBUTING.md")).toContain("[MIT](LICENSE)");
  });
});

describe("coding-agent instruction shims", () => {
  const SHIMS = [
    "CLAUDE.md",
    "GEMINI.md",
    ".github/copilot-instructions.md",
    ".cursor/rules/agents.mdc",
  ];

  test("every shim links to a real AGENTS.md path and avoids broken pre-PR commands", () => {
    for (const rel of SHIMS) {
      const text = read(rel);
      const linkMatch = text.match(/\[AGENTS\.md\]\(([^)]+)\)/);
      expect(linkMatch, `${rel} must link to AGENTS.md`).not.toBeNull();
      const target = resolve(dirname(join(root, rel)), linkMatch![1]!);
      expect(existsSync(target), `${rel} AGENTS.md link ${linkMatch![1]} does not exist`).toBe(true);
      expect(target).toBe(resolve(root, "AGENTS.md"));

      expect(text, `${rel} should point to setup.mjs`).toContain("node scripts/setup.mjs");
      expect(text, `${rel} should point to premerge-local.ts`).toContain("bun scripts/premerge-local.ts origin/main");
      expect(text, `${rel} should mention secret scan`).toContain("scrub.pl --check --allow-fixtures");
      expect(text, `${rel} should warn about hot file`).toContain("site/lib/docs.generated.json");
      expect(text, `${rel} must not tell agents to run bun run typecheck && bun run check`).not.toContain(
        "bun run typecheck && bun run check",
      );
    }
  });
});

describe("issue templates and Dev Container", () => {
  test("GitHub issue templates parse as valid YAML with expected structure", () => {
    const bug = Bun.YAML.parse(read(".github/ISSUE_TEMPLATE/bug_report.yml")) as {
      name?: string;
      labels?: string[];
      body?: unknown[];
    };
    const feature = Bun.YAML.parse(read(".github/ISSUE_TEMPLATE/feature_request.yml")) as {
      name?: string;
      labels?: string[];
      body?: unknown[];
    };
    const config = Bun.YAML.parse(read(".github/ISSUE_TEMPLATE/config.yml")) as {
      blank_issues_enabled?: boolean;
      contact_links?: Array<{ name?: string; url?: string; about?: string }>;
    };

    expect(bug.name).toBe("Bug report");
    expect(bug.labels).toContain("bug");
    expect(Array.isArray(bug.body) && bug.body.length).toBeGreaterThan(0);
    const componentField = (
      bug.body as Array<{ id?: string; attributes?: { options?: string[] } }>
    ).find((field) => field.id === "component");
    expect(componentField?.attributes?.options).toContain("VS Code extension");

    expect(feature.name).toBe("Feature request");
    expect(feature.labels).toContain("enhancement");
    expect(Array.isArray(feature.body) && feature.body.length).toBeGreaterThan(0);

    expect(config.blank_issues_enabled).toBe(true);
    const urls = (config.contact_links ?? []).map((link) => link.url);
    expect(urls).toContain("https://github.com/ashlrai/ashlr-plugin/security/policy");
    expect(urls).toContain("https://github.com/ashlrai/ashlr-plugin/discussions");
    expect(urls).toContain("https://github.com/ashlrai/ashlr-plugin/blob/main/CONTRIBUTING.md#from-branch-to-main");
  });

  test("Dev Container installs Bun and ripgrep before running setup.sh", () => {
    const devcontainer = JSON.parse(read(".devcontainer/devcontainer.json")) as {
      onCreateCommand?: string;
      postCreateCommand?: string;
      remoteEnv?: Record<string, string>;
    };
    expect(devcontainer.onCreateCommand).toContain("ripgrep");
    expect(devcontainer.onCreateCommand).toContain("bun.sh/install");
    expect(devcontainer.postCreateCommand).toContain("bash scripts/setup.sh");
    expect(devcontainer.remoteEnv?.PATH).toContain(".bun/bin");
  });
});

describe("repository root cleanliness", () => {
  test(".gitignore excludes build outputs, test logs, and local tarballs", () => {
    const ignore = read(".gitignore");
    for (const pattern of ["dist/", "coverage/", "test-results/", "/*.tgz", ".bridge-evidence/"]) {
      expect(ignore, `.gitignore missing ${pattern}`).toContain(pattern);
    }
  });

  test("no stale root scratch notes or build outputs are tracked by git", () => {
    const tracked = execFileSync("git", ["ls-files"], { cwd: root, encoding: "utf8" })
      .split("\n")
      .filter(Boolean);
    const forbiddenRoot = new Set(["BRIDGE_NOTES.md", "RESULT.md", "TODO.md", "NOTES.md", "SCRATCH.md"]);
    const forbiddenArtifact =
      /^(?:dist|coverage|test-results|\.bridge-evidence|vscode\/out|site\/\.next|site\/\.source)\/|(?:^|\/)(?:\.DS_Store|[^/]+\.(?:vsix|tgz|tsbuildinfo))$|^server\/[^/]+\.db(?:-wal|-shm)?$/;

    for (const file of tracked) {
      if (!file.includes("/")) {
        expect(forbiddenRoot.has(file), `stale root note should not be tracked: ${file}`).toBe(false);
      }
      if (!file.startsWith("bench/refs/")) {
        expect(forbiddenArtifact.test(file), `build output or runtime artifact should not be tracked: ${file}`).toBe(
          false,
        );
      }
    }
  });
});

function stripFencesAndComments(source: string): string {
  return source
    .replace(/^[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?^[ \t]*\1\s*$/gm, "")
    .replace(/<!--[\s\S]*?-->/g, "");
}

function headingSlugs(source: string): Set<string> {
  const out = new Set<string>();
  for (const match of source.matchAll(/^#{1,6}\s+(.+?)\s*$/gm)) {
    out.add(
      match[1]!
        .toLowerCase()
        .replace(/[^\p{L}\p{N}_ -]/gu, "")
        .replace(/ /g, "-"),
    );
  }
  return out;
}

describe("contributor and community doc links", () => {
  const DOCS = [
    "CONTRIBUTING.md",
    "AGENTS.md",
    "CLAUDE.md",
    "GEMINI.md",
    "SUPPORT.md",
    "SECURITY.md",
    "CODE_OF_CONDUCT.md",
    "FAQ.md",
    ".github/PULL_REQUEST_TEMPLATE.md",
    ".github/ISSUE_TEMPLATE/bug_report.yml",
    ".github/ISSUE_TEMPLATE/feature_request.yml",
    ".github/ISSUE_TEMPLATE/config.yml",
    ".github/copilot-instructions.md",
    ".cursor/rules/agents.mdc",
    "site/README.md",
    "server/README.md",
    "vscode/README.md",
  ];

  test("relative file links, same-page anchors, and main-branch blob links resolve", () => {
    const failures: string[] = [];
    for (const doc of DOCS) {
      const source = stripFencesAndComments(read(doc));
      const selfSlugs = headingSlugs(source);
      for (const match of source.matchAll(/\[[^\]]*\]\(([^)\s]+)\)/g)) {
        const target = match[1]!.replace(/^<|>$/g, "");
        const blob = target.match(/^https:\/\/github\.com\/ashlrai\/ashlr-plugin\/blob\/main\/([^#]+)(?:#(.+))?$/);
        if (blob) {
          const resolved = join(root, decodeURIComponent(blob[1]!));
          if (!existsSync(resolved)) {
            failures.push(`${doc}: missing blob target ${target}`);
          } else if (blob[2] && /\.(?:md|mdx)$/.test(resolved)) {
            const targetSlugs = headingSlugs(stripFencesAndComments(readFileSync(resolved, "utf8")));
            if (!targetSlugs.has(decodeURIComponent(blob[2]))) {
              failures.push(`${doc}: missing blob anchor ${target}`);
            }
          }
          continue;
        }
        if (/^[a-z][a-z0-9+.-]*:/i.test(target)) continue;
        if (target.startsWith("#")) {
          if (!selfSlugs.has(decodeURIComponent(target.slice(1)))) {
            failures.push(`${doc}: missing anchor ${target}`);
          }
          continue;
        }
        const [file, fragment] = target.split("#");
        const resolved = join(dirname(join(root, doc)), decodeURIComponent(file!));
        if (!existsSync(resolved)) {
          failures.push(`${doc}: missing file ${target}`);
        } else if (fragment && /\.(?:md|mdx)$/.test(resolved)) {
          const targetSlugs = headingSlugs(stripFencesAndComments(readFileSync(resolved, "utf8")));
          if (!targetSlugs.has(decodeURIComponent(fragment))) {
            failures.push(`${doc}: ${file} has no heading for #${fragment}`);
          }
        }
      }
    }
    expect(failures).toEqual([]);
  });

  test("testing.mdx version:check row matches scripts/check-version-sync.ts manifests", () => {
    const checkScript = read("scripts/check-version-sync.ts");
    const testing = read("site/content/docs/contributing/testing.mdx");
    expect(checkScript).toContain('"server.json"');
    expect(testing).toMatch(/\| `bun run version:check` \|[^\n]*`server\.json`/);
  });
});
