// Pure sums over session summaries (scan.js): the card's numbers and the Agent
// Arena. Held to the rules AgentBar's Wrapped keeps (Wrapped.swift, DayWrap.swift,
// AgentArena.swift): a figure with nothing behind it gets no row, nothing is
// estimated, and the span is said out loud. A year whose first session is in
// October says "since 14 Oct" rather than letting ten weeks pass for twelve months.
//
// Days and hours are local, through the runtime's own Date. `zone` lets a test pin
// the offset; left out, the machine's is used.

export const DAY = 86400

export const AGENTS = {
  claude: 'Claude', codex: 'Codex', gemini: 'Gemini', cursor: 'Cursor', copilot: 'Copilot',
  antigravity: 'Antigravity', qwen: 'Qwen', opencode: 'OpenCode', devin: 'Devin',
  aider: 'Aider', goose: 'goose', cline: 'Cline', amp: 'Amp',
}

/** Fewer turns than this and an agent is listed, not ranked: a median of three turns is an anecdote. */
export const MIN_TURNS = 10

export const RANGES = {
  year: { title: 'year', phrase: 'this year' },
  month: { title: 'month', days: 30, phrase: 'this month' },
  week: { title: 'week', days: 7, phrase: 'this week' },
}

const localOffset = (zone) => (t) => (typeof zone === 'number' ? zone : -new Date(t * 1000).getTimezoneOffset()) * 60

/** Local midnight at or before `t`. */
export const dayStart = (t, zone) => {
  const off = localOffset(zone)(t)
  return Math.floor((t + off) / DAY) * DAY - off
}

/** `{ y, m, d, wd, h, mi }` of `t`, local. */
export const parts = (t, zone) => {
  const d = new Date((t + localOffset(zone)(t)) * 1000)
  return { y: d.getUTCFullYear(), m: d.getUTCMonth(), d: d.getUTCDate(), wd: d.getUTCDay(), h: d.getUTCHours(), mi: d.getUTCMinutes() }
}

/** The window a range covers, ending now: a year from 1 January, a month or a week of days ending today. */
export const windowOf = (range, now, zone) => {
  if (range === 'year') {
    const { y } = parts(now, zone)
    // 1 January local: find it by stepping back from today's midnight.
    const guess = Date.UTC(y, 0, 1) / 1000
    const start = dayStart(guess + 12 * 3600, zone)
    return { range, year: y, start, end: now }
  }
  const days = RANGES[range].days
  const today = dayStart(now, zone)
  return { range, year: parts(now, zone).y, start: dayStart(today - (days - 1) * DAY + 3600, zone), end: now }
}

/** The part of each stretch inside `[from, to]`. */
export const clipped = (spans, from, to) => {
  const out = []
  for (const [a0, b0] of spans) {
    const a = Math.max(a0, from)
    const b = Math.min(b0, to)
    if (b > a) out.push([a, b])
  }
  return out
}

/** The middle value; the mean of the two middle ones for an even count. */
export const median = (xs) => {
  if (!xs.length) return null
  const s = [...xs].sort((a, b) => a - b)
  const mid = s.length >> 1
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2
}

export const agentName = (id, named) => AGENTS[id] || named || (id ? id[0].toUpperCase() + id.slice(1) : 'Agent')

/** Splits a stretch at local midnights and hours: `fn(start, end)` per piece. */
const eachHour = (a, b, zone, fn) => {
  let t = a
  while (t < b) {
    const off = localOffset(zone)(t)
    const nextHour = Math.floor((t + off) / 3600) * 3600 + 3600 - off
    const e = Math.min(b, nextHour)
    fn(t, e)
    t = e
  }
}

/**
 * The card's numbers for `sessions` over `win`. Every session is a summary from
 * scan.js (history rows may carry `name` and `at`).
 */
