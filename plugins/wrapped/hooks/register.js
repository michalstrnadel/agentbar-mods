// wrapped: `/wrapped` — your year (or month, or week) with every coding agent on
// this machine, from local files only, and the Agent Arena that puts them side by
// side.
//
// Reads, on demand and never in the background:
//   Claude Code   <config>/projects/*/*.jsonl, for ~/.claude, every ~/.claude-*,
//                 and $CLAUDE_CONFIG_DIR
//   Codex         $CODEX_HOME (or ~/.codex)/sessions/YYYY/MM/DD/rollout-*.jsonl
//   Gemini CLI    ~/.gemini/tmp/*/chats/session-*.json(l)
//   AgentBar      $AGENTBAR_HOME (or ~/.agentbar)/history.jsonl, when it is there:
//                 every other agent (Cursor, Copilot, OpenCode, Devin, …)
// A file not modified since the span began is not opened. What a file says is kept
// in this mod's store, keyed on its size and time, so the next run reads only what
// changed.
//
// Writes one file, and only when asked: `/wrapped share` puts an SVG of the card in
// ~/Downloads (or ~/). Never the network, never a tool call, never an answer.
//
// The host reads `on(...)` and `$.noun.method(...)` from this source to list what
// the module hooks and calls (`claude plugin validate`); scripts/test.sh holds that
// list to allow.json.

import { basename, claudeScanner, codexScanner, eachLine, geminiSummary, historySessions } from './scan.js'
import { make, shareSafe, windowOf } from './stats.js'
import { card, paint, svg, text } from './card.js'
import { demoSessions } from './demo.js'

export const COMMAND = 'wrapped'
const CACHE_KEY = 'summaries-v1'
const CACHE_BYTES = 3_000_000       // the store holds 4 MiB in all
const MAX_FILES = 6000              // per run, newest first
const READ_MAX = 4 * 1024 * 1024    // one $.fs.read
const GEMINI_MAX = 32 * 1024 * 1024 // a chat log is one JSON value: read whole or not at all
const FENCE = '```'

const USAGE = [
  'Usage: /wrapped [year|month|week] [demo | share [--names]]',
  '  year    since 1 January (the default); month and week end today',
  '  demo    a made-up sample card, marked SAMPLE; reads nothing from this machine',
  '  share   copy the card as text and save it as an SVG; project names hidden',
  '  --names keep project names in what share copies and saves',
].join('\n')

// ---- Arguments -------------------------------------------------------------------

export const parseArgs = (args) => {
  const out = { range: 'year', share: false, names: false, demo: false, bad: '' }
  for (const raw of String(args || '').trim().split(/\s+/).filter(Boolean)) {
    const w = raw.toLowerCase()
    if (w === 'year' || w === 'month' || w === 'week') out.range = w
    else if (w === 'share') out.share = true
    else if (w === 'demo' || w === 'sample') out.demo = true
    else if (w === '--names' || w === 'names') out.names = true
    else if (!out.bad) out.bad = raw
  }
  return out
}

// ---- Where things are ------------------------------------------------------------

const abs = (v) => (typeof v === 'string' && v.startsWith('/') ? v.replace(/\/+$/, '') || '/' : '')

async function paths($) {
  const home = abs(await $.env.get('HOME'))
  const claudeDir = abs(await $.env.get('CLAUDE_CONFIG_DIR'))
  const codexHome = abs(await $.env.get('CODEX_HOME'))
  const agentbar = abs(await $.env.get('AGENTBAR_HOME'))
  return {
    home,
    claudeDir,
    codex: codexHome || (home ? `${home}/.codex` : ''),
    gemini: home ? `${home}/.gemini` : '',
    agentbar: agentbar || (home ? `${home}/.agentbar` : ''),
  }
}

async function listed($, dir) {
  if (!dir) return []
  try {
    const entries = await $.fs.list(dir)
    return Array.isArray(entries) ? entries.filter((e) => e && typeof e.name === 'string') : []
  } catch {
    return []
  }
}

