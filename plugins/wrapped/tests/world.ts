import type { On } from 'claude-code'
import { mock } from 'claude-code/testing'

/**
 * Everything beneath the mod, in memory: a filesystem with directories, sizes and
 * times, a store, a clock, a clipboard. Nothing here touches the real disk: every
 * `$.fs` call is answered from `files`.
 */
export type World = {
  files: Map<string, string>
  mtimes: Map<string, number>
  reads: string[]
  writes: { path: string; text: string }[]
  copies: string[]
  clock: ReturnType<typeof mock.clock>
}

export type WorldOptions = {
  env?: Record<string, string>
  files?: Record<string, string>
  mtimes?: Record<string, number>
  store?: Record<string, unknown>
  clipboard?: boolean
}

/** Tuesday 8 December 2026, 15:00 UTC. */
export const NOW = Date.UTC(2026, 11, 8, 15, 0, 0)
export const HOME = '/Users/me'
export const SESSION = { cwd: '/work/api', surface: 'terminal', isInteractive: true } as const

/** UTF-8 bytes of a string and back, without an encoder: the test runs where the mod runs. */
export function utf8(s: string): number[] {
  const out: number[] = []
  for (const ch of s) {
    const c = ch.codePointAt(0)!
    if (c < 0x80) out.push(c)
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63))
    else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63))
    else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63))
  }
  return out
}

/** Bytes back to text; a cut character at either edge becomes U+FFFD, as the engine reads it. */
export function decode(bytes: number[]): string {
  let out = ''
  let i = 0
  while (i < bytes.length) {
    const b = bytes[i]!
    const n = b < 0x80 ? 1 : b >= 0xf0 ? 4 : b >= 0xe0 ? 3 : b >= 0xc0 ? 2 : 0
    if (n === 0 || i + n > bytes.length) { out += '�'; i++; continue }
    let c = n === 1 ? b : b & (0xff >> (n + 1))
    for (let k = 1; k < n; k++) c = (c << 6) | (bytes[i + k]! & 63)
    out += String.fromCodePoint(c)
    i += n
  }
  return out
}

/** `readRange` over a string, in bytes, the way `$.fs.read(path, { offset, length })` answers. */
export const ranged = (text: string) => {
  const bytes = utf8(text)
  return { size: bytes.length, read: async (offset: number, length: number) => decode(bytes.slice(offset, offset + length)) }
}

export function worldOf(on: On, options: WorldOptions = {}): World {
  const world: World = {
    files: new Map(Object.entries(options.files ?? {})),
    mtimes: new Map(Object.entries(options.mtimes ?? {})),
    reads: [],
    writes: [],
    copies: [],
    clock: mock.clock(on, { now: NOW }),
  }
  mock.env(on, options.env ?? { HOME })
  mock.store(on, options.store ?? {})

  const isDir = (path: string) => [...world.files.keys()].some(p => p.startsWith(`${path}/`))
  const mtime = (path: string) => world.mtimes.get(path) ?? NOW - 3600_000

  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: undefined }) as never)
  on('fs.read', ($, e) => {
    const text = world.files.get(e.path)
    if (text === undefined) return { deny: `ENOENT ${e.path}` }
    world.reads.push(e.path)
    if (e.offset === undefined && e.length === undefined) return { value: text }
    const bytes = utf8(text)
    const from = e.offset ?? 0
    return { value: decode(bytes.slice(from, e.length === undefined ? undefined : from + e.length)) }
  })
  on('fs.list', ($, e) => {
    const prefix = `${e.path.replace(/\/+$/, '')}/`
    const names = new Set<string>()
    for (const p of world.files.keys()) if (p.startsWith(prefix)) names.add(p.slice(prefix.length).split('/')[0]!)
    if (names.size === 0) return { deny: `ENOENT ${e.path}` }
    return {
      value: [...names].sort().map(name => {
        const path = prefix + name
        const file = world.files.get(path)
        return file !== undefined
          ? { name, kind: 'file' as const, size: utf8(file).length, mtimeMs: mtime(path), isLink: false }
          : { name, kind: 'dir' as const, size: 0, mtimeMs: 0, isLink: false }
      }),
    }
  })
  on('fs.stat', ($, e) => {
    const file = world.files.get(e.path)
    if (file !== undefined) {
      return { value: { kind: 'file' as const, size: utf8(file).length, mtimeMs: mtime(e.path), isLink: false, version: 1, realPath: e.path } as never }
    }
    if (isDir(e.path)) return { value: { kind: 'dir' as const, size: 0, mtimeMs: 0, isLink: false, version: 1, realPath: e.path } as never }
    return { deny: `${e.path} failed: ENOENT` }
  })
  on('fs.exists', ($, e) => ({ value: world.files.has(e.path) || isDir(e.path) }))
  on('fs.write', ($, e) => {
    world.files.set(e.path, e.text)
    world.writes.push({ path: e.path, text: e.text })
    return { value: undefined }
  })
  on('ui.copy', ($, e) => {
    if (options.clipboard === false) return { value: { isCopied: false, reason: 'no-clipboard' } as never }
    world.copies.push(e.text)
    return { value: { isCopied: true } as never }
  })
  return world
}

// ---- Fixtures: what each agent writes -------------------------------------------------

const iso = (t: number) => new Date(t * 1000).toISOString()

/** A day of December 2026 at an hour, UTC, in Unix seconds. */
export const at = (day: number, hour: number, minute = 0) => Date.UTC(2026, 11, day, hour, minute) / 1000

