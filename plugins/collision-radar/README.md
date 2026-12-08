# collision-radar

A line above the prompt while another agent session is editing the same file as
this one, or works in the same git tree.

## What it shows

A file collision: another live session edited a file this session edited. The two
edits are within 10 minutes of each other, and the later one is under 15 minutes
old.

```
 ■ Codex is editing src/auth.ts too · api-server   Jump
╭──────────────────────────────────────────────────────────────────────────────╮
│ >                                                                            │
╰──────────────────────────────────────────────────────────────────────────────╯
```

A shared tree: another session is working in the same git working tree. This is
weaker than a file collision and drawn dimmer.

```
 □ Gemini works in this tree (main)   Jump
```

- A filled amber square means a file collision. An outline means a shared tree.
  A file collision always outranks a tree.
- Paths are compared after resolving symbolic links, `.`, `..` and letter case.
  The file is shown relative to this session's folder.
- A git working tree is the nearest folder above a path that has a `.git` entry.
  A linked worktree's `.git` is a file, so each worktree is its own tree. Agents
  running side by side in separate worktrees never show here.
- When several sessions are involved, the newest is named and the rest are
  counted as `+N more`.
- **Jump** opens `agentbar://focus?session=<id>`, and the AgentBar app brings the
  *other* session's terminal forward. Jump only appears when the AgentBar app is
  installed and that session has a row the app knows about.
- The line goes away by itself once the collision is over.

The rules are the same ones the AgentBar app uses for its Collision Radar.

## It only shows. It never blocks.

The plugin catalogue already has several "collision guard" mods. They ask you
before an edit, or stop it. This one does neither: it never pauses, holds, asks or
refuses anything. It shows you what is happening and you decide whether it
matters. It also sees other vendors' agents, not just other Claude sessions.

## Install

```
/plugin marketplace add michalstrnadel/agentbar-mods
/plugin install collision-radar@agentbar-mods
```

Options (`/config`, or `pluginConfigs.collision-radar` in settings):

- `band`: draw the line. On by default. Turned off, this session still keeps its
  heartbeat, so other sessions running collision-radar see its edits.
- `trees`: also report shared working trees, not only shared files. On by default.

## Works alone / better with AgentBar

**Alone**, in plain Claude Code: the mod records the files this session changes
with Edit, Write, MultiEdit and NotebookEdit. It keeps them in a heartbeat at
`~/.agentbar/radar.d/<session>.json`: the newest 20 files, one entry per file.
The write is atomic, the file is refreshed every 15 seconds, and it is removed
when the session ends. A heartbeat older than 60 seconds counts as dead. Every
Claude Code session running collision-radar compares its edits with the others'.

**With [AgentBar](https://github.com/michalstrnadel/AgentBar)'s hooks installed**,
the mod also reads `~/.agentbar/state.d/`, one row per live session of any agent.
Each row carries the `edits` list the hooks keep. That covers Claude Code sessions
that don't run this mod, and agents from other vendors:

- A session that reports its edits counts in the trees its edits from the last
  10 minutes landed in.
- An agent that reports no edits (Codex, Gemini, Cursor, Copilot, OpenCode and the
  rest) counts in its working folder's git tree while it is working.
- A session that has both a row and a heartbeat is counted once.
- With the AgentBar app installed you also get Jump.
- `AGENTBAR_HOME` is followed when it is an absolute path.

Without any edits of its own in the last 25 minutes this session can't be in a
collision, so the mod reads nothing about other sessions.

## What it never does

- It never pauses, holds, asks, approves or refuses a tool call. Its `tool.call`
  hook only learns which file an edit changed, after the edit has run, and hands
  the result back untouched.
- It never writes to `answers.d`, `requests.d` or `state.d`. The only thing it
  writes is its own heartbeat in `radar.d/`.
- It never opens a window, a pane or a notification. Jump opens one link, and only
  when you press it.
- It never touches the network.

## Reach

What `claude plugin validate` reports, held to `allow.json` by `scripts/test.sh`:

```
hooks:     session.start, tool.call{tool=Edit|Write|MultiEdit|NotebookEdit},
           session.end, ui.render{component=AbovePrompt}
calls:     $.clock.every, $.clock.now, $.env.get, $.fs.exists, $.fs.list, $.fs.read,
           $.fs.remove, $.fs.rename, $.fs.stat, $.fs.write, $.process.run,
           $.session.cwd, $.session.id, $.ui.invalidate, $.ui.resolve
env reads: AGENTBAR_HOME, HOME
env writes: nothing
```

- `$.fs.stat` resolves symbolic links.
- `$.fs.exists` looks for `.git` entries.
- `$.fs.read` reads `state.d/`, `radar.d/` and a tree's `.git/HEAD`, for the
  branch name.
- `$.process.run` runs two commands and nothing else:
  - `/bin/ps -o pid= -p <pids>` checks whether another session's process is
    still alive.
  - `/usr/bin/open agentbar://focus?…` runs when you press Jump.