const isDir = (e) => e.kind === 'dir' || e.isLink === true

async function realOf($, path) {
  try {
    const s = await $.fs.stat(path, { resolve: true })
    return s && typeof s.realPath === 'string' ? s.realPath : path
  } catch {
    return null
  }
}

/** Every Claude Code config folder that holds transcripts, each once however it is linked. */
async function claudeRoots($, p) {
  const dirs = []
  if (p.claudeDir) dirs.push(p.claudeDir)
  for (const e of await listed($, p.home)) {
    if ((e.name === '.claude' || e.name.startsWith('.claude-')) && isDir(e)) dirs.push(`${p.home}/${e.name}`)
  }
  const seen = new Set()
  const out = []
  for (const d of dirs) {
    const real = await realOf($, `${d}/projects`)
    if (!real || seen.has(real)) continue
    seen.add(real)
    out.push(`${d}/projects`)
  }
  return out
}

const fresh = (e, since) => e.kind === 'file' && e.size > 0 && (!(e.mtimeMs > 0) || e.mtimeMs / 1000 >= since - 60)

/** The session files that may hold something inside the span, each `{ agent, path, size, mtimeMs, project? }`. */
async function candidates($, p, win) {
  const out = []
  const ids = new Set()
  for (const root of await claudeRoots($, p)) {
    for (const dir of await listed($, root)) {
      if (!isDir(dir)) continue
      for (const f of await listed($, `${root}/${dir.name}`)) {
        if (!f.name.endsWith('.jsonl') || !fresh(f, win.start)) continue
        const id = f.name.slice(0, -6)
        if (ids.has(id)) continue // the same session copied under two config folders
        ids.add(id)
        out.push({ agent: 'claude', id, path: `${root}/${dir.name}/${f.name}`, size: f.size, mtimeMs: f.mtimeMs })
      }
    }
  }
  if (p.codex) {
    const startYear = new Date(win.start * 1000).getUTCFullYear() - 1
    const sessions = `${p.codex}/sessions`
    for (const y of await listed($, sessions)) {
      if (!isDir(y) || !/^\d{4}$/.test(y.name) || Number(y.name) < startYear) continue
      for (const m of await listed($, `${sessions}/${y.name}`)) {
        if (!isDir(m)) continue
        for (const d of await listed($, `${sessions}/${y.name}/${m.name}`)) {
          if (!isDir(d)) continue
          const dir = `${sessions}/${y.name}/${m.name}/${d.name}`
          for (const f of await listed($, dir)) {
            if (f.name.endsWith('.jsonl') && fresh(f, win.start)) {
              out.push({ agent: 'codex', id: f.name.slice(0, -6), path: `${dir}/${f.name}`, size: f.size, mtimeMs: f.mtimeMs })
            }
          }
        }
      }
    }
    for (const f of await listed($, `${p.codex}/archived_sessions`)) {
      if (f.name.endsWith('.jsonl') && fresh(f, win.start)) {
        out.push({ agent: 'codex', id: f.name.slice(0, -6), path: `${p.codex}/archived_sessions/${f.name}`, size: f.size, mtimeMs: f.mtimeMs })
      }
    }
  }
  if (p.gemini) {
    const tmp = `${p.gemini}/tmp`
    for (const proj of await listed($, tmp)) {
      if (!isDir(proj)) continue
      const chats = await listed($, `${tmp}/${proj.name}/chats`)
      const files = chats.filter((f) => /^session-.*\.jsonl?$/.test(f.name) && fresh(f, win.start))
      if (!files.length) continue
      let project = /^[0-9a-f]{64}$/.test(proj.name) ? '' : proj.name
      try {
        const root = String(await $.fs.read(`${tmp}/${proj.name}/.project_root`)).trim()
        if (root) project = basename(root)
      } catch { /* the folder's name stands */ }
      for (const f of files) {
        out.push({ agent: 'gemini', id: f.name.replace(/\.jsonl?$/, ''), path: `${tmp}/${proj.name}/chats/${f.name}`, size: f.size, mtimeMs: f.mtimeMs, project })
      }
    }
  }
  out.sort((a, b) => (b.mtimeMs || 0) - (a.mtimeMs || 0))
  return out.slice(0, MAX_FILES)
}

