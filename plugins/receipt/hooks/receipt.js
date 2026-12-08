// Pure parts of the receipt: what a decision row holds, who decided it, the
// files it lives in, AgentBar's ledger read back, and the slip itself.
//
// The observation is the AgentBar mod's own (AgentBar/Scripts/mods/claude,
// register.js `onCheck` / `onCall`), ported line for line where it decides what a
// row says: the same read-only tools left out, the same four input keys kept, the
// same attribution of rule, mode, hook and auto.

export const INPUT_KEYS = ['command', 'file_path', 'url', 'description']
// The other spellings of "the file this call names", kept as `file_path`.
export const PATH_KEYS = ['file_path', 'notebook_path', 'path', 'filePath']
export const INPUT_BYTES = 2048
export const REASON_CHARS = 300
export const READ_ONLY = new Set([
  'Read', 'Glob', 'Grep', 'LS', 'TodoWrite', 'NotebookRead', 'WebSearch', 'ToolSearch', 'BashOutput',
])

export const WIDTH = 42
export const SHOWN = 60
export const INSTALL = '/plugin install receipt@agentbar-mods'

// ---- Rows ---------------------------------------------------------------------------

export const safeId = (s) => String(s || '').replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 64)

export const capChars = (s, n) => {
  const cut = String(s).slice(0, n)
  const last = cut.charCodeAt(cut.length - 1)
  return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut
}

export const capBytes = (s, n) => {
  let bytes = 0
  let out = ''
  for (const ch of String(s)) {
    const c = ch.codePointAt(0)
    const w = c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4
    if (bytes + w > n) break
    bytes += w
    out += ch
  }
  return out
}

/** A lone surrogate makes strict JSON readers reject the whole line; strip them on the way out. */
export const paired = (_k, v) => (typeof v === 'string'
  ? v.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '')
  : v)

/** Only `command`, `file_path`, `url` and `description`, each capped; a path under another name kept as `file_path`. */
export const pruneInput = (input) => {
  const out = {}
  if (!input || typeof input !== 'object') return out
  for (const k of INPUT_KEYS) {
    const v = input[k]
    if (typeof v === 'string') out[k] = capBytes(v, INPUT_BYTES)
  }
  const named = PATH_KEYS.map((k) => input[k]).find((v) => typeof v === 'string' && v)
  if (named) out.file_path = capBytes(named, INPUT_BYTES)
  else delete out.file_path
  return out
}

/**
 * Who decided a verdict Claude Code reached without asking (the reference's
 * `attribute`, measured on 2.1.289):
 *   settings rule   {decision, rule, reason}      -> "rule"
 *   PreToolUse hook {decision, hook}              -> "hook"
 *   a mod beneath   {decision, reason}            -> "hook"
 *   mode / own check {decision}                   -> "mode"
 */
export const attribute = (r) => {
  const rule = typeof r.rule === 'string' ? r.rule : ''
  const reason = typeof r.reason === 'string' ? r.reason : ''
  const hook = typeof r.hook === 'string' ? r.hook : ''
  if (rule) return { by: 'rule', rule, reason }
  if (hook || reason.trim()) return { by: 'hook', rule: '', reason }
  return { by: 'mode', rule: '', reason: '' }
}

/** A tool.call that ran with no error and no refusal. */
export const ranUnprompted = (r) => !!r && typeof r.deny !== 'string' && r.result !== undefined && r.isError !== true

export const basename = (p) => {
  const s = String(p || '').replace(/\/+$/, '')
  return s.slice(s.lastIndexOf('/') + 1)
}

/** `YYYY-MM-DD`, local. */
export const dayKey = (ts) => {
  const d = new Date(ts * 1000)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** Local midnight of a `YYYY-MM-DD`, and of the next day. */
export const dayBounds = (key) => {
  const [y, m, d] = key.split('-').map(Number)
  const start = new Date(y, m - 1, d).getTime() / 1000
  const end = new Date(y, m - 1, d + 1).getTime() / 1000
  return { start, end }
}

export const rootOf = (agentbarHome, home) => {
  const v = typeof agentbarHome === 'string' ? agentbarHome : ''
  if (v.startsWith('/')) return v.replace(/\/+$/, '') || '/'
  if (!home || !String(home).startsWith('/')) return null
  return String(home).replace(/\/+$/, '') + '/.agentbar'
}

/** The ids already in a receipt file's text. */
export const idsIn = (text) => {
  const out = new Set()
  for (const line of String(text).split('\n')) {
    const m = /"id":"([^"\\]{1,128})"/.exec(line)
    if (m) out.add(m[1])
  }
  return out
}

