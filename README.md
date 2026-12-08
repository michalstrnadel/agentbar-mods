# AgentBar mods: Claude Code mods that see every coding agent

**Eight mods (plugins) for Claude Code that show what Codex, Gemini CLI, Cursor, Copilot, OpenCode and your other Claude sessions are doing, right inside Claude Code's terminal.** They show and never answer: no mod here approves, denies or holds a command.

![fleet: Codex waits on an approval while you work in Claude Code](docs/media/hero.gif)

```sh
claude plugin marketplace add michalstrnadel/agentbar-mods
claude plugin install fleet@agentbar-mods
```

[The mods](#the-mods) · [Install](#install) · [Why these](#why-these-and-not-the-other-thousands) · [With AgentBar](#works-alone-better-with-agentbar) · [Privacy](#what-they-can-reach) · [FAQ](#faq)

## The mods

| Mod | What it does | Where |
| --- | --- | --- |
| [**fleet**](plugins/fleet) | One line above the prompt while another agent session waits on you or just finished. Press `j` to jump there. | band |
| [**collision-radar**](plugins/collision-radar) | Warns when another agent is editing the file you edited, or works in the same git tree. | band |
| [**blast-radius**](plugins/blast-radius) | Chips on Claude Code's permission prompt saying where the command reaches: sudo, network, secrets, outside the repo, a force push. | permission prompt |
| [**forecast**](plugins/forecast) | Says when your rate limit runs out at the current pace, not just how much is left. | status line |
| [**awake**](plugins/awake) | Keeps the computer awake while Claude works, then lets it sleep the moment the turn ends, even if Claude Code crashes. | invisible |
| [**wrapped**](plugins/wrapped) | `/wrapped`: your year, month or week with every coding agent, with Claude, Codex and Gemini ranked in the Agent Arena. | command |
| [**receipt**](plugins/receipt) | `/receipt`: a till receipt of everything Claude Code allowed or refused today without asking you, and who decided. | command |
| [**clawd**](plugins/clawd) | Clawd the crab, in pixel art, acts out what the session is doing in a pane beside the chat. | pane |

### fleet

The other sessions on your machine, in one line. When Codex wants an approval in another tab, or Gemini finished while you were busy here, fleet says so above your prompt, and the line goes away once nobody is waiting. Press `j` to jump to that session. Jump needs the [AgentBar](https://github.com/michalstrnadel/AgentBar) app.

![fleet](docs/media/fleet.gif)

### collision-radar

Two agents in the same repo is how work gets lost. collision-radar marks it with `■` when another session, of any vendor, edits a file this one edited in the last few minutes, and with `□` when it simply works in the same git tree. Git worktrees count as separate trees. It never blocks; it only tells you.

![collision-radar](docs/media/collision-radar.gif)

### blast-radius

Claude Code asks you about `curl … | sh` the same way it asks about `ls`. blast-radius adds one line to that prompt, most severe first: `Reaches  sudo · pipes into a shell · network`. Calls that ran without a prompt (an allow rule, auto mode) get the same note under their row. It uses the same rules as the AgentBar app's approval island, and the decision stays yours. Other plugins with this name hold or block commands. This one never does.

![blast-radius](docs/media/blast-radius.gif)

### forecast

"64% used" tells you what already happened. forecast tells you whether the afternoon fits: `5h limit 64% · runs out ~16:40 at this pace`. The pace is a least-squares fit over the last 45 minutes of Claude Code's own rate-limit readings, and it's shared across your sessions. No network calls. The weekly limit shows up only when it would run out before its reset.

![forecast](docs/media/forecast.gif)

### awake

Start a long refactor, close nothing, walk away. awake holds the machine awake only while Claude is actually working, or waiting on you for up to 30 minutes. It lets go the moment the turn ends. The hold is tied to Claude Code's own process (`caffeinate -w` on macOS, `systemd-inhibit` on Linux), so a crash can't leave your laptop awake all night. Optionally, it stays awake while any agent works.

![awake](docs/media/awake.gif)

### wrapped

`/wrapped`, `/wrapped month` or `/wrapped week` builds a card from local files only: agent time, sessions, prompts, files edited, streaks and your busiest day. The Agent Arena ranks Claude Code, Codex and Gemini side by side by agent time. `/wrapped share` copies the card and saves an SVG with project names hidden. `/wrapped demo` shows a sample card.

![wrapped](docs/media/wrapped.gif)

### receipt

`/receipt` prints a 42-column till slip of every call Claude Code allowed or refused today without asking you, and who decided each one: a settings rule, the permission mode, a hook, or auto mode. With AgentBar, the answers you gave in the app, the CLI or on your phone are on it too. The mod only records; it never decides anything.

![receipt](docs/media/receipt.gif)

### clawd

Clawd the crab, Claude's community mascot, lives in a pane beside the chat and acts out the session: thinking, editing, running tests, waiting on you, done. The pixel art is drawn with half-blocks in true colour, or in 256 colours on Terminal.app. Open it with `/clawd`; it doesn't open on its own. With AgentBar, it can follow the busiest session of any agent on the machine.

![clawd](docs/media/clawd.gif)

## Install

Requires Claude Code **2.1.287** or newer, which has mods.

From your shell:

```sh
claude plugin marketplace add michalstrnadel/agentbar-mods

# one mod
claude plugin install fleet@agentbar-mods

# or all eight
for m in fleet collision-radar blast-radius forecast awake wrapped receipt clawd; do
  claude plugin install "$m@agentbar-mods"
done
```

Or inside Claude Code: `/plugin marketplace add michalstrnadel/agentbar-mods`, then `/plugin install fleet@agentbar-mods`.

Each mod's options (for example, turning a band off or making the clawd pane open at start) are under `/plugin configure <mod>@agentbar-mods`.

To try one without installing, clone this repo and run `claude --plugin-dir plugins/fleet`.

## Why these, and not the other thousands

The community catalogue already lists thousands of Claude Code mods, including several wrapped cards, caffeinate toggles and command guards. These eight do two things the rest don't:

1. **They see past Claude.** Every other mod sees one Claude Code session: its own. These read the same local status files that [AgentBar](https://github.com/michalstrnadel/AgentBar) writes for Claude Code, Codex, Gemini CLI, Cursor, Copilot, OpenCode, Qwen Code, Antigravity and more. Your Claude session can then tell you that Codex is waiting on you, or that Gemini is editing your file.
2. **They never decide for you.** A mod that holds a command or answers a prompt is a security decision made by code you didn't write. None of these returns anything but Claude Code's own answer. That is enforced by tests in every mod, not just promised: [`CLAUDE.md`](CLAUDE.md), rule 1.

## Works alone, better with AgentBar

Every mod is useful in plain Claude Code. fleet and collision-radar compare notes with your other Claude Code sessions running them. wrapped reads Claude, Codex and Gemini transcripts directly.

Install [**AgentBar**](https://github.com/michalstrnadel/AgentBar), the free macOS menu bar app with a Dynamic Island for coding agents, and the mods start seeing every agent on the machine:

- fleet and collision-radar see Codex, Gemini, Cursor, Copilot and the rest.
- fleet gets a working Jump button.
- clawd can follow the busiest agent.
- receipt adds the answers you gave in the app.

The app also approves requests from the notch, keeps a sealed log of every decision, and shows Your Day. Nothing in this repo needs it.

## What they can reach

Each mod declares exactly which hooks, `$` calls and environment variables it uses in its `allow.json`. [`scripts/test.sh`](scripts/test.sh) fails the build if a mod uses anything beyond its list, and no mod writes environment variables.

- **No network.** No mod sends anything anywhere, and no mod has telemetry.
- **Local files only:** the AgentBar status folder (`~/.agentbar`, or `$AGENTBAR_HOME`), the mod's own small files under it, and, for wrapped, your agents' transcript folders.
- **Processes:** fleet and collision-radar run `ps` to skip sessions that have ended, and awake holds `caffeinate` or `systemd-inhibit`. Nothing else is started.

## FAQ

**Are these Claude Code plugins or mods?** Both. A mod is a Claude Code plugin that hooks into the interface: bands above the prompt, panes, the status line and the permission prompt. Everything installs through `claude plugin`.

**Does it work on Linux and Windows?** Everything works on macOS. On Linux everything works except fleet's Jump, which needs the macOS app. On Windows the bands and commands work, and awake holds nothing yet. A Windows port of AgentBar is in progress.

**Do I need AgentBar?** No. See [above](#works-alone-better-with-agentbar).

**Will a band get in my way?** Bands appear only while their condition holds, then disappear. clawd's pane opens only when you ask. Each band can be switched off in the mod's options.

**Can a mod approve a command?** No, and the tests prove it for every hook that could.

## Develop

```sh
./scripts/test.sh            # validate + allow-lists + tests, every mod
./scripts/test.sh fleet      # one mod
scripts/demo/record.sh fleet # re-record a GIF (vhs)
python3 scripts/icons.py     # redraw the icons
```

The rules every mod follows are in [`CLAUDE.md`](CLAUDE.md). Issues and pull requests are welcome.

## License

[MIT](LICENSE). Third-party marks are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

<sub>Keywords: Claude Code mods, Claude Code plugins, Claude Code marketplace, Claude Code status line, multi-agent, Codex CLI, Gemini CLI, Cursor, GitHub Copilot, OpenCode, coding agents, permission prompt, rate limit, caffeinate, Claude Code wrapped.</sub>
