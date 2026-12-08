# clawd

Clawd the crab, the community mascot of Claude, lives in a pane beside the chat and acts out what the session is doing.

## What it shows

Pixel art drawn with half-blocks in full colour, a scene for what is happening now:

```
                         │                          │
  ⏺ Running the tests…   │  ████████████   ▄  ▄     │
                         │  ████████████   █▄▄█     │
                         │  ████████████▄▄▄█▀██     │
                         │  ████████████▀▀▀▀▀▀▀     │
                         │  ██    ██  ██            │
                         │  █     █   █             │
                         │      running tests       │
```

```
                 ██  ▄▄
    ██▀▀████▀▀██ ██  ██
    ██▀▀████▀▀██ ██  ▀▀
  █████████████████  ▀▀
    ████████████
    █ █      █ █
     waiting on you
```

- thinking: dots fill in over his head
- a tool: at the laptop (Edit, Write), reading a book (Read), sweeping a magnifier (Grep, Glob),
  swinging a hammer (Bash), holding up a test tube (a test run), an antenna sending waves
  (WebFetch, WebSearch), a little Clawd walking beside him (Agent), walking (any other tool)
- between two calls, the last tool's scene holds for a few seconds, then thinking
- waiting on you: a raised hand with `!` for a permission prompt, `?` for a question
- done: a small hop, then rest; an error: sad for eight seconds, then rest
- three failed calls in a row: sweat; compacting: squashing an overfull box shut; ten quiet
  minutes: asleep

The scenes and the rules for picking them are AgentBar's own (`ClawdScene`, `MascotDriver`), so
the crab in the terminal does what the crab on the Mac's island does.

Where the pane is not on screen, the same in one line, in the status line:

```
(\/)(°,,°)(\/)  running tests
(\/)(°o°)(\/)!  waiting on you
```

### Where the pane sits

Beside the chat needs Claude Code's fullscreen mode (`/tui fullscreen`) and a terminal 110
columns wide. Outside fullscreen a pane sits inline, above the prompt. `/clawd` opens it at any width. With `open_at_start` on, it opens by itself when a session
starts, once the terminal is 144 columns wide.
While it is not on screen, the one-line crab stands in (Settings: `status_line`).

Colours are 24-bit where the terminal says it has them (`COLORTERM`: Warp, iTerm2) and the nearest
of the 256 xterm colours elsewhere (Terminal.app). Both are pre-built.

## Install

```
/plugin marketplace add michalstrnadel/agentbar-mods
/plugin install clawd@agentbar-mods
```

`/clawd` shows or hides the pane. Options (`/config`):

- `watch`: `this` (default) or `all`: the busiest session of any agent (needs AgentBar, below)
- `status_line`: `fallback` (default, only while the pane is not on screen), `always`, `never`
- `open_at_start`: off (default), the pane opens on `/clawd`; on, it opens by itself when a session starts
- `animate`: on (default); off, every scene is one still picture and no timer runs
- `colors`: `auto` (default), `truecolor`, `256`

## Works alone / better with AgentBar

Alone, Clawd acts out this Claude Code session from what Claude Code tells the mod: turns, tool
calls, permission prompts, compaction.

With [AgentBar](https://github.com/michalstrnadel/AgentBar)'s hooks installed and `watch` set to
`all`, he acts out the busiest session of every agent on the machine: a Codex approval waiting on
you outranks a Gemini edit, which outranks a Cursor session that just finished. The pane names
whose it is:

```
     waiting on you
      Codex · api
```

He reads `~/.agentbar/state.d` (or `$AGENTBAR_HOME`) every two seconds, and only while he is on
screen, at most 64 rows a read. Rows that do not parse, or are stale, are skipped. With no
AgentBar at all, he acts out this session.

## What it never does

- Never holds or answers anything. Every hook returns what Claude Code decided, untouched.
- Never writes a file, runs a process or touches the network.
- No frame timer while the pane is closed or hidden, and none while the scene is still: the
  timer runs at 10 ticks a second only while a moving scene is on screen, and redraws only when
  the picture changes.
- Decodes no images at run time: the frames are text, built once by
  [`build/build-frames.mjs`](build/build-frames.mjs).

## Reach

What `claude plugin validate` lists, held to [`allow.json`](allow.json) by `./scripts/test.sh`:

- hooks: `session.start`, `session.end`, `session.state`, `session.compact`, `turn.start`,
  `turn.complete`, `tool.call` (observe only), `command.run` (`/clawd`), `ui.close`,
  `ui.render` (its own pane)
- calls: `$.clock.every`, `$.clock.now`, `$.command.register`, `$.env.get`, `$.fs.list`,
  `$.fs.read` (state.d, only with `watch: all`), `$.ui.open`, `$.ui.close`, `$.ui.panes`,
  `$.ui.invalidate`, `$.ui.resolve`, `$.ui.status`
- env reads: `COLORTERM`, `HOME`, `AGENTBAR_HOME`. Env writes: none.

## Rebuilding the frames

The art lives in AgentBar (`Sources/AgentBar/Sprites/ClawdSceneArt.swift` and `CrabFrames.swift`).
After it changes:

```
node plugins/clawd/build/build-frames.mjs path/to/AgentBar
cat plugins/clawd/build/preview.ans        # every scene, 24-bit
cat plugins/clawd/build/preview-256.ans    # every scene, 256 colours
```

Node only, no packages. The walk is the GIF's frames scaled to the scenes' grid and snapped to
their colours; the scenes are AgentBar's text art, two pixel rows to a line of `▀`.

The art is AgentBar's own, by the same author, under this repository's MIT licence.
