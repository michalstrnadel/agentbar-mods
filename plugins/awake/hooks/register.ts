// awake: keep the computer awake while Claude works, and let it sleep the moment
// the turn ends.
//
// How it holds: one child process for as long as the hold lasts, opened with
// `$.process.open` and closed when the work stops.
//   macOS  /usr/bin/caffeinate -i -w <Claude Code's pid>
//   Linux  systemd-inhibit --what=idle … <a loop that ends when Claude Code does>
// The pid is the child's own `$PPID`: the process that started it, which is Claude
// Code itself (measured on 2.1.339: a child's parent is the `claude` process). So
// the hold has three ends, any one of which lets the machine sleep:
//   1. this mod closes it when the session goes idle or ends;
//   2. Claude Code ends every held child when it exits, reloads or unloads a mod;
//   3. if Claude Code is killed outright (SIGKILL, a crash), `-w` / the loop sees
//      the pid go and the hold ends by itself. Measured: caffeinate -w exits within
//      a second of its parent's SIGKILL.
//
// When: `session.state`, the engine's own word for what the session does.
//   busy     a turn or a background agent runs: hold.
//   waiting  a prompt waits on the person: the agent is blocked, not finished, so
//            hold, but at most 30 minutes (KeepAwakePolicy.humanWaitCap): a
//            question nobody answers must not hold the machine up all night.
//   idle     release, at once. No grace period.
// Optionally (off by default) any other agent working on this machine, as
// AgentBar's hooks report it in `state.d`, holds it too.
//
// What it never does: answer anything. Every hook returns what `next` returned.
// It does not keep the machine awake with the lid closed (that needs root), does
// not touch power settings, and runs no command but the one hold above.

import type { Child, EngineInterface, Register } from 'claude-code'

// ---- Policy (KeepAwakePolicy.swift) -------------------------------------------

/** A request waiting on the person holds the machine at most this long. */
export const WAIT_CAP_MS = 30 * 60_000
/** How often state.d is read, in any-agent mode only. */
const POLL_MS = 5_000
/** A working state.d row not touched for this long is a guess, not work. */
export const STALE_S = 30 * 60
/** state.d files read per poll. */
const MAX_ROWS = 64
const WORKING = new Set(['thinking', 'tool'])
const WAITS_ON_HUMAN = new Set(['permission', 'question'])

export type Status = 'busy' | 'waiting' | 'idle'

export type Want = { hold: boolean; why: string; until?: number }

/**
 * Whether to hold the machine awake now, from plain values. `waitingSince` is
 * when this session started waiting on the person; `others` counts other agents'
 * local work (any-agent mode, else 0).
 */
export function decide(i: { status: Status; waitingSince: number; now: number; others: number }): Want {
  if (i.status === 'busy') return { hold: true, why: 'Claude works' }
  if (i.status === 'waiting') {
    const until = i.waitingSince + WAIT_CAP_MS
    if (i.now < until) return { hold: true, why: 'Claude waits on you', until }
  }
  if (i.others > 0) return { hold: true, why: i.others === 1 ? '1 agent works' : `${i.others} agents work` }
  return { hold: false, why: '' }
}

export type Platform =
  | { kind: 'caffeinate'; path: string }
  | { kind: 'systemd-inhibit'; path: string }
  | { kind: 'none'; why: string }

/** The argv that holds the machine awake for as long as it runs. */
export function holdArgv(p: Platform, display: boolean): string[] | null {
  if (p.kind === 'caffeinate') {
    // `exec` keeps the pid, so caffeinate's parent, and `$PPID`, is Claude Code.
    return ['/bin/sh', '-c', `exec ${p.path} ${display ? '-di' : '-i'} -w "$PPID"`]
  }
  if (p.kind === 'systemd-inhibit') {
    // $1 the inhibit binary, $2 the reason. The inner loop is POSIX sh, not GNU
    // `tail --pid`, so busybox systems work too; it ends when Claude Code does.
    const script =
      'exec "$1" --what=idle --mode=block --who="Claude Code" --why="$2" ' +
      `/bin/sh -c 'while kill -0 "$1" 2>/dev/null; do sleep 5; done' awake-watch "$PPID"`
    return ['/bin/sh', '-c', script, 'awake', p.path, 'Claude Code is working (awake mod)']
  }
  return null
}

