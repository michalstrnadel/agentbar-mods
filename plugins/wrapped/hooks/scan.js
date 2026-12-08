// Pure readers: one agent's session file in, one session summary out.
//
// A summary is what the card needs from a session and nothing more, small enough
// to keep in the store between runs:
//   { agent, id, project, spans: [[start, end], …], prompts: [t, …], edits: [[hash, t], …] }
// in Unix seconds. `spans` are working stretches (WorkSpans.swift): a turn runs
// from a typed prompt to the last step before the next one, and a silence longer
// than MAX_GAP inside it ends the stretch, since an agent waiting twenty minutes
// on a permission is not working for them. `edits` holds each edited path once,
// as a 32-bit hash with the last time it was edited: the card counts files, and a
// path never needs to leave this file.
//
// Transcripts run to hundreds of megabytes, nearly all of it tool output. So a
// line is first looked at as text: the keys that matter are found by their exact,
// unescaped spelling, which text inside a JSON string can never have (its quotes
// are escaped), and only a prompt line, which is small, is parsed whole. That is
// how AgentBar's reader got twelve times faster (WorkSpans.ClaudeScan).

export const MAX_GAP = 5 * 60
export const JOIN_GAP = 20
const MAX_EDITS = 2000
const MAX_PROMPTS = 20000

export const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])

