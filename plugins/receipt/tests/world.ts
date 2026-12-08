import type { On } from 'claude-code'
import { mock } from 'claude-code/testing'

/**
 * Everything beneath the mod, in memory: a filesystem whose files carry versions
 * (so a conditional write can miss), the session's identity, a mocked clock.
 * Nothing here touches the real disk.
 */
export type World = {
  files: Map<string, string>
  versions: Map<string, number>
  writes: { path: string; text: string }[]
  clock: ReturnType<typeof mock.clock>
  failWrites: { value: boolean }
  /** Runs once, inside the next conditional write, before it checks the version: another session writing first. */
  race: { value: null | (() => void) }
}

export type WorldOptions = {
  env?: Record<string, string>
  files?: Record<string, string>
  sessionId?: string
}

/** Tuesday 8 December 2026, 15:00 UTC. */
export const NOW = Date.UTC(2026, 11, 8, 15, 0, 0)
export const HOME = '/Users/me'
export const ROOT = `${HOME}/.agentbar`
export const SESSION = { cwd: '/work/api', surface: 'terminal', isInteractive: true } as const

export function worldOf(on: On, options: WorldOptions = {}): World {
  const world: World = {
    files: new Map(Object.entries(options.files ?? {})),
    versions: new Map(),
    writes: [],
    clock: mock.clock(on, { now: NOW }),
    failWrites: { value: false },
    race: { value: null },
  }
  for (const p of world.files.keys()) world.versions.set(p, 1)
  mock.env(on, options.env ?? { HOME })

  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('session.end', ($, e) => ({ sessionId: e.sessionId }))
  on('session.id', () => ({ value: options.sessionId ?? 'sess-1' }))
  on('session.cwd', () => ({ value: '/work/api' }))
  on('command.register', () => ({ value: undefined }) as never)
  on('fs.read', ($, e) => {
    const text = world.files.get(e.path)
    if (text === undefined) return { deny: `${e.path} failed: ENOENT` }
    if (e.offset === undefined && e.length === undefined) return { value: text }
    const from = e.offset ?? 0
    return { value: text.slice(from, e.length === undefined ? undefined : from + e.length) }
  })
  on('fs.stat', ($, e) => {
    const text = world.files.get(e.path)
    if (text === undefined) return { deny: `${e.path} failed: ENOENT` }
    return { value: { kind: 'file', size: text.length, mtimeMs: NOW, isLink: false, version: world.versions.get(e.path) ?? 1 } as never }
  })
  on('fs.write', ($, e) => {
    if (world.failWrites.value) return { deny: 'disk full' }
    if (e.ifVersion !== undefined && world.race.value) {
      const r = world.race.value
      world.race.value = null
      r()
    }
    const current = world.files.has(e.path) ? world.versions.get(e.path) ?? 1 : 0
    if (e.ifVersion !== undefined && e.ifVersion !== current) {
      return { value: { isSet: false, version: current } as never }
    }
    world.files.set(e.path, e.text)
    world.versions.set(e.path, current + 1)
    world.writes.push({ path: e.path, text: e.text })
    return { value: (e.ifVersion !== undefined ? { isSet: true, version: current + 1 } : undefined) as never }
  })
  return world
}

/** The rows of a receipt file, parsed. */
export function rowsOf(world: World, path: string): any[] {
  const text = world.files.get(path)
  return text === undefined ? [] : text.trim().split('\n').map(l => JSON.parse(l))
}

/** One line of AgentBar's ledger. */
export function ledgerLine(fields: Record<string, unknown>): string {
  return JSON.stringify({
    v: 1, ts: Math.floor(NOW / 1000) - 600, agent: 'claude', sessionId: 'sess-9', project: 'api', cwd: '/work/api',
    tool: 'Bash', shape: 'bash:git push', display: 'Bash: git push origin main', decision: 'allow', waited: 4,
    via: 'app', rule: '', would: '', ...fields,
  })
}

/** A command's output row for the CommandOutput drawing. */
export function outputRow(command: string, text: string) {
  return {
    component: 'CommandOutput' as const,
    surface: 'terminal' as const,
    requestId: 'cmd-1',
    viewport: { columns: 100, rows: 40, isFullscreen: true },
    props: { command, args: '', text, isErrored: false },
  }
}

export function textOf(tree: unknown): string {
  if (typeof tree === 'string' || typeof tree === 'number') return String(tree)
  if (Array.isArray(tree)) return tree.map(textOf).join('')
  if (typeof tree !== 'object' || !tree) return ''
  const props: any = Reflect.get(tree, 'props') ?? {}
  return textOf(Reflect.get(tree, 'children') ?? props.children ?? [])
}
