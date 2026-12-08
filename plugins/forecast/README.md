# forecast

A status line that says when your Claude rate limit runs out at your current pace.

"64% used" only tells you what has happened. What you want to know at 14:00 is whether the
afternoon fits. This mod answers that in one line under the prompt.

## What it shows

```
 5h limit 64% · runs out ~16:40 at this pace
```

The line changes with the situation:

```
 5h limit 12% · resets 17:00                         first readings, too early to guess
 5h limit 64% · lasts past the 17:00 reset           at this pace, the window outlasts it
 5h limit 81% · runs out ~16:40 at this pace · week 78%
 5h limit 52% · resets 17:00 · week 50% · runs out ~Thu 10:15 at this pace
 5h limit reached · resets 17:00
 5h limit 72% · lasts past the 17:00 reset · as of 14:24   no reading for half an hour
 $3.42 this session                                   an API key, so no rate limits
 5h limit 64% · resets 17:00 · $6.10 · over your $5 budget
```

The weekly window joins the line only when it will run out before it resets, or when 75%
of it is used. A gateway's spend limit always shows. With no rate limits and no cost yet,
there is no line at all.

## How the pace works

The data comes from Claude Code itself: the `rate_limits` it gets back with every response
(`session.measure`). The mod makes no network call, needs no login and never touches the
Keychain.

- The pace is a least-squares line through the readings from the **last 45 minutes**. It
  makes no guess until it has at least four points spread over ten minutes or more.
- **Silence counts.** Claude Code reports only when a window moves a whole point. While a
  reading stands still, the mod records it again every five minutes. A pace that has
  stopped therefore levels off into "lasts past the reset" instead of freezing at its
  last slope.
- **A reset starts over.** If the reset time moves or the percentage drops, the old readings
  are dropped. A window whose reset has already passed shows nothing, because its
  percentage belongs to the previous window.
- Under 1% an hour does not count as a pace. With no reset time known, the mod only says
  "runs out" when that would happen within 12 hours.
- Readings are kept for three hours in the mod's own store (`$.store`). That store is shared
  by every Claude Code session of yours on this machine. The pace survives `/clear` and
  restarts, and two sessions using the same window both count toward it. When two
  sessions write at the same moment, their readings are merged, not overwritten.

This is a port of AgentBar's `UsagePace` (the fit), `ClaudeLiveQuota` (which windows to
trust, and when) and `CostBudget` (the budget).

## Install

```
/plugin marketplace add michalstrnadel/agentbar-mods
/plugin install forecast@agentbar-mods
```

Options (`/plugin` → forecast → configure):

- **Show the session's cost:** `auto` (the default) shows it only when there are no
  rate limits, which means you are on an API key. The other choices are `always` and
  `never`. The figure is Claude Code's own estimate, not your bill.
- **Session budget in dollars:** for example `5` or `2.50`. Once this session's cost
  reaches it, the line says so. Empty means off.

## Works alone, better with AgentBar

**Alone:** this mod has everything it needs. Claude Code reports its own rate limits, so
plain Claude Code gets the whole forecast.

**With [AgentBar](https://github.com/michalstrnadel/AgentBar)** you get the same pace in the
menu bar and the island, next to the quotas of Codex, Cursor, Gemini and Copilot. That is
the app's job. The mod reads nothing from `~/.agentbar` because it gains nothing there:
the numbers that matter for Claude come from Claude Code itself.

## What it never does

- Answer, stop or slow down anything. Every hook returns Claude Code's own result
  untouched. A budget it passes only changes the words in the line.
- Notify you or open anything. A forecast needs no reply.
- Use the network, read your files or environment, or run a command.

## Reach

This is what `claude plugin validate --json --strict plugins/forecast` lists.
`scripts/test.sh` holds the mod to `allow.json`:

```
hooks: session.start, session.measure
calls: $.clock.every, $.clock.now, $.session.usage, $.store.get, $.store.set, $.ui.status
env reads: nothing
env writes: nothing
```
