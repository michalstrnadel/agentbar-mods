#!/usr/bin/env node
// Builds hooks/frames.js, Clawd as terminal art, from AgentBar's own sprites.
//
//   node plugins/clawd/build/build-frames.mjs [path/to/AgentBar] [--preview]
//
// Reads, from an AgentBar checkout (default: ../AgentBar beside this repo):
//   Sources/AgentBar/Sprites/CrabFrames.swift    the walk: 20 base64 PNG frames, 51 × 36
//   Sources/AgentBar/Sprites/ClawdSceneArt.swift the scenes: 22 × 12 text grids + palette
// and writes:
//   hooks/frames.js         the frames as half-block rows (▀ ▄ █ with fg/bg colours),
//                           each colour as truecolor hex and its nearest xterm-256 index
//   build/preview.ans       every scene's first frame in 24-bit ANSI, for `cat`
//   build/preview-256.ans   the same in 256 colours
//
// Node only, no packages: PNG decoding is zlib plus the five PNG filters. The mod
// never decodes anything at run time; it reads frames.js.
//
// The art is AgentBar's (same author), shipped here under this repo's MIT licence.

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { inflateSync } from "node:zlib";

const HERE = dirname(fileURLToPath(import.meta.url));
const MOD = resolve(HERE, "..");
const args = process.argv.slice(2);
const preview = args.includes("--preview");
const AGENTBAR = resolve(args.find((a) => !a.startsWith("--")) || join(MOD, "../../../AgentBar"));
const SPRITES = join(AGENTBAR, "Sources/AgentBar/Sprites");

// ---- PNG (8-bit RGBA or RGB, not interlaced: what CrabFrames.swift holds) -------

export function decodePNG(buf) {
  const SIG = "89504e470d0a1a0a";
  if (buf.subarray(0, 8).toString("hex") !== SIG) throw new Error("not a PNG");
  let pos = 8, width = 0, height = 0, depth = 0, ctype = 0, interlace = 0;
  const idat = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.subarray(pos + 4, pos + 8).toString("latin1");
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === "IHDR") {
      width = data.readUInt32BE(0); height = data.readUInt32BE(4);
      depth = data[8]; ctype = data[9]; interlace = data[12];
    } else if (type === "IDAT") idat.push(data);
    else if (type === "IEND") break;
    pos += 12 + len;
  }
  if (depth !== 8 || (ctype !== 6 && ctype !== 2) || interlace) {
    throw new Error(`unsupported PNG: depth ${depth}, colour type ${ctype}, interlace ${interlace}`);
  }
  const bpp = ctype === 6 ? 4 : 3;
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * bpp;
  const out = Buffer.alloc(width * height * 4);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = Buffer.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? line[i - bpp] : 0, b = prev[i], c = i >= bpp ? prev[i - bpp] : 0;
      let v = line[i];
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      line[i] = v & 0xff;
    }
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      out[o] = line[x * bpp]; out[o + 1] = line[x * bpp + 1]; out[o + 2] = line[x * bpp + 2];
      out[o + 3] = bpp === 4 ? line[x * bpp + 3] : 255;
    }
    prev = line;
  }
  return { width, height, rgba: out };
}

// ---- Colours ----------------------------------------------------------------------

const hex = (rgb) => "#" + rgb.toString(16).padStart(6, "0");

// xterm-256: 16 system colours (skipped: themes repaint them), the 6×6×6 cube, 24 greys.
const XTERM = [];
const LEVELS = [0, 95, 135, 175, 215, 255];
for (let r = 0; r < 6; r++) for (let g = 0; g < 6; g++) for (let b = 0; b < 6; b++) {
  XTERM.push({ n: 16 + r * 36 + g * 6 + b, rgb: [LEVELS[r], LEVELS[g], LEVELS[b]] });
}
for (let i = 0; i < 24; i++) XTERM.push({ n: 232 + i, rgb: [8 + i * 10, 8 + i * 10, 8 + i * 10] });