export function make(sessions, win, zone) {
  const { start, end, range } = win
  const w = {
    range, year: win.year, start, end, since: null, partial: false,
    agentSeconds: 0, sessions: 0, prompts: 0, files: 0, turns: 0,
    activeDays: 0, streak: 0, currentStreak: 0,
    longestSession: null, longestRun: null, busiestDay: null,
    peak: 0, peakAt: 0, nightSeconds: 0,
    agents: [], projects: [], buckets: [], arena: { ranked: [], unranked: [], winner: null },
    persona: null,
  }
  const byAgent = new Map()
  const byProject = new Map()
  const byDay = new Map()
  const active = new Set()
  const edited = new Set()
  const events = []

  for (const s of sessions) {
    if (!s || typeof s !== 'object') continue
    const spans = clipped(Array.isArray(s.spans) ? s.spans : [], start, end)
    const prompts = (Array.isArray(s.prompts) ? s.prompts : []).filter((t) => t >= start && t <= end)
    const endedIn = typeof s.at === 'number' && s.at >= start && s.at <= end
    if (!spans.length && !prompts.length && !endedIn) continue
    const seconds = spans.reduce((n, [a, b]) => n + (b - a), 0)
    w.sessions += 1
    w.agentSeconds += seconds
    w.prompts += prompts.length
    w.turns += spans.length
    for (const [h, t] of Array.isArray(s.edits) ? s.edits : []) if (t >= start && t <= end) edited.add(`${s.agent}:${h}`)
    for (const t of prompts) active.add(dayStart(t, zone))

    const id = String(s.agent || 'agent')
    const a = byAgent.get(id) || { id, name: agentName(id, s.name), seconds: 0, sessions: 0, prompts: 0, turns: [] }
    a.seconds += seconds
    a.sessions += 1
    a.prompts += prompts.length
    for (const [x, y] of spans) a.turns.push(y - x)
    byAgent.set(id, a)

    if (seconds > 0) {
      const name = String(s.project || '').trim()
      if (name) {
        const p = byProject.get(name) || { name, seconds: 0, sessions: 0 }
        p.seconds += seconds
        p.sessions += 1
        byProject.set(name, p)
      }
      if (!w.longestSession || seconds > w.longestSession.seconds) {
        w.longestSession = { seconds, agent: a.name, project: name }
      }
    }
    for (const [x, y] of spans) {
      if (!w.longestRun || y - x > w.longestRun.seconds) w.longestRun = { seconds: y - x, agent: a.name, at: x }
      events.push([x, 1], [y, -1])
      eachHour(x, y, zone, (p, q) => {
        const day = dayStart(p, zone)
        byDay.set(day, (byDay.get(day) || 0) + (q - p))
        active.add(day)
        const h = parts(p, zone).h
        if (h >= 22 || h < 5) w.nightSeconds += q - p
      })
    }
  }

  w.files = edited.size

  // Most agents working at once: a sweep over every stretch, ends before starts at a tie.
  events.sort((p, q) => p[0] - q[0] || p[1] - q[1])
  let now = 0
  for (const [t, d] of events) {
    now += d
    if (now > w.peak) { w.peak = now; w.peakAt = t }
  }

  // Days: the busiest, how many, and the longest run of them in a row.
  const days = [...active].sort((a, b) => a - b)
  w.activeDays = days.length
  w.since = days.length ? days[0] : null
  w.partial = range === 'year' && w.since !== null && w.since >= start + DAY
  let run = 0
  let prev = null
  for (const d of days) {
    run = prev !== null && Math.round((d - prev) / DAY) === 1 ? run + 1 : 1
    if (run > w.streak) w.streak = run
    prev = d
  }
  const today = dayStart(end, zone)
  if (prev !== null && Math.round((today - prev) / DAY) <= 1) w.currentStreak = run
  for (const [day, secs] of byDay) {
    if (!w.busiestDay || secs > w.busiestDay.seconds) w.busiestDay = { day, seconds: secs }
  }

  // The shape of the span: months of a year, days of a month or a week. A month
  // before the record began is null, not zero: nobody was counting.
  if (range === 'year') {
    w.buckets = Array.from({ length: 12 }, () => null)
    if (w.since !== null) {
      const m0 = parts(w.since, zone).m
      const m1 = parts(end, zone).m
      for (let m = m0; m <= m1; m++) w.buckets[m] = 0
    }
    for (const [day, secs] of byDay) {
      const m = parts(day + 3600, zone).m
      w.buckets[m] = (w.buckets[m] || 0) + secs
    }
  } else {
    const n = RANGES[range].days
    w.buckets = Array.from({ length: n }, () => 0)
    for (const [day, secs] of byDay) {
      const i = Math.round((day - dayStart(start + 3600, zone)) / DAY)
      if (i >= 0 && i < n) w.buckets[i] += secs
    }
  }

  const order = (x, y) => y.seconds - x.seconds || y.sessions - x.sessions || (x.id || x.name).localeCompare(y.id || y.name)
  w.agents = [...byAgent.values()].sort(order)
  w.projects = [...byProject.values()].sort(order).slice(0, 5)
  w.arena = arena(w.agents)
  w.persona = persona(w, zone)
  return w
}

