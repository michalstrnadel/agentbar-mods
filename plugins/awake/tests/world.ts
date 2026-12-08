import type { On } from 'claude-code'
import { mock } from 'claude-code/testing'

/**
 * Everything beneath the mod, in memory: the machine, a filesystem, a mocked
 * clock, and the children the mod held open. Nothing touches the real disk, and
 * nothing real is started: `process.open` is answered here.
 */
export type World = {
  files: Map<string, string>
  opens: (readonly string[])[]
  closes: number
  /** Held children still running. */
  live: number
  lists: number
  reads: number
  statuses: (string | undefined)[]
  clock: ReturnType<typeof mock.clock>
  /** Ends the newest held child from outside, as a kill or a refusal would. */
  exit: (exit: { code: number | null; signal: string | null }) => void
  failOpen: { value: boolean }
}

export const START = Date.UTC(2026, 11, 8, 13, 0, 0)
export const SESSION = { cwd: '/work/api', surface: 'terminal', isInteractive: true } as const
export const ROOT = '/Users/me/.agentbar'

export type WorldOptions = {
  sysname?: string
  installed?: string[]
  env?: Record<string, string>
  files?: Record<string, string>
}

export function worldOf(on: On, options: WorldOptions = {}): World {
  const waiting = new Map<string, (piece: unknown) => void>()
  const ended = new Set<string>()
  let n = 0
  const end = (token: string, exit: { code: number | null; signal: string | null }) => {
    if (ended.has(token)) return
    ended.add(token)
    world.live -= 1
    waiting.get(token)?.({ exit })
    waiting.delete(token)
  }
  const world: World = {
    files: new Map(Object.entries(options.files ?? {})),
    opens: [],
    closes: 0,
    live: 0,
    lists: 0,
    reads: 0,
    statuses: [],
    clock: mock.clock(on, { now: START }),
    exit: exit => {
      const last = [...waiting.keys()].pop()
      if (last) end(last, exit)
    },
    failOpen: { value: false },
  }
  const installed = new Set(options.installed ?? ['/usr/bin/caffeinate'])

  mock.env(on, options.env ?? { HOME: '/Users/me' })

  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('session.state', ($, e) => ({ status: e.status }))
  on('session.end', ($, e) => ({ sessionId: e.sessionId }))
  on('session.id', () => ({ value: 'sess-1' }))
  on('session.machine', () => ({
    value: { sysname: options.sysname ?? 'Darwin', release: '27.2.0', machine: 'arm64', packageManagers: [], runtimes: [] },
  }))
  on('command.register', () => ({ value: { command: 'awake' } as never }))
  on('fs.exists', ($, e) => ({ value: installed.has(e.path) }))
  on('fs.list', ($, e) => {
    world.lists += 1
    const prefix = `${e.path}/`
    const names = [...world.files.keys()]
      .filter(p => p.startsWith(prefix) && !p.slice(prefix.length).includes('/'))
      .map(p => p.slice(prefix.length))
    if (names.length === 0) return { deny: `ENOENT ${e.path}` }
    return { value: names.map(name => ({ name, kind: 'file' as const, size: 1, isLink: false })) as never }
  })
  on('fs.read', ($, e) => {
    world.reads += 1
    const text = world.files.get(e.path)
    return text === undefined ? { deny: `ENOENT ${e.path}` } : { value: text }
  })
  on('ui.status', ($, e) => {
    world.statuses.push(e.text)
    return { value: undefined }
  })
  on('process.open', ($, e) => {
    if (world.failOpen.value) return { deny: 'spawn failed' }
    n += 1
    world.opens.push(e.argv)
    world.live += 1
    return { value: { token: `child-${n}` as never, pid: 4000 + n } }
  })
  // The engine mints the token the mod holds; read and close see that one. A
  // held child prints nothing, so its first piece is its exit.
  on('process.read', ($, e) => new Promise(resolve => {
    const token = String(e.token)
    if (ended.has(token)) return resolve({ value: { exit: { code: 0, signal: null } } })
    waiting.set(token, piece => resolve({ value: piece as never }))
  }))
  on('process.close', ($, e) => {
    const token = String(e.token)
    world.closes += 1
    end(token, { code: null, signal: 'SIGTERM' })
    return { value: undefined }
  })

  return world
}

/** A state.d row as AgentBar's hooks write one. */
export function rowOf(fields: Record<string, unknown>): string {
  return JSON.stringify({
    agent: 'codex', state: 'thinking', label: '', project: 'api', cwd: '/work/api',
    sessionId: 'x', entrypoint: 'cli', pid: 0, started: true, ts: Math.floor(START / 1000), ...fields,
  })
}
