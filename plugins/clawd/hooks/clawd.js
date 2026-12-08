// What Clawd is seen doing, chosen from what the session reports and never made up.
// A port of AgentBar's ClawdScene.swift (scene per tool, lingering, sweat, sleep),
// MascotDriver's waits and finishes, and SessionSignals' failure streak.
// Pure: the clock is passed in, so every choice can be tested without a timer.

import { COLOURS, FPS, SCENES } from "./frames.js";

// ---- Timing (ClawdScene.swift, SessionSignals.swift) ------------------------------

/** After this long without a word, the last tool's scene gives way to thinking. */
export const LINGERING_MS = 6000;
/** How long nothing has to happen before Clawd falls asleep. */
export const SLEEPS_AFTER_MS = 10 * 60 * 1000;
/** How long the sad picture stays after a turn ends in an error. */
export const SAD_FOR_MS = 8000;
/** How long the finish hop plays before rest. */
export const DONE_FOR_MS = 2500;
/** Failed calls in a row that make Clawd sweat, and how long a streak counts. */
export const SWEATS_AT = 3;
export const SWEAT_FOR_MS = 5 * 60 * 1000;

// ---- Tools to scenes ------------------------------------------------------------------

/** Whether a shell command runs tests (AgentBar's isTestRun: a word test, tests or pytest). */
export const isTestRun = (command) =>
  typeof command === "string" &&
  command.toLowerCase().split(/[^\p{L}]+/u).some((w) => w === "test" || w === "tests" || w === "pytest");

// Claude Code's tool names, with AgentBar's labels (Scripts/hooks/claude/update.js).
const TOOL_LABELS = {
  Bash: "Running command", Edit: "Editing", Write: "Writing", MultiEdit: "Editing",
  NotebookEdit: "Editing", Read: "Reading", Grep: "Searching", Glob: "Searching",
  WebFetch: "Browsing web", WebSearch: "Searching web", Task: "Delegating", Agent: "Delegating",
  TodoWrite: "Planning", TaskCreate: "Planning", TaskUpdate: "Planning",
};

/** The label AgentBar's hook would write for this call. */
export const labelFor = (tool, command) =>
  tool === "Bash" && isTestRun(command) ? "Running tests" : TOOL_LABELS[tool] || "";

/** ClawdScene.scene(forTool:), keyed by those labels, so state.d rows read the same. */
export const sceneForLabel = (label) => {
  switch (label) {
    case "Editing": case "Writing": case "Noting": return "type";
    case "Reading": return "read";
    case "Searching": return "search";
    case "Running command": return "hammer";
    case "Running tests": return "test";
    case "Browsing web": case "Searching web": return "web";
    case "Delegating": return "delegate";
    case "Planning": return "think";
    default: return null;
  }
};

// ---- What the session is doing --------------------------------------------------------

/**
 * One session as Clawd reads it:
 *   state    idle | thinking | tool | permission | question | done | error | compact
 *   label    the tool label while `tool`, the last tool's while `thinking`
 *   since    when `state` began (ms)
 *   lastToolEnd  when the last tool call ended (ms), for lingering
 *   lastBusy when it last worked or waited (ms), for sleep
 *   fails, failAt  the failure streak
 */
export const freshSession = (now) => ({
  state: "idle", label: "", tool: "", since: now, lastToolEnd: 0, lastBusy: now, fails: 0, failAt: 0,
});

const WORKING = new Set(["thinking", "tool", "compact"]);
const WAITING = new Set(["permission", "question"]);

export const sweating = (s, now) => s.fails >= SWEATS_AT && now - s.failAt < SWEAT_FOR_MS;

/** The scene for a session at `now`: ClawdScene.scene(for:) plus MascotDriver's rest, sad and sleep. */
export const sceneFor = (s, now) => {
  switch (s.state) {
    case "compact": return "compact";
    case "permission": return "approve";
    case "question": return "ask";
    case "tool": {
      if (sweating(s, now)) return "sweat";
      return sceneForLabel(s.label) || "walk";
    }
    case "thinking": {
      if (sweating(s, now)) return "sweat";
      // Between two tool calls Claude is mostly going over what the last one gave
      // back, so that tool's scene holds for a while.
      const last = sceneForLabel(s.label);
      if (last && s.lastToolEnd && now - s.lastToolEnd < LINGERING_MS) return last;
      return "think";
    }
    case "error": return now - s.since < SAD_FOR_MS ? "sad" : restOrSleep(s, now);
    case "done": return now - s.since < DONE_FOR_MS ? "done" : restOrSleep(s, now);
    default: return restOrSleep(s, now);
  }
};

const restOrSleep = (s, now) => (now - s.lastBusy >= SLEEPS_AFTER_MS ? "sleep" : "rest");

