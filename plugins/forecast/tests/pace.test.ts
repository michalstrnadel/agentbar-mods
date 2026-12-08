import { describe, expect, test } from 'claude-code/testing'

import {
  FIT_WINDOW_MS, type Limit, type Sample, costLine, limitsOf, line, merge, money, pace, parseBudget, record, when,
  windowLine, windowOf,
} from '../hooks/register'

const MIN = 60_000
const H = 3600_000
const NOW = new Date(2026, 11, 8, 14, 0, 0).getTime()          // 14:00 local
const RESET = Math.floor(new Date(2026, 11, 8, 17, 0, 0).getTime() / 1000)  // 17:00 local

/** One reading every `stepMin` minutes over `spanMin`, rising `perHour`, ending at `used` now. */
function steady(used: number, perHour: number, spanMin = 40, stepMin = 4, reset = RESET): Sample[] {
  const out: Sample[] = []
  for (let m = spanMin; m >= 0; m -= stepMin) out.push([NOW - m * MIN, used - (perHour * m) / 60, reset])
  return out
}

describe('the pace', () => {
  test('a steady climb runs out when the line says, before the reset', () => {
    const p = pace(steady(64, 18), 64, RESET, NOW)
    expect(p?.kind).toBe('out')
    if (p?.kind !== 'out') return
    expect(Math.round(p.perHour)).toBe(18)
    expect(Math.abs(p.at - (NOW + (36 / 18) * H))).toBeLessThan(MIN)    // 16:00
  })

  test('a climb that ends after the reset lasts past it', () => {
    expect(pace(steady(30, 10), 30, RESET, NOW)?.kind).toBe('lasts')
  })

  test('too few readings say nothing', () => {
    expect(pace([], 50, RESET, NOW)).toBeNull()
    expect(pace([[NOW - 20 * MIN, 49, RESET]], 50, RESET, NOW)).toBeNull()
    expect(pace([[NOW - 20 * MIN, 48, RESET], [NOW - 10 * MIN, 49, RESET]], 50, RESET, NOW)).toBeNull()
  })

  test('too short a span says nothing, however many readings', () => {
    const quick: Sample[] = [0, 1, 2, 3, 4, 5].map(i => [NOW - (6 - i) * MIN, 40 + i, RESET])
    expect(pace(quick, 46, RESET, NOW)).toBeNull()
  })

  test('readings older than the fit window do not count', () => {
    const old: Sample[] = [0, 1, 2, 3, 4].map(i => [NOW - FIT_WINDOW_MS - (i + 1) * 5 * MIN, 10 + i, RESET])
    expect(pace(old, 50, RESET, NOW)).toBeNull()
  })

  test('a 0% start with nothing moving lasts past the reset, and says nothing without one', () => {
    expect(pace(steady(0, 0), 0, RESET, NOW)?.kind).toBe('lasts')
    expect(pace(steady(0, 0, 40, 4, 0), 0, 0, NOW)).toBeNull()
  })

  test('a pace that stopped flattens out: silence since the last reading counts', () => {
    // Rose fast until 30 minutes ago, nothing since.
    const s: Sample[] = [[NOW - 44 * MIN, 50, RESET], [NOW - 40 * MIN, 54, RESET], [NOW - 35 * MIN, 58, RESET], [NOW - 30 * MIN, 62, RESET]]
    const still = pace(s, 62, RESET, NOW)
    const frozen = pace(s, 62, RESET, NOW - 30 * MIN + 1)
    expect(frozen?.kind).toBe('out')
    expect(still?.kind === 'out' ? still.perHour : 0).toBeLessThan(frozen?.kind === 'out' ? frozen.perHour : 0)
  })

  test('at 100% it is reached, whatever the samples', () => {
    expect(pace([], 100, RESET, NOW)).toEqual({ kind: 'reached' })
    expect(pace([], 112.5, 0, NOW)).toEqual({ kind: 'reached' })
  })

  test('with no reset known, only an end within twelve hours is said', () => {
    expect(pace(steady(60, 20, 40, 4, 0), 60, 0, NOW)?.kind).toBe('out')
    expect(pace(steady(10, 2, 40, 4, 0), 10, 0, NOW)).toBeNull()
  })
})

