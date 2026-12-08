// The card: plain text first, so it reads in any terminal, pastes anywhere and
// survives a reload. Colour is laid on afterwards by reading that text back
// (`paint`), the same way for the terminal and for the SVG, so the colours never
// need state of their own and a card copied as text loses nothing but colour.
//
// Box drawing, block bars and a sparkline; no emoji. At most 76 columns wide so it
// sits inside an 80-column terminal with the transcript's margin; narrower where
// the terminal is.

import { AGENTS, MIN_TURNS, MONTHS, dayName, duration, grouped, hours, spanLine } from './stats.js'

export const MAX_WIDTH = 76
export const MIN_WIDTH = 60
export const INSTALL = '/plugin install wrapped@agentbar-mods'

/** Each agent's colour, on the card and in the SVG. Anything else is grey. */
export const COLORS = {
  Claude: '#D97757', Codex: '#8FA8FF', Gemini: '#4FA3F7', Cursor: '#C9C9C9', Copilot: '#B57EDC',
  Antigravity: '#E06C75', Qwen: '#7C5CFF', OpenCode: '#F2C94C', Devin: '#3FB68B',
}
const OTHER = '#9AA0A6'
const ACCENT = '#E5C07B'
const FRAME = '#5C6370'

// ---- Big digits: three rows of half blocks ------------------------------------------

const GLYPHS = {
  0: ['█▀█', '█ █', '▀▀▀'], 1: ['▀█ ', ' █ ', '▀▀▀'], 2: ['▀▀█', '█▀▀', '▀▀▀'],
  3: ['▀▀█', ' ▀█', '▀▀▀'], 4: ['█ █', '▀▀█', '  ▀'], 5: ['█▀▀', '▀▀█', '▀▀▀'],
  6: ['█▀▀', '█▀█', '▀▀▀'], 7: ['▀▀█', '  █', '  ▀'], 8: ['█▀█', '█▀█', '▀▀▀'],
  9: ['█▀█', '▀▀█', '▀▀▀'], h: ['█  ', '█▀█', '▀ ▀'], m: ['     ', '█▀█▀█', '▀ ▀ ▀'],
  ',': ['  ', '  ', '▄▀'],
}

/** `text` in big digits: three rows, a column between glyphs. */
export const big = (text) => {
  const rows = ['', '', '']
  for (const ch of String(text)) {
    const g = GLYPHS[ch]
    if (!g) continue
    for (let i = 0; i < 3; i++) rows[i] += (rows[i] ? ' ' : '') + g[i]
  }
  return rows
}

