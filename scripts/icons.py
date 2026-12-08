#!/usr/bin/env python3
"""Draw the flat 512 px icon each mod's .claude-plugin/icon.png carries.

One palette and one stroke weight for the whole marketplace, so the mods read as a
set: a dark tile, grey and white strokes, one amber accent. fleet and
collision-radar were drawn first; the rest follow them here.

  python3 scripts/icons.py [mod ...]     # default: every mod drawn here
"""
import sys
from pathlib import Path

from PIL import Image, ImageDraw

BG = (28, 28, 30)
GREY = (110, 110, 115)
WHITE = (235, 235, 240)
AMBER = (240, 170, 60)
S = 512
W = 28  # stroke


def tile():
    img = Image.new("RGB", (S, S), BG)
    return img, ImageDraw.Draw(img)


def awake(d):
    # a cup with two lines of steam
    d.rounded_rectangle((136, 220, 336, 400), radius=36, outline=WHITE, width=W)
    d.arc((300, 250, 400, 350), start=-90, end=90, fill=WHITE, width=W)
    for x in (196, 276):
        d.rounded_rectangle((x - 11, 110, x + 11, 180), radius=11, fill=AMBER)


def forecast(d):
    # measured pace in white, the projection to the limit dashed in amber
    pts = [(96, 380), (160, 350), (224, 330), (288, 290)]
    d.line(pts, fill=WHITE, width=W, joint="curve")
    x0, y0, x1, y1 = 288, 290, 400, 150
    for i in range(1, 4):  # the projection, as dots
        a = i / 4
        x, y = x0 + (x1 - x0) * a, y0 + (y1 - y0) * a
        d.ellipse((x - 11, y - 11, x + 11, y + 11), fill=AMBER)
    d.line((96, 128, 416, 128), fill=GREY, width=10)
    d.ellipse((400 - 22, 150 - 22, 400 + 22, 150 + 22), fill=AMBER)


def wrapped(d):
    # an arena of bars; the winner in amber
    bars = [(120, 300, GREY), (210, 200, AMBER), (300, 260, WHITE), (390, 340, GREY)]
    for x, top, col in bars:
        d.rounded_rectangle((x - 30, top, x + 30, 400), radius=14, fill=col)


def receipt(d):
    # a till slip with a torn edge
    left, right, top, bottom = 150, 362, 96, 380
    d.rectangle((left, top, right, bottom), fill=WHITE)
    teeth = 6
    step = (right - left) / teeth
    pts = [(left, bottom)]
    for i in range(teeth):
        pts += [(left + step * (i + 0.5), bottom + 30), (left + step * (i + 1), bottom)]
    d.polygon(pts + [(right, bottom - 1), (left, bottom - 1)], fill=WHITE)
    for i, y in enumerate((150, 200, 250)):
        d.line((186, y, 326 - i * 30, y), fill=GREY, width=16)
    d.line((186, 320, 326, 320), fill=AMBER, width=18)


def blast_radius(d):
    # rings around a point: how far the next command reaches
    c = S // 2
    for r, col in ((170, GREY), (110, WHITE)):
        d.ellipse((c - r, c - r, c + r, c + r), outline=col, width=W - 6)
    d.ellipse((c - 40, c - 40, c + 40, c + 40), fill=AMBER)


def clawd(d):
    # a small pixel creature in a pane
    px = 32
    grid = [
        "..XXXXXX..",
        "..XXXXXX..",
        "XXX.XX.XXX",
        "..XXXXXX..",
        "..X.XX.X..",
    ]
    ox = (S - len(grid[0]) * px) // 2
    oy = (S - len(grid) * px) // 2
    for r, row in enumerate(grid):
        for c, ch in enumerate(row):
            if ch == "X":
                d.rectangle((ox + c * px, oy + r * px, ox + (c + 1) * px - 1, oy + (r + 1) * px - 1), fill=AMBER)


DRAW = {
    "awake": awake,
    "forecast": forecast,
    "wrapped": wrapped,
    "receipt": receipt,
    "blast-radius": blast_radius,
    "clawd": clawd,
}


def main(names):
    root = Path(__file__).resolve().parent.parent / "plugins"
    for name in names or DRAW:
        img, d = tile()
        DRAW[name](d)
        out = root / name / ".claude-plugin" / "icon.png"
        img.save(out, optimize=True)
        print(out.relative_to(root.parent))


if __name__ == "__main__":
    main(sys.argv[1:])
