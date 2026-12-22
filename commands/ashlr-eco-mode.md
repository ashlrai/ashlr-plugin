---
name: ashlr-eco-mode
description: Toggle eco mode, which routes question-shaped Task calls to the explore agent and defaults /ashlr-brief to standard.
argument-hint: "on | off | status"
---

Turn eco mode on or off. Eco mode is one environment variable, `ASHLR_ECO=1`, that two hooks read.

## Usage

```
/ashlr-eco-mode on      # enable eco mode from the next session
/ashlr-eco-mode off     # disable eco mode from the next session
/ashlr-eco-mode status  # show whether this session started with eco mode
```

## What eco mode does

With `ASHLR_ECO=1` in Claude Code's environment:

| Behavior | Details |
|----------|---------|
| Task routing | `hooks/pretooluse-eco-router.ts` adds `subagent_type: "ashlr:ashlr:explore"` to a `Task` call that names no `subagent_type` and whose prompt starts with what, where, how, find, explain, why, which, when or who. Every other Task call passes through unchanged. Each redirect is appended to `~/.ashlr/nudge-events.jsonl`. |
| Brief default | `hooks/sessionstart-brief.ts` injects the `standard` [`/ashlr-brief`](ashlr-brief.md) ruleset at session start when no brief level is set, or the level is `off`. It does not write `~/.ashlr/brief.json`, and an explicit level always wins. |

That is all it does. Eco mode does not run `/ashlr-compact`, change `ashlr__grep` or the summarization threshold, or strip images, and the status line has no eco segment.

## Environment variable

| Variable | Value | Effect |
|----------|-------|--------|
| `ASHLR_ECO` | `1` | Eco mode on |
| `ASHLR_ECO` | unset / `0` | Eco mode off |

The hooks run as children of Claude Code, so they see Claude Code's environment, not the shell of a Bash tool call. Running `export ASHLR_ECO=1` through Bash does **not** reach them. The variable has to be in the environment Claude Code starts with:

- the `env` block of `~/.claude/settings.json` (or the project's `.claude/settings.json`), for example `"env": { "ASHLR_ECO": "1" }`, or
- an `export` in the terminal before running `claude`.

Either way, the change applies from the next Claude Code session.

## Steps

### `on`

1. In `~/.claude/settings.json` (create it as `{}` if missing), set `env.ASHLR_ECO` to `"1"`. Keep every other key.
2. Print:
   ```
   Eco mode ON. It applies from the next Claude Code session:
   - Question-shaped Task calls routed to ashlr:ashlr:explore
   - /ashlr-brief defaults to standard when no level is set

   Run /ashlr-eco-mode off to disable.
   ```

### `off`

1. Delete `env.ASHLR_ECO` from `~/.claude/settings.json`, keeping every other key. If the variable is also exported in the terminal that started Claude Code, tell the user to unset it there.
2. Print: "Eco mode OFF. It stays in force until the next Claude Code session."

### `status`

1. Read `ASHLR_ECO` from the environment (`printenv ASHLR_ECO` via Bash shows what this session started with) and `env.ASHLR_ECO` from `~/.claude/settings.json`.
2. If the session started with `ASHLR_ECO=1`:
   ```
   Eco mode: ON (ASHLR_ECO=1)

   Active behaviors:
   - Question Task routing → ashlr:ashlr:explore
   - /ashlr-brief defaults to standard when no level is set
   ```
3. Otherwise:
   ```
   Eco mode: OFF

   Run /ashlr-eco-mode on to enable it for the next session.
   ```
4. If the settings file and the session disagree, add which way the next session will start.

### No argument

Print the status (same as `status`).
