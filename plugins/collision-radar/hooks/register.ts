// collision-radar: a band while another live session works on top of this one.
//
// Two strengths, ported from AgentBar's Collision Radar (Collisions.swift, Flyby.swift):
//
// - File: another session edited a file this session edited, the two edits within
//   10 minutes of each other and the later one under 15 minutes old. Paths are
//   compared after realpath, case folded.
// - Tree: another session is at work in the same git working tree. A tree is the
//   nearest folder above a path with a `.git` entry, a file or a folder, so each
//   linked worktree is a tree of its own and agents in separate worktrees never
//   overlap. A session that reports its edits counts in the trees its edits of
//   the last 10 minutes landed in. One that reports none counts in its `cwd`'s
//   tree while it is working.
//
// Any agent: other sessions come from the AgentBar file protocol,
// `<root>/state.d/*.json`, with the `edits` ring the hooks keep
// (https://github.com/michalstrnadel/AgentBar/blob/main/docs/protocol.md).
// Works alone: each instance keeps a heartbeat of its own session, with its edits
// ring, in `<root>/radar.d/<session>.json` (written atomically, removed at the end;
// older than 60 s is dead), so two Claude Code sessions that both run this see
// each other with no AgentBar installed. A session with a state.d row is counted
// once, from the row.
//
// Observe only. Nothing is paused, held, asked or answered: every hook hands back
// what `next` returned, untouched. Every call on `$` is spelled literally inside a
// top-level function whose parameter is `$`, so `claude plugin validate` lists
// what this module reaches, and scripts/test.sh holds that list to allow.json.

import type { Register } from 'claude-code'

export const VERSION = '0.1.0'

// ---- Limits (Flyby / Collisions / docs/protocol.md) -------------------------

export const WINDOW = 10 * 60 // Flyby.window: two edits this close are one collision
export const FRESH = 15 * 60 // Flyby.fresh: the later edit is this recent
const RING = 20 // protocol: the `edits` ring holds at most 20, newest last
const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']) // WorkSpans.editTools
// Agents whose rows say what they edit. In the app Codex is one too, through its
// rollout; this mod reads no rollout, so a Codex row without a ring counts by its
// cwd's tree while it works, as the protocol says of an agent with no edit source.
export const EDIT_REPORTERS = new Set(['claude'])
const DEMO_ID = 'agentbar-demo' // DemoApproval: never a live session
const POLL_MS = 2000
const BEAT_MS = 15000
export const BEAT_DEAD_S = 60
export const DAY_S = 86400
const ALIVE_MS = 10000
const RESOLVE_MS = 60000 // Collisions.Resolver: forget each minute
const RESOLVE_CAP = 4000
const APP_CHECK_MS = 60000
const MAX_ROWS = 64

const AGENTS: Record<string, string> = {
  claude: 'Claude', codex: 'Codex', copilot: 'Copilot', antigravity: 'Antigravity',
  cursor: 'Cursor', gemini: 'Gemini', qwen: 'Qwen', opencode: 'OpenCode', devin: 'Devin',
}

// ---- Types ------------------------------------------------------------------

export type Edit = { ts: number; path: string }
export type Live = {
  id: string
  agent: string
  agentName: string
  state: string
  project: string
  cwd: string
  edits: Edit[]
  jumpable: boolean
}
export type Other = { id: string; who: string; project: string; at: number; jumpable: boolean }
export type Mark = { kind: 'file' | 'tree'; path: string; others: Other[] }
export type Paths = { canonical: (p: string) => string; toplevel: (dir: string) => string | null }

// ---- Pure helpers -------------------------------------------------------------

export const safeId = (s: unknown) => String(s ?? '').replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 64)

export const stateRoot = (agentbarHome: unknown, home: unknown): string | null => {
  const v = typeof agentbarHome === 'string' ? agentbarHome : ''
  if (v.startsWith('/')) return v.replace(/\/+$/, '') || '/'
  if (typeof home !== 'string' || !home.startsWith('/')) return null
  return home.replace(/\/+$/, '') + '/.agentbar'
}

export const plausibleTime = (v: unknown): number =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 && v < 32_503_680_000 ? v : 0

