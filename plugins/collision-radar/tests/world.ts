import type { On } from 'claude-code'
import { mock } from 'claude-code/testing'

/**
 * Everything beneath the mod, in memory: files and folders (with symbolic links
 * between folders), the session's identity, a mocked clock, the processes `ps`
 * reports alive, and a record of what the mod asked the host to do. Nothing here
 * touches the real disk or the real ~/.agentbar.
 */
export type World = {
  files: Map<string, string>
  dirs: Set<string>
  links: Map<string, string>
  writes: { path: string; text: string }[]
  reads: number
  lists: number
  runs: (readonly string[])[]
  invalidations: number
  clock: ReturnType<typeof mock.clock>
  sessionId: { value: string }
  alive: Set<number>
  toolAnswer: { value: unknown }
}

export type WorldOptions = {
  env?: Record<string, string>
  files?: Record<string, string>
  dirs?: string[]
  links?: Record<string, string>
  sessionId?: string
  app?: boolean
  alive?: number[]
}

export const START = 1_791_146_000_000
export const T = Math.floor(START / 1000)
export const ROOT = '/Users/me/.agentbar'
export const SESSION = { cwd: '/work/api', surface: 'terminal', isInteractive: true } as const

export function worldOf(on: On, options: WorldOptions = {}): World {
  const world: World = {
    files: new Map(Object.entries(options.files ?? {})),
    dirs: new Set(['/', '/work', '/work/api', ...(options.dirs ?? [])]),
    links: new Map(Object.entries(options.links ?? {})),
    writes: [],
    reads: 0,
    lists: 0,
    runs: [],
    invalidations: 0,
    clock: mock.clock(on, { now: START }),
    sessionId: { value: options.sessionId ?? 'sess-1' },
    alive: new Set(options.alive ?? []),
    toolAnswer: { value: { result: 'ok', text: 'ok' } },
  }
  if (options.app !== false) world.files.set('/Applications/AgentBar.app', '').set('/usr/bin/open', '')

  // Where a path lands: each linked folder prefix swapped for its target.
  const resolve = (p: string): string => {
    for (let n = 0; n < 8; n++) {
      const hit = [...world.links].find(([from]) => p === from || p.startsWith(from + '/'))
      if (!hit) return p
      p = hit[1] + p.slice(hit[0].length)
    }
    return p
  }
  const isDir = (r: string) => world.dirs.has(r) || [...world.files.keys()].some(k => k.startsWith(r + '/'))
  const there = (p: string) => { const r = resolve(p); return world.files.has(r) || isDir(r) }

  mock.env(on, options.env ?? { HOME: '/Users/me' })

  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('session.end', ($, e) => ({ sessionId: e.sessionId }))
  on('turn.complete', ($, e) => ({ text: e.answer }))
  on('prompt.submit', ($, e) => ({ text: e.text }) as never)
  on('session.id', () =>
    world.sessionId.value ? { value: world.sessionId.value } : { deny: 'no session yet' })
  on('session.cwd', () => ({ value: '/work/api' }))

  on('tool.call', () => world.toolAnswer.value as never)

  on('fs.write', ($, e) => {
    world.files.set(e.path, e.text)
    world.writes.push({ path: e.path, text: e.text })
    return { value: undefined }
  })
  on('fs.rename', ($, e) => {
    const text = world.files.get(e.from)
    if (text === undefined) return { deny: `ENOENT ${e.from}` }
    world.files.delete(e.from)
    world.files.set(e.to, text)
    return { value: undefined }
  })
  on('fs.remove', ($, e) => {
    if (!world.files.has(e.path)) return { deny: `ENOENT ${e.path}` }
    world.files.delete(e.path)
    return { value: undefined }
  })
  on('fs.read', ($, e) => {
    world.reads += 1
    const text = world.files.get(resolve(e.path))
    return text === undefined ? { deny: `ENOENT ${e.path}` } : { value: text }
  })
  on('fs.list', ($, e) => {
    world.lists += 1
    const prefix = `${e.path}/`
    const names = [...world.files.keys()]
      .filter(p => p.startsWith(prefix) && !p.slice(prefix.length).includes('/'))
      .map(p => p.slice(prefix.length))
    if (names.length === 0) return { deny: `ENOENT ${e.path}` }
    return { value: names.map(name => ({ name, kind: 'file' as const, size: 1, mtimeMs: 0, isLink: false })) }
  })
  on('fs.exists', ($, e) => ({ value: there(e.path) }))
  on('fs.stat', ($, e): any => {
    if (!there(e.path)) return { deny: `stat ${e.path} failed: ENOENT` }
    const r = resolve(e.path)
    return {
      value: {
        kind: world.files.has(r) ? 'file' : 'dir', size: 1, mtimeMs: 0, isLink: r !== e.path,
        ...(e.resolve ? { realPath: r } : {}),
      },
    }
  })
  on('ui.invalidate', () => {
    world.invalidations += 1
    return { value: undefined }
  })
  on('process.run', ($, e): any => {
    world.runs.push(e.argv)
    if (e.argv[0] === '/bin/ps') {
      const asked = String(e.argv[e.argv.length - 1]).split(',').map(Number)
      const found = asked.filter(p => world.alive.has(p))
      return { value: { exitCode: found.length ? 0 : 1, stdout: found.map(p => `  ${p}\n`).join(''), stderr: '' } }
    }
    return { value: { exitCode: 0, stdout: '', stderr: '' } }
  })

  return world
}

/** A state.d row, as the AgentBar hooks write one. */
export function rowOf(fields: Record<string, unknown>): string {
  return JSON.stringify({
    agent: 'codex', state: 'tool', label: '', project: 'api-server', cwd: '/work/api',
    sessionId: 'x', entrypoint: 'cli', pid: 0, started: true, ts: T, ...fields,
  })
}

/** A radar.d heartbeat, as another collision-radar instance writes one. */
export function beatOf(fields: Record<string, unknown>): string {
  return JSON.stringify({
    v: 1, agent: 'claude', session_id: 'x', state: 'thinking', ts: T, project: 'api', cwd: '/work/api',
    edits: [], ...fields,
  })
}

export const edit = (file_path: string, id = 'toolu_1') =>
  ({ tool: 'Edit', file_path, old_string: 'a', new_string: 'b', tool_use_id: id }) as never

/** The AbovePrompt band on a terminal `columns` wide. */
export function bandAt(columns = 100, hasSurvey = false) {
  return {
    component: 'AbovePrompt' as const,
    surface: 'terminal' as const,
    requestId: 'above-prompt',
    plugin: 'collision-radar',
    viewport: { columns, rows: 40, isFullscreen: true },
    props: {
      hasSurvey, isCollapsed: false, isWorking: false, maxRows: 6, bodyColumns: columns,
      scroll: { offset: 0, bodyRows: 5 }, view: {},
    },
  }
}

export function textOf(tree: unknown): string {
  if (typeof tree === 'string' || typeof tree === 'number') return String(tree)
  if (Array.isArray(tree)) return tree.map(textOf).join('')
  if (typeof tree !== 'object' || !tree) return ''
  const props: any = Reflect.get(tree, 'props') ?? {}
  const label = typeof props.label === 'string' ? props.label : ''
  return `${label}${textOf(Reflect.get(tree, 'children') ?? props.children ?? [])}`
}

export function unstamped(tree: unknown): unknown {
  if (typeof tree !== 'object' || !tree || Array.isArray(tree)) return tree
  const { part, ...rest } = tree as { part?: { plugin?: string } }
  return part && part.plugin === 'test' && Object.keys(part).length === 1 ? rest : tree
}