/** FNV-1a, 32 bits: a path as a number, so the card can count files without keeping names. */
export const hash = (s) => {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

export const isoSeconds = (s) => {
  if (typeof s !== 'string' || s.length < 10) return null
  const t = Date.parse(s)
  return Number.isFinite(t) ? t / 1000 : null
}

export const basename = (p) => {
  const s = String(p || '').replace(/[\\/]+$/, '')
  const i = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\'))
  return i >= 0 ? s.slice(i + 1) : s
}

/** Sorted, with overlapping or nearly touching stretches made one. */
export const joined = (spans, gap = JOIN_GAP) => {
  const out = []
  for (const s of [...spans].sort((a, b) => a[0] - b[0])) {
    if (!(s[1] > s[0])) continue
    const last = out[out.length - 1]
    if (last && s[0] - last[1] <= gap) last[1] = Math.max(last[1], s[1])
    else out.push([s[0], s[1]])
  }
  return out
}

/** The string after `key` (which ends in its opening quote), decoded; null when absent or unclosed. */
export const stringAfter = (hay, key, from = 0, to = hay.length) => {
  const at = hay.indexOf(key, from)
  if (at < 0 || at >= to) return null
  const start = at + key.length
  let end = start
  let escaped = false
  while (end < hay.length) {
    const c = hay.charCodeAt(end)
    if (escaped) escaped = false
    else if (c === 92) escaped = true
    else if (c === 34) break
    end++
  }
  if (end >= hay.length) return null
  try { return JSON.parse('"' + hay.slice(start, end) + '"') } catch { return null }
}

// One scan's shared bookkeeping: spans, prompts, edits.
function tracker() {
  const spans = []
  const prompts = []
  const edits = new Map()
  let open = null
  const close = () => {
    if (open && open[1] > open[0]) spans.push(open)
    open = null
  }
  return {
    prompt(t) {
      close()
      if (prompts.length < MAX_PROMPTS) prompts.push(Math.round(t))
      open = [t, t]
    },
    /** A step of the turn: it extends the open stretch, or a long silence starts a new one. */
    step(t) {
      if (!open) return
      if (t - open[1] > MAX_GAP) { close(); open = [t, t]; return }
      if (t > open[1]) open[1] = t
    },
    /** A turn that says it ended (Codex). */
    end(t) {
      if (open) this.step(t)
      close()
    },
    /** A turn that says it started without a typed prompt (Codex exec). */
    start(t) {
      if (!open) open = [t, t]
    },
    edit(path, t) {
      if (typeof path !== 'string' || !path || path.length > 1024) return
      const h = hash(path)
      if (edits.has(h)) edits.set(h, Math.max(edits.get(h), t))
      else if (edits.size < MAX_EDITS) edits.set(h, t)
    },
    result(meta) {
      const tail = open && open[1] > open[0] ? [open] : []
      return {
        ...meta,
        spans: joined([...spans, ...tail]).map(([a, b]) => [Math.round(a), Math.round(b)]),
        prompts,
        edits: [...edits].map(([h, t]) => [h, Math.round(t)]),
      }
    },
  }
}

// ---- Claude Code -------------------------------------------------------------

const C_USER = '"type":"user"'
const C_ASSISTANT = '"type":"assistant"'
const C_SIDECHAIN = '"isSidechain":true'
const C_RESULT = '"type":"tool_result"'
const C_STAMP = '"timestamp":"'
const C_TOOL_USE = '"type":"tool_use"'

/** The line's own timestamp: the last one in it, because the top-level key comes after `message`. */
const lastStamp = (line) => {
  const at = line.lastIndexOf(C_STAMP)
  if (at < 0) return null
  const start = at + C_STAMP.length
  const end = line.indexOf('"', start)
  if (end < 0 || end - start > 40) return null
  return isoSeconds(line.slice(start, end))
}

const OUTPUT_ONLY = /^<(local-command-stdout|local-command-stderr|local-command-caveat)>/

/** A prompt the person typed, as opposed to a tool result fed back in or a command's echo. */
export const isTypedPrompt = (message) => {
  if (!message || typeof message !== 'object') return false
  const c = message.content
  if (typeof c === 'string') return c.trim() !== '' && !OUTPUT_ONLY.test(c)
  if (!Array.isArray(c)) return false
  if (c.some((p) => p && p.type === 'tool_result')) return false
  return c.some((p) => p && (p.type === 'image' || (p.type === 'text' && typeof p.text === 'string' && !OUTPUT_ONLY.test(p.text))))
}

export function claudeScanner(id) {
  const tr = tracker()
  let cwd = ''
  return {
    line(line) {
      const isUser = line.includes(C_USER)
      if (!isUser && !line.includes(C_ASSISTANT)) return
      if (line.includes(C_SIDECHAIN)) return
      const t = lastStamp(line)
      if (t === null) return
      if (isUser && !line.includes(C_RESULT)) {
        let o
        try { o = JSON.parse(line) } catch { o = null }
        if (o && typeof o === 'object') {
          if (!cwd && typeof o.cwd === 'string') cwd = o.cwd
          if (o.isMeta !== true && isTypedPrompt(o.message)) { tr.prompt(t); return }
        }
      }
      if (!isUser) {
        // The tool calls in an assistant line; only the editing ones' paths are decoded.
        let from = 0
        for (;;) {
          const hit = line.indexOf(C_TOOL_USE, from)
          if (hit < 0) break
          const after = hit + C_TOOL_USE.length
          from = after
          const name = stringAfter(line, '"name":"', after, after + 160)
          if (!name || !EDIT_TOOLS.has(name)) continue
          const next = line.indexOf(C_TOOL_USE, after)
          const to = next < 0 ? line.length : next
          const path = stringAfter(line, '"file_path":"', after, to) ?? stringAfter(line, '"notebook_path":"', after, to)
          if (path && path.startsWith('/')) tr.edit(path, t)
        }
      }
      tr.step(t)
    },
    result() {
      return tr.result({ agent: 'claude', id, project: basename(cwd) })
    },
  }
}

// ---- Codex -------------------------------------------------------------------
//
// A rollout (~/.codex/sessions/YYYY/MM/DD/rollout-…-<thread>.jsonl) stamps every
// line at its start. A typed prompt is an `event_msg` / `user_message`; a turn
// ends with `task_complete` or `turn_aborted`. Edits are `apply_patch` calls,
// whose patch names each file it touches (CodexFeed.patchTouches).

const X_STAMP = '{"timestamp":"'
const PATCH_FILE = /\*\*\* (?:Update|Add) File: ((?:[^"\\]|\\[^n])+?)(?=\\n|")/g

const firstStamp = (line) => {
  if (line.startsWith(X_STAMP)) {
    const end = line.indexOf('"', X_STAMP.length)
    if (end > 0 && end - X_STAMP.length <= 40) return isoSeconds(line.slice(X_STAMP.length, end))
  }
  return lastStamp(line)
}

export function codexScanner(id) {
  const tr = tracker()
  let cwd = ''
  let thread = id
  return {
    line(line) {
      const t = firstStamp(line)
      if (t === null) return
      if (!cwd && line.includes('"type":"session_meta"')) {
        const c = stringAfter(line, '"cwd":"')
        if (c) cwd = c
        const sid = stringAfter(line, '"id":"')
        if (sid) thread = sid
      }
      if (line.includes('"type":"event_msg"')) {
        if (line.includes('"payload":{"type":"user_message"')) { tr.prompt(t); return }
        if (line.includes('"payload":{"type":"task_started"')) { tr.start(t); return }
        if (line.includes('"payload":{"type":"task_complete"') || line.includes('"payload":{"type":"turn_aborted"')) {
          tr.end(t)
          return
        }
      }
      if (line.includes('apply_patch')) {
        PATCH_FILE.lastIndex = 0
        for (let m = PATCH_FILE.exec(line); m; m = PATCH_FILE.exec(line)) {
          let p
          try { p = JSON.parse('"' + m[1] + '"') } catch { continue }
          tr.edit(p.startsWith('/') || !cwd ? p : `${cwd.replace(/\/+$/, '')}/${p}`, t)
        }
      }
      tr.step(t)
    },
    result() {
      return tr.result({ agent: 'codex', id: thread, project: basename(cwd) })
    },
  }
}

// ---- Gemini CLI ----------------------------------------------------------------
//
// ~/.gemini/tmp/<project>/chats/session-*.json: one JSON object with `messages`,
// each `{ id, timestamp, type: "user" | "gemini" | …, content, toolCalls }`. Newer
// builds write the same as JSON Lines: a header line, then lines that set or add
// messages (`{"$set":{"messages":[…]}}`) or are a message themselves.

const GEMINI_EDITS = new Set(['replace', 'write_file', 'edit'])
const INJECTED = /^\s*<session_context>/

const geminiText = (content) => {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) return content.map((p) => (p && typeof p.text === 'string' ? p.text : '')).join('')
  return ''
}

export const geminiMessages = (text) => {
  const byId = new Map()
  let order = 0
  const put = (m) => {
    if (!m || typeof m !== 'object' || typeof m.type !== 'string') return
    const key = typeof m.id === 'string' || typeof m.id === 'number' ? String(m.id) : `#${order}`
    order++
    byId.set(key, m)
  }
  const trimmed = text.trimStart()
  let whole = null
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try { whole = JSON.parse(trimmed) } catch { whole = null }
  }
  if (whole) {
    const list = Array.isArray(whole) ? whole : Array.isArray(whole.messages) ? whole.messages : []
    list.forEach(put)
    return { meta: Array.isArray(whole) ? {} : whole, messages: [...byId.values()] }
  }
  let meta = {}
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    let o
    try { o = JSON.parse(line) } catch { continue }
    if (!o || typeof o !== 'object') continue
    if (o.$set && typeof o.$set === 'object' && Array.isArray(o.$set.messages)) {
      byId.clear()
      o.$set.messages.forEach(put)
    } else if (o.$push && typeof o.$push === 'object') {
      const m = o.$push.messages
      if (Array.isArray(m)) m.forEach(put)
      else put(m)
    } else if (typeof o.type === 'string' && 'timestamp' in o) {
      put(o)
    } else if (typeof o.sessionId === 'string') {
      meta = o
    }
  }
  return { meta, messages: [...byId.values()] }
}

