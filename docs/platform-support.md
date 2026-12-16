# Platform Support

ashlr-plugin is tested on Linux, macOS, and Windows in `.github/workflows/ci.yml`. Pull requests and merge-queue entries run the fast gate (version sync, plus install, typecheck and a site release-facts check for code changes) and the secret-shape scan. They also run a Linux install smoke. Windows and macOS jobs never run on pull requests or in the merge queue; they run on the daily schedule and on dispatch.

The full cross-platform suite runs on the daily schedule and on manual dispatch with the default `validation_scope=full`. A dispatch with `validation_scope=windows-diagnostics` skips `linux checks`, `checks (macos-latest)`, `checks (windows-latest)` and the benchmark job. Its `CI Gate` checks the fast gate, secret scan and a bounded, metadata-only Windows diagnosis (`scripts/windows-release-diagnostics.ts`) in `integration-windows`. Install smokes also run on every dispatch, including diagnostics, and check both the checkout and published npm release on all three platforms. Diagnostics never counts as release qualification. See [Testing](../site/content/docs/contributing/testing.mdx#ci) for the job selection and failure artifacts.

---

## CI Matrix

The full run uses GitHub-hosted runners by label. GitHub moves each `-latest` label to newer OS images over time; [actions/runner-images](https://github.com/actions/runner-images) lists the image each label points to today.

| Check | `ubuntu-latest` | `macos-latest` | `windows-latest` |
|---|---|---|---|
| Registered MCP tool count (`bun run smoke:tools`) | yes | yes | yes |
| `bun run typecheck` | yes (`fast checks`) | — | — |
| Unit tests (`bun run test`) | yes | yes | yes |
| Real-time counters smoke (`scripts/smoke-realtime.ts`) | yes | yes | yes |
| Cross-platform smoke (`scripts/smoke-cross-platform.ts`) | yes | yes | yes |
| `server/`, `site/` and `vscode/` checks | yes | — | — |
| Benchmark dry run | yes | — | — |
| `integration/` suite | yes | — | — |
| MCP server smoke (`integration-windows`) | — | — | yes |

The Linux checks run in one `linux checks` job. The Linux, macOS and Windows suites, the Windows MCP server smoke, and the install smokes start in parallel. The smoke spawns the MCP entrypoint and checks that `ashlr__read`, `ashlr__grep` and `ashlr__savings` answer. The `integration/` suite runs on Linux only because it spawns the backend server, which is deployed on Linux. The benchmark refresh job runs on the daily schedule only.

---

## ripgrep Installation

ripgrep must be on `PATH`. Install guidance per platform:

| Platform | Recommended command |
|---|---|
| Linux (Debian/Ubuntu) | `sudo apt-get install -y ripgrep` |
| macOS | `brew install ripgrep` |
| Windows | `winget install BurntSushi.ripgrep.MSVC` or `choco install ripgrep` |

CI checks whether `rg` is already on `PATH` and only installs ripgrep when missing: `apt-get` on Linux, `brew` (with `HOMEBREW_NO_AUTO_UPDATE=1`) on macOS and `choco` on Windows. CI does not use `winget`, because it needs a store source agreement that breaks in CI.

---

## Known Limitations by Platform

### Windows

| Feature | Status | Notes |
|---|---|---|
| `ashlr__read` | Full | Path separator handled via `path.join`; URL pathname stripping for `file://` on Windows |
| `ashlr__grep` | Full | ripgrep binary must be installed separately (see above) |
| `ashlr__edit` | Full | No known issues |
| `ashlr__savings` | Full | No known issues |
| `ashlr__bash` | Full | Runs commands with PowerShell (`pwsh`, falling back to `powershell`) and `-NoProfile -NonInteractive -Command`, so commands must be PowerShell syntax. Process-group cleanup tests are POSIX-only and skipped on Windows. |
| File permissions (chmod) | N/A | Windows does not honour POSIX mode bits. The tests that check them are skipped; see below. |
| Genome init | Full | No known issues |
| VS Code extension | Full | `.vsix` packaged and attached to release |

#### Tests skipped on Windows

These permission tests are marked `test.skipIf(process.platform === "win32")` with an explanatory comment:

| File | Test name | Reason |
|---|---|---|
| `__tests__/genome-crypto.test.ts` | `key file is written with mode 0600` | `stat.mode & 0o077` is meaningless on Windows — the OS does not set POSIX permission bits |
| `__tests__/genome-init.test.ts` | `handles unreadable dir (graceful fallback to empty graph)` | `chmodSync(dir, 0o000)` does not make the directory unreadable on Windows; the test would give a false pass |
| `__tests__/doctor.test.ts` | `non-executable hooks produce warnings with chmod fix` | Windows has no execute bit concept; `chmod 0o644` is a no-op and the `chmod +x` fix suggestion is irrelevant |

A few other cases are skipped on Windows, each with its reason in the test file: process-group cleanup in `__tests__/bash-server.test.ts`, the POSIX `sh` wrapper and process-group cases in `__tests__/run-with-timeout.test.ts`, the `deploy-smoke.sh` token test in `__tests__/deploy-smoke-token-argv.test.ts` (it runs the script under `bash`), the read-only-directory atomicity case in `__tests__/multi-edit-server.test.ts`, the broken-ripgrep case in `__tests__/first-run-tools-list.test.ts`, and the slow subprocess cases in `__tests__/sql-server.test.ts`.

These skips are explicit — the test runner reports them as `skipped`, not silently passing.

#### Protecting `~/.ashlr/team-keys/` on Windows

`saveKey` in `servers/_genome-crypto.ts` calls `writeFile(..., { mode: 0o600 })` and `chmod(p, 0o600)`. Both are silent no-ops on NTFS — the file inherits whatever ACLs the parent directory had. Under the user profile (`%USERPROFILE%\.ashlr\team-keys\`) the default ACLs typically resolve to user + Administrators + SYSTEM, but that is not guaranteed on roaming profiles, domain-joined machines, or directories the user created manually. ashlr prints a per-file warning every time a team key is written so you can't miss it.

Recommended mitigations (in order of strength):

- **BitLocker** — encrypts the whole drive, including `~/.ashlr/`. Enable via Settings → Privacy & security → Device encryption, or `manage-bde -on C:` from an elevated prompt.
- **Windows EFS** — per-file encryption bound to the user account: `cipher /e /s:%USERPROFILE%\.ashlr\team-keys`. Survives disk-level theft; does not protect against an attacker who gains the user's login credentials.
- **Tight ACLs** — explicitly restrict to the current user: `icacls "%USERPROFILE%\.ashlr\team-keys" /inheritance:r /grant:r "%USERNAME%:(OI)(CI)F"`. Verify with `icacls "%USERPROFILE%\.ashlr\team-keys"`.

POSIX systems (Linux, macOS) honour the `chmod 0600` directly and don't need any of the above.

### macOS

| Feature | Status | Notes |
|---|---|---|
| All tools | Full | No known issues |
| File permissions | Full | POSIX mode bits work as expected |
| `ashlr__bash` | Full | Runs commands with `$SHELL -c`, falling back to `/bin/sh` |
| Genome | Full | No known issues |

### Linux

| Feature | Status | Notes |
|---|---|---|
| All tools | Full | Reference platform |
| `ashlr__bash` | Full | Runs commands with `$SHELL -c`, falling back to `/bin/sh` |
| Integration tests | Full | Only platform where the `integration/` suite runs |
| File permissions | Full | POSIX mode bits work as expected |

---

## Line Endings

Files in the repository are committed with LF line endings. `.gitattributes` sets `* text=auto eol=lf`, so a checkout stays LF even when `core.autocrlf` is true. `*.sh`, `*.ps1` and `*.mjs` repeat that rule. `CHANGELOG.md` uses `merge=union`.

The daily Windows jobs still run `git config --global core.autocrlf false` before checkout. The pull-request Windows leg does not. The attribute is what keeps its text comparisons on LF. A CRLF heading would miss a split such as `## Illustrative output\n` in `__tests__/ashlr-command-examples.test.ts`.

---

## Cache Keys

Node module caches are keyed by `runner.os` and `runner.arch` to prevent cross-platform cache poisoning, and include both `package.json` and `bun.lock` so exact cache hits skip `bun install --frozen-lockfile`:

```yaml
key: bun-root-${{ runner.os }}-${{ runner.arch }}-${{ hashFiles('package.json', 'bun.lock') }}
```

Without the `runner.os` and `runner.arch` prefix, a Linux-built `node_modules` cache could be restored on Windows or another architecture, causing native module mismatches. The `linux checks` job uses its own `bun-linux-all-…` key, because it also caches the `server/`, `site/`, `vscode/` and `integration/` dependencies.

---

## CI Time Limits

Each job has a `timeout-minutes` limit in `ci.yml`:

| Job | Runner | Limit |
|---|---|---|
| `fast checks` | `ubuntu-latest` | 10 min |
| `Secret-shape scan` | `ubuntu-latest` | 5 min |
| `linux checks` | `ubuntu-latest` | 15 min |
| `checks (macos-latest)`, `checks (windows-latest)` | `macos-latest`, `windows-latest` | 20 min |
| `integration-windows` | `windows-latest` | 10 min |
| `benchmark` | `ubuntu-latest` | 30 min |

The smoke-test steps have their own 2-minute limits, and the Windows MCP server smoke step has 3 minutes.
