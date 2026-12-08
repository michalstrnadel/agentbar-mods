import type { On } from 'claude-code'
import { mock } from 'claude-code/testing'

/**
 * Everything beneath the mod, in memory: files, a mocked clock, the pane's seat, and
 * a record of what the mod asked the host to do. Nothing touches the real disk.
 */
export type World = {
  files: Map<string, string>
  reads: string[]
  opens: unknown[]
  closes: unknown[]
  commands: string[]
  status: (string | undefined)[]
  invalidations: { count: number }
  placed: { value: boolean }
  shown: { value: boolean }
  clock: ReturnType<typeof mock.clock>
}

export const START = 1_791_146_000_000
export const SESSION = { cwd: '/work/api', surface: 'terminal', isInteractive: true } as const

export function worldOf(on: On, options: { env?: Record<string, string>; files?: Record<string, string>; placed?: boolean; ownCompact?: boolean } = {}): World {
  const w: World = {
    files: new Map(Object.entries(options.files ?? {})),
    reads: [],
    opens: [],
    closes: [],
    commands: [],
    status: [],
    invalidations: { count: 0 },
    placed: { value: options.placed ?? true },
    shown: { value: options.placed ?? true },
    clock: mock.clock(on, { now: START }),
  }
  mock.env(on, options.env ?? { HOME: '/Users/me', COLORTERM: 'truecolor' })

  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('session.end', ($, e) => ({ sessionId: e.sessionId }) as never)
  on('turn.start', ($, e) => ({ turnId: e.turnId }) as never)
  on('turn.complete', ($, e) => ({ text: e.answer }))
  on('session.state', ($, e) => ({ status: e.status }))
  if (!options.ownCompact) on('session.compact', () => ({ skip: 'test' }) as never)
  on('command.run', () => ({ text: '' }) as never)
  on('command.register', ($, e) => { w.commands.push(e.name); return { value: { command: e.name } } as never })
  on('ui.open', ($, e) => { w.opens.push(e); return { value: w.placed.value ? { isPlaced: true } : { isPlaced: false, reason: 'narrow' } } as never })
  on('ui.close', ($, e) => { w.closes.push(e); return { value: undefined } as never })
  on('ui.panes', () => ({ value: [{ id: 'clawd', title: 'Clawd', isShown: w.shown.value, isFocused: false, isPlaced: w.placed.value }] }) as never)
  on('ui.status', ($, e) => { w.status.push(e.text); return { value: undefined } })
  on('ui.invalidate', () => { w.invalidations.count += 1; return { value: undefined } })
  on('fs.read', ($, e) => {
    w.reads.push(e.path)
    const text = w.files.get(e.path)
    return text === undefined ? { deny: `ENOENT ${e.path}` } : { value: text }
  })
  on('fs.list', ($, e) => {
    const prefix = `${e.path}/`
    const names = [...w.files.keys()]
      .filter(p => p.startsWith(prefix) && !p.slice(prefix.length).includes('/'))
      .map(p => p.slice(prefix.length))
    if (names.length === 0) return { deny: `ENOENT ${e.path}` }
    return { value: names.map(name => ({ name, kind: 'file' as const, size: 1, isLink: false })) }
  })
  return w
}

/** The pane as the terminal asks for it. */
export const PANE = {
  component: 'Pane' as const,
  surface: 'terminal' as const,
  requestId: 'clawd',
  plugin: 'clawd',
  viewport: { columns: 160, rows: 40, isFullscreen: true },
  props: {
    title: 'Clawd', isFocused: false, bodyColumns: 30, placement: 'dock',
    scroll: { offset: 0, bodyRows: 10 }, view: {},
  },
} as never

/** A drawn tree's text, row by row where it can tell. */
export function textOf(tree: unknown): string {
  if (typeof tree === 'string' || typeof tree === 'number') return String(tree)
  if (Array.isArray(tree)) return tree.map(textOf).join('')
  if (typeof tree !== 'object' || !tree) return ''
  const props: any = Reflect.get(tree, 'props') ?? {}
  return textOf(Reflect.get(tree, 'children') ?? props.children ?? [])
}

/** The caption under the crab: the last dim line, and the line naming the session. */
export function captionOf(tree: unknown): string {
  const kids: unknown[] = (Reflect.get(tree as object, 'children') as unknown[]) ?? []
  return kids.slice(1).map(textOf).join(' | ')
}

/** Every colour a tree paints. */
export function coloursOf(tree: unknown, out: Set<string> = new Set()): Set<string> {
  if (Array.isArray(tree)) { tree.forEach(t => coloursOf(t, out)); return out }
  if (typeof tree !== 'object' || !tree) return out
  const props: any = Reflect.get(tree, 'props') ?? {}
  for (const c of [props.color, props.backgroundColor]) if (typeof c === 'string') out.add(c)
  coloursOf(Reflect.get(tree, 'children') ?? props.children, out)
  return out
}

/** A state.d row, as AgentBar's hooks write one. */
export function rowOf(fields: Record<string, unknown>): string {
  return JSON.stringify({
    agent: 'codex', state: 'permission', label: 'Approve command', project: 'api',
    cwd: '/work/api', sessionId: 'x', entrypoint: 'cli', pid: 0, started: true,
    ts: Math.floor(START / 1000), ...fields,
  })
}
