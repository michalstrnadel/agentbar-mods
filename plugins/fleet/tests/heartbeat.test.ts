import { describe, expect, test } from 'claude-code/testing'

import { ROOT, SESSION, T, worldOf } from './world'

const BEAT = `${ROOT}/fleet.d/sess-1.json`
const beatIn = (world: any) => JSON.parse(world.files.get(BEAT) ?? 'null')

const turn = (reason = 'answer', agentId?: string) =>
  ({ answer: '', durationMs: 1, isAborted: reason === 'aborted', turnId: 't', reason, ...(agentId ? { agentId } : {}) }) as never

const ask = (id: string) => ({
  component: 'Ask' as const, surface: 'terminal' as const, requestId: `site:ask:${id}`,
  viewport: { columns: 100, rows: 40, isFullscreen: false },
  props: { tool: 'Bash', input: { command: 'rm -r build' }, tool_use_id: id },
}) as never

describe('this session\'s heartbeat', () => {
  test('written at start, atomically, with what another fleet needs and nothing more', async ($, on) => {
    const world = worldOf(on)
    await $.session.start(SESSION)
    expect(beatIn(world)).toEqual({
      v: 1, agent: 'claude', session_id: 'sess-1', state: 'idle', since: T, ts: T,
      project: 'api', cwd: '/work/api', mod: 'fleet 0.1.0',
    })
    // Every write lands in a temp file first and is renamed into place.
    expect(world.writes.every(w => w.path.endsWith('.tmp'))).toBe(true)
    expect([...world.files.keys()].some(p => p.endsWith('.tmp'))).toBe(false)
  })

  test('refreshed every 15 s while nothing changes, so it never reads as dead', async ($, on) => {
    const world = worldOf(on)
    await $.session.start(SESSION)
    await world.clock.advance(16_000)
    expect(beatIn(world).ts).toBeGreaterThanOrEqual(T + 15)
    expect(beatIn(world).since, 'the state has not moved').toBe(T)
  })

  test('a prompt, a tool, the permission prompt on screen, its answer, the end of the turn', async ($, on) => {
    const world = worldOf(on)
    let release: () => void = () => {}
    on('tool.call', () => new Promise(r => { release = () => r({ result: 'ok', text: 'ok' } as never) }) as never)
    await $.session.start(SESSION)

    await $.prompt.submit({ text: 'go' } as never)
    expect(beatIn(world).state).toBe('thinking')

    const call = $.tool.call({ tool: 'Bash', command: 'rm -r build', tool_use_id: 'toolu_1' } as never)
    await world.clock.settle()
    expect(beatIn(world).state).toBe('tool')

    await world.clock.advance(3000)
    await $.ui.render(ask('toolu_1'))
    expect(beatIn(world).state).toBe('permission')
    expect(beatIn(world).since).toBe(T + 3)

    release()
    await call
    expect(beatIn(world).state).toBe('thinking')

    await $.turn.complete(turn())
    expect(beatIn(world).state).toBe('done')
  })

  test('an Ask drawn for a call that is not running changes nothing', async ($, on) => {
    const world = worldOf(on)
    await $.session.start(SESSION)
    await $.ui.render(ask('toolu_none'))
    expect(beatIn(world).state).toBe('idle')
  })

  test('AskUserQuestion pending is a question', async ($, on) => {
    const world = worldOf(on)
    let release: () => void = () => {}
    on('tool.call', () => new Promise(r => { release = () => r({ result: 'a', text: 'a' } as never) }) as never)
    await $.session.start(SESSION)
    await $.prompt.submit({ text: 'go' } as never)
    const call = $.tool.call({ tool: 'AskUserQuestion', questions: [], tool_use_id: 'toolu_q' } as never)
    await world.clock.settle()
    expect(beatIn(world).state).toBe('question')
    release()
    await call
    expect(beatIn(world).state).toBe('thinking')
  })

  test('an error ends as error; an interrupt is nobody\'s news; a subagent\'s end is not the turn\'s', async ($, on) => {
    const world = worldOf(on)
    await $.session.start(SESSION)
    await $.prompt.submit({ text: 'go' } as never)
    await $.turn.complete(turn('answer', 'agent-1'))
    expect(beatIn(world).state).toBe('thinking')
    await $.turn.complete(turn('error'))
    expect(beatIn(world).state).toBe('error')
    await $.prompt.submit({ text: 'again' } as never)
    await $.turn.complete(turn('aborted'))
    expect(beatIn(world).state).toBe('idle')
  })

  test('removed at session end', async ($, on) => {
    const world = worldOf(on)
    await $.session.start(SESSION)
    expect(world.files.has(BEAT)).toBe(true)
    await $.session.end({ reason: 'other', sessionId: 'sess-1' } as never)
    expect(world.files.has(BEAT)).toBe(false)
    await world.clock.advance(30_000)
    expect(world.files.has(BEAT), 'and not written again by a timer').toBe(false)
  })

  test('/clear: the old heartbeat goes, the new session id gets its own', async ($, on) => {
    const world = worldOf(on)
    await $.session.start(SESSION)
    await $.session.end({ reason: 'clear', sessionId: 'sess-1' } as never)
    world.sessionId.value = 'sess-2'
    await world.clock.advance(2000)
    expect(world.files.has(BEAT)).toBe(false)
    expect(JSON.parse(world.files.get(`${ROOT}/fleet.d/sess-2.json`)!).session_id).toBe('sess-2')
  })

  test('every hook hands back what was beneath it', async ($, on) => {
    worldOf(on)
    on('tool.call', () => ({ deny: 'held by another mod' }))
    await $.session.start(SESSION)
    expect(await $.tool.call({ tool: 'Bash', command: 'x', tool_use_id: 'toolu_9' } as never))
      .toEqual({ deny: 'held by another mod' })
    expect(await $.session.start(SESSION)).toEqual({ cwd: SESSION.cwd })
  })
})
