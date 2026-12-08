# crop-top: 132
# fps: 10
# forecast: one short prompt to haiku brings Claude Code's rate_limits, and the status
# line says where the 5-hour window stands and when it resets or runs out.
Output "forecast.gif"
Set Height 560
Source "_launch.tape"
Show
Sleep 800ms
Type "Reply with one word: ready"
Sleep 500ms
Enter
Wait+Screen@60s /limit|this session/
Sleep 3s
Screenshot "forecast.png"
Sleep 2s
Hide
Escape
Sleep 500ms
Ctrl+C
Ctrl+C
Sleep 1s