export function geminiSummary(text, id, project) {
  const tr = tracker()
  const { meta, messages } = geminiMessages(text)
  const rows = messages
    .map((m) => ({ m, t: isoSeconds(m.timestamp) }))
    .filter((r) => r.t !== null)
    .sort((a, b) => a.t - b.t)
  for (const { m, t } of rows) {
    if (m.type === 'user') {
      const said = geminiText(m.content)
      if (said.trim() && !INJECTED.test(said)) { tr.prompt(t); continue }
    }
    if (Array.isArray(m.toolCalls)) {
      for (const c of m.toolCalls) {
        if (!c || !GEMINI_EDITS.has(c.name)) continue
        const args = c.args && typeof c.args === 'object' ? c.args : {}
        const path = typeof args.file_path === 'string' ? args.file_path : typeof args.absolute_path === 'string' ? args.absolute_path : ''
        if (path) tr.edit(path, t)
      }
    }
    tr.step(t)
  }
  const sid = typeof meta.sessionId === 'string' && meta.sessionId ? meta.sessionId : id
  return tr.result({ agent: 'gemini', id: sid, project })
}

// ---- AgentBar's history --------------------------------------------------------
//
// ~/.agentbar/history.jsonl (docs/protocol.md): one line per session end, the
// last line for a sessionId wins, `spans` are its working stretches. It is how
// agents with no transcript here (Cursor, Copilot, OpenCode, Devin, …) reach the
// card. A line that does not parse is skipped, never the file.