// ---- Reading ---------------------------------------------------------------------

async function readWhole($, path, size) {
  if (size <= READ_MAX) return String(await $.fs.read(path))
  if (size > GEMINI_MAX) return ''
  let all = ''
  await eachLine(size, (offset, length) => $.fs.read(path, { offset, length }), (line) => { all += line + '\n' })
  return all
}

async function summarize($, c) {
  if (c.agent === 'gemini') return geminiSummary(await readWhole($, c.path, c.size), c.id, c.project || '')
  const scan = c.agent === 'claude' ? claudeScanner(c.id) : codexScanner(c.id)
  await eachLine(c.size, (offset, length) => $.fs.read(c.path, { offset, length }), (line) => scan.line(line))
  return scan.result()
}

/** The last 4 MiB of a file, from its first whole line: the newest of an append-only journal. */
async function tail($, path) {
  let size = 0
  try { size = (await $.fs.stat(path)).size } catch { return '' }
  if (!(size > 0)) return ''
  if (size <= READ_MAX) return String(await $.fs.read(path))
  const text = String(await $.fs.read(path, { offset: size - READ_MAX, length: READ_MAX }))
  return text.slice(text.indexOf('\n') + 1)
}

const validCache = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {})

/** Every session in the span, from transcripts (cached by size and time) and AgentBar's history. */
async function sessions($, win) {
  const p = await paths($)
  const list = await candidates($, p, win)
  let cache = {}
  try { cache = validCache(await $.store.get(CACHE_KEY)) } catch { cache = {} }
  const next = {}
  const out = []
  let changed = false
  for (const c of list) {
    const hit = cache[c.path]
    let s = hit && hit.z === c.size && hit.m === c.mtimeMs && hit.s && typeof hit.s === 'object' ? hit.s : null
    if (!s) {
      try { s = await summarize($, c) } catch { s = null }
      changed = true
    }
    if (!s) continue
    next[c.path] = { z: c.size, m: c.mtimeMs, s }
    out.push(s)
  }
  // Files outside this span stay cached for the next, newest first, while there is room.
  for (const [path, v] of Object.entries(cache)) if (!(path in next) && v && v.s) next[path] = v
  if (changed) {
    try { await $.store.set(CACHE_KEY, fitted(next)) } catch { /* a cache, nothing more */ }
  }

  if (p.agentbar) {
    const seen = new Set(out.map((s) => `${s.agent}:${s.id}`))
    try {
      for (const h of historySessions(await tail($, `${p.agentbar}/history.jsonl`))) {
        const bare = h.id.replace(/^(codex|gemini|claude)-/, '')
        if (seen.has(`${h.agent}:${h.id}`) || seen.has(`${h.agent}:${bare}`)) continue
        out.push(h)
      }
    } catch { /* no AgentBar: the transcripts alone */ }
  }
  return out
}

/** The cache cut to what the store holds, newest files first. */
export const fitted = (entries) => {
  const rows = Object.entries(entries).sort((a, b) => (b[1].m || 0) - (a[1].m || 0))
  const out = {}
  let bytes = 2
  for (const [k, v] of rows) {
    const n = k.length + JSON.stringify(v).length + 4
    if (bytes + n > CACHE_BYTES) break
    out[k] = v
    bytes += n
  }
  return out
}

// ---- Sharing -----------------------------------------------------------------------

const fileName = (w) => {
  const d = new Date(w.end * 1000)
  const stamp = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  return w.range === 'year' ? `agent-wrapped-${w.year}.svg` : `agent-wrapped-${w.range}-${stamp}.svg`
}

