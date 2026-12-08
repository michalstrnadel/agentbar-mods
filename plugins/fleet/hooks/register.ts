// fleet: one line above the prompt while another session needs you.
//
// A session needs you when it waits on you (`permission`, `question`, or a call
// a Claude Code mod holds before it runs) or when it finished in the last two
// minutes (`done`, `error`). Never this session. Any agent: the rows come from
// the AgentBar file protocol, `<root>/state.d/*.json`
// (https://github.com/michalstrnadel/AgentBar/blob/main/docs/protocol.md).
//
// Works alone: each fleet instance keeps a small heartbeat of its own session in
// `<root>/fleet.d/<session>.json` (written atomically, removed at session end),
// so two Claude Code sessions that both run fleet see each other with no
// AgentBar installed. A heartbeat older than 60 s is a dead session's. A session
// that also has a state.d row is counted once, from the row.
//
// What it never does: approve, deny or answer anything. Every hook hands back
// what `next` returned, untouched; the bookkeeping runs after, inside a try.
// The one thing a click does is open `agentbar://focus?session=<id>`, and only
// where the AgentBar app is installed and the row is one the app knows.
//
// Every call on `$` is spelled literally inside a top-level function whose
// parameter is `$`, so `claude plugin validate` lists what this module reaches,
// and scripts/test.sh holds that list to allow.json.

import type { Register } from 'claude-code'

export const VERSION = '0.1.0'

// ---- Limits -----------------------------------------------------------------

const POLL_MS = 2000
const BEAT_MS = 15000 // heartbeat refresh while nothing changes
export const BEAT_DEAD_S = 60 // a heartbeat older than this is a dead session's
export const RECENT_S = 120 // "finished" counts this long
export const DAY_S = 86400 // protocol: a row older than this is pruned
// A waiting row with no pid has no liveness handle; the AgentBar mod's band
// stops counting it after ten minutes, and so does this.
export const WAIT_NO_PID_S = 600
const ALIVE_MS = 10000 // how long a `ps` answer is trusted
const APP_CHECK_MS = 60000
const MAX_ROWS = 64 // files read per folder per poll

// ---- Agents (AgentBar's Agents.swift: names and brand colours) ---------------

type Brand = { name: string; color: string | null }
const AGENTS: Record<string, Brand> = {
  claude: { name: 'Claude', color: '#D97757' },
  codex: { name: 'Codex', color: '#10A37F' },
  copilot: { name: 'Copilot', color: '#8250DF' },
  antigravity: { name: 'Antigravity', color: '#4285F4' },
  cursor: { name: 'Cursor', color: null }, // monochrome brand: the terminal's own ink
  gemini: { name: 'Gemini', color: '#1A80FD' },
  qwen: { name: 'Qwen', color: '#615CED' },
  opencode: { name: 'OpenCode', color: null },
  devin: { name: 'Devin', color: '#2B80FF' },
}

// Session.priority: what surfaces first.
export const PRIORITY: Record<string, number> = { permission: 4, held: 4, question: 3, error: 1, done: 0 }
const WORDS: Record<string, string> = {
  permission: 'needs approval',
  held: 'is holding a command for you',
  question: 'has a question',
  error: 'failed',
  done: 'finished',
}
const MARK_COLOR: Record<string, string> = {
  permission: 'yellow', held: 'yellow', question: 'yellow', error: 'red', done: 'green',
}
// AgentBar's "Try an approval" (DemoApproval): a request on screen that nothing waits on.
const DEMO_ID = 'agentbar-demo'
const WAITING = new Set(['permission', 'question'])
const FINISHED = new Set(['done', 'error'])
const WORKING = new Set(['thinking', 'tool'])

// ---- Pure helpers -------------------------------------------------------------

export const safeId = (s: unknown) => String(s ?? '').replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 64)

export const stateRoot = (agentbarHome: unknown, home: unknown): string | null => {
  const v = typeof agentbarHome === 'string' ? agentbarHome : ''
  if (v.startsWith('/')) return v.replace(/\/+$/, '') || '/'
  if (typeof home !== 'string' || !home.startsWith('/')) return null
  return home.replace(/\/+$/, '') + '/.agentbar'
}

/** Session.plausibleTime: a Unix time a row may carry, or 0. */
export const plausibleTime = (v: unknown): number =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 && v < 32_503_680_000 ? v : 0

/** Session.displayName: control characters out, trimmed, at most 24 characters. */
export const displayName = (raw: unknown): string => {
  if (typeof raw !== 'string') return ''
  return [...raw.replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim()].slice(0, 24).join('').trim()
}

