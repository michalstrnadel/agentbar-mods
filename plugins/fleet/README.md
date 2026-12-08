# fleet

One line above the prompt while another agent session needs you.

## What it shows

A session needs you when it waits on you (an approval, a question, or a command
another mod is holding for you) or when it finished or failed in the last two
minutes. This session never counts. The line is there only while that holds and is
gone the moment it doesn't.

```
 ● Codex · api-server needs approval · +2 more   j: Jump
╭──────────────────────────────────────────────────────────────────────────────╮
│ >                                                                            │
╰──────────────────────────────────────────────────────────────────────────────╯
```

- The dot is amber for a wait, green for a finish, red for a failure.
- The agent's name is drawn in its brand colour. Agents AgentBar doesn't know
  get a colour of their own.
- When several sessions need you, the most urgent one is shown first: approvals,
  then questions, then failures, then finishes. Among waits, the one waiting
  longest goes first. The rest are counted as `+N more`.
- **Jump** opens `agentbar://focus?session=<id>`, and the AgentBar app brings that
  session's terminal forward. Jump only appears when the AgentBar app is installed
  and the session has a row the app knows about. Without the app there is no
  button.

The line reads the same in Warp, iTerm and Terminal.app: plain text and ANSI colour.

## Install

```
/plugin marketplace add michalstrnadel/agentbar-mods
/plugin install fleet@agentbar-mods
```

Options (`/config`, or `pluginConfigs.fleet` in settings):

- `band`: draw the line. On by default. Turned off, this session still keeps its
  heartbeat, so other sessions running fleet still see it.
- `finished`: also show sessions that finished in the last two minutes. On by
  default.

## Works alone / better with AgentBar

**Alone**, in plain Claude Code: each fleet session writes a small heartbeat of its
own state to `~/.agentbar/fleet.d/<session>.json`. The write is atomic, the file is
refreshed every 15 seconds, and it is removed when the session ends. A heartbeat
older than 60 seconds counts as dead. So every Claude Code session running fleet
sees the others: one waiting at a permission prompt, one with a question, one
that just finished.

**With [AgentBar](https://github.com/michalstrnadel/AgentBar)'s hooks installed**,
fleet also reads `~/.agentbar/state.d/`, one row per live session of any agent:
Codex, Gemini, Cursor, Copilot, Antigravity, Qwen Code, OpenCode, Devin, any
third-party bridge, and Claude Code itself. A session with both a row and a
heartbeat is counted once. With the app installed you also get Jump. `AGENTBAR_HOME`
is followed when it is an absolute path.

A row whose process is gone (`ps` says so) is dead. A row that is 24 hours old is
dead too. A wait with no process id stops counting after ten minutes.

## What it never does

- It never approves, denies or answers anything. Every hook hands back exactly what
  the engine beneath it returned.
- It never writes to `answers.d`, `requests.d` or `state.d`. The only thing it
  writes is its own heartbeat in `fleet.d/`.
- It never opens a window, a pane or a notification. Jump opens one link, and only
  when you press it.
- It never touches the network.

## Reach

What `claude plugin validate` reports, held to `allow.json` by `scripts/test.sh`:

```
hooks:     session.start, prompt.submit, tool.call, ui.render{component=Ask},
           turn.complete, session.end, ui.render{component=AbovePrompt}
calls:     $.clock.every, $.clock.now, $.env.get, $.fs.exists, $.fs.list, $.fs.read,
           $.fs.remove, $.fs.rename, $.fs.write, $.process.run, $.session.cwd,
           $.session.id, $.ui.invalidate, $.ui.resolve
env reads: AGENTBAR_HOME, HOME
env writes: nothing
```

- `tool.call`, `prompt.submit`, `turn.complete` and `ui.render{Ask}` are how the
  heartbeat knows whether this session is working, waiting at a permission
  prompt, asking a question or done. All of them observe only.
- `$.process.run` runs two commands and nothing else:
  - `/bin/ps -o pid= -p <pids>` checks whether a waiting row's process is
    still alive.
  - `/usr/bin/open agentbar://focus?…` runs when you press Jump.
- `$.fs.*` reads `state.d/`, `mods.d/` and `fleet.d/`, and writes only
  `fleet.d/<this session>.json`.
