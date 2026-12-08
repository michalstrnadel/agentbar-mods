# wrapped

`/wrapped`: your year with every coding agent on this machine, from local files only, with Claude, Codex and Gemini side by side in the Agent Arena.

## What it shows

`/wrapped` (or `/wrapped month`, `/wrapped week`) prints one card in the transcript. Bars are drawn in each agent's colour where the terminal has colour, and as plain blocks where it does not.

```
╭─ AGENT WRAPPED ──────────────────────────────────── 2026 · since 29 Jan ─╮
│                                                                          │
│ ▀█  ▀▀█ █ █ █     of agent time, every vendor                            │
│  █  █▀▀ ▀▀█ █▀█   4,973 sessions · 8,960 prompts                         │
│ ▀▀▀ ▀▀▀   ▀ ▀ ▀   691 files edited · 84 active days                      │
│                                                                          │
├─ AGENT ARENA ────────────────────────────────────────────────────────────┤
│ ◆ Claude ████████████████████████████████████ 83h 51m  67%   2,630 turns │
│   Gemini ████████████████░░░░░░░░░░░░░░░░░░░░ 36h 53m  30%   3,776 turns │
│   Codex  █░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░  3h 19m   3%     134 turns │
│   Not enough to rank: Antigravity (8 turns)                              │
│                                                                          │
│ Claude takes 2026: 83h 51m of agent time, 2.3x Gemini.                   │
│                                                                          │
├─ HIGHLIGHTS ─────────────────────────────────────────────────────────────┤
│ Longest session  19h 13m   Claude · storefront                           │
│ Longest run      39m       Claude, without stopping                      │
│ Busiest day      8h 10m    Mon 6 Apr                                     │
│ Streak           33 days   and counting                                  │
│ Most at once     14 agents Mon 6 Apr                                     │
│                                                                          │
├─ TOP PROJECTS ───────────────────────────────────────────────────────────┤
│ storefront              ████████████████████   53h 3m                    │
│ api                     █████░░░░░░░░░░░░░░░   12h 5m                    │
│ docs-site               ██░░░░░░░░░░░░░░░░░░   6h 29m                    │
│                                                                          │
├─ THROUGH THE YEAR ───────────────────────────────────────────────────────┤
│ ▁▁▁ ▁▁▁ ▂▂▂ ▂▂▂ ▁▁▁ ▁▁▁ ▁▁▁ ▁▁▁ ▁▁▁ ▁▁▁ ███ ▁▁▁                          │
│ Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec                          │
│                                                                          │
├─ YOU WERE ───────────────────────────────────────────────────────────────┤
│ THE ORCHESTRATOR                                                         │
│ 14 agents working at once at 18:26 on Monday.                            │
│                                                                          │
╰────────────────────────────────── /plugin install wrapped@agentbar-mods ─╯
```

- **Agent time** is working time, not how long a window was open: a turn runs from your prompt to the agent's last step before the next one, and a silence of more than five minutes ends it. A session left open all day counts only the stretches it was working.
- **The Agent Arena** ranks every agent by agent time and shows its turns. An agent with fewer than 10 turns is listed, not ranked. There is a winner only when there is a rival to beat.
- **The span is said out loud.** If your oldest transcript is from October, the card says "since 14 Oct" rather than passing ten weeks off as a year. Claude Code deletes transcripts after 30 days unless `cleanupPeriodDays` says otherwise, so raise it if you want a full year next December.

`/wrapped demo` (with `month` or `week` if you like) draws the same card from a made-up sample: Claude, Codex and Gemini across projects called api-server, web and docs. The header says `SAMPLE`, the numbers come from a fixed seed so it looks the same every time, and it reads nothing on this machine, not a transcript, the store or an environment variable. It is there for screenshots and for seeing the card before your own year has anything in it. `demo` does not combine with `share`.

`/wrapped share` copies the card as plain text and saves it as an SVG in `~/Downloads` (or `~/`), then prints the path. Project names become "Project A", "Project B" in what it copies and saves. Add `--names` to keep them.

## Install

```
/plugin marketplace add michalstrnadel/agentbar-mods
/plugin install wrapped@agentbar-mods
```

## Works alone / better with AgentBar

On its own it reads the transcripts the agents already keep on this machine:

- Claude Code: `~/.claude/projects`, every `~/.claude-*` config folder, and `$CLAUDE_CONFIG_DIR`. A session copied under two folders counts once.
- Codex: `$CODEX_HOME` or `~/.codex`, `sessions/` and `archived_sessions/`.
- Gemini CLI: `~/.gemini/tmp/*/chats`.

With [AgentBar](https://github.com/michalstrnadel/AgentBar)'s hooks installed, it also reads `~/.agentbar/history.jsonl` (or `$AGENTBAR_HOME`). That brings in every agent that keeps no transcript here: Cursor, Copilot, OpenCode, Devin, Antigravity, Qwen and any agent that reports through `agentbar report`. A session that is in both places counts once.

## What it never does

- Reach the network. No telemetry, no upload; the card leaves only when you paste or send it.
- Read anything in the background. It reads when you run `/wrapped`, and opens no file that has not changed since the span began. What a transcript said is kept in the mod's own store, keyed on its size and time, so the next run reads only what changed.
- Keep the content of your prompts or files. The store keeps times, counts, project folder names, and a 32-bit hash per edited path.
- Write anything unless you ask: the only file it writes is the SVG from `/wrapped share`.
- Answer, change or block a tool call, a prompt or a permission. It hooks no tool calls at all.

## Reach

`claude plugin validate --strict plugins/wrapped` lists it, and `scripts/test.sh` fails if it grows beyond `allow.json`:

```
hooks: session.start, command.run{command=wrapped}, ui.render{component=CommandOutput}
calls: $.clock.now, $.command.register, $.env.get, $.fs.exists, $.fs.list, $.fs.read, $.fs.stat,
       $.fs.write (share only), $.store.get, $.store.set, $.ui.copy (share only), $.ui.resolve
env reads: AGENTBAR_HOME, CLAUDE_CONFIG_DIR, CODEX_HOME, HOME
env writes: nothing
```

## Testing

```
./scripts/test.sh wrapped
```

The tests run against an in-memory machine: no real transcript, store or home folder is read.
