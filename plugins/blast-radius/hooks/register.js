// blast-radius: says where a tool call reaches, in a few coloured words, while
// Claude Code asks you about it. It never holds a call and never answers one.
//
// Two places, both drawn by Claude Code's own surfaces:
//   1. Above the permission prompt (`ui.render` on "Ask"): the chips, then the
//      prompt itself, untouched. This is the main one.
//   2. Under a tool call's row (`ui.render` on "ToolUse"), for a call that runs
//      without anyone being asked (an allow rule, acceptEdits, bypass, auto mode):
//      the same chips, so a reach that nobody was asked about is still seen.
//
// The one hook on the permission path, `tool.check`, only reads the verdict:
// it calls `next(e)` once and returns that result untouched, and its `.catch`
// hands back `next(e)` too (replay-safe once `next` was called). A bug in this
// file can lose a chip; it can never change, delay or answer a tool call.
//
// The host reads `on(...)` and `$.noun.method(...)` from this source to list what
// the module reaches (`claude plugin validate`), and scripts/test.sh holds that
// list to allow.json, so every `$` call is spelled literally here.

import { HIGH, MEDIUM, SHOWN, chipsFor, severityOf } from "./blast.js";

// ---- Module state (a reload starts it over) --------------------------------

const CAP = 500;          // tool_use_ids remembered, oldest dropped first

const S = {
  cwd: "",
  home: "",
  verdicts: new Map(),    // tool_use_id -> { decision, person }
  shownAtAsk: new Set(),  // tool_use_ids whose permission prompt carried the chips
};

const remember = (map, id, value) => {
  if (map instanceof Set) map.add(id); else map.set(id, value);
  if (map.size > CAP) map.delete(map.keys().next().value);
};

// ---- Pure helpers -------------------------------------------------------------

/** The theme colour for a severity: it follows the person's theme. */
export const tint = (severity) => (severity >= HIGH ? "error" : severity >= MEDIUM ? "warning" : "subtle");

/**
 * Whether the row of a call that was not put to a person gets chips: it ran on an
 * allow, or on an ask that someone other than the person settled (auto mode's
 * classifier, a host). A call refused before it ran reached nothing.
 */
export const marksRow = (verdict, isRunning, wasShown) => {
  if (!verdict || wasShown) return false;
  if (verdict.decision === "allow") return true;
  if (verdict.decision !== "ask") return false;
  // Put to a person: the prompt carries the chips. Only once the call settled
  // without that prompt ever drawing them (it never opened) does the row.
  return verdict.person ? !isRunning : true;
};

// ---- Drawing --------------------------------------------------------------------

function chipLine($, e, chips, lead) {
  const { Box, Text } = $.ui.resolve(e);
  const top = severityOf(chips);
  const parts = [Text({ key: "lead", color: tint(top), weight: "bold", children: lead })];
  chips.slice(0, SHOWN).forEach((c, i) => {
    if (i > 0) parts.push(Text({ key: `sep${i}`, dimColor: true, children: " · " }));
    parts.push(Text({ key: `chip${i}`, color: tint(c.severity), children: c.label }));
  });
  if (chips.length > SHOWN) {
    parts.push(Text({ key: "more", dimColor: true, children: ` +${chips.length - SHOWN} more` }));
  }
  return Box({ flexDirection: "row", children: [Text({ wrap: "truncate-end", children: parts })] });
}

async function chipsOf($, tool, input) {
  let cwd = S.cwd;
  try { cwd = String((await $.session.cwd()) || cwd); } catch { /* the cached one */ }
  // Claude Code hands the mod the whole command: nothing was cut, so no `cut off`.
  return chipsFor({ tool, input, cwd, home: S.home, maxCommandLength: Infinity });
}

// ---- Hooks ------------------------------------------------------------------------

const passThrough = ($, e, next) => next(e);

export function register(on, options = {}) {
  const markRows = options.mark_rows !== false;

  on("session.start", async ($, e, next) => {
    const r = await next(e);
    try {
      S.cwd = String((e && e.cwd) || "");
      const home = await $.env.get("HOME");
      S.home = typeof home === "string" && home.startsWith("/") ? home.replace(/\/+$/, "") : "";
    } catch { /* paths with ~ are then read against nothing */ }
    return r;
  }).catch(passThrough);

  // Observe only: the verdict decides whether a row is marked later.
  on("tool.check", async ($, e, next) => {
    const r = await next(e);
    try {
      const id = e && e.tool_use_id;
      if (markRows && id && r && typeof r.decision === "string") {
        remember(S.verdicts, id, { decision: r.decision, person: e.approver === "person" });
        if (r.decision !== "deny") $.ui.invalidate("ui.render");
      }
    } catch { /* bookkeeping only */ }
    return r;
  }).catch(passThrough);

  // Above the permission prompt: the chips, then the prompt as Claude Code drew it.
  on("ui.render", { component: "Ask" }, async ($, e, next) => {
    const below = await next(e);
    try {
      const chips = await chipsOf($, e.props.tool, e.props.input);
      if (!chips.length) return below;
      if (e.props.tool_use_id) remember(S.shownAtAsk, e.props.tool_use_id);
      const { Box } = $.ui.resolve(e);
      return Box({ flexDirection: "column", children: [chipLine($, e, chips, "Reaches  "), below] });
    } catch {
      return below;
    }
  }).catch(passThrough);

  // Under a call's row, for a call that ran without the prompt.
  on("ui.render", { component: "ToolUse" }, async ($, e, next) => {
    const row = await next(e);
    if (!markRows) return row;
    try {
      const p = e.props;
      if (!marksRow(S.verdicts.get(p.tool_use_id), p.isRunning, S.shownAtAsk.has(p.tool_use_id))) return row;
      const chips = await chipsOf($, p.tool, p.input);
      if (!chips.length) return row;
      const { Box } = $.ui.resolve(e);
      return Box({ flexDirection: "column", children: [row, chipLine($, e, chips, "  reached  ")] });
    } catch {
      return row;
    }
  }).catch(passThrough);
}