/** Claude Code transcript lines: a prompt, then `steps` assistant steps a minute apart. */
export function claudeTurn(t: number, steps: number, opts: { cwd?: string; edit?: string; sidechain?: boolean } = {}): string[] {
  const cwd = opts.cwd ?? '/work/api'
  const side = opts.sidechain ? ',"isSidechain":true' : ''
  const lines = [
    `{"parentUuid":null${side},"cwd":${JSON.stringify(cwd)},"type":"user","message":{"role":"user","content":"fix the build"},"uuid":"u${t}","timestamp":"${iso(t)}"}`,
  ]
  for (let i = 1; i <= steps; i++) {
    const tool = opts.edit && i === 1
      ? `[{"type":"tool_use","id":"toolu_${t}","name":"Edit","input":{"file_path":${JSON.stringify(opts.edit)},"old_string":"a","new_string":"b"}}]`
      : `[{"type":"text","text":"working \\"timestamp\\":\\"2001-01-01T00:00:00Z\\""}]`
    lines.push(`{"parentUuid":"u${t}"${side},"type":"assistant","message":{"role":"assistant","content":${tool}},"uuid":"a${t}${i}","timestamp":"${iso(t + i * 60)}"}`)
    lines.push(`{"parentUuid":"a${t}${i}"${side},"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_${t}","content":"ok"}]},"uuid":"r${t}${i}","timestamp":"${iso(t + i * 60 + 5)}"}`)
  }
  return lines
}

/** A Codex rollout: session_meta, then per turn a user_message, steps, task_complete. */
export function codexRollout(id: string, cwd: string, turns: { t: number; steps: number; patch?: string }[]): string {
  const lines = [`{"timestamp":"${iso(turns[0]!.t - 5)}","type":"session_meta","payload":{"id":"${id}","timestamp":"${iso(turns[0]!.t - 5)}","cwd":${JSON.stringify(cwd)},"originator":"codex_cli_rs","base_instructions":{"text":"You are Codex. \\"cwd\\":\\"/nope\\""}}}`]
  for (const { t, steps, patch } of turns) {
    lines.push(`{"timestamp":"${iso(t)}","type":"event_msg","payload":{"type":"task_started","turn_id":"x"}}`)
    lines.push(`{"timestamp":"${iso(t)}","type":"event_msg","payload":{"type":"user_message","message":"ship it"}}`)
    for (let i = 1; i <= steps; i++) {
      if (patch && i === 1) {
        lines.push(`{"timestamp":"${iso(t + 30)}","type":"response_item","payload":{"type":"custom_tool_call","name":"apply_patch","input":"*** Begin Patch\\n*** Update File: ${patch}\\n@@\\n-a\\n+b\\n*** Add File: docs/new.md\\n+hi\\n*** End Patch"}}`)
      }
      lines.push(`{"timestamp":"${iso(t + i * 60)}","type":"response_item","payload":{"type":"message","role":"assistant","content":[]}}`)
    }
    lines.push(`{"timestamp":"${iso(t + steps * 60 + 10)}","type":"event_msg","payload":{"type":"task_complete","turn_id":"x"}}`)
  }
  return lines.join('\n') + '\n'
}

/** A Gemini CLI chat log, the JSON form: a user message, then `steps` replies a minute apart. */
export function geminiChat(id: string, turns: { t: number; steps: number; edit?: string }[]): string {
  const messages: unknown[] = []
  for (const { t, steps, edit } of turns) {
    messages.push({ id: `u${t}`, timestamp: iso(t), type: 'user', content: [{ text: 'tidy the copy' }] })
    for (let i = 1; i <= steps; i++) {
      messages.push({
        id: `g${t}${i}`, timestamp: iso(t + i * 60), type: 'gemini', content: '',
        toolCalls: edit && i === 1 ? [{ name: 'replace', args: { file_path: edit } }] : [],
      })
    }
  }
  return JSON.stringify({ sessionId: id, projectHash: 'f'.repeat(64), startTime: iso(turns[0]!.t), messages })
}

/** One history.jsonl line, as AgentBar writes it. */
export function historyLine(fields: Record<string, unknown>): string {
  return JSON.stringify({ v: 1, agent: 'cursor', sessionId: 'cur-1', project: 'site', cwd: '/work/site', state: 'done', decayed: false, startedAt: at(7, 9), endedAt: at(7, 11), ...fields })
}

/** `n` turns of `steps` minutes, one a day at noon from December `firstDay`. */
export const daily = (firstDay: number, n: number, steps: number) =>
  Array.from({ length: n }, (_, i) => ({ t: at(firstDay + i, 12), steps }))

/** A command's output row for the CommandOutput drawing. */
export function outputRow(command: string, text: string, columns = 100) {
  return {
    component: 'CommandOutput' as const,
    surface: 'terminal' as const,
    requestId: 'cmd-1',
    viewport: { columns, rows: 40, isFullscreen: true },
    props: { command, args: '', text, isErrored: false },
  }
}

/** A drawn tree's text, row by row. */
export function textOf(tree: unknown): string {
  if (typeof tree === 'string' || typeof tree === 'number') return String(tree)
  if (Array.isArray(tree)) return tree.map(textOf).join('')
  if (typeof tree !== 'object' || !tree) return ''
  const props: any = Reflect.get(tree, 'props') ?? {}
  return textOf(Reflect.get(tree, 'children') ?? props.children ?? [])
}

/** Every `color` in a drawn tree. */
export function colorsOf(tree: unknown, out: string[] = []): string[] {
  if (Array.isArray(tree)) { tree.forEach(t => colorsOf(t, out)); return out }
  if (typeof tree !== 'object' || !tree) return out
  const props: any = Reflect.get(tree, 'props') ?? tree
  if (typeof props.color === 'string') out.push(props.color)
  colorsOf(Reflect.get(tree, 'children') ?? props.children ?? [], out)
  return out
}
