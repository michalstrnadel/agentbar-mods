import { describe, expect, test } from 'claude-code/testing'

import { FRESH, WINDOW, branchOf, detect, normalised, pairs, shownPath, standardized } from '../hooks/register'
import type { Live, Paths } from '../hooks/register'

const NOW = 1_791_146_000
const literal: Paths = { canonical: p => standardized(p), toplevel: () => null }
const repoAt = (...tops: string[]): Paths => ({
  canonical: p => standardized(p),
  toplevel: d => tops.find(t => d === t || d.startsWith(t + '/')) ?? null,
})
const s = (id: string, fields: Partial<Live> = {}): Live => ({
  id, agent: 'claude', agentName: '', state: 'idle', project: '', cwd: '', edits: [], jumpable: true, ...fields,
})

describe('Flyby.pairs', () => {
  test('the closest pair per file and pair of sessions, oldest first', () => {
    const got = pairs([
      { ts: 100, path: '/a', session: 'x' },
      { ts: 400, path: '/a', session: 'y' },
      { ts: 350, path: '/a', session: 'x' },
      { ts: 900, path: '/b', session: 'x' },
      { ts: 905, path: '/B', session: 'z' },
    ])
    expect(got.map(c => [c.first.ts, c.second.ts])).toEqual([[350, 400], [900, 905]])
  })

  test('one session alone never crosses itself; past the window is no pair', () => {
    expect(pairs([{ ts: 1, path: '/a', session: 'x' }, { ts: 2, path: '/a', session: 'x' }])).toEqual([])
    expect(pairs([{ ts: 0, path: '/a', session: 'x' }, { ts: WINDOW + 1, path: '/a', session: 'y' }])).toEqual([])
  })
})

describe('Collisions.detect', () => {
  test('one session is nobody\'s collision', () => {
    expect(detect([s('a', { edits: [{ path: '/f', ts: NOW }] })], NOW, literal).size).toBe(0)
  })

  test('a file both sides see, each naming the other', () => {
    const m = detect([
      s('a', { edits: [{ path: '/r/f.ts', ts: NOW - 10 }] }),
      s('b', { agent: 'codex', project: 'p', edits: [{ path: '/r/./f.ts', ts: NOW }] }),
    ], NOW, literal)
    expect(m.get('a')).toEqual({ kind: 'file', path: '/r/f.ts', others: [{ id: 'b', who: 'Codex', project: 'p', at: NOW, jumpable: true }] })
    expect(m.get('b')?.others[0]?.who).toBe('Claude')
  })

  test('an edit ahead of the clock by more than a minute is not believed', () => {
    const m = detect([
      s('a', { edits: [{ path: '/f', ts: NOW }] }),
      s('b', { edits: [{ path: '/f', ts: NOW + 120 }] }),
    ], NOW, literal)
    expect(m.size).toBe(0)
  })

  test('a fresh pair is shown until the later edit is FRESH old', () => {
    const live = [s('a', { edits: [{ path: '/f', ts: NOW }] }), s('b', { edits: [{ path: '/f', ts: NOW }] })]
    expect(detect(live, NOW + FRESH, literal).size).toBe(2)
    expect(detect(live, NOW + FRESH + 1, literal).size).toBe(0)
  })

  test('the freshest file wins the row', () => {
    const m = detect([
      s('a', { edits: [{ path: '/old', ts: NOW - 300 }, { path: '/new', ts: NOW - 5 }] }),
      s('b', { edits: [{ path: '/old', ts: NOW - 290 }] }),
      s('c', { edits: [{ path: '/new', ts: NOW }] }),
    ], NOW, literal)
    expect(m.get('a')?.path).toBe('/new')
  })

  test('a session in two shared trees keeps the busier', () => {
    const m = detect([
      s('me', { edits: [{ path: '/one/a', ts: NOW }, { path: '/two/a', ts: NOW }] }),
      s('x', { agent: 'gemini', state: 'tool', cwd: '/one' }),
      s('y', { agent: 'cursor', state: 'tool', cwd: '/two' }),
      s('z', { agent: 'qwen', state: 'thinking', cwd: '/two/sub' }),
    ], NOW, repoAt('/one', '/two'))
    expect(m.get('me')).toMatchObject({ kind: 'tree', path: '/two' })
    expect(m.get('me')?.others.length).toBe(2)
  })

  test('an edit older than the window puts nobody in a tree', () => {
    const m = detect([
      s('me', { edits: [{ path: '/one/a', ts: NOW - WINDOW - 1 }] }),
      s('x', { agent: 'gemini', state: 'tool', cwd: '/one' }),
    ], NOW, repoAt('/one'))
    expect(m.size).toBe(0)
  })

  test('two agents of one unknown id and name are "another" of each other', () => {
    const m = detect([
      s('a', { agent: 'aider', agentName: 'Aider', edits: [{ path: '/f', ts: NOW }] }),
      s('b', { agent: 'aider', agentName: 'Aider', edits: [{ path: '/f', ts: NOW }] }),
    ], NOW, literal)
    expect(m.get('a')?.others[0]?.who).toBe('another Aider')
  })
})

describe('words and paths', () => {
  test('normalised folds case, dots and /private', () => {
    expect(normalised('/private/var/X/../Y//z/')).toBe('/var/y/z')
  })

  test('shownPath: relative under the cwd, ~ under home, else whole', () => {
    expect(shownPath('/work/api/src/a.ts', '/work/api', '/Users/me')).toBe('src/a.ts')
    expect(shownPath('/Users/me/x.md', '/work/api', '/Users/me')).toBe('~/x.md')
    expect(shownPath('/etc/hosts', '/work/api', '/Users/me')).toBe('/etc/hosts')
  })

  test('branchOf', () => {
    expect(branchOf('ref: refs/heads/feature/x\n')).toBe('feature/x')
    expect(branchOf('0123456789abcdef')).toBe('0123456')
    expect(branchOf('ref: refs/remotes/o/m')).toBe(null)
    expect(branchOf('')).toBe(null)
  })
})
