import { describe, expect, test } from 'claude-code/testing'

import { PANE, SESSION, START, captionOf, coloursOf, rowOf, textOf, worldOf } from './world'
import { SCENES } from '../hooks/frames.js'

const ROOT = '/Users/me/.agentbar'
const COMPACT = { trigger: 'manual', messages: [{ role: 'user', text: 'hi', toolUses: [] }] } as never
const turn = (reason: string, agentId?: string) =>
  ({ answer: '', durationMs: 1, isAborted: reason === 'aborted', turnId: 't', reason, ...(agentId ? { agentId } : {}) }) as never

/** The crab's rows as text, for comparing a drawing with a scene's pose. */
const crabText = (tree: unknown) => textOf((Reflect.get(tree as object, 'children') as unknown[])[0])
const poseText = (scene: string, pose: number) =>
  (SCENES as any)[scene].poses[pose].map((runs: [string][]) => runs.length ? runs.map(r => r[0]).join('') : ' ').join('')

describe('every hook hands back what was beneath it', () => {
  test('tool.call: a result, an error and a refusal go up untouched', async ($, on) => {
    worldOf(on)
    const answers: Record<string, unknown> = {
      ok: { result: { stdout: 'hi', stderr: '', interrupted: false } },
      err: { isError: true, result: 'boom', text: 'boom' },
      no: { deny: 'not here' },
    }
    on('tool.call', ($, e) => answers[e.tool_use_id] as never)
    await $.session.start(SESSION)
    for (const id of Object.keys(answers)) {
      expect(await $.tool.call({ tool: 'Bash', command: 'ls', tool_use_id: id } as never)).toEqual(answers[id])
    }
  })

  test('turn.complete, session.state, session.compact: what beneath said', async ($, on) => {
    worldOf(on)
    await $.session.start(SESSION)
    expect(await $.turn.complete(turn('answer'))).toEqual({ text: '' })
    expect(await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' })).toEqual({ status: 'waiting' })
    expect(await $.session.compact(COMPACT)).toEqual({ skip: 'test' })
  })
})

describe('the pane', () => {
  test('opens nothing by itself: a pane that stays waits for /clawd', async ($, on) => {
    const w = worldOf(on)
    await $.session.start(SESSION)
    expect(w.commands).toEqual(['clawd'])
    expect(w.opens).toEqual([])
  })

  test('open_at_start: opens at start and draws Clawd at rest', { options: { open_at_start: true } }, async ($, on) => {
    const w = worldOf(on)
    await $.session.start(SESSION)
    expect(w.opens).toEqual([{ id: 'clawd', title: 'Clawd', rows: 8, columns: 26 }])
    const tree = await $.ui.render(PANE)
    expect(captionOf(tree)).toBe('idle')
    expect(crabText(tree)).toBe(poseText('rest', 0))
  })

  test('acts out a turn: thinking, a tool, its scene lingering, done', async ($, on) => {
    const w = worldOf(on)
    const seen: string[] = []
    on('tool.call', async () => {
      seen.push(captionOf(await $.ui.render(PANE)))
      return { result: {} } as never
    })
    await $.session.start(SESSION)
    await $.turn.start({ text: 'go', turnId: 't' } as never)
    expect(captionOf(await $.ui.render(PANE))).toBe('thinking')
    await $.tool.call({ tool: 'Bash', command: 'npm test', tool_use_id: 'a' } as never)
    await $.tool.call({ tool: 'Edit', file_path: '/work/api/x.ts', old_string: 'a', new_string: 'b', tool_use_id: 'b' } as never)
    expect(seen).toEqual(['running tests', 'editing'])
    // Just after an edit, still typing: the scene lingers while the caption says thinking.
    const after = await $.ui.render(PANE)
    expect(captionOf(after)).toBe('thinking')
    expect(crabText(after)).toBe(poseText('type', 0))
    await w.clock.advance(7000)
    const thinkPoses = (SCENES as any).think.poses.map((_: unknown, i: number) => poseText('think', i))
    expect(thinkPoses).toContain(crabText(await $.ui.render(PANE)))
    await $.turn.complete(turn('answer'))
    expect(captionOf(await $.ui.render(PANE))).toBe('done')
  })

  test("a subagent's calls and turns do not move this session's crab", async ($, on) => {
    worldOf(on)
    on('tool.call', () => ({ result: {} }) as never)
    await $.session.start(SESSION)
    await $.turn.start({ text: 'go', turnId: 't' } as never)
    await $.tool.call({ tool: 'Bash', command: 'npm test', tool_use_id: 'a', agentId: 'sub' } as never)
    await $.turn.complete(turn('error', 'sub'))
    expect(captionOf(await $.ui.render(PANE))).toBe('thinking')
  })

  test('waiting on you, then back to work', async ($, on) => {
    worldOf(on)
    await $.session.start(SESSION)
    await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' })
    const tree = await $.ui.render(PANE)
    expect(captionOf(tree)).toBe('waiting on you')
    expect(crabText(tree)).toBe(poseText('approve', 0))
    await $.session.state({ status: 'busy' })
    expect(captionOf(await $.ui.render(PANE))).toBe('thinking')
    await $.session.state({ status: 'waiting', waitingFor: 'input needed' })
    expect(captionOf(await $.ui.render(PANE))).toBe('has a question for you')
  })

  test('three failures in a row: sweat', async ($, on) => {
    worldOf(on)
    on('tool.call', async () => ({ isError: true, result: 'no', text: 'no' }) as never)
    await $.session.start(SESSION)
    for (const id of ['1', '2', '3']) await $.tool.call({ tool: 'Bash', command: 'make', tool_use_id: id } as never)
    const tree = await $.ui.render(PANE)
    expect(captionOf(tree)).toBe('thinking · 3 failed in a row')
  })

  test('an error is sad, then rest, then asleep', async ($, on) => {
    const w = worldOf(on)
    await $.session.start(SESSION)
    await $.turn.start({ text: 'go', turnId: 't' } as never)
    await $.turn.complete(turn('error'))
    expect(crabText(await $.ui.render(PANE))).toBe(poseText('sad', 0))
    await w.clock.advance(9000)
    expect(crabText(await $.ui.render(PANE))).toBe(poseText('rest', 0))
    await w.clock.advance(10 * 60 * 1000)
    expect(captionOf(await $.ui.render(PANE))).toBe('asleep')
  })

  test('compacting', async ($, on) => {
    worldOf(on, { ownCompact: true })
    let during = ''
    on('session.compact', async () => { during = captionOf(await $.ui.render(PANE)); return { skip: 'test' } as never })
    await $.session.start(SESSION)
    await $.session.compact(COMPACT)
    expect(during).toBe('compacting')
    expect(captionOf(await $.ui.render(PANE))).toBe('idle')
  })

  test('truecolor where COLORTERM says so, 256 colours where it does not', async ($, on) => {
    worldOf(on, { env: { HOME: '/Users/me', COLORTERM: 'truecolor' } })
    await $.session.start(SESSION)
    const colours = [...coloursOf(await $.ui.render(PANE))]
    expect(colours.length).toBeGreaterThan(0)
    expect(colours.every(c => /^#[0-9a-f]{6}$/.test(c))).toBe(true)
  })

  test('Terminal.app (no COLORTERM): xterm-256', async ($, on) => {
    worldOf(on, { env: { HOME: '/Users/me' } })
    await $.session.start(SESSION)
    const colours = [...coloursOf(await $.ui.render(PANE))]
    expect(colours.length).toBeGreaterThan(0)
    expect(colours.every(c => /^ansi256\(\d+\)$/.test(c))).toBe(true)
  })

  test("another pane of the plugin's is not drawn by Clawd", async ($, on) => {
    worldOf(on)
    on('ui.render', { component: 'Pane' }, ($, e) => {
      const { Text } = $.ui.resolve(e)
      return Text({ children: 'engine' })
    })
    await $.session.start(SESSION)
    expect(textOf(await $.ui.render({ ...(PANE as any), requestId: 'other' }))).toBe('engine')
  })

  test('draws on the desktop surface too', async ($, on) => {
    worldOf(on)
    await $.session.start(SESSION)
    for (const surface of ['terminal', 'desktop'] as const) {
      const ui = await $.ui.mount({ ...(PANE as any), surface })
      expect((await ui.find({ type: 'Text', text: /^idle$/ }))?.text).toBe('idle')
      await ui.unmount()
    }
  })
})

describe('the frame timer', () => {
  test('runs while the pane is drawn, and stops when redraws go unanswered', async ($, on) => {
    const w = worldOf(on)
    on('tool.call', async () => {
      await $.ui.render(PANE)
      // Drawn once; then the pane is hidden: nothing draws it again.
      await w.clock.advance(1000)
      const asked = w.invalidations.count
      await w.clock.advance(5000)
      const later = w.invalidations.count
      await w.clock.advance(5000)
      expect(asked).toBeGreaterThan(0)
      expect(w.invalidations.count).toBe(later)
      return { result: {} } as never
    })
    await $.session.start(SESSION)
    await $.tool.call({ tool: 'mcp__x__y', tool_use_id: 'walk' } as never)
  })

  test('drawn again, it starts again', async ($, on) => {
    const w = worldOf(on)
    on('tool.call', async () => {
      await $.ui.render(PANE)
      await w.clock.advance(5000)
      const stopped = w.invalidations.count
      await w.clock.advance(2000)
      expect(w.invalidations.count).toBe(stopped)
      await $.ui.render(PANE)
      await w.clock.advance(1000)
      expect(w.invalidations.count).toBeGreaterThan(stopped)
      return { result: {} } as never
    })
    await $.session.start(SESSION)
    await $.tool.call({ tool: 'mcp__x__y', tool_use_id: 'walk' } as never)
  })

  test('a still scene asks for no redraws at all', async ($, on) => {
    const w = worldOf(on)
    await $.session.start(SESSION)
    await $.ui.render(PANE)
    const before = w.invalidations.count
    await w.clock.advance(5000)
    expect(w.invalidations.count).toBe(before)
  })

  test('animate off: every scene is still, no frame timer', { options: { animate: false } }, async ($, on) => {
    const w = worldOf(on)
    on('tool.call', async () => {
      await $.ui.render(PANE)
      const before = w.invalidations.count
      await w.clock.advance(3000)
      expect(w.invalidations.count).toBe(before)
      return { result: {} } as never
    })
    await $.session.start(SESSION)
    await $.tool.call({ tool: 'mcp__x__y', tool_use_id: 'walk' } as never)
  })
})

describe('the status line fallback', () => {
  test('too narrow for the pane: the one-line crab; drawn: gone', async ($, on) => {
    const w = worldOf(on, { placed: false })
    await $.session.start(SESSION)
    expect(w.status.at(-1)).toBe('(\\/)(°,,°)(\\/)  idle')
    await $.turn.start({ text: 'go', turnId: 't' } as never)
    expect(w.status.at(-1)).toBe('(\\/)(°,,°)(\\/)  thinking')
    await $.ui.render(PANE)
    expect(w.status.at(-1)).toBe(undefined)
  })

  test('closing the pane brings the line back; /clawd opens it again', async ($, on) => {
    const w = worldOf(on)
    await $.session.start(SESSION)
    await $.ui.render(PANE)
    expect(w.status.at(-1)).toBe(undefined)
    const closed = await $.command.run({ command: 'clawd', args: '', origin: { kind: 'composer' }, presentation: 'text' } as never)
    expect((closed as any).text).toContain('tucked away')
    expect(w.closes.length).toBe(1)
    expect(w.status.at(-1)).toBe('(\\/)(°,,°)(\\/)  idle')
    const opened = await $.command.run({ command: 'clawd', args: '', origin: { kind: 'composer' }, presentation: 'text' } as never)
    expect((opened as any).text).toBe('Clawd is in the pane.')
  })

  test('never: no status line at all', { options: { status_line: 'never' } }, async ($, on) => {
    const w = worldOf(on, { placed: false })
    await $.session.start(SESSION)
    await $.turn.start({ text: 'go', turnId: 't' } as never)
    expect(w.status.filter(s => s !== undefined)).toEqual([])
  })

  test('always: beside the pane too', { options: { status_line: 'always' } }, async ($, on) => {
    const w = worldOf(on)
    await $.session.start(SESSION)
    await $.ui.render(PANE)
    expect(w.status.at(-1)).toBe('(\\/)(°,,°)(\\/)  idle')
  })
})

describe('every session, with AgentBar', () => {
  const ALL = { options: { watch: 'all' } }

  test('the busiest of all agents: a Codex approval beats a Gemini edit', ALL, async ($, on) => {
    const t = Math.floor(START / 1000)
    worldOf(on, {
      files: {
        [`${ROOT}/state.d/codex-1.json`]: rowOf({ agent: 'codex', state: 'permission', ts: t - 20 }),
        [`${ROOT}/state.d/gem.json`]: rowOf({ agent: 'gemini', state: 'tool', label: 'Editing', project: 'web', ts: t }),
        [`${ROOT}/state.d/broken.json`]: '{"agent":',
        [`${ROOT}/state.d/notes.txt`]: 'not a row',
      },
    })
    await $.session.start(SESSION)
    const tree = await $.ui.render(PANE)
    expect(captionOf(tree)).toBe('waiting on you | Codex · api')
    expect(crabText(tree)).toBe(poseText('approve', 0))
  })

  test('follows the rows as they change', ALL, async ($, on) => {
    const t = Math.floor(START / 1000)
    const w = worldOf(on, { files: { [`${ROOT}/state.d/g.json`]: rowOf({ agent: 'gemini', state: 'tool', label: 'Running tests', ts: t }) } })
    await $.session.start(SESSION)
    expect(captionOf(await $.ui.render(PANE))).toBe('running tests | Gemini · api')
    w.files.set(`${ROOT}/state.d/g.json`, rowOf({ agent: 'gemini', state: 'question', ts: t + 3 }))
    // The pane is on screen: it is drawn whenever asked.
    for (let i = 0; i < 6; i++) { await w.clock.advance(500); await $.ui.render(PANE) }
    expect(captionOf(await $.ui.render(PANE))).toBe('has a question for you | Gemini · api')
  })

  test('AGENTBAR_HOME moves the root', ALL, async ($, on) => {
    worldOf(on, {
      env: { HOME: '/Users/me', AGENTBAR_HOME: '/sandbox/ab/' },
      files: { '/sandbox/ab/state.d/c.json': rowOf({ agent: 'cursor', state: 'thinking' }) },
    })
    await $.session.start(SESSION)
    expect(captionOf(await $.ui.render(PANE))).toBe('thinking | Cursor · api')
  })

  test('no ~/.agentbar at all: this session, as if alone', ALL, async ($, on) => {
    worldOf(on)
    await $.session.start(SESSION)
    await $.turn.start({ text: 'go', turnId: 't' } as never)
    expect(captionOf(await $.ui.render(PANE))).toBe('thinking')
  })

  test('a huge state.d: at most 64 rows read a poll', ALL, async ($, on) => {
    const files: Record<string, string> = {}
    for (let i = 0; i < 1000; i++) files[`${ROOT}/state.d/s${i}.json`] = rowOf({ state: 'tool', label: 'Reading' })
    const w = worldOf(on, { files })
    await $.session.start(SESSION)
    expect(w.reads.length).toBeLessThanOrEqual(64)
    expect(captionOf(await $.ui.render(PANE))).toBe('reading | Codex · api')
  })

  test('the status line names the session too', ALL, async ($, on) => {
    const t = Math.floor(START / 1000)
    const w = worldOf(on, { placed: false, files: { [`${ROOT}/state.d/c.json`]: rowOf({ ts: t }) } })
    await $.session.start(SESSION)
    expect(w.status.at(-1)).toBe('(\\/)(°o°)(\\/)!  Codex · api · waiting on you')
  })
})