/** A few words under the crab. */
export const captionFor = (s, scene) => {
  if (scene === "sleep") return "asleep";
  switch (s.state) {
    case "permission": return "waiting on you";
    case "question": return "has a question for you";
    case "compact": return "compacting";
    case "done": return "done";
    case "error": return "ended in an error";
    case "tool": {
      const words = (s.label || (s.tool ? `Using ${s.tool}` : "Working")).toLowerCase();
      return scene === "sweat" ? `${words} · ${s.fails} failed in a row` : words;
    }
    case "thinking": return scene === "sweat" ? `thinking · ${s.fails} failed in a row` : "thinking";
    default: return "idle";
  }
};

// ---- Frames ------------------------------------------------------------------------------

/** The pose index a scene shows `elapsed` ms after it began, looping its rhythm. */
export const poseAt = (scene, elapsed) => {
  const reel = SCENES[scene] || SCENES.rest;
  const i = Math.floor(Math.max(0, elapsed) * FPS / 1000) % reel.rhythm.length;
  return reel.rhythm[i];
};

/** Whether a scene moves at all: a still needs no frame timer. */
export const animates = (scene) => {
  const reel = SCENES[scene] || SCENES.rest;
  return new Set(reel.rhythm).size > 1;
};

/** A colour for Text: truecolor hex, or the nearest xterm-256 colour. */
export const colourOf = (index, mode) => {
  if (index < 0 || !COLOURS[index]) return undefined;
  return mode === "256" ? `ansi256(${COLOURS[index][1]})` : COLOURS[index][0];
};

/** COLORTERM says whether the terminal draws 24-bit colour; Terminal.app does not set it. */
export const colourMode = (setting, colorterm) => {
  if (setting === "truecolor" || setting === "256") return setting;
  return /^(truecolor|24bit)$/i.test(String(colorterm || "")) ? "truecolor" : "256";
};

// ---- The one-line crab, for a status line ----------------------------------------------------

const FACES = {
  approve: "(\\/)(°o°)(\\/)!", ask: "(\\/)(°o°)(\\/)?", sad: "(\\/)(;,,;)(\\/)", sleep: "(\\/)(-,,-)(\\/)z",
  sweat: "(\\/)(°,,°;)(\\/)", done: "\\(\\/)(^,,^)(\\/)/",
};
export const oneLine = (scene, caption, who = "") =>
  `${FACES[scene] || "(\\/)(°,,°)(\\/)"}  ${who ? `${who} · ` : ""}${caption}`;

// ---- Every session (AgentBar's state.d) --------------------------------------------------------

const AGENT_NAMES = {
  claude: "Claude", codex: "Codex", copilot: "Copilot", antigravity: "Antigravity",
  cursor: "Cursor", gemini: "Gemini", qwen: "Qwen", opencode: "OpenCode", devin: "Devin",
};
const ROW_STATES = new Set(["idle", "thinking", "tool", "permission", "question", "done", "error"]);
/** A waiting or working row older than this is a session that died without saying so. */
export const STALE_S = 600;
/** A finish or a failure older than this is not news. */
export const FRESH_S = 120;

const clean = (v, n) => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f-\u009f]/g, "").trim().slice(0, n) : "");

/** One state.d row as a session Clawd can draw, or null for one it cannot trust. */
export const rowSession = (row, nowS) => {
  if (!row || typeof row !== "object" || Array.isArray(row) || row.started === false) return null;
  const state = ROW_STATES.has(row.state) ? row.state : null;
  const ts = typeof row.ts === "number" && Number.isFinite(row.ts) ? row.ts : 0;
  if (!state || ts <= 0 || ts > nowS + 60) return null;
  const age = nowS - ts;
  if ((WORKING.has(state) || WAITING.has(state)) && age > STALE_S) return null;
  if ((state === "done" || state === "error") && age > FRESH_S) return null;
  if (state === "idle") return null;
  const agent = clean(row.agent, 32);
  const name = AGENT_NAMES[agent] || clean(row.agent_name, 24) || agent || "An agent";
  return {
    state, label: clean(row.label, 40), tool: "", since: ts * 1000, lastToolEnd: 0, lastBusy: ts * 1000,
    fails: 0, failAt: 0, who: [name, clean(row.project, 32)].filter(Boolean).join(" · "), ts,
  };
};

const RANK = { permission: 4, question: 4, tool: 3, thinking: 3, compact: 3, error: 2, done: 1 };

/** The busiest of several sessions: waiting on you, then working, then fresh news; newest first. */
export const busiest = (sessions) => sessions
  .filter(Boolean)
  .sort((a, b) => (RANK[b.state] || 0) - (RANK[a.state] || 0) || b.ts - a.ts)[0] || null;