const titleCased = (id: string) =>
  id.split(/[-_]/).filter(Boolean).map(w => w.slice(0, 1).toUpperCase() + w.slice(1)).join(' ')

/** Agent.hue: FNV-1a over the id, a hue from it at 45 % saturation, 72 % brightness. */
export const hue = (id: string): string => {
  let h = 2166136261
  for (const b of new TextEncoder().encode(id)) h = Math.imul(h ^ b, 16777619) >>> 0
  const H = (h % 360) / 60, S = 0.45, V = 0.72
  const C = V * S, X = C * (1 - Math.abs((H % 2) - 1)), m = V - C
  const [r, g, b] = H < 1 ? [C, X, 0] : H < 2 ? [X, C, 0] : H < 3 ? [0, C, X]
    : H < 4 ? [0, X, C] : H < 5 ? [X, 0, C] : [C, 0, X]
  const hex = (n: number) => Math.round((n + m) * 255).toString(16).padStart(2, '0')
  return `#${hex(r)}${hex(g)}${hex(b)}`
}

/** Agent.byID: a known agent, or a generic one named by the row. */
export const agentOf = (id: unknown, name: unknown): Brand => {
  const agent = typeof id === 'string' && id ? id : 'claude'
  const known = AGENTS[agent]
  if (known) return known
  const shown = displayName(name) || titleCased(agent) || agent
  return { name: shown.slice(0, 24), color: hue(agent) }
}

const cleanProject = (p: unknown) =>
  typeof p === 'string' ? [...p.replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim()].slice(0, 40).join('') : ''

export type Need = {
  id: string
  kind: string // permission | question | held | error | done
  name: string
  color: string | null
  project: string
  at: number // when it started waiting, or finished
  pid: number
  jumpable: boolean // a state.d row: the app can focus it
}

/**
 * What one row needs from the person, or null. `row` is a parsed state.d row or a
 * fleet.d heartbeat (`beat`); `heldSince` is the `mods.d` hold of a Claude Code
 * session, when there is one. Pure: liveness by pid is checked afterwards.
 */
export const needOf = (
  id: string, row: any, now: number, opts: { beat?: boolean; heldSince?: number } = {},
): Need | null => {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null
  if (row.started === false || id === DEMO_ID) return null
  const ts = plausibleTime(row.ts)
  if (ts > 0 && now - ts > DAY_S) return null // protocol: pruned at 24 h
  if (opts.beat && (ts === 0 || now - ts > BEAT_DEAD_S)) return null
  const pid = typeof row.pid === 'number' && Number.isInteger(row.pid) && row.pid > 0 && row.pid < 2 ** 31
    ? row.pid : 0
  const cloud = row.entrypoint === 'cloud'
  let kind = typeof row.state === 'string' ? row.state : ''
  let at = opts.beat ? plausibleTime(row.since) || ts : ts
  if (WAITING.has(kind)) {
    if (!opts.beat && pid === 0 && ts > 0 && now - ts > WAIT_NO_PID_S) return null
  } else if (FINISHED.has(kind)) {
    if (at === 0 || now - at > RECENT_S || at > now + 60) return null
  } else if (WORKING.has(kind) && row.agent === 'claude' && opts.heldSince) {
    // SessionStore.isHeld: held, and the row has not moved since.
    if (ts > opts.heldSince) return null
    kind = 'held'
    at = opts.heldSince
  } else {
    return null
  }
  const brand = agentOf(row.agent, row.agent_name)
  return {
    id, kind, name: brand.name, color: brand.color, project: cleanProject(row.project),
    at, pid: cloud ? 0 : pid, jumpable: !opts.beat,
  }
}

/** Highest priority first; among waits the longest first, among finishes the newest. */
export const ordered = (needs: Need[]): Need[] =>
  [...needs].sort((a, b) => {
    const p = (PRIORITY[b.kind] ?? 0) - (PRIORITY[a.kind] ?? 0)
    if (p) return p
    const t = (PRIORITY[a.kind] ?? 0) >= 3 ? a.at - b.at : b.at - a.at
    return t || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  })

/** The band's words: "Codex · api-server needs approval · +2 more". */
export const lineOf = (needs: Need[]): string => {
  const first = needs[0]
  if (!first) return ''
  let text = first.name
  if (first.project) text += ` · ${first.project}`
  text += ` ${WORDS[first.kind] ?? first.kind}`
  if (needs.length > 1) text += ` · +${needs.length - 1} more`
  return text
}