/** Which way this machine can be held awake, from `uname -s` and what is installed. */
export function platformOf(sysname: string, has: (path: string) => boolean): Platform {
  if (sysname === 'Darwin') {
    return has('/usr/bin/caffeinate')
      ? { kind: 'caffeinate', path: '/usr/bin/caffeinate' }
      : { kind: 'none', why: '/usr/bin/caffeinate is missing' }
  }
  if (sysname === 'Linux') {
    for (const path of ['/usr/bin/systemd-inhibit', '/bin/systemd-inhibit']) {
      if (has(path)) return { kind: 'systemd-inhibit', path }
    }
    return { kind: 'none', why: 'no systemd-inhibit (needs systemd-logind)' }
  }
  if (sysname.startsWith('Windows')) return { kind: 'none', why: 'Windows is not supported yet' }
  return { kind: 'none', why: `${sysname || 'this system'} is not supported` }
}

/** AgentBar's state root: $AGENTBAR_HOME when absolute, else ~/.agentbar. */
export function stateRoot(agentbarHome: unknown, home: unknown): string | null {
  const v = typeof agentbarHome === 'string' ? agentbarHome : ''
  if (v.startsWith('/')) return v.replace(/\/+$/, '') || '/'
  if (typeof home !== 'string' || !home.startsWith('/')) return null
  return home.replace(/\/+$/, '') + '/.agentbar'
}

/**
 * Whether one state.d row is an agent working on this machine right now. Anyone
 * may write these files: anything that is not plainly a working row is not one.
 */
export function isLocalWork(row: unknown, nowS: number): boolean {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return false
  const r = row as Record<string, unknown>
  if (r.started === false) return false
  // A cloud row runs on a machine whose sleep is not ours.
  if (r.entrypoint === 'cloud') return false
  if (r.decayed === true) return false
  const ts = typeof r.ts === 'number' && Number.isFinite(r.ts) ? r.ts : 0
  if (ts <= 0) return false
  if (typeof r.state !== 'string') return false
  if (WORKING.has(r.state)) return nowS - ts < STALE_S
  if (WAITS_ON_HUMAN.has(r.state)) return nowS - ts < WAIT_CAP_MS / 1000
  return false
}

/** "14:05", in the machine's own zone. */
export function clock(ms: number): string {
  const d = new Date(ms)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

/** The footer line while holding. */
export function statusLine(w: Want): string | undefined {
  if (!w.hold) return undefined
  if (w.until !== undefined) return `☕ awake · Claude waits on you · until ${clock(w.until)}`
  return `☕ awake while ${w.why}`
}

const safeId = (s: unknown) => String(s ?? '').replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 64)

// ---- Module state (a reload starts it over; the engine ends the old child) ----

type Hold = { token: Child; pid?: number; since: number }

const S = {
  options: { anyAgent: false, keepDisplayOn: false, showStatus: false },
  platform: null as Platform | null,
  root: null as string | null,
  sessionId: '',
  status: 'idle' as Status,
  waitingSince: 0,
  others: 0,
  hold: null as Hold | null,
  closing: new Set<Child>(),
  lastEnd: '',            // why the last hold ended on its own, for /awake
  want: { hold: false, why: '' } as Want,
  queue: Promise.resolve() as Promise<void>,
  waitTimer: null as { cancel(): void } | null,
  pollTimer: null as { cancel(): void } | null,
  started: false,
}

// ---- Effects (each takes `$` by that name, so validate can read the calls) ----

