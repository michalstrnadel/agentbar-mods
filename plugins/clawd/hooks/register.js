// clawd: Clawd the crab, AgentBar's mascot, in a pane beside the chat, acting out
// what the session is doing. Where the pane is not on screen, a one-line crab in the
// status line says the same.
//
// Observe only. Every hook calls `next(e)` once and returns its result untouched;
// the bookkeeping runs around it inside a try, and each registration's `.catch`
// hands back `next(e)`. It holds nothing, answers nothing and writes nothing to disk.
//
// Frames are pre-built terminal art (hooks/frames.js, from build/build-frames.mjs).
// A frame timer runs only while the pane is on screen and its scene moves; it stops
// when the pane is closed or hidden, and the next time the pane is drawn starts it.
//
// The host reads `on(...)` and `$.noun.method(...)` from this source to list what the
// module reaches (`claude plugin validate`); scripts/test.sh holds that to allow.json.

import { COLUMNS, SCENES } from "./frames.js";
import {
  animates, busiest, captionFor, colourMode, colourOf, freshSession, labelFor, oneLine, poseAt,
  rowSession, sceneFor,
} from "./clawd.js";

const PANE = "clawd";
const FAST_MS = 100;        // frame tick while the scene moves (the art plays at 12.5 fps)
const SLOW_MS = 1000;       // tick while it is still: only time-based cuts (sad → rest → asleep)
const HIDDEN_MS = 1500;     // a redraw asked for and not drawn this long: the pane is hidden
const POLL_MS = 2000;       // state.d, while showing every session
const MAX_ROWS = 64;        // state.d files read per poll

// ---- Module state (a reload starts it over; session.start fires again) -------------

const S = {
  options: {},
  mode: "256",            // colour mode
  root: null,             // AgentBar's state root, when watching every session
  own: freshSession(0),   // this session
  other: null,            // the busiest session in state.d, when watching every session
  sceneOf: { key: "", since: 0 }, // which scene is playing and since when
  timer: null,
  period: 0,
  pendingSince: 0,        // when a redraw was asked for that has not been drawn
  shown: false,           // the pane was drawn and not seen hidden since
  open: false,            // the pane is open (placed or waiting for room)
  statusText: undefined,  // what the status line holds now
  lastPoll: 0,
  polling: false,
  lastKey: "",            // what the pane shows now: scene, pose, who, caption
};

// ---- Pure helpers ------------------------------------------------------------------------

/** The session Clawd plays: this one, or the busiest of all of them. */
const playing = () => (S.options.watch === "all" && S.other ? S.other : S.own);

/** The scene at `now`, keeping its start time while it stays the same scene. */
function current(now) {
  const session = playing();
  const scene = sceneFor(session, now);
  const key = `${scene}|${session.who || ""}`;
  if (key !== S.sceneOf.key) S.sceneOf = { key, since: now };
  const still = S.options.animate === false;
  return {
    scene, session,
    pose: still ? (SCENES[scene] || SCENES.rest).rhythm[0] : poseAt(scene, now - S.sceneOf.since),
    moving: !still && animates(scene),
  };
}

/** The pane's rows: half-block runs as Text, each coloured for this terminal. */
export function crabRows(Text, scene, pose, mode) {
  const reel = SCENES[scene] || SCENES.rest;
  return reel.poses[pose].map((runs, y) => Text({
    key: `r${y}`,
    wrap: "clip",
    children: runs.length === 0 ? [" "] : runs.map(([text, fg, bg], i) => {
      const props = { key: `c${i}`, children: text };
      const color = colourOf(fg, mode), backgroundColor = colourOf(bg, mode);
      if (color) props.color = color;
      if (backgroundColor) props.backgroundColor = backgroundColor;
      return color || backgroundColor ? Text(props) : text;
    }),
  }));
}

// ---- Effects (each takes `$` by that name) -----------------------------------------------

async function resolveRoot($) {
  const custom = await $.env.get("AGENTBAR_HOME");
  if (typeof custom === "string" && custom.startsWith("/")) return custom.replace(/\/+$/, "") || "/";
  const home = await $.env.get("HOME");
  return typeof home === "string" && home.startsWith("/") ? home.replace(/\/+$/, "") + "/.agentbar" : null;
}

/** The busiest session in state.d, or null with no AgentBar, no rows, or none worth showing. */
async function poll($, now) {
  if (S.polling || !S.root) return;
  S.polling = true;
  try {
    const dir = `${S.root}/state.d`;
    let entries = [];
    try { entries = await $.fs.list(dir); } catch { entries = []; }
    const nowS = Math.floor(now / 1000);
    const found = [];
    let read = 0;
    for (const ent of Array.isArray(entries) ? entries : []) {
      if (read >= MAX_ROWS) break;
      if (!ent || ent.kind !== "file" || typeof ent.name !== "string" || !ent.name.endsWith(".json")) continue;
      read += 1;
      try { found.push(rowSession(JSON.parse(await $.fs.read(`${dir}/${ent.name}`)), nowS)); } catch { /* a bad row */ }
    }
    S.other = busiest(found);
  } finally {
    S.polling = false;
    S.lastPoll = now;
  }
}

