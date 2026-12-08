// A made-up span, for pictures of the card: `/wrapped demo`. The README's GIF and
// anyone who wants to see the card before their own year has anything in it.
// Modelled on AgentBar's WrapDemo: every number comes from a fixed seed, so the
// same day always looks the same, and nothing here touches the disk, the store or
// the clock. It is never mixed with real sessions; the card says "SAMPLE" in its
// header so nobody mistakes it for theirs.
//
// The sessions are summaries in scan.js's shape:
//   { agent, id, project, spans: [[start, end], …], prompts: [t, …], edits: [[hash, t], …] }

import { DAY, dayStart, parts } from './stats.js'

/** mulberry32: a small, well-mixed generator. The same seed, the same day. */
const seeded = (seed) => {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6D2B79F5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const PROJECTS = {
  claude: ['api-server', 'web', 'api-server', 'web', 'docs'],
  codex: ['api-server', 'api-server', 'web'],
  gemini: ['docs', 'docs', 'web'],
  cursor: ['web'],
}

/**
 * Every made-up session inside `win` (stats.windowOf), ending at `win.end`.
 * `zone` pins the clock for tests; left out, the machine's is used.
 */
export function demoSessions(win, zone) {
  const out = []
  const first = dayStart(win.start + 3600, zone)
  const last = dayStart(win.end, zone)
  for (let day = first; day <= last; day = dayStart(day + DAY + 3600, zone)) {
    const n = Math.round(day / DAY)
    const rnd = seeded(Math.imul(n, 0x9E3779B1) ^ 0x2026)
    const between = (a, b) => a + (b - a) * rnd()
    const pick = (xs) => xs[Math.floor(rnd() * xs.length) % xs.length]
    const p = parts(day + 12 * 3600, zone)
    const weekend = p.wd === 0 || p.wd === 6
    // A year that picks up: agents on a few days a week in January, most days by autumn.
    const habit = 0.45 + 0.55 * Math.min(1, (p.m + p.d / 31) / 10)
    const r = rnd()
    // Most weekends off, and the odd weekday too. The first day and today always have
    // something, so the span is the whole span.
    if (day !== first && day !== last && ((weekend && r < 0.65) || r > habit)) continue
    const at = (h) => day + Math.round(h * 3600)

    const session = (agent, k, from, turns, len, gap) => {
      const project = pick(PROJECTS[agent])
      const spans = []
      const prompts = []
      const edits = []
      let t = at(from)
      for (let i = 0; i < turns; i++) {
        const a = t
        const b = a + Math.round(between(len[0], len[1]) * 60)
        spans.push([a, b])
        prompts.push(a)
        const touched = 1 + Math.floor(rnd() * 3)
        for (let j = 0; j < touched; j++) edits.push([`${project}#${Math.floor(rnd() * 60)}`, b])
        t = b + Math.round(between(gap[0], gap[1]) * 60)
      }
      out.push({ agent, id: `demo-${agent}-${n}-${k}`, project, spans, prompts, edits })
    }

    // Claude: the long morning and the afternoon block.
    const claudeSessions = 2 + Math.floor(rnd() * 3)
    for (let k = 0; k < claudeSessions; k++) {
      session('claude', k, 9 + k * 2.4 + between(0, 0.8), 2 + Math.floor(rnd() * 3), [6, 22], [2, 12])
    }
    // Codex: the backend, alongside Claude.
    if (rnd() < 0.9) {
      const codexSessions = 1 + Math.floor(rnd() * 3)
      for (let k = 0; k < codexSessions; k++) {
        session('codex', k, 9.5 + k * 2.8 + between(0, 1), 2 + Math.floor(rnd() * 3), [5, 20], [3, 15])
      }
    }
    // Gemini: the docs, three days a week or so.
    if (rnd() < 0.55) session('gemini', 0, 13.5 + between(0, 2), 1 + Math.floor(rnd() * 4), [5, 16], [3, 10])
    // Cursor: tried once in a while, never enough to rank.
    if (n % 41 === 0) session('cursor', 0, 16, 1, [5, 12], [5, 5])
  }
  return out
}
