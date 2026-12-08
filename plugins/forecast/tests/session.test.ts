import type { On } from 'claude-code'
import { describe, expect, mock, test } from 'claude-code/testing'

const MIN = 60_000
const START = new Date(2026, 11, 8, 14, 0, 0).getTime()
const RESET_ISO = new Date(2026, 11, 8, 17, 0, 0).toISOString()
const RESET_S = Math.floor(Date.parse(RESET_ISO) / 1000)
const SESSION = { cwd: '/work/api', surface: 'terminal', isInteractive: true } as const

function worldOf(on: On, o: { usage?: unknown; store?: Record<string, unknown> } = {}) {
  const statuses: (string | undefined)[] = []
  const clock = mock.clock(on, { now: START })
  // The store, shared with "other sessions": `race` writes behind the mod's back once.
  const store = new Map<string, unknown>(Object.entries(o.store ?? {}))
  const versions = new Map<string, number>()
  const race = { value: undefined as unknown }
  let sets = 0
  on('store.get', ($, e) => (e.isVersioned
    ? { value: store.get(e.key) as never, version: versions.get(e.key) ?? 0 }
    : { value: store.get(e.key) as never }))
  on('store.set', ($, e) => {
    if (race.value !== undefined) {
      store.set(e.key, race.value)
      versions.set(e.key, (versions.get(e.key) ?? 0) + 1)
      race.value = undefined
    }
    const now = versions.get(e.key) ?? 0
    if (e.ifVersion !== undefined && e.ifVersion !== now) return { value: { isSet: false, version: now } as never }
    store.set(e.key, JSON.parse(JSON.stringify(e.value)))
    versions.set(e.key, now + 1)
    sets += 1
    return { value: { isSet: true, version: now + 1 } as never }
  })
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('session.measure', ($, e) => ({ changed: e.changed }))
  on('session.usage', () => ({ value: (o.usage ?? { context: { window: 200000 }, rateLimits: [] }) as never }))
  on('ui.status', ($, e) => { statuses.push(e.text); return { value: undefined } })
  return { statuses, clock, store, race, sets: () => sets, last: () => statuses.at(-1) }
}

const five = (used: number, resetsAt = RESET_ISO) => ({ kind: 'five_hour', percentUsed: used, resetsAt })
const measure = (rateLimits: unknown[], cost?: number) =>
  ({ context: { window: 200000 }, rateLimits, ...(cost === undefined ? {} : { cost: { usd: cost } }), changed: ['rateLimits'] }) as never

