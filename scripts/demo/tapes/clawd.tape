# crop-top: 132
# fps: 10
# later: 20
# clawd: /clawd opens the pane; Clawd acts out the busiest session: Codex running
# tests, then waiting on an approval.
Output "clawd.gif"
Set Height 760
Source "_launch.tape"
Show
Sleep 1s
Type "/clawd"
Sleep 600ms
Enter
Sleep 3s
Screenshot "clawd.png"
Sleep 5s
Screenshot "clawd-2.png"
Sleep 2s
Hide
Ctrl+C
Ctrl+C
Sleep 1s