const finite = (n) => typeof n === 'number' && Number.isFinite(n)

export function historySessions(text) {
  const last = new Map()
  for (const line of String(text).split('\n')) {
    if (!line.trim()) continue
    let o
    try { o = JSON.parse(line) } catch { continue }
    if (!o || typeof o !== 'object' || typeof o.agent !== 'string' || !o.agent) continue
    if (typeof o.sessionId !== 'string' || !o.sessionId) continue
    last.set(`${o.agent}\u0000${o.sessionId}`, o)
  }
  const out = []
  for (const o of last.values()) {
    const spans = Array.isArray(o.spans)
      ? o.spans.filter((s) => Array.isArray(s) && s.length === 2 && finite(s[0]) && finite(s[1]) && s[1] >= s[0])
        .map((s) => [Math.round(s[0]), Math.round(s[1])])
      : []
    const named = typeof o.agentName === 'string' ? o.agentName.replace(/[\u0000-\u001f]/g, '').trim().slice(0, 24) : ''
    const at = finite(o.endedAt) ? o.endedAt : finite(o.startedAt) ? o.startedAt : 0
    out.push({
      agent: o.agent.replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 32) || 'agent',
      name: named || undefined,
      id: o.sessionId.slice(0, 128),
      project: typeof o.project === 'string' && o.project ? o.project.slice(0, 64) : basename(o.cwd),
      spans: joined(spans),
      prompts: [],
      edits: [],
      at: Math.round(at),
    })
  }
  return out
}

// ---- Reading a file in ranges ----------------------------------------------------

/** UTF-8 bytes of a string, without an encoder (the module has no Node and no DOM). */
export const utf8Length = (s) => {
  let n = s.length
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    if (c >= 0x80) n += c < 0x800 ? 1 : c >= 0xd800 && c <= 0xdfff ? 1 : 2
  }
  return n
}

/**
 * Feeds every whole line of `size` bytes to `feed`, reading `chunk` bytes at a
 * time through `readRange(offset, length)`. A chunk always starts on a line, so a
 * character the range cut can only fall in the unfinished tail, which is read
 * again with the next chunk. A line longer than a chunk is skipped whole.
 */
export async function eachLine(size, readRange, feed, chunk = 4 * 1024 * 1024) {
  let offset = 0
  while (offset < size) {
    const length = Math.min(chunk, size - offset)
    const text = await readRange(offset, length)
    if (!text) break
    const last = text.lastIndexOf('\n')
    const isEnd = offset + length >= size
    if (last < 0) {
      if (isEnd) { feed(text); break }
      // One line longer than a chunk: tool output nobody needs. Skip to its end.
      let skip = offset + length
      for (;;) {
        if (skip >= size) return
        const more = await readRange(skip, Math.min(chunk, size - skip))
        if (!more) return
        const nl = more.indexOf('\n')
        if (nl >= 0) { offset = skip + utf8Length(more.slice(0, nl + 1)); break }
        skip += Math.min(chunk, size - skip)
      }
      continue
    }
    const whole = isEnd ? text : text.slice(0, last + 1)
    let start = 0
    for (;;) {
      const nl = whole.indexOf('\n', start)
      const line = nl < 0 ? whole.slice(start) : whole.slice(start, nl)
      if (line) feed(line)
      if (nl < 0) break
      start = nl + 1
    }
    if (isEnd) break
    offset += utf8Length(whole)
  }
}