/** The nearest xterm-256 colour, by a weighted RGB distance (redmean). */
export function ansi256(rgb) {
  const r = rgb >> 16 & 0xff, g = rgb >> 8 & 0xff, b = rgb & 0xff;
  let best = 16, bestD = Infinity;
  for (const c of XTERM) {
    const rm = (r + c.rgb[0]) / 2;
    const dr = r - c.rgb[0], dg = g - c.rgb[1], db = b - c.rgb[2];
    const d = (2 + rm / 256) * dr * dr + 4 * dg * dg + (2 + (255 - rm) / 256) * db * db;
    if (d < bestD) { bestD = d; best = c.n; }
  }
  return best;
}

// ---- Sources ------------------------------------------------------------------------

function walkFrames() {
  const src = readFileSync(join(SPRITES, "CrabFrames.swift"), "utf8");
  return [...src.matchAll(/"([A-Za-z0-9+/=]{100,})"/g)].map((m) => decodePNG(Buffer.from(m[1], "base64")));
}

function sceneArt() {
  const src = readFileSync(join(SPRITES, "ClawdSceneArt.swift"), "utf8");
  const columns = Number(src.match(/static let columns = (\d+)/)[1]);
  const rows = Number(src.match(/static let rows = (\d+)/)[1]);
  const palBody = src.match(/static let palette: \[Character: UInt32\] = \[([\s\S]*?)\]/)[1];
  const palette = {};
  for (const m of palBody.matchAll(/"(.)": 0x([0-9a-fA-F]{6})/g)) palette[m[1]] = parseInt(m[2], 16);
  const scenes = {};
  const re = /case \.(\w+):\s*(?:\/\/[^\n]*\n\s*)*return Reel\(rhythm: \[([\d,\s]+)\],\s*poses: \[([\s\S]*?)\]\)/g;
  for (const m of src.matchAll(re)) {
    const rhythm = m[2].split(",").map((s) => Number(s.trim())).filter((n) => Number.isFinite(n));
    const poses = [...m[3].matchAll(/"""\n([\s\S]*?)\n\s*"""/g)].map((p) => p[1].split("\n").map((l) => l.trim()));
    scenes[m[1]] = { rhythm, poses };
  }
  return { columns, rows, palette, scenes };
}

// ---- Grids: one palette index per pixel, -1 for none --------------------------------

/** The nearest of `choices` (palette marks) to an RGB colour. */
function nearest(rgb, choices, palette) {
  const r = rgb >> 16 & 255, g = rgb >> 8 & 255, b = rgb & 255;
  let best = choices[0], bestD = Infinity;
  for (const mark of choices) {
    const c = palette[mark];
    const d = (r - (c >> 16 & 255)) ** 2 + (g - (c >> 8 & 255)) ** 2 + (b - (c & 255)) ** 2;
    if (d < bestD) { bestD = d; best = mark; }
  }
  return best;
}

/**
 * A walk frame at the scenes' scale: each art pixel is a `pixel` × `pixel` block of
 * the PNG. A block is drawn when most of it is opaque. The GIF is anti-aliased, so
 * each pixel is first snapped to the scenes' own body, shade and eye colours, and
 * the block takes the most common of them: the walk and the scenes are one crab.
 */
function downsample(img, pixel, columns, rows, palette, ox = 0, oy = 0) {
  const marks = ["o", "O", "#"];
  const grid = [];
  let score = 0;
  for (let y = 0; y < rows; y++) {
    const line = [];
    for (let x = 0; x < columns; x++) {
      const counts = new Map();
      let opaque = 0;
      for (let dy = 0; dy < pixel; dy++) for (let dx = 0; dx < pixel; dx++) {
        const px = x * pixel + dx + ox, py = y * pixel + dy + oy;
        if (px >= img.width || py >= img.height) continue;
        const o = (py * img.width + px) * 4;
        if (img.rgba[o + 3] < 128) continue;
        opaque += 1;
        const rgb = (img.rgba[o] << 16) | (img.rgba[o + 1] << 8) | img.rgba[o + 2];
        const mark = nearest(rgb, marks, palette);
        counts.set(mark, (counts.get(mark) || 0) + 1);
      }
      if (opaque * 2 <= pixel * pixel) { line.push(null); score += pixel * pixel - opaque; continue; }
      // An eye is a feature, not a texture: a third of a block in eye colour is an eye.
      const eye = counts.get("#") || 0;
      const [mark, n] = eye * 3 >= pixel * pixel ? ["#", eye]
        : [...counts.entries()].sort((a, b) => b[1] - a[1] || marks.indexOf(a[0]) - marks.indexOf(b[0]))[0];
      score += n;
      line.push(mark);
    }
    grid.push(line);
  }
  return { grid, score };
}

