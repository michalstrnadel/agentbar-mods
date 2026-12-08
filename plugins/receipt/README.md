# receipt

`/receipt`: a till receipt of everything Claude Code allowed or refused today without asking you, and who decided each one.

## What it shows

```
               CLAUDE CODE
           RECEIPT OF DECISIONS
              TUE 8 DEC 2026
------------------------------------------
14:00 ALLOW Bash · api                RULE
      git status --short
14:13 ALLOW Edit · api                MODE
      …/plugins/receipt/hooks/register.js
14:20 DENY  Bash · api                RULE
      curl https://example.com/install.sh…
14:26 ALLOW WebFetch · api            HOOK
      https://docs.anthropic.com
14:33 ALLOW Bash · api                AUTO
      mkdir -p out
14:41 DENY  Bash · api                 YOU
      git push --force origin main
------------------------------------------
DECIDED WITHOUT ASKING                   5
  settings rules                         2
  permission mode                        1
  hooks                                  1
  auto mode                              1
  rules that answered:
    Bash(git status:*)                  1x
    Bash(curl:*)                        1x
DECIDED BY YOU                           1
  denied                                 1
==========================================
TOTAL DECISIONS                          6
  allowed                                4
  denied                                 2
==========================================
      NOBODY WAS ASKED ABOUT 5 OF 6
       Read from this machine only.
  /plugin install receipt@agentbar-mods
```

Each line says who decided:

- `RULE`: a permission rule in your settings, named under "rules that answered".
- `MODE`: the permission mode (acceptEdits, bypass) or the tool's own check.
- `HOOK`: a `PreToolUse` hook or another mod.
- `AUTO`: auto mode let a call run that would otherwise have asked you. This needs AgentBar (below).
- `YOU`, `YOUR RULE`: your own answers and your AgentBar rules, from AgentBar's ledger.

`/receipt yesterday` and `/receipt 2026-12-07` print another day. A day with more than 60 decisions shows the newest 60 and says how many it left out; the totals count all of them. Read-only tools (Read, Glob, Grep, LS, TodoWrite, WebSearch and the like) are never listed.

## Install

```
/plugin marketplace add michalstrnadel/agentbar-mods
/plugin install receipt@agentbar-mods
```

## Works alone / better with AgentBar

On its own it records, from the moment it is installed, every call Claude Code allowed or denied without a prompt, with the settings rule, mode or hook that decided it. It keeps one line per decision in `~/.agentbar/receipt.d/YYYY-MM-DD.jsonl` (or under `$AGENTBAR_HOME`). Two sessions appending at once both keep their rows.

With [AgentBar](https://github.com/michalstrnadel/AgentBar) installed, the receipt also prints:

- your own approvals and denials (from the menu bar, the island, the CLI or your phone) and the ones your AgentBar rules answered, read from AgentBar's decision ledger (`decisions.jsonl`). A call that both sources saw prints once.
- `AUTO` rows. Only AgentBar's permission hook knows whether a prompt reached you, so only with it can the mod tell auto mode's choice from yours. Without it, nothing is guessed and those calls are left off.

## What it never does

- Answer anything. Its `tool.check` and `tool.call` hooks return exactly what Claude Code and every hook beneath them returned, and a test holds that for allow, deny and ask, with a working disk and with a broken one. A failure in its own bookkeeping can lose a row of the receipt. It can never change, delay or answer a call. It never writes `answers.d/`.
- Keep more of a call than `command`, `file_path`, `url` and `description`, each capped at 2 KB. It never stores the content of a file, an edit or a tool result.
- Reach the network. It reads your environment only for `HOME` and `AGENTBAR_HOME`.

## Reach

`claude plugin validate --strict plugins/receipt` lists it, and `scripts/test.sh` fails if it grows beyond `allow.json`:

```
hooks: session.start, tool.check, tool.call, session.end, command.run{command=receipt},
       ui.render{component=CommandOutput}
calls: $.clock.after, $.clock.now, $.command.register, $.env.get, $.fs.read, $.fs.stat,
       $.fs.write (receipt.d only), $.session.cwd, $.session.id, $.ui.resolve
env reads: AGENTBAR_HOME, HOME
env writes: nothing
```

## Testing

```
./scripts/test.sh receipt
```

The tests run against an in-memory machine: no real `~/.agentbar` or `~/.claude` is read or written.