describe('the window a sample belongs to', () => {
  test('a moved reset starts over', () => {
    const s: Sample[] = [[NOW - 30 * MIN, 90, RESET - 5 * 3600], [NOW - 20 * MIN, 1, RESET], [NOW - 10 * MIN, 3, RESET]]
    expect(windowOf(s, RESET).map(x => x[1])).toEqual([1, 3])
  })
  test('resets within a minute of each other are one window', () => {
    const s: Sample[] = [[NOW - 20 * MIN, 1, RESET - 30], [NOW - 10 * MIN, 3, RESET + 20]]
    expect(windowOf(s, RESET).length).toBe(2)
  })
  test('a percentage that fell starts over', () => {
    const s: Sample[] = [[NOW - 30 * MIN, 80, 0], [NOW - 20 * MIN, 85, 0], [NOW - 10 * MIN, 2, 0], [NOW - 5 * MIN, 4, 0]]
    expect(windowOf(s, 0).map(x => x[1])).toEqual([2, 4])
  })
})

describe('recording', () => {
  const l: Limit = { kind: 'five_hour', used: 40, reset: RESET }
  test('the same reading again is not a new sample, until five minutes pass', () => {
    let s = record({}, [l], NOW)
    s = record(s, [l], NOW + MIN)
    expect(s.five_hour!.length).toBe(1)
    s = record(s, [l], NOW + 6 * MIN)
    expect(s.five_hour!.length).toBe(2)
    s = record(s, [{ ...l, used: 41 }], NOW + 7 * MIN)
    expect(s.five_hour!.length).toBe(3)
  })
  test('older than three hours is dropped', () => {
    const s = record({ five_hour: [[NOW - 4 * H, 1, RESET]] }, [l], NOW)
    expect(s.five_hour!.length).toBe(1)
  })
  test('a huge stored series is capped', () => {
    const big: Sample[] = Array.from({ length: 10_000 }, (_, i) => [NOW - i * 1000, 40, RESET])
    expect(record({ five_hour: big }, [l], NOW).five_hour!.length).toBeLessThanOrEqual(400)
  })
})

describe('merging what sessions stored', () => {
  test('every sample once, oldest first', () => {
    const a = { five_hour: [[NOW - 2 * MIN, 41, RESET], [NOW - MIN, 42, RESET]] }
    const b = { five_hour: [[NOW - MIN, 42, RESET], [NOW - 3 * MIN, 40, RESET]], seven_day: [[NOW, 10, 0]] }
    const m = merge(a, b, NOW)
    expect(m.five_hour!.map(x => x[1])).toEqual([40, 41, 42])
    expect(m.seven_day!.length).toBe(1)
  })
  test('anything stored that is not a series is ignored', () => {
    for (const junk of [undefined, null, 7, 'x', [], [1, 2], { five_hour: 'x' }, { five_hour: [[1], 'x', null, ['a', 1, 2]] }]) {
      const m = merge(junk, {}, NOW)
      expect(Object.values(m).flat().length).toBe(0)
    }
  })
})

describe('reading what Claude Code reports', () => {
  test('keeps well-formed windows only', () => {
    expect(limitsOf([
      { kind: 'five_hour', percentUsed: 64, resetsAt: '2026-12-08T16:00:00Z' },
      { kind: 'seven_day', percentUsed: 12.5 },
      { kind: 'spend_limit', percentUsed: 104.2, resetsAt: 'garbage' },
      { kind: '', percentUsed: 5 }, { kind: 'x', percentUsed: 'many' }, { kind: 'y', percentUsed: Number.NaN },
      null, 3, 'five_hour',
    ])).toEqual([
      { kind: 'five_hour', used: 64, reset: Math.floor(Date.parse('2026-12-08T16:00:00Z') / 1000) },
      { kind: 'seven_day', used: 12.5, reset: 0 },
      { kind: 'spend_limit', used: 104.2, reset: 0 },
    ])
    expect(limitsOf(undefined)).toEqual([])
    expect(limitsOf({})).toEqual([])
  })
})