/**
 * The walk at the scenes' scale, on the block grid that fits it best: the GIF's
 * pixels need not start on a multiple of `pixel`, and a grid a pixel off splits
 * every eye in two. The phase with the crispest blocks over all frames wins.
 */
function walkGridsOf(walk, pixel, columns, rows, palette, colours) {
  let best = null;
  for (let oy = 0; oy < pixel; oy++) for (let ox = 0; ox < pixel; ox++) {
    const frames = walk.map((w) => downsample(w, pixel, columns, rows, palette, ox, oy));
    const score = frames.reduce((n, f) => n + f.score, 0);
    if (!best || score > best.score) best = { score, frames, ox, oy };
  }
  return best.frames.map((f) => f.grid.map((line) => line.map((m) => (m === null ? -1 : colours.index(palette[m])))));
}

function poseGrid(pose, columns, rows, palette, colours) {
  const grid = [];
  for (let y = 0; y < rows; y++) {
    const line = [];
    const text = Array.from(pose[y] || "");
    for (let x = 0; x < columns; x++) {
      const rgb = palette[text[x]];
      line.push(rgb === undefined ? -1 : colours.index(rgb));
    }
    grid.push(line);
  }
  return grid;
}

/** A grid moved up by `dy` pixels (the hop), its bottom filled with nothing. */
const lifted = (grid, dy) => [...grid.slice(dy), ...Array.from({ length: dy }, () => grid[0].map(() => -1))];

// ---- Half-blocks ------------------------------------------------------------------------

/**
 * Two pixel rows become one cell row. A cell with both halves drawn is `▀` in the top
 * colour over the bottom one; one half alone is `▀` or `▄` on the terminal's own
 * background; neither is a space. Runs of one look are merged: [text, fg, bg].
 */
export function halfBlocks(grid) {
  const out = [];
  for (let y = 0; y < grid.length; y += 2) {
    const top = grid[y], bottom = grid[y + 1] || top.map(() => -1);
    const runs = [];
    for (let x = 0; x < top.length; x++) {
      const t = top[x], b = bottom[x];
      let cell;
      if (t < 0 && b < 0) cell = [" ", -1, -1];
      else if (t >= 0 && b < 0) cell = ["▀", t, -1];
      else if (t < 0) cell = ["▄", b, -1];
      else if (t === b) cell = ["█", t, -1];
      else cell = ["▀", t, b];
      const last = runs[runs.length - 1];
      if (last && last[1] === cell[1] && last[2] === cell[2] && last[0].slice(-1) === cell[0]) last[0] += cell[0];
      else runs.push(cell);
    }
    // Trailing blanks draw nothing; the pane pads.
    while (runs.length && runs[runs.length - 1][1] < 0 && runs[runs.length - 1][2] < 0) runs.pop();
    out.push(runs);
  }
  return out;
}

const ansiRow = (runs, colours, mode) => runs.map(([t, f, b]) => {
  const c = (i, bg) => {
    if (i < 0) return "";
    const rgb = colours.list[i];
    if (mode === 256) return `\x1b[${bg ? 48 : 38};5;${ansi256(rgb)}m`;
    return `\x1b[${bg ? 48 : 38};2;${rgb >> 16 & 255};${rgb >> 8 & 255};${rgb & 255}m`;
  };
  return c(f, false) + c(b, true) + t + "\x1b[0m";
}).join("");