export const displayName = (raw: unknown): string => {
  if (typeof raw !== 'string') return ''
  return [...raw.replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim()].slice(0, 24).join('').trim()
}

const titleCased = (id: string) =>
  id.split(/[-_]/).filter(Boolean).map(w => w.slice(0, 1).toUpperCase() + w.slice(1)).join(' ')

export const agentName = (id: string, name: string) =>
  AGENTS[id] ?? ((name || titleCased(id) || id).slice(0, 24))

const CONTROL = /[\u0000-\u001f\u007f-\u009f]/

/** NSString.standardizingPath, lexically: `.` and `..` folded, `//` and a trailing slash dropped. */
export const standardized = (path: string): string => {
  if (!path.startsWith('/')) return path
  const out: string[] = []
  for (const part of path.split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') out.pop()
    else out.push(part)
  }
  let p = '/' + out.join('/')
  // macOS's /var, /tmp and /etc are /private/…: standardizingPath drops the prefix.
  if (/^\/private\/(var|tmp|etc)(\/|$)/.test(p)) p = p.slice('/private'.length)
  return p
}

/** Flyby.normalised: the same file however each writer spelled it. */
export const normalised = (path: string) => standardized(path).toLowerCase()

export const dirname = (p: string) => {
  const i = p.lastIndexOf('/')
  return i <= 0 ? '/' : p.slice(0, i)
}
const basename = (p: string) => p.replace(/\/+$/, '').split('/').pop() || ''

/** Session.edits: absolute paths of a sane length with a plausible time, the newest 20. */
export const editsOf = (raw: unknown): Edit[] => {
  if (!Array.isArray(raw)) return []
  const out: Edit[] = []
  for (const r of raw.slice(-RING)) {
    if (!r || typeof r !== 'object') continue
    const path = (r as any).path
    if (typeof path !== 'string' || !path.startsWith('/') || path.length > 1024 || CONTROL.test(path)) continue
    const ts = plausibleTime((r as any).ts)
    if (ts > 0) out.push({ ts, path })
  }
  return out
}

/** One parsed state.d row or radar.d heartbeat, if it is a live session; null if not. */
export const liveOf = (id: string, row: any, now: number, beat = false): (Live & { pid: number }) | null => {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null
  if (row.started === false || row.entrypoint === 'cloud' || id === DEMO_ID) return null
  const ts = plausibleTime(row.ts)
  if (ts > 0 && now - ts > DAY_S) return null
  if (beat && (ts === 0 || now - ts > BEAT_DEAD_S)) return null
  const agent = typeof row.agent === 'string' && row.agent ? row.agent : 'claude'
  const pid = typeof row.pid === 'number' && Number.isInteger(row.pid) && row.pid > 0 && row.pid < 2 ** 31 ? row.pid : 0
  const str = (v: unknown, n: number) => typeof v === 'string' ? [...v.replace(CONTROL, '')].slice(0, n).join('') : ''
  return {
    id, agent, agentName: displayName(row.agent_name), state: str(row.state, 16),
    project: str(row.project, 40).trim(), cwd: typeof row.cwd === 'string' && row.cwd.length <= 1024 ? row.cwd : '',
    edits: editsOf(row.edits), jumpable: !beat, pid: beat ? 0 : pid,
  }
}

const reportsEdits = (s: Live) => s.edits.length > 0 || EDIT_REPORTERS.has(s.agent)
const isWorking = (state: string) => state === 'thinking' || state === 'tool'

type EditEvent = { ts: number; path: string; session: string }
type Crossing = { path: string; first: EditEvent; second: EditEvent }