function setStatus($, text) {
  if (text === S.statusText) return;
  S.statusText = text;
  $.ui.status(text);
}

/** The status line: the one-line crab where the pane is not on screen, as the option says. */
function refreshStatus($, now) {
  const where = S.options.status_line || "fallback";
  const wanted = where === "always" || (where === "fallback" && !S.shown);
  if (!wanted) { setStatus($, undefined); return; }
  const { scene, session } = current(now);
  setStatus($, oneLine(scene, captionFor(session, scene), S.options.watch === "all" ? session.who : ""));
}

function stopTimer() {
  if (S.timer) S.timer.cancel();
  S.timer = null;
  S.period = 0;
}

/** Ask for a redraw of the pane, and remember that it was asked. */
function redraw($, now) {
  if (!S.pendingSince) S.pendingSince = now;
  $.ui.invalidate("ui.render");
}

/** The frame timer: fast while the scene moves, slow while it is still, none while hidden. */
function schedule($, moving) {
  const watchingAll = S.options.watch === "all";
  const want = S.shown ? (moving ? FAST_MS : SLOW_MS) : (watchingAll && S.statusText ? POLL_MS : 0);
  if (want === S.period) return;
  stopTimer();
  if (!want) return;
  S.period = want;
  S.timer = $.clock.every(want, () => { tick($).catch(() => {}); });
}

async function tick($) {
  const now = await $.clock.now();
  if (S.shown && S.pendingSince && now - S.pendingSince > HIDDEN_MS) {
    // Asked to redraw and not drawn: hidden (another tab, too narrow, scrolled away).
    S.shown = false;
    S.pendingSince = 0;
  }
  if (S.shown && S.period === SLOW_MS) {
    // A still scene asks for no redraws, so ask the engine whether the pane is up.
    try {
      const pane = (await $.ui.panes()).find((p) => p && p.id === PANE);
      if (!pane || !pane.isShown) { S.shown = false; S.pendingSince = 0; }
    } catch { /* keep what we knew */ }
  }
  if (S.options.watch === "all" && now - S.lastPoll >= POLL_MS) await poll($, now);
  const before = S.lastKey;
  const cur = current(now);
  S.lastKey = `${cur.scene}|${cur.pose}|${cur.session.who || ""}|${captionFor(cur.session, cur.scene)}`;
  if (S.shown && S.lastKey !== before) redraw($, now);
  refreshStatus($, now);
  schedule($, cur.moving);
}

/** Something happened in the session: redraw now rather than at the next tick. */
async function changed($) {
  const now = await $.clock.now();
  if (S.shown) redraw($, now);
  refreshStatus($, now);
  schedule($, current(now).moving);
}

// ---- Session bookkeeping ---------------------------------------------------------------------

function setState(state, now, extra = {}) {
  const s = S.own;
  if (s.state !== state) s.since = now;
  s.state = state;
  Object.assign(s, extra);
  if (state !== "idle" && state !== "done" && state !== "error") s.lastBusy = now;
}

function onToolStart(e, now) {
  const command = typeof e.command === "string" ? e.command : "";
  if (e.tool === "AskUserQuestion") { setState("question", now, { tool: e.tool, label: "" }); return; }
  if (e.tool === "ExitPlanMode") { setState("permission", now, { tool: e.tool, label: "" }); return; }
  setState("tool", now, { tool: String(e.tool || ""), label: labelFor(e.tool, command) });
}

function onToolEnd(e, r, now) {
  const s = S.own;
  const failed = !!(r && (r.isError === true || typeof r.deny === "string"));
  if (failed) { s.fails = s.failAt && now - s.failAt < 5 * 60 * 1000 ? s.fails + 1 : 1; s.failAt = now; }
  else s.fails = 0;
  s.lastToolEnd = now;
  // Back to thinking, keeping the tool's label so its scene lingers.
  setState("thinking", now, {});
}

/** The pane is gone: no timer, and the status line takes over where it should. */
async function closed($) {
  S.open = false;
  S.shown = false;
  S.pendingSince = 0;
  stopTimer();
  await changed($);
}

// ---- Hooks -----------------------------------------------------------------------------------------

const passThrough = ($, e, next) => next(e);
const mainLoop = (e) => !(e && e.agentId);

async function openPane($) {
  const r = await $.ui.open({ id: PANE, title: "Clawd", rows: 8, columns: COLUMNS + 4 });
  S.open = true;
  return !!(r && r.isPlaced);
}