// ---- Build ----------------------------------------------------------------------------------

function build() {
  const list = [];
  const colours = {
    list,
    index(rgb) { let i = list.indexOf(rgb); if (i < 0) { list.push(rgb); i = list.length - 1; } return i; },
  };
  const art = sceneArt();
  const walk = walkFrames();
  if (walk.length === 0) throw new Error("no walk frames found");
  const pixel = Math.round(walk[0].height / art.rows);
  const columns = Math.max(art.columns, Math.ceil(Math.max(...walk.map((w) => w.width)) / pixel));

  const scenes = {};
  const walkGrids = walkGridsOf(walk, pixel, columns, art.rows, art.palette, colours);
  scenes.walk = { rhythm: walkGrids.map((_, i) => i), poses: walkGrids.map(halfBlocks) };
  // At rest: the walk's first frame, still (IconRenderer's resting mark).
  scenes.rest = { rhythm: [0], poses: [halfBlocks(walkGrids[0])] };
  // Done: MascotDriver.playHop, two small bounces, then rest. Here it loops slowly
  // while the turn is fresh, so a glance still catches it.
  const free = walkGrids[0].findIndex((row) => row.some((v) => v >= 0));
  const lift = Math.min(2, Math.max(0, free));
  scenes.done = {
    rhythm: [0, 0, 1, 2, 2, 1, 0, 0, 1, 2, 2, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    poses: [walkGrids[0], lifted(walkGrids[0], Math.min(1, lift)), lifted(walkGrids[0], lift)].map(halfBlocks),
  };
  for (const [name, reel] of Object.entries(art.scenes)) {
    scenes[name] = {
      rhythm: reel.rhythm,
      poses: reel.poses.map((p) => halfBlocks(poseGrid(p, columns, art.rows, art.palette, colours))),
    };
  }
  return { columns, rows: art.rows / 2, colours, scenes };
}

const { columns, rows, colours, scenes } = build();

const header = `// Generated by build/build-frames.mjs from AgentBar's Clawd sprites. Do not edit by hand:
// edit the art in AgentBar (Sprites/ClawdSceneArt.swift, Sprites/CrabFrames.swift) and rebuild.
// The art is AgentBar's own, by the same author, under this repo's MIT licence.
//
// A pose is ROWS rows of runs [text, fg, bg]: text is half-blocks (▀ ▄ █) or spaces,
// fg/bg index COLOURS (-1: the terminal's own background). A scene plays its poses in
// the order of its rhythm, FPS frames a second.
`;
const body = [
  header,
  `export const FPS = 12.5;`,
  `export const COLUMNS = ${columns};`,
  `export const ROWS = ${rows};`,
  `/** [truecolor hex, xterm-256 index] */`,
  `export const COLOURS = ${JSON.stringify(colours.list.map((rgb) => [hex(rgb), ansi256(rgb)]))};`,
  `export const SCENES = {`,
  ...Object.entries(scenes).map(([name, s]) =>
    `  ${name}: { rhythm: ${JSON.stringify(s.rhythm)}, poses: ${JSON.stringify(s.poses)} },`),
  `};`,
  ``,
].join("\n");
writeFileSync(join(MOD, "hooks/frames.js"), body);

for (const mode of [24, 256]) {
  const lines = [];
  for (const [name, s] of Object.entries(scenes)) {
    lines.push(name);
    for (const row of s.poses[s.rhythm[0]]) lines.push(ansiRow(row, colours, mode));
  }
  writeFileSync(join(HERE, mode === 24 ? "preview.ans" : "preview-256.ans"), lines.join("\n") + "\n");
}
const kb = (Buffer.byteLength(body) / 1024).toFixed(1);
console.log(`frames.js: ${Object.keys(scenes).length} scenes, ${colours.list.length} colours, ${columns}×${rows} cells, ${kb} KB`);
if (preview) process.stdout.write(readFileSync(join(HERE, "preview.ans"), "utf8"));