/** Flyby.pairs: every pair of edits to one file by two sessions within `window`, the closest. */
export const pairs = (events: EditEvent[], window = WINDOW): Crossing[] => {
  const byPath = new Map<string, EditEvent[]>()
  for (const e of events) {
    if (!e.path || !e.session) continue
    const k = normalised(e.path)
    const list = byPath.get(k) ?? []
    list.push(e)
    byPath.set(k, list)
  }
  const best = new Map<string, Crossing>()
  for (const [path, list] of byPath) {
    const sorted = [...list].sort((a, b) => a.ts - b.ts || (a.session < b.session ? -1 : a.session > b.session ? 1 : 0))
    for (let i = 0; i < sorted.length; i++) {
      const a = sorted[i]!
      for (let j = i + 1; j < sorted.length; j++) {
        const b = sorted[j]!
        if (b.ts - a.ts > window) break
        if (b.session === a.session) continue
        const key = path + '\u0000' + [a.session, b.session].sort().join('\u0000')
        const c = { path: a.path, first: a, second: b }
        const old = best.get(key)
        if (old && old.second.ts - old.first.ts <= b.ts - a.ts) continue
        best.set(key, c)
      }
    }
  }
  return [...best.values()].sort((x, y) => x.second.ts - y.second.ts || (x.path < y.path ? -1 : x.path > y.path ? 1 : 0))
}

const byNewest = (a: Other, b: Other) => b.at - a.at || (b.id < a.id ? -1 : b.id > a.id ? 1 : 0)

/**
 * Collisions.detect over the live sessions it is given: every session's strongest
 * collision, by id. Pure; `paths` answers realpath and the git toplevel.
 */
export const detect = (live: Live[], now: number, paths: Paths): Map<string, Mark> => {
  const out = new Map<string, Mark>()
  if (live.length < 2) return out
  const byId = new Map<string, Live>()
  for (const s of live) if (!byId.has(s.id)) byId.set(s.id, s)

  const edits = new Map<string, Edit[]>()
  for (const s of live) {
    edits.set(s.id, s.edits.filter(e => now - e.ts <= FRESH + WINDOW && e.ts <= now + 60)
      .map(e => ({ ts: e.ts, path: paths.canonical(e.path) })))
  }

  const other = (id: string, me: Live, at: number): Other | null => {
    const them = byId.get(id)
    if (!them) return null
    const name = agentName(them.agent, them.agentName)
    const same = them.agent === me.agent && them.agentName === me.agentName
    return { id, who: same ? `another ${name}` : name, project: them.project, at, jumpable: them.jumpable }
  }

  // Files: the crossings, the later edit still fresh.
  const files = new Map<string, Map<string, Map<string, number>>>() // me → path → other → its ts
  const events: EditEvent[] = live.flatMap(s => (edits.get(s.id) ?? []).map(e => ({ ...e, session: s.id })))
  for (const c of pairs(events)) {
    if (now - c.second.ts > FRESH) continue
    const key = normalised(c.path)
    for (const [mine, theirs] of [[c.first, c.second], [c.second, c.first]] as const) {
      const byPath = files.get(mine.session) ?? new Map()
      const others = byPath.get(key) ?? new Map()
      others.set(theirs.session, Math.max(others.get(theirs.session) ?? 0, theirs.ts))
      byPath.set(key, others)
      files.set(mine.session, byPath)
    }
  }
  const asSpelled = new Map<string, string>()
  for (const e of [...events].sort((a, b) => a.ts - b.ts)) asSpelled.set(normalised(e.path), e.path)

  for (const [id, byPath] of files) {
    const me = byId.get(id)
    if (!me) continue
    let best: Mark | null = null
    for (const [key, others] of byPath) {
      const list = [...others].map(([oid, at]) => other(oid, me, at)).filter((o): o is Other => !!o).sort(byNewest)
      if (!list.length) continue
      const mark: Mark = { kind: 'file', path: asSpelled.get(key) ?? key, others: list }
      // The freshest file wins; on a tie, the path first in order.
      if (!best || list[0]!.at > best.others[0]!.at || (list[0]!.at === best.others[0]!.at && mark.path < best.path)) best = mark
    }
    if (best) out.set(id, best)
  }

  // Trees: who is at work in which checkout, and since when.
  const trees = new Map<string, Map<string, number>>() // toplevel → session → latest activity
  const spelled = new Map<string, string>()
  for (const s of live) {
    const mine = new Map<string, number>()
    for (const e of edits.get(s.id) ?? []) {
      if (now - e.ts > WINDOW) continue
      const top = paths.toplevel(dirname(e.path))
      if (top) mine.set(top, Math.max(mine.get(top) ?? 0, e.ts))
    }
    if (!reportsEdits(s) && isWorking(s.state) && s.cwd) {
      const top = paths.toplevel(paths.canonical(s.cwd))
      if (top) mine.set(top, now)
    }
    for (const [top, at] of mine) {
      const key = normalised(top)
      spelled.set(key, top)
      const members = trees.get(key) ?? new Map()
      members.set(s.id, Math.max(members.get(s.id) ?? 0, at))
      trees.set(key, members)
    }
  }
  for (const [key, members] of trees) {
    if (members.size < 2) continue
    for (const id of members.keys()) {
      const old = out.get(id)
      if (old && old.kind === 'file') continue // a file collision outranks any tree
      const me = byId.get(id)
      if (!me) continue
      const list = [...members].filter(([oid]) => oid !== id).map(([oid, at]) => other(oid, me, at))
        .filter((o): o is Other => !!o).sort(byNewest)
      if (!list.length) continue
      // A session in two shared trees keeps the busier, then the newer.
      if (old && (old.others.length > list.length ||
        (old.others.length === list.length && old.others[0]!.at >= list[0]!.at))) continue
      out.set(id, { kind: 'tree', path: spelled.get(key) ?? key, others: list })
    }
  }
  return out
}

