import { describe, expect, test } from 'claude-code/testing'

import { ROOT, SESSION, START, rowOf, worldOf } from './world'

const MIN = 60_000
const awake = async ($: any) => String((await $.command.run({ command: 'awake' } as never)).text)

describe('the hold follows the session', () => {
  test('busy opens one hold, tied to Claude Code by -w; idle closes it at once', async ($, on) => {
    const world = worldOf(on)
    await $.session.start(SESSION)
    expect(world.opens.length).toBe(0)

    await $.session.state({ status: 'busy' })
    expect(world.opens).toEqual([['/bin/sh', '-c', 'exec /usr/bin/caffeinate -i -w "$PPID"']])
    expect(await awake($)).toContain('awake: holding since')

    // A burst of busy (a background agent, a reload re-raising it) opens nothing more.
    await $.session.state({ status: 'busy' })
    await $.session.state({ status: 'busy' })
    expect(world.opens.length).toBe(1)

    await $.session.state({ status: 'idle' })
    expect(world.closes).toBe(1)
    expect(world.live).toBe(0)
    expect(await awake($)).toContain('not holding')
  })

  test('each turn gets its own hold, and nothing is left between turns', async ($, on) => {
    const world = worldOf(on)
    await $.session.start(SESSION)
    for (let i = 0; i < 5; i++) {
      await $.session.state({ status: 'busy' })
      expect(world.live).toBe(1)
      await $.session.state({ status: 'idle' })
      expect(world.live).toBe(0)
    }
    expect(world.opens.length).toBe(5)
    expect(world.closes).toBe(5)
  })

  test('session end closes a running hold', async ($, on) => {
    const world = worldOf(on)
    await $.session.start(SESSION)
    await $.session.state({ status: 'busy' })
    await $.session.end({ reason: 'exit', sessionId: 'sess-1' } as never)
    expect(world.live).toBe(0)
  })

  test('after /clear (an end with no new start) the next turn holds again', async ($, on) => {
    const world = worldOf(on)
    await $.session.start(SESSION)
    await $.session.state({ status: 'busy' })
    await $.session.end({ reason: 'clear', sessionId: 'sess-1' } as never)
    expect(world.live).toBe(0)
    await $.session.state({ status: 'busy' })
    expect(world.live).toBe(1)
  })

  test('a state event before session.start still works', async ($, on) => {
    const world = worldOf(on)
    await $.session.state({ status: 'busy' })
    expect(world.live).toBe(1)
  })

  test('every hook hands back what the engine answered', async ($, on) => {
    worldOf(on)
    expect(await $.session.start(SESSION)).toEqual({ cwd: '/work/api' })
    expect(await $.session.state({ status: 'busy' })).toEqual({ status: 'busy' })
    expect(await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' })).toEqual({ status: 'waiting' })
    expect(await $.session.state({ status: 'idle' })).toEqual({ status: 'idle' })
  })
})

describe('waiting on the person', () => {
  test('holds while a prompt waits, and lets go after 30 minutes unanswered', async ($, on) => {
    const world = worldOf(on)
    await $.session.start(SESSION)
    await $.session.state({ status: 'busy' })
    await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' })
    expect(world.opens.length).toBe(1)   // the same hold carries on
    expect(world.live).toBe(1)
    expect(await awake($)).toContain('lets go at')

    await world.clock.advance(29 * MIN)
    expect(world.live).toBe(1)
    await world.clock.advance(1 * MIN + 10)
    expect(world.live).toBe(0)

    // Answered later: work resumes and holds again.
    await $.session.state({ status: 'busy' })
    expect(world.live).toBe(1)
  })

  test('the cap counts from when the wait began, not from each repeat', async ($, on) => {
    const world = worldOf(on)
    await $.session.start(SESSION)
    await $.session.state({ status: 'waiting', waitingFor: 'input needed' })
    await world.clock.advance(20 * MIN)
    await $.session.state({ status: 'waiting', waitingFor: 'input needed' })
    await world.clock.advance(11 * MIN)
    expect(world.live).toBe(0)
  })

  test('an answered wait starts the cap over next time', async ($, on) => {
    const world = worldOf(on)
    await $.session.start(SESSION)
    await $.session.state({ status: 'waiting' })
    await world.clock.advance(25 * MIN)
    await $.session.state({ status: 'busy' })
    await $.session.state({ status: 'waiting' })
    await world.clock.advance(25 * MIN)
    expect(world.live).toBe(1)
  })

  test('going idle while waiting releases at once', async ($, on) => {
    const world = worldOf(on)
    await $.session.start(SESSION)
    await $.session.state({ status: 'waiting' })
    await $.session.state({ status: 'idle' })
    expect(world.live).toBe(0)
  })
})

describe('when the hold fails', () => {
  test('a hold that dies from outside is noticed, reported, and the next turn holds again', async ($, on) => {
    const world = worldOf(on)
    await $.session.start(SESSION)
    await $.session.state({ status: 'busy' })
    world.exit({ code: null, signal: 'SIGKILL' })
    await world.clock.advance(0)
    expect(await awake($)).toContain('last hold: ended by SIGKILL')
    await $.session.state({ status: 'idle' })
    expect(world.closes).toBe(0)
    await $.session.state({ status: 'busy' })
    expect(world.opens.length).toBe(2)
  })

  test('a hold that cannot start does not throw into the session', async ($, on) => {
    const world = worldOf(on)
    world.failOpen.value = true
    await $.session.start(SESSION)
    expect(await $.session.state({ status: 'busy' })).toEqual({ status: 'busy' })
    expect(await awake($)).toContain('could not start')
  })

  test('Windows: holds nothing and says so', async ($, on) => {
    const world = worldOf(on, { sysname: 'Windows_NT', installed: [] })
    await $.session.start(SESSION)
    await $.session.state({ status: 'busy' })
    expect(world.opens.length).toBe(0)
    expect(await awake($)).toContain('Windows is not supported yet')
  })

  test('macOS without caffeinate: holds nothing and says so', async ($, on) => {
    const world = worldOf(on, { installed: [] })
    await $.session.start(SESSION)
    await $.session.state({ status: 'busy' })
    expect(world.opens.length).toBe(0)
    expect(await awake($)).toContain('/usr/bin/caffeinate is missing')
  })
})

describe('Linux', () => {
  test('systemd-inhibit holds idle, and its loop ends with Claude Code', async ($, on) => {
    const world = worldOf(on, { sysname: 'Linux', installed: ['/bin/systemd-inhibit'] })
    await $.session.start(SESSION)
    await $.session.state({ status: 'busy' })
    const argv = world.opens[0]!
    expect(argv.slice(0, 2)).toEqual(['/bin/sh', '-c'])
    expect(argv[2]).toContain('--what=idle --mode=block')
    expect(argv[2]).toContain('while kill -0 "$1"')
    expect(argv[2]).toContain('"$PPID"')
    expect(argv.slice(3)).toEqual(['awake', '/bin/systemd-inhibit', 'Claude Code is working (awake mod)'])
    await $.session.state({ status: 'idle' })
    expect(world.live).toBe(0)
  })

  test('without systemd: holds nothing and says why', async ($, on) => {
    const world = worldOf(on, { sysname: 'Linux', installed: [] })
    await $.session.start(SESSION)
    await $.session.state({ status: 'busy' })
    expect(world.opens.length).toBe(0)
    expect(await awake($)).toContain('no systemd-inhibit')
  })
})

describe('options', () => {
  test('keepDisplayOn holds the display too', { options: { keepDisplayOn: true } }, async ($, on) => {
    const world = worldOf(on)
    await $.session.start(SESSION)
    await $.session.state({ status: 'busy' })
    expect(world.opens[0]).toEqual(['/bin/sh', '-c', 'exec /usr/bin/caffeinate -di -w "$PPID"'])
  })

  test('quiet by default: no status line', async ($, on) => {
    const world = worldOf(on)
    await $.session.start(SESSION)
    await $.session.state({ status: 'busy' })
    await $.session.state({ status: 'idle' })
    expect(world.statuses.filter(s => s !== undefined)).toEqual([])
  })

  test('showStatus: one line while holding, gone when it lets go', { options: { showStatus: true } }, async ($, on) => {
    const world = worldOf(on)
    await $.session.start(SESSION)
    await $.session.state({ status: 'busy' })
    expect(world.statuses.at(-1)).toBe('☕ awake while Claude works')
    await $.session.state({ status: 'idle' })
    expect(world.statuses.at(-1)).toBeUndefined()
  })
})

describe('any agent (AgentBar state.d)', () => {
  const T = Math.floor(START / 1000)

  test('off by default: state.d is never read', async ($, on) => {
    const world = worldOf(on, { files: { [`${ROOT}/state.d/codex-1.json`]: rowOf({}) } })
    await $.session.start(SESSION)
    await world.clock.advance(60_000)
    expect(world.lists).toBe(0)
    expect(world.live).toBe(0)
  })

  test('another agent working holds the machine while Claude is idle, and lets go when it stops',
    { options: { anyAgent: true } }, async ($, on) => {
      const world = worldOf(on, { files: { [`${ROOT}/state.d/codex-1.json`]: rowOf({ state: 'tool' }) } })
      await $.session.start(SESSION)
      expect(world.live).toBe(1)
      expect(await awake($)).toContain('1 agent works')

      world.files.set(`${ROOT}/state.d/codex-1.json`, rowOf({ state: 'done', ts: T + 3 }))
      await world.clock.advance(5_000)
      expect(world.live).toBe(0)
    })

  test('Claude finishing does not cut off a hold another agent still needs', { options: { anyAgent: true } }, async ($, on) => {
    const world = worldOf(on, { files: { [`${ROOT}/state.d/gemini-1.json`]: rowOf({ agent: 'gemini' }) } })
    await $.session.start(SESSION)
    await $.session.state({ status: 'busy' })
    await $.session.state({ status: 'idle' })
    expect(world.live).toBe(1)
    expect(world.opens.length).toBe(1)
  })

  test('honours $AGENTBAR_HOME when absolute, ignores it when relative', { options: { anyAgent: true } }, async ($, on) => {
    const world = worldOf(on, {
      env: { HOME: '/Users/me', AGENTBAR_HOME: '/srv/ab' },
      files: { '/srv/ab/state.d/codex-1.json': rowOf({}) },
    })
    await $.session.start(SESSION)
    expect(world.live).toBe(1)
  })

  test('no ~/.agentbar at all: nothing held, nothing thrown', { options: { anyAgent: true } }, async ($, on) => {
    const world = worldOf(on)
    await $.session.start(SESSION)
    await world.clock.advance(20_000)
    expect(world.live).toBe(0)
    expect(await awake($)).toContain('0 other working')
  })

  test('rows that are not local, live work hold nothing', { options: { anyAgent: true } }, async ($, on) => {
    const world = worldOf(on, {
      files: {
        [`${ROOT}/state.d/sess-1.json`]: rowOf({ agent: 'claude' }),            // our own row
        [`${ROOT}/state.d/cloud.json`]: rowOf({ entrypoint: 'cloud' }),
        [`${ROOT}/state.d/hidden.json`]: rowOf({ started: false }),
        [`${ROOT}/state.d/stale.json`]: rowOf({ ts: T - 31 * 60 }),
        [`${ROOT}/state.d/nots.json`]: rowOf({ ts: 0 }),
        [`${ROOT}/state.d/decayed.json`]: rowOf({ decayed: true }),
        [`${ROOT}/state.d/done.json`]: rowOf({ state: 'done' }),
        [`${ROOT}/state.d/old-ask.json`]: rowOf({ state: 'permission', ts: T - 31 * 60 }),
        [`${ROOT}/state.d/broken.json`]: '{"agent":',
        [`${ROOT}/state.d/array.json`]: '[1,2]',
        [`${ROOT}/state.d/null.json`]: 'null',
        [`${ROOT}/state.d/strstate.json`]: rowOf({ state: 7 }),
        [`${ROOT}/state.d/notes.txt`]: 'thinking',
      },
    })
    await $.session.start(SESSION)
    await world.clock.advance(5_000)
    expect(world.live).toBe(0)
  })

  test('a recent question from another agent holds', { options: { anyAgent: true } }, async ($, on) => {
    const world = worldOf(on, { files: { [`${ROOT}/state.d/q.json`]: rowOf({ state: 'question', ts: T - 10 * 60 }) } })
    await $.session.start(SESSION)
    expect(world.live).toBe(1)
  })

  test('a huge state.d is read 64 rows at a time, at most', { options: { anyAgent: true } }, async ($, on) => {
    const files: Record<string, string> = {}
    for (let i = 0; i < 2000; i++) files[`${ROOT}/state.d/row-${String(i).padStart(4, '0')}.json`] = rowOf({ state: 'done' })
    const world = worldOf(on, { files })
    await $.session.start(SESSION)
    expect(world.reads).toBeLessThanOrEqual(64)
    expect(world.live).toBe(0)
  })
})
