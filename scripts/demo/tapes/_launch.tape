# Shared setup, sourced by every tape: the look, and the hidden launch.
Set Shell "bash"
Set FontSize 18
Set Width 1040
Set Padding 24
Set Theme "Catppuccin Mocha"
Set TypingSpeed 55ms
Set CursorBlink false
Hide
Type `source "$DEMO_SANDBOX/env.sh"`
Enter
Type "claude"
Enter
Sleep 8s
# First launch in a new folder: the trust dialog. Harmless at an empty prompt.
Down
Enter
Sleep 3s
