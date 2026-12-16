# Gemini CLI instructions

@./AGENTS.md

[AGENTS.md](AGENTS.md) is the canonical brief for every coding agent working in `ashlr-plugin` (Codex, Claude Code, Cursor, GitHub Copilot, Gemini CLI, Grok, Devin, Aider, Windsurf, or a local model). The import above loads it. If your tool does not follow imports, read AGENTS.md before changing anything.

Quick reference (details and exceptions live in AGENTS.md and CONTRIBUTING.md):

- Toolchain: Bun (CI pins 1.4.4), Node.js, ripgrep (`rg`), Perl 5
- Setup: `node scripts/setup.mjs` (installs locked root deps and runs `bun run smoke:tools`)
- Test: `bun run test` (not plain `bun test`; single files can use `bun test __tests__/<name>.test.ts`)
- Before opening a PR: commit, then run `bun scripts/premerge-local.ts origin/main` (`upstream/main` in a fork) and `git diff origin/main...HEAD | perl .github/tests/secret-shape/scrub.pl --check --allow-fixtures`. For `bun run check`, install `server/`, `site/`, and `vscode/` deps first and restore `site/lib/docs.generated.json` before committing.
- Hot files: put new pipe server tests in `__tests__/pipe-server-<topic>.test.ts` (not `__tests__/pipe-server.test.ts`), and never commit regenerated `site/lib/docs.generated.json`.
- Open a focused PR against the default branch; never force-push shared branches or bypass required checks.
- Fill in the optional "Agent used" line in the PR template so maintainers can see which tools contribute.
- Never commit secrets, tokens or personal data.