describe('words', () => {
  test('a time today, or a weekday and time', () => {
    expect(when(new Date(2026, 11, 8, 16, 40).getTime(), NOW)).toBe('16:40')
    expect(when(new Date(2026, 11, 10, 9, 5).getTime(), NOW)).toBe('Thu 09:05')
  })

  test('the five-hour window, each way it can read', () => {
    const l: Limit = { kind: 'five_hour', used: 64, reset: RESET }
    expect(windowLine(l, { kind: 'out', at: new Date(2026, 11, 8, 16, 40).getTime(), perHour: 18 }, NOW, true))
      .toBe('5h limit 64% · runs out ~16:40 at this pace')
    expect(windowLine(l, { kind: 'lasts', perHour: 3 }, NOW, true)).toBe('5h limit 64% · lasts past the 17:00 reset')
    expect(windowLine(l, null, NOW, true)).toBe('5h limit 64% · resets 17:00')
    expect(windowLine({ ...l, reset: 0 }, null, NOW, true)).toBe('5h limit 64%')
    expect(windowLine({ ...l, used: 100 }, { kind: 'reached' }, NOW, true)).toBe('5h limit reached · resets 17:00')
  })

  test('a window that has already reset says nothing: its percentage is the last window\'s', () => {
    expect(windowLine({ kind: 'five_hour', used: 97, reset: Math.floor(NOW / 1000) - 60 }, null, NOW, true)).toBeNull()
  })

  test('budget words', () => {
    expect(parseBudget('5')).toBe(5)
    expect(parseBudget(' $2,50 ')).toBe(2.5)
    for (const bad of ['', '0', '-3', 'five', 'NaN', 'Infinity', '1000000', true, null, undefined]) expect(parseBudget(bad)).toBeNull()
    expect(money(5)).toBe('$5')
    expect(money(2.5)).toBe('$2.50')
    expect(money(0.42)).toBe('$0.42')
    expect(costLine(5.2, 5)).toBe('$5.20 · over your $5 budget')
    expect(costLine(1.2, 5)).toBe('$1.20 this session')
    expect(costLine(null, 5)).toBeNull()
  })
})

describe('the line', () => {
  const base = { now: NOW, readAt: NOW, usd: null, cost: 'auto', budget: null } as const
  const five: Limit = { kind: 'five_hour', used: 64, reset: RESET }
  const week: Limit = { kind: 'seven_day', used: 40, reset: RESET + 3 * 86400 }

  test('nothing to say, no line', () => {
    expect(line({ ...base, limits: [], series: {} })).toBeUndefined()
  })

  test('the 5h window leads; a quiet week stays out of it', () => {
    expect(line({ ...base, limits: [week, five], series: { five_hour: steady(64, 18) } }))
      .toMatch(/^5h limit 64% · runs out ~\d\d:\d\d at this pace$/)
  })

  test('the week joins when three-quarters gone', () => {
    expect(line({ ...base, limits: [five, { ...week, used: 80 }], series: {} })).toBe('5h limit 64% · resets 17:00 · week 80%')
  })

  test('the week joins when it runs out before its reset', () => {
    const series = { seven_day: steady(50, 20, 40, 4, week.reset) }
    expect(line({ ...base, limits: [five, { ...week, used: 50 }], series })).toMatch(/· week 50% · runs out ~\d\d:\d\d at this pace$/)
  })

  test('a reading older than half an hour says when it is from', () => {
    expect(line({ ...base, readAt: NOW - 40 * MIN, limits: [five], series: {} })).toBe('5h limit 64% · resets 17:00 · as of 13:20')
  })

  test('cost: auto shows it only off a subscription, or once over budget', () => {
    expect(line({ ...base, usd: 3.42, limits: [], series: {} })).toBe('$3.42 this session')
    expect(line({ ...base, usd: 3.42, limits: [five], series: {} })).toBe('5h limit 64% · resets 17:00')
    expect(line({ ...base, usd: 6, budget: 5, limits: [five], series: {} })).toBe('5h limit 64% · resets 17:00 · $6 · over your $5 budget')
    expect(line({ ...base, usd: 3.42, cost: 'always', limits: [five], series: {} })).toBe('5h limit 64% · resets 17:00 · $3.42 this session')
    expect(line({ ...base, usd: 3.42, cost: 'never', limits: [], series: {} })).toBeUndefined()
  })
})
