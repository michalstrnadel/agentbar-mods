# agentbar-mods — AI instructions

Claude Code mods (Claude Code 2.1.287+) published as one marketplace. Each mod lives in
`plugins/<name>/` and is a self-contained plugin. Mods cannot share code at runtime, so
shared helpers are copied into each mod, never imported across folders.

## Rules
1. **A mod answers nothing.** No `tool.check` verdict other than `next()`'s, no writes to
   `~/.agentbar/answers.d`, no approve/deny/ask. Mods show; the person decides. A hook that
   returns anything but `next`'s result is a bug, not a feature.
2. **Works alone, better with AgentBar.** Every mod is useful in plain Claude Code. When the
   AgentBar hooks are installed (`~/.agentbar/state.d`, or `$AGENTBAR_HOME`), it also sees
   Codex, Gemini, Cursor, Copilot, OpenCode and the rest. The protocol is
   https://github.com/michalstrnadel/AgentBar/blob/main/docs/protocol.md.
3. **Least reach.** Each mod's capabilities (hooks, `$` calls, env reads) are held to an
   allow-list in `scripts/test.sh`. Gaining one is a deliberate edit there, reviewed.
   No network unless the mod's whole point needs it (none of these do).
4. **Nothing appears on its own that stays.** Bands show only while their condition holds
   and are gone the moment it doesn't.
5. Terminal first: every mod must read well in a plain terminal (Warp, iTerm, Terminal.app);
   kitty-graphics or desktop-only drawing is an enhancement, never the only path.

## Test
`./scripts/test.sh` validates every mod (`claude plugin validate --strict`), checks the
allow-lists, and runs each mod's tests (`claude plugin test`).