/**
 * The Agent Arena: every agent side by side on the same numbers, crowned by agent
 * time. An agent with fewer than MIN_TURNS working stretches is listed, not ranked,
 * and a crown needs a rival: with one agent ranked there is no winner, only a
 * leader, and the card says so.
 */
export function arena(agents) {
  const entries = agents.map((a) => ({
    id: a.id, name: a.name, seconds: a.seconds, sessions: a.sessions, prompts: a.prompts,
    turns: a.turns.length, medianTurn: median(a.turns),
  }))
  const order = (x, y) => y.seconds - x.seconds || y.turns - x.turns || x.id.localeCompare(y.id)
  const ranked = entries.filter((e) => e.turns >= MIN_TURNS).sort(order)
  const unranked = entries.filter((e) => e.turns < MIN_TURNS).sort(order)
  let winner = null
  if (ranked.length >= 2 && ranked[0].seconds > ranked[1].seconds) {
    winner = { id: ranked[0].id, name: ranked[0].name, lead: ranked[1].seconds > 0 ? ranked[0].seconds / ranked[1].seconds : null, over: ranked[1].name }
  }
  return { ranked, unranked, winner }
}

/** Who you were, by the first rule that holds: rarest first, each reason quoting its number (DayWrap.persona). */
export function persona(w, zone) {
  const phrase = RANGES[w.range].phrase
  if (w.peak >= 3) {
    const p = parts(w.peakAt, zone)
    return { title: 'The Orchestrator', reason: `${w.peak} agents working at once at ${clock(p)} on ${WEEKDAYS[p.wd]}.` }
  }
  if (w.longestRun && w.longestRun.seconds >= 2 * 3600) {
    return { title: 'The Marathoner', reason: `One run went ${duration(w.longestRun.seconds)} without stopping.` }
  }
  if (w.agentSeconds >= 1800 && w.nightSeconds / w.agentSeconds >= 0.3) {
    return { title: 'The Night Owl', reason: `${Math.round((w.nightSeconds / w.agentSeconds) * 100)} % of the agent time was after 10 pm.` }
  }
  if (w.agents.length >= 3) {
    return { title: 'The Polyglot', reason: `${w.agents.length} different agents at work ${phrase}.` }
  }
  const time = w.agentSeconds > 0 ? ` and ${duration(w.agentSeconds)} of agent time` : ''
  return { title: 'The Builder', reason: `${grouped(w.sessions)} session${w.sessions === 1 ? '' : 's'}${time} ${phrase}.` }
}

// ---- Words -------------------------------------------------------------------------

export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

export const clock = (p) => `${String(p.h).padStart(2, '0')}:${String(p.mi).padStart(2, '0')}`

export const grouped = (n) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',')

/** "5h 42m", "38m", "45s". */
export const duration = (s) => {
  const n = Math.round(s)
  if (n < 60) return `${Math.max(0, n)}s`
  const m = Math.floor(n / 60)
  if (m < 60) return `${m}m`
  const h = Math.floor(m / 60)
  return m % 60 ? `${grouped(h)}h ${m % 60}m` : `${grouped(h)}h`
}

/** "1,284h" for a year's worth, "5h 42m" below a hundred hours (Wrapped.hours). */
export const hours = (s) => (s >= 100 * 3600 ? `${grouped(s / 3600)}h` : duration(s))

/** "14 Oct". */
export const shortDate = (t, zone) => {
  const p = parts(t, zone)
  return `${p.d} ${MONTHS[p.m]}`
}

/** "Tue 14 Oct". */
export const dayName = (t, zone) => {
  const p = parts(t + 3600, zone)
  return `${WEEKDAYS[p.wd].slice(0, 3)} ${p.d} ${MONTHS[p.m]}`
}

/** "2026", "2026 · since 14 Oct", "9 Nov – 8 Dec". */
export const spanLine = (w, zone) => {
  if (w.range === 'year') return w.partial && w.since !== null ? `${w.year} · since ${shortDate(w.since, zone)}` : `${w.year}`
  return `${shortDate(w.start + 3600, zone)} – ${shortDate(w.end, zone)}`
}

/** Without the project names, which a stranger should not read (Wrapped.shareSafe). */
export const shareSafe = (w) => {
  const letters = 'ABCDE'
  const rename = new Map(w.projects.map((p, i) => [p.name, `Project ${letters[Math.min(i, 4)]}`]))
  const longest = w.longestSession
    ? { ...w.longestSession, project: rename.get(w.longestSession.project) || (w.longestSession.project ? 'a project' : '') }
    : null
  return { ...w, projects: w.projects.map((p) => ({ ...p, name: rename.get(p.name) })), longestSession: longest }
}