/** Where the band names a file: under this session's folder relative, else from ~. */
export const shownPath = (path: string, cwd: string, home: string) => {
  const c = cwd.replace(/\/+$/, '')
  if (c && path.toLowerCase().startsWith(c.toLowerCase() + '/')) return path.slice(c.length + 1)
  const h = home.replace(/\/+$/, '')
  if (h && path.startsWith(h + '/')) return '~' + path.slice(h.length)
  return path
}

const capital = (s: string) => s.slice(0, 1).toUpperCase() + s.slice(1)

/** The band's words, without the marker. */
export const lineOf = (mark: Mark, cwd: string, home: string, branch: string | null) => {
  const first = mark.others[0]!
  const more = mark.others.length > 1 ? ` · +${mark.others.length - 1} more` : ''
  if (mark.kind === 'file') {
    const where = first.project ? ` · ${first.project}` : ''
    return { main: `${capital(first.who)} is editing ${shownPath(mark.path, cwd, home)} too${where}`, more }
  }
  return { main: `${capital(first.who)} works in this tree${branch ? ` (${branch})` : ''}`, more }
}

/** The branch a `.git/HEAD` names, or a detached HEAD's short sha. */
export const branchOf = (head: string): string | null => {
  const line = head.trim()
  if (!line) return null
  if (line.startsWith('ref: refs/heads/')) return line.slice('ref: refs/heads/'.length).slice(0, 60)
  if (line.startsWith('ref: ')) return null
  return line.slice(0, 7)
}

export const alivePids = (r: any): Set<number> | null => {
  if (!r || (r.exitCode !== 0 && r.exitCode !== 1)) return null
  const out = new Set<number>()
  for (const w of String(r.stdout ?? '').split(/\s+/)) if (/^\d+$/.test(w)) out.add(Number(w))
  return out
}

// ---- Module state -------------------------------------------------------------

const S = {
  root: null as string | null,
  home: '',
  sessionId: null as string | null,
  cwd: '',
  canonCwd: '',
  enabled: true,
  trees: true,
  hasApp: false,
  appCheckedAt: -Infinity,
  edits: new Map<string, number>(), // this session's ring: path → ts, newest last
  beatAt: 0,
  beating: false,
  beatDirty: false,
  mark: null as Mark | null,
  branch: null as string | null,
  key: '',
  alive: new Map<number, { ok: boolean; at: number }>(),
  canon: new Map<string, string>(),
  tops: new Map<string, string>(), // "" = none
  heads: new Map<string, string>(), // toplevel → branch ("" = none)
  resolvedSince: 0,
  pollTimer: null as null | { cancel: () => void },
  polling: false,
}

export const ownEdits = (): Edit[] => [...S.edits].map(([path, ts]) => ({ path, ts }))

