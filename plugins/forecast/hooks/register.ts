// forecast: one status line that says when the rate limit runs out at the pace
// you are going.
//
//   5h limit 64% · runs out ~16:40 at this pace
//   5h limit 64% · lasts past the 17:00 reset
//
// Source: Claude Code's own `rate_limits` (session.measure, $.session.usage) — no
// network, no Keychain, no login. Ported from AgentBar's UsagePace.swift (the fit),
// ClaudeLiveQuota.swift (which windows, and when a reading is too old or already
// reset) and CostBudget.swift (the optional budget).
//
// The pace is a least-squares line through the last 45 minutes of readings. Claude
// Code raises session.measure only when a window moves a whole point, so silence
// is data too: the fit adds "still at N% now" as a point, and a pace that stopped
// flattens out instead of freezing at its last slope. Readings are kept in
// `$.store`, shared by every session of this account on the machine, so the pace
// survives /clear and a restart, and two sessions burning the same window are both
// counted.
//
// What it never does: answer anything (every hook returns `next`'s result), notify,
// or stop a session over a budget. It shows a line; you decide.

import type { EngineInterface, Register } from 'claude-code'

// ---- The fit (UsagePace.swift) ----------------------------------------------

export const FIT_WINDOW_MS = 45 * 60_000
export const MIN_SPAN_MS = 10 * 60_000
export const MIN_POINTS = 4
export const KEEP_MS = 3 * 3600_000
/** Under 1 %/h is not a pace. */
const MIN_PER_HOUR = 1
/** Two resets this close are the same window. */
const SAME_RESET_S = 60
/** A reading older than this is shown with its time (ClaudeLiveQuota.maxAge). */
export const STALE_MS = 30 * 60_000
const MAX_SAMPLES = 400
const STORE_KEY = 'series'
const TICK_MS = 60_000

/** One reading: when (ms), percent used, and the window's reset (unix s, 0 unknown). */
export type Sample = [t: number, used: number, reset: number]
export type Series = Record<string, Sample[]>
export type Limit = { kind: string; used: number; reset: number }

export type Pace =
  | { kind: 'out'; at: number; perHour: number }   // runs out before it resets
  | { kind: 'lasts'; perHour: number }             // the line ends after the reset
  | { kind: 'reached' }                            // already at 100 %
  | null                                           // not enough to say

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n)

/** Claude Code's rate limits, cleaned: anyone downstream may have bent them. */
export function limitsOf(list: unknown): Limit[] {
  if (!Array.isArray(list)) return []
  const out: Limit[] = []
  for (const l of list) {
    if (!l || typeof l !== 'object') continue
    const { kind, percentUsed, resetsAt } = l as Record<string, unknown>
    if (typeof kind !== 'string' || !kind || !finite(percentUsed)) continue
    const ms = typeof resetsAt === 'string' ? Date.parse(resetsAt) : Number.NaN
    out.push({ kind, used: Math.max(0, percentUsed), reset: Number.isFinite(ms) ? Math.floor(ms / 1000) : 0 })
  }
  return out
}

const sameWindow = (a: number, b: number) => a === b || (a > 0 && b > 0 && Math.abs(a - b) <= SAME_RESET_S)

/**
 * The samples that belong to the window `reset` names, oldest first, from the
 * last time it went down on: a reset that moved, or a percentage that fell,
 * started the window over (UsagePace.record).
 */
export function windowOf(samples: readonly Sample[], reset: number): Sample[] {
  const mine = samples.filter(s => sameWindow(s[2], reset)).sort((a, b) => a[0] - b[0])
  let from = 0
  for (let i = 1; i < mine.length; i++) if (mine[i]![1] < mine[i - 1]![1] - 0.5) from = i
  return mine.slice(from)
}

/** Adds this reading to a kind's samples: kept when it moved, or five minutes on. */
export function record(series: Series, limits: readonly Limit[], now: number): Series {
  const out: Series = { ...series }
  for (const l of limits) {
    const s = [...(out[l.kind] ?? [])]
    const last = windowOf(s, l.reset).at(-1)
    if (!last || last[1] !== l.used || now - last[0] > 5 * 60_000) s.push([now, l.used, l.reset])
    out[l.kind] = prune(s, now)
  }
  return out
}

function prune(s: readonly Sample[], now: number): Sample[] {
  const kept = s.filter(x => Array.isArray(x) && finite(x[0]) && finite(x[1]) && finite(x[2]) && now - x[0] <= KEEP_MS && x[0] - now < 5 * 60_000)
  return kept.sort((a, b) => a[0] - b[0]).slice(-MAX_SAMPLES)
}

/** Two copies of the series, one: every sample once, oldest first. */
export function merge(a: unknown, b: unknown, now: number): Series {
  const out: Series = {}
  for (const src of [a, b]) {
    if (!src || typeof src !== 'object' || Array.isArray(src)) continue
    for (const [kind, list] of Object.entries(src as Record<string, unknown>)) {
      if (!Array.isArray(list)) continue
      out[kind] = [...(out[kind] ?? []), ...(list as Sample[])]
    }
  }
  for (const kind of Object.keys(out)) {
    const seen = new Set<string>()
    out[kind] = prune(out[kind]!, now).filter(x => {
      const k = `${x[0]}:${x[1]}:${x[2]}`
      return seen.has(k) ? false : (seen.add(k), true)
    })
  }
  return out
}

