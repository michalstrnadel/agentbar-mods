# awake

Keeps your computer awake while Claude works and lets it sleep the moment the turn ends.

Start a long refactor, walk away, and the machine stays up until Claude is done. Then it
sleeps as usual. If Claude Code crashes, the hold goes with it.

## What it shows

Nothing by default. The hold is invisible, and you can ask about it:

```
> /awake
awake: holding since 14:02, pid 41240 — Claude works
  how: caffeinate -i -w <Claude Code's pid> (macOS)
  any agent: off
```

```
> /awake
awake: holding since 14:02, pid 41240 — Claude waits on you
  lets go at 14:47 if nobody answers
  how: caffeinate -i -w <Claude Code's pid> (macOS)
  any agent: on, 1 other working now
```

Turn on **Show a status line** and you get one line in the footer, only while it holds:

```
 ☕ awake while Claude works
```

## How it works

It holds for exactly as long as Claude Code says the session is busy (`session.state`):

| Session | Machine |
| --- | --- |
| a turn or a background agent runs | held awake |
| a prompt waits for you | held for up to 30 minutes, then allowed to sleep |
| idle | allowed to sleep at once, with no grace period |
| session ends | allowed to sleep |

The hold is a single child process:

- **macOS:** `caffeinate -i -w <pid>`. `-w` ties the hold to Claude Code's own process, so
  it ends by itself if Claude Code is killed or crashes. Without it, a crash leaves an
  orphan `caffeinate` holding the Mac up indefinitely. `-i` stops idle sleep and still lets
  the display sleep and lock. Turn on **Keep the display on too** for `-di`.
- **Linux:** `systemd-inhibit --what=idle --mode=block`, around a small POSIX `sh` loop that
  ends when Claude Code's process does. It shows up in `systemd-inhibit --list` as
  "Claude Code". It needs systemd-logind. Without it the mod holds nothing and `/awake`
  says why.
- **Windows:** not supported yet. The mod holds nothing there and says so in `/awake`.

Three things end a hold, and any one of them is enough:

1. The mod closes it when the session goes idle or ends.
2. Claude Code ends the child when it exits, reloads or unloads the mod.
3. If Claude Code dies outright, `-w` (or the loop on Linux) notices its pid is gone.
   We measured this: `caffeinate -w` exits within a second of a `SIGKILL` to its parent.

A hold that dies on its own (killed from outside, refused by logind) is noticed and reported
in `/awake`. It is not restarted in a loop. The next turn tries again.

**Closed lid is not covered.** Keeping a Mac awake with the lid closed needs root
(`pmset disablesleep`), and a mod should not ask for your password. The
[AgentBar app](https://github.com/michalstrnadel/AgentBar) has a closed-lid mode that asks
once, inside a click, and always turns sleep back on.

## Install

```
/plugin marketplace add michalstrnadel/agentbar-mods
/plugin install awake@agentbar-mods
```

Options (`/plugin` → awake → configure), all off by default:

- **Stay awake while any agent works:** see below.
- **Keep the display on too:** macOS `caffeinate -d` as well.
- **Show a status line:** the footer line above.

## Works alone, better with AgentBar

**Alone:** the machine stays awake while *this* Claude Code session works. Each session
holds its own, so two sessions working means two holds, and the machine sleeps when the
last one is done.

**With [AgentBar](https://github.com/michalstrnadel/AgentBar)'s hooks installed**, switch on
**Stay awake while any agent works**. The mod then reads `~/.agentbar/state.d` (or
`$AGENTBAR_HOME`) every 5 seconds and also holds while Codex, Gemini, Cursor, Copilot,
OpenCode or any other agent on this machine is thinking or running a tool, or has asked
you something in the last 30 minutes. Rows for cloud runs (`entrypoint: "cloud"`), hidden
rows, decayed rows and rows untouched for 30 minutes are ignored. Anything malformed is
skipped. It reads at most 64 rows per pass and never writes there.

## What it never does

- Answers anything. Every hook passes Claude Code's own result through untouched.
- Keeps the machine awake after the work stops. There is no grace period and no timer
  to forget.
- Asks for root, changes power settings or runs `pmset`.
- Starts any process other than the one hold above. It never uses the network.
- Reads state.d unless you turn on the any-agent option.

## Reach

What `claude plugin validate --json --strict plugins/awake` lists. `scripts/test.sh` holds it
to `allow.json`:

```
hooks: session.start, session.state, session.end, command.run{command=awake}
calls: $.clock.after, $.clock.every, $.clock.now, $.command.register, $.env.get,
       $.fs.exists, $.fs.list, $.fs.read, $.process.close, $.process.open,
       $.process.read, $.process.spawn, $.session.id, $.session.machine, $.ui.status
env reads: AGENTBAR_HOME, HOME
env writes: nothing
```

- `$.fs.exists` looks for `caffeinate` or `systemd-inhibit`.
- `$.fs.list` and `$.fs.read` read only `state.d/`, and only in any-agent mode.
- `$.process.spawn` is how the validator names the hold that `$.process.open` starts.