async function detect($: EngineInterface): Promise<Platform> {
  if (S.platform) return S.platform
  const m = await $.session.machine()
  const found = new Map<string, boolean>()
  for (const p of ['/usr/bin/caffeinate', '/usr/bin/systemd-inhibit', '/bin/systemd-inhibit']) {
    if (m.sysname === 'Darwin' && p !== '/usr/bin/caffeinate') continue
    if (m.sysname === 'Linux' && p === '/usr/bin/caffeinate') continue
    found.set(p, await $.fs.exists(p).catch(() => false))
  }
  S.platform = platformOf(String(m.sysname || ''), p => found.get(p) === true)
  return S.platform
}

async function resolveRoot($: EngineInterface): Promise<string | null> {
  return stateRoot(await $.env.get('AGENTBAR_HOME'), await $.env.get('HOME'))
}

/** Other agents working on this machine, from state.d. Never throws. */
async function countOthers($: EngineInterface): Promise<number> {
  if (!S.root) return 0
  const dir = `${S.root}/state.d`
  let entries: { name: string; kind: string }[] = []
  try { entries = await $.fs.list(dir) } catch { return 0 }
  if (!Array.isArray(entries)) return 0
  const nowS = Math.floor((await $.clock.now()) / 1000)
  let n = 0
  let read = 0
  for (const ent of entries) {
    if (read >= MAX_ROWS) break
    if (!ent || ent.kind !== 'file' || typeof ent.name !== 'string' || !ent.name.endsWith('.json')) continue
    if (S.sessionId && ent.name === `${S.sessionId}.json`) continue  // our own: session.state says it
    read += 1
    let row: unknown
    try { row = JSON.parse(await $.fs.read(`${dir}/${ent.name}`)) } catch { continue }
    if (isLocalWork(row, nowS)) n += 1
  }
  return n
}

async function openHold($: EngineInterface, argv: string[]) {
  const now = await $.clock.now()
  const opened = await $.process.open({ argv })
  const hold: Hold = { token: opened.token, pid: opened.pid, since: now }
  S.hold = hold
  S.lastEnd = ''
  // A hold that ends by itself (refused, killed from outside) is noticed here:
  // caffeinate prints nothing, so the first piece read is its exit.
  void (async () => {
    let why = 'ended'
    try {
      while (true) {
        const piece: any = await $.process.read({ token: hold.token })
        if (piece && piece.exit) {
          const x = piece.exit
          why = x.signal ? `ended by ${x.signal}` : `exited with code ${x.code}`
          break
        }
      }
    } catch { /* the token ended */ }
    if (S.closing.has(hold.token)) { S.closing.delete(hold.token); return }
    if (S.hold === hold) {
      S.hold = null
      S.lastEnd = why
      showStatus($)
    }
  })().catch(() => {})
}

async function closeHold($: EngineInterface) {
  const h = S.hold
  if (!h) return
  S.hold = null
  S.closing.add(h.token)
  try { await $.process.close({ token: h.token }) } catch { /* already gone */ }
}

function showStatus($: EngineInterface) {
  if (!S.options.showStatus) return
  $.ui.status(S.hold ? statusLine(S.want) : undefined)
}

async function evaluate($: EngineInterface) {
  const now = await $.clock.now()
  S.want = decide({ status: S.status, waitingSince: S.waitingSince, now, others: S.others })
  if (S.want.hold && !S.hold) {
    const argv = holdArgv(await detect($), S.options.keepDisplayOn)
    if (argv) {
      try { await openHold($, argv) } catch (err) { S.lastEnd = `could not start: ${String((err as Error)?.message ?? err).slice(0, 120)}` }
    }
  } else if (!S.want.hold && S.hold) {
    await closeHold($)
  }
  showStatus($)
}

/** One evaluation at a time, in order: an open never races a close. */
function settle($: EngineInterface): Promise<void> {
  S.queue = S.queue.then(() => evaluate($)).catch(() => {})
  return S.queue
}

/** Re-evaluate the moment a wait reaches its cap, counted from when it began. */
function armWaitCap($: EngineInterface, now: number) {
  if (S.waitTimer) { S.waitTimer.cancel(); S.waitTimer = null }
  if (S.status !== 'waiting') return
  const due = Math.max(0, S.waitingSince + WAIT_CAP_MS - now) + 1
  S.waitTimer = $.clock.after(due, () => { S.waitTimer = null; void settle($) })
}

