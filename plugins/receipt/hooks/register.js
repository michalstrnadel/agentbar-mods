// receipt: `/receipt` prints a till receipt of what Claude Code allowed or refused
// today WITHOUT asking you, and who decided each one: a settings rule, the
// permission mode, a hook, or auto mode. With AgentBar installed, your own
// approvals and denials from its decision ledger print beside them.
//
// Observe-only. Every hook on a tool call calls `next` exactly once and returns
// what it returned, untouched; the bookkeeping runs after, inside a try, and each
// registration's `.catch` hands back `next(e)` — which, in a catch handler, is
// replay-safe: when the hook had already called `next`, it resolves to that same
// result and nothing beneath runs again. A bug in this file can lose a row of the
// receipt; it can never change, delay or answer a tool call.
//
// Writes one kind of file: <root>/receipt.d/YYYY-MM-DD.jsonl, a line per decision,
// appended through a conditional write so two sessions never lose each other's
// rows. <root> is $AGENTBAR_HOME, else ~/.agentbar. Reads AgentBar's
// decisions.jsonl (the ledger) only to print it. Never the network.
//
// The host reads `on(...)` and `$.noun.method(...)` from this source to list what
// the module hooks and calls (`claude plugin validate`); scripts/test.sh holds that
// list to allow.json.

import {
  READ_ONLY, REASON_CHARS, attribute, basename, capChars, dayBounds, dayKey, idsIn, ledgerRows,
  merged, paired, pruneInput, ranUnprompted, rootOf, rowsIn, safeId, slip,
} from './receipt.js'

export const COMMAND = 'receipt'
const WRITE_EVERY_MS = 1000
const FILE_MAX = 3.5 * 1024 * 1024 // a day's receipt: past this, the day is full
const READ_MAX = 4 * 1024 * 1024
const ATTEMPTS = 6
const FENCE = '```'

// ---- Module state (a reload starts it over) ----------------------------------------

const S = {
  root: null,
  sessionId: '',
  project: '',
  queue: [],           // rows not yet on disk
  seen: new Set(),     // ids queued or written by this copy
  asked: new Set(),    // tool_use_ids that reached the person: never a "hook deny"
  asking: new Map(),   // tool_use_id -> { at } while an ask is unsettled
  timer: null,
  flushing: false,
  again: false,
}

const remember = (set, id, cap) => {
  set.add(id)
  if (set.size > cap) set.delete(set.values().next().value)
}

// ---- Effects (each takes `$` by that name) ------------------------------------------

async function resolveRoot($) {
  return rootOf(await $.env.get('AGENTBAR_HOME'), await $.env.get('HOME'))
}

async function ensure($) {
  if (!S.root) S.root = await resolveRoot($)
  if (!S.sessionId) S.sessionId = safeId(await $.session.id())
  if (!S.project) S.project = basename(await $.session.cwd())
}

/** Appends `rows` to one day's file: read, add what is not there, write only if nobody wrote meanwhile. */
async function append($, path, rows) {
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    let version = 0
    let text = ''
    try {
      const st = await $.fs.stat(path)
      if (st.size > FILE_MAX) return
      version = st.version
      text = String(await $.fs.read(path))
    } catch (err) {
      if (!/ENOENT/.test(String(err && err.message ? err.message : err))) throw err
      version = 0
      text = ''
    }
    const have = idsIn(text)
    const add = rows.filter((r) => !have.has(r.id))
    if (!add.length) return
    const body = (text && !text.endsWith('\n') ? `${text}\n` : text) + add.map((r) => JSON.stringify(r, paired)).join('\n') + '\n'
    const r = await $.fs.write(path, body, { ifVersion: version })
    if (r && r.isSet) return
  }
}

