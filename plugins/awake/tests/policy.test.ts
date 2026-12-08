import { describe, expect, test } from 'claude-code/testing'

import { WAIT_CAP_MS, decide, holdArgv, isLocalWork, platformOf, stateRoot, statusLine } from '../hooks/register'

describe('decide', () => {
  const now = 1_000_000_000
  test('busy holds', () => {
    expect(decide({ status: 'busy', waitingSince: 0, now, others: 0 })).toEqual({ hold: true, why: 'Claude works' })
  })
  test('idle with nobody else lets go', () => {
    expect(decide({ status: 'idle', waitingSince: 0, now, others: 0 }).hold).toBe(false)
  })
  test('waiting holds up to the cap, and not a millisecond past it', () => {
    const w = decide({ status: 'waiting', waitingSince: now, now: now + WAIT_CAP_MS - 1, others: 0 })
    expect(w.hold).toBe(true)
    expect(w.until).toBe(now + WAIT_CAP_MS)
    expect(decide({ status: 'waiting', waitingSince: now, now: now + WAIT_CAP_MS, others: 0 }).hold).toBe(false)
  })
  test('others hold, counted', () => {
    expect(decide({ status: 'idle', waitingSince: 0, now, others: 1 }).why).toBe('1 agent works')
    expect(decide({ status: 'idle', waitingSince: 0, now, others: 3 }).why).toBe('3 agents work')
  })
  test('a capped wait still holds for other agents', () => {
    expect(decide({ status: 'waiting', waitingSince: 0, now: WAIT_CAP_MS * 2, others: 2 }).hold).toBe(true)
  })
})

describe('platform', () => {
  const has = (...paths: string[]) => (p: string) => paths.includes(p)
  test('macOS uses caffeinate', () => {
    expect(platformOf('Darwin', has('/usr/bin/caffeinate'))).toEqual({ kind: 'caffeinate', path: '/usr/bin/caffeinate' })
  })
  test('Linux finds systemd-inhibit in /usr/bin or /bin', () => {
    expect(platformOf('Linux', has('/usr/bin/systemd-inhibit')).kind).toBe('systemd-inhibit')
    expect(platformOf('Linux', has('/bin/systemd-inhibit'))).toEqual({ kind: 'systemd-inhibit', path: '/bin/systemd-inhibit' })
    expect(platformOf('Linux', has()).kind).toBe('none')
  })
  test('Windows and the rest are not supported', () => {
    expect(platformOf('Windows_NT', has())).toEqual({ kind: 'none', why: 'Windows is not supported yet' })
    expect(platformOf('FreeBSD', has()).kind).toBe('none')
    expect(platformOf('', has()).kind).toBe('none')
  })
  test('no platform, no argv', () => {
    expect(holdArgv({ kind: 'none', why: 'x' }, false)).toBeNull()
  })
  test('the macOS hold always names -w and $PPID, never a fixed time', () => {
    for (const display of [false, true]) {
      const script = holdArgv({ kind: 'caffeinate', path: '/usr/bin/caffeinate' }, display)![2]!
      expect(script).toContain('-w "$PPID"')
      expect(script.startsWith('exec ')).toBe(true)
      expect(script).not.toContain('-t')
    }
  })
})

describe('state.d rows', () => {
  const now = 1_800_000_000
  test('working and recent', () => {
    expect(isLocalWork({ state: 'thinking', ts: now - 5 }, now)).toBe(true)
    expect(isLocalWork({ state: 'tool', ts: now - 29 * 60 }, now)).toBe(true)
  })
  test('anything else is not work', () => {
    for (const row of [null, undefined, 1, 'x', [], {}, { state: 'thinking' }, { state: 'thinking', ts: 'now' },
      { state: 'thinking', ts: Number.NaN }, { state: 'idle', ts: now }, { state: 'error', ts: now },
      { state: 'thinking', ts: now, entrypoint: 'cloud' }, { state: 'thinking', ts: now, started: false },
      { state: 'thinking', ts: now, decayed: true }, { state: 'thinking', ts: now - 31 * 60 }]) {
      expect(isLocalWork(row, now)).toBe(false)
    }
  })
})

describe('words', () => {
  test('state root', () => {
    expect(stateRoot('/srv/ab/', '/Users/me')).toBe('/srv/ab')
    expect(stateRoot('rel/ab', '/Users/me')).toBe('/Users/me/.agentbar')
    expect(stateRoot(undefined, undefined)).toBeNull()
    expect(stateRoot(undefined, 'relative')).toBeNull()
  })
  test('status line', () => {
    expect(statusLine({ hold: false, why: '' })).toBeUndefined()
    expect(statusLine({ hold: true, why: '2 agents work' })).toBe('☕ awake while 2 agents work')
    expect(statusLine({ hold: true, why: 'Claude waits on you', until: new Date(2026, 0, 1, 9, 5).getTime() }))
      .toBe('☕ awake · Claude waits on you · until 09:05')
  })
})
