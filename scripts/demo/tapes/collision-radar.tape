# crop-top: 132
# fps: 10
# collision-radar: Codex edited src/auth.ts a moment ago; Claude edits it too, and the
# band says so. One prompt to haiku. The edit runs on an allow rule for that one file
# (fixtures.mjs), so nothing is approved by a keypress; Esc ends anything else.
Output "collision-radar.gif"
Set Height 820
Source "_launch.tape"
Show
Sleep 800ms
Type "In src/auth.ts set TOKEN_TTL to 900. Make only that one edit."
Sleep 500ms
Enter
Wait+Screen@60s /is editing/
Sleep 3s
Screenshot "collision-radar.png"
Sleep 2s
Hide
Escape
Sleep 500ms
Ctrl+C
Ctrl+C
Sleep 1s
