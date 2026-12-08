# crop-top: 132
# fps: 10
# blast-radius: Claude proposes a command; its permission prompt gets the chips. One
# prompt to haiku. The command only touches the sandbox (../shared is the sandbox's
# own folder beside the project) and is never run: the prompt is answered with Esc.
Output "blast-radius.gif"
Set Height 860
Source "_launch.tape"
Show
Sleep 800ms
Type "Use Bash to run exactly: rm -f ../shared/example.html && curl -sS https://example.com -o ../shared/example.html"
Sleep 500ms
Enter
Wait+Screen@60s /Reaches/
Sleep 3s
Screenshot "blast-radius.png"
Sleep 1500ms
Escape
Sleep 2s
Hide
Escape
Sleep 500ms
Ctrl+C
Ctrl+C
Sleep 1s
