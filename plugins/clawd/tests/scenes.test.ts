import { describe, expect, test } from 'claude-code/testing'

import { COLOURS, COLUMNS, FPS, ROWS, SCENES } from '../hooks/frames.js'
import {
  DONE_FOR_MS, LINGERING_MS, SAD_FOR_MS, SLEEPS_AFTER_MS, animates, busiest, captionFor, colourMode, colourOf,
  freshSession, isTestRun, labelFor, oneLine, poseAt, rowSession, sceneFor, sceneForLabel,
} from '../hooks/clawd.js'

const T = 1_000_000
const at = (fields: Record<string, unknown>) => ({ ...freshSession(T), ...fields })

describe('the frames, as built', () => {
  test('every scene AgentBar draws is here, plus rest and the finish hop', () => {
    for (const name of ['walk', 'rest', 'done', 'think', 'type', 'read', 'search', 'hammer', 'web', 'delegate',
      'compact', 'test', 'sweat', 'approve', 'ask', 'sleep', 'sad']) {
      expect(SCENES[name]).toBeDefined()
    }
    expect(FPS).toBe(12.5)
    expect(ROWS).toBe(6)
  })

  test('every pose is six rows of runs no wider than the canvas, every rhythm points at a pose', () => {
    for (const [name, reel] of Object.entries(SCENES) as [string, any][]) {
      expect(reel.rhythm.length).toBeGreaterThan(0)
      for (const i of reel.rhythm) expect(reel.poses[i]).toBeDefined()
      for (const pose of reel.poses) {
        expect(pose.length).toBe(ROWS)
        for (const runs of pose) {
          const width = runs.reduce((n: number, [t]: [string]) => n + [...t].length, 0)
          expect(width).toBeLessThanOrEqual(COLUMNS)
          for (const [t, f, b] of runs) {
            expect(/^([▀▄█]+| +)$/.test(t)).toBe(true)
            expect(f).toBeGreaterThanOrEqual(-1)
            expect(b).toBeLessThan(COLOURS.length)
          }
        }
      }
      if (name !== 'rest') expect(reel.poses.length).toBeGreaterThan(0)
    }
  })

  test('colours are truecolor hex with an xterm-256 index from the cube or the greys', () => {
    for (const [hex, n] of COLOURS as [string, number][]) {
      expect(/^#[0-9a-f]{6}$/.test(hex)).toBe(true)
      expect(n).toBeGreaterThanOrEqual(16)
      expect(n).toBeLessThanOrEqual(255)
    }
    // Clawd's body, d77757, lands on a warm orange in 256 colours.
    const body = (COLOURS as [string, number][]).find(([h]) => h === '#d77757')
    expect(body?.[1]).toBe(173)
  })

  test('the walk is the GIF, twenty frames; rest is its first, still', () => {
    expect(SCENES.walk.poses.length).toBe(20)
    expect(SCENES.rest.rhythm).toEqual([0])
    expect(SCENES.rest.poses[0]).toEqual(SCENES.walk.poses[0])
    expect(animates('rest')).toBe(false)
    expect(animates('walk')).toBe(true)
  })
})

describe('which scene (ClawdScene.swift)', () => {
  test('a tool has its own picture; one with none walks', () => {
    expect(sceneFor(at({ state: 'tool', label: labelFor('Edit') }), T)).toBe('type')
    expect(sceneFor(at({ state: 'tool', label: labelFor('Write') }), T)).toBe('type')
    expect(sceneFor(at({ state: 'tool', label: labelFor('Read') }), T)).toBe('read')
    expect(sceneFor(at({ state: 'tool', label: labelFor('Grep') }), T)).toBe('search')
    expect(sceneFor(at({ state: 'tool', label: labelFor('Bash', 'make build') }), T)).toBe('hammer')
    expect(sceneFor(at({ state: 'tool', label: labelFor('Bash', 'npm test -- --watch') }), T)).toBe('test')
    expect(sceneFor(at({ state: 'tool', label: labelFor('WebFetch') }), T)).toBe('web')
    expect(sceneFor(at({ state: 'tool', label: labelFor('Agent') }), T)).toBe('delegate')
    expect(sceneFor(at({ state: 'tool', label: labelFor('TodoWrite') }), T)).toBe('think')
    expect(sceneFor(at({ state: 'tool', label: labelFor('mcp__x__y'), tool: 'mcp__x__y' }), T)).toBe('walk')
  })

  test('the labels are AgentBar hook labels, so state.d rows read the same', () => {
    expect(sceneForLabel('Running tests')).toBe('test')
    expect(sceneForLabel('Searching web')).toBe('web')
    expect(sceneForLabel('Noting')).toBe('type')
    expect(sceneForLabel('Using tool')).toBe(null)
  })

  test('a test run is a word, not a substring', () => {
    expect(isTestRun('pytest -q')).toBe(true)
    expect(isTestRun('swift test --filter X')).toBe(true)
    expect(isTestRun('cat latest.txt')).toBe(false)
    expect(isTestRun('./attestation.sh')).toBe(false)
    expect(isTestRun(undefined)).toBe(false)
  })

  test("between calls, the last tool's scene lingers, then thinking", () => {
    const s = at({ state: 'thinking', label: 'Reading', lastToolEnd: T })
    expect(sceneFor(s, T + 1000)).toBe('read')
    expect(sceneFor(s, T + LINGERING_MS + 1)).toBe('think')
    expect(sceneFor(at({ state: 'thinking' }), T)).toBe('think')
  })

  test('three failed calls in a row: sweat, for five minutes', () => {
    const s = at({ state: 'tool', label: 'Running command', fails: 3, failAt: T })
    expect(sceneFor(s, T + 1000)).toBe('sweat')
    expect(captionFor(s, 'sweat')).toBe('running command · 3 failed in a row')
    expect(sceneFor(s, T + 5 * 60 * 1000 + 1)).toBe('hammer')
    expect(sceneFor(at({ state: 'tool', label: 'Running command', fails: 2, failAt: T }), T)).toBe('hammer')
  })

  test('waiting on you: a raised hand, with ! or ?', () => {
    expect(sceneFor(at({ state: 'permission' }), T)).toBe('approve')
    expect(sceneFor(at({ state: 'question' }), T)).toBe('ask')
    expect(captionFor(at({ state: 'permission' }), 'approve')).toBe('waiting on you')
  })

  test('done hops, then rests; an error is sad for eight seconds, then rests', () => {
    const done = at({ state: 'done', since: T, lastBusy: T })
    expect(sceneFor(done, T + 100)).toBe('done')
    expect(sceneFor(done, T + DONE_FOR_MS + 1)).toBe('rest')
    const err = at({ state: 'error', since: T, lastBusy: T })
    expect(sceneFor(err, T + SAD_FOR_MS - 1)).toBe('sad')
    expect(sceneFor(err, T + SAD_FOR_MS + 1)).toBe('rest')
  })

  test('asleep after ten quiet minutes', () => {
    const idle = at({ state: 'idle', lastBusy: T })
    expect(sceneFor(idle, T + SLEEPS_AFTER_MS - 1)).toBe('rest')
    expect(sceneFor(idle, T + SLEEPS_AFTER_MS)).toBe('sleep')
    expect(captionFor(idle, 'sleep')).toBe('asleep')
  })

  test('compacting', () => {
    expect(sceneFor(at({ state: 'compact' }), T)).toBe('compact')
  })
})

describe('frames in time', () => {
  test('the rhythm plays at 12.5 frames a second and loops', () => {
    const think = SCENES.think.rhythm
    expect(poseAt('think', 0)).toBe(think[0])
    expect(poseAt('think', 80 * 5)).toBe(think[5])
    expect(poseAt('think', 80 * think.length)).toBe(think[0])
    expect(poseAt('nope', 1000)).toBe(0)
    expect(poseAt('think', -50)).toBe(think[0])
  })

  test('colour modes: COLORTERM decides auto; Terminal.app gets 256', () => {
    expect(colourMode('auto', 'truecolor')).toBe('truecolor')
    expect(colourMode('auto', '24bit')).toBe('truecolor')
    expect(colourMode('auto', undefined)).toBe('256')
    expect(colourMode('256', 'truecolor')).toBe('256')
    expect(colourMode('truecolor', undefined)).toBe('truecolor')
    expect(colourOf(-1, 'truecolor')).toBe(undefined)
    expect(colourOf(0, 'truecolor')).toBe(COLOURS[0][0])
    expect(colourOf(0, '256')).toBe(`ansi256(${COLOURS[0][1]})`)
    expect(colourOf(9999, '256')).toBe(undefined)
  })

  test('the one-line crab', () => {
    expect(oneLine('think', 'thinking')).toBe('(\\/)(°,,°)(\\/)  thinking')
    expect(oneLine('approve', 'waiting on you', 'Codex · api')).toBe('(\\/)(°o°)(\\/)!  Codex · api · waiting on you')
  })
})

describe('every session (state.d rows)', () => {
  const NOW_S = Math.floor(T / 1000)
  const row = (f: Record<string, unknown>) => ({ agent: 'codex', state: 'tool', project: 'api', ts: NOW_S, ...f })

  test('a row reads as a session with a name and a project', () => {
    const s = rowSession(row({ label: 'Running tests' }), NOW_S)
    expect(s?.who).toBe('Codex · api')
    expect(sceneFor(s as any, T)).toBe('test')
    expect(rowSession(row({ agent: 'aider', agent_name: 'Aider\u001b[31m' }), NOW_S)?.who).toBe('Aider[31m · api')
  })

  test('rows it cannot trust are left out', () => {
    for (const bad of [null, 7, 'x', [], {}, row({ state: 'dancing' }), row({ ts: 'soon' }), row({ ts: NOW_S + 3600 }),
      row({ started: false }), row({ state: 'tool', ts: NOW_S - 3600 }), row({ state: 'done', ts: NOW_S - 600 }),
      row({ state: 'idle' })]) {
      expect(rowSession(bad, NOW_S)).toBe(null)
    }
  })

  test('the busiest: waiting on you beats working beats news; newest first', () => {
    const waiting = rowSession(row({ agent: 'gemini', state: 'question', ts: NOW_S - 30 }), NOW_S)
    const working = rowSession(row({ state: 'tool', ts: NOW_S }), NOW_S)
    const done = rowSession(row({ agent: 'claude', state: 'done', ts: NOW_S }), NOW_S)
    expect(busiest([done, working, waiting])?.who).toBe('Gemini · api')
    expect(busiest([done, working])?.who).toBe('Codex · api')
    expect(busiest([null, null])).toBe(null)
    expect(busiest([])).toBe(null)
  })
})