/** A receipt file's rows, skipping any line that does not parse. */
export const rowsIn = (text) => {
  const out = []
  for (const line of String(text).split('\n')) {
    if (!line.trim()) continue
    let o
    try { o = JSON.parse(line) } catch { continue }
    if (!o || typeof o !== 'object' || typeof o.id !== 'string') continue
    if (o.verdict !== 'allow' && o.verdict !== 'deny') continue
    if (typeof o.ts !== 'number' || !Number.isFinite(o.ts)) continue
    out.push({
      id: o.id, ts: o.ts, tool: typeof o.tool === 'string' ? o.tool : '',
      input: o.input && typeof o.input === 'object' ? o.input : {},
      verdict: o.verdict, by: ['rule', 'mode', 'hook', 'auto'].includes(o.by) ? o.by : 'hook',
      rule: typeof o.rule === 'string' ? o.rule : '', reason: typeof o.reason === 'string' ? o.reason : '',
      project: typeof o.project === 'string' ? o.project : '',
    })
  }
  return out
}

// ---- AgentBar's ledger -----------------------------------------------------------------
//
// <root>/decisions.jsonl (AgentBar docs/protocol.md, "decisions.jsonl"): one line
// per decision that reached answers.d. `via` says what answered: the person
// (`app`, `cli`, `phone`, or empty on old rows), one of their AgentBar rules
// (`rule`), or Claude Code itself as AgentBar's mod saw it (`claude`, with `by`).
// Only `allow`, `always` and `deny` are verdicts. Checkpoints carry no `shape`.

const PERSON = new Set(['', 'app', 'cli', 'phone'])

export function ledgerRows(text, from, to) {
  const out = []
  for (const line of String(text).split('\n')) {
    if (!line.trim()) continue
    let o
    try { o = JSON.parse(line) } catch { continue }
    if (!o || typeof o !== 'object' || o.kind === 'checkpoint') continue
    if (typeof o.ts !== 'number' || !(o.ts >= from && o.ts < to)) continue
    const verdict = o.decision === 'always' ? 'allow' : o.decision
    if (verdict !== 'allow' && verdict !== 'deny') continue
    const via = typeof o.via === 'string' ? o.via : ''
    let by
    if (PERSON.has(via)) by = 'you'
    else if (via === 'rule') by = 'agentbar'
    else if (via === 'claude') by = ['rule', 'mode', 'hook', 'auto'].includes(o.by) ? o.by : 'hook'
    else continue
    const tool = typeof o.tool === 'string' ? o.tool : ''
    let display = typeof o.display === 'string' ? o.display : ''
    if (tool && display.startsWith(`${tool}: `)) display = display.slice(tool.length + 2)
    out.push({
      id: typeof o.toolUseId === 'string' && o.toolUseId ? o.toolUseId : `ledger:${o.ts}:${out.length}`,
      ts: o.ts, tool, input: { description: display }, verdict, by,
      rule: via === 'claude' && typeof o.claudeRule === 'string' ? o.claudeRule : via === 'rule' && typeof o.rule === 'string' ? o.rule : '',
      reason: typeof o.reason === 'string' ? o.reason : '',
      project: typeof o.project === 'string' ? o.project : '',
      fromLedger: true,
    })
  }
  return out
}

/** Our own rows and the ledger's, one per call: our row stands when both saw it. */
export const merged = (own, ledger) => {
  const ids = new Set(own.map((r) => r.id))
  return [...own, ...ledger.filter((r) => !ids.has(r.id))].sort((a, b) => a.ts - b.ts || (a.id < b.id ? -1 : 1))
}

// ---- The slip ------------------------------------------------------------------------------

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC']
const DAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT']

export const BY = {
  rule: { tag: 'RULE', label: 'settings rules' },
  mode: { tag: 'MODE', label: 'permission mode' },
  hook: { tag: 'HOOK', label: 'hooks' },
  auto: { tag: 'AUTO', label: 'auto mode' },
  you: { tag: 'YOU', label: 'you' },
  agentbar: { tag: 'YOUR RULE', label: 'your AgentBar rules' },
}

