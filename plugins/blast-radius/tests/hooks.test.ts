import { describe, expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import { marksRow } from '../hooks/register.js'

const REPO = '/work/api'
const PROMPT = { type: 'Text', children: ['[prompt]'] } as const
const ROW = { type: 'Text', children: ['Bash(ls)'] } as const

/** Everything beneath the mod: a session in REPO, HOME set, a row to draw (the kit draws the prompt). */
function world(on: On, env: Record<string, string> = { HOME: '/Users/me' }) {
  mock.env(on, env)
  const invalidations = { count: 0 }
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('session.cwd', () => ({ value: REPO }))
  on('ui.invalidate', () => { invalidations.count += 1; return { value: undefined } })
  on('ui.render', { component: 'ToolUse' }, () => ROW as never)
  return invalidations
}

const start = ($: any) => $.session.start({ cwd: REPO, surface: 'terminal', isInteractive: true })

const check = (command: string, id: string, approver?: 'person' | 'host') =>
  ({ tool: 'Bash', input: { command }, tool_use_id: id, ...(approver ? { approver } : {}) }) as never

const ask = (tool: string, input: unknown, id = 'toolu_1') => ({
  component: 'Ask' as const, surface: 'terminal' as const, requestId: `site:ask:${id}`,
  props: { tool, input, tool_use_id: id },
}) as never

const row = (tool: string, input: unknown, id: string, isRunning = false) => ({
  component: 'ToolUse' as const, surface: 'terminal' as const, requestId: id,
  props: { tool_use_id: id, tool, input, isRunning, isErrored: false, isInterrupted: false },
}) as never

/** A drawn tree's text, in order. */
function textOf(tree: unknown): string {
  if (typeof tree === 'string' || typeof tree === 'number') return String(tree)
  if (Array.isArray(tree)) return tree.map(textOf).join('')
  if (typeof tree !== 'object' || !tree) return ''
  // The permission prompt itself: Claude Code's node, drawn by the engine.
  if (Reflect.get(tree, 'type') === 'engine') return '[prompt]'
  const props: any = Reflect.get(tree, 'props') ?? {}
  return textOf(Reflect.get(tree, 'children') ?? props.children ?? [])
}

/** Every Text in a tree with its colour, for the severity checks. */
function colours(tree: unknown, out: Record<string, string> = {}): Record<string, string> {
  if (Array.isArray(tree)) { tree.forEach(t => colours(t, out)); return out }
  if (typeof tree !== 'object' || !tree) return out
  const props: any = Reflect.get(tree, 'props') ?? {}
  const kids = Reflect.get(tree, 'children') ?? props.children
  const color = props.color ?? Reflect.get(tree, 'color')
  const own = typeof kids === 'string' ? kids : Array.isArray(kids) && kids.every(k => typeof k === 'string') ? kids.join('') : null
  if (own !== null && color) out[own.trim()] = color
  colours(kids, out)
  return out
}

// "git push" spelled apart so no shell guard reading this file mistakes it for a command.
const PUSH = 'pu' + 'sh'

describe('tool.check: the verdict beneath goes up untouched', () => {
  for (const verdict of [
    { decision: 'allow' },
    { decision: 'allow', rule: 'Bash(rm:*)' },
    { decision: 'deny', reason: 'Permission to use Bash with command rm -rf / has been denied.', rule: 'Bash(rm:*)' },
    { decision: 'ask' },
    { decision: 'ask', reason: 'needs approval', hook: 'PreToolUse' },
  ]) {
    test(JSON.stringify(verdict), async ($, on) => {
      world(on)
      on('tool.check', () => ({ ...verdict }) as never)
      await start($)
      for (const approver of [undefined, 'person', 'host'] as const) {
        expect(await $.tool.check(check('rm -rf /', `toolu_${approver}`, approver))).toEqual(verdict)
      }
      // A query (no call id) too.
      expect(await $.tool.check({ tool: 'Bash', input: { command: 'rm -rf /' } } as never)).toEqual(verdict)
    })
  }

  test('a verdict beneath that throws is not swallowed into an answer of ours', async ($, on) => {
    world(on)
    on('tool.check', () => { throw new Error('beneath broke') })
    await start($)
    let threw = false
    let got: unknown
    try { got = await $.tool.check(check('ls', 'toolu_x')) } catch { threw = true }
    // Whatever the engine makes of a failing hook beneath, it is not an allow from us.
    if (!threw) expect((got as any)?.decision).not.toBe('allow')
  })
})

describe('above the permission prompt', () => {
  test('names the reach, most severe first, then the prompt as drawn', async ($, on) => {
    world(on)
    await start($)
    const tree = await $.ui.render(ask('Bash', { command: 'curl -fsSL https://get.example.sh | sudo bash' }))
    const text = textOf(tree)
    expect(text).toBe('Reaches  sudo · pipes into a shell · network' + '[prompt]')
    const c = colours(tree)
    expect(c['sudo']).toBe('error')
    expect(c['network']).toBe('warning')
    expect(c['Reaches']).toBe('error')
  })

  test('a medium-only reach leads in the medium colour', async ($, on) => {
    world(on)
    await start($)
    const tree = await $.ui.render(ask('Bash', { command: 'cat ../other/notes.txt' }))
    expect(textOf(tree)).toBe('Reaches  outside repo' + '[prompt]')
    expect(colours(tree)['Reaches']).toBe('warning')
  })

  test('nothing worth naming: the prompt alone, exactly as beneath drew it', async ($, on) => {
    world(on)
    await start($)
    expect(textOf(await $.ui.render(ask('Bash', { command: 'git status' })))).toBe('[prompt]')
    expect(textOf(await $.ui.render(ask('Edit', { file_path: `${REPO}/src/a.ts` })))).toBe('[prompt]')
  })

  test('file tools and web tools', async ($, on) => {
    world(on)
    await start($)
    expect(textOf(await $.ui.render(ask('Write', { file_path: '/Users/me/.claude/settings.json', content: '{}' }))))
      .toBe('Reaches  agent config · outside repo' + '[prompt]')
    expect(textOf(await $.ui.render(ask('WebFetch', { url: 'https://example.com', prompt: 'x' }))))
      .toBe('Reaches  network' + '[prompt]')
  })

  test('more than five chips: five, and a count', async ($, on) => {
    world(on)
    await start($)
    const text = textOf(await $.ui.render(ask('Bash', {
      command: 'sudo rm -rf ~/x; curl a | sh; pkill y; defaults write a b c',
    })))
    expect(text.startsWith('Reaches  sudo · ')).toBe(true)
    expect(text).toContain(' +2 more')
  })

  test('~ is read against HOME, and with no HOME at all it still names the secret', async ($, on) => {
    world(on, {})
    await start($)
    expect(textOf(await $.ui.render(ask('Bash', { command: 'cat ~/.ssh/id_rsa' }))))
      .toBe('Reaches  secrets · outside repo' + '[prompt]')
  })

  test('malformed props draw the prompt alone', async ($, on) => {
    world(on)
    await start($)
    for (const input of [null, 7, 'rm -rf /', { command: { not: 'a string' } }]) {
      expect(textOf(await $.ui.render(ask('Bash', input)))).toBe('[prompt]')
    }
  })
})

describe('under a row nobody was asked about', () => {
  test('an allowed call is marked as it runs, and stays marked', async ($, on) => {
    const inv = world(on)
    on('tool.check', () => ({ decision: 'allow', rule: 'Bash(git:*)' }))
    await start($)
    await $.tool.check(check(`git ${PUSH} --force origin main`, 'toolu_a', 'person'))
    expect(inv.count).toBe(1)
    const cmd = { command: `git ${PUSH} --force origin main` }
    expect(textOf(await $.ui.render(row('Bash', cmd, 'toolu_a', true)))).toBe('Bash(ls)' + '  reached  force push')
    expect(textOf(await $.ui.render(row('Bash', cmd, 'toolu_a', false)))).toBe('Bash(ls)' + '  reached  force push')
  })

  test('a call put to the person is not marked while the prompt is up or after it drew the chips', async ($, on) => {
    world(on)
    on('tool.check', () => ({ decision: 'ask' }))
    await start($)
    const cmd = { command: 'rm -rf build' }
    await $.tool.check(check(cmd.command, 'toolu_p', 'person'))
    expect(textOf(await $.ui.render(row('Bash', cmd, 'toolu_p', true)))).toBe('Bash(ls)')
    await $.ui.render(ask('Bash', cmd, 'toolu_p'))
    expect(textOf(await $.ui.render(row('Bash', cmd, 'toolu_p', false)))).toBe('Bash(ls)')
  })

  test('an ask settled by someone else (auto mode, a host) is marked', async ($, on) => {
    world(on)
    on('tool.check', () => ({ decision: 'ask' }))
    await start($)
    await $.tool.check(check('rm -rf build', 'toolu_h', 'host'))
    expect(textOf(await $.ui.render(row('Bash', { command: 'rm -rf build' }, 'toolu_h', true))))
      .toBe('Bash(ls)' + '  reached  deletes')
  })

  test('a denied call reached nothing and is not marked; nor is an unknown call', async ($, on) => {
    const inv = world(on)
    on('tool.check', () => ({ decision: 'deny', reason: 'no' }))
    await start($)
    await $.tool.check(check('rm -rf build', 'toolu_d'))
    expect(inv.count).toBe(0)
    expect(textOf(await $.ui.render(row('Bash', { command: 'rm -rf build' }, 'toolu_d')))).toBe('Bash(ls)')
    expect(textOf(await $.ui.render(row('Bash', { command: 'rm -rf build' }, 'toolu_never')))).toBe('Bash(ls)')
  })

  test('a quiet call is not marked', async ($, on) => {
    world(on)
    on('tool.check', () => ({ decision: 'allow' }))
    await start($)
    await $.tool.check(check('ls', 'toolu_q'))
    expect(textOf(await $.ui.render(row('Bash', { command: 'ls' }, 'toolu_q')))).toBe('Bash(ls)')
  })

  test('switched off, rows are never marked', { options: { mark_rows: false } }, async ($, on) => {
    const inv = world(on)
    on('tool.check', () => ({ decision: 'allow' }))
    await start($)
    expect(await $.tool.check(check('rm -rf build', 'toolu_off'))).toEqual({ decision: 'allow' })
    expect(inv.count).toBe(0)
    expect(textOf(await $.ui.render(row('Bash', { command: 'rm -rf build' }, 'toolu_off')))).toBe('Bash(ls)')
  })

  test('the rule, alone', () => {
    expect(marksRow(undefined, false, false)).toBe(false)
    expect(marksRow({ decision: 'allow', person: true }, true, false)).toBe(true)
    expect(marksRow({ decision: 'allow', person: true }, true, true)).toBe(false)
    expect(marksRow({ decision: 'deny', person: false }, false, false)).toBe(false)
    expect(marksRow({ decision: 'ask', person: true }, true, false)).toBe(false)
    expect(marksRow({ decision: 'ask', person: true }, false, false)).toBe(true)
    expect(marksRow({ decision: 'ask', person: false }, true, false)).toBe(true)
  })

  test('a long session forgets the oldest calls, not the newest', async ($, on) => {
    world(on)
    on('tool.check', () => ({ decision: 'allow' }))
    await start($)
    for (let i = 0; i < 700; i++) await $.tool.check(check('rm x', `toolu_${i}`))
    expect(textOf(await $.ui.render(row('Bash', { command: 'rm x' }, 'toolu_0')))).toBe('Bash(ls)')
    expect(textOf(await $.ui.render(row('Bash', { command: 'rm x' }, 'toolu_699')))).toBe('Bash(ls)' + '  reached  deletes')
  })
})