/**
 * When the window reaches 100 % at this pace. Least squares over the last
 * `FIT_WINDOW_MS`, with "still at `used` now" as the last point; too few points,
 * too short a span, or a flat line says nothing or "lasts".
 */
export function pace(samples: readonly Sample[], used: number, reset: number, now: number): Pace {
  if (used >= 100) return { kind: 'reached' }
  const pts = samples.filter(s => now - s[0] <= FIT_WINDOW_MS && s[0] <= now).map(s => [s[0], s[1]] as const)
  const last = pts.at(-1)
  if (!last || now - last[0] > 30_000 || last[1] !== used) pts.push([now, used])
  if (pts.length < MIN_POINTS || pts.at(-1)![0] - pts[0]![0] < MIN_SPAN_MS) return null
  const n = pts.length
  const mt = pts.reduce((a, p) => a + p[0], 0) / n
  const mu = pts.reduce((a, p) => a + p[1], 0) / n
  let num = 0
  let den = 0
  for (const [t, u] of pts) { num += (t - mt) * (u - mu); den += (t - mt) ** 2 }
  if (den <= 0) return null
  const perHour = (num / den) * 3600_000
  if (perHour < MIN_PER_HOUR) return reset > 0 ? { kind: 'lasts', perHour: Math.max(0, perHour) } : null
  const at = now + ((100 - used) / perHour) * 3600_000
  if (reset > 0) return at < reset * 1000 ? { kind: 'out', at, perHour } : { kind: 'lasts', perHour }
  // No reset known: only a window that ends within the working day is worth saying.
  return at - now < 12 * 3600_000 ? { kind: 'out', at, perHour } : null
}

// ---- Words ------------------------------------------------------------------

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

/** "16:40" today, "Thu 09:10" on another day, in the machine's own zone. */
export function when(ms: number, now: number): string {
  const d = new Date(ms)
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  return new Date(now).toDateString() === d.toDateString() ? hm : `${DAYS[d.getDay()]} ${hm}`
}

const NAMES: Record<string, string> = { five_hour: '5h limit', seven_day: 'week', spend_limit: 'spend limit' }
const pct = (n: number) => `${Math.round(n)}%`

/** One window's part of the line, or null for a window that has already reset. */
export function windowLine(l: Limit, p: Pace, now: number, primary: boolean): string | null {
  if (l.reset > 0 && l.reset * 1000 <= now) return null   // its percentage belongs to the last window
  const name = NAMES[l.kind] ?? l.kind.replace(/_/g, ' ')
  const resets = l.reset > 0 ? when(l.reset * 1000, now) : ''
  if (p && p.kind === 'reached') return `${name} reached${resets ? ` · resets ${resets}` : ''}`
  if (p && p.kind === 'out') return `${name} ${pct(l.used)} · runs out ~${when(p.at, now)} at this pace`
  if (!primary) return `${name} ${pct(l.used)}`
  if (p && p.kind === 'lasts') return `${name} ${pct(l.used)} · lasts past ${resets ? `the ${resets} reset` : 'reset'}`
  return `${name} ${pct(l.used)}${resets ? ` · resets ${resets}` : ''}`
}

/** A typed budget as dollars, or null: "5", "$5", "2.50", "2,50" (CostBudget.parse). */
export function parseBudget(raw: unknown): number | null {
  let v: number
  if (typeof raw === 'number') v = raw
  else if (typeof raw === 'string') {
    const t = raw.trim().replace(/\$/g, '').replace(/,/g, '.').trim()
    v = t === '' ? Number.NaN : Number(t)
  } else return null
  return Number.isFinite(v) && v > 0 && v < 1_000_000 ? v : null
}

export const money = (n: number) => (n === Math.round(n) && n >= 1 ? `$${n.toFixed(0)}` : `$${n.toFixed(2)}`)

export function costLine(usd: number | null, budget: number | null): string | null {
  if (usd === null) return null
  if (budget !== null && usd >= budget) return `${money(usd)} · over your ${money(budget)} budget`
  return `${money(usd)} this session`
}

/**
 * The whole line. The 5-hour window leads; the weekly one joins only when it
 * runs out before its reset or is three-quarters gone; a gateway's spend limit
 * always shows. Readings older than half an hour say when they are from.
 */