/** `ps -o pid= -p …`'s answer: the pids it found, or null when it could not say. */
export const alivePids = (r: any): Set<number> | null => {
  if (!r || (r.exitCode !== 0 && r.exitCode !== 1)) return null
  const out = new Set<number>()
  for (const w of String(r.stdout ?? '').split(/\s+/)) if (/^\d+$/.test(w)) out.add(Number(w))
  return out
}

// ---- Module state (a reload starts it over; session.start fires again) --------

const S = {
  root: null as string | null,
  home: '',
  sessionId: null as string | null,
  cwd: '',
  band: true,
  finished: true,
  hasApp: false,
  appCheckedAt: -Infinity,
  // This session, as its heartbeat says it.
  turn: false,
  rest: 'idle' as string, // idle | done | error, between turns
  asks: new Set<string>(),
  questions: new Set<string>(),
  inflight: new Set<string>(),
  beatState: '',
  since: 0,
  beatAt: 0,
  beating: false,
  beatDirty: false,
  // Others.
  needs: [] as Need[],
  key: '',
  alive: new Map<number, { ok: boolean; at: number }>(),
  pollTimer: null as null | { cancel: () => void },
  polling: false,
}

export const stateNow = () => {
  if (S.asks.size) return 'permission'
  if (S.questions.size) return 'question'
  if (S.turn) return S.inflight.size ? 'tool' : 'thinking'
  return S.rest
}

const basename = (p: string) => p.replace(/\/+$/, '').split('/').pop() || ''

// ---- Effects (each takes `$` by that name) ------------------------------------

async function nowMs($: any): Promise<number> {
  return await $.clock.now()
}

async function resolveRoot($: any) {
  const custom = await $.env.get('AGENTBAR_HOME')
  const home = await $.env.get('HOME')
  S.home = typeof home === 'string' ? home : ''
  return stateRoot(custom, home)
}

async function ensureSession($: any) {
  if (!S.root) S.root = await resolveRoot($)
  if (!S.sessionId) {
    try { S.sessionId = safeId(await $.session.id()) || null } catch { S.sessionId = null }
  }
  if (!S.cwd) {
    try { S.cwd = String((await $.session.cwd()) || '') } catch { S.cwd = '' }
  }
}

async function exists($: any, path: string) {
  try { return !!(await $.fs.exists(path)) } catch { return false }
}

async function checkApp($: any, now: number) {
  if (now - S.appCheckedAt < APP_CHECK_MS) return
  S.appCheckedAt = now
  const home = S.home.startsWith('/') ? S.home.replace(/\/+$/, '') : ''
  S.hasApp = (await exists($, '/usr/bin/open')) && (
    (await exists($, '/Applications/AgentBar.app')) ||
    (!!home && (await exists($, `${home}/Applications/AgentBar.app`))))
}

async function readJSON($: any, path: string) {
  try { return JSON.parse(await $.fs.read(path)) } catch { return undefined }
}

async function listJSON($: any, dir: string): Promise<string[]> {
  let entries: any[] = []
  try { entries = await $.fs.list(dir) } catch { return [] }
  return entries
    .filter(e => e && e.kind === 'file' && typeof e.name === 'string' && e.name.endsWith('.json'))
    .map(e => e.name.slice(0, -5))
    .filter(id => id && id === safeId(id))
    .sort()
    .slice(0, MAX_ROWS)
}

// ---- Heartbeat ---------------------------------------------------------------

async function writeBeat($: any) {
  if (!S.root || !S.sessionId) return
  const now = Math.floor((await nowMs($)) / 1000)
  const body = JSON.stringify({
    v: 1, agent: 'claude', session_id: S.sessionId, state: S.beatState || stateNow(),
    since: S.since || now, ts: now, project: basename(S.cwd), cwd: S.cwd, mod: `fleet ${VERSION}`,
  })
  const path = `${S.root}/fleet.d/${S.sessionId}.json`
  const tmp = `${S.root}/fleet.d/.${S.sessionId}.tmp`
  await $.fs.write(tmp, body)
  await $.fs.rename(tmp, path)
  S.beatAt = now
}

async function beat($: any) {
  if (S.beating) { S.beatDirty = true; return }
  S.beating = true
  try {
    do {
      S.beatDirty = false
      await ensureSession($)
      await writeBeat($)
    } while (S.beatDirty)
  } finally {
    S.beating = false
  }
}