/** The headline figure: whole hours, grouped; minutes under an hour. */
export const headline = (seconds) => {
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`
  return `${grouped(Math.floor(seconds / 3600))}h`
}

// ---- Layout helpers --------------------------------------------------------------------

const cut = (s, n) => (s.length > n ? s.slice(0, Math.max(0, n - 1)) + '…' : s)
const pad = (s, n) => cut(s, n) + ' '.repeat(Math.max(0, n - Math.min(s.length, n)))
const padStart = (s, n) => ' '.repeat(Math.max(0, n - s.length)) + cut(s, n)

/** A bar of `n` cells, `share` of it full. */
export const bar = (share, n) => {
  const full = Math.max(share > 0 ? 1 : 0, Math.round(Math.min(1, Math.max(0, share)) * n))
  return '█'.repeat(full) + '░'.repeat(n - full)
}

const SPARK = ' ▁▂▃▄▅▆▇█'
/** One cell per value: blank for nothing, a dot for a span before the record began. */
export const spark = (values) => {
  const max = Math.max(0, ...values.filter((v) => v !== null))
  return values.map((v) => {
    if (v === null) return '·'
    if (v <= 0 || max <= 0) return '▁'
    return SPARK[Math.max(1, Math.round((v / max) * 8))]
  }).join('')
}

const percent = (x) => `${Math.round(x * 100)}%`
/** "1 session", "3,410 sessions". */
export const count = (n, word) => `${grouped(n)} ${word}${n === 1 ? '' : 's'}`

// ---- The card ------------------------------------------------------------------------------

/**
 * The card for `w` (stats.make) as lines of plain text, `width` columns each.
 * `opts.zone` pins the clock for tests.
 */
export function card(w, opts = {}) {
  const W = Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, opts.width || MAX_WIDTH))
  const I = W - 4 // inside "│ " and " │"
  const zone = opts.zone
  const out = []
  const row = (s = '') => out.push(`│ ${pad(s, I)} │`)
  const top = (left, right) => {
    const l = `╭─ ${left} `
    const r = ` ${right} ─╮`
    out.push(l + '─'.repeat(Math.max(1, W - l.length - r.length)) + r)
  }
  const rule = (title) => {
    const l = `├─ ${title} `
    out.push(l + '─'.repeat(Math.max(1, W - l.length - 1)) + '┤')
  }
  const bottom = (text) => {
    const r = ` ${text} ─╯`
    out.push('╰' + '─'.repeat(Math.max(1, W - r.length - 1)) + r)
  }

  const title = (w.range === 'year' ? 'AGENT WRAPPED' : `AGENT WRAPPED · YOUR ${w.range.toUpperCase()}`) + (w.sample ? ' · SAMPLE' : '')
  top(title, spanLine(w, zone))

  if (w.sessions === 0 || (w.agentSeconds === 0 && w.prompts === 0)) {
    row()
    row(w.range === 'year' ? 'A quiet year.' : `A quiet ${w.range}.`)
    row()
    row('No agent sessions found in this span. Wrapped reads Claude Code,')
    row('Codex and Gemini transcripts on this machine, and every other')
    row("agent through AgentBar's history when it is installed.")
    row()
    bottom(INSTALL)
    return out
  }

  // Headline: agent time in big digits, the counts beside it.
  const digits = big(headline(w.agentSeconds))
  const gw = Math.max(...digits.map((r) => r.length))
  const facts = [
    'of agent time, every vendor',
    `${count(w.sessions, 'session')} · ${count(w.prompts, 'prompt')}`,
    w.files > 0 ? `${count(w.files, 'file')} edited · ${count(w.activeDays, 'active day')}` : count(w.activeDays, 'active day'),
  ]
  row()
  for (let i = 0; i < 3; i++) row(`${pad(digits[i], gw)}   ${facts[i]}`)
  row()

  // The arena, the headline act.
  const a = w.arena
  const entries = [...a.ranked, ...a.unranked]
  if (entries.length) {
    rule('AGENT ARENA')
    const total = entries.reduce((n, e) => n + e.seconds, 0) || 1
    const top1 = Math.max(1, entries[0].seconds)
    const shown = a.ranked.length ? a.ranked.slice(0, 5) : a.unranked.slice(0, 3)
    const nameW = Math.max(6, ...shown.map((e) => Math.min(11, e.name.length)))
    const tail = 7 + 1 + 4 + 1 + 13
    const barW = Math.max(8, I - 2 - nameW - 1 - tail - 1)
    for (const e of shown) {
      const mark = a.winner && a.winner.id === e.id ? '◆ ' : '  '
      const turns = count(e.turns, 'turn')
      row(`${mark}${pad(e.name, nameW)} ${bar(e.seconds / top1, barW)} ${padStart(hours(e.seconds), 7)} ${padStart(percent(e.seconds / total), 4)} ${padStart(turns, 13)}`)
    }
    const rest = a.ranked.length ? [...a.ranked.slice(5), ...a.unranked] : a.unranked.slice(3)
    if (rest.length) {
      row(cut(`  Not enough to rank: ${rest.map((e) => `${e.name} (${e.turns} turn${e.turns === 1 ? '' : 's'})`).join(', ')}`, I))
    }
    row()
    row(verdict(w))
    row()
  }

  // Highlights.
  rule('HIGHLIGHTS')
  const pairs = []
  if (w.longestSession) {
    const who = [w.longestSession.agent, w.longestSession.project].filter(Boolean).join(' · ')
    pairs.push(['Longest session', duration(w.longestSession.seconds), who])
  }
  if (w.longestRun && w.longestRun.seconds >= 60) pairs.push(['Longest run', duration(w.longestRun.seconds), `${w.longestRun.agent}, without stopping`])
  if (w.busiestDay) pairs.push(['Busiest day', duration(w.busiestDay.seconds), dayName(w.busiestDay.day, zone)])
  if (w.streak > 1) pairs.push(['Streak', `${w.streak} days`, w.currentStreak === w.streak ? 'and counting' : w.currentStreak > 1 ? `in a row; ${w.currentStreak} now` : 'in a row'])
  if (w.peak >= 2) pairs.push(['Most at once', `${w.peak} agents`, dayName(w.peakAt, zone)])
  for (const [label, value, note] of pairs) row(`${pad(label, 17)}${pad(value, 10)}${note}`)
  row()

  if (w.projects.length) {
    rule('TOP PROJECTS')
    const max = Math.max(1, w.projects[0].seconds)
    const nameW = Math.min(22, Math.max(8, ...w.projects.map((p) => p.name.length)))
    for (const p of w.projects) row(`${pad(p.name, nameW)}  ${bar(p.seconds / max, 20)}  ${padStart(hours(p.seconds), 7)}`)
    row()
  }

  // The shape of the span.
  rule(w.range === 'year' ? 'THROUGH THE YEAR' : `THROUGH THE ${w.range.toUpperCase()}`)
  if (w.range === 'year') {
    const cells = spark(w.buckets).split('')
    row(cells.map((c) => `${c}${c}${c}`).join(' '))
    row(MONTHS.map((m) => m.slice(0, 3)).join(' '))
  } else {
    const line = spark(w.buckets)
    const wide = w.range === 'week' ? line.split('').map((c) => c.repeat(5)).join(' ') : line.split('').map((c) => c + c).join('')
    row(wide)
    if (w.range === 'week') {
      row(w.buckets.map((_, i) => dayName(w.start + i * 86400 + 3600, zone).slice(0, 3).padEnd(5)).join(' '))
    } else {
      row(`${pad(dayName(w.start + 3600, zone), 30)}${padStart('today', 30)}`)
    }
  }
  row()

  rule('YOU WERE')
  row(w.persona.title.toUpperCase())
  for (const line of wrap(w.persona.reason, I)) row(line)
  row()
  bottom(INSTALL)
  return out
}

/** The arena's one sentence. A comparison, said plainly; no crown without a rival. */
export function verdict(w) {
  const a = w.arena
  const span = w.range === 'year' ? String(w.year) : `the ${w.range}`
  if (a.winner) {
    const lead = a.winner.lead && a.winner.lead >= 1.05 ? `, ${a.winner.lead.toFixed(1)}x ${a.winner.over}` : `, just ahead of ${a.winner.over}`
    const top = a.ranked[0]
    return `${a.winner.name} takes ${span}: ${hours(top.seconds)} of agent time${lead}.`
  }
  if (a.ranked.length >= 2) return `A dead heat at the top: ${a.ranked[0].name} and ${a.ranked[1].name}.`
  if (a.ranked.length === 1) {
    const solo = a.ranked[0]
    return a.unranked.length
      ? `${solo.name} leads, unchallenged: no rival reached ${MIN_TURNS} turns.`
      : `Only ${solo.name} worked here. The arena needs a rival.`
  }
  return `Too early to call: no agent has ${MIN_TURNS} turns yet.`
}

/** `s` cut into lines of at most `cols`, at spaces where it can be. */
export const wrap = (s, cols) => {
  const out = []
  let rest = String(s)
  while (rest.length > cols) {
    let n = rest.lastIndexOf(' ', cols)
    if (n < cols / 3) n = cols
    out.push(rest.slice(0, n))
    rest = rest.slice(n).replace(/^ +/, '')
  }
  if (rest || !out.length) out.push(rest)
  return out
}

/** The card as one string, for the transcript and the clipboard. */
export const text = (lines) => lines.join('\n')

// ---- Colour, read back from the text ---------------------------------------------------------

const FRAME_CHARS = new Set('╭╮╰╯│─├┤')
const BIG_CHARS = new Set('█▀▄')
const KNOWN = Object.values(AGENTS)

const agentIn = (line) => KNOWN.find((n) => new RegExp(`^│ (◆ |  )${n} `).test(line)) || null

/**
 * The card's lines as runs of `{ text, color, bold, dim }`. Pure, from the text
 * alone: frame in grey, each arena bar in its agent's colour, the big digits,
 * sparkline and project bars in the accent, the persona and the verdict bold.
 */
export function paint(cardText) {
  const lines = String(cardText).split('\n')
  let section = ''
  return lines.map((line, index) => {
    const ruleTitle = /^├─ ([A-Z ]+) /.exec(line)
    if (ruleTitle) section = ruleTitle[1]
    const isFrameLine = /^[╭├╰]/.test(line)
    const agent = section === 'AGENT ARENA' ? agentIn(line) : null
    const color = agent ? COLORS[agent] || OTHER : ACCENT
    const isHead = section === '' && index > 0 && index < 6
    const runs = []
    const push = (t, style) => {
      const last = runs[runs.length - 1]
      if (last && last.color === style.color && !!last.bold === !!style.bold && !!last.dim === !!style.dim) last.text += t
      else runs.push({ text: t, ...style })
    }
    const isVerdict = section === 'AGENT ARENA' && /^│ [A-Z]/.test(line)
    const isPersona = section === 'YOU WERE' && /^│ THE /.test(line)
    for (const ch of line) {
      if (FRAME_CHARS.has(ch) && (isFrameLine || ch === '│')) push(ch, { color: FRAME })
      else if (isFrameLine && /[A-Z0-9·]/.test(ch) && index === 0) push(ch, { color: ACCENT, bold: true })
      else if (isFrameLine) push(ch, { color: FRAME, bold: index > 0 && /[A-Z]/.test(ch) })
      else if (ch === '◆') push(ch, { color, bold: true })
      else if (ch === '█' && section !== '' ) push(ch, { color: section === 'AGENT ARENA' ? color : ACCENT })
      else if (ch === '░') push(ch, { color: FRAME, dim: true })
      else if (isHead && BIG_CHARS.has(ch)) push(ch, { color: ACCENT, bold: true })
      else if ('▁▂▃▄▅▆▇'.includes(ch) && section.startsWith('THROUGH')) push(ch, { color: ACCENT })
      else if (isVerdict || isPersona) push(ch, { bold: true })
      else push(ch, {})
    }
    return runs
  })
}

// ---- SVG ----------------------------------------------------------------------------------------

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** The card as an SVG: the same text and colours, monospaced on a dark ground. */
export function svg(cardText) {
  const painted = paint(cardText)
  const cols = Math.max(...String(cardText).split('\n').map((l) => [...l].length))
  const cw = 8.4
  const lh = 18
  const padX = 24
  const padY = 24
  const width = Math.ceil(cols * cw + padX * 2)
  const height = Math.ceil(painted.length * lh + padY * 2)
  const rows = painted.map((runs, i) => {
    const spans = runs.map((r) => {
      const attrs = [`fill="${r.color || '#D7DAE0'}"`]
      if (r.bold) attrs.push('font-weight="700"')
      if (r.dim) attrs.push('fill-opacity="0.6"')
      return `<tspan ${attrs.join(' ')}>${esc(r.text)}</tspan>`
    }).join('')
    return `  <text x="${padX}" y="${padY + (i + 1) * lh - 5}" xml:space="preserve">${spans}</text>`
  })
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    `  <rect width="100%" height="100%" rx="12" fill="#14161B"/>`,
    `  <g font-family="'JetBrains Mono','SF Mono',Menlo,Consolas,'DejaVu Sans Mono',monospace" font-size="14">`,
    ...rows.map((r) => '  ' + r),
    '  </g>',
    '</svg>',
    '',
  ].join('\n')
}