export function register(on, options = {}) {
  S.options = options || {};

  on("session.start", async ($, e, next) => {
    const r = await next(e);
    try {
      const now = await $.clock.now();
      S.own = freshSession(now);
      S.sceneOf = { key: "", since: now };
      S.mode = colourMode(S.options.colors, await $.env.get("COLORTERM"));
      S.root = S.options.watch === "all" ? await resolveRoot($) : null;
      await $.command.register({ name: "clawd", description: "Show or hide Clawd, acting out what this session is doing" });
      if (S.options.open_at_start === true) await openPane($);
      if (S.options.watch === "all") await poll($, now);
      refreshStatus($, now);
      schedule($, false);
    } catch { /* Clawd stays where he was */ }
    return r;
  }).catch(passThrough);

  on("command.run", { command: "clawd" }, async ($, e, next) => {
    try {
      if (S.open) {
        await $.ui.close({ id: PANE });
        await closed($);
        return { text: "Clawd is tucked away. /clawd brings him back." };
      }
      const placed = await openPane($);
      await changed($);
      return { text: placed ? "Clawd is in the pane." : "Clawd is waiting for room for his pane." };
    } catch {
      return next(e);
    }
  }).catch(passThrough);

  on("turn.start", async ($, e, next) => {
    const r = await next(e);
    try {
      if (mainLoop(e)) { setState("thinking", await $.clock.now(), { label: "", tool: "", lastToolEnd: 0 }); await changed($); }
    } catch { /* bookkeeping only */ }
    return r;
  }).catch(passThrough);

  on("tool.call", async ($, e, next) => {
    if (!mainLoop(e)) return next(e);
    try { onToolStart(e, await $.clock.now()); await changed($); } catch { /* bookkeeping only */ }
    const r = await next(e);
    try { onToolEnd(e, r, await $.clock.now()); await changed($); } catch { /* bookkeeping only */ }
    return r;
  }).catch(passThrough);

  on("session.state", async ($, e, next) => {
    const r = await next(e);
    try {
      const now = await $.clock.now();
      if (e.status === "waiting") {
        setState(e.waitingFor === "permission prompt" || e.waitingFor === "sandbox request" ? "permission" : "question", now);
        await changed($);
      } else if (e.status === "busy" && (S.own.state === "permission" || S.own.state === "question")) {
        setState(S.own.tool ? "tool" : "thinking", now);
        await changed($);
      }
    } catch { /* bookkeeping only */ }
    return r;
  }).catch(passThrough);

  on("session.compact", async ($, e, next) => {
    if (!mainLoop(e)) return next(e);
    let before = null;
    try { before = S.own.state; setState("compact", await $.clock.now()); await changed($); } catch { /* bookkeeping only */ }
    const r = await next(e);
    try {
      if (S.own.state === "compact") setState(before === "compact" || !before ? "idle" : before, await $.clock.now());
      await changed($);
    } catch { /* bookkeeping only */ }
    return r;
  }).catch(passThrough);

  on("turn.complete", async ($, e, next) => {
    const r = await next(e);
    try {
      if (mainLoop(e)) {
        const now = await $.clock.now();
        const reason = e && e.reason;
        setState(reason === "answer" ? "done" : reason === "aborted" ? "idle" : "error", now, { tool: "", label: "" });
        S.own.lastBusy = now;
        await changed($);
      }
    } catch { /* bookkeeping only */ }
    return r;
  }).catch(passThrough);

  // The person's close mark or key (a close of our own is handled where it is made).
  on("ui.close", async ($, e, next) => {
    const r = await next(e);
    try { if (e && e.id === PANE) await closed($); } catch { /* bookkeeping only */ }
    return r;
  }).catch(passThrough);

  on("session.end", async ($, e, next) => {
    try { stopTimer(); setStatus($, undefined); S.shown = false; } catch { /* bookkeeping only */ }
    return next(e);
  }).catch(passThrough);

  // Matched on the component alone (a pane of this plugin's) and the id checked here.
  on("ui.render", { component: "Pane" }, async ($, e, next) => {
    if (e.requestId !== PANE) return next(e);
    try {
      const { Box, Text } = $.ui.resolve(e);
      const now = await $.clock.now();
      const wasShown = S.shown;
      S.shown = true;
      S.open = true;
      S.pendingSince = 0;
      const cur = current(now);
      S.lastKey = `${cur.scene}|${cur.pose}|${cur.session.who || ""}|${captionFor(cur.session, cur.scene)}`;
      if (!wasShown) refreshStatus($, now);
      schedule($, cur.moving);
      const caption = captionFor(cur.session, cur.scene);
      const who = S.options.watch === "all" && cur.session.who ? cur.session.who : "";
      const lines = [
        Box({ key: "crab", flexDirection: "column", children: crabRows(Text, cur.scene, cur.pose, S.mode) }),
        Text({ key: "caption", dimColor: true, wrap: "truncate-end", children: caption }),
      ];
      if (who) lines.push(Text({ key: "who", wrap: "truncate-end", children: who }));
      return Box({ flexDirection: "column", alignItems: "center", children: lines });
    } catch {
      return next(e);
    }
  }).catch(passThrough);
}