async function share($, w, names, width) {
  const p = await paths($)
  const shown = names ? w : shareSafe(w)
  const plain = text(card(shown, { width }))
  const notes = []
  let copied = false
  try { copied = !!(await $.ui.copy({ text: plain })).isCopied } catch { copied = false }
  notes.push(copied
    ? `Copied the card as text${names ? '' : ', project names hidden'}.`
    : 'Could not reach the clipboard here; select the card above to copy it.')
  if (p.home) {
    let dir = p.home
    try { if (await $.fs.exists(`${p.home}/Downloads`)) dir = `${p.home}/Downloads` } catch { /* home it is */ }
    const path = `${dir}/${fileName(w)}`
    try {
      await $.fs.write(path, svg(plain))
      notes.push(`Saved ${path}`)
    } catch {
      notes.push('Could not save the SVG.')
    }
  }
  return notes
}

// ---- The command -----------------------------------------------------------------------

/** What the transcript keeps: the card in a fence, any notes under it. */
export const output = (cardText, notes = []) => [FENCE, cardText, FENCE, ...notes].join('\n')

/**
 * Back from `output`: the card and the notes. The row's text may come back under
 * the plugin's name ("wrapped: ```…", Claude Code 2.1.339), so a leading name is
 * allowed.
 */
export const parseOutput = (s) => {
  const m = /^(?:[\w@.-]{1,64}: )?```\n([\s\S]*?)\n```(?:\n([\s\S]*))?$/.exec(String(s))
  return m ? { card: m[1], notes: m[2] ? m[2].split('\n') : [] } : null
}

async function run($, e) {
  const args = parseArgs(e.args)
  if (args.bad) return { text: `Unknown option: ${args.bad}\n${USAGE}`, isTextDisplayOnly: true }
  if (args.demo && args.share) return { text: `demo draws a sample to look at; share is for your own card.\n${USAGE}`, isTextDisplayOnly: true }
  const columns = e.presentation && e.presentation.columns > 0 ? e.presentation.columns : 80
  const width = columns - 4
  const now = Math.floor((await $.clock.now()) / 1000)
  const win = windowOf(args.range, now)
  // demo: a made-up span, and not one file, store or env value read for it.
  const w = args.demo ? { ...make(demoSessions(win), win), sample: true } : make(await sessions($, win), win)
  const lines = card(w, { width })
  const notes = args.share ? await share($, w, args.names, width) : []
  return { text: output(text(lines), notes), isTextDisplayOnly: true }
}

// ---- Drawing: the card in colour, read back from its own text --------------------------

function draw($, e, parsed) {
  const { Box, Text } = $.ui.resolve(e)
  const rows = paint(parsed.card).map((runs, i) => Text({
    key: `l${i}`,
    mono: true,
    wrap: 'truncate-end',
    children: runs.map((r) => Text({
      ...(r.color ? { color: r.color } : {}),
      ...(r.bold ? { bold: true } : {}),
      ...(r.dim ? { dimColor: true } : {}),
      children: r.text,
    })),
  }))
  for (const [i, note] of parsed.notes.entries()) rows.push(Text({ key: `n${i}`, dimColor: true, children: note }))
  return Box({ flexDirection: 'column', children: rows })
}

export function register(on) {
  on('session.start', async ($, e, next) => {
    const r = await next(e)
    try {
      await $.command.register({
        name: COMMAND,
        description: 'Your year with every coding agent, from local files: Claude vs Codex vs Gemini',
        argumentHint: '[year|month|week] [demo | share [--names]]',
      })
    } catch { /* the session goes on without the command */ }
    return r
  }).catch(($, e, next) => next(e))

  on('command.run', { command: COMMAND }, async ($, e) => {
    try {
      return await run($, e)
    } catch (err) {
      return { text: `Wrapped could not add up this time: ${String(err && err.message ? err.message : err).slice(0, 200)}`, isTextDisplayOnly: true }
    }
  })

  on('ui.render', { component: 'CommandOutput' }, async ($, e, next) => {
    const props = e.props || {}
    if (props.command !== COMMAND || props.isErrored) return next(e)
    const parsed = parseOutput(props.text)
    if (!parsed) return next(e)
    try { return draw($, e, parsed) } catch { return next(e) }
  }).catch(($, e, next) => next(e))
}