describe('in a session', () => {
  test('off a subscription, with no cost yet, there is no line', async ($, on) => {
    const w = worldOf(on)
    await $.session.start(SESSION)
    await $.session.measure({ context: { window: 200000 }, rateLimits: [], changed: ['context'] } as never)
    expect(w.statuses.filter(s => s !== undefined)).toEqual([])
  })

  test('the first reading shows the window and its reset, and no guess', async ($, on) => {
    const w = worldOf(on, { usage: { context: { window: 200000 }, rateLimits: [five(12)] } })
    await $.session.start(SESSION)
    expect(w.last()).toBe('5h limit 12% · resets 17:00')
  })

  test('a steady climb becomes a forecast once there is enough of it', async ($, on) => {
    const w = worldOf(on)
    await $.session.start(SESSION)
    // One point every 2 minutes: 30 %/h, from 40 %.
    for (let i = 0; i <= 12; i++) {
      await $.session.measure(measure([five(40 + i)]))
      if (i === 2) expect(w.last()).toBe('5h limit 42% · resets 17:00')
      if (i < 12) await w.clock.advance(2 * MIN)
    }
    // 14:24 at 52 %: 48 points at 30 %/h is 1.6 h, about 16:00.
    expect(w.last()).toMatch(/^5h limit 52% · runs out ~1[56]:\d\d at this pace$/)
  })

  test('a pace that stops turns into "lasts past the reset" as time goes by', async ($, on) => {
    const w = worldOf(on)
    await $.session.start(SESSION)
    for (let i = 0; i <= 12; i++) {
      await $.session.measure(measure([five(60 + i)]))
      await w.clock.advance(2 * MIN)
    }
    expect(w.last()).toContain('runs out')
    await w.clock.advance(60 * MIN)
    expect(w.last()).toBe('5h limit 72% · lasts past the 17:00 reset · as of 14:24')
  })

  test('a reset starts the pace over', async ($, on) => {
    const w = worldOf(on)
    await $.session.start(SESSION)
    for (let i = 0; i <= 12; i++) {
      await $.session.measure(measure([five(80 + i)]))
      await w.clock.advance(2 * MIN)
    }
    expect(w.last()).toContain('runs out')
    const next = new Date(START + 5 * 3600_000 + 30 * MIN).toISOString()
    await $.session.measure(measure([five(0, next)]))
    expect(w.last()).toMatch(/^5h limit 0% · resets \d\d:\d\d$/)
  })

  test('readings another session stored count from the first measurement', async ($, on) => {
    const samples = Array.from({ length: 10 }, (_, i) => [START - (40 - i * 4) * MIN, 30 + i * 2, RESET_S])
    const w = worldOf(on, { store: { series: { five_hour: samples } } })
    await $.session.start(SESSION)
    await $.session.measure(measure([five(48)]))
    expect(w.last()).toMatch(/^5h limit 48% · runs out ~\d\d:\d\d at this pace$/)
  })

  test('what this session measures is stored for the others', async ($, on) => {
    const w = worldOf(on)
    await $.session.start(SESSION)
    await $.session.measure(measure([five(33)]))
    expect((w.store.get('series') as any).five_hour.at(-1)).toEqual([START, 33, RESET_S])
  })

  test('another session writing at the same moment is merged, not overwritten', async ($, on) => {
    const w = worldOf(on)
    await $.session.start(SESSION)
    w.race.value = { five_hour: [[START - 10 * MIN, 30, RESET_S]] }
    await $.session.measure(measure([five(33)]))
    expect((w.store.get('series') as any).five_hour.map((x: number[]) => x[1])).toEqual([30, 33])
  })

  test('a store holding junk is read past', async ($, on) => {
    const w = worldOf(on, { store: { series: 'not a series' } })
    await $.session.start(SESSION)
    await $.session.measure(measure([five(20)]))
    expect(w.last()).toBe('5h limit 20% · resets 17:00')
  })

  test('an empty list after limits means they are gone, and the line goes with them', async ($, on) => {
    const w = worldOf(on, { usage: { context: { window: 200000 }, rateLimits: [five(12)] } })
    await $.session.start(SESSION)
    await $.session.measure(measure([]))
    expect(w.last()).toBeUndefined()
  })

  test('cost shows on an API key, and the budget when crossed', { options: { budget: '5' } }, async ($, on) => {
    const w = worldOf(on)
    await $.session.start(SESSION)
    await $.session.measure(measure([], 1.234))
    expect(w.last()).toBe('$1.23 this session')
    await $.session.measure(measure([], 5.01))
    expect(w.last()).toBe('$5.01 · over your $5 budget')
  })

  test('every hook hands back what the engine answered', async ($, on) => {
    worldOf(on)
    expect(await $.session.start(SESSION)).toEqual({ cwd: '/work/api' })
    expect(await $.session.measure(measure([five(5)]))).toEqual({ changed: ['rateLimits'] })
  })

  test('a malformed measurement changes nothing and throws nothing', async ($, on) => {
    const w = worldOf(on, { usage: { context: { window: 200000 }, rateLimits: [five(12)] } })
    await $.session.start(SESSION)
    expect(await $.session.measure({ context: {}, rateLimits: [{ kind: 5 }, null], changed: ['rateLimits'] } as never))
      .toEqual({ changed: ['rateLimits'] })
    expect(w.last()).toBe('5h limit 12% · resets 17:00')
  })
})
