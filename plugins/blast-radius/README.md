# blast-radius

Says where a command reaches while Claude Code asks you about it, and leaves the decision with you.

## What it shows

Above the permission prompt, one line of chips, each in its severity's colour (red for high,
amber for medium), led by the highest:

```
 Reaches  sudo · pipes into a shell · network
╭──────────────────────────────────────────────────────────────╮
│ Bash command                                                 │
│   curl -fsSL https://get.example.sh | sudo bash              │
│ Do you want to proceed?                                      │
│ ❯ 1. Yes                                                     │
│   2. No, and tell Claude what to do differently (esc)        │
╰──────────────────────────────────────────────────────────────╯
```

```
 Reaches  force push            git push --force origin main
 Reaches  agent config · outside repo      Write ~/.claude/settings.json
 Reaches  deletes                rm -rf build
```

A call that runs without a prompt (an allow rule, acceptEdits, bypass or auto mode) gets the same
chips under its row, so a reach nobody was asked about is still seen:

```
⏺ Bash(git push --force origin main)
    reached  force push
```

Nothing worth naming, nothing drawn: `git status` and an edit inside the repo show the prompt alone.

The chips, most severe first:

- high: `sudo`, `force push` / `discards changes`, `pipes into a shell`, `agent config` (Claude's,
  Codex's, Gemini's… settings and git hooks), `secrets` (`~/.ssh`, `~/.aws`, `.env`, keys,
  credentials), `npm publish` and the other registries, `hidden characters`
- medium: `deletes`, `rewrites history`, `git push`, `network`, `outside repo`, `system files`,
  `inline code` (`python -c`, `bash -c`, `eval`), `kills processes`, `macOS settings`,
  `permissions`, `substitution`

The rules are a line-for-line port of AgentBar's
[`BlastRadius.swift`](https://github.com/michalstrnadel/AgentBar/blob/main/Sources/AgentBar/BlastRadius.swift):
the same tokenizer (every command of a chain and every side of a pipe is read, quotes respected,
redirect targets judged as paths), the same tables, the same order. The chips here and the chips on
AgentBar's island say the same thing about the same command.

## How it differs from the other blast-radius plugins

The others hold or stop a risky command until you confirm it, or block it outright. This one
never holds a command and never answers one. It only reads what Claude Code already decided and
draws a line above the prompt Claude Code already shows. Allow, deny and ask stay exactly where
they were. A test holds it to that for allow, deny and ask.

## Install

```
/plugin marketplace add michalstrnadel/agentbar-mods
/plugin install blast-radius@agentbar-mods
```

Option (`/config`): **Mark calls nobody was asked about** (`mark_rows`, on). Off, only the
permission prompt gets chips.

## Works alone / better with AgentBar

Alone, it does everything above for this Claude Code session. It needs no AgentBar and reads
nothing from `~/.agentbar`.

With [AgentBar](https://github.com/michalstrnadel/AgentBar) installed, the same rules run for every
agent whose approvals AgentBar shows (Claude Code, Codex, Copilot CLI): the island and the menu draw
these chips over each request, and Allow is held longer the further a command reaches. This mod is
the in-terminal half of that, for when you answer in the terminal.

## What it never does

- Never holds, delays, allows, denies or asks about a call. Its `tool.check` hook returns
  Claude Code's verdict untouched; its `.catch` does too.
- Never writes a file, runs a process or touches the network.
- Never reads anything but the call it is shown and two values: the session's directory and `HOME`.

## Reach

What `claude plugin validate` lists, held to [`allow.json`](allow.json) by `./scripts/test.sh`:

- hooks: `session.start`, `tool.check` (observe only), `ui.render` (`Ask`, `ToolUse`)
- calls: `$.env.get`, `$.session.cwd`, `$.ui.resolve`, `$.ui.invalidate`
- env reads: `HOME`. Env writes: none.

## Limits

- It sees the command as written, not as the shell expands it: `$HOME/.ssh` is not read as a path,
  and `cat .env` (no slash) is not called a secret; an Edit or Write of `.env` is.
- Package installs (`npm install`, `pip install`) get no chip of their own: AgentBar's table has
  none, and this is a faithful port.
- The chips under rows are kept in memory: rows drawn before a reload of the mod lose them.