const grouped = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
const center = (s, w = WIDTH) => {
  const t = s.length > w ? s.slice(0, w) : s
  const left = Math.floor((w - t.length) / 2)
  return ' '.repeat(left) + t
}
const cut = (s, n) => (s.length > n ? s.slice(0, Math.max(0, n - 1)) + '…' : s)
const pair = (label, value, indent = 0) => {
  const v = String(value)
  const room = WIDTH - indent - v.length - 1
  return ' '.repeat(indent) + cut(label, room).padEnd(room) + ' ' + v
}
/** A path keeps its end, where the file's name is; anything else keeps its start. */
const fit = (s, n) => (s.startsWith('/') && s.length > n ? '…' + s.slice(s.length - n + 1) : cut(s, n))
const oneLine = (s) => String(s).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim()

/** What a row was about, in one line: the command, the file, the URL, or the call's own words. */
export const what = (r) => {
  const i = r.input || {}
  return oneLine(i.command || i.file_path || i.url || i.description || '')
}

const dateLine = (key) => {
  const { start } = dayBounds(key)
  const d = new Date(start * 1000 + 12 * 3600 * 1000)
  return `${DAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`
}

const clock = (ts) => {
  const d = new Date(ts * 1000)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

/**
 * The receipt for a day's rows as lines of plain text, WIDTH columns each.
 * `opts.agentbar`: whether AgentBar's ledger was there to read.
 */
export function slip(rows, key, opts = {}) {
  const out = []
  const rule = (c = '-') => out.push(c.repeat(WIDTH))
  out.push(center('CLAUDE CODE'), center('RECEIPT OF DECISIONS'), center(dateLine(key)))
  rule()
  if (!rows.length) {
    out.push(center('Nothing decided yet today.'))
    out.push(center('Every call so far asked you,'))
    out.push(center('or was read-only.'))
    rule()
    out.push(center(INSTALL.length <= WIDTH ? INSTALL : 'receipt@agentbar-mods'))
    return out
  }

  const shown = rows.slice(-SHOWN)
  if (rows.length > shown.length) {
    const n = rows.length - shown.length
    out.push(center(`… ${grouped(n)} earlier decision${n === 1 ? '' : 's'} not shown`))
  }
  for (const r of shown) {
    const tag = (BY[r.by] || BY.hook).tag
    const head = `${clock(r.ts)} ${r.verdict === 'allow' ? 'ALLOW' : 'DENY '} ${r.tool || '?'}${r.project ? ` · ${r.project}` : ''}`
    out.push(cut(head, WIDTH - tag.length - 1).padEnd(WIDTH - tag.length) + tag)
    const about = what(r)
    if (about) out.push('      ' + fit(about, WIDTH - 6))
  }
  rule()

  const count = (pred) => rows.filter(pred).length
  const unasked = rows.filter((r) => ['rule', 'mode', 'hook', 'auto'].includes(r.by))
  out.push(pair('DECIDED WITHOUT ASKING', grouped(unasked.length)))
  for (const by of ['rule', 'mode', 'hook', 'auto']) {
    const n = count((r) => r.by === by)
    if (n) out.push(pair(BY[by].label, grouped(n), 2))
  }
  const rules = new Map()
  for (const r of rows) if (r.by === 'rule' && r.rule) rules.set(r.rule, (rules.get(r.rule) || 0) + 1)
  if (rules.size) {
    out.push('  rules that answered:')
    for (const [name, n] of [...rules].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, 5)) {
      out.push(pair(name, `${grouped(n)}x`, 4))
    }
  }
  if (opts.agentbar) {
    const mine = rows.filter((r) => r.by === 'you')
    out.push(pair('DECIDED BY YOU', grouped(mine.length)))
    const a = count((r) => r.by === 'you' && r.verdict === 'allow')
    const d = count((r) => r.by === 'you' && r.verdict === 'deny')
    if (a) out.push(pair('allowed', grouped(a), 2))
    if (d) out.push(pair('denied', grouped(d), 2))
    const ab = count((r) => r.by === 'agentbar')
    if (ab) out.push(pair('BY YOUR AGENTBAR RULES', grouped(ab)))
  }
  rule('=')
  out.push(pair('TOTAL DECISIONS', grouped(rows.length)))
  out.push(pair('allowed', grouped(count((r) => r.verdict === 'allow')), 2))
  out.push(pair('denied', grouped(count((r) => r.verdict === 'deny')), 2))
  rule('=')
  out.push(center(`NOBODY WAS ASKED ABOUT ${grouped(unasked.length)} OF ${grouped(rows.length)}`))
  if (!opts.agentbar) {
    out.push(center('With AgentBar, your own answers'))
    out.push(center('print here too.'))
  }
  out.push(center('Read from this machine only.'))
  out.push(center(INSTALL.length <= WIDTH ? INSTALL : 'receipt@agentbar-mods'))
  return out
}