async function flush($) {
  if (S.flushing) { S.again = true; return }
  S.flushing = true
  try {
    do {
      S.again = false
      await ensure($)
      if (!S.root) { S.queue = []; return }
      const rows = S.queue.splice(0)
      const byDay = new Map()
      for (const r of rows) {
        const key = dayKey(r.ts)
        if (!byDay.has(key)) byDay.set(key, [])
        byDay.get(key).push(r)
      }
      for (const [key, list] of byDay) {
        try { await append($, `${S.root}/receipt.d/${key}.jsonl`, list) } catch { /* a lost row, never a held call */ }
      }
    } while (S.again || S.queue.length)
  } finally {
    S.flushing = false
  }
}

function schedule($) {
  if (S.timer) return
  S.timer = $.clock.after(WRITE_EVERY_MS, () => {
    S.timer = null
    flush($).catch(() => {})
  })
}

async function record($, e, verdict, who) {
  const id = e.tool_use_id
  if (S.seen.has(id)) return
  remember(S.seen, id, 4096)
  await ensure($)
  S.queue.push({
    v: 1, id, ts: Math.floor((await $.clock.now()) / 1000), session: S.sessionId, project: S.project,
    tool: String(e.tool || ''), input: pruneInput(e.input || e), verdict, by: who.by, rule: who.rule,
    reason: capChars(who.reason, REASON_CHARS),
  })
  schedule($)
}

// ---- Observations (the reference mod's onCheck / onCall) ----------------------------------

async function onCheck($, e, r) {
  const id = e && e.tool_use_id
  if (!id || !r) return // a query ($.tool.check), not a call
  if (r.decision === 'ask') {
    remember(S.asked, id, 512)
    if (!READ_ONLY.has(e.tool)) S.asking.set(id, { at: await $.clock.now() })
    return
  }
  if (r.decision !== 'allow' && r.decision !== 'deny') return
  if (READ_ONLY.has(e.tool)) return
  await record($, e, r.decision, attribute(r))
}

// After an ask, tool.call says whether the call ran. Whether a prompt reached the
// person, only AgentBar's permission hook knows: it stamps mods.d/.prompted-<session>
// the moment one is due. A call that ran after an ask, with no prompt stamped since,
// was let through by auto mode. Without AgentBar's hooks (no state.d row for this
// session) nothing is recorded: a prompt the person answered must never read as auto.
async function onCallAsked($, e, r) {
  const id = e && e.tool_use_id
  const a = id ? S.asking.get(id) : null
  if (!a) return false
  S.asking.delete(id)
  if (!ranUnprompted(r)) return true
  await ensure($)
  if (!S.root || !S.sessionId) return true
  try { await $.fs.read(`${S.root}/state.d/${S.sessionId}.json`) } catch { return true }
  let marked = 0
  try {
    const t = Number(String(await $.fs.read(`${S.root}/mods.d/.prompted-${S.sessionId}`)).trim())
    marked = Number.isFinite(t) ? t : 0
  } catch { marked = 0 }
  if (marked >= a.at - 1000) return true
  await record($, e, 'allow', { by: 'auto', rule: '', reason: '' })
  return true
}

// A refusal that never reached tool.check: a hook beneath this one in tool.call.
async function onCall($, e, r) {
  if (await onCallAsked($, e, r)) return
  const id = e && e.tool_use_id
  if (!id || !r || typeof r.deny !== 'string') return
  if (S.seen.has(id) || S.asked.has(id) || READ_ONLY.has(e.tool)) return
  await record($, e, 'deny', { by: 'hook', rule: '', reason: r.deny })
}

// ---- The command ---------------------------------------------------------------------------

/** `today`, `yesterday` or a `YYYY-MM-DD`; null for anything else. */
export const dayOf = (args, nowSec) => {
  const w = String(args || '').trim().toLowerCase()
  if (!w || w === 'today') return dayKey(nowSec)
  if (w === 'yesterday') {
    const { start } = dayBounds(dayKey(nowSec))
    return dayKey(start - 12 * 3600)
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(w)) {
    const { start } = dayBounds(w)
    return Number.isFinite(start) && dayKey(start + 3600) === w ? w : null
  }
  return null
}

async function tail($, path) {
  let size = 0
  try { size = (await $.fs.stat(path)).size } catch { return null }
  if (!(size > 0)) return ''
  if (size <= READ_MAX) return String(await $.fs.read(path))
  const text = String(await $.fs.read(path, { offset: size - READ_MAX, length: READ_MAX }))
  return text.slice(text.indexOf('\n') + 1)
}