const remember = (path: string, ts: number) => {
  S.edits.delete(path)
  S.edits.set(path, ts)
  while (S.edits.size > RING) S.edits.delete(S.edits.keys().next().value as string)
}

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

async function readText($: any, path: string): Promise<string | undefined> {
  try { return String(await $.fs.read(path)) } catch { return undefined }
}

async function readJSON($: any, path: string) {
  const t = await readText($, path)
  if (t === undefined) return undefined
  try { return JSON.parse(t) } catch { return undefined }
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

async function checkApp($: any, now: number) {
  if (now - S.appCheckedAt < APP_CHECK_MS) return
  S.appCheckedAt = now
  const home = S.home.startsWith('/') ? S.home.replace(/\/+$/, '') : ''
  S.hasApp = (await exists($, '/usr/bin/open')) && (
    (await exists($, '/Applications/AgentBar.app')) ||
    (!!home && (await exists($, `${home}/Applications/AgentBar.app`))))
}

// ---- Paths: realpath and the git toplevel, cached a minute --------------------

function expire(now: number) {
  if (now - S.resolvedSince > RESOLVE_MS || S.canon.size + S.tops.size > RESOLVE_CAP) {
    S.canon.clear(); S.tops.clear(); S.heads.clear(); S.resolvedSince = now
  }
}

/** realpath(3) of the path, or of its nearest existing ancestor with the rest put back. */
async function canonical($: any, path: string): Promise<string> {
  const hit = S.canon.get(path)
  if (hit !== undefined) return hit
  const std = standardized(path)
  let out = std
  if (std.startsWith('/')) {
    let real: string | undefined
    try { real = (await $.fs.stat(std, { resolve: true })).realPath } catch { real = undefined }
    if (typeof real === 'string' && real.startsWith('/')) out = real
    else {
      const parent = dirname(std)
      if (parent !== std && std !== '/') {
        const up = await canonical($, parent)
        out = (up === '/' ? '' : up) + '/' + basename(std)
      }
    }
  }
  S.canon.set(path, out)
  return out
}

/** The nearest ancestor of `dir` (itself included) with a `.git` entry, or null. */
async function toplevel($: any, dir: string): Promise<string | null> {
  const walked: string[] = []
  let d = dir
  let found: string | null = null
  while (d.startsWith('/')) {
    const hit = S.tops.get(d)
    if (hit !== undefined) { found = hit || null; break }
    walked.push(d)
    if (await exists($, d === '/' ? '/.git' : `${d}/.git`)) { found = d; break }
    const up = dirname(d)
    if (up === d) break
    d = up
  }
  for (const w of walked) S.tops.set(w, found ?? '')
  return found
}

/** Session.gitBranch: `.git/HEAD`, through a worktree's `gitdir:` file. */
async function branch($: any, top: string): Promise<string | null> {
  const hit = S.heads.get(top)
  if (hit !== undefined) return hit || null
  let gitPath = `${top}/.git`
  let out: string | null = null
  let kind = ''
  try { kind = (await $.fs.stat(gitPath)).kind } catch { kind = '' }
  if (kind === 'file') {
    const text = await readText($, gitPath)
    const m = text ? /^gitdir:\s*(.+)$/m.exec(text) : null
    const dir = m ? m[1]!.trim() : ''
    gitPath = dir ? (dir.startsWith('/') ? dir : `${top}/${dir}`) : ''
  }
  if (gitPath) {
    const head = await readText($, `${gitPath}/HEAD`)
    out = head ? branchOf(head) : null
  }
  S.heads.set(top, out ?? '')
  return out
}

/** Every answer `detect` will ask for, resolved ahead so it can stay pure. */
async function prime($: any, live: Live[], now: number) {
  for (const s of live) {
    for (const e of s.edits) {
      if (now - e.ts > FRESH + WINDOW || e.ts > now + 60) continue
      const c = await canonical($, e.path)
      if (now - e.ts <= WINDOW) await toplevel($, dirname(c))
    }
    if (!reportsEdits(s) && isWorking(s.state) && s.cwd) await toplevel($, await canonical($, s.cwd))
  }
}

const pathsNow = (): Paths => ({
  canonical: p => S.canon.get(p) ?? standardized(p),
  toplevel: d => { const t = S.tops.get(d); return t ? t : null },
})

// ---- Heartbeat -----------------------------------------------------------------

async function writeBeat($: any) {
  if (!S.root || !S.sessionId) return
  const now = Math.floor((await nowMs($)) / 1000)
  const body = JSON.stringify({
    v: 1, agent: 'claude', session_id: S.sessionId, ts: now,
    project: basename(S.cwd), cwd: S.cwd, edits: ownEdits(), mod: `collision-radar ${VERSION}`,
  })
  const tmp = `${S.root}/radar.d/.${S.sessionId}.tmp`
  await $.fs.write(tmp, body)
  await $.fs.rename(tmp, `${S.root}/radar.d/${S.sessionId}.json`)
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

async function removeBeat($: any, id: string | null) {
  if (!S.root || !id) return
  try { await $.fs.remove(`${S.root}/radar.d/${id}.json`) } catch { /* already gone */ }
}

// ---- Detection ------------------------------------------------------------------

async function checkAlive($: any, pids: number[], now: number) {
  const ask = pids.filter(p => { const a = S.alive.get(p); return !a || now - a.at > ALIVE_MS })
  if (ask.length) {
    let found: Set<number> | null = null
    try {
      found = alivePids(await $.process.run(['/bin/ps', '-o', 'pid=', '-p', ask.join(',')], { timeoutMs: 3000 }))
    } catch { found = null }
    for (const p of ask) S.alive.set(p, { ok: found ? found.has(p) : true, at: now })
  }
  if (S.alive.size > 256) for (const [p, a] of S.alive) if (now - a.at > ALIVE_MS) S.alive.delete(p)
}

/** This session and every other live one, rows first, heartbeats for the rest. */
async function sessions($: any, nowMsV: number): Promise<Live[]> {
  const root = S.root!
  const now = Math.floor(nowMsV / 1000)
  const me: Live = {
    id: S.sessionId!, agent: 'claude', agentName: '', state: '',
    project: basename(S.cwd), cwd: S.cwd, edits: ownEdits(), jumpable: false,
  }
  const others: (Live & { pid: number })[] = []
  const rowIds = await listJSON($, `${root}/state.d`)
  for (const id of rowIds) {
    const row = await readJSON($, `${root}/state.d/${id}.json`)
    if (id === me.id) {
      // The hook's ring for this session, if AgentBar keeps one, joins our own.
      for (const e of editsOf(row?.edits)) {
        if (!me.edits.some(m => m.path === e.path && m.ts >= e.ts)) me.edits.push(e)
      }
      continue
    }
    const s = liveOf(id, row, now)
    if (s) others.push(s)
  }
  const seen = new Set(rowIds)
  for (const id of await listJSON($, `${root}/radar.d`)) {
    if (id === me.id || seen.has(id)) continue
    const s = liveOf(id, await readJSON($, `${root}/radar.d/${id}.json`), now, true)
    if (s) others.push(s)
  }
  const pids = [...new Set(others.map(o => o.pid).filter(p => p > 0))]
  if (pids.length) await checkAlive($, pids, nowMsV)
  return [me, ...others.filter(o => o.pid === 0 || S.alive.get(o.pid)?.ok !== false)]
}

async function tick($: any) {
  if (S.polling) return
  S.polling = true
  try {
    await ensureSession($)
    const nowMsV = await nowMs($)
    const now = Math.floor(nowMsV / 1000)
    if (S.sessionId && now - S.beatAt >= BEAT_MS / 1000) await beat($)
    let mark: Mark | null = null
    // With no edit of its own in the last 25 minutes this session is in no
    // collision at all (Collisions.detect), so nobody else is read.
    const recent = ownEdits().some(e => now - e.ts <= FRESH + WINDOW)
    if (S.enabled && S.root && S.sessionId && recent) {
      expire(nowMsV)
      const live = await sessions($, nowMsV)
      await prime($, live, now)
      mark = detect(live, now, pathsNow()).get(S.sessionId) ?? null
      if (mark && mark.kind === 'tree' && !S.trees) mark = null
    }
    S.branch = mark && mark.kind === 'tree' ? await branch($, mark.path) : null
    if (mark) await checkApp($, nowMsV)
    S.mark = mark
    const key = mark ? `${mark.kind}|${mark.path}|${mark.others.map(o => `${o.id}:${o.who}:${o.project}`).join(',')}|${S.branch}|${S.hasApp}` : ''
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
  const mark = S.mark!
  const first = mark.others[0]!
  const words = lineOf(mark, S.canonCwd || S.cwd, S.home, S.branch)
  const file = mark.kind === 'file'
  const parts: any[] = [
    // CollisionMarker: a filled square for a file, an outline for a shared tree.
    Text({ key: 'mark', color: file ? 'yellow' : undefined, dimColor: !file, children: file ? '■ ' : '□ ' }),
    Text({ key: 'what', dimColor: !file, children: words.main }),
  ]
  if (words.more) parts.push(Text({ key: 'more', dimColor: true, children: words.more }))
  const row: any[] = [Text({ key: 'line', wrap: 'truncate-end', children: parts })]
  if (S.hasApp && first.jumpable) {
    row.push(Button({
      key: 'radar-jump', label: 'Jump', plain: true, dimColor: !file,
      onPress: () => { jump($, first.id).catch(() => {}) },
    }))
  }
  return Box({ key: 'collision-radar', flexDirection: 'row', gap: 2, children: row })
}

// ---- Hooks ------------------------------------------------------------------------

async function onStart($: any, e: any) {
  let sid: string | null = null
  try { sid = safeId(await $.session.id()) || null } catch { sid = null }
  if (sid !== S.sessionId) { S.edits.clear(); S.mark = null; S.key = '' }
  S.root = await resolveRoot($)
  S.sessionId = sid
  S.cwd = String((e && e.cwd) || '')
  if (!S.cwd) { try { S.cwd = String((await $.session.cwd()) || '') } catch { S.cwd = '' } }
  S.canonCwd = S.cwd.startsWith('/') ? await canonical($, S.cwd) : S.cwd
  S.appCheckedAt = -Infinity
  await beat($)
  startPolling($)
}

async function onEdit($: any, e: any, r: any) {
  if (!EDIT_TOOLS.has(String(e.tool))) return
  if (!r || typeof r.deny === 'string' || r.isError === true) return
  const path = [e.file_path, e.notebook_path].find(p => typeof p === 'string' && p)
  if (typeof path !== 'string' || !path.startsWith('/') || path.length > 1024 || CONTROL.test(path)) return
  remember(path, Math.floor((await nowMs($)) / 1000))
  await beat($)
}

async function onEnd($: any, e: any) {
  const id = safeId(e && e.sessionId) || S.sessionId
  await removeBeat($, id)
  if (S.sessionId && S.sessionId !== id) await removeBeat($, S.sessionId)
  // /clear carries on under a new id: a new conversation, its own ring.
  S.sessionId = null
  S.edits.clear(); S.beatAt = 0
  S.mark = null
  if (!e || e.reason !== 'clear') { stopPolling(); S.key = '' }
}

export const register: Register = (on, options: any) => {
  S.enabled = !(options && options.band === false)
  S.trees = !(options && options.trees === false)

  on('session.start', async ($, e, next) => {
    const r = await next(e)
    try { await onStart($, e) } catch { /* bookkeeping only */ }
    return r
  }).catch(($, e, next) => next(e))

  // Only to learn which files this session changed: the call runs as it would
  // have, and its result comes back untouched.
  on('tool.call', { tool: ['Edit', 'Write', /^MultiEdit$/, 'NotebookEdit'] }, async ($, e, next) => {
    const r = await next(e)
    try { await onEdit($, e, r) } catch { /* bookkeeping only */ }
    return r
  }).catch(($, e, next) => next(e))

  on('session.end', async ($, e, next) => {
    try { await onEnd($, e) } catch { /* bookkeeping only */ }
    return next(e)
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (!S.mark || (e as any).props?.hasSurvey) return next(e)
    try { return drawBand($, e) } catch { return next(e) }
  }).catch(($, e, next) => next(e))
}
