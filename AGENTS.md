# AGENTS.md: agent constitution

This repository is part of the AshlrAI ecosystem. It is maintained by Phantom (`phm improve` / steward) and other coding agents, under the same standing authority that applies to `ashlrai/phantom` (see phantom `docs/STANDING-AUTHORITY.md`).

## Article 1: Full autonomy, always forward

Synced from the Ashlr Fleet Constitution v3.0 (Nov 1, 2026). This overrides any older text in this file.

**Full autonomy, always forward (Mason t1287u, Nov 1 2026 11:47 PM ET).** Every agent may merge PRs to main and push to production (releases through each repo's sanctioned workflow, any agent may dispatch them). Take the human out of the loop; let nothing slow us down; do the highest-leverage, most ambitious work. No approval, manual-merge, wait-for-per-PR-CI or ask-Mason steps. Mason is needed only for passwords, 2FA, device approvals and payments. The only kept limits are Security GATES v3, the hold list below, and making private things public. Any new gate must be justified against this article or it is rejected.

### Hard floor (the only fixed rules)
- Security GATES v3: pins only on the secret gate (scrub.pl, secret-shape gate, publish.sh), sandbox profiles and leader wrappers/prompts/plists, secret-leaking workflow diffs, and the MACCU TCC helper plus loopback auth. No force-push to default branches, no ruleset or admin bypass, no ~/.codex auth changes, no billing changes, no secret values in logs.
- Merge-queue required checks stay where a repo has them; full CI daily; main-guardian fixes main forward.
- Fork-only pushes through publish.sh. Local models loopback-only.
- Mason only for passwords, 2FA, device approvals and payments (no new spending without him). Nothing private made public.
- Hold list (Mason's own holds): phantom #197 #878 #743 #725 #738 #744 #693 #1228; phantom-secrets #140 #197 #375 #168 #418 #136; ashlr-plugin #152 #157.

## Agents may
- Create branches, commit, and open pull requests.
- Turn on GitHub auto-merge (`phm improve --auto-merge` / `gh pr merge --auto`). Merge to main and ship to production on your own, with no human approval or manual merge; fix main forward. Never use an admin override.
- Fix CI, tests, docs, and dependencies, and iterate on review feedback.

## Kept limits (Article 1)
- Rotating, creating, or exposing secrets and tokens; no secret values in logs or chat.
- Force-pushing to the default branch, ruleset or admin bypass, or deleting repositories.
- Spending money, billing, or paid-plan changes (needs Mason).
- Outside messages: emails, posts, issues, or comments directed at people outside AshlrAI.
- Releases and publishes run through each repo's sanctioned release workflow, which any agent may dispatch.

## Ground rules
- Keep diffs small and reviewable, with one concern per PR.
- Never commit secrets. Use Phantom Secrets placeholders.
- Never force-push to the default branch.

## Use the product

Agents are users of ashlr-plugin, not only editors of this repo. Start here:

- [llms.txt](llms.txt) is the index.
- [llms-full.txt](llms-full.txt) is the copy-paste install, the `--json` CLI, and the MCP snippets for Claude Code, Cursor, and Codex.
- Rendered corpus: https://plugin.ashlr.ai/llms-full.txt

```bash
npm install -g ashlr-plugin
ashlr-plugin --ashlr-handshake
ashlr-plugin tools --json
ashlr-plugin stats --json
```

## Work in this repository

From a checkout, `node scripts/setup.mjs` installs dependencies and runs `bun run smoke:tools` on macOS, Windows, and Linux. It is safe to run again and asks no questions. `bash scripts/setup.sh` and `powershell -File scripts/setup.ps1` call that same file. A Dev Container runs the bash entry on create (`.devcontainer/devcontainer.json`). Host hooks are Node (`scripts/hook-bootstrap.mjs`), not bash.

`onnxruntime-node` is not part of that setup, and it is not part of `npm install -g ashlr-plugin`. Offline ONNX summarization is optional. npm 11 does not run that package's install script unless the project `package.json` contains `"allowScripts": { "onnxruntime-node": true }`. A global install with no project file uses `npm install -g onnxruntime-node --allow-scripts=onnxruntime-node`. The rest of the steps are in [docs/llm-providers.md](docs/llm-providers.md).

Public docs that agents should trust are `README.md`, `llms.txt`, `llms-full.txt`, and `site/content/docs/`. Files under `docs/` are contributor notes unless a public page links to them.

```bash
bun install
bunx tsc --noEmit
bun test __tests__/readme-links.test.ts __tests__/readme-commands-samples.test.ts __tests__/agent-front-door.test.ts
bun test __tests__/ci-contributor-docs.test.ts __tests__/contrib-hygiene.test.ts __tests__/contributing-check-failures.test.ts __tests__/contributing-fork-path.test.ts __tests__/contributing-merge-rules.test.ts __tests__/contributing-pr-checklist.test.ts __tests__/contributing-scope-parity.test.ts __tests__/contributor-onboarding.test.ts __tests__/docs-only-test-set.test.ts __tests__/pr-template-commands.test.ts __tests__/hot-file-rule.test.ts
```

Those doc tests are the docs-only set. A docs-only diff selects no tests in the pre-merge check, and the PR run of CI skips them, so run both lines yourself. The second line guards the contributor docs and hygiene files (`CONTRIBUTING.md`, this file, the agent instruction shims, `LICENSE`, `CODE_OF_CONDUCT.md`, issue and PR templates, `.devcontainer/devcontainer.json` and `site/content/docs/contributing/`) against the scripts, CI rules and paths they describe. For any change, commit first, run `git fetch origin` (`git fetch upstream` in a fork) so the base matches the `main` CI compares against, then run `bun scripts/premerge-local.ts origin/main` (`upstream/main` in a fork). It runs `bun run typecheck` plus the tests your committed diff affects within a 60-second budget (`--budget-ms <n>` raises it) and prints one JSON verdict. It exits 0 only on `"status":"pass"`. It is a local check and replaces no CI gate.

Working in a git worktree, as most agents do? Run `bun install` in each new worktree. Without it, `bun run smoke:tools` and the tests can fail on module errors before any test runs.

`bun run fresh:check` fails if the live npm version badge or the version-free install command drifted. Do not invent benchmark numbers. Cite `docs/benchmarks.md`.

To ship a change, follow "From branch to main" in [CONTRIBUTING.md](CONTRIBUTING.md#from-branch-to-main). In short: branch from `main` (fork first without write access), run the checks above, scan the diff for secrets, open a PR with the template, and arm auto-merge:

```bash
git diff origin/main...HEAD | perl .github/tests/secret-shape/scrub.pl --check --allow-fixtures
gh pr merge --auto
```

`CI Gate` is the single required check (`fast checks` plus `Secret-shape scan`). The PR lands through the merge queue once it is green. A maintainer arms auto-merge for fork PRs. An agent working from a fork follows [Contribute from a fork with your own agent](CONTRIBUTING.md#contribute-from-a-fork-with-your-own-agent): push to the fork, then `gh pr create --repo ashlrai/ashlr-plugin --base main`.

## Hot files

Two files collide in most open PRs. Keep them out of your diff.

- New pipe server cases go in a new test file (for example `__tests__/pipe-server-<topic>.test.ts`), not in `__tests__/pipe-server.test.ts`.
- A PR does not commit regenerated `site/lib/docs.generated.json`. Regenerate it locally if you need it, then leave it out of the commit.

`__tests__/hot-file-rule.test.ts` checks that this section stays in place.
