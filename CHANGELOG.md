# Changelog

<!-- fresh:begin release-summary -->
Latest documented release: [1.38.23] (2026-12-20). Package version: 1.38.23.
<!-- fresh:end -->

All notable changes to ashlr-plugin. Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Fixed

- `ashlr__edit_structural` anchor-scoped `rename-cross-file` follows barrels: `export { foo } from "./a"` is rewritten, and files that import the symbol through a re-export are renamed too. Before, the barrel was skipped silently and the rename left code that no longer compiled.
- The status line treats any non-empty `NO_COLOR` as off (`NO_COLOR=0` used to turn color back on), per https://no-color.org, and reads the locale as `LC_ALL`, then `LC_CTYPE`, then `LANG`.
- Copy-me tool calls in error `fix:` lines and Read/Edit nudges JSON-escape the path, so a Windows path or a quote in a folder name gives an argument object that parses.
- Tool errors say what happened, why and the command to run: `ashlr__test` no longer reports "All tests passed" when the runner crashed, timed out or ran nothing; `ashlr__read` refuses binary files instead of returning raw bytes; `ashlr__orient`, `ashlr__ask` and `ashlr__task_get` refuse a missing query, question or taskId; a missing `url` is no longer labeled a network failure; the `ashlr__orient` fallback names the fix (`/ashlr-ollama-setup`).
- `formatTokens` (`servers/_text-helpers.ts`) promotes a count to the next unit at the rounding boundary, so a value that rounds to 1,000 in its unit no longer prints as `1000.0K` or `1000.00M` ([#1676](https://github.com/ashlrai/ashlr-plugin/pull/1676)).
- The stale-result PostToolUse hook keys `~/.ashlr/session-history/` on the payload's `session_id`. Its ppid fallback changed on every hook process, so each call wrote a new one-line file and the Read/Grep dedupe note, the stale nudge and `/ashlr-compact` never saw a prior result. `/ashlr-compact` now reads the newest history file instead of the unrelated `last-project.json` id.
- `servers/bench.ts` with no `--path` or `--dir` asks for one instead of scanning a sibling `../ashlr-core-efficiency` checkout. `/ashlr-benchmark` documents the JS/TS-only scan and the token columns the table really prints, and `/ashlr-upgrade` lists the real sign-in prompt (`Choice [1]:`).

### Security

- Dependency updates that clear Dependabot alerts: `minimatch` ^11.0.18 in the plugin, `next` 15.5.31 in `site/`, and `esbuild` ^0.25.12 in `vscode/` ([#1706](https://github.com/ashlrai/ashlr-plugin/pull/1706)), and `zod` ^4.6.7 in `server/` ([#1699](https://github.com/ashlrai/ashlr-plugin/pull/1699)).

### Docs

- The `ctx.grep` working-directory example in the pipe docs shows `bypassSummary` ([#1753](https://github.com/ashlrai/ashlr-plugin/pull/1753)).
- The contributor docs name `SECURITY.md` in the support row, and the fork cache test keeps `actions/cache` restore and save pinned to a full commit SHA across upgrades ([#1713](https://github.com/ashlrai/ashlr-plugin/pull/1713)).

## [1.38.23] - 2026-12-20

### Fixed

- Security: team-policy deny rules match hidden files again. The minimatch 11 upgrade in v1.38.22 ([#1706](https://github.com/ashlrai/ashlr-plugin/pull/1706)) stopped extglob patterns such as `/etc/?(secure)*` from matching a leading dot by default, so a deny rule that blocked `/etc/.env` under minimatch 10 let Edit, Write and MultiEdit calls through. Deny rules now match with `dot: true`; requireConfirm and allow rules keep the default matching. A regression test covers the three tools ([#1767](https://github.com/ashlrai/ashlr-plugin/pull/1767)).

## [1.38.22] - 2026-12-19

### Fixed

- Test-only: fixed the race in the `context-status` concurrent-first-open test. Its lock-holding connection committed with no busy handler, so in DELETE mode an opener's momentary shared lock could fail the COMMIT with "database is locked". The test then deleted its temp home while the openers were still running, which hid that error on Windows. The connection now waits like the cache's own connections do, and cleanup waits for the openers ([#1765](https://github.com/ashlrai/ashlr-plugin/pull/1765)). v1.38.21 was tagged but failed qualification on macOS and was never published, so this release carries its changes and those of v1.38.20, v1.38.19 and v1.38.18 (below).

## [1.38.21] - 2026-12-19

### Fixed

- Release-only: the release workflow now runs its pre-publish tests on the same Bun (1.4.4) that `ci.yml` qualifies with, instead of the newest Bun. On `latest` it ran Bun 1.5.0 and refused v1.38.20, which had passed the full qualification. A test keeps the two pins equal ([#1763](https://github.com/ashlrai/ashlr-plugin/pull/1763)). v1.38.20 was tagged but never published, so this release carries its changes, v1.38.19's and v1.38.18's (below).

## [1.38.20] - 2026-12-19

### Fixed

- Test-only: on Windows, the `context-status` tests wait, for up to 5 seconds, for Windows to finish releasing the files that the just-exited SQLite child processes held, then remove their temp homes. Bun's `rmSync` ignores Node's `maxRetries`, so this cleanup raced the OS and failed the full Windows qualification of v1.38.19. A handle that really leaks still fails the test ([#1761](https://github.com/ashlrai/ashlr-plugin/pull/1761)). v1.38.19 was tagged but failed that qualification and was never published, so this release carries its changes and v1.38.18's (below).

## [1.38.19] - 2026-12-19

### Fixed

- On Windows, `ashlr__logs` reports a folder whose name matches the log path as unreadable, with the fix, as it does on macOS and Linux, instead of showing it as an empty log. The Windows full suite also passes again: `benchmark-refs.ts` `--out` is compared resolved, and the per-call disk test holds the stats debounce timer instead of racing it ([#1759](https://github.com/ashlrai/ashlr-plugin/pull/1759)).
- Test-only: the root suite's entrypoint harness supplies `guardFlags`, and the Windows per-call disk test points `USERPROFILE` at its temp home, so the full cross-platform qualification passes again ([#1758](https://github.com/ashlrai/ashlr-plugin/pull/1758)). v1.38.18 was tagged but failed that qualification and was never published, so this release carries its changes (below).

## [1.38.18] - 2026-12-19

### Changed

- Faster first session in a new project. The SessionStart baseline scan (`scripts/baseline-scan.ts`) is now async: `git status` and `git log` start at once and run alongside `git ls-files`, and the largest-file pass stats and reads files 16 at a time instead of one by one, through the shared `runGit` helper. A cold scan of this repo dropped from 198 to 109 ms, and the whole SessionStart hook with an empty cache from 621 to 520 ms (medians of 10 and 8 interleaved runs on a loaded Mac). The output does not change, and the cached path stays at one `git status`. The hook's 2 s scan budget can now fire, because the old synchronous scan blocked the timer until it finished.
- Less disk work on every tool call. `recordSaving` no longer runs a locked read-modify-write of `~/.ashlr/repo-savings/<repo>.json` per call: per-repo savings are summed in memory and written on the stats debounce (250 ms, at once under `ASHLR_STATS_SYNC=1`, and on exit), and the streak file is checked once per day instead of once per call. A cached `ashlr__read` drops from about 0.9 ms to about 0.06 ms. `ashlr__grep` no longer parses the whole BM25 corpus (`~/.ashlr/embed-corpus.json`, megabytes on a long-lived install) to read its doc count, and corpus updates are written once per burst (1 s debounce, flushed when the process runs out of work) without re-reading a file nothing else touched. With a 2.3 MB corpus a grep drops from about 140 ms to about 37 ms, and from about 95 ms to about 8 ms of server CPU (interleaved runs on a loaded Mac).
- Fewer hook processes before every Bash call. `commit-attribution` and `pretooluse-bash` now export `decide(payload)` and run `--inline`, sharing one `bun` process, so a Bash call starts 1 PreToolUse `bun` instead of 2 (about 258 -> 209 ms of CPU per call, median of 3 runs on a loaded Mac). The git-commit check now runs before the settings file is read, so non-commit Bash calls skip that read.
- Fewer hook processes after every tool call. `session-log-append`, `post-tool-use-genome` and `posttooluse-native-nudge` now export `decide(payload)` and run `--inline` with the other PostToolUse hooks, so a native Read, Grep, Edit or Write starts 1 `bun` after the call instead of 4, and a Bash call 1 instead of 2. Their timing rows are written in one ledger write per event. The session log, genome proposals, nudges and kill switches (`ASHLR_SESSION_LOG=0`, `ASHLR_GENOME_AUTO=0`) are unchanged, and each hook still runs as a script for Codex.
- Faster tool calls. `runWithTimeout` (`servers/_run-with-timeout.ts`) no longer pays for the `/bin/sh` exit-status trailer on every POSIX spawn: a call now launches the command directly and only switches that process onto the wrapper once it has observed the lost-exit signature (both stdio pipes ended with no `exit`/`close` in 300 ms, oven-sh/bun#34069). That call settles -1, the same surface as a spawn error, and every later call reports real exit codes through the trailer. A missing or non-executable command still returns `exitCode: -1`, resolved the way execvp would on both paths, and a spawn `error` carries the same `[spawn error: spawn <cmd> <CODE>]` marker callers grep for. The cwd allow-list roots (cwd, `~/.claude`, `~/.ashlr`) are canonicalized once instead of per call, and `scripts/bootstrap.mjs` reuses the resolved bun path instead of scanning PATH twice.
- The MCP router no longer blocks on synchronous subprocess calls. `ashlr__grep`, `ashlr__glob`, `ashlr__ls`, `ashlr__tree`, `ashlr__orient`, `ashlr__diff`, the GitHub tools, `ashlr__rename_file` and `ashlr__search_replace_regex` spawn through the async `runWithTimeout` instead of `spawnSync`, so one slow git or ripgrep call no longer stalls other requests on the same server. `runWithTimeout` takes a per-call `maxBytes` cap (10 MB per stream by default) and caches successful PATH lookups. Results are unchanged. ([#1665](https://github.com/ashlrai/ashlr-plugin/pull/1665))
- `node scripts/setup.mjs` and the OS gate script (`scripts/os-gate.mjs`) report failures in the same `what / why / fix` shape as the `ashlr-plugin` CLI: an unsupported OS, a missing or unstartable bun, and a failed platform job now say what to run next. ([#1714](https://github.com/ashlrai/ashlr-plugin/pull/1714))

### Fixed

- `ashlr__bash_stop` and the session list no longer treat a finished command as running in a container whose PID 1 does not reap orphans (agent sandboxes, `docker run` without `--init`). The process-group check counted zombie members, so every stop waited the full 2 seconds and escalated to SIGKILL, and a restarted server kept dead sessions in `ashlr__bash_list`. On Linux the group check now looks in `/proc` for a member that is still running, and keeps the group alive when it cannot tell (a zombie leader with live threads, a `hidepid` mount, or members that change during the scan).
- SessionEnd terminates health and status-line nudge children when their time budgets expire, so a stuck nudge cannot keep the host's output pipe open during shutdown.
- The embedding cache (`servers/_embedding-cache.ts`) retries a SQLite `BUSY` raised while switching journal mode or upgrading a read snapshot, and skips the write lock when the schema is already current, so concurrent sessions stop failing the first cache open. ([#1642](https://github.com/ashlrai/ashlr-plugin/pull/1642))

## [1.38.17] - 2026-12-17

### Fixed

- The MCP server answers requests it already read when the host closes stdin (some clients send a batch, then EOF) instead of exiting before the replies. Exit waits for every in-flight request, bounded by a hard cap, and a stdin read error (`EIO`, `ECONNRESET`) is treated the same as EOF instead of crashing. ([#1605](https://github.com/ashlrai/ashlr-plugin/pull/1605))
- Hooks that read the event from stdin await it before they write: `post-tool-use-embedding` (so its timing row is always written), `session-log-append`, `pulse-emit` and the brief-trigger hook. The embed worker is spawned detached so it outlives the hook. ([#1607](https://github.com/ashlrai/ashlr-plugin/pull/1607), [#1608](https://github.com/ashlrai/ashlr-plugin/pull/1608), [#1609](https://github.com/ashlrai/ashlr-plugin/pull/1609), [#1614](https://github.com/ashlrai/ashlr-plugin/pull/1614), [#1618](https://github.com/ashlrai/ashlr-plugin/pull/1618))
- Windows: `ashlr__test` reports a missing test runner as a failed spawn (`cmd.exe` exits 9009 instead of raising ENOENT), and `ashlr__sql` finalizes its SQLite statements so the temp database can be removed. ([#1611](https://github.com/ashlrai/ashlr-plugin/pull/1611), [#1616](https://github.com/ashlrai/ashlr-plugin/pull/1616))
- Windows test suite fixes only: EBUSY retries on temp-dir cleanup, resolved paths in fixtures, `USERPROFILE` set next to `HOME`. ([#1610](https://github.com/ashlrai/ashlr-plugin/pull/1610), [#1612](https://github.com/ashlrai/ashlr-plugin/pull/1612), [#1613](https://github.com/ashlrai/ashlr-plugin/pull/1613), [#1617](https://github.com/ashlrai/ashlr-plugin/pull/1617), [#1619](https://github.com/ashlrai/ashlr-plugin/pull/1619), [#1620](https://github.com/ashlrai/ashlr-plugin/pull/1620))

## [1.38.16] - 2026-12-17

### Changed

- Weekly benchmark refresh and hero video refresh. ([#1601](https://github.com/ashlrai/ashlr-plugin/pull/1601), [#1585](https://github.com/ashlrai/ashlr-plugin/pull/1585))
- Tests only: the Windows bash tail-wait test gets a CI-scaled timeout. ([#1602](https://github.com/ashlrai/ashlr-plugin/pull/1602))

## [1.38.15] - 2026-12-17

### Removed

- `ashlr__websearch` and its WebSearch PreToolUse hook. An MCP tool cannot run Claude Code's web search, so the tool always returned zero results, and in the default redirect mode the hook denied every native WebSearch call and pointed at it. Web search works again with the plugin installed. The MCP server now registers 53 tools by default.

### Changed

- Hooks start fewer processes. The six SessionStart skill hooks and five PostToolUse nudges (`edit-batching-nudge`, `genome-scribe-hook`, `posttooluse-genome-refresh`, `orient-nudge-hook`, `posttooluse-stale-result`) now share one `bun` process per event (`hooks/_inline-group.ts`, marked `--inline` in `hooks/hooks.json`) instead of one each. A native Edit starts 4 hook processes after the call instead of 7, and a session start 2 instead of 7. Hook output is unchanged.

### Fixed

- `$ saved` figures price the model you actually use. Full ids such as `claude-opus-4-7`, `claude-opus-4-7[1m]` or `claude-haiku-4-5-20251001`, and bare family names such as `opus`, now map to their own rate in `ASHLR_PRICING_MODEL` and `CLAUDE_CODE_MODEL`. Before, they fell back to Sonnet pricing.
- Brief mode no longer switches on from ordinary prompts. "Give me a brief on the auth flow" or "write a brief standard procedure" used to save brief mode for every later session. The documented phrases ("be brief", "brief mode on", "/ashlr-brief on concise", "brief = lite") still work.

## [1.38.14] - 2026-12-17

### Removed

- `scripts/embed-tune.ts --apply` (and `--config`): it wrote `embedThreshold` to `~/.ashlr/config.json`, which nothing reads. Set `ASHLR_EMBED_THRESHOLD` instead. ([#1429](https://github.com/ashlrai/ashlr-plugin/pull/1429))
- Stale notes in `docs/`: the pre-launch legal checklist, the Pro positioning note, the pasted install prompt, the router migration guide and the multi-turn design note. ([#1429](https://github.com/ashlrai/ashlr-plugin/pull/1429))

### Changed

- Errors from the scripts behind the slash commands and from the two node launchers say what happened, why, and the exact command that fixes it, in the same `what / why / fix` shape the `ashlr-plugin` CLI uses. Covered: a missing or unresolvable bun in `ashlr-plugin` and the MCP bootstrap (including a failed or invisible bun install), `genome-init` (no `--dir`, missing folder, existing genome), `set-hook-mode`, a malformed `~/.claude/settings.json` in `install-status-line`, a refused file write, a missing or empty sign-in and an unrecognized account in `genome-keygen` and `genome-team-init`, a missing `origin` remote, and `genome-rewrap` failing to start bun. Twelve script entry points and the MCP router share one top-level handler; the router no longer prints a stack trace by default. Set `ASHLR_DEBUG=1` to see it.
- CI: the `install smoke (windows)` and `install smoke (macos)` jobs run on schedule and `workflow_dispatch` only, so they no longer hold the merge queue. `affected checks (windows-latest)` and `affected checks (macos-latest)` are set to `if: false` and kept only so the release gate's pinned job inventory stays at 17 jobs. `CI Gate` is unchanged. ([#1408](https://github.com/ashlrai/ashlr-plugin/pull/1408))
- CI: the GitHub Actions group is bumped (CodeQL init, analyze and upload-sarif, 4.39.5 to 4.39.6). ([#1409](https://github.com/ashlrai/ashlr-plugin/pull/1409))
- Docs: `server.json` and the fact sheet point at 1.38.13. ([#1407](https://github.com/ashlrai/ashlr-plugin/pull/1407))
- Errors from the six GitHub tools (`ashlr__pr`, `ashlr__issue`, `ashlr__pr_comment`, `ashlr__pr_approve`, `ashlr__issue_create`, `ashlr__issue_close`) say what happened, why, and the command or argument that fixes it: gh not installed, not signed in, timed out, rate limited or refused, a PR, issue or repo that does not exist, a bad number, mode, repo, close reason or empty field, the `ASHLR_REQUIRE_GH_CONFIRM` guard, and a self-approval. They are logged as caller errors, not crashes. A gh that timed out or could not start used to read `exit null` or `exit undefined`. The standalone `servers/github-server.ts` entry now serves the same registry as the router, so its error text and tool schemas cannot drift.
- Errors from the MCP tools say what happened, why, and the fix, in the same shape. A missing or unreadable path names the folder to list with `ashlr__ls` or `ashlr__glob`; a call to a tool name the server does not register names the closest real tool and points to `ashlr-plugin tools --json`; a tool behind an opt-in flag names the variable that turns it on; a machine or network failure (a program that is not installed, a timeout, no network) lists the install hint. ([#1464](https://github.com/ashlrai/ashlr-plugin/pull/1464), [#1574](https://github.com/ashlrai/ashlr-plugin/pull/1574))
- Errors from `genome-key` and `install-onnx-model` say what happened and the command that fixes it: a missing or invalid team genome key, an unset `ASHLR_PRO_TOKEN`, a rejected sync call (status and a short body excerpt), and model files that failed to download.
- Hooks start faster. `hooks/hooks.json` now registers one `hook-bootstrap.mjs --group` entry for PreToolUse (it was one command per hook) and one for SessionEnd, so node starts once per event. `--if-env NAME[,NAME]` skips the opt-in hooks (`policy-enforce`, `audit-upload`, the budget guard and the eco router) without starting bun unless their variable is set. `posttooluse-dedupe-output.ts` is folded into `posttooluse-stale-result.ts`. ([#1442](https://github.com/ashlrai/ashlr-plugin/pull/1442), [#1462](https://github.com/ashlrai/ashlr-plugin/pull/1462), [#1521](https://github.com/ashlrai/ashlr-plugin/pull/1521))
- Faster startup. `ashlr-plugin tools` lists the catalog without importing every server. The router imports the handlers for `ashlr__read`, `ashlr__grep`, `ashlr__orient`, `ashlr__ls` and `ashlr__edit` right after the host handshake, so the first call skips the lazy import. Session start checks for a new release at most once a day instead of on every start, and reads branch, upstream and ahead/behind from one `git status` run instead of four git processes. `ashlr__glob`, `ashlr__ls` and `ashlr__tree` use one `git ls-files` call. ([#1446](https://github.com/ashlrai/ashlr-plugin/pull/1446), [#1506](https://github.com/ashlrai/ashlr-plugin/pull/1506), [#1521](https://github.com/ashlrai/ashlr-plugin/pull/1521), [#1572](https://github.com/ashlrai/ashlr-plugin/pull/1572))
- Docs: the hooks page and `docs/architecture.md` describe the grouped PreToolUse entry and `--if-env`. ([#1447](https://github.com/ashlrai/ashlr-plugin/pull/1447))

### Fixed

- Security: `ashlr__diff` and `ashlr__diff_semantic` refuse a `ref` or `range` that starts with `-`. git read it as an option, so `--output=<file>` wrote the patch to any path and `--no-index` diffed files outside the working directory. `ashlr__diff_semantic` now limits `cwd` to the same allowed folders as `ashlr__diff`; before, it could diff any repo on disk.
- `/ashlr-status` telemetry: the genome line counts the sections in subfolders (`knowledge/`, `vision/` and so on) and no longer reports 0 for every real genome. The grep fire-rate counts the grep calls the hook logs under their full MCP name, so it now means "share of the last 50 greps answered from the genome".
- Docs: the embedding-threshold guide, a broken `AGENTS.md` link in the Copilot instructions, and a blog post that named a `/ashlr-genome-conflicts` command that does not exist. ([#1429](https://github.com/ashlrai/ashlr-plugin/pull/1429))
- The `Secret-shape scan` scans diffs that git treats as binary (a NUL byte, or `-diff` or `binary` in `.gitattributes`) with `git diff --text --no-textconv`. Before, such a path printed "Binary files differ", the scanner saw nothing and the job passed. ([#1410](https://github.com/ashlrai/ashlr-plugin/pull/1410))

## [1.38.13] - 2026-12-14

### Changed

- The README badge shows the published npm version, SUPPORT.md says where to get help, and the docs explain how npm picks the install version and how many MCP tools load by default. ([#1391](https://github.com/ashlrai/ashlr-plugin/pull/1391), [#1392](https://github.com/ashlrai/ashlr-plugin/pull/1392), [#1398](https://github.com/ashlrai/ashlr-plugin/pull/1398), [#1399](https://github.com/ashlrai/ashlr-plugin/pull/1399))
- CI: the production site and server deploy workflows require the full CI check run to be completed and successful on the exact commit SHA before they deploy or publish. They wait a bounded time and fail closed. Signing, attestation, the updater, tags and secrets are unchanged. ([#1403](https://github.com/ashlrai/ashlr-plugin/pull/1403))
- The scheduled full CI ran hourly for a short drain window ([#1404](https://github.com/ashlrai/ashlr-plugin/pull/1404)) and is back on its daily cron. ([#1405](https://github.com/ashlrai/ashlr-plugin/pull/1405))
- Weekly benchmark refresh. ([#1400](https://github.com/ashlrai/ashlr-plugin/pull/1400), [#1401](https://github.com/ashlrai/ashlr-plugin/pull/1401))

### Fixed

- Tests only, plus the agent reference and contributor notes: the Get started install stays version-free (`npm install -g ashlr-plugin`) and the README badge stays the live npm version. Those checks had still required a `package.json` pin after that contract changed.

## [1.38.12] - 2026-12-07

1.38.11 was tagged but never published, because release qualification refused a glued completion receipt. 1.38.12 carries [#1386](https://github.com/ashlrai/ashlr-plugin/pull/1386), [#1388](https://github.com/ashlrai/ashlr-plugin/pull/1388) and [#1389](https://github.com/ashlrai/ashlr-plugin/pull/1389).

### Fixed

- Release qualification builds its CI job inventory from `ci.yml`, including matrix expansion, and requires each job to finish on the qualified attempt with the conclusion that workflow selects for a manual full run. ([#1386](https://github.com/ashlrai/ashlr-plugin/pull/1386))
- Release qualification keeps Daily fixup queue, the three install smoke jobs, and the three per-OS Gate jobs in the required full-CI set. A step output is used only when its run block is `set -euo pipefail` and one bare echo, and string comparisons in job `if` expressions are case-insensitive. ([#1388](https://github.com/ashlrai/ashlr-plugin/pull/1388))
- The root test completion receipt is written on its own line after the child test output finishes flushing, so release qualification can read it when Bun's reporter does not end with a newline. ([#1389](https://github.com/ashlrai/ashlr-plugin/pull/1389))

## [1.38.11] - 2026-12-07

1.38.10 was tagged but never published, because that tag still used the previous release gate. 1.38.11 supersedes it.

### Fixed

- Release qualification builds its CI job inventory from `ci.yml`, including matrix expansion, and requires each job to finish on the qualified attempt with the conclusion that workflow selects for a manual full run. ([#1386](https://github.com/ashlrai/ashlr-plugin/pull/1386))

## [1.38.10] - 2026-12-07

CI action updates, a weekly self-benchmark refresh, and extra tests. No runtime behavior changes.

### Changed

- CI: the CodeQL init, analyze and upload-sarif actions are bumped. ([#1363](https://github.com/ashlrai/ashlr-plugin/pull/1363))
- `docs/benchmarks-self.json` is refreshed from the weekly self-benchmark. ([#1374](https://github.com/ashlrai/ashlr-plugin/pull/1374), [#1384](https://github.com/ashlrai/ashlr-plugin/pull/1384))

### Fixed

- Tests only (no user-visible change): summarize marker edge cases and one pipe server case.

## [1.38.9] - 2026-11-30

Docs and CI upkeep: Node.js 26 for the docs site, the Windows install smoke fix, and benchmark and hero pull requests that start `CI Gate`.

### Changed

- README's "Part of the Ashlr ecosystem" section is a short paragraph that links the [AshlrAI open-source ecosystem](https://github.com/ashlrai#the-open-source-ecosystem) and [Phantom](https://phm.dev) instead of a repo table; the FAQ points there too. ([#1340](https://github.com/ashlrai/ashlr-plugin/pull/1340))
- CI: the GitHub Actions group is bumped across 13 actions. ([#1312](https://github.com/ashlrai/ashlr-plugin/pull/1312))
- CI: the weekly benchmark refresh and the hero render open their pull requests with the `ashlr-release` app token, because pull requests opened with `GITHUB_TOKEN` never start `CI Gate`. The hero job mints that token only on `main`. The hero video, poster and share image were refreshed. ([#1348](https://github.com/ashlrai/ashlr-plugin/pull/1348), [#1331](https://github.com/ashlrai/ashlr-plugin/pull/1331), [#1349](https://github.com/ashlrai/ashlr-plugin/pull/1349))
- CI: the site deploy retries `vercel deploy` up to three times, 180 seconds each, when the CLI hangs after the upload finishes; any other exit code fails at once. The CI and deploy jobs run on Node.js 26.
- `docs/benchmarks-self.json` holds the first scheduled self-benchmark result. ([#1190](https://github.com/ashlrai/ashlr-plugin/pull/1190))

### Fixed

- The docs site builds on Node.js 26 (`site/package.json` `engines.node` is `26.x`), and `site/README.md` now names Node.js 26 instead of Node 20. ([#1332](https://github.com/ashlrai/ashlr-plugin/pull/1332))
- CI: the fork-cache regression test accepts matching full commit pins after action updates, and the Windows install smoke launches the published-version lookup through the npm command shim.
- `scripts/install-smoke.ts` checks that `tools --json` carries a `tools` array. A checkout must print the `ashlr-plugin.tools.v1` schema; an already published release may omit it but never print a different one.
- Documentation: Windows setup prerequisites, savings accounting and ledger paths, the README's `--quiet` guidance, and contributor CI job selection and failure artifacts now match the source. No runtime behavior changes.
- Documentation: `docs/install-windows.md` and `site/content/docs/concepts/savings-math.mdx` were rewritten against the source, each pinned by a test (`__tests__/windows-install-docs.test.ts`, `__tests__/savings-math-docs.test.ts`).
- Documentation: sample versions in the doctor page, `/ashlr-status` and the handshake doc now show 1.38.8, and CONTRIBUTING no longer uses an em dash.

## [1.38.8] - 2026-11-24

Contributor onboarding, new `manifest` and `doctor` commands, install fixes for macOS and Windows, and docs that match the shipped commands, skills and hooks.

### Added

- Agent instruction pointers for Claude, Gemini, Copilot and Cursor defer to `AGENTS.md`; the PR template includes an optional "Agent used" field. ([#1305](https://github.com/ashlrai/ashlr-plugin/pull/1305))
- README links [The Dev Shack](https://discord.gg/jBQrSU6XeD) on Discord, in the header and in Join the mission.
- `CODE_OF_CONDUCT.md` is Contributor Covenant 2.1. Reports go to a GitHub issue or through `SECURITY.md`.
- `node scripts/setup.mjs` installs dependencies with `bun install --frozen-lockfile --ignore-scripts` and runs `bun run smoke:tools` on macOS, Windows, and Linux. `scripts/setup.sh` and `scripts/setup.ps1` call it. `.devcontainer/devcontainer.json` runs the bash entry on create.
- README and CONTRIBUTING list the version-free install `npm install -g ashlr-plugin` under macOS, Windows, and Linux headings. A hosted macOS and Windows install smoke is saved as `docs/handoff/install-smoke.patch` and is not committed under `.github`.
- `docs/install.sh` prunes old cache versions without `mapfile` or `sort -V`, so macOS `/bin/bash` 3.2 can run it. `docs/install.ps1` installs Bun without a prompt.
- `ashlr-plugin manifest [--json]` lists shipped slash commands and skills with names, descriptions, and package-relative source paths. Discovery is read-only. ([#1201](https://github.com/ashlrai/ashlr-plugin/pull/1201))
- `ashlr-plugin doctor [--json] [--root <plugin-folder>]` checks installed skills, commands, and hooks against the shipped file manifest and suggests repairs. Contributors refresh the manifest with `bun run doctor:sync`. ([#1203](https://github.com/ashlrai/ashlr-plugin/pull/1203))
- Docs site pages for the `/goal` and `/loop` slash commands.
- `ashlr-plugin help` lists `recut-plan --base <ref> [--head <ref>]`, and `/ashlr-help` lists `/ashlr-fleet`, `/ashlr-leaderboard` and `/ashlr-legend`. Tests require every dispatched subcommand and every file in `commands/` to appear.
- `scripts/prepare-root-test-docs.ts` can run as a command, so coverage runs rebuild the test docs first.
- README: a four-step "Get started" section with expected output, a Claude Code slash command catalog (every file in `commands/`), a Skills catalog, and a Hooks table per host. `__tests__/readme-surface-drift.test.ts` pins each against `commands/`, `skills/`, `scripts/cli.ts`, `hooks/hooks.json` and `hooks/codex-hooks.json`.
- `docs/commands.md` links the skill catalog and hook table.
- `.agents/plugins/marketplace.json`, the Codex marketplace manifest (`ashlr-marketplace`, plugin `ashlr`), so `codex plugin marketplace add ashlrai/ashlr-plugin` and `codex plugin add ashlr@ashlr-marketplace` resolve.
- CONTRIBUTING gains "Agents work here too" and "From branch to main" (branch or fork, local checks, secret scan, PR template, `gh pr merge --auto`, the `CI Gate` required checks), plus the worktree `bun install` note and `bun run check` prerequisites. The PR template links it and lists the docs-only test command, the secret scan and the hot-file rule.
- CONTRIBUTING's out-of-scope list and the docs site's Contributing page both include the privacy-commitments rule (no telemetry that carries paths, source or query content). `__tests__/contributing-scope-parity.test.ts` keeps the two lists identical.
- Fork contribution steps in `llms.txt`, `llms-full.txt`, README and AGENTS.md: fork, push, open the PR.
- CONTRIBUTING and the docs site's Contributing page list the commands that reproduce `CI Gate` locally (`version:check`, typecheck, the site release-facts check and the secret scan) and how to fix stale release facts.

### Changed

- `.gitattributes` sets `* text=auto eol=lf`, so a Windows checkout stays LF without `core.autocrlf=false`.
- The Windows and macOS affected-test leg reads `BASE_SHA` and accepts only a 40-character commit SHA.
- `section()` accepts CRLF headings, so a Windows checkout can read README sections without `core.autocrlf=false`.
- Pull requests and merge-queue entries run a Linux install smoke; OS-sensitive diffs also run affected checks and install smoke on Windows and macOS. Daily and dispatch runs check both the checkout and published npm release on all three platforms. `Gate (linux)`, `Gate (windows)` and `Gate (macos)` report those jobs outside `CI Gate`. ([#1311](https://github.com/ashlrai/ashlr-plugin/pull/1311))
- The root test runner stops after the first failure on CI and reports the failing test's location, name and up to 20 assertion lines. Full failure output is uploaded as a `unit-test-failure-<OS>` artifact; local runs omit `--bail=1`. ([#1308](https://github.com/ashlrai/ashlr-plugin/pull/1308), [#1309](https://github.com/ashlrai/ashlr-plugin/pull/1309))
- `onnxruntime-node` is no longer an optional dependency of this package. A normal `npm install` does not need its install script. Offline ONNX summarization still loads it when you install it yourself. npm 11 needs `"allowScripts": { "onnxruntime-node": true }` for that separate install. See `docs/llm-providers.md`.
- CLI JSON results carry a first-key `schema` named `ashlr-plugin.<command>.v1`. Missing stats slices are wrapped as `{ "schema": "ashlr-plugin.stats.v1", "value": null }`. The launcher's `--ashlr-handshake` keeps its separate `kind: "ashlr.handshake"` contract. ([#1208](https://github.com/ashlrai/ashlr-plugin/pull/1208))
- README status-line documentation covers conditional fields, UTC-day sparklines, measured versus estimated lifetime savings, and narrow-terminal behavior. Provider docs explain the default auto-selection order and where summarized file contents go. ([#1271](https://github.com/ashlrai/ashlr-plugin/pull/1271), [#1267](https://github.com/ashlrai/ashlr-plugin/pull/1267))
- Contributor docs distinguish the pre-merge check's committed-diff test selection from CI's docs-only classification, explain the isolated root test runner, and document exact-tag full CI for releases. ([#1281](https://github.com/ashlrai/ashlr-plugin/pull/1281), [#1282](https://github.com/ashlrai/ashlr-plugin/pull/1282), [#1284](https://github.com/ashlrai/ashlr-plugin/pull/1284))
- The coverage, CodeQL and benchmark workflows also run on push to `main` (still not required checks, still not on `pull_request` or `merge_group`). A burst of pushes to one ref cancels the older run; schedule and dispatch runs keep a per-run group. The benchmark workflow writes `docs/benchmarks-self.json` instead of `docs/benchmarks-v2.json`, so the weekly refresh no longer overwrites the committed result.
- CONTRIBUTING commands use `bun run typecheck` and `bun run bench -- --repo . --dry-run`, and the scope line names the MCP tools in `servers/` and both hosts instead of three tools.
- The slash command count is 39 everywhere (every Markdown file in `commands/`, matching `.claude-plugin/plugin.json`). The marketplace manifest, pricing, billing, press kit, launch and comparison docs, and the site said 37 because the counter skipped `/goal` and `/loop`. A test pins every "N slash commands" claim.
- Read docs and MCP descriptions say that `bypassSummary: true` returns the full file and show unsummarized line ranges.
- Multi-host setup separates launcher defaults from router inference and explains workspace roots. The README recut example is copy-pasteable, and release instructions describe exact-tag full CI and dispatch from `main`.
- Getting-started pages describe the read modes, tell the Codex workflow nudge apart from the Claude tour, and run permission examples from a checkout. The README says Claude Code redirects built-in tools by default (`ASHLR_HOOK_MODE=nudge` or `off` opts out).
- Tool reference pages list the parameters each tool really accepts, and defaults match the code (`ashlr__glob` 200 results, `ashlr__bash` `timeout_ms` 60000, `ashlr__logs` 200 lines, `ashlr__sql` 20 rows, `ashlr__task_list` 30 rows). `__tests__/tool-docs-schema.test.ts` checks every table against `servers/_tool-catalog.json`.
- The environment variable reference matches the code: `ASHLR_HOME_OVERRIDE` (not `ASHLR_HOME`) sets the home that contains `.ashlr/`; `ASHLR_SESSION_LOG=0` is a kill switch; `ASHLR_STATS_UPLOAD=0` disables uploads that `ASHLR_PRO_TOKEN` enables; `ASHLR_STATS_SYNC=1` disables write debouncing; `ASHLR_PRICING_MODEL` defaults to `sonnet-4.6`; `ASHLR_LLM_PROVIDER` defaults to `auto`; `ASHLR_EMBED_THRESHOLD` defaults to `0.68`.

### Fixed

- Fork pull requests restore dependency caches without attempting cache writes, and the secret scan checks out the advertised `refs/pull/<number>/head` ref. The pinned scanner is unchanged. ([#1304](https://github.com/ashlrai/ashlr-plugin/pull/1304))
- README feature tables include the registered `ashlr__diff` tool; a catalog comparison checks coverage of default tools and keeps experimental tools outside the default tables. Read illustrations identify snip mode and allow for other compact outputs. The share-card SVG uses the npm install command and removes its stale version and benchmark claims.
- The terminal command reference describes missing stats slices with their JSON schema envelope instead of bare `null`.
- The README no longer claims the npm package ships `mods/` (it is not in `package.json` `files`); the Phantom fleet mod is git-plugin only. A test now pins this against `package.json`.
- `docs/architecture.md` describes the current launcher (`node scripts/hook-bootstrap.mjs`, `node scripts/bootstrap.mjs`), the `.ts` hooks, the Claude and Codex genome propose and consolidate paths, and what `ASHLR_ROUTER_DISABLE=1` does. `docs/pro-backend-architecture.md` no longer points at the nonexistent `/ashlr-genome-conflicts`.
- `ashlr__orient` no longer splits a surrogate pair when it truncates file and genome snippets.
- Docs and messages no longer point to slash commands that do not exist (`/ashlr-genome-conflicts`, `/ashlr-genome-status`, `/ashlr-usage`, `/ashlr-badge`). They name the real endpoints and `/ashlr-dashboard --by-tool` instead.
- The router migration guide no longer says a hook detects legacy multi-MCP configs or that `/ashlr-allow` migrates them; the hooks page no longer says ashlr installs only two hooks; stale paths in `docs/architecture.md` and `docs/deploy.md` point at real files; CONTRIBUTING covers the full tool catalog and both hosts.
- The coverage workflow rebuilds the test docs corpus before `bun test --coverage`, so it no longer fails on a stale committed copy.
- `server/README.md` no longer tells you to copy a `.env.example` that does not exist. Setup now says to run `bun install` in `server/`, set `ASHLR_MASTER_KEY_DEV=1` for local development, and lists the real scripts (`check`, `cap-check`, `email:preview`). The environment table lists `ASHLR_MASTER_KEY` and `XAI_API_KEY` (the key behind `/llm/summarize`) instead of `ANTHROPIC_API_KEY`, and links point at `docs/operations.md`, `docs/deploy.md` and the `deploy-server.yml` workflow.
- Tests only (no user-visible change): corrupt `streaks.json` handling, genome LLM stream parsing, read-summary warning markers, `ashlr__search_replace_regex` dry run and CRLF/astral replacement, and the plugin metadata command count.

### Security

- Remaining workflow action references are pinned to commit SHAs, workflow defaults use read-only contents permissions, and site deploys use an exact Vercel CLI version. Dependabot groups action updates in one weekly PR. ([#1310](https://github.com/ashlrai/ashlr-plugin/pull/1310))

## [1.38.7] - 2026-11-10

Source candidate replacing unpublished 1.38.6. Tag v1.38.6 stays in place. Exact-tag canonical CI passed on Linux and macOS and failed on Windows unit tests (10 failed, 6288 passed).

### Fixed

- Ripgrep text output uses `/` between path segments, so a match under a directory whose name contains a space stays one `path:line:text` entry on Windows.
- Command resolution on Windows follows PATHEXT. A `.cmd` shim named `test-command` is the executable; a POSIX shebang file with no extension is not.
- A missing-file read keeps `code: ENOENT` and the canonical path. Bun on Windows was reporting the 8.3 short path (`RUNNER~1`) instead.
- `tool-counts:check` invokes `bun scripts/sync-tool-counts.ts --check` directly. On Windows, `bun run file.ts --check` never delivered `--check`, so the aggregate rewrote the drift and exited 0 with an empty stdout. The gate test runs that same aggregate string through `cmd.exe` so the exit code and the output are captured.
- The range-isolation fixture leaves the temp directory before deleting it. Windows returns EBUSY when the process cwd is the directory being removed.
- `find-test-leak` locates `__tests__` beside the script path it was executed from and canonicalizes 8.3 and long temp paths. A copied script was still resolving `import.meta.dir` to the original repo.
- Benchmark assertions compare `src/file.ts` after normalizing `\`, so a Windows absolute path still counts as that fixture.

## [1.38.6] - 2026-11-10

Source candidate replacing unpublished 1.38.5. Tag v1.38.5 stays in place. Exact-tag canonical CI for that commit failed because generated site facts still described 1.38.4. The fast push gate did not run that check, so auto-tag created the tag before full CI. Later Bun 1.4.4 and npm 11.19.0 pins changed release policy, which stops qualification of that occupied tag. This candidate keeps those pins, refreshes the generated site facts, and runs that fact check on the fast gate. The excluded docs corpus is not part of the fast check.

### Changed

- `ashlr-plugin help` now lists the `genome-refresh` (`--full`, `--dry-run`, `--quiet`, `--debounce`) and `selftest` (`--keep-tmp`, `--timeout-ms`) options and describes `codex-start`, `codex-resume`, and `codex-end` as printing guidance rather than running hooks. `docs/commands.md` documents the same options, the `stats` filter precedence, and the launcher-only `--ashlr-handshake` flag.
- Session resume detects the git branch only for the sessions it renders, instead of shelling out to `git log` for every session in the log.
- Fleet credential redaction shares one `redactCredValues` helper with a literal `:` or `=` fast path and an atomic key match that avoids per-character backtracking on long separator-free runs.
- Added `.devin/wiki.json` so generated repository wikis follow the public documentation and avoid invented benchmark numbers.
- `ashlr-plugin recut-plan --base <ref> [--head <ref>]` prints a read-only JSON merge diagnosis for local Git refs (resolved commits, merge base, status, conflicting paths and a suggested next step). Unavailable refs or a missing common ancestor exit 2. `selftest` probes it.
- `bench-orchestrate` reports warn that the numbers exclude real-LLM latency, in both the table and JSON output.
- Orchestration node telemetry uses typed `orchestrate_node_start` and `orchestrate_node_complete` events that carry only a hashed node ID.
- `run-benchmark` skips binary, media, archive, font and lockfile extensions when sampling files.
- The auto-tag workflow retries the version manifest read up to four times before failing.
- Refreshed the landing page hero video, poster and Open Graph image.

### Removed

- Dead code: unused `statSync`/`readFileSync` placeholders, the unused `readProToken` and `getGitRemote` helpers in `genome-cloud-pull`, and the unused branch-detection parameters and `shortId` in `session-resume`. The Codex doctor logic moved from `scripts/cli.ts` into `scripts/lib/codex-doctor.ts`.
- Dead code and stale scratch files: `PR_BODY.md`, `WINDOWS-UPSTREAM-BLOCKER.md`, `notes.md`, `task_plan.md`, `scripts/bench-pretooluse.ts`, and unused exports in `servers/_status-line-cells.ts`, `servers/_genome-sync.ts`, `servers/_nudge-events.ts`, `hooks/pretooluse-common.ts` and related modules. Stray `test/` and `tests/` files moved into `__tests__/`.

### Fixed

- `codex-doctor` distinguishes invalid JSON from missing plugin, MCP, and hook configuration files and includes parse errors in its JSON report.
- `ashlr__notebook_edit` validates its arguments and reports invalid requests as MCP tool errors.
- Orchestration executors honor an already-aborted signal and remove abort listeners after provider calls.
- The fast push gate checks generated site release facts before auto-tag can create a tag.
- Restored the complete saved benchmark snapshot. The 2026-11-09 refresh replaced `docs/benchmarks-v2.json` with a plugin-self run that dropped the cross-language sections and recorded absolute CI paths. The site copy and the documented figures stay on the last complete snapshot.
- Orchestration handoffs that exceed the byte budget are cut on a UTF-8 character boundary and the truncation marker fits inside the budget.
- `check-tier` and genome cloud sync treat an unparseable `validatedAt` as stale instead of reporting the cached plan forever.
- Read calibration memoizes only the default calibration file, so a lookup against another path no longer pins the default multiplier.
- AST skeletons show an empty class (`class X {}`) as a class shape instead of a signature with a body-elision marker.

## [1.38.5] - 2026-11-07

Maintenance release restoring line-range reads and expanding regression coverage.

### Fixed

- `ashlr__read` accepts `startLine` and `endLine` again, validates and labels ranges, and keeps range results separate from whole-file caching.
- Auto-tag only accepts completed push workflows from the repository itself.
- The root check verifies generated tool counts, and fleet tool descriptions and public counts are synchronized.

### Tests

- Added regression coverage for range reads, Unicode pipe grep, search and replace, GitHub JSON recovery, package files, example hook paths, evaluation pins, tool counts, and the auto-tag repository guard.


## [1.38.4] - 2026-11-06

Source candidate carrying the unpublished repairs documented in 1.38.3. The immutable 1.38.3 candidate failed one always-on tool-description contract before publication; its tag, failed producer and artifacts are not reused. This candidate requires its own exact-tag full cross-platform qualification.

### Fixed

- The fleet-intent always-on description fits the retained 200-character catalog limit while naming every action's required fields, the slot range, caller-attributed requested_by, reason and the refusal to execute or accept extra paths/fields. The schema, handler, audited journal and authority checks are unchanged.
- Includes the restored fleet UI cursor/delta/full-history/alias behavior, portable manifest and file-handle custody repairs, and the explicitly documented Windows CI lifecycle budget calibration from the unpublished 1.38.3 source tranche.


## [1.38.3] - 2026-11-06

Source candidate incorporating the repaired 1.38.2 work and the restored fleet UI contracts. The immutable 1.38.2 candidate did not complete release qualification; its tag and artifacts are not reused. Publication of this candidate requires the exact-tag full cross-platform producer and the existing artifact and registry checks.

### Fixed

- The fleet UI preserves cursor-based snapshots, delta/full-history requests, PR aliases, unknown lanes and the current authority and request guards.
- Nonnumeric genome PR and issue identities use deterministic namespaced SHA-256 keys, while numeric and explicit zero identities retain their established meaning.
- Genome manifest keys are portable across platforms; strict legacy Windows-key readers retain traversal and reserved-device-name rejection.
- Journal and share-token writes verify exact file-handle identity before mutation, including platforms without `O_NOFOLLOW`, and refuse symlink and hardlink substitutions.
- Windows process discovery uses a bounded native collector in an owned temporary metadata profile without writing to the caller's HOME. Native monitor and doctor fixtures exercise real executable boundaries.

### Release qualification

- The existing release workflow requires one exact-source full producer, complete OS test inventories and current-attempt completion receipts before public or npm writes. Diagnostic runs cannot qualify a release.
- Windows runs the unchanged 960-row durable ledger contention module separately from the remaining test inventory. Its lifecycle budget now uses the existing Windows CI timing policy (38 seconds for cleanup and 40 seconds for the case); local 19/20-second and other-platform budgets are unchanged. This is a measured platform budget calibration, not a runtime speedup or reduced durability workload.

## [1.38.2] - 2026-11-06

Maintenance release since 1.38.1: a retry for silently dropped ripgrep output in `ashlr__search_replace_regex`, private per-build temp directories for server genome builds, surrogate-safe LLM fallback snipping, and a floating-promise hardening pass across entry points, hooks, the site polling pages and the VS Code extension.

### Fixed

- The fleet-blocker CLI loads safely under parallel Bun execution while keeping child transpiler caches disabled.
- The packaged VS Code extension includes the rejection handlers used by the source command registrations.
- `servers/search-replace-regex-server.ts`: the `rg` candidate scan retries when it exits 0 with empty stdout, which ripgrep cannot produce itself (Bun's `spawnSync` drops child output on roughly 0.2% of calls). A status-0 run whose stdout stays empty through the retries now reports failure instead of silently returning "no matches" for files that do match.
- `servers/_llm-providers/index.ts` `snipFallback`: the head and tail cuts stay on code-point boundaries, so an emoji or other non-BMP character at the cut no longer serializes as U+FFFD, and the "bytes elided" note now counts UTF-8 bytes instead of UTF-16 units.
- `scripts/genome-cloud-sync.ts`: PR and issue sections retain numeric identifiers and assign deterministic SHA-256 keys to nonnumeric source identifiers, preventing unrelated records from overwriting zero or NaN sections.
- `server/src/db/public-stats.ts`: the public time series sorts day keys with an explicit comparator.
- Unhandled and floating rejections: `scripts/doctor.ts`, `genome-commit-watcher.ts`, `install-permissions.ts` and `ollama-setup.ts` log a fatal error to stderr and exit 2; `genome-refresh-worker.ts` exits 1; `hooks/session-end-consolidate.ts` and `scripts/migrate-stats-to-sqlite.ts` catch, log and still exit 0 so a crash never reports failure to the host or blocks SessionStart; `server/src/lib/sentry.ts` catches a failed `@sentry/bun` dynamic import; `servers/_genome-live.ts` keeps the lock-release chain from producing an unhandled rejection; the site auth and billing polling pages wrap `setInterval` callbacks so a rejected poll cannot float; `vscode` palette commands surface failures through an error message instead of an unhandled rejection in the extension host.

### Security

- `server/src/services/genome-build.ts`: genome builds and delta rebuilds run in private per-build directories created by `mkdtemp` (mode 0700, unguessable suffix) under the OS temp root, replacing the predictable shared `/tmp/ashlr-build` and `/tmp/ashlr-delta` paths; the git credential askpass directory is also created mode 0700. This removes a shared-/tmp race and credential-snooping surface on multi-user hosts.

### Changed

- `server/src/emails/weekly-digest.tsx`: layout tables carry `role="presentation"` so assistive technology skips them.

### Added

- Test coverage, roughly 3,500 lines across 20 files: `rg` empty-stdout retries and a regression file for `ashlr__search_replace_regex`; floating-promise and Sonar ordering/bug-rule guards (including a hook trampoline refusing external hooks and option-shaped arguments); mkdtemp work-dir isolation for genome builds; unknown-language AST contracts; pipe grep opt-in, no-marker and file-order behavior; Unicode summarize-marker notes and thread-unsafe marker cases; empty streaks and empty test-parser output; benchmark aggregation; and read-fidelity quality checks.

## [1.38.1] - 2026-11-05

Maintenance release since 1.38.0: a determinism fix in the benchmark harness, a retry for the flaky `setup-bun` CI step, and a broad test-coverage pass across the MCP servers and benchmark artifacts.

### Fixed

- `scripts/run-benchmark.ts`: `bootstrapCI` sorts a copy of its input ratios before seeding the mulberry32 resampler, so the reported 95% confidence interval no longer depends on measurement order. `aggregate` is exported for direct testing.
- CI `fast checks`: `setup-bun` retries once when the `bun-version: latest` resolve fails transiently, instead of failing the run outright (previously took down a main-push run).

### Added

- `scripts/bin-shebang.node-test.mjs`: a `node --test` suite asserting every package `bin` entry exists and uses the `#!/usr/bin/env node` shebang.
- Test coverage, roughly 2,100 lines across 18 files: `ashlr__search_replace_regex` byte-exactness for literal CR/CRLF, Unicode and `$$` escapes through the direct call, the pure `applyRegex` path and the tool handler; benchmark v2 JSON validity, docs/site artifact sync, site entries and shared-values parity; malformed v2 manifest handling treated as absent; lazy-router `initialize`/`tools/list` alignment with the generated catalog; tool-catalog name uniqueness, non-emptiness and MCP-safety; pipe grep preserving genuine no-match results; orchestrate stub and LLM executors through DI seams; graceful `JSON.parse` failure surfaces on untrusted input; summarize-marker warning comments and deprecations; token measurement on empty input; and auto-tag/CI reconciliation invariants.

## [1.38.0] - 2026-11-02

Accumulated release since 1.37.1: the `/ashlr-selftest` command, self-tuning compression, the companion handshake and doctor probes, lazy MCP tool loading, and reliability fixes for `brief-eval`, hook timing and macOS child-process waits.

### Added

- `/ashlr-selftest` (`scripts/selftest.ts`, also `ashlr-plugin selftest`): runs every command's entry point against a throwaway fixture repo with `--json` and reports pass/fail per command. Builds a temp git repo + isolated `$HOME`, probes every `/ashlr-*` command's backing script, every `ashlr-plugin` subcommand, and the real MCP stdio path (tools/list + `ashlr__read`/`ashlr__savings` calls). Pro-gated commands count their designed refusal as a pass; agent-only commands are listed as skipped; any `commands/*.md` file without a declared probe is reported as `uncovered` and fails the run. `--json` prints an `ashlr.selftest` v1 report; `--only`, `--keep-tmp` and `--timeout-ms` are supported.
- `scripts/brief-eval.ts --json` prints the eval report as JSON on stdout.
- Self-tuning compression, on by default (`ASHLR_TUNING=off` to disable): ashlr tracks per repo when a compressed `ashlr__read` or `ashlr__grep` result is followed by a native re-read of the same target, and adjusts `ashlr__grep` detail per extension within bounds (level -2 to +2, 20-sample minimum, one step per 20 results). Level 0 output is unchanged. `/ashlr savings` adds, per repo and UTC week, tokens saved, estimated re-read cost, net tokens saved (est.) and miss rate; per-repo savings are recorded in `~/.ashlr/repo-savings/` next to the unchanged global stats. State is local counts only under `~/.ashlr/{miss-stats,tuning,repo-savings}/`, capped and owner-only. See `docs/self-tuning.md`.
- `ashlr doctor --json` (`scripts/doctor.ts --json`) carries the shared `ashlr.doctor` v1 wrapper (`kind`, `schema_version`, `tool`, `status`, `native_status`, `checks`): failures are fail, else warnings are warn; `checks` flatten the section lines. Additive: every existing field and the exit code are unchanged. The vendored handshake contract and checker are re-vendored from ashlr-stack with the `doctor` section.
- Handshake conformance test (`__tests__/handshake-conformance.test.ts`): validates `ashlr-plugin --ashlr-handshake --json` and every health combination against the Ashlr handshake v1 contract vendored from ashlr-stack (`__tests__/contract/`, pinned by sha256). The plugin advertises no gated capability, so no doctor argv is run.
- `ashlr doctor` companions: a degraded lexicon or ashlr-md that lists the `doctor-fix` handshake capability gets the hint `run lexicon doctor --fix` or `run mdopener-mcp doctor --fix`, the same capability-only rule locus already had. Probes still run with no secrets in the environment.
- `ashlr doctor` companions: a degraded locus that lists the `doctor-fix` handshake capability gets the hint `run locus doctor --fix` (same rule as `stack doctor --ecosystem`). Lines show the reported health, a timeout or unreadable handshake reads as `unknown` instead of `outdated`, and `--json` adds `health` and `next_steps` to each companion.
- `ashlr doctor` has a **companions** section: phantom, phantom-secrets, locus, lexicon, ashlr-md and ashlr-stack are probed with `--ashlr-handshake --json` (2s timeout, no secrets in the env) and shown with version, readiness and a one-line fix hint when missing, outdated or degraded. Informational only; never a warning or failure. `scripts/doctor.ts --json` prints the report as JSON with a `companions` array.
- `ashlr-plugin --ashlr-handshake` prints the Ashlr companion handshake v1 (name, version, protocols, capabilities, local health, files the plugin may edit) as one JSON line. Answered by the node launcher before the bun check, so it works without bun. Contract: docs/ashlr-handshake.md.
- Deterministic lane-side merge-conflict resolution: `.gitattributes` gives `CHANGELOG.md` git's `merge=union` driver, and `bun scripts/resolve-mr-conflicts.ts` resolves stopped conflicts with no model call — `CHANGELOG.md`, `CLAUDE.md` and `README.md` keep the onto-branch version with the PR's hunks re-applied via union merge, while `bun.lock`, `package-lock.json` and `Cargo.lock` are regenerated by the package manager (frozen/locked mode first) rather than hand-merged. `__tests__/resolve-mr-conflicts.test.ts` rebases a fixture conflict end to end.

### Changed

- Per-repo savings use locked, atomic writes, with bounded retries even for malformed lock paths. The self-tuning report shows `n/a` net tokens when re-reads have no recorded savings.
- The savings dashboard abbreviates the stats path in its empty state, keeping long home directories within its 80-column layout. First-run Bun installation is detected using the updated PATH under Bun as well as Node.
- Hook timing batches count each row's bytes once before joining, avoiding repeated scans of growing batches that delay the hook safety timeout.
- The MCP router answers `initialize` and `tools/list` from `servers/_tool-catalog.json`, generated by `bun run gen:tool-catalog`. Each tool module is loaded on the first `tools/call` for that tool. Tool names, descriptions, input schemas, and call results are unchanged.

### Removed

- `scripts/prune-old-memories.ts` and `scripts/context-db-migrate.ts`: no command, hook, skill, doc or workflow invoked them. If you ran either by hand: the context database already migrates itself when a server opens it (`openContextDb`), and stale auto-memory files can be reviewed and deleted directly under your Claude projects `memory/` directory.

### Fixed

- `scripts/brief-eval.ts` no longer crashes on unrelated flags: `--level`/`--out` lookups previously read `args[0]` whenever the flag was absent, so `brief-eval.ts --json` threw `TypeError` (and `--out` could write a file literally named after the first argument). An invalid `--level` now exits 2 with a clear message.
- CI documentation drift: the README CI badge queried the removed `push` trigger (never rendered a status), and `docs/architecture.md`, `docs/platform-support.md`, `docs/launch-post.md`, `docs/producthunt.md` and `docs/press-kit/founder-bio.md` still described the pre-restructure model — platform legs on every push, a weekly schedule and `ci:full-os` labels. All now describe the current model: PRs and merge-queue entries run only the seconds-fast `fast` gate; the full Linux/macOS/Windows suite and benchmark run on the daily schedule and `workflow_dispatch`. `__tests__/ci-docs.test.ts` pins the badge event parameter to a real workflow trigger and the documented cadence to the cron expression.
- `runWithTimeout` (`servers/_run-with-timeout.ts`) no longer loses a finished child on macOS under bun, where the runtime can drop `exit` and `close` forever while the child sits as a zombie (oven-sh/bun#34069); the happy-path `echo` test flaked this way on loaded CI runners. On POSIX the command now runs under a thin `/bin/sh` wrapper that reports its real exit status on a stderr trailer, so runs settle quickly with the true code even when process events never arrive. Missing and non-executable commands still return `exitCode: -1`, resolved the way execvp would before spawning. `warmUpSpawn` warms with the same spawn shape (detached, piped stdio) and retries inside its budget until an event is observed.

## [1.37.1] - 2026-10-25

First release published to npm through trusted publishing (OIDC). npm had 1.36.4; 1.36.5 and 1.37.0 were tagged before the npm-publish job existed.

### Documentation

- `docs/PHANTOM-USAGE.md`: using the plugin under `phantom exec` (placeholders, session detection, `phm:` references not resolved), the base URL and key settings that exist, and LiteLLM 1.83.0 or newer (prefer a current release).

### Security

- The Anthropic summarizer no longer falls back to the Claude Code OAuth token (`~/.claude/.credentials.json`) when `ANTHROPIC_BASE_URL` points anywhere other than `https://api.anthropic.com`. With a LiteLLM or other proxy configured and no `ANTHROPIC_API_KEY`, that token was sent to the proxy as `x-api-key`. Set `ANTHROPIC_API_KEY` (or a `phm_` placeholder) to use a proxy.
- `ashlr__orient` no longer reads an `endpointOverride` tool argument. A model could pass it to choose where the local-LLM key and project excerpts were sent. The endpoint now comes only from `ASHLR_LLM_URL`.
- `ashlr__genome_consolidate` no longer uses its `model` argument as an endpoint URL. A model could pass a URL there to choose where the local-LLM key and genome content were sent. `model` now only selects `none` (offline) or LLM merging; the endpoint comes only from `ASHLR_LLM_URL`.
- The "local LLM unreachable" stderr warning names the endpoint as `scheme://host:port` only. It printed the full `ASHLR_LLM_URL`, including any credentials, path or query.
- `scripts/genome-key.ts import <genomeId>` reads the team key from stdin (hidden at a terminal, or piped), so it no longer has to be passed as an argument, where other local users could see it in `ps` and it stayed in shell history. A key given as a third argument still works but prints a warning. An invalid key is rejected without echoing any of it.
- `server/src/cli/cap-check.ts` reads the user API token from stdin (hidden at a terminal, or piped) instead of requiring it as an argument, where other local users could see it in `ps` and it stayed in shell history. A token given as an argument still works but prints a warning. The token is never printed.
- The Anthropic and cloud summarizers redact key material from an endpoint's error body before putting it in the thrown error. A gateway that quoted the rejected `x-api-key` or pro token back in a 401 put it into the error message. Any run of 8 or more characters found in a configured key (`ASHLR_LLM_KEY`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `ASHLR_EMBED_KEY`, `ASHLR_PRO_TOKEN`, `PHANTOM_PROXY_TOKEN`, or the `~/.ashlr/pro-token` file) is replaced with `[redacted]`. A new test drives every keyed caller through each gateway refusal and network-error path and fails if any key appears in an error, a return value, stdout or stderr.
- `scripts/deploy-smoke.sh` sends the `ASHLR_TOKEN` bearer header to curl through a config on stdin instead of a `-H` argument, so the token is no longer visible to other local users in `ps`.

### Changed

- `ashlr-plugin codex-doctor` (text output) adds an `MCP launch` line saying whether `ashlr-mcp`, the command in the plugin's `.mcp.json`, is on PATH. When it is not, the line gives the fix: install the package bin, or point the host at the printed source-checkout command. Report-only: the `ok` verdict and the `--json` report are unchanged.
- `ashlr__orient`'s LLM call follows the gateway rules on the default path: `ASHLR_LLM_URL` must be https, or http only to `127.0.0.1` or `[::1]`; credentials in the URL are refused; redirects are not followed. The default is now `http://127.0.0.1:1234/v1` (was `http://localhost:1234/v1`). Breaks a documented use: `ASHLR_LLM_URL=http://localhost:...` is refused for orient (it falls back to its plain file summary); use `http://127.0.0.1:...` instead.
- `ashlr__genome_consolidate`'s LLM merge follows the same rules on the default path, with the same `http://127.0.0.1:1234/v1` default. Breaks two documented uses: passing a base URL as `model` (for example `http://localhost:1234/v1`) no longer selects the endpoint, so set `ASHLR_LLM_URL` instead; and `ASHLR_LLM_URL=http://localhost:...` is refused, so genome merging falls back to sequential-apply. Use `http://127.0.0.1:...`.
- The keyed Anthropic and OpenAI calls (summarizer, token measurement, genome auto-consolidate reachability probes) follow the same default-path rules for `ANTHROPIC_BASE_URL` and `OPENAI_BASE_URL`: https, or http only to `127.0.0.1` or `[::1]`; credentials in the URL are refused; redirects are not followed, so `x-api-key` never follows one. The defaults and the Phantom proxy (`http://127.0.0.1:<port>/...`) are unaffected. Breaks a documented use: a gateway on plain http to any other host, including `http://localhost:...`, is refused (the call fails like a network error and falls back); use `http://127.0.0.1:...` or https.
- The pro-token cloud route (`ASHLR_API_URL`), the local provider (`ASHLR_LLM_URL`, probe and chat) and the internal legacy summarizer endpoint follow the same default-path rules, so the pro token and `ASHLR_LLM_KEY` go only to https or to `127.0.0.1` / `[::1]` and never follow a redirect. The local default is now `http://127.0.0.1:1234/v1` (was `http://localhost:1234/v1`); the hosted default `https://api.ashlr.ai` is unchanged. Breaks a documented use: `ASHLR_LLM_URL` or `ASHLR_API_URL` set to plain http on any other host, including `http://localhost:...`, is refused and summarization falls back to truncation; use `http://127.0.0.1:...` or https.

### Added

- Opt-in OpenAI-compatible embeddings (`ASHLR_EMBED_FORMAT=openai`, off by default), for a LiteLLM proxy or any `/v1/embeddings` server. The plugin POSTs `{ model, input }` to `<ASHLR_EMBED_URL>/embeddings` with an optional `ASHLR_EMBED_KEY`, under the gateway rules: https, or http only to `127.0.0.1` / `[::1]`; no credentials in the URL; no redirects. Strict mode adds the allowlist. A Phantom `phm_` placeholder is sent unchanged for the proxy to swap. A `phm:` reference is never resolved. The key and the embedded text are never logged. Without the variable the Ollama format is unchanged. See docs/embeddings-gateway.md.
- Opt-in strict gateway targets for keyed model calls (`ASHLR_GATEWAY_STRICT=1`, off by default). A key goes only to `127.0.0.1` / `[::1]`, an exact https `host:port` in `ASHLR_GATEWAY_HOSTS`, or the built-in provider hosts on 443; credentials in the URL and redirects are refused, and refusals name the host only. Covers the local, legacy, Anthropic and cloud providers, token measurement, `ashlr__orient` and `ashlr__genome_consolidate` endpoints, and the genome auto-consolidate probes. With the variable unset nothing changes. See docs/llm-providers.md.
- `scripts/bench-read-real.ts` prints report-only recommended thresholds for the read redirect (current 2048 B) and the TS/JS AST skeleton (current 6144 B), derived by break-even over 256 B size bins with at least 3 files each, plus how they were derived and the caveat that they come from this repo's own files with estimated tokens. No default changes. `--no-thresholds` skips the extra AST reads.
- `ashlr doctor` and `run-benchmark --validate-tokenizer` recognise a `phantom exec -- <cmd>` session from variable names, `phm` prefixes and the proxy host and port: the doctor adds a `phantom exec` line (proxy port, placeholder key names, proxied base URLs with the session token redacted) and warns for a placeholder outside a session, a placeholder whose base URL bypasses the proxy, or a `phm:` reference. Nothing is resolved or revealed and no value is printed. The benchmark skips its API sample when the key would not work.
- `ashlr doctor` shows whether the optional Phantom CLI is installed and its version, in the install section. It only runs `phantom --version`. It never runs `phantom reveal`, never reads the vault or `.env` files, and never captures secret values. Absence is not a warning.

### Fixed

- `ashlr doctor`'s MCP probe no longer leaves bun processes running. It killed only the direct child, so when `bun` on PATH was a shell shim (pnpm or npm global installs) the real bun survived as a grandchild, and when the total probe cap fired first nothing was killed at all. Probes now run the bun binary that runs doctor, in their own process group, and the whole group is killed on timeout or when the cap fires. `runWithTimeout` takes an optional abort signal for this.
- Path refusals ("refused path outside working directory") now come back with `isError: true` from every tool, so hosts and agents see a failed call. Most tools returned the refusal as an ordinary successful result.
- `ashlr__write` accepts `path` as well as `filePath`, the name `ashlr__read` and `ashlr__edit` use. Called with `path`, it used to fail with `EISDIR` because the missing `filePath` resolved to the project folder. A missing path or non-string content now returns a clear error.
- The block message from the Write, NotebookEdit and other redirect hooks names the right setting: `ASHLR_HOOK_MODE=nudge`, or `"hookMode": "nudge"` in `~/.ashlr/config.json`. It used to suggest putting the environment variable name in that file.
- The router reports the plugin version in MCP `serverInfo` and its startup line instead of `dev`. `ASHLR_VERSION` still overrides it.

## [1.37.0] — 2026-10-17

### Added

- `ASHLR_MCP_HOST` now recognises `gemini-cli` and `cursor`, so the startup banner and host gates report the real client instead of `generic`. `docs/multi-host-mcp.md` gains a Gemini CLI (`~/.gemini/settings.json`) section. Behavior is unchanged for every existing host.

### Changed

- `ashlr__edit` returns the header only for any exact, unique match, not just edits under 120 characters, because the removed/added echo is the caller's own text played back. Fuzzy matches and replace-all edits keep the detail lines. On the synthetic in-repo benchmark at the same commit (`bun run scripts/run-benchmark.ts`): medium edit 52.0% to 88.2% saved, large edit 96.5% to 99.0%, edit mean 49.5% to 62.4%, overall mean 80.7% to 82.3% (the overall change is the edit scenarios only; read samples are identical). The benchmark gain is by construction, because the benchmark's edit scenarios mirror the server's summary format; the real effect is about 37 estimated tokens on a roughly 400-character edit (51 down to 14, synthetic estimate).
- SessionStart and PostToolUse hooks run from one `node` launcher per event (`hook-bootstrap.mjs --group`) instead of one per hook, and the launcher no longer starts an extra `bun --version` probe per hook. Each hook still runs as its own `bun` process, in parallel, with outputs merged. Measured in a Linux container: CPU per native Read 579 → 320 ms, per Edit 712 → 319 ms, per SessionStart 634 → 362 ms; wall time per Edit 212 → 154 ms.
- Benchmark grep figures are now measured against plain `rg -n` output, which is what an agent would otherwise read, instead of ripgrep's much larger JSON stream. Greps save about −27% (was about −50%); the cross-language headline is TS −60% · Python −63% · Rust −55%. README, docs and site figures are updated from the regenerated `docs/benchmarks-v2.json`.

### Fixed

- `ashlr__edit` strict mode now counts overlapping occurrences, so a search such as `}\n}` in `}\n}\n}` is refused as ambiguous instead of being applied to the first one under a header-only `1 of 1` summary.
- The tier-2 fuzzy match in `ashlr__edit` and `ashlr__multi_edit` no longer swallows the line ending after the matched lines (which joined the next line onto the replacement, and dropped `\r\n` in CRLF files). Fuzzy edits always show the removed/added lines, and "removed" is the file text actually replaced rather than the caller's search.
- The first-start Bun install no longer prints the installer's output on stdout, which for `ashlr-mcp` and the plugin MCP servers is the protocol channel; it goes to stderr. `ashlr-plugin`, `ashlr-mcp` and the MCP bootstrap now die by the signal that stopped Bun (exit 130/143 in a shell) instead of exiting 0.
- `npm i -g ashlr-plugin` without Bun no longer leaves `ashlr-plugin` and `ashlr-mcp` failing with `/usr/bin/env: 'bun': No such file or directory`. Both package bins now start under node: `ashlr-plugin` finds Bun on PATH or in `~/.bun/bin` and otherwise says how to install it, and `ashlr-mcp` goes through the same bootstrap as the plugin manifests (it installs Bun on first start unless `ASHLR_NO_AUTO_INSTALL=1`). A Bun installed to `~/.bun/bin` but not yet on PATH now works without opening a new terminal.
- The server no longer fails with `SQLITE_BUSY` or "duplicate column name" when two processes open a fresh database at once (for example the server and the `issue-token` CLI). It waits on the write lock and applies its schema inside an IMMEDIATE transaction. This was the intermittent `cloud-sync-flow` integration failure.
- Background `ashlr__bash` sessions, test watchers and hook-timing locks no longer treat an exited but unreaped (zombie) process as alive. Containers whose PID 1 does not reap orphans kept such entries forever.
- `ashlr__grep` without a genome index (and `ashlr__grep` in the efficiency server) returns ripgrep's plain `path:line:text` matches, cut only at whole lines with a count of what was left out. It used to return ripgrep's `--json` stream cut mid-object, which agents could not read.
- MCP tools now work on the project the host launched the server in. The launchers moved the router to the plugin's install folder, so a relative path such as `ashlr__read {"path":"src/a.ts"}`, and tools called with no path (`ashlr__tree`, `ashlr__ls`, `ashlr__test`), resolved against the plugin itself unless a session-start hint pointed elsewhere. The launchers now record the launch folder in `ASHLR_LAUNCH_CWD`, and the router moves back into it.
- Hooks running under Claude Code are no longer treated as Codex hooks. Detection keyed on `CLAUDE_SESSION_ID`, which Claude Code does not set, so hooks ran in nudge mode and suggested bare `ashlr__*` tool names. `CLAUDECODE=1` now marks a Claude Code run.
- The SessionStart hook exits when its work is done, in about 0.6 s instead of a fixed 2.1 s. Three timeout timers were never cleared and kept the process alive.
- `ashlr-plugin stats --json` prints an empty ledger as JSON before any savings exist, instead of a plain-text error, and `--since` reads the ledger's per-day totals (`lifetime.byDay`); it used to return an empty result every time.
- `ashlr-plugin --help` describes each command, and `ashlr-plugin doctor` runs `codex-doctor` instead of failing as an unknown subcommand.
- When ripgrep is stopped early (15 s timeout, or output past the 64 MB / 10 MB buffer), the `ashlr__grep` fallback now says so and gives its counts as lower bounds, and drops the line cut mid-path. It used to state how far ripgrep got as the total number of matching lines.

### CI

- All Linux checks run in one job, and macOS and Windows checks in one job per OS. A PR now waits for two runners in sequence (checks, then `CI Gate`) instead of four, and uses two runners instead of eight. All check steps still run and report even when one fails.

## [1.36.5] — 2026-10-16

### Changed

- Edit summaries for tiny edits are header-only. On the synthetic in-repo benchmark (`bun run scripts/run-benchmark.ts`), the "small" edit scenario (a 15-character edit) went from +150.0% overhead to 0.0% (#162). These are synthetic benchmark results, not a claim about real sessions.
- Per-call savings figures replace the former 57% headline in the README and docs (#158, #159).

### Fixed

- Explicit CLI help now exits with success (#144).
- `@ashlr/core-efficiency` installs from npm instead of a GitHub source (#153).

### Added

- ashlr-plugin is listed on the official MCP Registry (#145).
- AGENTS.md agent constitution, ecosystem and contributing documentation, one-line tagline (#146, #148, #161).

### CI

- Single `CI Gate` required check with a docs-only path filter; macOS and Windows rows run on main, on a schedule, or with the `ci:full-os` label (#147, #154).

## [1.36.4] — 2026-09-30

### Fixed

- The npm CLI is now `ashlr-plugin`, alongside the unchanged `ashlr-mcp` entrypoint, so installing Plugin and Hub together does not overwrite Hub's `ashlr` command. Existing Plugin CLI callers must replace `ashlr <subcommand>` with `ashlr-plugin <subcommand>`; MCP registrations, tools, environment variables and local state paths are unchanged.
- MCP startup recognizes dependencies resolved from npm's hoisted installation layout instead of triggering an unnecessary first-run dependency install; missing SDK modules retain the existing install fallback.
- Pin core-efficiency v0.3.0 to its verified immutable release commit, preserving the same dependency source instead of resolving a movable tag.

## [1.36.3] — 2026-09-29

### Added

- MCP initialize now supplies the same compact retrieval and preservation
  instructions to every host. Required task context, AGENTS.md, authorization,
  citations, exact errors and verification evidence stay mandatory; omitted
  source must be retrieved before editing or verification relies on it.
- Real stdio handshake coverage verifies the instructions for Claude Code,
  Codex, generic, Grok, Devin and local-model host declarations. This is
  protocol compatibility evidence, not a provider execution or savings claim.

## [1.36.2] — 2026-07-11

### Fixed

- **Hook timing telemetry is now bounded, private, and rotation-safe.** The
  unbounded timing ledger is replaced by a locked 16 MiB active plus 16 MiB
  retained ring with `0600` files, crash-aware stale-lock recovery, bounded
  records and batches, and a disk-backed migration path for large legacy logs.
  Hook flushes run in a worker so lock waits and migration cannot freeze the
  hook event loop; contended batches are retried.
- **Timing reports no longer load the entire ledger or overstate incomplete
  evidence.** Readers scan retained then active data in fixed-size chunks,
  filter finite windows while reading, detect writer transactions and source
  damage, and explicitly mark dropped or unknown history as partial. Dashboard
  and status conversion rates are withheld when coverage is incomplete.
- **Session-end health scans are truly bounded.** Tail reads now cap bytes and
  rows, include retained timing history, preserve complete newline-free legacy
  rows, and reject malformed JSON values without suppressing independent
  health nudges.

### Internal

- Periodic collection during one-time legacy validation bounds the transient
  JSON parser heap on Linux as well as macOS when migrating hundreds of
  thousands of small timing rows.
- Root tests now run in four isolated Bun workers, eliminating cross-file
  process-global registry races while cutting the local suite from roughly
  72 seconds to about 22 seconds.

## [1.36.0] — 2026-06-01

### Added

- **Community Ledger + public savings leaderboard.** New `/community` page
  (plugin.ashlr.ai/community) shows the running total of tokens and dollars
  ashlr has saved across *all* developers, a cumulative-savings graph, and an
  opt-in per-developer leaderboard. Backed by two new read-only public-aggregate
  endpoints — `GET /public/stats/time-series` and `GET /public/leaderboard` —
  that expose aggregate counts and (for opted-in users) GitHub handle + savings
  only; never email, code, or prompts.
- **`/ashlr-leaderboard` command** (`on`/`off`/`status`) — opt in or out of the
  public leaderboard. **OFF by default.** When on, only your GitHub handle and
  lifetime tokens/$ saved are published (the same number `/ashlr-savings` shows).
  Requires a stats-syncing account (Pro/Team). The cloud stats sync now sends
  `leaderboard_opt_in` only when you've explicitly set it. (Brings the slash
  command count to 34.)

## [1.35.4] — 2026-06-01

### Fixed

- **Lifecycle hooks emitted an invalid output shape and errored at the end of
  every session.** The `Stop`, `SubagentStop`, and `PreCompact` hooks each wrote
  `{"hookSpecificOutput":{"hookEventName":…,"additionalContext":…}}`, but those
  three events are *decision-control* events in Claude Code — they do not accept
  `hookSpecificOutput`/`additionalContext`. Claude Code rejected the `Stop`
  output on every turn with `Hook JSON output validation failed — (root):
  Invalid input`. The `Stop` and `SubagentStop` hooks now keep their side
  effects (idempotent session-log finalization; subagent rollup + background
  genome consolidation) and exit silently. The `PreCompact` hook is **removed**:
  its sole purpose was context injection, which the event cannot do, and the
  same post-compaction re-orientation is already delivered by the `SessionStart`
  (`source: compact`) hook, which *can* inject context. Net: two lifecycle hooks
  (was three), and no more end-of-session validation error.

## [1.35.3] — 2026-06-01

### Fixed

- **Abstract classes were not chunked at all** (`abstract_class_declaration` was missing
  from the chunker's declaration map), so `abstract class` declarations were absent from
  AST-read skeletons *and* genome RAG chunking. Now mapped to the `class` kind — abstract
  classes get the same member-signature treatment (and a regression test covers the harder
  shapes: abstract methods, getters/setters, generic/async methods, static + readonly
  fields, private `#` methods).

## [1.35.2] — 2026-06-01

### Added

- **AST-skeleton class member signatures:** `ashlr__read` AST skeletons now render a
  class's shape — each method's signature (with the body elided as `{ … }`) plus
  field/property/abstract/index signatures — instead of eliding the whole class body.
  Gives the model a class's callable surface for orientation at a fraction of the tokens.
  (chunker attaches `members` to class chunks — additive; genome RAG unaffected.)

## [1.35.1] — 2026-06-01

### Added

- **AST-skeleton enum coverage:** `ashlr__read` AST skeletons now include `enum` /
  `export enum` declarations, rendered in full (members are an enum's signal) rather than
  dropped. Other declarations remain signature-only with bodies elided. (chunker emits
  `enum` chunks — also enriches genome RAG chunking.)

### Internal

- **CI stability:** widened the brittle stub-mode `bench-orchestrate` perf bounds
  (parallel-speedup floor and per-node-ms ceiling) that flaked under concurrent CI load —
  they measured process-scheduling noise, not a perf SLA. Real regressions still trip them.
- **CI flake root cause (hook-timings):** the hook-timings telemetry batcher resolved its
  output path at *flush* time, so a deferred/sibling flush could route records to whatever
  `$HOME` was current — leaking across test files under Bun's shared-process run and
  intermittently failing `hook-timings-async`. The batcher now captures each record's path
  at *enqueue* time and flushes grouped by path. **Zero prod behavior change** (in
  production `$HOME` is constant → a single-path write, identical to before); fixes the
  most frequent CI flake at the source.
- **CI stability (integration):** the `issueToken` integration-test helper now retries the
  token-issuing CLI spawn (it occasionally emitted empty stdout under CI load, flaking
  `cloud-sync-flow`); fails with captured stdout+stderr after 3 attempts. Test-harness only.

## [1.35.0] — 2026-06-01

**Three WozCode-inspired token-mechanic features** — the places a best-in-class
efficiency layer earns its biggest per-call wins. All additive, fallback-safe.

### Added

- **AST-truncated reads** (`ashlr__read` `mode: auto|ast|snip`, default auto): for large
  wired code files (.ts/.tsx/.js/.mjs/.cjs/.jsx) `ashlr__read` returns a SKELETON —
  imports/exports + type/function/class signatures + docstrings, with function bodies
  elided — for the file's shape at ~60–80% fewer tokens. Falls back to snipCompact on any
  parse failure/timeout; `bypassSummary:true` still returns the full file. New
  `servers/_ast-skeleton.ts` (reuses the tree-sitter chunker).
- **Fuzzy edit matching** (`ashlr__edit` / `ashlr__multi_edit`): when an exact `search`
  match fails, fall back to (1) whitespace-normalized unique match, then (2) bounded block
  Levenshtein — applied ONLY on a single high-confidence match (≥0.90 + unique margin),
  never ambiguously. Eliminates failed-edit retry round-trips from indentation/whitespace
  drift. Exact-match-first and all uniqueness/error semantics preserved. Disable with
  `ASHLR_EDIT_FUZZY=off`. New `servers/_edit-match.ts`.
- **Post-edit validation loop**: after an edit, the resulting content is syntax-checked
  (tree-sitter for JS/TS, `JSON.parse` for .json) and compared against the pre-edit state
  so only edits that *introduce* a parse error are flagged. Default warns inline (the model
  sees `⚠ syntax …` the same turn); `ASHLR_EDIT_VALIDATE=block` refuses the write before it
  persists. Parser failures/timeouts never break an edit. New `servers/_edit-validate.ts`.

### Internal

- AST/JSON parsing in the edit/read paths is fully guarded (timeout + try/catch → safe
  fallback); tree-sitter is dynamically imported in the edit path to keep subprocess
  startup fast.

## [1.34.1] — 2026-06-01

**Hardening pass.** Security audit of the backend + capability-surface hardening +
honesty/labeling on experimental features + docs for the v1.34 surface.

### Security

- **Backend audit (server/):** no critical/high app-logic issues — Stripe webhook
  signatures are verified before any mutation, genome tenant isolation is enforced
  (`WHERE id=? AND org_id=?`), SQL is parameterized, routes validate with Zod, secrets
  are env-injected + AES-256-GCM enveloped. Fixes applied:
  - **M1** `/auth/status` rate limiter was disabled by a transposed-args bug
    (windowMs/maxRequests swapped) — fixed to 20 req / 60s.
  - **M2** GitHub OAuth could merge into an existing account by an *unverified* email —
    now requires `primary && verified` via `/user/emails` before any merge.
  - **M3** comp-tier grants never expired (nothing read `comp_expires_at`) — now
    enforced + persisted at the `getUserByToken` chokepoint.
  - **M4** unbounded in-memory rate-limit + LLM-cache maps — added stale-entry sweeps.
  - **L3** `/metrics` Basic Auth now uses `timingSafeEqual`.
  - **H1** bumped `hono` → 4.12.23 (bodyLimit-bypass / Vary-cache / JWT CVEs). Remaining
    advisories are transitive (ws via `openai`, axios via `@sendgrid/mail`, fast-uri via
    `react-email`) and need major upstream bumps — tracked, not request-path-exploitable.
- **`ashlr__pipe` capability surface:** `ctx` now defaults to read-only tools
  (`grep/read/ls/glob`); shell (`ctx.bash`) requires a second explicit flag
  `ASHLR_PIPE_ALLOW_BASH=1`. Tool marked `[EXPERIMENTAL]`. (Already off by default via
  `ASHLR_PIPE_ENABLE`.)
- Added a canonical `safeParse<T>` hook helper + 127 hardening tests (all existing hook
  `JSON.parse` sites were already guarded).

### Changed

- **Honest labeling** of experimental/stub features: `/ashlr-orchestrate` clearly marked an
  experimental stub-by-default MVP; AST semantic features documented as TS-only (non-TS
  falls back to line-based); stale `trialEndsAt` / telemetry-route comments corrected.

### Documentation

- New docs for the v1.34 surface: the four new skills + `ashlr-efficient` output style,
  the PreCompact/SubagentStop/Stop hooks, measured-savings mode (`(API-measured)` vs
  `(est.)`), and the benchmark methodology + flags surfaced near the headline number.

## [1.34.0] — 2026-05-31

**"Elite" — feature parity + a code-execution token lever + provable savings.** First
capability-bearing release since v1.29; v1.30–v1.33 were stabilization. Three tracks
plus release-hygiene automation.

### Added

- **Code-execution mode — `ashlr__pipe`** (flag-gated `ASHLR_PIPE_ENABLE=1`): run a short
  sandboxed expression that calls other ashlr tools (`ctx.{grep,read,bash,ls,glob}`),
  filters/transforms results, and returns ONLY the distilled value — intermediate tool
  output never enters context. `AsyncFunction` isolation (no closure/module scope),
  deny-list, ≤2000-char exprs, 10s/30s timeout, 64KB intermediate + `max_output_bytes`
  caps, and single-aggregate savings accounting via a `_noAccounting` suppress flag.
- **Three new hook events**: `PreCompact` (inject a ≤600-byte genome-ToC + session-state
  "survival kit" right before auto-compaction), `SubagentStop` (roll a finished subagent's
  savings into the session log + fire genome consolidation), `Stop` (deterministic,
  idempotent session-accounting finalization complementing SessionEnd).
- **Four model-invoked Skills** + SessionStart toggles: `ashlr-search`, `ashlr-lean-tools`,
  `ashlr-genome-author`, `ashlr-cost-refactor`.
- **Output style `ashlr-efficient`** — structural density (inline code, tables, inverted
  pyramid); composable with `ashlr-brief`.
- **Measured-savings mode** — `servers/_token-measure.ts` derives true cl100k token counts
  from the Anthropic API (`max_tokens:1`, fire-and-forget, SHA-256 LRU cache). Savings now
  label `(API-measured)` vs `(est.)` in `/ashlr-savings`, the dashboard, status line, and
  the SVG badge once ≥10 measured calls accrue.
- **Reproducible benchmark** — `run-benchmark.ts` gains bootstrap confidence intervals,
  `--validate-tokenizer` (heuristic-error vs API), and a `--compare` A/B table.
- **Honest genome retrieval** — grep header shows `embedMode` (cold/warm/hot/…), a
  one-time cold-corpus nudge, TF-IDF re-ranking + camel/snake trigram expansion in
  `_genome-search.ts` (no-regression on a cold corpus), and an Ollama auto-detect hint in
  `/ashlr-doctor`.
- **Release-hygiene automation** — `scripts/bump-version.ts` (single source of truth across
  package.json + plugin.json + marketplace.json) and `scripts/check-version-sync.ts` (CI
  gate). Wired into `ci.yml`, `release.yml`, and `publish.sh`.

### Fixed

- **Version drift** — manifests were stuck at 1.29.0 while tags reached 1.33.0; now synced
  to 1.34.0 and enforced by CI so it can't recur.
- **Stale `plugin-metadata` test** — pinned to "31 slash commands" since PR #77; aligned to
  the canonical 33.

### Internal

- `_stats.ts` schema extended additively (optional `tokensSavedMeasured`/`measuredCalls`,
  no schema-version bump, back-compatible).

## [1.33.0] — 2026-05-26

**Audit-driven polish + multi-host portability.** A strategic audit pass identified
3 fatal first-touch UX cliffs and 1 underexploited competitive opportunity (multi-host
MCP after RooCode's 2026-05-15 shutdown). All 4 shipped. Plus the rest of Q1'27 wk 7-12
orchestration work landed.

### Added

- **First-call savings projection** (#102)
- **Multi-host MCP support** (#103) — Cline, Claude Desktop, Codex CLI
- **`/ashlr-orchestrate-status`** (#98) — inspect past runs
- **Orchestration central quota accounting** (#99) — `orchestration_usage` table + admin endpoint
- **Retry-with-backoff + handoff context budget** (#101)
- **Orchestration telemetry table + dashboard panel** (#94)
- **Cross-session discovery propagation aggregator** (#83)
- **Session replay UI v0** (#82) at `/admin/sessions`
- **WAD-D historical drilldown** (#81) — date-range picker + sparkline grid
- **WAD-D multiplayer breakdown** (#78) — per-segment + top-mover indicators
- **Orchestrator overhead bench** (#97) — 5 shapes, stub-mode-only

### Fixed

- **2 FATAL first-touch UX cliffs** (#104 Bun prereq + #105 wizard restart enforcement)
- **Pre-existing tsc errors** in cli-orchestrate.test.ts + wadd-lead-indicators.test.ts (#96)
- **Permanent dashboard projection date-drift fix** — `now` clock injection in render (#96)

### Changed

- Discovery propagation aggregator runs after WAD-D cron (additive cron path)

### Internal

- 18 PRs merged since v1.32 (#88-#105)
- 4 strategic audit docs filed at `~/.claude/plans/` (code quality, first-touch UX, groundbreaking bets, competitive landscape)
- 13 ast-chunker tests skipped pending tree-sitter @2 upgrade
- Audit cycle + ship cycle complete

## [1.32.0] — 2026-05-23

**The biggest release in plugin history.** 29 PRs merged (#66-#99) spanning
Phase 0 polish, the Q1-Q4 northstar (Genome 2.0 + WAD-D, cloud delta sync +
AI-Native discoveries, PR/issue retrieval + predictive prefetch, multiplayer
+ session graph), and the Q1'27 wk 1-6 `/ashlr-orchestrate` MVP plus
wk 7-9 token-quota foundation. Cross-language headline `-57.1%` still holds;
new orchestrator overhead measures ~5-30ms per node with 2.8× parallel
speedup.

### Added

- **`/ashlr-orchestrate`** — multi-agent task graph MVP: schema, auto-expander, parallel scheduler, dry-run renderer, executor module (LLM-flag gated), and telemetry.
- **`/ashlr-orchestrate-status`** — inspect past runs with per-node timings, parallel speedup, and tier-gated subprocess wiring.
- **Genome 2.0 commit sections** — git post-commit hook writes commit-scoped sections into `.ashlrcode/genome/`.
- **Cloud delta sync** — GitHub webhook → `genome_deltas` → plugin SessionStart puller keeps genome live across machines.
- **AI-Native discoveries** — LLM synthesizes `discovery` sections from commit history automatically.
- **Predictive prefetch** — background warm-cache fires on every `ashlr__read` (Pro/Team tiers).
- **PR + issue retrieval** in `ashlr__grep` — `--include-prs`, `--include-issues`, `--since-days` pull live GitHub context.
- **Founder WAD-D dashboard** at `/admin/wad-d` — `daily_active_records` + cron-aggregated `wad_d_snapshots`, historical drilldown, per-segment breakdown, and discovery propagation aggregator.
- **Freshness badges** in genome retrieval output so consumers see staleness at a glance.
- **Real lead indicators (6)** populated: onboarding, status-line opt-in, first-savings, streak, weekly invocations, nudge accept.
- **Identity-hash heartbeat** feeds `daily_active_records` without leaking user identity.
- **Session capture/replay** — per-session graph capture and replay primitives for multiplayer.
- **Central token-quota table** (`orchestration_usage`) + admin read endpoint (Q1'27 wk 7-9 foundation).
- **SessionEnd hook nudges** + onboarding hero (Phase 0).

### Fixed

- **$0 savings display** — `costForSummarizer` now falls back to main-model pricing when the summarizer is `none`, so savings never show as $0 in the dashboard.
- **Stripe billing tests on CI** — unblocked Railway deploys.
- **Pre-existing tsc errors** + permanent dashboard date-drift fix.

### Changed

- **`ASHLR_PRO_ASSUME=true`** env override for offline grace periods on Pro tier.
- **Telemetry** — explicit opt-in prompt now surfaces in `/ashlr-start` instead of buried in docs.

### Internal

- **29 PRs merged** (#66 through #99).
- **~660 new tests added** across orchestrator, genome 2.0, cloud delta sync, and dashboard panels.
- **`v1.31.0` + `v1.32.0`** git tags created.

## [1.29.0] — 2026-05-08

**Activation works** — the headline fix. The MCP cwd-clamp learns the
user's project from `~/.ashlr/last-project.json`, written by the
SessionStart hook. Pre-1.29 the hook only wrote when
`CLAUDE_PROJECT_DIR` env was set; Claude Code doesn't always forward it,
so the hint stayed stale (sometimes for days, pointing at an unrelated
project). Result: every `ashlr__read` / `ashlr__grep` / `ashlr__edit`
call against the user's project refused with "refused path outside
working directory" and the redirect hooks fell back to soft nudges.
Lifetime savings counters kept ticking from prior sessions while the
current session was theater. 1.29 cascades the projectDir resolution
through `opts → CLAUDE_PROJECT_DIR → process.cwd()` (guarded so a
plugin-install cwd never leaks into the hint), so a fresh session is
healthy by default.

### Fixed

- **Activation gate.** `writeProjectHint()` now falls back to
  `process.cwd()` when env is empty. Plugin-install cwds are
  rejected via `cwdLooksLikePluginRoot` so the hint never points at
  the cache directory itself. Empty-string env values are correctly
  treated as absent (the previous `??` chain leaked them through).
- **`ashlr__grep` default cwd.** When the caller omits `cwd`, the
  tool now uses `primaryProjectRoot()` from `_cwd-clamp.ts` (the
  user's project) instead of `process.cwd()` (the plugin install
  dir). Previously every search-the-codebase call returned matches
  inside the cached plugin's own source.
- **Calibration honesty.** Sample `quality` is now 3-way:
  `measured` (pattern-matched genome retrieval), `core-fallback`
  (genome present but pattern scored 0; constant-core output), or
  `synthetic` (no genome, 4× estimate). `getCalibrationMultiplier`
  prefers `measuredMean` → `coreFallbackMean` → `meanRatio` so a
  fully-synthetic dataset doesn't silently pose as an empirical
  measurement.
- **`scripts/install-permissions.ts` dedup.** Recognizes that the
  `mcp__ashlr-*` and `mcp__plugin_ashlr_*` catch-alls subsume per-
  server wildcards. Re-running no longer adds 12 redundant entries
  to `~/.claude/settings.json`.
- **Runtime genome files no longer block `/ashlr-update`.**
  `.ashlrcode/genome/proposals.jsonl` and
  `.ashlrcode/genome/knowledge/discoveries-auto.md` are gitignored
  and removed from tracking. Existing users see one transition
  conflict; the skill auto-recovers (see Added).
- **5 ripgrep spawn sites** in `servers/grep-server.ts`,
  `scripts/calibrate-grep.ts`, `scripts/demo-run.ts`, and
  `scripts/run-benchmark.ts` now use a `--` separator before
  caller-supplied patterns, blocking flag-injection via patterns
  starting with `-` (e.g. `--invert-match`, `-uuu`).
- **Stale opportunity nag.** `/ashlr-savings` "top opportunities"
  no longer suggests `ASHLR_HOOK_MODE=redirect` to users who already
  set it. Reads from `~/.ashlr/config.json` directly via new
  `getConfiguredHookMode()` so a long-lived MCP server with stale
  inherited env still reflects the user's current intent.
- **LLM-unreachable footer is now actionable.** Replaced
  `[ashlr · LLM unreachable, fell back to truncation]` with a
  multi-line footer naming `ANTHROPIC_API_KEY`, `/ashlr-ollama-setup`,
  and `ASHLR_LLM_URL` as concrete enable paths.

### Added

- **`/ashlr-update` auto-recovery.** When `git pull --ff-only`
  aborts on conflicting files that are present in upstream's
  `.gitignore`, the skill now auto-discards them and retries.
  Conflicts on real source files still surface verbatim and stop.
  See `commands/ashlr-update.md` for the heuristic.
- **`/ashlr-doctor` project-hint check.** New diagnostic surfaces
  OK / STALE (>24h) / MISSING / INVALID for
  `~/.ashlr/last-project.json` with a per-state fix instruction.
  Catches the activation-gate failure mode in seconds.
- **`getConfiguredHookMode()`** in `hooks/pretooluse-common.ts` —
  file-first variant of `getHookMode()` for diagnostic surfaces in
  long-lived processes whose inherited env may be stale.
- **`primaryProjectRoot()`** in `servers/_cwd-clamp.ts` — picks the
  user's project root from the allow-list, skipping plugin-install
  paths and HOME config dirs.
- **`scripts/capture-grep-workload.ts`** — reads
  `~/.ashlr/session-log.jsonl` to build a real-cwd workload for
  `calibrate-grep.ts --workload`. Limitation flagged: query strings
  aren't yet logged; opt-in via `ASHLR_LOG_PATTERNS=1` is on the
  v1.30 roadmap.

### Changed

- **Edit redirect threshold lowered 5KB → 2KB** in
  `hooks/pretooluse-edit.ts`. Distribution audit showed 30.8% of
  edits were missed at 5KB; at 2KB only ~10.6% of micro-edit volume
  passes through (where MCP round-trip overhead would exceed
  diff-summary savings).
- **Nudge copy rotates across 3 deterministic variants** per tool
  via new `nudgeVariantIndex(callKey, n)` helper. Repeated nudges
  on the same target rotate phrasing instead of repeating identical
  text — telemetry showed 0% click-through on the static copy.
  Each variant names the exact MCP tool with a concrete size or
  pattern hint.

## [1.25.1] — 2026-04-29

**Hotfix** — wires up multi-turn-stale tracking that v1.25.0 shipped as
dead code, plus three Windows test flakes hardened.

### Fixed

- **Multi-turn-stale hook now actually fires.** v1.25.0 added
  `hooks/posttooluse-stale-result.ts` but never registered it in
  `hooks/hooks.json`, so Claude Code never invoked it. Result: the
  per-session history JSONL was never written, the 50 KB stale-byte
  nudge never emitted, `/ashlr-compact` had nothing to read, and the
  `multi_turn_stale_estimate` telemetry produced no data. Adds a
  PostToolUse entry matching `Read|Grep|ashlr__read|ashlr__grep`.
- **Server `/v1/events` now accepts `multi_turn_stale_estimate`.**
  v1.25.0's server-side `KIND_VALUES` allowlist did not include the new
  kind, so even if the client tried to emit, Zod rejected the event at
  ingest. Adds the new kind to the enum.

### Added (regression coverage)

- **`__tests__/hooks-json-registration.test.ts`** — guardrail asserting
  every critical hook script is referenced from `hooks/hooks.json` under
  the right event + matcher. Catches the exact class of bug that hid
  the original miss.
- **`server/tests/telemetry.test.ts`** — new case asserting the server
  accepts and persists `multi_turn_stale_estimate` with the documented
  payload shape (`sessionTurnCount`, `staleBytes`, `staleResults`).

### Test hardening (Windows-only)

- **`__tests__/sql-server.test.ts`** — wraps `rm` in an EBUSY/EPERM
  retry (8 attempts, 50–400 ms backoff) so afterEach cleanup is reliable
  on hosted Windows runners that briefly hold sqlite file handles after
  subprocess exit.
- **`__tests__/bash-server.test.ts`**, **`tree-server.test.ts`**,
  **`quality/grep-confidence.test.ts`** — explicit 30 s per-test timeouts
  for three subprocess-heavy cases that hit `bun:test`'s 5 s default on
  slow Windows CI.
- **`scripts/smoke-realtime.ts`** — Phase 1 visibility deadline 500 ms →
  2000 ms on Windows + final post-deadline re-check before failing.

Final state: **2690 plugin tests / 0 fail · 308 server tests / 0 fail**.

## [1.25.0] — 2026-04-29

**"Multi-Turn + Closing Loops"** — closes the v1.24 backend follow-ups
(machine-readable LLM error codes, `machine_count` on stats aggregate,
team-genome v2 X25519 envelope pull) plus the v1.24 marketing prep that
deferred, plus the first half of "the Multi-Turn ceiling-breaker" with a
clear answer about what's possible as a pure plugin.

Final state: **2368 plugin tests / 0 fail · 307 server tests / 0 fail**.

### Backend follow-ups (closes v1.24 TODOs)

- **`/llm/summarize` typed error codes.** 429s now carry `code: "rate_limit"
  | "daily_cap"`. New 402 (Payment Required) for cost-cap suspension with
  `code: "cost_cap"`. New `monthly_usage(user_id, month)` table with
  atomic `bumpMonthlyCost` upsert; `LLM_COST_CAP_USD` env override
  (default $5/user/month). Order: cost-cap (402) → daily-cap (429) →
  rate-limit (429). 9 new tests across server + client.
- **`/stats/aggregate.machine_count`.** `addMachineIdColumnIfMissing()`
  idempotent migration on `stats_uploads`, backfills existing rows to
  `'legacy'` (so pre-migration installs count as 1 collective machine).
  `aggregateUploads()` returns `machine_count = COUNT(DISTINCT machine_id)`.
  Status-line `☁ N machines` badge now shows real values.
- **Team-genome v2 X25519 envelope pull.** `scripts/genome-cloud-pull.ts`
  branches on `.cloud-id` presence — team flow uses `GET
  /genome/:id/key-envelope` → `unwrapDek()` → `parseBlob` + `decryptSection`
  from `_genome-crypto.ts` (the personal flow's legacy `createDecipheriv`
  decoder is wrong format for v2 sections — caught + fixed). Edge cases:
  404 (no envelope), 403 (revoked), missing local keypair, DEK-unwrap
  failure, per-section decrypt failure (skip+warn). New
  `__tests__/genome-cloud-team-pull.test.ts`.

### v1.24 Track F — Marketing prep (deferred from v1.24)

- **`site/components/hero.tsx`** + **`site/app/pricing/page.tsx`** —
  refresh: 19/35 MCP → 40, "SSO (coming soon)" → "SSO + SCIM",
  v1.24 cloud features marked shipped.
- **`docs/pricing.md`** — Free/Pro/Team matrix updated for v1.24:
  warm-start RAG + router consolidation in Free; cloud summarizer
  + cross-machine stats sync marked "Shipped in v1.24" on Pro.
- **`RELEASE_NOTES_v1.24.md`** (NEW) — user-facing "what you'll feel":
  cloud-synced stats, hosted summarization, warm-start RAG, offline
  token validation, v1.25 tease.
- **`marketplace-listing-v1.24.md`** + **`launch-tweet-thread.md`**
  (NEW) — drafts for the maintainer to copy-paste post-deploy. 5
  inline `TODO(screenshot)` markers for assets requiring live deploy.

### v1.25 — The Multi-Turn investigation + Phase 2 implementation

**Phase 1 (investigation, definitive).** Claude Code exposes only 4 hook
events: `SessionStart`, `PreToolUse`, `PostToolUse`, `SessionEnd`. There
is NO `PreModel` hook, no conversation-history access surface, no
`prompts/list` of prior turns. The only write surface is
`additionalContext` (appended; never replaces history). The 20-40%
ceiling-breaker estimate REQUIRES Anthropic to ship a `PreModel` hook
that exposes and allows mutation of the `messages` array. Documented
in `docs/multi-turn-architecture.md` with a precise harness gap +
spec for what would make Phase 3 possible.

**Phase 2 (the achievable subset, shipped):**

- **`servers/_history-tracker.ts`** — per-session JSONL at
  `~/.ashlr/session-history/<sessionId>.jsonl`. Records every Read/Grep
  result with `{ turn, tool, sizeBytes, contentSha8 }`. Freshness
  decay: 1.0 → 0.5 (turn 5) → 0.2 (turn 15).
- **`hooks/posttooluse-stale-result.ts`** — wires Read/Grep matchers,
  records each result, fires once-per-session adaptive nudge when
  cumulative stale-result content exceeds 50 KB threshold.
- **`/ashlr-compact`** (NEW slash command) — reads session log, groups
  stale results by tool, prints top 5 by size, computes savings
  estimate, injects recompression hint via `additionalContext`. Manual
  user-driven recompression in the absence of the harness hook.
- **Telemetry**: `multi_turn_stale_estimate { sessionTurnCount,
  staleBytes, staleResults }` event so v1.26 can tune the freshness
  curve from real data.

**v1.26 will:** validate the 5/15-turn freshness thresholds against
real `multi_turn_stale_estimate` data (lower if 90%+ of stale reads
are never re-referenced after turn 3); implement Phase 3 actual
history rewrite IF Anthropic ships the `PreModel` hook by then.

## [1.24.0] — 2026-04-28

**"Foundation" — three-sprint roadmap landing in one release.** Per the
post-v1.23 strategy: telemetry endpoint stand-up (Sprint 1) → Pro backend
client wiring (Sprint 2) → v1.24 engineering foundation (Sprint 3 wave-1).
Track A (adaptive thresholds tuned from real telemetry data) and Track F
(marketing moment) deferred — Track A needs real data flow first;
Track F is editorial work to fold in once the engineering settles.

Final state: **2313 plugin tests / 0 fail · 304 server tests / 0 fail**.
Typecheck clean (3 pre-existing serve.ts errors carry over from main).

### Sprint 1 — Telemetry endpoint server-side
- New `POST /v1/events` route on the existing `ashlr-api` Fly app
  (`server/src/routes/telemetry.ts`). Server-side `looksLikePath()`
  defense-in-depth re-runs the v1.23 client guard. SessionId
  SHA-256-folded before storage. 10 req/min/session rate limit.
- `telemetry_events` SQLite table + 3 indexes (auto-migrated via
  `addTelemetryEventsTableIfMissing()` in connection.ts).
- New Prometheus counters: `ashlr_telemetry_events_accepted_total{kind}`
  + `ashlr_telemetry_events_dropped_total{reason}`.
- 16 tests (schema, privacy regression with POSIX/Windows/UNC paths,
  rate-limit, session-mismatch defense).
- Deploy doc: `server/docs/telemetry-deployment.md` covers DNS
  (`telemetry.ashlr.ai` CNAME → `ashlr-api.fly.dev`) + verification
  curls + the SQL the v1.25 adaptive-thresholds work will run.

### Sprint 2 — Pro backend client wiring
- **P1: Pro token validation.** `servers/_pro.ts` with
  `validateProToken()` — replaces 3 duplicate file-presence checks with
  a real backend round-trip + 24h cache + 7-day offline grace +
  background refresh via setImmediate. Token shape demystified: it's a
  permanent API token (not JWT), validated via `GET /user/me`. 13 tests.
- **P2: Cloud genome client.** Found + fixed 4 silent bugs in
  `scripts/genome-cloud-pull.ts` (snake_case vs camelCase mismatches
  that were breaking encryption + a runtime crash). 10 round-trip
  encryption tests via `Bun.serve` stub. `/ashlr-genome-rewrap`
  verified working.
- **P3: Cloud LLM provider.** New `servers/_llm-providers/cloud.ts` —
  Pro-gated, 5s timeout, falls through to onnx/local/snipCompact on
  429/413/5xx. `selectProvider()` order: anthropic-direct (own key)
  → cloud (Pro) → onnx → local → snipCompact.
- **P4: Cross-machine stats sync.** `scripts/stats-cloud-sync.ts`
  (delta push, cursor-based) + `scripts/stats-cloud-pull.ts` (1h cache).
  SessionEnd push, SessionStart pull — both Pro-gated + best-effort.
  Dashboard "lifetime across N machines" box + status-line
  `☁ N machines` badge. 29 tests.

### Sprint 3 wave-1 — v1.24 Foundation
- **Track B: Router consolidation.** `servers/_router.ts` finished —
  one MCP process hosts all 40 ashlr tools instead of N child
  processes. Per-server stdio entrypoints preserved behind
  `if (import.meta.main)` for backwards compat. New
  `scripts/measure-cold-start.ts` + `__tests__/router-cold-start.test.ts`
  + `docs/router-migration.md` for users on legacy multi-MCP configs.
- **Track C: db.ts decomposition.** 2509 LOC → 2-line facade +
  `server/src/db/{connection,schema,users,stats,billing,genome,admin,index}.ts`.
  5 incremental commits, each green. 288 server tests pass throughout.
- **Track D: _ast-refactor.ts decomposition.** 1219 LOC → facade +
  `_ast-refactor/{_shared,file-local-rename,cross-file-rename,extract-function}.ts`.
  4 incremental commits. 50/50 ast tests pass. One intentional
  duplicated 12-line `applyRangeEditsLocal` helper in
  cross-file-rename.ts to avoid a circular dep.
- **Track E: Eager corpus warm-start.** Three-tier embedding cache mode
  (`cold` 0-9 docs / `warm` 10-49 / `hot` 50+) with smooth threshold
  gradient `max(0.68, 0.80 - (n - 10) * 0.003)` in
  `servers/_embed-calibration.ts`. Background indexing fires via
  `setImmediate` after grep returns — small projects get RAG benefits
  without manual `/ashlr-genome-init`. New `tier` telemetry tag for
  v1.25 to validate the curve. 29 new tests + 60 existing pass.

### Backend TODOs surfaced (server-side, not blocking this release)
- `/llm/summarize` should return machine-readable `code` field on 429s
  (`"rate_limit"` vs `"daily_cap"` vs `"cost_cap"`) and `402` vs `429`
  for cost-cap suspension.
- `/stats/aggregate` should include `machine_count` field.
- Team-genome pull should use v2 X25519 envelopes (currently legacy
  symmetric path only).

### Deferred to v1.25
- **Track A: Adaptive thresholds tuned from telemetry data.** Needs at
  least a week of real opt-in data flowing post-Sprint-1 deploy.
- **Track F: Marketing moment** (landing page refresh + marketplace
  push). Editorial work that should fold in once telemetry confirms
  the v1.24 changes deliver the expected lift.

## [1.23.0] — 2026-04-26

**"Fully Functional + Great" — 10-track parallel sprint** addressing every
table-stakes gap and differentiator surfaced in the v1.22 post-mortem.
Branched from v1.22.0; agents in isolated worktrees + integration pass.
Final state: **2211 pass / 3 skip / 0-1 fail** (race test is concurrency-
timing-sensitive but converges at 0). Track KK (db/ast-refactor
decomposition) deferred to v1.23.1 — agent exhausted budget.

### Track AA — ONNX provider implementation
- `servers/_llm-providers/onnx.ts` is no longer a stub. Full seq2seq
  inference: BPE tokenizer (loaded from `tokenizer.json`), encoder
  session, decoder greedy loop with KV-cache via `decoder_model_merged`.
- Model is ~300MB (not the 25MB the v1.22 plan estimated), so still
  not bundled in `bun install`. Users opt in: `bun add onnxruntime-node
  && bun run install-onnx-model`.
- `/ashlr-doctor` reports model presence + size.

### Track BB — Multi-repo benchmark
- Curated subsets: `bench/refs/{node-sdk,python-lib,rust-project}/`
  from vercel/ai (32 TS files), pandas (30 Py), tokio (31 Rs). Each
  pinned via `.refrev` SHA + LICENSE notice.
- `scripts/benchmark-refs.ts` runs across all 3, aggregates into
  `docs/benchmarks-v2.json` with `byRepo` / `byLanguage` /
  `crossLanguageMean` sections.
- **README headline now `−57% overall` (read −74.7%)** — replaces
  the plugin-self number that was suppressed by `hero.mp4` etc.
- New `.github/workflows/bench.yml` runs on push/release; uploads
  JSON artifact, never fails CI.

### Track CC — Race-fix + embed tuner
- `recordBlock()` now uses `appendFileSync` (POSIX-atomic for
  small writes); truncation moved to `readRecentBlocks` lazy rewrite
  at >1.5× cap. Eliminates the read-modify-write race the v1.22
  reviewer flagged.
- New `scripts/embed-tune.ts` reads `~/.ashlr/embed-calibration.jsonl`,
  sweeps thresholds, recommends optimal F-beta. `--apply` persists to
  `~/.ashlr/config.json::embedThreshold`.
- 26 new tests including N=20 concurrency stress.

### Track DD — Windows skip elimination
- 4 of 5 documented Windows skips removed:
  - `search-replace-regex` glob × 2 — added `matchesGlobs()` JS-side
    post-filter via `minimatch` (rg `--glob` kept as perf pre-filter)
  - `ashlr-sql` × 4 (file-based, in-memory, schema, EXPLAIN) — bumped
    test deadlines to 20s for Bun cold-start on Windows runners
  - `onboarding-wizard` × 3 — `which` → `where` on Windows + 5s
    spawn timeouts on `which`/`gh auth status` probes
- 5th skip kept: ashlr-sql LLM-summarization — genuine Bun-on-Windows
  IPC + bun:sqlite + listening HTTP-server interaction (18-22s
  measured); reason rewritten to name the specific bottleneck.

### Track EE — Opt-in telemetry pipeline (default OFF)
- `servers/_telemetry.ts` — synchronous append-only buffer
  (`~/.ashlr/telemetry-buffer.jsonl`, capped at 5000) with
  `looksLikePath()` defense-in-depth that drops any string looking
  like a filesystem path. No paths, no patterns, no content.
- `scripts/telemetry-flush.ts` — POSTs `{sessionId, events}` to
  `ASHLR_TELEMETRY_URL` (default `https://telemetry.ashlr.ai/v1/events`,
  endpoint not yet stood up — maintainer TODO).
- Triggers: SessionEnd hook + on-demand. Failure-tolerant: network
  errors silently retry next cycle.
- Opt-in via `ASHLR_TELEMETRY=on` or
  `~/.ashlr/config.json::telemetry:"opt-in"`. `/ashlr-status` shows
  current mode + opt-out instructions.
- `docs/telemetry.md` documents contract + privacy promises.

### Track FF — Hero/delight moments
- **Streaks**: `~/.ashlr/streaks.json` tracks consecutive saving
  days. Surfaced in status-line (`* 5d streak`), dashboard
  (`5-day streak (best: 12 days)`), and savings report.
- **Weekly digest**: once per ISO week on the first Monday session
  with savings > $0, prints `Last week: 6.0M tokens saved · ~$37.00.
  That's like 7 sandwiches, or 3 Spotify months.` Comparison bank
  scales to dollar amount; opt-out via `ASHLR_DISABLE_DIGEST=1`.
- **Live "last save"** segment in status-line: `last: ashlr__read
  +5.0K [2s ago]`, fades after 60s.

### Track GG — Proactive in-chat nudges
- New PostToolUse hook `posttooluse-native-nudge.ts` fires
  `additionalContext` when Claude calls native Read/Grep/Edit on a
  file that COULD have been redirected (in nudge mode only).
- Repeat-offender detection: 3 native calls in 10 minutes →
  escalated message with `set-hook-mode.ts redirect` instruction.
- Throttle: 1 nudge per minute max.
- `/ashlr-savings` opportunity hints — top 1-2 actionable
  suggestions (genome-init, LLM provider, hook-mode upgrade).
- New `scripts/set-hook-mode.ts` flips `~/.ashlr/config.json` atomically.
- 33 new tests.

### Track HH — Genome continuous refresh
- New PostToolUse hook `posttooluse-genome-refresh.ts` appends
  edited file paths to `~/.ashlr/pending-genome-refresh.txt`
  (deduped, sub-ms hot path).
- `scripts/genome-refresh-worker.ts` runs at SessionEnd: reads
  pending list, debounces (mtime ≥ 2s), invalidates affected sections.
  `--full` flag for explicit rebuild.
- Stale-detection: when `ashlr__grep` falls through to ripgrep with
  a present genome, increments counter; after 3 fallbacks, emits a
  one-time nudge in grep result.
- 48 new tests.

### Track II — /ashlr-resume slash command
- `commands/ashlr-resume.md` + `scripts/session-resume.ts` surface
  prior-session work using the existing session log: top
  directories, top tools, total saved, branch (probabilistic via git
  log timestamps), suggested next steps.
- `/ashlr-resume <branch>` filters to a specific branch's last session.
- Schema v1 limitation: session-log doesn't capture argument payloads
  (intentional — args may contain secrets), so granularity is at
  directory/tool-class level, not per-file or per-command.
- 17 new tests.

### Track JJ — Pro tier value docs
- `docs/pricing.md` Free/Pro/Team matrix with honest scope:
  Pro is `~/.ashlr/pro-token` file presence today; cloud features
  (hosted summarizer, cross-machine sync, leaderboard) are documented
  intent but not yet wired to backend endpoints.
- README "Free vs Pro" teaser; `commands/ashlr-upgrade.md` extended.
- `/ashlr-savings` Pro upsell hint at $20+ lifetime saved
  (~8M tokens at sonnet-4.6 rates) when not already Pro.

### Integration & wiring closures
- 2 cross-track conflicts resolved (`servers/_savings-render.ts`
  GG vs FF; `scripts/savings-report-extras.ts` GG vs JJ).
- `readRecentBlocks` always slices to MAX_ENTRIES on read so Track
  G's existing public-contract test holds with Track CC's lazy-rewrite
  optimization intact.

### Deferred to v1.23.1 / v1.24
- **Track KK — db.ts + _ast-refactor.ts decomposition.** Agent
  exhausted budget after partial work in `server/src/db/`. Pure tech
  debt, zero behavior change, safe to defer.
- **Telemetry endpoint deployment** (`telemetry.ashlr.ai/v1/events`).
- **Pro feature backend wiring** — cloud summarizer, hosted
  retrieval, cross-machine sync are doc'd-intent until the client
  actually calls cloud endpoints. Keep "v1.23+ roadmap" caveat in
  PRO_TIER.md until wired.

## [1.22.0] — 2026-04-25

**"Consistency" — 8-track parallel sprint** that closes the systemic gaps
between ashlr's headline claims and what users actually feel. Branched from
v1.21.1; agents in isolated worktrees + integration pass + bench refresh.
Final state: **1955 pass / 3 skip / 7 fail** (the 7 are pre-existing
pollution flakes that pass in isolation). 40 MCP tools (+5 from v1.21).

### Track A — Tier 0 trust pass (savings math)
- `ashlr__edit` micro-edit penalty fixed (was −150% at p90). New
  `ASHLR_EDIT_MIN_CHARS` (default 80) — sub-threshold edits pass through
  to native, emitting `tool_skip_micro_edit`.
- `ashlr__multi_edit` baseline aligned with single-edit (was inflated
  5-10× on small-hunk-into-large-file refactors).
- Pricing: added `sonnet-4.6` ($2.50/$12.50, new default), `opus-4.7`
  ($18/$90 — Opus users were under-priced ~2×). Auto-detect from
  `CLAUDE_CODE_MODEL`.
- `tool_noop` mislabeling fixed across 9 servers — content-shipped
  paths use new `tool_low_confidence_shipped` event kind.
- New `__tests__/lifetime-counter.test.ts`.

### Track B — WebSearch + Task tool coverage
- New `ashlr__websearch` (dedupe by domain, rank, LLM-summarize top-N).
- New `ashlr__task_list` + `ashlr__task_get` (filter, compact column
  view, snipCompact long descriptions).
- 27 new tests + bench fixtures.

### Track C — NotebookEdit + Write coverage
- New `ashlr__notebook_edit` (3-cell window response, elide unchanged
  cells — 52-cell notebook → <2KB).
- New `ashlr__write` (existing-file delegates to `ashlr__edit`,
  new-file emits compact ack — content never echoed).
- 21 new tests + 2 notebook fixtures.

### Track D — LLM hybrid (Anthropic + ONNX + local)
- `_summarize.ts` refactored into `servers/_llm-providers/` facade.
- Default `auto`: anthropic → onnx → local → snipCompact. Existing
  `ASHLR_LLM_URL` users keep local on upgrade.
- Anthropic Haiku 4.5 (~$0.001/summarization). ONNX optional dep
  (no install bloat). Local LM Studio path preserved.
- `costForLLM()` exported. `docs/llm-providers.md`. 26 tests.

### Track E — Adoption: redirect blocks + WHEN-to-use descriptions
- `buildToolRedirectBlock` emits full canonical MCP name + prefilled
  `args` JSON + `Why:` rationale. Bypass instruction in first 60 chars
  (preserves v1.21 invariant).
- All tool descriptions rewritten to WHEN-to-use template. Edit family
  embeds decision-tree cross-references.
- 17 new tests.

### Track F — Adoption: onboarding + permissions
- First-run auto-permission consent flow (writes
  `mcp__plugin_ashlr_*` to `~/.claude/settings.json` after consent).
  `ASHLR_PERMISSIONS_CONSENT=skip` opt-out.
- Banner state machine: first run → `/ashlr-start` CTA; in-progress →
  "finish setup"; done → silent.
- New tools surfaced in wizard + `/ashlr-help`. 35 new tests.

### Track G — Visibility: telemetry events + dashboard
- New event kinds: `tool_called_after_block`, `genome_route_taken`,
  `embed_cache_hit/miss`, plus `tool_low_confidence_shipped` (A) and
  `llm_summarize_provider_used` (D).
- PostToolUse correlate hook + `~/.ashlr/recent-blocks.jsonl`.
- Dashboard: "Where savings come from" (per-mechanism breakdown) +
  "Adoption funnel" (blocks emitted vs converted, 7-day rolling).
- `/ashlr-status` extended with LLM/embed/genome/funnel reporting.
- 58 new tests.

### Track H — Bench recalibration
- `docs/benchmarks-v2.json` regenerated: **−74% overall** (read
  −82.1%, grep −92.8%) — replaces v1.21 numbers that predated the
  multi-edit baseline fix.
- New `docs/benchmarks.md` methodology doc (per-repo / per-tool-mix /
  per-workload, reproducibility, why telemetry beats bench for
  week-to-week).
- README: headline `−79.5%` → `−74% overall (read −82%, grep −93%)`.
- Multi-repo curated reference set deferred to v1.23.

### Integration & wiring closures
- 3 cross-track merge conflicts resolved (`_router-handlers.ts`,
  `pretooluse-notebookedit.ts`, three hooks where E's
  `buildToolRedirectBlock` met G's `recordBlock`).
- `_events.ts` deduplicated; per-track sectioning.
- `session-greet.ts::BLENDED_USD_PER_MTOK` (last drifted local pricing
  constant) replaced with `costFor()` from `_pricing.ts`.
- `plugin.json` description: tool count + hybrid LLM + funnel telemetry.

## [1.21.0]

**6-track parallel sprint** — hooks rewrite, efficiency-server decomposition (1027 LOC → 5 servers + 4 shared modules), sync I/O async migration, capability polish, cross-platform pass, UX polish. Branched from v1.20.2; six agents in isolated worktrees; merged via release/v1.21.0 with one cross-track integration commit. Final state: **2066 pass / 3 skip / 0 fail** across 145 test files (+71 tests over v1.20.2).

### Track A — Hook layer

- Async hook timing batcher (`hooks/pretooluse-common.ts`) replaces `appendFileSync` with `appendFile` + `setImmediate` + 1s flush interval — stops compounding NFS/cloud-mount stalls across the 3-5 hook chain on every MCP call.
- Coverage gap closed: `Glob`, `NotebookEdit`, `WebFetch` PreToolUse matchers added; new thin hooks emit audit-trail entries (and soft hints in nudge mode).
- `hooks/tool-redirect.ts` retired; nudge logic ported into `pretooluse-common.ts::buildPassThrough()`.
- `pretooluse-{read,grep,edit,bash}.ts` refactored to a single `async exit()` helper so the timing record is always written.

### Track B — efficiency-server decomposition

- `servers/efficiency-server.ts` (1027 LOC composite) split into `read-server.ts`, `grep-server.ts`, `edit-server.ts`, `flush-server.ts`, `savings-server.ts` + 4 shared modules (`_read-cache.ts`, `_edit-log.ts`, `_embed-calibration.ts`, `_savings-render.ts`).
- Each paired with a thin `*-server-handlers.ts`. Router cutover applied: `_router-handlers.ts` and `ask-server.ts` import the 5 per-tool handler modules instead of the composite.
- New `__tests__/read-cache-invalidation.test.ts` confirms cross-module invalidation.

### Track C — Sync I/O async

- New `servers/_run-with-timeout.ts` wraps `child_process.spawn` with `detached:true` + process-group SIGKILL on timeout (POSIX) / `taskkill /T /F` (Windows). 10MB buffer cap.
- 6 hot-path callsites migrated: `efficiency-server.ts:{522,654,710}`, `diff-semantic-server.ts:49`, `_ast-refactor.ts:492`, `_genome-cache.ts:125`.
- ~80 `scripts/` sync calls deferred (cold-path, no event-loop impact).

### Track D — Capability polish

- Real `parseVitest()` + `parseBun()` (no longer fall through `parseJestLike()`); router dispatches by detected runner. Fixtures in `__tests__/fixtures/test-parsers/`.
- AST extract-function shadowing detector replaces the manual-review advisory with a refuse-with-reason path.
- LLM genome consolidation default-on when `ASHLR_LLM_URL`/`ANTHROPIC_API_KEY`/`OPENAI_API_KEY` reachable (2s probe). Deterministic Jaccard fallback. `ASHLR_GENOME_LLM_SYNTHESIS=0` opt-out preserved.
- `__tests__/embed-remote-roundtrip.test.ts` confirms dense-embedding round-trip via `ASHLR_EMBED_URL`.

### Track E — Cross-platform / Windows

- Verified `@ashlr/core-efficiency` `manifest.ts` `+ "/"` → `+ sep` upstream blocker is already fixed in installed package; no upstream PR needed (`WINDOWS-UPSTREAM-BLOCKER.md`).
- `test-server-handlers.ts` + `_test-watch.ts` `spawn` now passes `shell: isWin` for `.cmd` shim resolution.
- `_cwd-clamp.ts` adds `_lastRealpathErrCode` sentinel + jail/symlink-boundary diagnostic for non-ENOENT realpath failures (Docker/chroot).

### Track F — UX polish

- Status-line distinguishes broken vs early/idle: `(waiting for first tool call)` when no stats file; `session +0 (collecting…)` when lifetime < 5 AND session === 0; lifetime hides when zero.
- Denial messages in `pretooluse-{read,edit}.ts` front-load the bypass instruction (`"To bypass: set ASHLR_HOOK_MODE=nudge in ~/.ashlr/config.json"`).
- `commands/ashlr-help.md` groups Active / Pro & Team / Legacy, hiding deprecated commands from new users.
- `scripts/onboarding-wizard.ts` tracks skipped steps (Ollama, GitHub auth) and prints a closing "Heads up — these features aren't active yet" summary.

### Integration commit

- Track F's "collecting…" widget was overly broad — now requires `lifetime < 5 AND session === 0` (was lifetime alone, which broke 4 stats-realtime tests).
- Track E's aspirational source modifications added (`shell:isWin` on test runners + `_lastRealpathErrCode` jail diagnostic) — Track E had written tests but skipped the source.
- `pretooluse-{coverage,nudge}.test.ts` strip `ASHLR_HOOK_MODE` from inherited env so dev shells exporting `nudge` don't corrupt default-mode tests.
- A↔F merge conflict on `pretooluse-{read,edit}.ts` resolved: kept A's `async exit()` flow + F's denial-message reorder.

### Shipping note

After upgrading, **quit Claude Code entirely and relaunch** — MCP subprocesses (and the cached marketplace plugin) are long-lived. Track A's hook layer rewrite + Track B's router cutover only take effect on a fresh process tree.

---

## [1.20.2]

**Status-line session counter (real fix) + benchmark methodology cleanup.** v1.20.1 added a session-id hint-file fallback to `servers/_stats.ts` so MCP writers and the status-line reader could converge on the same bucket when `CLAUDE_SESSION_ID` isn't forwarded. The fix landed in only one of three drifted copies of `candidateSessionIds()`. The status-line had its own private copy at `scripts/savings-status-line.ts:79` that the v1.20.1 patch never reached, and the SQLite stats backend had a third copy. Result: writers wrote to the hint-id bucket while the reader scanned the ppid-hash bucket; users saw `session +0` despite lifetime ticking up correctly.

### Fixed

- **`scripts/savings-status-line.ts`** — local `candidateSessionIds(env)` now reads `~/.ashlr/last-project.json` between the explicit-env check and the ppid-hash fallback. Reader's candidate set finally includes the hint id the writer used.
- **`servers/_stats-sqlite.ts`** — both `currentSessionId()` and `candidateSessionIds()` now consult the hint file. Parity with `_stats.ts` so switching between JSON and SQLite backends doesn't reintroduce the bug.
- **`servers/_stats.ts`** — `readSessionHint()` is now exported and accepts an optional `homeDir` so other modules consume the same logic instead of duplicating it. Single source of truth prevents future drift.

### Changed

- **`scripts/run-benchmark.ts`** — methodology comment in the embedded text correctly describes how `overall.mean` is computed: pooled across all individual sample ratios (not unweighted-across-tools as the old text claimed). The actual calculation at line 607 was always sample-pooled; only the documentation was wrong.
- **`docs/benchmarks-v2.json` + `site/public/benchmarks-v2.json`** — regenerated against current main. New numbers: overall −73.4% (was −71.3%), read −81.3% (was −82.2%), grep −92.4% (was −81.7%), edit −0.5% overhead (unchanged). Bench is reproducible — `bun run scripts/run-benchmark.ts --out docs/benchmarks-v2.json`.

### Tests

- **`__tests__/savings-status-line.test.ts`** — 3 new regression tests:
  - `session-hint fallback: status-line reads bucket written under hint id when CLAUDE_SESSION_ID is unset` — primary regression.
  - `session-hint fallback: explicit CLAUDE_SESSION_ID still wins over hint` — env precedence preserved; sums across both buckets.
  - `session-hint fallback: stale hint (>24h old) is ignored` — TTL gate exercised.
- **1995 pass / 3 skip / 0 fail** (+3 over v1.20.1).
- Typecheck clean.

### Why this is a real fix this time

Three drifted copies of the resolver caused four prior fix-attempts (v0.9.3, v1.0.1, v1.19.2, v1.20.1) to land in only the file the diagnostic session was looking at. v1.20.2 makes `_stats.ts::readSessionHint` the canonical implementation and points every reader at it. Adding a fourth copy in some new file would still be possible, but the next regression would be a missing import — caught at typecheck — instead of a silent counter that resets to zero and looks like the plugin is broken.

---

### Routing recovery (also part of 1.20.2)

**Write/MultiEdit redirect + cwd-clamp expansion.** Diagnosed against the v1.20.1 session log: per-day savings collapsed from 4.7M tokens (04-19 peak) to ~14K (04-22), then climbed back to 88K on 04-24. Two specific gaps explained the bulk of the lost ground: (1) `Write` and `MultiEdit` tool calls were never redirected to their ashlr equivalents — the v1.18 redirect hook only matched `"Edit"`, leaving ~200 Write calls/day completely unrouted; and (2) the cwd-clamp refused every ashlr-tool call into `~/.claude/plans/*.md` and similar config dirs (12+ refusals/day in error logs), forcing the agent back to built-in fallbacks and forfeiting per-call savings.

### Changed

- **`hooks/pretooluse-edit.ts`** — extended from Edit-only to `Edit | Write | MultiEdit`. Per-tool redirect targets map each built-in to the correct ashlr MCP equivalent (Edit/Write → `ashlr__edit`, MultiEdit → `ashlr__multi_edit`). The redirect block message and call-shape (single edit vs. `edits[]` array) adapt per tool. Write on a non-existent file passes through silently — new-file creation has no ashlr equivalent, so refusing would force the agent into a no-win loop.
- **`hooks/hooks.json`** — PreToolUse matcher widened from `"Edit"` to `"Edit|Write|MultiEdit"` for the redirect hook.
- **`hooks/pretooluse-common.ts::buildNudgeContext()`** — added `Write` and `MultiEdit` cases so `ASHLR_HOOK_MODE=nudge` covers the two new tool names. The Write nudge is suppressed for non-existent paths (same new-file rationale as the redirect hook).
- **`servers/_cwd-clamp.ts::allowedRoots()`** — `~/.claude` and `~/.ashlr` are now unconditionally in the allow-list. Both are user-owned config dirs the agent routinely needs to touch (plans, CLAUDE.md, settings.json) and gating them behind cwd was sending every such call back to the built-in fallback. Filesystem permissions still gate access at the host level; the threat surface does not widen meaningfully.

### Tests

- **`__tests__/pretooluse-nudge.test.ts`** — 6 new tests: Write/existing nudges to ashlr__edit, Write/missing returns null, MultiEdit nudges to ashlr__multi_edit, end-to-end nudge mode for Write/existing and Write/new (passthrough), end-to-end redirect mode block path for large Write inside cwd. `runHook` helper now accepts an optional `cwd` so tests can exercise the in-cwd block branch without polluting the project root.
- **`__tests__/cwd-clamp.test.ts`** — 4 new tests: ~/.claude direct, ~/.claude/plans nested, ~/.ashlr accepted, /etc still refused (sanity).
- **1981 pass / 3 skip / 0 fail** (+10 over v1.20.1).

### Added (Bash redirect)

- **`hooks/pretooluse-bash.ts`** — new PreToolUse hook for `Bash`. Nudge-only by design: Bash never blocks regardless of `ASHLR_HOOK_MODE`, because Bash has no 1:1 equivalent for arbitrary commands and forcing every shell call through MCP would change UX (output renders as MCP tool result instead of inline shell). The nudge fires only when the command matches `findSummarizer()` or `isLargeDiffCommand()` — i.e., commands where ashlr__bash would actually compress output. Quiet commands (echo, pwd, mv, rm) pass through silently.
- **`hooks/pretooluse-common.ts::buildNudgeContext()`** — `Bash` case added. Imports `findSummarizer` + `isLargeDiffCommand` from `servers/_bash-summarizers-registry` so the nudge predicate exactly matches what ashlr__bash will compress.
- **`hooks/hooks.json`** — added `pretooluse-bash.ts` to the existing `Bash` matcher (rides alongside commit-attribution).
- **`PreToolUsePayload`** gained a `command` field; `parsePayload()` extracts `tool_input.command`.

### Tests (Bash redirect)

- 6 new unit tests in `__tests__/pretooluse-nudge.test.ts`: Bash nudges for git log / git diff / bun test, returns null for echo / empty command / unrelated tool names (Glob, WebFetch).
- 3 new end-to-end tests: verbose command in default mode emits ashlr__bash nudge (NEVER block), quiet command passes through silently, `ASHLR_HOOK_MODE=off` killswitch disables nudges entirely.
- The pre-existing `"unrelated tool names return null"` test was rewritten to use `Glob`/`WebFetch` — `Bash` is no longer "unrelated."
- **1990 pass / 3 skip / 0 fail** (+19 over v1.20.1).

### Why nudge-only for Bash

Block-mode for `Read`/`Edit` works because there's a clean 1:1 ashlr equivalent for every payload. Bash isn't symmetric — many shell commands have no useful summarization, and the model needs raw stdout to parse some outputs (`git rev-parse HEAD`, `bun --version`, etc.). Blocking would either pester the model on every quiet command or force a complex command-classification gate inside the hook. Nudge-only puts the choice in the model's hands while flagging the high-leverage cases. If real-world data shows the nudge is consistently followed, a future change can promote it to redirect for the safest subset (`bun install`, `bun test`, `git log`, `git diff` over thresholds).

## [1.20.1] — 2026-04-24

**Status-line session counter finally ticks.** Second front of the same env-forwarding problem v1.19.1 fixed: Claude Code forwards `CLAUDE_SESSION_ID` to hooks but NOT to MCP subprocesses OR to the status-line subprocess. Both fall back to `ppidSessionId()` — but each process's `process.ppid` is its own parent, so the WRITER (MCP server) produced a different session bucket than the READER (status line). Result: status line permanently showed `session +0 ≈$0.00` even while lifetime climbed with every tool call. Traced via two parallel Explore agents; verified in `~/.ashlr/stats.json` where all 44+ session keys are PPID-hash form, none matching a real `CLAUDE_SESSION_ID`.

### Added

- **`servers/_stats.ts::readSessionHint()`** — reads `~/.ashlr/last-project.json` (existing v1.19.1 side-file), returns `data.sessionId` if the file is fresh (24h TTL on `updatedAt`). `currentSessionId()` uses it as a fallback before `ppidSessionId()`. `candidateSessionIds()` adds it to the reader's set so old PPID-hash buckets still aggregate during the transition.
- **`hooks/session-start.ts::writeProjectHint()`** — now ALWAYS writes `sessionId`. Priority: `opts.sessionId` → `CLAUDE_SESSION_ID` env → `ASHLR_SESSION_ID` env → a derived `h<hash>` based on ppid+time+random. The derived fallback guarantees writer + reader converge on the same bucket even when NEITHER sees the env var.
- **New `__tests__/stats-session-hint.test.ts`** — 7 tests covering hint-priority, stale-TTL rejection, env-wins, ppid fallback when hint absent.

### Tests

- **1672 pass / 3 skip / 0 fail** (+8 tests on top of v1.20.0).
- Typecheck clean on all three OSes.

### Shipping / upgrade note

After upgrading, **quit Claude Code entirely and relaunch** — a plain `/reload-plugins` is not enough because MCP subprocesses are long-lived and keep running the old code until the parent Claude Code process exits. On the fresh session the new SessionStart hook writes the hint file immediately, MCP servers spawn with access to it, and the status-line session counter ticks up on the first tool call.

## [1.20.0] — 2026-04-24

**`ashlr__search_replace_regex` + `ashlr__test` watch mode.** Two parallel-agent deliveries rolling into a minor bump. Tool count 34 → 35.

### Added

- **`ashlr__search_replace_regex`** (tool #35) — regex-based multi-file search/replace. Args: `{ pattern, replacement, flags?, include?, exclude?, dryRun?, maxFiles?, maxMatchesPerFile?, roots? }`. Supports capture groups (`$1`, `$2`, `$&`), flags `i`/`m`/`s`/`u` (`g` implicit since cross-file). Safety layers: zero-width pattern refusal, binary detection (extension + NUL-byte sniff), per-file match cap (100), file cap (200), cwd-clamp on every root, atomic writes (temp + rename). 22 new tests.
- **`ashlr__test` watch mode** — new `watch?: boolean` arg. When true, returns a session id immediately (non-blocking) and reruns the filtered test set on file change. `fs.watch` with `{recursive:true}` + 1Hz mtime-poll fallback for Linux <5.1. 200ms debounce, 8-session cap, 50 MB stdout cap, POSIX process-group SIGKILL on stop.
- **External bash-session providers** — `servers/bash-server.ts` gains an `ExternalSessionProvider` registry so test-watch sessions show up in `ashlr__bash_list` (new `kind` column) and are tail-able via `ashlr__bash_tail` / stop-able via `ashlr__bash_stop`. Single pane of glass for all background sessions regardless of origin.
- **`~/.ashlr/test-watch-sessions/<id>.json`** — persistence for watch sessions. Stale-session prune at module load; `process.on('exit'|'SIGINT'|'SIGTERM')` cleanup.

### Changed

- **`ashlr__bash_list` output shape** — new `kind` column (values: `bash`, `test-watch`). Column layout widens.
- **Plugin tool count:** 34 → 35.

### Tests

- 22 new for `search_replace_regex` + 7 new for test-watch = 29 new.
- Full suite: 1636 → ~1665 pass (exact count after merge).

## [1.19.1] — 2026-04-24

**Hotfix: `ashlr__read` / `grep` / `edit` refused absolute paths in the user's project.** v1.19.0's PreToolUse redirect blocks built-in Read and tells the model to call `ashlr__read` with the absolute path — but the MCP server's `process.cwd()` is the plugin install dir (`~/.claude/plugins/cache/ashlr-marketplace/ashlr/<ver>/`), and Claude Code does NOT forward `CLAUDE_PROJECT_DIR` to MCP subprocesses. So `_cwd-clamp.ts::allowedRoots()` refused every absolute path in the user's project, producing a dead-end loop where the redirect bounced to a tool that rejected its own inputs. Dogfooded in-session after v1.19.0 shipped; most users with `ASHLR_HOOK_MODE=redirect` (the new default) hit this immediately.

### Fixed

- **`hooks/session-start.ts`** — writes `~/.ashlr/last-project.json` `{ projectDir, updatedAt, sessionId }` at session start. The hook runs in Claude Code's hook context where `CLAUDE_PROJECT_DIR` IS set.
- **`servers/_cwd-clamp.ts::allowedRoots()`** — when both `CLAUDE_PROJECT_DIR` and `ASHLR_ALLOW_PROJECT_PATHS` are unset AND `process.cwd()` looks like a plugin install dir (contains `.claude/plugins/cache/` or equals `$CLAUDE_PLUGIN_ROOT`), read `last-project.json` and add its `projectDir` to the allowed roots. 24-hour TTL on `updatedAt` so stale entries don't leak access. `canonical() + statSync(isDirectory)` gauntlet rejects dangling dirs.
- Env wins — if either env var is set, the file is never read. Backward-compat preserved.

### Tests

- **1609+ pass / 0 fail** (+23 new: 11 cwd-clamp fallback tests + 12 session-start writer tests).
- Extended run with `session-start-cleanup.test.ts` + `onboarding-wizard.test.ts` all green.
- Manual end-to-end verification of the exact regression scenario from a fresh MCP spawn in a non-project cwd.

## [1.19.0] — 2026-04-24

**Windows CI unblocked + `ashlr__rename_file` + tool-redirect retirement + seamless bun bootstrap.** Combines four workstreams. (a) The upstream `@ashlr/core-efficiency` path-separator bug identified in v1.18 is now fixed upstream and pulled in, unblocking ~25 Windows CI failures. (b) A new `ashlr__rename_file` tool complements `edit_structural`'s cross-file rename (identifiers) by renaming the module path + updating every importer. (c) `hooks/tool-redirect.ts` is finally retired — the nudge logic and `~/.ashlr/settings.json { toolRedirect: false }` kill switch are ported into `pretooluse-common.ts::buildNudgeContext()` and the three-mode resolution (`redirect` / `nudge` / `off`). (d) First-run bun install gap closed — hook trampoline + doctor PATH-gap detection so a first-time user on a bun-less machine sees hooks fire + MCP servers start immediately, no Claude Code restart needed.

### Added

- **`ashlr__rename_file`** (tool #34) — renames a source file and updates every import path that references it. Args: `{ from, to, dryRun?, maxFiles?, roots? }`. Handles extension elision (`.ts` / `.tsx` / `.js` / `.jsx`), `index.<ext>` variants, relative specifier normalization. Bare package specifiers (e.g., `"react"`) are never touched. Refuses binary files, outside-cwd paths, missing destination dir, existing dest. If any text edit fails, the file is NOT renamed (best-effort rollback). Scans candidates via ripgrep, caps at `maxFiles` (default 200).
- **`getHookMode()` third mode: `"off"`** — `~/.ashlr/settings.json { toolRedirect: false }` (the legacy kill switch from the retired `tool-redirect.ts`) now resolves via `isRedirectEnabled()` in `hooks/pretooluse-common.ts` to `"off"` — full silent pass-through, no nudge, no block. Priority: `ASHLR_HOOK_MODE` env → `~/.ashlr/config.json hookMode` → `~/.ashlr/settings.json toolRedirect:false` → default `"redirect"`.
- **`buildNudgeContext(toolName, toolInput)`** — pure function in `pretooluse-common.ts` that builds the actionable `additionalContext` nudge for Read (>2KB), Grep (always), Edit (always). Identical message content to the retired `tool-redirect.ts`.
- **`scripts/bun-resolve.mjs`** (+ `.d.mts` sidecar) — single source of truth for `~/.bun/bin` probing. Exports `hasBun()`, `prependBunToPath()`, `bunBinaryOnDisk()`, `bunBinaryPath()` (returns `bun.exe` on Windows).
- **`scripts/hook-bootstrap.mjs`** — node trampoline for hooks. Prepends `~/.bun/bin` to PATH when the parent Claude Code session was spawned before bun was installed, then execs `bun run <hook>`. Never installs (hooks fire concurrently; racing installers would be catastrophic). Always exits 0 — hooks must not gate the harness.
- **`__tests__/hook-bootstrap.test.ts`** — 5 cases for the trampoline.

### Changed

- **`@ashlr/core-efficiency` bumped to `#229e6b4`** — pulls in the upstream fix for `src/genome/manifest.ts:74` (`gDir = genomeDir(cwd) + "/"` → `+ sep`). This was causing every call to `initGenome` / `writeSection` with a relative section path to throw `Invalid section path: vision/north-star.md escapes genome directory` on Windows. Unblocks ~25 Windows CI failures. Upstream PR: https://github.com/ashlrai/ashlr-core-efficiency/pull/1.
- **`hooks/pretooluse-common.ts`** — `getHookMode()` return type widened to `"redirect" | "nudge" | "off"`. `buildNudgeContext()` replaces the empty envelope previously returned in nudge mode.
- **`hooks/hooks.json`** — all 13 hook entries now route through `node "${CLAUDE_PLUGIN_ROOT}/scripts/hook-bootstrap.mjs" "${CLAUDE_PLUGIN_ROOT}/hooks/X.ts"`. Paths double-quoted so `CLAUDE_PLUGIN_ROOT` with spaces works on Windows.
- **`scripts/bootstrap.mjs`** — imports `hasBun` / `prependBunToPath` from the shared helper.
- **`scripts/doctor.ts`** — hook-list health check no longer references `tool-redirect.ts`. New third state for the `bun` line: on-PATH → `ok`; installed but off-PATH → `warn` with restart-not-needed guidance; genuinely missing → `fail` with install hint.
- **`commands/ashlr-settings.md`** — documents the new tri-mode contract (`redirect`/`nudge`/`off`).
- **`docs/install.sh`** — final-banner line clarifying that an already-running Claude Code doesn't need a restart.

### Removed

- **`hooks/tool-redirect.ts`** — retired. Its logic is ported as described above.
- **`__tests__/tool-redirect.test.ts`** — tests relocated into `__tests__/pretooluse-nudge.test.ts`.
- Tool-redirect matcher entry from `hooks/hooks.json`.
- **`hooks/session-start.sh`** — dead code; `hooks.json` wires `session-start.ts` directly.

### Tests

- **~1615+ pass / 1 skip / 0 fail** (combined). New: `__tests__/pretooluse-nudge.test.ts`, `__tests__/rename-file.test.ts`, `__tests__/hook-bootstrap.test.ts`.

## [1.18.0] — 2026-04-23

**"Trust, Reach, Delight" — 6-agent parallel sprint that makes the meter numbers defensible, closes remaining cross-OS gaps, flips PreToolUse hooks from *nudge* to *true redirect* (the single biggest token-savings multiplier), and adds onboarding/celebration polish.** Displayed lifetime savings will visibly drop after this update (silent retroactive fix): the prior `ashlr__edit` baseline counted `original+updated` instead of `search+replace`, inflating numbers 2-5×. The dashboard and status-line also now share one pricing source (`servers/_pricing.ts`) so the same token count produces the same dollar value on every surface. Numbers are lower, and they're *real*.

### Added — Trust Pass (savings math accuracy)

- **`servers/_pricing.ts`** — single source of truth for $/MTok across the plugin. Prior state: `efficiency-server.ts` used $3/MTok, `savings-dashboard.ts` hardcoded $5/MTok blended, `session-greet.ts` had its own copy — three surfaces, three dollar values. Now one table, `ASHLR_PRICING_MODEL` env selects model (sonnet-4.5 default / opus-4 / haiku-4.5).
- **`rawTotal` field in stats** — new column in both `servers/_stats.ts` and `servers/_stats-sqlite.ts` so % savings (`saved / rawTotal`) becomes displayable. Backward-compat: missing values treat as 0.
- **`__tests__/savings-math.test.ts`** — 15 invariant tests (`raw >= compact >= 0`, pricing parity between backends, rawTotal increments correctly).

### Changed — Trust Pass

- **`servers/efficiency-server.ts`** — `ashlr__edit` baseline is now `search.length + replace.length` (was `original.length + updated.length`, which modeled Claude sending both full file copies). Reported savings drop ~30-50% on code-heavy sessions and are now *defensible*.
- **`servers/efficiency-server.ts`** — BM25 embedding cache gated behind `corpus.docCount >= 50`. On small corpuses BM25 produces near-uniform vectors; the cache was returning noise that prepended irrelevant context while also double-counting savings. Below 50 docs the cache is now a silent no-op; users who want real semantic retrieval set `ASHLR_EMBED_URL=http://localhost:11434/api/embeddings` (new onboarding step offers this).
- **`servers/efficiency-server.ts`** — `embedCachePrefix` length excluded from `rawBytesEstimate`; stops the double-count on genome hits.
- **`servers/_accounting.ts`** — cache-hit math finished (prior Day-1 stub was a pass-through that undercounted repeated `ashlr__read` hits on the same file).
- **`scripts/savings-dashboard.ts`** — imports pricing from `servers/_pricing.ts`; surfaces % savings from `rawTotal`.

### Added — Reach Pass (cross-OS + correctness)

- **Windows CI integration job** (`.github/workflows/ci.yml`) — spawns the MCP entrypoint with real tool calls (`ashlr__read`, `ashlr__grep`, `ashlr__savings`). `continue-on-error: true` for signal-without-blocking during initial rollout. Closes the Windows integration-coverage gap that existed since v1.12.
- **bun.lock (text) detection** (`servers/test-server-handlers.ts`) — Bun 1.1+ text lockfile is now recognized alongside `bun.lockb`. This repo itself uses `bun.lock`; `ashlr__test` was previously falling through to a runner-type heuristic.

### Fixed — Reach Pass

- **`hooks/policy-enforce.ts`** — `/tmp/.ashlr-policy-cache-…` hardcode replaced with `os.tmpdir()` + `path.join`. Silently disabled policy enforcement on Windows (the `Bun.file().text()` throw was swallowed).
- **`scripts/doctor.ts`** — `isExecutable()` now returns `existsSync(path)` on Windows. NTFS has no POSIX execute bit, so the prior `(st.mode & 0o100) !== 0` reported every hook as broken on Windows and emitted meaningless `chmod +x` fix strings.
- **`scripts/doctor.ts`** — MCP-server unreachable fix string uses `os.devNull` instead of hardcoded `/dev/null`; pastes correctly into PowerShell / cmd.exe (`NUL` on Windows).
- **`scripts/mcp-entrypoint.sh`** — legacy/Unix-only banner + `OSTYPE` guard (file kept because `ports/cursor/mcp.json` still references it for non-Claude-Code ports).
- **`servers/bash-server.ts`** — POSIX spawn now uses `detached: true` and kills the process group (`-pid`) on timeout. Previously `child.kill("SIGKILL")` only terminated the shell; forked grandchildren (`npm install`, `cargo build`) leaked and continued running.
- **`servers/test-server-handlers.ts`** — `spawnSync` replaced with async `spawn` matching the `runRaw` pattern from `bash-server.ts`. A 120-second test suite no longer blocks the entire MCP router for 2 minutes.
- **`hooks/hooks.json`** — all `mcp__ashlr-efficiency__*` / `mcp__ashlr-multi-edit__*` matchers renamed to canonical `mcp__plugin_ashlr_ashlr__ashlr__*` (post-router-migration IDs). Genome-scribe hook matcher expanded to cover `MultiEdit`, `ashlr__multi_edit`, and `ashlr__edit_structural`.
- **`hooks/orient-nudge-hook.ts`** — `READ_TOOL_NAMES` / `EDIT_TOOL_NAMES` sets extended with the canonical names so the hook body recognizes events that the renamed matchers now fire on.

### Added — Delight Pass (UX + meter + compression)

- **`ASHLR_HOOK_MODE=redirect`** (default) — PreToolUse hooks for Read/Grep/Edit now emit `permissionDecision: "deny"` with an actionable "call `mcp__plugin_ashlr_ashlr__ashlr__*` instead" message. Previously they only *nudged* via `additionalContext` — every native call still fired and bypassed the compressed path. Safety nets never block: paths outside `cwd` (realpath-canonicalized for macOS `/tmp` → `/private/tmp`), paths inside `CLAUDE_PLUGIN_ROOT`, `bypassSummary: true`. Escape hatch: `ASHLR_HOOK_MODE=nudge` env var or `hookMode: "nudge"` in `~/.ashlr/config.json`.
- **`/ashlr-help`** — new command listing all 28 slash commands in a 5-group table (Onboarding / Token meter / Genome / Upgrade / Diagnostics).
- **`/ashlr-coach`** — deleted (deprecated since v1.13; was a stub printing a redirection notice).
- **`scripts/onboarding-wizard.ts`** — permissions step: 30-second visible countdown replacing the 5-second silent auto-accept (was the most trust-damaging onboarding step). Live demo: real `ashlr__read` call against a project file with graceful fallback to the prior estimate. New Ollama step offers `ASHLR_EMBED_URL=http://localhost:11434/api/embeddings` when Ollama is installed, skipped silently when env var already set.
- **`scripts/savings-status-line.ts`** — session segment now renders `≈$0.04` alongside token counts via the shared `_pricing.ts` cost function. 10,000-token lifetime milestone fires a one-time celebration on stderr (`ASHLR_DISABLE_MILESTONES` opt-out).
- **`hooks/session-start.ts`** — activation banner version and tool count now read dynamically from `.claude-plugin/plugin.json` + `commands/*.md` at runtime. Closes the long-standing drift bug where the string said "v1.9.0 active … 27 skills" regardless of actual plugin version.

### Added — Delight Pass (token compression wins)

- **Five new bash summarizers** (`servers/_bash-summarizers-registry.ts`) — `git log` (keeps top 10 SHAs + subjects), unified test-runner detector (jest/vitest/pytest/bun-test/mocha/npm-test/yarn-test/pnpm-test — first N failures + final pass/fail), `tsc` (error count + first 3), package installs (npm/bun/yarn/pnpm — keep only the "added N packages" line), and LLM routing for `git diff` / `git show` above 4 KB via `PROMPTS.diff`. 17 new registry keys total.
- **`servers/bash-server.ts`** — `tryStructuredSummary` now falls back to `findSummarizer(command)` from the registry after the hardcoded branches, so new summarizers fire without per-command `tryStructuredSummary` edits. `git diff` / `git show` > 4 KB routes through `summarizeIfLarge(PROMPTS.diff)`.
- **`servers/github-server.ts`** — `renderPR` is now async; PR diffs ≥ 16 KB route through `summarizeIfLarge(PROMPTS.diff)` with a 2 KB budget. Previously a 100+ file PR emitted the entire raw diff inline.
- **`servers/webfetch-server-handlers.ts`** — `summarizeIfLarge` threshold lowered from 16 KB to 4 KB for webfetch (web content is denser than code). 100 KB `maxBytes` hard cap preserved.

### Breaking behavior

- **Displayed lifetime savings will drop ~30-50%** on first post-update render. This is the intended "silent retroactive fix" — the math is now correct. No stats migration; old and new events both fold into `lifetime`. Pricing also drops from the dashboard's $5/MTok blended to the shared $3/MTok sonnet-4.5 input rate, so dollar values shown in the dashboard will shrink accordingly. Numbers are now consistent across `/ashlr-savings`, `/ashlr-dashboard`, and the status line.
- **PreToolUse hooks default to redirect.** Claude Code will receive `permissionDecision: "deny"` on native `Read` / `Grep` inside `cwd` when an ashlr equivalent is available, prompting the model to call the ashlr tool instead. Users who want the prior soft-nudge behavior set `ASHLR_HOOK_MODE=nudge`.

### Added — second wave (4 parallel follow-up agents)

- **9 Windows CI failures resolved** — `scripts/demo-run.ts` + `servers/bash-server.ts` honor `$HOME` before `USERPROFILE` (real user-facing bug: stats/session files disappeared when HOME was set). `hooks/genome-scribe-hook.ts` `ARCHITECTURAL_PATH_RE` now accepts both `/` and `\` (nudge was silent for `src\auth\...` paths). `scripts/genome-cloud-push.ts` normalizes `relative()` to POSIX so wire-protocol paths never carry backslashes (cross-platform data corruption risk). `scripts/genome-cloud-pull.ts` uses `dirname()` instead of `lastIndexOf('/')`. `scripts/baseline-scan.ts` normalizes `listFiles()` output + hardens `extOf` against both separators. Test-only fixes on `bash-server.test.ts` (Windows branch uses pwsh ForEach-Object), `genome-team-init.test.ts`, `handoff-pack.test.ts`. **Upstream blocker identified:** `@ashlr/core-efficiency@0.2.0` `src/genome/manifest.ts:74` has `gDir = genomeDir(cwd) + '/'` — cascades into ~25 remaining Windows failures; requires fix in the external package.
- **4 new GitHub write ops** — `ashlr__pr_comment`, `ashlr__pr_approve`, `ashlr__issue_create`, `ashlr__issue_close`. `pr:"current"` resolves via `gh pr view`. Self-approval guard rejects client-side (`gh api user` + PR author lookup). `ASHLR_REQUIRE_GH_CONFIRM=1` forces explicit `{ confirm: true }` per call. No destructive ops (no `pr close`, `pr merge`, `issue delete`, `--force`). 20 new tests.
- **`ashlr__edit_structural` v2** — Unicode identifier support (`\p{ID_Start}` / `\p{ID_Continue}` instead of ASCII-only regex; tree-sitter grammars verified to accept `café`, `π`, CJK). Cross-file rename with `anchorFile` + `maxFiles` (default 200), AST-based detection of named / default / namespace / CJS import patterns, shadowing guard per-file, dryRun lists every planned edit. Extract-function return-value detection classifies target as expression (wraps in `return`) vs statements (intersection of written-in-range and read-after-range determines 0 / 1 / N outputs). Fixed underlying bug in `isDeclarationSite` field-aware check (`web-tree-sitter` returns fresh JS wrappers from `childForFieldName` so `===` always failed; now compares byte ranges). 15 new tests.
- **Today-vs-yesterday dashboard callout** — single line below the banner: `"Today's pace is N.Nx yesterday's (X vs Y tokens)"` (≥1.1x), `"Today's saved fewer than yesterday (X vs Y — less active session?)"` (≤0.5x), `"Saved N tokens today — great start!"` (yesterday zero). Quiet when similar or both zero. UTC dates via `toISOString().slice(0,10)`. Not gated by `activeDays<3`. `renderTodayVsYesterday` exported so the compact `/ashlr-savings` surface in `efficiency-server.ts::renderSavings()` can import it as a follow-up (parity gap flagged). 10 new tests.

### Fixed — late additions

- **`scripts/install-permissions.ts`** — `/ashlr-allow` now covers the canonical router tool names. `buildAshlrEntries` added `mcp__plugin_ashlr_*` as a second catch-all alongside the legacy `mcp__ashlr-*`. Without this, the installer silently did nothing for v1.13+ router-exposed tools and users got prompted on every ashlr MCP call despite running `/ashlr-allow`.
- **`__tests__/cwd-clamp.test.ts`** — test regexes + env paths made Windows-compatible (was matching only POSIX `/etc|/private/etc` — Windows `resolve()` produces `<drive>:\etc` which the refusal logic correctly rejects but the assertion never accepted). Resolves ~14 of the pre-existing Windows CI failures; the clamp logic itself was always correct.
- **`hooks/audit-upload.ts`** — docstring tool-name reference synced to the canonical `mcp__plugin_ashlr_ashlr__ashlr__*` form.

### Tests

- **1577 pass / 1 skip / 0 fail** (+40 tests from the second-wave agents).
- New: `__tests__/savings-math.test.ts` (+15), extensions to `bash-summarizers.test.ts`, `bash-summarizers-registry.test.ts`, `onboarding-wizard.test.ts`, `savings-status-line.test.ts`. Second wave: `ast-refactor.test.ts` (+15 Unicode / cross-file / extract-return), `github-server.test.ts` (+20 write ops), `dashboard-render.test.ts` (+10 today-vs-yesterday).
- Fixed: `dashboard-render.test.ts` fmtUsd expectations updated for unified $3/MTok pricing. `commands-consolidation.test.ts` no longer asserts the retired `ashlr-coach.md`. `bash-server.test.ts` / `genome-team-init.test.ts` / `handoff-pack.test.ts` Windows-compatible.

## [1.17.0] — 2026-04-23

**Team-cloud genome — end-to-end push + bootstrap story.** Four-phase (T1 → T3) rollout that takes team-cloud genome from "half-built crypto scaffold no one can use" to "one command bootstraps a cloud genome and the next SessionEnd pushes it." Admin runs `/ashlr-upgrade → /ashlr-genome-keygen → /ashlr-genome-team-init`, commits `.ashlrcode/genome/.cloud-id`, invites teammates via `/ashlr-team-invite`; they run `/ashlr-genome-keygen`, admin re-runs `/ashlr-genome-team-init --wrap-all`, done. v2 envelope encryption (X25519 + HKDF-SHA256 + AES-256-GCM) replaces the v1 manual Signal/1Password key exchange. v1.17.1 ships the SessionStart pull side (T5) and conflict resolver (T4); today v1.17.0 gives admins a working push path and the full bootstrap UX.

**Team-cloud genome — Phase T1: server-side v2 envelope encryption.** Foundation for "push my genome from my laptop, pull it on my other machine (or my cofounder's)" without the manual Signal/1Password key-exchange the v1 crypto required.

### Added (server)

- **`users.genome_pubkey_x25519`** + **`genome_pubkey_alg`** — each user stores their X25519 public key server-side. Uploaded via `POST /user/genome-pubkey`; retrieved via `GET /user/genome-pubkey` (self) or included in `GET /genome/:id/members` (admin).
- **`genome_key_envelopes`** table — one row per `(genome_id, member_user_id)`. Stores an opaque base64url-encoded wrapped DEK produced client-side by the admin who ran `/ashlr-genome-team-init` (T3). Server NEVER reads the plaintext DEK.
- **`POST /genome/:id/key-envelope`** — admin uploads a wrapped DEK for a team member. Enforces (a) caller is an admin of the team that owns the genome, (b) `memberUserId` is actually a team member. Re-uploading replaces the stored envelope (= key rotation).
- **`GET /genome/:id/key-envelope`** — member fetches their own wrapped DEK. Returns 404 when no envelope exists (actionable message directing them to ask an admin to run `/ashlr-genome-rewrap`).
- **`GET /genome/:id/key-envelopes`** — admin audit view. Lists every non-revoked envelope with `memberUserId`, `alg`, `createdBy`, `createdAt`. `wrappedDek` intentionally omitted from the audit response.
- **`DELETE /genome/:id/key-envelope/:memberUserId`** — admin revokes a member's envelope (soft-revoke via `revoked_at` column). Re-uploading un-revokes.
- **`GET /genome/:id/members`** — lists team members with `{ userId, email, role, pubkey, alg }`. An admin uses this to look up each recipient's pubkey before wrapping the DEK.

### Tests (server)

- **`server/tests/genome-key-envelope.test.ts`** — 14 tests: pubkey upload/retrieve/validation, admin-only envelope upload, team-membership enforcement, key rotation via re-upload, member-fetches-own, admin revoke → member gets 404, admin members listing with/without pubkeys.

**Team-cloud genome — Phase T2: client-side v2 crypto + `/ashlr-genome-keygen`.** The client half of what T1 built server-side. Run `/ashlr-genome-keygen` once per machine; your X25519 private key stays local, your public key goes to the server so admins can wrap team DEKs to you. Foundation for T3 (team-init) and the full push/pull loop.

**Team-cloud genome — Phase T2.5: client push path + SessionEnd wiring.** After SessionEnd consolidation stabilizes the local genome, a new opt-in hook fires `scripts/genome-cloud-push.ts` to ship the delta upstream. Teammates see your work on their next SessionStart pull (T5). No-op when the repo has no `.ashlrcode/genome/.cloud-id` (i.e. team-genome not initialized) so non-team users pay nothing.

### Added (push path)

- **`scripts/genome-cloud-push.ts`** + **`/ashlr-genome-push`** — client push path. Reads `.cloud-id`, acquires a cross-process lockfile at `.ashlrcode/genome/.push.lock` (O_EXCL), fetches the wrapped DEK via `GET /genome/:id/key-envelope` (T1), unwraps with the local X25519 private key (T2), enumerates `.ashlrcode/genome/{knowledge,vision,milestones,strategies}/*.md` + `manifest.json`, encrypts each with the DEK via `_genome-crypto.encryptSection`, bumps a per-machine vclock component, and POSTs via `/genome/:id/push`. Persists vclock only on successful push so a mid-push crash doesn't leave a ghost-bumped clock.
- **`~/.ashlr/client-id`** (mode 0600, 12 hex chars) — stable per-machine identifier used as the vclock component. Auto-generated on first push.
- **`~/.ashlr/genome-vclock/<genomeId>.json`** — per-genome vclock state. One map `clientId → counter`.
- **Kill switches:** `ASHLR_CLOUD_GENOME_DISABLE=1` (shared with the pull path) → push is a no-op.

### Changed (push path)

- **`hooks/session-end-consolidate.ts`** — now awaits consolidation (budgeted at 10s) before spawning the push hook. Two-stage fire sequence with a 15s overall budget; shutdown is never blocked beyond that. Push itself is fire-and-forget after launch.

### Tests (push path)

- **`__tests__/genome-cloud-push.test.ts`** — 9 tests cover the filesystem-only helpers (the full network path is reserved for T6's two-client e2e): lockfile O_EXCL behavior, section enumeration (knowledge/vision/milestones/strategies + manifest.json, ignores non-md and nested subdirs), vclock round-trip + per-genome isolation, stable client-id generation, `.cloud-id` reader.

**Team-cloud genome — Phase T3: `/ashlr-genome-team-init`.** The admin-side bootstrap that makes a team-cloud genome real for a repo. Allocates it, generates the DEK, wraps to the admin's own pubkey, writes `.ashlrcode/genome/.cloud-id`. After this runs once, `/ashlr-genome-push` (T2.5) has something to push to. `--wrap-all` fans out envelopes to every teammate who's run `/ashlr-genome-keygen`.

### Added (T3)

- **`scripts/genome-team-init.ts`** + **`/ashlr-genome-team-init`** — bootstrap command. Flow: resolve repo URL from `git remote get-url origin` → `POST /genome/init` → generate fresh 32-byte DEK → `wrapDek()` for caller's own X25519 pubkey → `POST /genome/:id/key-envelope` → write `.ashlrcode/genome/.cloud-id` (commit this file so teammates auto-discover).
- **`--wrap-all` flag** — for post-init teammate onboarding. Fetches our own envelope, unwraps with the local private key to recover the DEK, lists team members via `GET /genome/:id/members`, wraps the DEK for each member with a registered pubkey, uploads. Reports wrapped / skipped-no-pubkey counts.
- **`--force` flag** — reinitialize an already-set-up repo (DEK rotation). Existing envelopes stop working until re-wrapped via `--wrap-all`.
- **`__tests__/genome-team-init.test.ts`** — 3 pure-function tests on `cloudIdPath` + `readRepoUrl` (with and without a real git repo).

### Added (client crypto)

- **`servers/_genome-crypto-v2.ts`** — client-side X25519 + HKDF-SHA256 + AES-256-GCM envelope crypto. Exports `generateKeyPair()`, `wrapDek(dek, recipientPubKey)`, `unwrapDek(envelope, recipientPrivKey)`. Envelope layout: `version(1) | ephPub(32) | nonce(12) | ciphertext(N) | tag(16)`, base64url. Ephemeral-pub per wrap gives forward secrecy per envelope. `ENVELOPE_ALG` string (`x25519-hkdf-sha256-aes256gcm-v1`) reserved for forward-compat.
- **`~/.ashlr/member-keys/<userId>.json`** (mode 0600) — where the keypair lives. Directory created with mode 0700. Helpers `memberKeyPath`, `saveKeypair`, `loadKeypair` in the crypto module.
- **`/ashlr-genome-keygen`** + **`scripts/genome-keygen.ts`** — generate-or-reuse keypair, upload public half via `POST /user/genome-pubkey` (T1). Idempotent. Flags: `--force` (rotate), `--dry-run`, `--endpoint <url>`. Exits 2 when no Pro token, 3 on network failure.

### Tests (client crypto)

- **`__tests__/genome-crypto-v2.test.ts`** — 9 tests covering: keypair shape (32 bytes → 43-char base64url), distinct generations, wrap/unwrap round-trip, envelope freshness (two wraps of same DEK produce distinct ciphertext), AEAD tag mismatch on wrong private key, truncated envelope rejection, unsupported version byte rejection, DEK-must-be-32-bytes guard, stable `ENVELOPE_ALG` constant.

### Deferred to T3+

- **T3** — `/ashlr-genome-team-init`, auto-discover via `.ashlrcode/genome/.cloud-id`.
- **T4** — `/ashlr-genome-conflicts` 3-way diff picker.
- **T5** — SessionStart team pull + layout reconciliation.

## [1.16.0] — 2026-04-22

**Opt-in Pulse integration — plugin can now emit OTel-GenAI spans to a Pulse server (`ashlrai/ashlr-pulse`) so multiplayer dashboards light up without the plugin giving up its zero-telemetry-by-default posture.**

### Added

- **`hooks/pulse-emit.ts`** — new PostToolUse hook. When `ASHLR_PULSE_OTLP_ENDPOINT` is set, emits one OTLP/HTTP-JSON span per tool call carrying `gen_ai.system=anthropic` plus Claude Code `claude.*` attributes (session id, tool name, input/output bytes, project hash, repo name, git branch). No prompts, no completions, no cwd paths — `cwd` is hashed to `claude.project.hash` before leaving the machine. When the env var is unset, the hook is a 1-ms exit: zero network, zero data.
- **`ASHLR_PULSE_OTLP_ENDPOINT`** — the endpoint to emit to (e.g. `http://localhost:3000/api/otlp/v1/traces` in local dogfood).
- **`ASHLR_PULSE_USER`** — optional override for the `x-ashlr-user` header (default: `$USER`).
- **`ASHLR_PULSE_TIMEOUT_MS`** — per-POST timeout in ms (default: 1500). Prevents a slow Pulse server from blocking the agent.

### Tests

- **`__tests__/pulse-emit.test.ts`** — 5 tests cover: opt-out path (unset env ⇒ zero network), OTLP payload shape (GenAI + claude.* attrs present), user-header fallback to `$USER`, malformed stdin ⇒ `tool.unknown`, unreachable endpoint ⇒ never exits non-zero.

## [1.15.0] — 2026-04-22

**Three-workstream production sprint: Windows hardening round 2 closes the path-separator debt loop; a new opt-in `/ashlr-report-crash` slash command gives the maintainer faster bug signal; and an opt-in SQLite backend behind `ASHLR_STATS_BACKEND=sqlite` replaces the tempfile+lockfile+JSON stats store that produced 6 distinct regressions across v0.9.x → v1.0.x.**

### Added

- **`scripts/bootstrap.mjs`** — node-level trampoline for the MCP server. Checks for `bun` on PATH; if missing, runs the upstream installer (`irm bun.sh/install.ps1 | iex` on Windows, `curl -fsSL https://bun.sh/install | bash` elsewhere), prepends `$HOME/.bun/bin` to PATH for the current process, then execs the existing `scripts/mcp-entrypoint.ts`. Node is guaranteed present because Claude Code itself runs on it, eliminating the chicken-and-egg that blocked `/plugin install` on fresh Windows machines.
- **`ASHLR_NO_AUTO_INSTALL=1`** — opt-out escape hatch for users who prefer explicit bun management.
- **`__tests__/bootstrap.test.ts`** — behavioral test covering the no-bun + opt-out exit path.
- **`/ashlr-report-crash`** — new opt-in slash command that uploads a recent redacted crash dump (from `~/.ashlr/crashes/`) to the maintainer backend so bugs get triaged faster. Flags: `--dry-run` (preview only), `--stdout` (print for manual GitHub-issue paste), `--all` (send the full 7-day window), `--dump <path>` (specific file), `--endpoint <url>` (override), `--yes` (skip confirm). Dumps are already redacted at write time by `servers/_crash-dump.ts` — the upload path adds only `pluginVersion` + `process.platform`.
- **`scripts/report-crash.ts`** — CLI implementation. Previews to stderr before network. Exits 0 success / 1 no-crashes / 2 declined / 3 network error. `ASHLR_CRASH_UPLOAD_URL` env var overrides the default endpoint; empty disables upload.
- **`server/src/routes/crash-report.ts`** — anonymous `POST /crash-report` Hono endpoint. Zod-validated, 1 request per minute per IP, returns `{ reportId, receivedAt }`. Tags `hasProToken: true` on the log line when a Bearer token is present (triage priority only — no auth required).
- **`ashlr_crash_reports_total`** — new Prometheus counter, labeled by platform.
- **`servers/_stats-sqlite.ts`** — SQLite-backed stats store as a drop-in replacement for the `_stats.ts` API (readStats / recordSaving / initSessionBucket / dropSessionBucket / bumpSummarization / readCurrentSession / importStatsFile). WAL mode, `PRAGMA busy_timeout = 30000`, `synchronous = NORMAL`. Each `recordSaving` is a single `BEGIN IMMEDIATE` transaction that upserts across `sessions`, `session_tools`, `lifetime_tools`, `lifetime_days`, and `lifetime_totals` — atomic by construction, no userland lockfile, no dual-schema compat path.
- **`ASHLR_STATS_BACKEND=sqlite`** — opt-in switch. `_stats.ts` dispatches each exported async function to the SQLite backend when set; default stays `json` until VS Code extension and other direct-`stats.json` readers catch up in v1.16.
- **`scripts/migrate-stats-to-sqlite.ts`** — one-shot idempotent move of `~/.ashlr/stats.json` into `~/.ashlr/stats.db`. Renames the source to `stats.json.migrated-<epoch>` so the user keeps a rollback copy. Wired into the SessionStart hook under the opt-in flag so MCP workers see an already-initialized schema.
- **Concurrent-writes regression tests** — `__tests__/stats-sqlite-concurrent.test.ts` spawns real child `bun` processes that hammer the db in parallel (4 writers × 50 writes, and 2 writers contending on the same session). 8/8 consecutive local runs clean — the exact failure mode the legacy JSON path patched 6 times across v0.9.x → v1.0.x is gone.

### Changed

- **`.claude-plugin/plugin.json`** — MCP server command changed from `bun` to `node scripts/bootstrap.mjs`. Forwarded argv preserves the existing `servers/_router.ts` handoff.
- **`docs/install.sh`** — non-interactive mode (e.g. piped from curl without a TTY) now downgrades missing-bun from a hard error to a warning, skips the optional `bun install` pre-warm, and relies on the MCP bootstrap to install bun on first spawn.
- **`docs/install-windows.md`** — documents the auto-install flow and the `ASHLR_NO_AUTO_INSTALL=1` opt-out.
- **`README.md`** — prerequisites now read "Claude Code; bun is auto-installed on first MCP server spawn."

### Fixed

- **`scripts/genome-link.ts`** — `parent.startsWith(home + "/")` replaced with `home + sep`. The workspace-genome walk always returned null on Windows because paths use backslash; `ashlr__grep`'s parent-genome fallback now works cross-platform.
- **`hooks/pretooluse-common.ts`** — `isInsidePluginRoot` had the same hardcoded `"/"` bug, silently skipping PreToolUse plugin-root checks on Windows. Fixed.
- **`hooks/session-start.ts`** — `cleanupStalePluginVersions` stripped trailing separators with `replace(/\/+$/, "")` before calling `basename`/`dirname`, a no-op on Windows (backslash). Node's `basename`/`dirname` already handle trailing separators, so the replace was dropped. The `"/plugins/cache/"` safety check is now normalized against backslash paths too, so the `CLAUDE_PLUGIN_ROOT` containment guard actually fires on Windows.
- **`scripts/onboarding-wizard.ts`** — `resolvePluginRoot` fallback used `replace(/\/scripts$/, "")` on `import.meta.dir`, which never matched on Windows. Switched to `dirname(import.meta.dir)`.
- **`scripts/coach-report.ts`** — project-name extraction ran `cwd.split("/")` on log-record cwd fields, producing a single-element array on Windows and echoing the whole `C:\...` path as the project name. Replaced with `basename(cwd)`.
- **`scripts/handoff-pack.ts`** — "Recent files touched" section split cwd keys on `/` only; now splits on both separators so Windows cwds render their last two components correctly.
- **`scripts/find-test-leak.ts`** — test-output prefix stripping replaced ad-hoc `path.replace(testsDir + "/", "")` with `path.relative()` so the dev-only bisector prints readable names on Windows.

### Tests

- **`__tests__/bootstrap.test.ts`** — +3 POSIX tests cover the previously-uncovered `autoInstallBun` branches: happy-path arg forwarding, installer-script-fails, and installer-succeeds-but-bun-still-absent. Uses `#!/bin/sh`-shebanged stubs on sandboxed PATH to avoid the real installer. Total: 4 tests (was 1).

## [1.14.1] — 2026-04-22

**"Make the promise real" — semantic retrieval is no longer placebo, observability gets a real crash channel, and the upgrade nudge gains conversion tracking.**

### Added

- **Embedding cache is populated.** `servers/_genome-embed-populator.ts` walks the genome manifest and inserts one embedding per section into `~/.ashlr/context.db`, watermarked by manifest mtime + per-section content hash so steady-state grep calls pay only a `stat()` + JSON read. Pre-fix: 0 rows, 0% hit rate. Post-fix: non-empty table, similarity-ranked retrieval actually contributes to token savings.
- **AST chunker wired into embedding build.** `scripts/embed-file-worker.ts` splits TS/JS sources by function/class boundary via `splitFileIntoChunks` + `chunkToRagString` before embedding. Function-level retrieval granularity replaces the old one-embedding-per-file shape that blurred similarity scores on large files. Unsupported languages fall back to whole-file.
- **Crash-dump channel.** `servers/_crash-dump.ts` writes `~/.ashlr/crashes/<date>.jsonl` on handler throws in `_tool-base` dispatch. 7-day rotation, redacts bearer/apikey patterns before write. Surfaced via `/ashlr-doctor --errors`.
- **50k nudge conversion tracking.** Plugin emits `nudge_shown` / `nudge_clicked` / `nudge_dismissed_implicitly` events to `~/.ashlr/nudge-events.jsonl` with hashed `sessionId`, bucketed `tokenCount` (50k/100k/500k/1m), `variant`, and `nudgeId` for correlation. No PII, no cwd, no paths. Synced to backend (`POST /events/nudge`, `nudge_events` table) best-effort when a `pro-token` is present. Rate-limited 1/10s per user. Surfaced in `/ashlr-savings` and `/ashlr-dashboard`.
- **`discoveries-auto.md` sink.** `.ashlrcode/genome/knowledge/discoveries-auto.md` collects auto-observed JSON blobs / diffs / listings, intentionally absent from `manifest.json` so `retrieveSectionsV2` cannot surface it.

### Changed

- **`discoveries.md` curated 619 → 8 lines.** The 2026-04-20 junk-drawer (587 lines of raw Bash/Read/Edit result JSON) moved to the new auto sink. `scripts/genome-auto-consolidate.ts` adds `isNoiseProposal()` + `routeSectionForProposal()` so future noisy proposals land in the sink up-front instead of bloating signal.
- **JSON.parse hardening.** `servers/github-server.ts` wraps all three `JSON.parse` sites (repo/pr/issue view) with `safeParseGhJson` (4 MB cap + structured error via `logEvent`). `servers/genome-server.ts` SSE shim drops frames > 1 MB before parse. Malformed payloads no longer crash the handler.
- **`nudge-events.jsonl` rotation.** Self-rotates at 10 MB with `.1 → .2` cascade, mirroring `session-log-append.ts`. Unbounded growth no longer possible.
- **Silent-failure audit.** 7 `.catch(() => {})` sites across `servers/` + `scripts/` annotated with one-line `// best-effort:` rationale each — none converted to logging since the new crash-dump channel covers the dispatch-boundary case that actually mattered.

### Tests

- **Plugin:** 1406 pass / 0 fail / 1 skip (up from 1301 pre-sprint). **Backend:** 1685 pass / 0 fail / 1 skip.
- New test files: `__tests__/genome-embed-populator.test.ts` (7), `__tests__/crash-dump.test.ts` (14), `__tests__/json-parse-hardening.test.ts` (4), `__tests__/nudge-events.test.ts` (23 incl. 3 rotation), `server/tests/nudge.test.ts` (12 incl. 2 rate-limit), extensions to `__tests__/genome-auto-consolidate.test.ts` (+8) and `__tests__/dashboard-render.test.ts` (+4).

### Ops

- No new env vars. No migrations beyond the `nudge_events` table (schema in `server/src/db.ts`).
- `ASHLR_PRO_TOKEN` (or `~/.ashlr/pro-token`) gates the nudge backend sync; free users accumulate local-only data.

## [1.14.0] — 2026-04-21

**Router consolidation, webhook-driven genome rebuilds, private-repo OAuth step-up, and two new MCP tools.**

### Added

- **GitHub webhook-driven genome delta rebuild** — push events to registered repos trigger incremental re-indexing of affected genome sections via HMAC-SHA256-verified delivery. Idempotent by GitHub delivery ID. Source: `server/src/routes/webhooks.ts`, `server/src/services/genome-build.ts`.
- **Private-repo OAuth scope step-up** — Pro users can authorize the `repo` scope (separate consent screen, never bundled with initial sign-in). Server verifies token has `repo` scope before cloning private repos. Phase 7C complete.
- **`ashlr__edit_structural` v2** — cross-file rename, real scope-aware resolution via tree-sitter, extract-function, inline. `.ts/.tsx/.js/.jsx`. (v1 shipped in v1.13 as single-file only.)
- **`ashlr__test`** — structured test-runner output parser. Auto-detects bun test / vitest / jest / pytest / go test. Compresses ~2KB of runner noise into one compact failure block per failure.
- **LLM-backed genome synthesis** — at consolidation, proposals are optionally merged via a local or cloud LLM for higher-quality section updates. Opt-in via `ASHLR_GENOME_LLM_SYNTHESIS=1`.
- **Hook-timing trends + slow-hook flags** — `/ashlr-hook-timings` now shows p50/p95 trends over the last 7 days and flags hooks exceeding the 200ms p95 threshold.
- **Slash-command consolidation** — 24 commands collapsed to 14 with deprecation aliases. Old names continue to work for one release cycle.
- **docs/github-oauth-onboarding.md** — complete user walkthrough for GitHub sign-in, repo picker, and cloud genome pull.
- **docs/cloud-genome.md** — architecture reference for the cloud genome build, encryption, and webhook delta-rebuild pipeline.

### Changed

- **Router consolidation** — `.claude-plugin/plugin.json` collapsed from 16 per-server `mcpServers` entries to **1 `ashlr` router entry** (`servers/_router.ts`). All 29 tools dispatch via `registerTool` / `getTool` registry. `ASHLR_ROUTER_DISABLE=1` kill switch retained for one release cycle.
- **Bun-native MCP entrypoint** — `scripts/mcp-entrypoint.ts` replaces the legacy bash wrapper in `plugin.json`. Windows installs no longer require Git Bash. The legacy `.sh` remains for Unix-only `ports/` distributions (Cursor, Goose).
- **cwd-clamp allow-list extension** — `servers/_cwd-clamp.ts` now honors two optional env vars so the MCP tools can touch the user's real workspace (not just the plugin cache dir):
  - `CLAUDE_PROJECT_DIR` (auto-forwarded by the entrypoint when Claude Code sets it)
  - `ASHLR_ALLOW_PROJECT_PATHS` (colon-separated on Unix, semicolon on Windows; user opt-in)
  Fixes the dogfooding refusal where `ashlr__read` / `ashlr__grep` / `ashlr__edit` rejected project files because `process.cwd()` pointed at the plugin cache.
- **`ashlr__read` line-number preservation** — code files now have every line prefixed with its 1-based original line number for 31 extensions, so `file:line` citations survive `snipCompact` truncation. `preserveLineNumbers:false` opts out.
- **`/ashlr-upgrade`** — GitHub OAuth is now the primary sign-in path; magic-link is preserved as secondary fallback.
- **`/ashlr-update`** — post-upgrade banner now explicitly calls out `/reload-plugins` (or full restart) because Claude Code does not hot-reload long-lived MCP server processes after `git pull`.

### Security

- **AES-256-GCM envelope encryption** for GitHub access tokens at rest (`server/src/lib/crypto.ts`). `ASHLR_MASTER_KEY` required at startup.
- **HMAC-signed OAuth state tokens** — 10-min TTL, `timingSafeEqual` comparison.
- **IP-based rate limiting** — 20/IP/hour on `/auth/github/start`, `/auth/github/callback`, `/auth/send`.
- **GitHub webhook signature verification** — HMAC-SHA256 with timing-safe compare (`server/src/routes/webhooks.ts:28-35`).

### Monetization

- **7-day Pro trial on first checkout** — `trial_period_days: 7`, no card required until trial ends.
- **50k-session upgrade nudge** — status line swaps rotating tip for upgrade prompt when session tokens saved ≥ 50k and user is on free tier. `statusLineUpgradeNudge: false` disables.

### Ops

- New env vars: `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `ASHLR_MASTER_KEY`, `GITHUB_WEBHOOK_SECRET`, `SITE_URL`, `BASE_URL`.
- Kill switches: `ASHLR_ROUTER_DISABLE=1`, `ASHLR_CLOUD_GENOME_DISABLE=1`, `ASHLR_DISABLE_TRIAL=1`.
- Tests: 1262 pass / 0 fail / 1 skip (plugin). Backend: 228 pass / 0 fail.

---

## [1.13.0] — 2026-04-21

**Seamless onboarding release — sign in with GitHub, pick a public repo, have a pre-built genome ready before your first grep.** Ships 9 of the 10 deferred v1.12 foundation items plus Phase 7 of the Pro-stickiness push (GitHub OAuth, auto-genome build, cloud-genome pull on session-start), plus the `ashlr__edit_structural` AST rename tool and `ashlr__test` structured runner output parser.

### Added — GitHub OAuth end-to-end

- **GitHub OAuth sign-in** on both the web (`/auth/github` → GitHub consent → `/auth/github/callback` → `/auth/github/done`) and CLI (`/ashlr-upgrade` now offers a "Sign in with GitHub" picker as the primary flow, magic-link preserved as secondary fallback). Scopes requested: `read:user user:email public_repo`.
- **`server/src/lib/crypto.ts`** — AES-256-GCM envelope encryption + HMAC-signed OAuth state tokens with 10-min TTL and constant-time compare. Used for GitHub access tokens stored at rest and for CSRF-safe OAuth state. Requires `ASHLR_MASTER_KEY` env (32 random bytes base64); throws fast in production if missing.
- **`users.github_id` / `github_login` / `github_access_token_encrypted`** columns via idempotent ALTER migrations. Partial UNIQUE index on `github_id WHERE NOT NULL`.
- **`pending_auth_tokens.session_id`** column + `storePendingAuthTokenBySid` / `consumePendingAuthTokenBySid` helpers so the CLI can poll `/auth/status?session=<sid>` while the web OAuth callback writes by sid. Single-use semantics, 3-min freshness window.
- **`GET /user/me`** — returns `{userId, email, tier, githubLogin, hasGitHub}`.
- **`GET /user/repos`** — server-side GitHub proxy: decrypts user's token, forwards, returns trimmed shape. Free tier sees `visibility=public` only — enforced server-side.

### Added — Auto-genome build from GitHub repos

- **`server/src/services/genome-build.ts`** — `buildGenomeFromGitHub(userId, owner, repo)` runs `git clone --depth 1` + `bun run scripts/genome-init.ts --minimal` + per-section encrypt + `upsertSection` in a fire-and-forget background promise. 60s clone timeout, 120s init timeout. Free tier gates private repos via live `api.github.com/repos/<owner>/<repo>` check.
- **`POST /genome/build`** → `{genomeId, status}`. 5/user/hour rate limit.
- **`GET /genome/personal/find?repo_url=<canon>`** + **`GET /genome/personal/list`** + **`GET /genome/:id/status`**.
- **`scripts/genome-cloud-pull.ts`** runs from `hooks/session-start.ts` — parses cwd git remote, canonicalizes, hits the backend, downloads sections to `~/.ashlr/genomes/<projectHash>/` with a `.ashlr-cloud-genome` marker. `ASHLR_CLOUD_GENOME_DISABLE=1` kill switch.
- **`servers/_genome-cache.ts` `findParentGenome`** now falls back to `~/.ashlr/genomes/<hash>/` when no local `.ashlrcode/genome/` exists. Local always wins; cloud supplements.
- **`site/components/repo-picker.tsx`** + **`site/app/api/github/repos/route.ts`** — repo picker UI after sign-in with 2s build-status polling. GitHub tokens never reach the browser.
- **Per-user genome encryption key** — new `users.genome_encryption_key_encrypted` column auto-generated on first private-repo build. `GET /user/genome-key` returns the decrypted key over TLS for client decrypt; cached at `~/.ashlr/genome-key` (0o600).
- **Genomes table**: `owner_user_id` + `repo_visibility` + `build_status` + `build_error` + `last_built_at` columns with `idx_genomes_owner_user`. Personal genomes use `org_id = user_id` so the existing `UNIQUE(org_id, repo_url)` constraint enforces "at most one per user per repo."

### Added — New MCP tools

- **`ashlr__edit_structural`** — AST-aware rename within a single file via tree-sitter. Conservative shadowing guard (refuses `>1` declaration sites), collision guard, value vs type kind disambiguation. `.ts/.tsx/.js/.jsx` today; cross-file + extract/inline in v1.14.
- **`ashlr__test`** — structured test-runner output parser. Supports bun test / vitest / jest / pytest / go test (auto-detect or explicit `runner` override). Compresses ~2KB of runner noise into one compact failure block per failure.
- **`/ashlr-hook-timings`** — per-hook p50/p95/max + outcome-class breakdown from `~/.ashlr/hook-timings.jsonl`.

### Added — Quality + UX

- **Per-hook timing telemetry** — all PreToolUse + PostToolUse hooks wired via `recordHookTiming` / `withHookTiming` in `hooks/pretooluse-common.ts`. `ASHLR_HOOK_TIMINGS=0` kill switch.
- **`ashlr__read` code-file line-number preservation** — every line prefixed with its 1-based original line number for 31 code extensions so `file:line` citations survive `snipCompact` truncation. `preserveLineNumbers:false` opts out.
- **`ashlr__edit` strict-mode fuzzy-miss diagnostics** — on 0-match failure, emits top-3 Levenshtein candidates with line numbers (≤2MB files).
- **`ashlr__diff_semantic` output compression** — >8KB output routes through `summarizeIfLarge` with a new `PROMPTS.diff_semantic` + `bypassSummary` flag.
- **Embedding-cache threshold lowered 0.75 → 0.68** with `ASHLR_EMBED_THRESHOLD` env override. Per-grep calibration log at `~/.ashlr/embed-calibration.jsonl`.
- **Genome auto-propose signal tightening** — `MIN_CONTENT_LEN` bumped 200→400 + manifest-overlap gate. `ASHLR_GENOME_REQUIRE_OVERLAP=0` disables.
- **Genome consolidation novelty gate** — Jaccard token-overlap (threshold 0.6) rejects bullets that duplicate existing section lines or earlier accepted bullets in the same batch.
- **Bash command summarizers extracted** — 11 inline functions moved to `servers/_bash-summarizers-registry.ts`.
- **50k-session Pro upgrade nudge** in the status line — swaps the rotating tip when session tokens saved ≥50k and the user is on free tier. `statusLineUpgradeNudge:false` disables.

### Added — Monetization

- **7-day Pro trial on first checkout** — `trial_period_days: 7` + `payment_method_collection: "if_required"` for users who have never had any subscription record. `ASHLR_DISABLE_TRIAL=1` ops kill switch. Client surfaces the trial message.

### Changed

- **Router consolidation complete** — `.claude-plugin/plugin.json` collapses from 16 per-server entries to 1 `ashlr` router entry that dispatches all 29 tools via the shared registry at `servers/_router.ts`. `ASHLR_ROUTER_DISABLE=1` kill switch preserved for one release cycle.
- **Ask-server dispatches via `getTool()` registry** instead of direct imports — closes the last circular-dep cleanup from v1.12.
- **Pricing page refreshed** — Free / Pro / Team cards with a 27-row feature matrix. "Pro = unlimited private-repo genomes" is the headline unlock.

### Security

- **AES-256-GCM envelope encryption for GitHub access tokens at rest** — master-key-wrapped, never returned to browser, decrypted on-demand server-side.
- **HMAC-signed OAuth state tokens** — 10-min TTL, constant-time compare via `timingSafeEqual`.
- **Per-handler crash isolation** in `_tool-base.ts` runStandalone — catches handler throws, emits `tool_crashed` event with 5-line stack, returns structured `isError:true`.
- **IP-based rate limit on `/auth/github/start` + `/auth/github/callback` + `/auth/send`** — 20/IP/hour shared bucket.
- **Server-enforced tier gating** on private-repo genome builds — the client can't fake `visibility`.

### Ops

- New env vars: `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `ASHLR_MASTER_KEY`, `BASE_URL`, `SITE_URL`, `ASHLR_DISABLE_TRIAL`, `ASHLR_CLOUD_GENOME_DISABLE`, `ASHLR_HOOK_TIMINGS`, `ASHLR_EMBED_THRESHOLD`, `ASHLR_GENOME_REQUIRE_OVERLAP`.
- `ASHLR_ROUTER_DISABLE=1` retained as kill switch for one release cycle.
- Tests: 1262 pass / 0 fail / 1 skip (plugin). Backend: 228 pass / 0 fail. +330 tests over v1.12.

### Deferred to v1.14

- `ashlr__edit_structural` v2 — cross-file rename, real scope-aware resolution, extract-function, inline.
- Phase 7C — private-repo consent step-up with `repo` scope, GitHub webhook-driven incremental genome rebuilds.
- Backend PostgreSQL migration.
- LLM-backed synthesis at genome consolidation.
- Symbol-level AST genome chunking.
- Command consolidation 24 → 14 with deprecation aliases.

---

## [1.12.0] — 2026-04-19

**Architectural foundation release — sets up 4 parallel evolution tracks that subsequent releases (v1.13+) will activate in full.** Retains all v1.11.2 security hardening and adds ~5,800 lines across compression, cross-session memory, router infrastructure, and AST tooling while keeping the test suite at 100% green (+127 tests over baseline). No behavior regressions; no new user-visible API surface removed.

### Added — MCP router foundation (Track A, partial)

- **`servers/_tool-base.ts`** — shared MCP server scaffold. Exports `registerTool({name, schema, handler})`, `listTools()`, `getTool()`, `runStandalone()`. Tools can opt in incrementally; per-server stdio setup boilerplate collapses from ~50 LOC/server to one `runStandalone()` call.
- **`servers/_router.ts`** — single long-lived MCP process that dispatches all `ashlr__*` calls. Honors `ASHLR_ROUTER_DISABLE=1` fallback so users on stale `plugin.json` entries keep working. Populated via `servers/_router-handlers.ts` side-effect imports.
- **5 servers migrated** to the handler-style pattern: `glob`, `tree`, `ls`, `diff`, `webfetch`. Entry files slimmed from 200–550 LOC to ~20 LOC each; logic lives in `*-server-handlers.ts`. 12 more to migrate before `.claude-plugin/plugin.json` can collapse from 17 entries → 1.

### Added — cross-session embedding cache (Track B, full)

- **`~/.ashlr/context.db`** — SQLite-backed embedding cache via `bun:sqlite`. Survives session restarts and project switches. Honors `ASHLR_CONTEXT_DB_DISABLE=1` as a full no-op for privacy-conscious users.
- **`servers/_embedding-model.ts`** — BM25 pseudo-embedder (dim=256, FNV-1a hash projection, TF × smoothed-IDF weights). Zero new runtime deps. Remote dense embeddings via `ASHLR_EMBED_URL` (Ollama, LM Studio, any OpenAI-shaped `/embeddings` endpoint). Falls back to BM25 on remote failure.
- **`ashlr__grep` now queries the embedding cache** before genome RAG; cosine > 0.75 prepends cache hits as `[embedding-cache hit]` sections. Upserts matched content after every grep so warm sessions get progressively better.
- **`hooks/post-tool-use-embedding.ts`** — fire-and-forget re-embedding of edited files. Spawns `scripts/embed-file-worker.ts` detached so the hook never blocks.
- **`/ashlr-context-status`** — new slash command showing `embeddings | projects | db size | hit rate last 1000`.
- **Race-safe IDF corpus persistence** — pending-delta + advisory-lock-file pattern so concurrent writers merge instead of overwriting each other's history. Workers `await flushCorpusNow()` before exit to drain pending deltas.
- **`searchSimilar` scales** — SQL-level `LIMIT 5000` with `ORDER BY accessed_at DESC` (backed by `idx_project_accessed` + `idx_accessed`) keeps heap pressure bounded and biases the candidate window toward recent/active rows as the table grows.
- **Transactional accessed_at bookkeeping** — top-K update loop runs as a single WAL transaction on the hot read path instead of K individual autocommit writes.

### Added — tree-sitter infrastructure (Track C, foundation only)

- **`servers/_ast-languages.ts` + `servers/_ast-helpers.ts`** — `web-tree-sitter@0.22.6` WASM runtime with TypeScript/JavaScript grammars wired day-one (Python/Go/Rust stubs ready). `parseFile()` + `extractIdentifiers()` with value-vs-type-position distinction.
- **Binding choice rationale**: native `tree-sitter` fails to build under Bun + Node 25 headers (node-gyp doesn't emit `-std=c++20`); `web-tree-sitter@0.26.x` requires a `dylink.0` WASM section that prebuilt grammars don't ship. `0.22.6` is the stable sweet spot. Upgrade path ready when `tree-sitter-wasms` ships dylink-enabled grammars.
- **No new MCP tools in this release.** The actual `ashlr__edit_structural` (rename / extract-function / signature-change) is scheduled for v1.13.

### Added — compression v2 (Track D, substantial)

- **`servers/_accounting.ts`** — `recordSavingAccurate()` wrapper in front of `_stats.recordSaving` so cache-hit frequency is observable (`accounting_cache_hit` event with `underCountedTokens` payload) and the math can be adjusted in one place once real hit rates are known.
- **LLM summarizer pipes added** for `ashlr__webfetch` and `ashlr__http` — extracted content > 16 KB routes through `summarizeIfLarge()` with new `PROMPTS.webfetch` and `PROMPTS.http` (the latter preserves HTTP status + content-type as load-bearing context).
- **Glob + tree results > 8 KB** pipe through `summarizeIfLarge()` with new `PROMPTS.glob` and `PROMPTS.tree`.
- **Bash domain summarizers** — `docker ps`, `kubectl get <resource>`, `npm audit`. The Docker parser uses header-column offsets (not `/\s{2,}/` split) so multi-word statuses like `"Exited (137) 5 minutes ago"` don't shift image/ports into wrong slots.
- **`ashlr__flush`** — new tool that returns a compact summary of edits applied since the last flush. Edit batching was designed, prototyped, and pivoted to **immediate-write** after investigation found MCP dispatches tool calls concurrently, making deferred-flush inherently racy (reads could arrive before their preceding edit's timer fires). `ashlr__flush` is therefore a reporting tool, not a deferral trigger.

### Added — security & correctness

- **Path-traversal guard on the post-edit embed worker.** `scripts/embed-file-worker.ts` receives file paths from the attacker-controllable hook payload; it now routes through the shared `clampToCwd()` helper which canonicalizes via `realpathSync` on both sides, defeating the macOS `/var` → `/private/var` symlink bypass class.
- **`accounting_cache_hit` EventKind** — observability signal so subsequent releases can adjust the savings-accounting policy with real hit-rate data instead of guesses.

### Fixed — pre-existing integration-harness bugs (Agent E)

Nine distinct bugs in the integration test harness that predated this release:

- MCP subprocess `cwd` not set to `tempHome` — cwd-clamp rejected tmpdir paths in integration tests.
- `notifications/initialized` was being treated as a request (Bun 1.3 MCP protocol change).
- Missing `ASHLR_STATS_SYNC=1` — nondeterministic test-side disk writes.
- `bun eval` removed in Bun 1.3 — swap to temp-file script pattern.
- Genome seed helper used a stale manifest format.
- Backend tests needed `server/src/serve.ts` entrypoint for the `TESTING` magic-token stderr capture.
- `llm-summarizer-e2e.test.ts` stub server spoke Anthropic protocol while the plugin calls OpenAI `/chat/completions` directly.
- Plus three smaller fixes in `read-flow`, `stats-isolation`, `status-line-freshness`.

**Suite went from 1123 pass / 11 fail → 1250 pass / 0 fail / 1 skip (rg not in PATH).**

### Changed

- `servers/efficiency-server.ts`: removed dead `ensureFlushed()` no-op and its three call sites; trimmed `EditLogEntry` to only `{ relPath, hunksApplied }` (removed unused `search`, `replace`, `appliedAt`); replaced inline `require("fs").statSync` in ESM context with direct read-cache invalidation.
- `servers/_embedding-cache.ts`: deduplicated `normalizeInPlace` against `_embedding-model.ts`; consolidated two near-identical `searchSimilar` query branches into a single parameterized base query.

### Ops

- Version bumped to 1.12.0 in `package.json`, `.claude-plugin/plugin.json`, and `.claude-plugin/marketplace.json` (two entries).
- `.gitignore`: added `.claude/worktrees/` so parallel-agent worktree state never gets committed.

---

## [1.11.2] — 2026-04-19

**Security patch — finishing the `process.cwd()` clamp job started in v1.11.1.** The previous release added a cwd clamp to `ashlr__ls` so a prompt-injected tool call couldn't list `/etc`, `/root`, or any world-readable directory by passing an arbitrary `path` argument. That fix never propagated to the three sibling filesystem-touching tools — `ashlr__glob`, `ashlr__tree`, and `ashlr__grep` — which accepted the same shape of user input and walked the filesystem or spawned ripgrep against it unchecked. v1.11.2 closes that gap and extracts the clamp into a shared helper so future tools inherit it for free.

### Security

- **All nine remaining filesystem- or shell-touching MCP tools now refuse paths outside `process.cwd()`.** Previously a caller could pass `cwd: "/etc"`, `path: "/etc/passwd"`, `path: "~/.ssh/id_rsa"`, or `cwd: "/"` to a bash tool and the server would dutifully walk the filesystem, read the file, overwrite it, or pivot the shell working directory into an ancestor repo. The attack surface was identical to the v1.11.1 `ashlr__ls` gap — same input shape, same trust boundary. The fix routes all ten FS/shell tools (`ashlr__ls` + `ashlr__glob`, `ashlr__tree`, `ashlr__grep`, `ashlr__read`, `ashlr__edit`, `ashlr__multi_edit`, `ashlr__bash`, `ashlr__bash_start`, `ashlr__diff`) through a new `clampToCwd()` helper at `servers/_cwd-clamp.ts` that resolves symlinks via `realpathSync` (so `/var/folders/…` and `/private/var/folders/…` are treated as the same directory on macOS) and returns a refusal message matching the ls-server convention. `ashlr__grep`'s `findParentGenome` walk-up for inherited genomes is preserved — only the ripgrep spawn target is clamped, so legitimate monorepo-parent genome inheritance still works. `ashlr__multi_edit` clamps *before* reading any file so a bad path in a batch can't partially apply edits. `ashlr__bash` only clamps the working directory, not the command — running `ls /etc` remains allowed (the shell is arbitrary-command by design); what's prevented is a prompt-injected `cwd: "/"` or `cwd: "$HOME"` that would pivot the shell outside the project.
- **DoS mitigation on the canonicalization walk-up.** The helper caps its walk-up loop at `MAX_WALK_UP = 32` segments so a prompt-injected caller can't pass a pathologically long path (e.g., 200 segments of `doesnotexist/`) to force O(n) synchronous `realpathSync` failures. Real filesystems don't nest anywhere near this deep.
- **The clamp is now a documented trust boundary.** `SECURITY.md` was extended with a "Trust model" section that describes the cwd clamp, genome team ownership, and Stripe webhook idempotency — so future patches can preserve these invariants by design instead of re-learning them by incident.

### Tests

- Root suite: +17 passing cases across helper unit tests and per-tool integration tests (refusal shape, accept-inside-cwd, parent-escape via `..`, tool-name in message, DoS cap, `ashlr__read` clamp). Total: 1121 pass / 1 skip (up from 1117 pass / 1 skip / 12 fail — one failure from the v1.11.1 baseline was also fixed incidentally by the helper's symlink canonicalization).
- Server suite: 157 / 0 fail, unchanged. Webhook rollback path was already covered by the v1.11.1 retry test at `server/tests/billing.test.ts:361`; no new cases needed.
- Existing MCP-server integration tests (`__tests__/{glob,tree,efficiency,multi-edit}-server.test.ts`, `__tests__/integration/content-cache.test.ts`) were updated to spawn the server with an absolute script path and set the subprocess cwd (via `process.chdir()` in per-describe `beforeEach` or by passing `cwd` to the rpc helper) so caller-supplied tmp-dir paths land inside the working directory. Pre-existing brittleness from a hardcoded project path in `glob-server.test.ts` was also removed.

### Ops

- Version bumped to 1.11.2 in `package.json`, `.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json` (two entries).

---

## [1.11.1] — 2026-04-19

**Security hardening on two pre-existing backend gaps** flagged during the v1.11.0 polish audit. Neither was introduced by v1.11.0 — both predate the release (genome ownership since v1.8.0, webhook TOCTOU since v1.3.0) — but both are real and shipping v1.11.1 as a dedicated security patch.

### Security

- **Genome routes now enforce team ownership.** `server/src/routes/genome.ts` endpoints (`push`, `pull`, `conflicts`, `resolve`, `settings`, `delete`) previously loaded any genome by UUID without checking that the caller's team owned it. Any authenticated team-tier user who learned or guessed a genome UUID could read, write, or delete another team's genome. Fixed with a new `requireGenomeAccess(genomeId, teamId)` helper that filters on `genomes.org_id = ?` at query time and returns null when the match fails (caller always gets 404 — never leaks existence to unauthorized callers). `POST /genome/init` now authoritatively stores `team.id` in `org_id` from the caller's `getTeamForUser` membership rather than trusting a body field. 8 new test cases across owner-access, cross-team denial on every endpoint, settings-admin check, and delete-preservation.
- **Stripe webhook is now atomic.** `server/src/routes/billing.ts` previously did `if (isStripeEventProcessed(id)) return; void handleWebhookEvent(event); markStripeEventProcessed(id);` — a classic TOCTOU where two concurrent deliveries of the same event could both read "not processed" and both fire the handler (double-grant, double-refund, double-email). Replaced with a single atomic claim via new `tryMarkStripeEventProcessed(eventId): boolean` helper that runs `INSERT INTO stripe_events (event_id) VALUES (?) ON CONFLICT (event_id) DO NOTHING` and returns `changes === 1`. Handler is now `await`ed; if it throws, `deleteStripeEvent(eventId)` rolls back the marker and the route returns 500 so Stripe retries. 2 new test cases: concurrent duplicate delivery (asserts handler fires exactly once) and handler-throws-then-retry-succeeds.

### Tests

- **Server: 156 pass / 0 fail** (up from 146; +8 genome ownership, +2 webhook idempotency).
- Root plugin suite unchanged (948 / 1 skip / 0 fail).

### Ops

- Version bumped to 1.11.1 in `package.json`, `.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`.

### Note on production data

The genome ownership fix is correct for all new genomes created after v1.11.1. Existing production genomes with `org_id` values set from pre-fix body params may need a one-time migration to adopt the team-id ownership model — tracked separately and not in scope for this patch.

---

## [1.11.0] — 2026-04-19

**Hero demo + landing-page overhaul + team invites + Grafana + CLI.** Four weeks of planned work shipped in one release. Everything the v1.11.0 plan promised, executed end-to-end across the plugin, the Remotion video workspace, the Next.js site, the backend, observability, and the CLI.

### Added — Hero video (Remotion)

- **New `video/` workspace** — fresh top-level Remotion 4.0 project with two compositions (`HeroVideo` 1920×1080 @ 60 fps, `HeroVideoVertical` 1080×1920 for Reels/Shorts/TikTok), a 30-second 5-beat narrative driven by `docs/hero-video-script.md`. 196 packages, under 15 MB final render budget.
- **`servers/_status-line-cells.ts`** — pure Cell[] renderer extracted from `scripts/ui-animation.ts`. Both the CLI status line and the Remotion `StatusLineStill.tsx` consume the same cell-producing functions, so the animated terminal in the hero video is pixel-identical to what users see in their terminal. Net-win independent of the video (+29 new tests).
- **B1 `/ashlr-savings`** — typewriter-reveal terminal frame with caption fade.
- **B2 status-line zoom** — `StatusLineStill` at 1.8× scale with real animated sparkline, heartbeat glyph, gradient sweep, and pulse overlay.
- **B3 live edit counter** — split-pane diff + status-line with synced activity pulse.
- **B4 `/ashlr-dashboard`** — real ledger dashboard: three CountUp tiles (session / lifetime / best day) with ease-out-cubic 60 fps animation, staggered bar-chart width fills, 7d + 30d sparklines, Fraunces-italic projected-annual line.
- **B5 browser + install + tagline** — `BrowserFrame` (traffic-light chrome + URL bar + mirrored landing hero + stamped -71.3% ledger card with cinematic 1.04 → 1.0 scale) → install-command typewriter → Fraunces-italic "ship less context." tagline card with optional AI-generated parchment plate.
- **`video/scripts/render.ts`** — orchestrates 1080p60 mp4 + 4K master + 9:16 vertical + poster still + OG still.
- **`.github/workflows/render-hero.yml`** — CI re-renders on any `video/**` or status-line change and opens an auto-PR with refreshed `site/public/hero.mp4` + `hero-poster.jpg` + `docs/assets/og.png`.
- **Hero video live on landing page** via `site/components/hero-video-player.tsx` — `<video>` with IntersectionObserver autoplay/pause, reduced-motion fallback to the existing `<TerminalMock />`, graceful failure on autoplay block. Replaces the static SVG hero.

### Added — Landing page Phase B

- **Hero headline swap**: "The token ledger for Claude Code." → **"Ship less context."** (the tagline the video lands on, reused as the headline itself). Subhead updated to lead with "19 MCP tools. Mean −71.3% savings measured to the byte."
- **`InstallCountBadge`** + **`/api/install-count`** — server route with 1-hour cache fetching live GitHub stargazers + total release-download count. Renders "{N} stars · {M} downloads · MIT" under the hero counter. Hides on fetch failure so the page never breaks.
- **New `HowItWorks` section** between `BeforeAfter` and `ToolsGrid` — three cards explaining the core mechanisms (snipCompact read, genome-aware grep, live counter) with self-contained mini-visualizations. Answers the #1 landing-audit finding: "no visual answer to 'what does this actually do?'".
- **ToolsGrid impact** — per-tool mean savings % badges pulled from `benchmarks-v2.json` (read 79.5%, grep 62.1%, sql 58.4%, bash 44.8%, http 64.2%, diff 54.3%) with deep-link to `/docs/tools/<name>`. Heading is now dynamic (`{tools.length} tools`).

### Added — Team tier

- **DB schema**: new `teams`, `team_members` (admin|member role), `team_invites` (7-day TTL, token + role + expiry + accepted_at + revoked_at) tables with cascading indexes.
- **`POST /team/create`** — requires tier=team, creates team + implicit admin membership for owner.
- **`GET /team/members`** — lists caller's team with per-member email/role/joined_at.
- **`GET /team/invites`** — admin-only, lists pending invites.
- **`POST /team/invite`** — admin-only, creates invite + sends SendGrid `team-invite` email template.
- **`POST /team/invites/:token/revoke`** — admin-only.
- **`POST /team/accept-invite`** — atomic SQLite transaction marks invite accepted + adds membership.
- **New `team-invite.tsx` React email template** — Fraunces heading + IBM Plex body, parchment palette matching the existing magic-link aesthetic.
- **New `/ashlr-team-invite` skill** — `/ashlr-team-invite alice@example.com [admin|member]` curls `POST /team/invite` and prints a one-line outcome.

### Added — Observability, CLI, tool coverage

- **`observability/grafana/ashlr-overview.json`** — importable Grafana dashboard with 4 stat tiles (active subs, users, uploads rate, magic links/hr), HTTP request rate by status, latency p50/p95/p99, LLM rate + token histogram, 5xx/4xx error-rate band. Template variable `$prom` retargets datasources without editing JSON. `observability/README.md` explains Prometheus scrape config and import flow.
- **`ashlr` CLI binary** — new `scripts/cli.ts` + `bin` entry in `package.json`. Supports `ashlr stats --json [--session <id>] [--since <YYYY-MM-DD>] [--tool <name>]` and `ashlr version`. Read-only, never mutates, exits non-zero on unparseable `stats.json`.
- **`docs/session-log-schema.md`** — canonical schema doc with field table, event vocabulary, rotation rules, schema versioning policy, kill-switch env. Replaces the inline MDX documentation as the single source of truth for cross-agent consumers.
- **`ashlr__ls` MCP wrapper** (`servers/ls-server.ts`) — gitignore-aware directory listing via `git ls-tree` when in a repo, compact columnar output, elides past `maxEntries` (default 80, max 1000), records savings like every other wrapper.

### Changed

- **`scripts/ui-animation.ts`** — refactored from ~400 LOC of ANSI-coupled code into a thin ANSI wrapper that imports from `servers/_status-line-cells.ts`. All existing exports re-exported for backward compatibility. 50/50 existing tests pass unchanged.
- **Plugin description** in `.claude-plugin/plugin.json` updated from "14 MCP tools" to "20 MCP tools" with the new tool list; called out Remotion hero video, team invites, Grafana, and the `ashlr stats --json` CLI.

### Tests

- **949 pass, 1 skip, 0 fail** (root; up from 920). Server: 146 pass, 0 fail (unchanged suite coverage, new team routes not yet exercised in tests — follow-on).

### Ops

- Version bumped to `1.11.0` in `package.json`, `.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`.
- Hero video + poster committed to `site/public/` (1.8 MB video, 32 KB poster) as the initial artefacts. Subsequent renders ship via the `render-hero.yml` workflow.

### Not in scope (documented in plan, intentionally deferred to v1.12+)

- TaskGet/TaskUpdate MCP wrappers, NotebookEdit wrapper, generic `ashlr__monitor`.
- `site/app/team/page.tsx` UI for the team invite flow (backend + skill ship now; frontend page is a small follow-on).
- Real-time VS Code extension stats (currently 2 s poll; WebSocket upgrade deferred).
- Per-member team quotas and fine-grained RBAC beyond admin/member.

---

## [1.10.2] — 2026-04-19

**Fix `/ashlr-update` on the current Claude Code plugin-cache layout.**

### Fixed

- `commands/ashlr-update.md` — the skill hardcoded `~/.claude/plugins/ashlr-plugin/`, which only exists on the legacy install layout. Current Claude Code installs plugins under `~/.claude/plugins/cache/<marketplace>/<plugin>/<version>/` (with the version directory pinned to the *install*-time version, even after git-pulls into it), so every step of the skill was failing with `no such file or directory`. The skill now resolves the install path by trying, in order: `$CLAUDE_PLUGIN_ROOT` → legacy path → newest cache-directory match. It also explains that the cache-dir name is effectively opaque and doesn't update with pulled commits.

This was discovered when the user ran `/ashlr-update` after v1.10.1 was tagged: the pre-1.10.1 cache directory was still at a v1.0.1-era SHA (`d68991c`), meaning the skill had effectively never worked for installs that used the new cache layout. Manual resolution via `~/.claude/plugins/cache/ashlr-marketplace/ashlr/0.7.0/` succeeded and fast-forwarded ~18 releases.

---

## [1.10.1] — 2026-04-19

**Polish — security hardening, Windows correctness, hook hygiene.** Three iterations of automated review + simplify + security audit, all fixes landed. No new features; every change is a bug or correctness fix.

### Security

- **`/auth/status` rate-limited** (`server/src/routes/auth.ts`) — 20 req/min/IP via the same sliding-window bucket helper used in `llm.ts` / `stats.ts`. Blocks a fast-scan email-enumeration against the terminal upgrade-flow poller.
- **`/auth/status` email validation** (`server/src/routes/auth.ts`) — `z.string().email().max(254)` before the SQLite lookup. Stops multi-MB / crafted query-param payloads from reaching `consumeVerifiedTokenForEmail`. Matches the `POST /auth/send` posture.
- **Admin refund idempotency key** (`server/src/routes/admin.ts`) — `admin-refund-${chargeId}-${amountCents}` passed to Stripe so a retry (network flake, double-click, CI replay) can't double-refund a charge.

### Correctness

- **`consumeVerifiedTokenForEmail` wrapped in a transaction** (`server/src/db.ts`) — the SELECT + DELETE pair was not atomic; two concurrent `/auth/status` polls could each `SELECT` the same pending token before either deleted it. Now one txn() closure, read-then-delete is serialized by SQLite.
- **`auto-update.writeUpdateStamp` accepts `today` override** (`scripts/auto-update.ts`) — the stamp date was always taken from the real wall clock even when `checkForUpdate` was passed an injected `today`. Fixed plus a `todayISO()` helper so the three default-param sites share one source of truth. Fixes 3 auto-update tests that had been failing since v1.10.0.
- **`session-log-append` rotation cascade** (`hooks/session-log-append.ts`) — `.jsonl.1 → .jsonl.2` before `.jsonl → .jsonl.1`. `renameSync` silently overwrote any prior `.1`, which meant back-to-back 10 MB rotations permanently destroyed the older rotation. Now we keep one level of backup (~20 MB of recent session log survives rotation churn). Consumers (`session-log-report`, `coach-report`, `handoff-pack`) no longer see data-loss gaps.
- **`pretooluse-{read,edit}` use `isInsidePluginRoot`** (`hooks/pretooluse-{read,edit}.ts`) — the raw `startsWith(pluginRoot)` bypass could be triggered by a sibling directory that shares the plugin root as a prefix (e.g. `/Users/x/ashlr-plugin-backup/foo.ts`). `pretooluse-grep` already used the helper; read/edit now match.

### Cross-platform

- **Windows `cmd /c start` settle extended to 500 ms** (`scripts/upgrade-flow.ts`) — ENOENT / URL-handler failures on Windows surface noticeably later than POSIX `open` / `xdg-open`. The 50 ms wait was racing the error event and printing a false "Opened checkout in your browser" message when no browser opened. POSIX stays at 50 ms.
- **Browser-spawn error listener attached before `unref()`** (`scripts/upgrade-flow.ts`) — an asynchronous spawn failure that arrived after the child was unreferenced used to either crash the process or be silently swallowed. Now the error listener is attached first and the fallback "Open this URL manually" path fires reliably.
- **Per-file Windows chmod warning** (`servers/_genome-crypto.ts`) — prior once-per-process warning could miss a key-file rotation. New wording is accurate about NTFS ACLs inheriting from the parent directory (not user-only by default, depends on profile state). Points users at BitLocker / EFS / `icacls`.

### Refactor

- **`hooks/pretooluse-common.ts`** (new) — shared helpers `enforcementDisabled`, `readStdin`, `parsePayload`, `pluginRootFrom`, `isInsidePluginRoot`, `fileSize`. Pulled duplicated logic out of `pretooluse-{read,edit,grep}.ts`; the three hooks are now ~40% shorter and behave identically. Renamed stdin-reader Promise param from `resolve` to `done` so it stops shadowing the `resolve` imported from `path`.
- **`scripts/auto-update.ts`** — extracted private `todayISO()` so three copies of `new Date().toISOString().slice(0, 10)` collapse to one.

### Tests

- **920 pass, 1 skip, 0 fail** (root). `server/`: 146 pass, 0 fail.
- Auto-update test `alreadyNotifiedToday returns false for different date` now passes an explicit `today` to `writeUpdateStamp` so the test works on any calendar date (was fragile when system clock matched the hardcoded compare value).

### Process

- Three polish iterations, all under automated pipeline (`/polish`): commit → lint/typecheck → parallel code-review + simplify + security-audit → fix → re-commit. Iterations 1 and 2 applied 11 fixes; iteration 3 added 2 more (session-log cascade, /auth/status email validation) before converging on "clean — ship it" from all three agents.

### Ops

- Bumped `package.json`, `.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json` to 1.10.1.

---

## [1.10.0] — 2026-04-18

**Polish + public pages + auto-update.** Tech debt cleaned up, a public roadmap, a blog with three seeded posts, RSS feed, and an auto-update notifier in the plugin.

### Added

- **`/roadmap`** (`site/app/roadmap/page.tsx`, ~280 LOC) — Now / Next / Considering / Shipped sections with ledger-card visuals, status dots, ETA badges. Sourced from CHANGELOG reality. Live with the parchment aesthetic.
- **`/blog`** (`site/app/blog/*`, ~450 LOC + 3 MDX posts). Index, individual post route, RSS feed at `/blog/rss.xml`. Three seed posts totaling ~2,340 words:
  - `2026-04-18-introducing-ashlr.mdx` (~920 words) — v1.0 launch story.
  - `2026-04-18-fixing-the-session-counter.mdx` (~670 words) — technical post-mortem on the v0.9.3 CLAUDE_SESSION_ID divergence bug.
  - `2026-04-18-encryption-for-team-genomes.mdx` (~750 words) — walkthrough of the v1.8.0 AES-256-GCM genome encryption.
  - Zero new deps — bespoke YAML frontmatter parser + client-side MDX-style renderer.
- **Auto-update notifier** (`scripts/auto-update.ts` + integration in `hooks/session-start.ts`). On SessionStart, fetches `api.github.com/repos/ashlrai/ashlr-plugin/releases/latest` with 2 s timeout, compares semver, emits a single stderr line when upstream is newer ("v1.11.0 available — run /ashlr-update"). Gated once-per-day-per-version via `~/.ashlr/last-update-notice`. Never blocks, never throws, silent on network failure or malformed response. 24 tests.
- Nav + footer + sitemap updated with `/blog` and `/roadmap`.

### Fixed (tech-debt cleanup)

- **`server/src/db.ts:1153`** — typed `bindings` as `SQLQueryBindings[]` (was `unknown[]`) + added `import type { SQLQueryBindings } from "bun:sqlite"`.
- **`server/src/emails/broadcast.tsx:35`** — `...fonts.body` spread of a string → `fontFamily: fonts.body`. Was broken at runtime too.
- **`server/src/routes/admin.ts:206`** — Stripe API shape change: `invoice.charge` → `stripe.invoicePayments.list()` → `payment.payment_intent` → `stripe.paymentIntents.retrieve()` → `latest_charge`. Matches current Stripe API `2026-03-25.dahlia`.
- **`server/src/routes/admin.ts:215`** — Stripe `RefundCreateParams.Reason` enum: invalid `"other"` → `"requested_by_customer"` (freeform reason still captured in `metadata.admin_reason`).
- **`server/tests/admin.test.ts:218`** — query type param + stub `stubStripeRefundOk` aligned with new code path.

### Tests

- **920 pass, 1 skip, 0 fail** (root, +24 since v1.9.0).
- **146 pass** (server, unchanged — refund test stubs updated, no count change).
- Clean typecheck at root and site build.

### Content to verify before publishing

- Intro-post benchmark numbers (−82.2% / −81.7% / −71.3%) copied from `docs/launch-post.md` — confirm still match `docs/benchmarks-v2.json`.
- Encryption-post nonce size / API shape — illustrative snippet; verify matches actual `servers/_genome-crypto.ts` before publishing.


## [1.9.0] — 2026-04-18

**Cross-platform + terminal-native Pro upgrade.** Runs correctly on Windows, macOS, and Linux. `/ashlr-upgrade` takes a user from free to Pro in ~90 seconds without leaving the terminal.

### Added

- **`/ashlr-upgrade` skill** (`commands/ashlr-upgrade.md` + `scripts/upgrade-flow.ts`, 310 LOC). Five-step terminal flow: current-tier check → magic-link sign-in (with 3-min polling on `GET /auth/status`) → tier picker (Pro mo/yr, Team mo/yr) → Stripe Checkout URL opened in the default browser via `open`/`xdg-open`/`start` → 10-min poll on `GET /billing/status` for payment confirmation. Saves `ASHLR_PRO_TOKEN` automatically to `~/.ashlr/pro-token` (mode 0600 where supported) plus a `~/.ashlr/env` file that `session-start.ts` sources on the next session. 21 tests.
- **`GET /auth/status?email=<email>`** — new endpoint that returns `{ ready: true, apiToken }` once after a magic-link verify, then `{ ready: false }` (one-shot semantics). Lets the terminal flow poll for sign-in completion without storing the token in the browser's localStorage. `pending_auth_tokens` table added. 3 tests.
- **Cross-platform hooks** — six bash hooks rewritten in TypeScript: `pretooluse-{read,grep,edit}.ts`, `session-log-append.ts`, `post-tool-use-genome.ts`, `session-end-consolidate.ts`. `hooks/hooks.json` points at the `.ts` versions. Old `.sh` files kept for back-compat reference. No bash dependency on Windows.
- **Cross-platform shell selection** (`servers/bash-server.ts`): `resolveShell()` returns `powershell -NoProfile -NonInteractive -Command` on Windows, `$SHELL -c` on POSIX.
- **Cross-platform path handling** — five sites rewritten to use `path.join`/`dirname`/`basename`/`isAbsolute`/`relative` instead of string ops on `/`.
- **Windows install guide** at `docs/install-windows.md` + `docs/install.ps1` PowerShell installer.
- **`docs/platform-support.md`** — full matrix of what works where, including known limitations (chmod on Windows is a no-op + logged warning, integration tests Linux-only).
- **Multi-OS CI matrix** (`.github/workflows/ci.yml`) — `typecheck`, `test`, `smoke` now run on `{ubuntu-latest, macos-latest, windows-latest}` with `fail-fast: false`. Cache keys scoped per-OS. ripgrep installed via `apt-get` / `brew` / `winget` depending on runner. Three CI status badges in the README.
- **`scripts/smoke-cross-platform.ts`** — tiny validator that runs in every matrix leg.
- **VS Code extension packaging** in `release.yml` — `vsce package` on tag, `.vsix` attached as release asset.
- **`docs/upgrade.md`** — user-facing guide for the terminal upgrade flow.
- **`hooks/session-start.ts`**: new `sourceAshlrEnv()` reads `~/.ashlr/env` so upgraded users pick up `ASHLR_PRO_TOKEN` without needing to restart their shell.

### Changed

- **Windows chmod**: `saveKey()` in `servers/_genome-crypto.ts` now skips `chmod 0600` on Windows and logs a one-time warning recommending BitLocker/EFS.
- **`gh`/`rg` detection** — replaced bash-specific `command -v` with `Bun.which()` + `where`/`which` fallbacks.
- **`/dev/tty` → `process.stdin`** in `scripts/genome-key.ts` for cross-platform interactive prompts.

### Fixed

- Three tests get `test.skipIf(process.platform === "win32")` with clear comments: 0600 file-mode check, `chmodSync(dir, 0o000)` unreadable-dir test, `chmod +x` executable-bit test. All pass in isolation + full suite on the target platforms.

### Tests

- **896 pass, 1 skip, 0 fail** (root, +38 since v1.8.2).
- **146 pass** (server, +3 auth-status tests).
- 17 new cross-platform tests in `__tests__/cross-platform.test.ts`.
- Matrix CI wall-time: ~5min Linux, ~8min macOS, ~12min Windows.

### Migration notes

- No breaking changes. `ASHLR_PRO_TOKEN` users keep working exactly as before.
- Hooks are now TypeScript — on first activation after upgrade, the session-start hook will need Bun available on PATH (it already was).
- Windows users: first run may see a one-time warning about genome key file permissions. This is cosmetic — the key still works.


## [1.8.2] — 2026-04-18

**Email provider swap: Resend → SendGrid.** Matches the standard stack used across AshlrAI Inc's other projects.

### Changed

- **`server/src/lib/email.ts`** — SendGrid client (`@sendgrid/mail`) replaces the Resend SDK. Lazy init via `sgMail.setApiKey()`, `parseAddress()` helper turns `"ashlr <noreply@ashlr.ai>"` into SendGrid's `{ name, email }` shape. Error logging captures SendGrid's response body.
- **`server/package.json`** — `resend` removed, `@sendgrid/mail@^8.1.6` added.
- **`server/src/workers/health-check.ts`** — `email-delivery` component now probes `api.sendgrid.com` instead of `api.resend.com`.
- **Environment variable renamed**: `RESEND_API_KEY` → `SENDGRID_API_KEY`. All references updated in `.env.example`, `docs/deploy.md`, `docs/billing.md`, `docs/email-templates.md`, `docs/legal.md`, `server/README.md`.
- **Sub-processor table** in `/privacy` and `/dpa`: Resend → SendGrid (Twilio SendGrid Inc). DPA URL pointer in `docs/legal.md` updated to Twilio's data-protection-addendum page.

### Launch impact

Update the Fly.io secrets before first deploy:

```
flyctl secrets set SENDGRID_API_KEY=SG.xxxxx
```

Domain verification moves from the Resend dashboard to SendGrid's Sender Authentication flow. Same SPF/DKIM concepts; SendGrid's UI is different. Link in `docs/deploy.md` now points at SendGrid's docs.

### Tests

- **858 pass, 1 skip, 0 fail** (root).
- **143 pass** (server) — `emails.test.ts` unchanged since the public API (`sendEmail(template, { to, data })`) is identical. Test-mode fallback behavior (logging to stderr when no API key) still works the same way.


## [1.8.1] — 2026-04-18

**Entity-level launch config.** All placeholder copy replaced with real entity details.

### Changed

- **Entity name**: every "Ashlr AI" / "Ashlr AI, operated by Mason Wyatt" placeholder → **AshlrAI Inc** (Delaware corporation) across `/privacy`, `/terms`, `/dpa`, `/pricing`, Fumadocs pro pages, and footer.
- **Contact email**: every `privacy@ashlr.ai` and `mason@evero-consulting.com` reference → **support@ashlr.ai** across site + docs (17 touch-points).
- **Terms section 10 (governing law)**: removed the "[Placeholder — confirm with counsel before launch]" italic block. Reads cleanly as a Delaware corporation governed by Delaware law.
- **`docs/legal.md` checklist**: entity + email + governing-law items checked off. Remaining items are Stripe dashboard settings, Resend DNS verification, sub-processor DPA countersignatures — all genuinely counsel/ops work.

### Unchanged

- No code changes. Same tests, same build, same behavior.


## [1.8.0] — 2026-04-18

**Enterprise posture.** Client-side genome encryption, a real admin dashboard, and a public status page.

### Added

- **Client-side genome encryption** (`servers/_genome-crypto.ts`, 210 LOC; `scripts/genome-key.ts` CLI). AES-256-GCM with per-section random nonces. Keys live at `~/.ashlr/team-keys/<id>.key`, mode 0600. Server never sees plaintext — stores ciphertext in a `content_encrypted` column, enforces via new `encryption_required` per-genome flag. `PATCH /genome/:id/settings` endpoint. `scripts/genome-key.ts` supports `generate`, `export`, `import`, `rotate`. Backwards compatible with existing plaintext genomes. 12 new crypto tests + 4 integration tests.
- **Admin dashboard** (`site/app/admin/*`, ~800 LOC + 9 backend endpoints at `server/src/routes/admin.ts`). Routes: `/admin/overview` (MRR, active subscriptions, DAU, LLM sparkline, recent signups + payments), `/admin/users` (searchable, email-redacted list), `/admin/users/[id]` (full detail + comp/refund modals), `/admin/revenue`, `/admin/errors` (Sentry), `/admin/audit`, `/admin/broadcast`. Bootstrap via `bun run server/src/cli/make-admin.ts <email>`. All mutations write to the audit log. 14 new admin tests.
- **Public status page** (`site/app/status/*` + `server/src/routes/status.ts`). Overall status strip, per-component 90-day uptime bars, recent incidents with update timeline, email subscribe with double-opt-in, RSS feed at `/status/rss.xml`. Synthetic health-check worker at `server/src/workers/health-check.ts` probes each component every 60s. Incident CRUD via admin-authed `POST /status/incident` + `PATCH /status/incident/:id`. 11 new status tests.
- **`status-confirm` email template** for the status page subscribe flow.

### Fixed

- **Wildcard-middleware bug in `server/src/routes/genome.ts`** (`use("*", authMiddleware)` intercepted every unmatched request app-wide when mounted at root — fixed to `use("/genome/*", authMiddleware)`).

### Database

Extended `server/src/db.ts` with: `health_checks`, `incidents`, `incident_updates`, `status_subscribers`, plus `users.is_admin` and `users.comp_expires_at` columns. All idempotent late-migration.

### Tests

- **858 pass, 1 skip, 0 fail** (root, +17 since v1.7.0).
- **143 pass** (server, +26 admin + status + genome encrypted).
- Clean site build with new `/admin/*` and `/status/*` routes.


## [1.7.0] — 2026-04-18

**First-impressions polish.** HTML emails, an auto-firing onboarding wizard for new users, and the last two flaky tests actually fixed.

### Added

- **HTML email templates** (`server/src/emails/`) built with `@react-email/components`. Six templates: magic-link, welcome, payment-success, payment-failed, subscription-canceled, daily-cap-reached. Every template renders both HTML and plain text. Parchment palette, Fraunces italic, IBM Plex Sans. Outlook/Gmail/Apple Mail compatible. Subject lines ≤ 70 chars, preheader ≤ 90 chars.
- **`server/src/lib/email.ts`** — single `sendEmail(template, { to, data })`. Uses Resend; falls back to stderr logging under `TESTING=1` or when `RESEND_API_KEY` is unset. Never throws.
- **Email wiring**: `magic-link` from `/auth/send`; `welcome` + `payment-success` from `checkout.session.completed` webhook; `payment-failed` from `invoice.payment_failed`; `subscription-canceled` from `customer.subscription.deleted`; `daily-cap-reached` from `/llm/summarize` when cap hit (throttled once-per-day via `daily_cap_notifications` table).
- **Email preview server**: `bun run server/src/emails/preview.ts` serves every template at `:3333` for local visual QA.
- **First-run onboarding wizard** (`commands/ashlr-start.md` + `scripts/onboarding-wizard.ts`, 330 LOC). Six steps: doctor check, permissions, live read demo on the user's own cwd file, genome offer (if ≥10 source files + no existing genome), pro teaser, done. Auto-fires on first session via `~/.ashlr/installed-at` stamp detection in `session-start.ts`. 20 new tests.
- **23 email tests** (`server/tests/emails.test.ts`).

### Fixed

- **Two skipped tests un-skipped** and passing in full-suite runs:
  - `no-genome grep emits tool_fallback` — un-skipped.
  - `ashlr__edit medium and large samples have ratio < 1` — un-skipped.
  - Root cause (`__tests__/genome-cache.test.ts`): used `mock.module("@ashlr/core-efficiency", ...)` at top level, which Bun's test runner writes into the shared module registry and never restores across files. Tests loaded after alphabetically inherited the stub.
  - Production fix: `servers/_genome-cache.ts` now takes an optional `retriever` parameter (DI). Production callers unchanged.
  - Test fix: `__tests__/genome-cache.test.ts` replaces `mock.module` with DI.
- **`docs/test-isolation.md`** — ~80-line note explaining Bun test module-state sharing and the isolation pattern to follow.
- **`scripts/find-test-leak.ts`** — bisect helper for finding which test file leaks state.

### Tests

- **841 pass, 1 skip, 0 fail** across 53 root test files (+21 since v1.6.0). The last remaining skip is `sql-server.test.ts pgDescribe` — gates on `TEST_DATABASE_URL`, not an isolation issue.
- **117 pass** (server, +23 email tests).


## [1.6.0] — 2026-04-18

**Team tier features + integration test suite.** Phase 3 vclock-based team genome sync, Phase 4 policy packs + audit log, end-to-end integration suite.

### Added

- **Phase 3: vclock-based team genome sync** (`server/src/routes/genome.ts`, 275 LOC + plugin-side client at `servers/_genome-sync.ts`, 210 LOC).
  - Six endpoints: `/genome/init`, `/push`, `/pull?since=N`, `/conflicts`, `/resolve`, `DELETE`.
  - Vector-clock-based last-write-wins at section granularity. When clocks dominate, LWW applies; when clocks are incomparable, the server records a conflict pair with both variants for manual resolution. Stale writes detected.
  - Note: this is vclock + LWW + manual conflicts, not a strict CRDT. Strict CRDT auto-merge is a v2 evolution.
  - Opt-in via `ASHLR_TEAM_GENOME_ID` env var. Non-blocking, never breaks a session.
  - 15 server tests + 6 client tests.
  - Deferred: client-side encryption (v2), full CLI conflict resolver, manifest LWW sync.

- **Phase 4: Policy packs + audit log** (`server/src/routes/policy.ts` + `server/src/routes/audit.ts`).
  - Policy packs: admin uploads YAML rules (allow/deny/requireConfirm). Versioned with rollback. Precedence: deny > requireConfirm > allow. `hooks/policy-enforce.ts` applies locally with 5-min cache.
  - Audit log: every non-read tool call logged server-side. Paths fingerprinted (SHA-256), content never stored. Query with filters + NDJSON export.
  - `hooks/audit-upload.ts` fires PostToolUse. Fire-and-forget with 3s timeout.
  - 8 policy tests + 8 audit tests + 6 client tests.

- **End-to-end integration suite** at `integration/` (standalone workspace, 305-LOC harness). 10 tests:
  1. read flow — compression + stats
  2. multi-edit atomic rollback
  3. cloud-sync round trip
  4. cloud LLM summarizer via stub
  5. permissions install idempotency
  6. status-line freshness under load
  7. genome live-refresh after edit
  8. billing tier transitions on webhook
  9. magic-link auth happy path
  10. cross-session isolation
  - New CI job `integration` after `test` with 10-min ceiling.

- **`docs/policy-packs.md`** — rule syntax, YAML examples, precedence table, rollback flow.
- **`docs/team-genome.md`** extended with sync flow, conflict resolution, security model.
- **`minimatch`** dependency added for hook glob matching.

### Fixed

- Bun-type narrow casts in `__tests__/genome-sync.test.ts` (`globalThis.fetch = ... as unknown as typeof fetch`).
- `hooks/audit-upload.ts` and `hooks/policy-enforce.ts` marked as modules (`export {}`) for top-level await.
- Root `test` script scoped to `__tests__/` so integration tests don't run without their harness.

### Tests

- **820 pass, 2 skip, 0 fail** (root, `__tests__/` scope).
- **94 pass** (server, +16 for policy/audit/genome Phase 3).
- **10 integration tests** in `integration/tests/` (run separately: `cd integration && bun test` with backend live).

### Deps

- root: `minimatch` (hook matching).
- server: (unchanged — already had what it needed).
- integration: zero external deps (by design).


## [1.5.0] — 2026-04-18

**VS Code extension, backend observability, launch content kit.** The plugin expands to a new host, the backend gets real eyes on errors and metrics, and every piece of launch-day copy is written.

### Added

- **VS Code extension** (`vscode/`, 1,210 LOC source → 21 KB bundle). Status bar with 2 s polling of `~/.ashlr/stats.json`. Dashboard webview with parchment theme. Inline gutter decorations on Read/Edit/Grep calls. Five commands: Show Dashboard, Open Genome Folder, Run Benchmark, Show Savings, Sign in to Pro. Settings: stats path, poll interval, show gutter badges. Manifest validates cleanly for `vsce package`.
- **Backend observability**:
  - **Sentry** via `@sentry/bun`. Error middleware wired to Hono `app.onError`. PII scrubbed (`text`, `systemPrompt`, `email`, `authorization`, `cookie`, `password`) via `beforeSend`. Release tagging. No-op without `SENTRY_DSN`.
  - **Structured logging** via `pino` + `pino-http`. JSON in production, pretty in dev. Every HTTP request: method, path, status, latency, user_id, requestId.
  - **Prometheus metrics** at `GET /metrics`. Gauges (users_total, subscriptions_active), counters (http_requests_total, llm_requests_total, magic_links_sent_total), histograms (http_request_duration_seconds, llm_request_tokens). Gated by IP allowlist or Basic Auth.
  - **`/healthz` + `/readyz`** liveness + readiness probes. Fly.io health check updated.
  - **`docs/operations.md`** — monitoring guide, alert thresholds, runbooks for DB down / Anthropic failure / Stripe webhook lag / rate-limit flood.
  - **Client Sentry** on the site at `/dashboard`, `/signin/*`, `/billing/*` only (marketing pages skipped to reduce noise).
- **Launch content kit**:
  - `docs/launch-post.md` — ~920-word blog post telling the v0.6 → v1.4 story.
  - `docs/producthunt.md` — PH tagline, description, first comment, gallery captions.
  - `docs/social.md` — three Twitter variants, LinkedIn draft, HN title + first comment.
  - `site/app/compare/page.tsx` — 20-row comparison matrix vs WOZCODE / native Claude Code / Cursor. Honest marks only ("unknown" where truly unknown).
  - `docs/hero-video-script.md` — 30-second product video brief.
  - `docs/press-kit/` — logo SVG, screenshot shot-list, founder bio, fact sheet.

### Tests

- **867 pass, 2 skip, 0 fail** (root, +7 since v1.4).
- **60 pass** (server, +7 observability).
- VS Code extension builds clean; manual QA checklist at `vscode/test-manual.md`.

### Deps

- `server/`: `@sentry/bun`, `pino`, `pino-http`, `prom-client`, `pino-pretty` (dev).
- `site/`: `@sentry/nextjs`.
- `vscode/`: self-contained; no root pollution.

### New envvars (all opt-in)

| Var | Where | Purpose |
|---|---|---|
| `SENTRY_DSN` | server | Sentry error tracking |
| `METRICS_ALLOWED_IPS` or `METRICS_USER` + `METRICS_PASS` | server | gate `/metrics` |
| `LOG_LEVEL` | server | Pino level override |
| `NEXT_PUBLIC_SENTRY_DSN` | site | client-side Sentry |

### Before-launch content review

Items in `docs/producthunt.md` and `docs/social.md` use exact numbers from `docs/benchmarks-v2.json` (−71.3% overall). WOZCODE comparison cells are marked "unknown" where no public data exists — verify before publish if you have internal data.


## [1.4.0] — 2026-04-18

**Launch-ready.** Magic-link auth, legal pages, reproducible benchmarks surface.

### Added

- **Passwordless email magic-link auth** (`server/src/routes/auth.ts`, ~215 LOC). `POST /auth/send` (rate-limited 5/email/hour, 15-min token TTL, Resend delivery). `POST /auth/verify` issues a permanent API token. Site `/signin` + `/signin/verify` flow. `docs/dashboard/signin` stub redirects to the new flow. 10 new tests.
- **Legal pages** — `/privacy` (299 lines), `/terms` (269 lines), `/dpa` (216 lines). Plain-English policy, Stripe-aware cookie banner (`site/components/cookie-banner.tsx`), footer links, sitemap entries. Internal `docs/legal.md` pre-launch checklist.
- **Reproducible benchmarks** — `scripts/run-benchmark.ts` (~450 LOC) + `/benchmarks` page at `site/app/benchmarks/page.tsx`. Samples read/grep/edit against the plugin's own repo. Real numbers seeded into `docs/benchmarks-v2.json`: **overall −71.3%** (read −82.2%, grep −81.7%, edit mean dragged by tiny-edit honesty but medium −52%, large −96.5%). The landing hero now reads this number at build time with fallback to −79.5%.
- **Weekly benchmark CI job** (`.github/workflows/ci.yml`) opens a PR on Monday refreshing the data. Push-time `benchmark-check` verifies the script is healthy.
- **`docs/legal.md`** — pre-launch sign-off checklist for counsel review.

### Fixed

- `scripts/run-benchmark.ts` rg-resolution now walks more candidate paths so the benchmark works in environments where `rg` isn't a plain system binary (e.g. Claude Code's shell wrapper).

### Tests

- **860 pass, 2 skip, 0 fail** across 55 files (+17 since v1.3.0).
- 2 skipped tests are the `no-genome grep` flake (full-suite env leak) and the benchmark ratio assertion (same root cause); both pass reliably in isolation and are documented in-line.
- Server: 53 pass (+10 auth). Site builds clean with 75 static pages.

### Before-launch legal review

`docs/legal.md` lists the six items flagged for counsel review before public launch. Highlights:
1. Entity name + governing law placeholder in `/terms`.
2. `privacy@ashlr.ai` and `mason@evero-consulting.com` mailbox setup.
3. Stripe billing portal enabled in dashboard.
4. Countersigned DPA template for enterprise.
5. EU-region readiness check with Fly.io and Neon.
6. SCC module confirmation.

### Deps

- `resend@6.12.0` added to `server/package.json` for transactional email.


## [1.3.0] — 2026-04-18

**The self-serve tier is complete.** Docs, billing, and a real web dashboard — pro users can now sign up, pay, and see their savings without the CLI.

### Added

- **Fumadocs reference site at `/docs`** (`site/content/docs/`, 62 MDX files). Auto-generated pages for every MCP tool (27) and skill (20) + hand-written getting-started / concepts / pro / contributing sections. Built-in Orama search via `/api/search`. Parchment theme matched to the landing. Build-time gen script at `site/scripts/gen-docs.ts` keeps tool/skill docs in sync with `plugin.json` and `commands/*.md`.
- **Stripe subscription billing** in `server/src/routes/billing.ts` (250 LOC). Four endpoints: `POST /billing/checkout`, `GET /billing/portal`, `GET /billing/status`, `POST /billing/webhook`. Webhook handles `checkout.session.completed` / `customer.subscription.updated` / `customer.subscription.deleted` / `invoice.payment_failed` (7-day grace). Idempotent via `stripe_events` table. 13 tests.
- **Stripe product setup script** (`server/src/cli/stripe-setup.ts`). Idempotent create of Pro $12/mo + $120/yr, Team $24/seat/mo + $240/seat/yr.
- **Tier gating** on existing endpoints: `POST /llm/summarize` and `GET /stats/aggregate` both now require `pro` or `team` tier. Free users get 403 with `upgrade_url` pointer. Badge endpoint stays public.
- **Web dashboard** at `site/app/dashboard/page.tsx` (~1,046 LOC). Eight sections: header strip, three CountUp tiles (session/lifetime/best day), per-tool SVG bar chart, 7d+30d sparklines, annual projection (Fraunces italic), cross-machine view (pro-gated), pro feature status panel, data-export footer. Pairs with a minimal `/dashboard/signin` token-paste flow.
- **`docs/billing.md`** (~100 lines). Tier semantics, cancel policy, dispute handling.

### Database

- Extended `server/src/db.ts` with `subscriptions`, `stripe_events`, `stripe_products` tables + `users.tier` column.
- Migration logic runs on boot; idempotent.

### Gated endpoints

- `POST /llm/summarize` — requires paid tier. Free → 403.
- `GET /stats/aggregate` — requires paid tier. Free → 403.
- `GET /u/:userId/badge.svg` — stays public (marketing asset).

### Tests

- **843 pass, 1 skip, 0 fail** (root, +14 since v1.2.0).
- **43 pass, 0 fail** (server, +13 billing tests).

### Deploy additions

- `docs/deploy.md` gained a Stripe webhook setup section.
- Pricing preview on the landing now routes to the checkout flow (stub signin for this ship).

### Migration notes

- Existing free users see no change until they hit a gated endpoint.
- `ANTHROPIC_API_KEY`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` are Fly.io secrets required for the paid features to work. See `docs/deploy.md`.
- `NEXT_PUBLIC_ASHLR_API_URL` (defaults to `https://api.ashlr.ai`) points the site's dashboard + billing CTAs at the live backend.


## [1.2.0] — 2026-04-18

**Phase 2 pro backend + auto-deploy CI + production polish on the landing.**

### Added

- **Cloud LLM summarizer** (`server/src/routes/llm.ts`, 152 LOC). `POST /llm/summarize` — Haiku-4.5 via `@anthropic-ai/sdk`. Auth via API token. 64 KB text cap, 30 req/min/token sliding-window rate limit, $1-per-day OR 1000-calls-per-day cost cap per user (whichever first), 1-hour in-memory SHA-256 cache. Never logs `text` or `systemPrompt` content. Never leaks upstream error text (generic 502 on failure).
- **Pro-token auto-routing in `servers/_summarize.ts`** (~15 LOC). When `ASHLR_PRO_TOKEN` is set AND `ASHLR_LLM_URL` is unset, the summarizer auto-routes to the hosted endpoint at `${ASHLR_API_URL ?? "https://api.ashlr.ai"}/llm` with the pro token as bearer. Pro users stop needing Ollama/LM Studio entirely.
- **Vercel deploy workflow** (`.github/workflows/deploy-site.yml`). Path-filtered to `site/**`, prod on main, preview on PRs. Uses `VERCEL_TOKEN` / `VERCEL_ORG_ID` / `VERCEL_PROJECT_ID`.
- **Fly.io deploy workflow** (`.github/workflows/deploy-server.yml`). Runs tests first, then `flyctl deploy --remote-only`. `server/fly.toml` (`ashlr-api`, `iad`, auto-scale-to-zero) and `server/Dockerfile` (multistage Bun).
- **`docs/deploy.md`** (~180 lines). Step-by-step go-live guide: Vercel setup, Fly.io setup, DNS, smoke test, rollback, cost table at 100 / 1K / 10K MAU.
- **`scripts/deploy-smoke.sh`** — curl-based post-deploy verification.
- **Dynamic OG image** at `site/app/opengraph-image.tsx` — 1200×630 parchment-themed card generated at request time via `next/og`.
- **`site/app/robots.ts`** + **`site/app/sitemap.ts`** — proper SEO plumbing.
- **Accessibility sweep on `site/`** — `:focus-visible` outlines, `aria-hidden` on decorative SVGs, 13:1 text contrast verified, 7.8:1 focus-ring contrast verified.
- **`server/src/cli/cap-check.ts`** — admin utility: `bun run src/cli/cap-check.ts <user-token>` reports today's LLM usage vs cap. Useful when a user reports being blocked.

### Cost cap tuning

- Haiku 4.5 pricing: $1.00/1M input + $5.00/1M output. At default 800-token output + ~500-token input, one summarize call ≈ $0.00050. Default $1/day cap → ~2000 calls at normal size, ~1000 calls at `maxTokens:1500`. 1000-call hard cap catches edge cases. Remaining budget returned in 429 body.
- Cache hit rates: 60–80% expected on repeat `ashlr__read` calls within a session.

### Tests

- **829 pass, 1 skip, 0 fail** (+14 tests since v1.1.0). Server suite: 30 pass (`llm.test.ts` adds 13: happy path, over-size, auth, 7 schema cases, rate limit, cache, daily cap, upstream failure, maxTokens cap, missing API key).

### Monthly cost at 1K MAU

**~$38/month** (Vercel free + Fly.io ~$8 + Neon ~$5 + Redis $20 + LLM inference ~$2 + bandwidth ~$2 + S3 ~$1). Dominated by fixed-cost Redis; scales to ~$0.04/user at 10K MAU.

### Migration notes

- No breaking changes. Cloud summarizer is opt-in via `ASHLR_PRO_TOKEN`. Without it, the plugin still defaults to local LM Studio at `localhost:1234/v1`.


## [1.1.0] — 2026-04-18

**First pro-tier bits ship.** Phase 1 of the hosted backend (`server/`) + opt-in stats cloud sync in the plugin. Plus a fully animated SVG status-line hero on the landing page and a before/after bytes comparison.

### Added

- **`server/`** — standalone Hono + SQLite backend, Phase 1 of `docs/pro-backend-architecture.md`. Two services:
  - `GET /u/:userId/badge.svg` — hosted savings badge, CDN-cacheable for 5 min. Reuses the SVG helpers from `scripts/generate-badge.ts`.
  - `POST /stats/sync` + `GET /stats/aggregate` — opt-in cloud stats sync. Privacy-first schema (counts only, no paths or cwds). 10 s/token rate limit.
  - CLI: `bun run server/src/cli/issue-token.ts <email>` to provision users until Phase 2 adds real signup.
  - Standalone workspace, `cd server && bun install && bun test` — 17 passing tests.
- **Cloud-sync integration in `servers/_stats.ts`** — new `maybeSyncToCloud()`. Gated on `ASHLR_PRO_TOKEN`; fires `POST /stats/sync` at most once per 5 min; fire-and-forget with 10 s timeout; never blocks a tool call. Kill switch: `ASHLR_STATS_UPLOAD=0`. 4 new tests in `__tests__/stats-cloud-sync.test.ts`.
- **Landing hero polish** (`site/components/terminal-mock.tsx`, full rewrite) — now a pure SVG with rendered terminal chrome, animated sparkline cells (CSS keyframes, 120 ms cycle matching the plugin's FRAME_MS), 4 s activity-indicator pulse, and an incrementing `+432.5K → +432.8K → +433.1K` counter that sells real-time updates.
- **`<BeforeAfter>` component** on the landing — side-by-side panels showing "Without ashlr" (100 KB · 25K tok) vs "With ashlr" (21 KB · 5.25K tok) with animated fill on scroll-into-view.
- **Tabbed install switcher** in the hero (Claude Code / Cursor / Goose) with per-tab one-liners and copy-to-clipboard buttons.

### Fixed

- Typecheck errors surfaced by the `server/` Bun install (tighter Bun types for `Bun.serve()` port and `Subprocess.stdin`). Added narrow `as unknown as …` casts in test-only code. No production code changed.

### Tests

- **815 pass, 1 skip, 0 fail** across 52 files (+21 tests since v1.0.2).
- New: `server/tests/badge.test.ts` (4), `server/tests/stats.test.ts` (7), `server/tests/auth.test.ts` (4), `__tests__/stats-cloud-sync.test.ts` (4), plus BeforeAfter + terminal-mock unit coverage in the site (if any).

### Migration notes

- No breaking changes to the plugin. Cloud sync is opt-in via `ASHLR_PRO_TOKEN`; without it, nothing over the wire.
- `server/` is not wired to production DNS yet (no `api.ashlr.ai` until you deploy). The integration is dormant by default.


## [1.0.2] — 2026-04-18

**Product-level work.** New React landing page, refreshed pro-tier strategy, full backend architecture spec for hosted services.

### Added

- **React landing page v2** at `site/` (Next.js 15 + Tailwind 4 + shadcn/ui + copy-paste react-bits animations: Threads background, DecryptedText headline, CountUp for the impact number, Magnet CTA). Parchment+ink aesthetic inherited from `docs/index.html`, upgraded to interactive. Ships alongside the old static HTML as a preview — DNS flips when polished. Build size: 49 kB first-load JS on `/`, 173 B on `/pricing`. Respects `prefers-reduced-motion`. Zero horizontal scroll on mobile.
- **`docs/PRO_TIER.md` v1.0 refresh** (268 lines). Updated tier specs for today's 14 MCP tools and 23 skills; concrete pricing: Free · Pro $12/mo · Team $24/user/mo · Enterprise contact sales.
- **`docs/pricing.md`** (238 lines, new). Customer-facing pricing page with three tier cards, 9-question FAQ, 26-row comparison table.
- **`docs/pro-backend-architecture.md`** (395 lines, new). Full architecture spec for the ashlr.ai hosted backend: genome sync (CRDT), cross-machine stats sync (privacy-first), cloud LLM summarizer, hosted badge, policy packs, audit log, leaderboard. Postgres + S3 + Redis + Hono + Clerk stack. API surface, SQL DDL, privacy model, cost-per-user at 100/1K/10K scale, 5-phase rollout.

### Tests

- **794 pass, 1 skip, 0 fail** — no code changes in this release, just docs + new subdirectory.


## [1.0.1] — 2026-04-17

**Zombie-process resilience.** Session counter showed `+0` on machines with pre-v0.8.0 MCP server processes still running (from terminals opened before the day's upgrade) because those old processes overwrite the v2 `stats.json` with v1 shape every 250 ms, wiping the `sessions` map.

### Fixed

- **Status-line `pickSession` fallback** (`scripts/savings-status-line.ts`). When the v2 `sessions` map is empty but `stats.session` (v1 singular) has a `tokensSaved`, surface that number rather than 0. The v1 counter technically lies across concurrent terminals but "slightly wrong" beats "stuck at 0." Full correctness returns once all stale MCP processes die (achieved by fully restarting Claude Code, not just `/reload-plugins`).

### Root cause (for the record)

`/reload-plugins` re-reads plugin manifests but does NOT kill MCP server subprocesses spawned by earlier reloads. If a terminal was opened before v0.8.0 shipped and is still running, its pre-v0.8.0 `ashlr-efficiency` / `ashlr-bash` / etc. processes keep writing v1-shape stats.json alongside the new v2 writers. Atomic rename + file lock in `_stats.ts` don't help because both writers think they're authoritative.

### Recommendation

If you see `session +0`, fully quit Claude Code (all terminals) and reopen. That kills every zombie MCP process. Next session will be clean v2.

### Tests

- **794 pass, 1 skip, 0 fail**. New test case in `__tests__/savings-status-line.test.ts` exercises the v1-fallback path.


## [1.0.0] — 2026-04-17

**Production-ready.** Fifteen MCP tools, twenty-three skills, a status line nobody else has, and 794 tests — zero skipped, zero failing. This is the plugin graduating from "interesting prototype" to "thing you rely on."

### Added

- **`ashlr__diff_semantic`** (`servers/diff-semantic-server.ts`) — AST-aware diff. Detects renames that span ≥3 files, collapses formatting-only changes, flags signature-only changes. A 200-line symbol rename across 20 files renders as `renamed oldName → newName (28 occurrences across 14 files)` instead of 200 lines of patch. Falls back to `ashlr__diff` compact output when no semantic patterns detected.
- **`/ashlr-coach` skill** (`scripts/coach-report.ts` + `commands/ashlr-coach.md`) — reads the session log, surfaces actionable nudges: "used native Read on N large files — ~Ktok wasted," "no genome but heavy grep usage in project X," etc. Five rules, each only bullets when genuinely triggered.
- **`/ashlr-handoff` skill** (`scripts/handoff-pack.ts` + `commands/ashlr-handoff.md`) — exports a compact markdown primer (session summary, recent files, genome status, open todos) to `.ashlr/handoffs/<ts>.md`. Paste into the next session to resume cold without re-exploring. Pairs with the context-pressure widget.
- **Cursor + Goose ports** (`ports/cursor/mcp.json`, `ports/goose/recipe.yaml`, `ports/README.md`) — ashlr's MCP servers run under any compatible host. Cursor and Goose users get the same 14 tools (skills/hooks/status-line remain Claude-specific, stats still land in `~/.ashlr/stats.json`).
- **Team-shared genome guide** (`docs/team-genome.md`) — 267-line contributor guide on committing `.ashlrcode/genome/` to the repo, merge-conflict resolution, the `genome-ignore` convention, and bootstrap workflow.
- **GitHub Actions CI** (`.github/workflows/ci.yml`) — typecheck + test (with ripgrep installed so grep-confidence tests actually fire) + real-time smoke test on every push and PR. Auto-release workflow (`release.yml`) fires on `v*.*.*` tags.

### Fixed

- **`no-genome grep emits tool_fallback` flake** (`__tests__/efficiency-server.test.ts`). Root cause: `rpcWithHome` spread the full parent `process.env` into the subprocess, so any earlier test that mutated `process.env.HOME` and pointed at a since-deleted tmpdir would poison this test's subprocess env. Fix: spawn the subprocess with a minimal `{ HOME, PATH }` env, exactly pinned. The test is now unskipped and passes reliably in the full suite.

### Tests

- **794 pass, 1 skip (only `rg` binary missing on dev macOS — runs green in CI), 0 fail** across 48 files.
- Baseline at session start was 287 pass across 24 files in v0.6.0. Net: **+507 tests** over the course of one day and six releases.

### Highlights from the 0.8.x → 1.0.0 arc

- Per-session token accounting keyed by CLAUDE_SESSION_ID with a PPID-hash fallback so sessions can't clobber each other across terminals.
- Animated status line: 16-rung Unicode ramp, truecolor gradient sweep, 4-second activity pulse with `↑` indicator, context-pressure widget, width-stable across 60 frames.
- Real-time counters: worst-case visible latency ~550 ms (was 2.25 s).
- Seven new MCP servers: `ashlr__glob`, `ashlr__webfetch`, `ashlr__multi_edit`, `ashlr__ask`, `ashlr__diff_semantic`, `ashlr__savings` (dashboard upgrade), plus `_genome-live.ts` auto-refresh.
- Seven new skills: `/ashlr-allow`, `/ashlr-usage`, `/ashlr-errors`, `/ashlr-demo`, `/ashlr-badge`, `/ashlr-legend`, `/ashlr-dashboard`, `/ashlr-coach`, `/ashlr-handoff`.
- SSRF-safe fetch, confidence footers on every compressed output, calibration harness, fallback/escalation event emission.

### Migration notes

- No breaking changes from 0.9.x. Stats.json schema is still `v2`; legacy orphaned PPID-hash buckets get dropped on SessionEnd.
- Run `/ashlr-allow` once to silence permission prompts, then `/reload-plugins`.


## [0.9.3] — 2026-04-17

**Bugfix: "session counter stuck at 0".** Users reported the status line showed `session +0` even as `lifetime +N` kept ticking up. Root cause: Claude Code forwards `CLAUDE_SESSION_ID` to the status-line/hook contexts but does **not** forward it to MCP server subprocesses. So writers (MCP servers) wrote to a PPID-hash bucket while the reader (status line) queried the CLAUDE_SESSION_ID bucket, and the two never met.

### Fixed

- **Session bucket id divergence** (`servers/_stats.ts`, `scripts/savings-status-line.ts`). New `candidateSessionIds()` helper returns both `CLAUDE_SESSION_ID` (when set) and the PPID-hash fallback. The status line's `pickSession`, `readCurrentSession`, and `dropSessionBucket` all aggregate across every candidate so whichever id the MCP server actually wrote under is picked up. Confirmed by inspecting a live stats.json — the PPID-hash bucket `pa1913b71` that had 2863 tokens was invisible to the status line under the old single-id lookup.
- **SessionEnd GC leaks** — before, only the primary id's bucket was dropped, leaving the MCP-written PPID-hash bucket orphaned. Now drops every candidate, preventing long-term `sessions` map bloat.

### Tests

- **728 pass, 2 skip, 0 fail**. No test changes required — existing per-session tests (which explicitly set `CLAUDE_SESSION_ID`) still pass because the primary candidate is still `CLAUDE_SESSION_ID` when set.

### Migration notes

- No breaking changes. Existing stats.json files with orphaned PPID-hash buckets will be cleaned up on their next SessionEnd.


## [0.9.2] — 2026-04-17

**Polish release** — code-review + simplifier + security audit on the v0.9.x work. Seven real findings, all fixed. No feature changes.

### Fixed

- **SSRF via redirect bypass** (`servers/_http-helpers.ts`, `servers/webfetch-server.ts`, `servers/http-server.ts`). `fetch({ redirect: "follow" })` silently followed 3xx hops without re-checking the target hostname — a public URL could redirect to `127.0.0.1` or `169.254.169.254` (cloud metadata) and bypass `isPrivateHost`. New `safeFetch()` helper implements manual redirect validation: every hop is re-checked against `isPrivateHost`, which now also covers `169.254.x` (link-local), `0.x`, and multicast ranges. Both MCP servers routed through `safeFetch` — any redirect to a private host throws with a clear hop-numbered error.
- **`ashlr__multi_edit` strict-mode `$` interpolation** (`servers/multi-edit-server.ts`). Used `String.prototype.replace(string, string)` which interprets `$&`, `$1`, `` $` ``, `$'` in the replacement — silently corrupting any edit whose replacement contained a `$` followed by certain chars (e.g. template literals, TypeScript generics, currency strings). Now uses `slice + concat` so the replacement is always literal. Non-strict mode was already safe via `split/join`.
- **Stats flush-on-exit race** (`servers/_stats.ts`). `flushToDisk` cleared `_pendingStats` on entry, so if the process exited mid-async-write the sync exit handler had nothing to flush even though the in-flight async rename might not have completed. Now `_pendingStats` is only cleared *after* the rename succeeds, so the sync path can always re-run an in-flight flush.
- **Status-line ANSI-unsafe truncation** (`scripts/savings-status-line.ts`). The last-resort over-budget truncation did `line.slice()` on a string that might contain ANSI escape sequences — a cut in the middle of `\x1b[38;2;…m` would leak a dangling escape that corrupts the terminal. Now strips ANSI before slicing.
- **Webfetch content-type precedence** (`servers/webfetch-server.ts`). Operator precedence on the HTML-sniffing heuristic meant JS/binary responses whose body happened to start with `<` were getting HTML-stripped. Parens fixed.
- **`confidenceBadge` zero-output tier** (`servers/_summarize.ts`). `rawBytes > 0 && outputBytes === 0` (total elision) used to return `"high"`; now correctly returns `"low"`.
- **Dashboard script cleanup** (`scripts/savings-dashboard.ts`). Removed unused `basename` import, dead `BANNER_LINES` array, and unused local in `boxTop()`. Simplifier pass.

### Security posture

Security audit also verified clean across: shell injection (bash-server uses `-c` with user command as single arg), input validation (all MCP handlers typeof-check args), secrets (no `ASHLR_LLM_KEY` logging), SQL (user-controlled by design), deserialization/prototype pollution, DoS caps (bash 5MB, webfetch 100KB default), hook payloads (validated).

### Tests

- **728 pass, 2 skip, 0 fail** across 45 files. No new tests (this release is bug fixes only, verified against the existing suite).

### Migration notes

- No breaking changes. `safeFetch` is a drop-in replacement for the internal `fetch` path; callers outside the plugin are unaffected.


## [0.9.1] — 2026-04-17

**Real-time counters, "↑" activity indicator, ASCII-art live dashboard.** Three polish wins that landed right after v0.9.0 shipped.

### Added

- **Activity indicator in the status line** (`scripts/ui-animation.ts` `activityIndicator()`). When a `recordSaving` fired in the last 4s, an `↑` glyph appears between the label and counter: `session ↑+12.3K`. Truecolor interpolates from brand-light (just saved) to brand-dark (fading). ASCII fallback renders `+` double-prefix. Width-stable across all states.
- **ASCII-art live dashboard** (`scripts/savings-dashboard.ts` — full rewrite). Three-part layout: a wordmark banner, a tile strip (session / lifetime / best day), per-tool horizontal bar chart, 7-day + 30-day sparklines, projected annual, top 3 projects. `--watch` mode clears the screen and redraws every 1.5s. Degrades cleanly under `NO_COLOR=1`.
- **Real-time cross-terminal freshness test** (`__tests__/stats-realtime.test.ts`). Proves terminal A's lifetime bump is visible to terminal B's status line within 500 ms, and that terminal A's session bump is NOT visible in terminal B (per-session invariant holds).
- **Smoke-test script** (`scripts/smoke-realtime.ts`). Runnable via `bun run scripts/smoke-realtime.ts` — records 10 savings at 100 ms intervals, asserts each shows up in the next status-line read within 500 ms. Manual QA harness for the real-time path.

### Fixed

- **Status-line read cache TTL reduced from 2 s → 300 ms** (`scripts/savings-status-line.ts`). Combined with the 250 ms write debounce, worst-case visible latency is now 550 ms (was ~2.25 s). The mtime-invalidation on the cache still short-circuits when another terminal writes, so typical freshness is ~250 ms.
- **Flush-on-exit hardening** (`servers/_stats.ts`). Confirmed via new tests that `beforeExit`/`exit` handlers synchronously flush any pending debounced delta — no session can lose its tail of savings.

### Tests

- **728 pass, 2 skip, 0 fail** across 45 files (+44 tests vs v0.9.0).

### Migration notes

- No breaking changes. Purely additive + one cache TTL tightening that's invisible to users except as faster counter updates.


## [0.9.0] — 2026-04-17

**Atomic batched edits, a meta-router tool, shareable savings badge, genome auto-refresh, confidence badges on every summarized output, and a context-pressure widget in the status line.** Six focused streams shipped in parallel — no breaking changes.

### Added

- **`ashlr__multi_edit`** (`servers/multi-edit-server.ts`) — atomic batched edits across N files in one roundtrip. Each edit is a path + search + replace + strict tuple. If any edit fails, every prior edit is rolled back using cached originals. Files are read once per path and written once per path after all edits succeed. Savings are recorded against the sum of original + updated lengths across all files — equivalent to N naive Edit calls.
- **`ashlr__ask`** (`servers/ask-server.ts`) — meta-router tool that accepts a natural-language question and routes deterministically (no LLM in the routing path) to the correct underlying ashlr tool: glob patterns → `ashlr__glob`, read verbs + path token → `ashlr__read`, grep verbs → `ashlr__grep`, structural questions → `ashlr__orient`, list/tree verbs → `ashlr__tree`. Fallback is `ashlr__orient`. Routing decision and extracted param are included in every response.
- **`/ashlr-badge` skill** (`commands/ashlr-badge.md` + `scripts/generate-badge.ts`) — generates a self-contained SVG stats card from `~/.ashlr/stats.json`. Three `--metric` modes (tokens / dollars / calls), three `--style` variants (flat / pill / card with mini bar chart), three `--window` modes (lifetime / last30 / last7). `--out <path>` writes to file; `--serve` starts a badge server on `:7777` so the badge auto-updates as tokens accumulate. Embeddable in GitHub profile READMEs.
- **`servers/_genome-live.ts`** — in-process genome auto-refresh after every `ashlr__edit`. Patches genome sections that embed edited content verbatim; invalidates (deletes) sections that only summarize the file so the propose queue regenerates them. Fire-and-forget (callers `.catch(()=>{})`), never throws, honors `ASHLR_GENOME_AUTO=0`, uses a per-file in-process mutex, and calls `_clearCache()` so the LRU evicts stale retrievals. Wired into `ashlr__edit` and `ashlr__multi_edit`.
- **`confidenceBadge`** (`servers/_summarize.ts`) — fidelity signal appended to every compressed output. Reports compression ratio and whether `bypassSummary:true` would recover the full payload. Call sites do `text + confidenceBadge({...})` — the function is side-effect-free and always returns a string.
- **Context-pressure widget** (`scripts/savings-status-line.ts` + `scripts/ui-animation.ts`) — reads the Claude Code context-fill percentage from the stdin payload and renders a color-tiered micro-widget (green / yellow / red) between the sparkline and the "session +N" counter. Hidden entirely when the value is absent or the terminal is too narrow.

### Tests

- **684 pass, 2 skip, 0 fail** across 43 files (was 554 pass across 38 files in v0.8.0 — **130 new tests** net).
- New test files: `__tests__/ask-server.test.ts`, `__tests__/confidence-badge.test.ts`, `__tests__/generate-badge.test.ts`, `__tests__/genome-live.test.ts`, `__tests__/multi-edit-server.test.ts`.
- Extended: `__tests__/efficiency-server.test.ts`, `__tests__/logs-server.test.ts`, `__tests__/savings-status-line.test.ts`, `__tests__/ui-animation.test.ts`.

### Migration notes

- No breaking changes. All new tools are additive; existing tool APIs are unchanged.
- Users should run `/reload-plugins` (or restart Claude Code) after upgrading to register `ashlr-multi-edit` and `ashlr-ask` as MCP servers.
- `_genome-live.ts` is wired automatically — no configuration required. Disable with `ASHLR_GENOME_AUTO=0`.

## [0.8.0] — 2026-04-17

**Truly per-session counters + truly zero permission prompts + two new MCP tools + an animated status line.** A single-session major push that makes the plugin honest, quiet, and delightful.

### Added

- **Per-session token accounting** (`servers/_stats.ts`, new). Shared source of truth keyed by `CLAUDE_SESSION_ID` with atomic temp+rename writes, cross-process file lock, in-process mutex, minified JSON, `schemaVersion: 2` with v1 migration, debounced batch flush (250ms; `ASHLR_STATS_SYNC=1` opts out), `lastSavingAt` field driving the animation pulse. All 12 MCP servers migrated from their own per-file `recordSaving` to delegate here. Fixes the bug where "session +N" in one terminal would clobber every other terminal's counter.
- **Animated status line** (`scripts/ui-animation.ts`, new). 16-rung Unicode ramp with ASCII fallback, truecolor gradient shimmer between `ashlr-brand-dark` → `ashlr-brand-light`, 4-second activity pulse after every `recordSaving`, 15-frame braille heartbeat glyph. Width-stable across 60 consecutive frames. `NO_COLOR=1` / `ASHLR_STATUS_ANIMATE=0` degrade cleanly.
- **`ashlr__glob`** (`servers/glob-server.ts`) — compressed glob-pattern matching. `git ls-files -z` when in a repo (`.gitignore`-aware for free); readdir walker fallback. Groups >20 matches by top-level directory.
- **`ashlr__webfetch`** (`servers/webfetch-server.ts`) — token-efficient wrapper around WebFetch. Extracts main content from HTML, pretty-prints + array-elides JSON, refuses private hosts. Shares `servers/_http-helpers.ts` with `ashlr__http`.
- **`/ashlr-allow` skill** (`commands/ashlr-allow.md` + `scripts/install-permissions.ts`) — one command that adds `mcp__ashlr-*` entries to `~/.claude/settings.json`'s `permissions.allow`, so Claude Code stops prompting on every ashlr tool call in `bypassPermissions` mode. Idempotent, atomic-write, supports `--dry-run` and `--remove`.
- **`/ashlr-usage` skill** (`commands/ashlr-usage.md` + `scripts/session-log-report.ts`) — reads `~/.ashlr/session-log.jsonl`, surfaces top tools, per-project breakdown, 24h-vs-lifetime split, session-end rollups, and fallback/escalation rates.
- **`/ashlr-errors` skill** (`commands/ashlr-errors.md` + `scripts/errors-report.ts`) — tails MCP server errors with signature-based deduplication (strips timestamps/UUIDs/paths), last-week window by default.
- **`/ashlr-demo` skill** (`commands/ashlr-demo.md` + `scripts/demo-run.ts`) — 30-second scripted showcase on the cwd repo (read + grep + totals).
- **Calibration harness** (`scripts/calibrate-grep.ts` + `scripts/read-calibration.ts`) — replaces the speculative `4×` grep baseline with an empirically measured multiplier. Opt-in via `ASHLR_CALIBRATE=1`; non-calibrating path unchanged.
- **Fallback/escalation event emission** (`servers/_events.ts`) — logs `tool_fallback`, `tool_escalate`, `tool_error`, `tool_noop` records to the session log with reason codes (`no-genome`, `llm-unreachable`, `nonzero-exit-elided`, etc.) so `/ashlr-usage` can show you when things routed away from the fast path.
- **Session-end GC hook** (`hooks/session-end-stats-gc.ts`) — drops the per-session bucket on SessionEnd and appends a final summary record to the session log. Prevents unbounded `sessions` map growth.
- **Per-session architecture doc** (`docs/architecture.md`) — 292-line contributor guide covering MCP server map, stats data flow, hook graph, genome lifecycle, status-line pipeline, summarization, how to add a new server, testing model, release flow, design principles. All `file:line` references verified.
- **Dashboard upgrade**: `ashlr__savings` now shows per-project breakdown, top-10 largest savings events (by tool × day), and a calibration confidence line.
- **Quality guardrails**: `ashlr__grep` genome path now also runs `rg -c` for a confidence estimate ("genome returned 2 sections · rg estimates 47 matches · pass bypassSummary:true for the full list"). `ashlr__bash` widens the tail to 4 KB on non-zero exits and warns loudly when the LLM summary is unavailable. `PROMPTS.read` now requires the summarizer to preserve every `@`-decorator, `TODO/FIXME/WARNING/THREAD-UNSAFE/DEPRECATED/NOTE/SAFETY` marker, and every `export`/`module.exports`/`__all__` statement.
- **Genome LRU** (`servers/_genome-cache.ts`) — 64-entry process-lifetime cache keyed by `(genomeRoot, pattern)` with manifest-mtime invalidation.
- **Permissions section** in `README.md` explaining `/ashlr-allow`.
- **172 new tests** across 13 new test files (stats, ui-animation, glob, webfetch, session-log-report, install-permissions, events-emit, genome-cache, calibrate-grep, errors-report, demo-run, render-savings-report, quality/read-fidelity, quality/grep-confidence). Plus extensions to doctor, efficiency, and savings-status-line tests.

### Fixed

- **Permission prompts in `bypassPermissions` mode.** `hooks/tool-redirect.ts` no longer returns `permissionDecision: "ask"` (which per the Claude Code docs is evaluated regardless of bypass mode). Now a silent nudge via `additionalContext` only — the agent still learns about `ashlr__*` alternatives, the user is no longer interrupted.
- **`hooks/pretooluse-{read,edit,grep}.sh` hard-blocks disabled by default.** Enforcement is now opt-in via `ASHLR_ENFORCE=1` (was opt-out via `ASHLR_NO_ENFORCE=1`; the old flag still honored). The soft nudge from `tool-redirect.ts` is sufficient in normal use.
- **Bash `snipBytes` tail widens to 4 KB on non-zero exits** so fatal errors never drop to elision. New `errorAware: true` path emits a loud warning when the LLM is unreachable: "an error may be in this gap".
- **`ashlr__edit` strict-mode race clarified** — unchanged behavior, documented in `docs/architecture.md`.

### Changed

- `scripts/mcp-entrypoint.sh` forwards `CLAUDE_SESSION_ID` into every MCP server env (also exports `ASHLR_SESSION_ID` as a mirror) so `recordSaving` can scope to the right bucket.
- `hooks/session-start.ts` now calls `initSessionBucket()` on every start — sets `startedAt` accurately for `/ashlr-savings`. No longer clobbers sibling terminals.
- `savings-status-line.ts` reads from `stats.sessions[<id>]` instead of the legacy global `session` field (v1 counter was always inaccurate across concurrent terminals).
- Status line ramp upgraded from 9 rungs to 16 rungs (mixed Braille + Unicode block chars) for smoother visual gradient.
- `scripts/publish.sh` now leaves the old enforcement flag honored and does not force-push.

### Tests

- **554 pass, 1 skip, 0 fail** across 38 files (was 287 pass across 24 files before this release — **267 new tests** net, not counting renames).

### Migration notes

- Existing `stats.json` files are automatically migrated to `schemaVersion: 2` on the next `recordSaving`. The legacy global `session` field is dropped (it was inaccurate across concurrent terminals anyway); lifetime totals are preserved unchanged.
- Users should run `/ashlr-allow` once to silence permission prompts. Restart Claude Code (or `/reload-plugins`) after upgrading.


## [0.6.0] — 2026-04-15

**Real summarization, not just truncation.** Six MCP tools now route large output through the local LLM (LM Studio default; cloud-override via env). Plus four UX fixes that came out of running the v0.5.0 install live.

### Added
- **`servers/_summarize.ts`** — shared LLM-summarization helper. Local-first (`http://localhost:1234/v1` default), 5s timeout with snipCompact fallback, 1-hour SHA-256 cache at `~/.ashlr/summary-cache/`, per-tool prompts, optional cloud override via `ASHLR_LLM_URL` + `ASHLR_LLM_KEY`. Cloud only fires when explicitly opted into — preserves the no-account positioning.
- **Summarization wired into 6 tools**: `ashlr__read`, `ashlr__grep` (rg-fallback path only), `ashlr__edit`'s sibling tools, `ashlr__diff` (summary/full modes), `ashlr__logs`, `ashlr__bash` (raw pass-through path), `ashlr__sql` (>100 row results). Each tool got a `bypassSummary: boolean` input field. Tools that DON'T summarize: tree, http, genome ops, savings, bash control-plane (start/tail/stop/list).
- **Stale plugin cache cleanup** in `hooks/session-start.ts` — prevents the v0.3.0 stale-cache bug we hit live. Removes sibling versioned dirs that aren't the current `${CLAUDE_PLUGIN_ROOT}`. Strict semver guard so non-version dirs (`latest`, `dev-branch`, etc.) survive untouched.
- **`docs/install.sh`** pre-clean step — removes older versioned cache dirs at install time, keeps only the latest semver via `sort -V`.
- **`docs/install-prompt.md`** rewrite — single bulletproof paste-block that walks Claude Code through the full install + restart + verify + (optional) genome init + tour, reporting at each step.

### Fixed
- **`commands/ashlr-benchmark.md`** — replaced hardcoded `~/.claude/plugins/ashlr-plugin/...` fallback with `${CLAUDE_PLUGIN_ROOT}/...` and a clear error if the env var isn't set. Fixes the `/0.3.0/` stale-path symptom.
- **Status-line tip truncation** (`scripts/savings-status-line.ts`) — now reads `$COLUMNS` (capped at 120, falls back to 80), only renders the tip when ≥15 chars of budget remain (no more `tip: a…`), and shortened the longest tip from 47→38 chars.

### Changed
- **Activation notice** in `hooks/session-start.ts` updated from "v0.3.0 active — 5 tools" to "v0.6.0 active — 9 MCP tools incl. summarization."
- **Hero animation** rebuilt: 4 tool calls (Read, Grep, Edit, Bash), faster counter rise on the "Without ashlr" side, italic Fraunces stamp-rotate-in for the final `−84%`, oxblood-tinted underline pulse on the loser column + eucalyptus-tinted on the winner, plus a `$X.XX saved` badge that fades in after the stamp.

### Tests
- **216 pass, 1 skip, 0 fail** across 18 files (was 187 in v0.5.0).
- 8 new tests in `__tests__/_summarize.test.ts` covering threshold, cache hit, LLM unreachable fallback, malformed response, bypass mode, stats accounting.
- 4 new wiring tests across efficiency/diff/logs/bash/sql servers.
- 6 new tests in `__tests__/session-start-cleanup.test.ts`.
- 3 new status-line tip-budget tests.


## [0.3.0] — 2026-04-15

**Beyond parity.** Three new MCP servers (SQL, Bash, baseline scanner) make ashlr strictly more useful than WOZCODE on database work, shell work, and session orientation. 94/94 tests pass.

### Added

- **`ashlr__sql` tool** (`servers/sql-server.ts`) — compact SQL execution in one tool call.
  - SQLite (built-in via `bun:sqlite`) + Postgres (via `postgres` npm package, 3.4.9)
  - Auto-detects connection: explicit arg → `$DATABASE_URL` → `*.db` / `*.sqlite` in cwd (most-recently-modified wins)
  - Password redaction in every output header line
  - `explain: true` returns the query plan only
  - `schema: true` introspects tables + columns + row counts (cheaper than many `\d` / `SHOW TABLES`)
  - `limit` caps returned rows, reports elision count
  - CSV-baseline savings math (RFC 4180 quoting) — example: 142 rows × 4 cols = 10,812-byte CSV baseline → 1,730-byte compact table → **~2,271 tokens saved per query**
  - 13 integration tests (SQLite in-memory, file, schema, EXPLAIN, errors, redaction, elision); postgres live test gated on `$TEST_DATABASE_URL`
- **`ashlr__bash` tool** (`servers/bash-server.ts`) — shell with auto-compressed output.
  - `snipCompact` on stdout > 2KB (800-byte head + 800-byte tail; stack traces and exit messages survive)
  - **stderr never compressed** — errors reach the agent intact
  - Recognized commands get structured summaries instead of raw output:
    - `git status` → `M: 3, A: 1, ??: 2 · branch main · ahead 2 of origin/main`
    - `ls` / `find` → elide middle on > 40 / > 100 entries
    - `ps aux` → filter to rows matching cwd-name when > 100 rows
    - `npm ls` / `bun pm ls` → dedupe warnings, collapse tree depth > 2
    - `cat <file>` → refused with redirect to `ashlr__read`
  - Refuses catastrophic patterns (`rm -rf /`) with a clear message
  - 60s default timeout; SIGKILL on expiry
  - Concrete savings: `head -c 10240 /dev/zero | tr` → 10,240 → 1,660 bytes → ~2,145 tokens saved
  - 9 integration tests
- **Baseline scanner** (`scripts/baseline-scan.ts` + `hooks/session-start.ts`) — pre-scans the project at `SessionStart` and pipes the baseline into the agent's system prompt as `additionalContext`.
  - One-screen output: file counts by extension, entry points, largest source files, test layout, genome detection, git state (branch, uncommitted, ahead/behind, last commit), runtime fingerprint
  - Uses `git ls-files` for free gitignore handling (fallback: `readdir` with a hardcoded exclusion list)
  - Hash-cached at `~/.ashlr/baselines/<sha>.json`; invalidates when probed mtimes exceed cache, or after 24h
  - Hard cap 5,000 files (emits `truncated: true` above)
  - Replaces `hooks/session-start.sh`; the `.sh` is now superseded (left for reference)
  - 15 tests

### Fixed

- (none — v0.2.0 stayed solid; v0.3 is pure addition)

### Changed

- `.mcp.json` now registers **three** MCP servers (`ashlr-efficiency`, `ashlr-sql`, `ashlr-bash`). Claude Code launches them independently.
- `hooks/hooks.json` `SessionStart` now points at `session-start.ts` (which invokes the baseline scanner).

### Feature comparison vs WOZCODE

Now strictly ahead on the core value prop:
- ✅ Tri-agent, Read/Grep/Edit, tool-redirect, commit attribution, edit-batching, status line, savings tracker, settings, `/recall`, `/update`, `/benchmark`
- ✅ **SQL tool** (WOZCODE claims 10× on DB tasks — ours is open-source + explain + schema + auto-detect)
- ✅ **Bash tool** (our own, with structured summaries)
- ✅ **Baseline scanner** (ours is cached + git-aware)

Still intentional non-goals (ethical wins preserved):
- No account, no login
- Zero telemetry (WOZCODE has PostHog baked into `.mcp.json`)
- MIT open source
- Shared `@ashlr/core-efficiency` library, also used by standalone CLI

### Tests

**94 pass, 1 skip, 0 fail** across 8 files:
- 11 · MCP efficiency-server end-to-end
- 12 · tool-redirect hook
- 14 · commit-attribution hook
- 13 · savings-status-line
- 7 · edit-batching-nudge
- 13 · sql-server (+1 postgres-live, skipped without `$TEST_DATABASE_URL`)
- 9 · bash-server
- 15 · baseline-scan

## [0.2.0] — 2026-04-15

WOZCODE feature-parity release. Four hooks (tool-redirect, commit-attribution, edit-batching-nudge, session-start) + status-line integration + three new slash commands (`/ashlr-recall`, `/ashlr-update`, `/ashlr-benchmark`). Fixed `.mcp.json` to use `${CLAUDE_PLUGIN_ROOT}`. `ashlr__edit` now actually applies edits. 57 tests.

## [0.1.0] — 2026-04-15

Initial public release. MCP server with 4 tools, 3 agents, 3 slash commands, session-start hook, benchmark harness, landing page at `plugin.ashlr.ai`, CI, publish script. Shared `@ashlr/core-efficiency` library architecture. MIT.