/** The state may have moved: stamp when, and write at once if it did. */
async function moved($: any) {
  const state = stateNow()
  if (state === S.beatState) return
  S.beatState = state
  S.since = Math.floor((await nowMs($)) / 1000)
  await beat($)
}

async function removeBeat($: any, id: string | null) {
  if (!S.root || !id) return
  try { await $.fs.remove(`${S.root}/fleet.d/${id}.json`) } catch { /* already gone */ }
}

// ---- Others ------------------------------------------------------------------

async function checkAlive($: any, pids: number[], now: number) {
  const ask = pids.filter(p => { const a = S.alive.get(p); return !a || now - a.at > ALIVE_MS })
  if (ask.length) {
    let found: Set<number> | null = null
    try {
      found = alivePids(await $.process.run(['/bin/ps', '-o', 'pid=', '-p', ask.join(',')], { timeoutMs: 3000 }))
    } catch { found = null }
    // When ps cannot say (no ps, a refusal), nobody is declared dead.
    for (const p of ask) S.alive.set(p, { ok: found ? found.has(p) : true, at: now })
  }
  if (S.alive.size > 256) {
    for (const [p, a] of S.alive) if (now - a.at > ALIVE_MS) S.alive.delete(p)
  }
}

async function collect($: any): Promise<Need[]> {
  const root = S.root
  if (!root) return []
  const nowMsV = await nowMs($)
  const now = Math.floor(nowMsV / 1000)
  const needs: Need[] = []
  const rowIds = await listJSON($, `${root}/state.d`)
  const seen = new Set(rowIds)
  for (const id of rowIds) {
    if (id === S.sessionId) continue
    const row = await readJSON($, `${root}/state.d/${id}.json`)
    if (!row || typeof row !== 'object') continue
    let heldSince = 0
    if (row.agent === 'claude' && WORKING.has(row.state)) {
      const side = await readJSON($, `${root}/mods.d/${id}.json`)
      heldSince = side && side.held ? plausibleTime(side.held.since) : 0
    }
    const need = needOf(id, row, now, { heldSince })
    if (need) needs.push(need)
  }
  for (const id of await listJSON($, `${root}/fleet.d`)) {
    if (id === S.sessionId || seen.has(id)) continue // counted once, from its row
    const need = needOf(id, await readJSON($, `${root}/fleet.d/${id}.json`), now, { beat: true })
    if (need) needs.push(need)
  }
  const pids = [...new Set(needs.map(n => n.pid).filter(p => p > 0))]
  if (pids.length) await checkAlive($, pids, nowMsV)
  return ordered(needs.filter(n =>
    (n.pid === 0 || S.alive.get(n.pid)?.ok !== false) && (S.finished || (PRIORITY[n.kind] ?? 0) >= 3)))
}

async function tick($: any) {
  if (S.polling) return
  S.polling = true
  try {
    await ensureSession($)
    const now = await nowMs($)
    if (S.sessionId && Math.floor(now / 1000) - S.beatAt >= BEAT_MS / 1000) await beat($)
    if (!S.band) return
    await checkApp($, now)
    const needs = await collect($)
    const key = needs.length ? needs.map(n => `${n.id}:${n.kind}`).join('|') + `|${S.hasApp}` : ''
    S.needs = needs
    if (key !== S.key) {
      S.key = key
      $.ui.invalidate('ui.render')
    }
  } finally {
    S.polling = false
  }
}

function startPolling($: any) {
  if (S.pollTimer) return
  S.pollTimer = $.clock.every(POLL_MS, () => { tick($).catch(() => {}) })
}

function stopPolling() {
  if (S.pollTimer) S.pollTimer.cancel()
  S.pollTimer = null
}

function jump($: any, id: string) {
  return $.process.run(['/usr/bin/open', `agentbar://focus?session=${encodeURIComponent(id)}`], { timeoutMs: 5000 })
}

function drawBand($: any, e: any) {
  const { Box, Text, Button } = $.ui.resolve(e)
  const first = S.needs[0]!
  const parts: any[] = [
    Text({ key: 'mark', color: MARK_COLOR[first.kind] ?? 'yellow', children: '● ' }),
    Text({ key: 'who', bold: true, ...(first.color ? { color: first.color } : {}), children: first.name }),
  ]
  if (first.project) parts.push(Text({ key: 'project', children: ` · ${first.project}` }))
  parts.push(Text({ key: 'what', children: ` ${WORDS[first.kind] ?? first.kind}` }))
  if (S.needs.length > 1) parts.push(Text({ key: 'more', dimColor: true, children: ` · +${S.needs.length - 1} more` }))
  const row: any[] = [Text({ key: 'line', wrap: 'truncate-end', children: parts })]
  // Jump only where the app is there to answer the link, and knows the row.
  if (S.hasApp && first.jumpable) {
    row.push(Button({
      key: 'fleet-jump', label: 'Jump', hotkey: 'j', plain: true,
      onPress: () => { jump($, first.id).catch(() => {}) },
    }))
  }
  return Box({ key: 'fleet', flexDirection: 'row', gap: 2, children: row })
}