export function line(i: {
  limits: readonly Limit[]; series: Series; now: number; readAt: number
  usd: number | null; cost: string; budget: number | null
}): string | undefined {
  const parts: string[] = []
  const order = ['five_hour', 'seven_day', 'spend_limit']
  const rank = (k: string) => (order.includes(k) ? order.indexOf(k) : order.length)
  const sorted = [...i.limits].sort((a, b) => rank(a.kind) - rank(b.kind))
  let first = true
  for (const l of sorted) {
    const p = pace(windowOf(i.series[l.kind] ?? [], l.reset), l.used, l.reset, i.now)
    const primary = first
    if (!primary && l.kind === 'seven_day' && !(p && p.kind !== 'lasts') && l.used < 75) continue
    const part = windowLine(l, p, i.now, primary)
    if (part) { parts.push(part); first = false }
  }
  if (parts.length && i.now - i.readAt > STALE_MS) parts.push(`as of ${when(i.readAt, i.now)}`)
  const showCost = i.cost === 'always' || (i.cost !== 'never' && (parts.length === 0 || (i.budget !== null && i.usd !== null && i.usd >= i.budget)))
  const c = showCost ? costLine(i.usd, i.budget) : null
  if (c) parts.push(c)
  return parts.length ? parts.join(' · ') : undefined
}

// ---- Module state -------------------------------------------------------------

const S = {
  cost: 'auto',
  budget: null as number | null,
  limits: [] as Limit[],
  readAt: 0,
  usd: null as number | null,
  series: {} as Series,
  shown: undefined as string | undefined,
  tick: null as { cancel(): void } | null,
}

// ---- Effects --------------------------------------------------------------------

/** Reads the shared series and adds this reading, written back only if nobody wrote between. */
async function save($: EngineInterface, now: number, limits: readonly Limit[]) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const held = (await $.store.get(STORE_KEY, { isVersioned: true })) as { value: unknown; version: number }
    const merged = record(merge(held?.value, S.series, now), limits, now)
    S.series = merged
    const r = (await $.store.set(STORE_KEY, merged, { ifVersion: held?.version ?? 0 })) as { isSet?: boolean } | undefined
    if (!r || r.isSet !== false) return
  }
}

/** What other sessions recorded since: their readings count toward the pace. */
async function load($: EngineInterface, now: number) {
  const stored = await $.store.get(STORE_KEY)
  S.series = merge(stored, S.series, now)
}

function show($: EngineInterface, now: number) {
  const text = line({ limits: S.limits, series: S.series, now, readAt: S.readAt, usd: S.usd, cost: S.cost, budget: S.budget })
  if (text === S.shown) return
  S.shown = text
  $.ui.status(text)
}

async function take($: EngineInterface, rateLimits: unknown, cost: unknown, isMeasure: boolean) {
  const now = await $.clock.now()
  const limits = limitsOf(rateLimits)
  // An empty list from session.measure is news (the limits went away); at start an
  // empty one is only "not known yet", and a list of nothing readable is no news.
  if (limits.length || (isMeasure && Array.isArray(rateLimits) && rateLimits.length === 0)) {
    S.limits = limits
    S.readAt = now
  }
  if (cost && typeof cost === 'object' && finite((cost as { usd?: unknown }).usd) && (cost as { usd: number }).usd >= 0) {
    S.usd = Math.round((cost as { usd: number }).usd * 100) / 100
  }
  if (limits.length) {
    try { await save($, now, limits) } catch { S.series = record(S.series, limits, now) }
  }
  show($, now)
}

/**
 * Once a minute: read what other sessions stored, and count silence. Claude Code
 * measures only when a window moves a whole point, so a reading that still stands
 * is taken again every five minutes (UsagePace.record does the same on its poll),
 * and a pace that stopped flattens into "lasts" instead of freezing. Only while
 * this reading is the newest: a session that has gone quiet must not file its old
 * percentage after another session's newer one.
 */
async function onTick($: EngineInterface) {
  const now = await $.clock.now()
  try { await load($, now) } catch { /* this session's own readings still count */ }
  const standing = S.limits.filter(l => windowOf(S.series[l.kind] ?? [], l.reset).at(-1)?.[1] === l.used)
  if (standing.length) {
    const before = JSON.stringify(S.series)
    const after = record(S.series, standing, now)
    if (JSON.stringify(after) !== before) {
      S.series = after
      try { await save($, now, standing) } catch { /* kept in memory */ }
    }
  }
  show($, now)
}

async function onStart($: EngineInterface) {
  const now = await $.clock.now()
  try { await load($, now) } catch { /* nothing stored yet */ }
  const usage = await $.session.usage()
  await take($, usage?.rateLimits, usage?.cost, false)
  if (S.tick) S.tick.cancel()
  S.tick = $.clock.every(TICK_MS, () => { onTick($).catch(() => {}) })
}

export const register: Register = (on, options) => {
  S.cost = options?.cost === 'always' || options?.cost === 'never' ? options.cost : 'auto'
  S.budget = parseBudget(options?.budget)

  on('session.start', async ($, e, next) => {
    const r = await next(e)
    try { await onStart($) } catch { /* the next measurement brings them */ }
    return r
  }).catch(($, e, next) => next(e))

  on('session.measure', async ($, e, next) => {
    const r = await next(e)
    try { await take($, e.rateLimits, e.cost, true) } catch { /* display only */ }
    return r
  }).catch(($, e, next) => next(e))
}
