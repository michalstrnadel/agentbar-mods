#!/bin/bash
# Re-records the README's GIFs: the real Claude Code, the real mod loaded, made-up
# sessions of other agents around it.
#
#   scripts/demo/record.sh [mod ...]     default: hero and all eight mods
#
# Needs vhs (https://github.com/charmbracelet/vhs), ffmpeg, node, git and a logged-in
# `claude`. Each mod gets a fresh sandbox (fixtures.mjs) with timestamps taken at
# that moment, so a row that should look "40 seconds old" is 40 seconds old.
#
# Cost and safety, held by the tapes:
#   - Claude Code runs with --permission-mode default, none of your user settings,
#     hooks or MCP servers, and only the mod being recorded.
#   - Nothing is ever approved. A permission prompt is recorded, then Esc.
#   - Only collision-radar, blast-radius and forecast send a prompt, one each, to
#     haiku, and only inside the sandbox. Every other tape uses local slash commands.
#
# Output: docs/media/<mod>.gif. Work files: $DEMO_WORK (default $TMPDIR/agentbar-mods-demo).
set -euo pipefail

REPO="$(cd "$(dirname "$0")/../.." && pwd)"
HERE="$REPO/scripts/demo"
WORK="${DEMO_WORK:-${TMPDIR:-/tmp}/agentbar-mods-demo}"
WORK="${WORK%/}"
OUT="$REPO/docs/media"
ALL=(hero fleet wrapped collision-radar awake blast-radius forecast clawd receipt)

for tool in vhs ffmpeg node git claude; do
  command -v "$tool" >/dev/null 2>&1 || { echo "record: $tool is not on PATH" >&2; exit 1; }
done

mods=("$@")
[ ${#mods[@]} -eq 0 ] && mods=("${ALL[@]}")
mkdir -p "$OUT" "$WORK"

# Every process a tape started carries the sandbox's path in its arguments; nothing
# else on the machine does. Only those are stopped.
cleanup() {
  local sandbox="$1"
  pkill -f -- "$sandbox/settings.json" 2>/dev/null || true
}

for mod in "${mods[@]}"; do
  tape="$HERE/tapes/$mod.tape"
  [ -f "$tape" ] || { echo "record: no tape for $mod" >&2; exit 1; }
  sandbox="$WORK/sandbox-$mod"
  run="$WORK/run"
  rm -rf "$run"
  mkdir -p "$run"
  cp "$HERE/tapes/_launch.tape" "$run/"
  sandbox="$(node "$HERE/fixtures.mjs" "$mod" "$sandbox" "$REPO")"

  # The hero: the other agents' rows land a few seconds into the recording.
  mover=""
  if [ -d "$sandbox/later" ]; then
    delay="$(sed -n 's/^# later: *\([0-9]*\).*/\1/p' "$tape")"
    ( sleep "${delay:-14}"; mv "$sandbox"/later/*.json "$sandbox/home/state.d/" ) &
    mover=$!
  fi

  echo "record: $mod"
  ( cd "$run" && DEMO_SANDBOX="$sandbox" vhs "$tape" >"$run/vhs.log" 2>&1 ) || {
    echo "record: vhs failed for $mod, see $run/vhs.log" >&2
    cleanup "$sandbox"; exit 1
  }
  [ -n "$mover" ] && wait "$mover" 2>/dev/null || true
  cleanup "$sandbox"

  # Cut the header (it shows the sandbox's path) and keep the file small.
  top="$(sed -n 's/^# crop-top: *\([0-9]*\).*/\1/p' "$tape")"
  bottom="$(sed -n 's/^# crop-bottom: *\([0-9]*\).*/\1/p' "$tape")"
  fps="$(sed -n 's/^# fps: *\([0-9]*\).*/\1/p' "$tape")"
  top="${top:-0}"; bottom="${bottom:-0}"; fps="${fps:-12}"
  ffmpeg -loglevel error -y -i "$run/$mod.gif" -filter_complex \
    "crop=iw:ih-$top-$bottom:0:$top,fps=$fps,split[a][b];[a]palettegen=max_colors=128:stats_mode=full[p];[b][p]paletteuse=dither=none:diff_mode=rectangle" \
    "$OUT/$mod.gif"
  for png in "$run"/*.png; do [ -f "$png" ] && cp "$png" "$WORK/$(basename "$png")"; done
  size="$(wc -c <"$OUT/$mod.gif" | tr -d ' ')"
  echo "record: docs/media/$mod.gif ($((size / 1024)) KB)"
done