// ---- Hooks -------------------------------------------------------------------

async function onStart($: any, e: any) {
  // A reload fires session.start again for the same session; anything else is new.
  let sid: string | null = null
  try { sid = safeId(await $.session.id()) || null } catch { sid = null }
  if (sid !== S.sessionId) {
    S.turn = false; S.rest = 'idle'; S.asks.clear(); S.questions.clear(); S.inflight.clear()
    S.beatState = ''
  }
  S.root = await resolveRoot($)
  S.sessionId = sid
  S.cwd = String((e && e.cwd) || '')
  if (!S.cwd) { try { S.cwd = String((await $.session.cwd()) || '') } catch { S.cwd = '' } }
  S.appCheckedAt = -Infinity
  await moved($)
  if (!S.beatState) await beat($)
  startPolling($)
  await tick($)
}

async function onEnd($: any, e: any) {
  const id = safeId(e && e.sessionId) || S.sessionId
  await removeBeat($, id)
  if (S.sessionId && S.sessionId !== id) await removeBeat($, S.sessionId)
  // /clear carries on under a new id with no session.start: the next tick
  // resolves it afresh. Anything else ends the session.
  S.sessionId = null
  S.turn = false; S.rest = 'idle'; S.asks.clear(); S.questions.clear(); S.inflight.clear()
  S.beatState = ''; S.beatAt = 0
  if (!e || e.reason !== 'clear') {
    stopPolling()
    S.needs = []
    S.key = ''
  }
}

export const register: Register = (on, options: any) => {
  S.band = !(options && options.band === false)
  S.finished = !(options && options.finished === false)

  on('session.start', async ($, e, next) => {
    const r = await next(e)
    try { await onStart($, e) } catch { /* bookkeeping only */ }
    return r
  }).catch(($, e, next) => next(e))

  on('prompt.submit', async ($, e, next) => {
    const r = await next(e)
    try { S.turn = true; S.asks.clear(); S.questions.clear(); await moved($) } catch { /* bookkeeping only */ }
    return r
  }).catch(($, e, next) => next(e))

  on('tool.call', async ($, e, next) => {
    const id = String((e as any).tool_use_id || '')
    try {
      if (id) {
        S.inflight.add(id)
        if ((e as any).tool === 'AskUserQuestion') S.questions.add(id)
        await moved($)
      }
    } catch { /* bookkeeping only */ }
    const r = await next(e)
    try {
      if (id) {
        S.inflight.delete(id); S.asks.delete(id); S.questions.delete(id)
        await moved($)
      }
    } catch { /* bookkeeping only */ }
    return r
  }).catch(($, e, next) => next(e))

  // The permission prompt itself, on the terminal: drawn as the engine draws it,
  // and noted, so the heartbeat says this session waits on the person.
  on('ui.render', { component: 'Ask' }, async ($, e, next) => {
    const r = await next(e)
    try {
      const id = String((e as any).props?.tool_use_id || '')
      if (id && S.inflight.has(id) && !S.asks.has(id)) { S.asks.add(id); await moved($) }
    } catch { /* bookkeeping only */ }
    return r
  }).catch(($, e, next) => next(e))

  on('turn.complete', async ($, e, next) => {
    const r = await next(e)
    try {
      if (!(e as any).agentId) {
        const reason = (e as any).reason
        S.turn = false
        S.asks.clear(); S.questions.clear(); S.inflight.clear()
        // An interrupted turn is the person's own doing: not news to anyone.
        S.rest = reason === 'error' ? 'error' : reason === 'aborted' ? 'idle' : 'done'
        await moved($)
      }
    } catch { /* bookkeeping only */ }
    return r
  }).catch(($, e, next) => next(e))

  on('session.end', async ($, e, next) => {
    try { await onEnd($, e) } catch { /* bookkeeping only */ }
    return next(e)
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (!S.band || S.needs.length === 0 || (e as any).props?.hasSurvey) return next(e)
    try { return drawBand($, e) } catch { return next(e) }
  }).catch(($, e, next) => next(e))
}