export const output = (lines) => [FENCE, ...lines, FENCE].join('\n')

async function run($, e) {
  const now = Math.floor((await $.clock.now()) / 1000)
  const key = dayOf(e.args, now)
  if (!key) return { text: 'Usage: /receipt [today|yesterday|YYYY-MM-DD]', isTextDisplayOnly: true }
  // What this session saw in the last second is on the receipt too.
  if (S.queue.length) {
    if (S.timer) { S.timer.cancel(); S.timer = null }
    await flush($)
  }
  const root = await resolveRoot($)
  let own = []
  let ledger = []
  let agentbar = false
  if (root) {
    own = rowsIn((await tail($, `${root}/receipt.d/${key}.jsonl`)) || '')
    const { start, end } = dayBounds(key)
    const text = await tail($, `${root}/decisions.jsonl`)
    if (text !== null) {
      agentbar = true
      ledger = ledgerRows(text, start, end)
    }
  }
  return { text: output(slip(merged(own, ledger), key, { agentbar })), isTextDisplayOnly: true }
}

// ---- Drawing: the slip, monospaced, as printed --------------------------------------------

export const parseOutput = (s) => {
  const m = /^(?:[\w@.-]{1,64}: )?```\n([\s\S]*?)\n```$/.exec(String(s))
  return m ? m[1].split('\n') : null
}

function draw($, e, lines) {
  const { Box, Text } = $.ui.resolve(e)
  return Box({
    flexDirection: 'column',
    children: lines.map((line, i) => Text({
      key: `l${i}`,
      mono: true,
      wrap: 'truncate-end',
      ...(/^[-=]+$/.test(line) ? { dimColor: true } : {}),
      ...(i < 3 || /^(TOTAL|DECIDED|BY YOUR)/.test(line) ? { bold: true } : {}),
      children: line,
    })),
  })
}

// ---- Hooks -----------------------------------------------------------------------------

const passThrough = ($, e, next) => next(e)

export function register(on) {
  on('session.start', async ($, e, next) => {
    const r = await next(e)
    try {
      S.root = await resolveRoot($)
      S.sessionId = safeId(await $.session.id())
      S.project = basename((e && e.cwd) || (await $.session.cwd()))
      await $.command.register({
        name: COMMAND,
        description: 'A till receipt of what Claude Code allowed or refused without asking you today',
        argumentHint: '[today|yesterday|YYYY-MM-DD]',
      })
    } catch { /* bookkeeping only */ }
    return r
  }).catch(passThrough)

  on('tool.check', async ($, e, next) => {
    const r = await next(e)
    try { await onCheck($, e, r) } catch { /* bookkeeping only */ }
    return r
  }).catch(passThrough)

  on('tool.call', async ($, e, next) => {
    const r = await next(e)
    try { await onCall($, e, r) } catch { /* bookkeeping only */ }
    return r
  }).catch(passThrough)

  on('session.end', async ($, e, next) => {
    // The queue first: session.end has a short budget, and the rows are the point.
    try {
      if (S.timer) { S.timer.cancel(); S.timer = null }
      await flush($)
    } catch { /* bookkeeping only */ }
    S.sessionId = ''
    S.asked = new Set()
    S.asking = new Map()
    return next(e)
  }).catch(passThrough)

  on('command.run', { command: COMMAND }, async ($, e) => {
    try {
      return await run($, e)
    } catch (err) {
      return { text: `The receipt could not be printed: ${String(err && err.message ? err.message : err).slice(0, 200)}`, isTextDisplayOnly: true }
    }
  })

  on('ui.render', { component: 'CommandOutput' }, async ($, e, next) => {
    const props = e.props || {}
    if (props.command !== COMMAND || props.isErrored) return next(e)
    const lines = parseOutput(props.text)
    if (!lines) return next(e)
    try { return draw($, e, lines) } catch { return next(e) }
  }).catch(passThrough)
}