async function poll($: EngineInterface) {
  const n = await countOthers($)
  if (n !== S.others) { S.others = n; await settle($) }
}

async function start($: EngineInterface) {
  if (S.started) return
  S.started = true
  S.sessionId = safeId(await $.session.id().catch(() => ''))
  if (S.options.anyAgent) {
    S.root = await resolveRoot($)
    if (S.root) {
      S.pollTimer = $.clock.every(POLL_MS, () => { poll($).catch(() => {}) })
      await poll($)
    }
  }
}

async function onState($: EngineInterface, e: { status?: string }) {
  await start($)
  const status: Status = e.status === 'busy' || e.status === 'waiting' ? e.status : 'idle'
  const now = await $.clock.now()
  if (status === 'waiting' && S.status !== 'waiting') S.waitingSince = now
  S.status = status
  armWaitCap($, now)
  await settle($)
}

async function onEnd($: EngineInterface) {
  if (S.waitTimer) { S.waitTimer.cancel(); S.waitTimer = null }
  if (S.pollTimer) { S.pollTimer.cancel(); S.pollTimer = null }
  S.status = 'idle'
  S.others = 0
  S.started = false   // /clear carries on with no session.start: the next state restarts it
  await settle($)
  $.ui.status(undefined)
}

export function report(now: number): string {
  const p = S.platform
  const how = !p ? 'not checked yet'
    : p.kind === 'caffeinate' ? `caffeinate ${S.options.keepDisplayOn ? '-di' : '-i'} -w <Claude Code's pid> (macOS)`
    : p.kind === 'systemd-inhibit' ? `${p.path} --what=idle, ended with Claude Code (Linux)`
    : `none: ${p.why}`
  const lines: string[] = []
  if (S.hold) {
    const pid = S.hold.pid ? `, pid ${S.hold.pid}` : ''
    lines.push(`awake: holding since ${clock(S.hold.since)}${pid} — ${S.want.why}`)
    if (S.want.until !== undefined) lines.push(`  lets go at ${clock(S.want.until)} if nobody answers`)
  } else {
    lines.push(p && p.kind === 'none' ? `awake: cannot hold here — ${p.why}` : 'awake: not holding — the machine sleeps as usual')
  }
  if (S.lastEnd) lines.push(`  last hold: ${S.lastEnd}`)
  lines.push(`  how: ${how}`)
  lines.push(`  any agent: ${S.options.anyAgent ? (S.root ? `on, ${S.others} other working now` : 'on, but no AgentBar state root') : 'off'}`)
  void now
  return lines.join('\n')
}

// ---- Hooks --------------------------------------------------------------------

async function onStart($: EngineInterface) {
  await $.command.register({ name: 'awake', description: 'Is the machine being held awake, and why' })
  await start($)
  await detect($).catch(() => null)
}

async function onCommand($: EngineInterface) {
  await detect($).catch(() => null)
  return report(await $.clock.now())
}

export const register: Register = (on, options) => {
  S.options = {
    anyAgent: options?.anyAgent === true,
    keepDisplayOn: options?.keepDisplayOn === true,
    showStatus: options?.showStatus === true,
  }

  on('session.start', async ($, e, next) => {
    const r = await next(e)
    try { await onStart($) } catch { /* bookkeeping only */ }
    return r
  }).catch(($, e, next) => next(e))

  on('session.state', async ($, e, next) => {
    const r = await next(e)
    try { await onState($, e) } catch { /* bookkeeping only */ }
    return r
  }).catch(($, e, next) => next(e))

  on('session.end', async ($, e, next) => {
    try { await onEnd($) } catch { /* the engine ends the child at exit anyway */ }
    return next(e)
  }).catch(($, e, next) => next(e))

  on('command.run', { command: 'awake' }, async ($, e) => ({
    text: await onCommand($).catch(() => 'awake: could not read its own state'),
    isTextDisplayOnly: true as const,
  }))
}
