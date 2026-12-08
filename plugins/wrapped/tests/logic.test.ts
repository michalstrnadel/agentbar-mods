import { describe, expect, test } from 'claude-code/testing'

import { at, claudeTurn, codexRollout, daily, geminiChat, historyLine, ranged } from './world'
import { MAX_GAP, claudeScanner, codexScanner, eachLine, geminiSummary, hash, historySessions, joined, utf8Length } from '../hooks/scan.js'
import { MIN_TURNS, arena, make, shareSafe, windowOf } from '../hooks/stats.js'
import { demoSessions } from '../hooks/demo.js'
import { MAX_WIDTH, MIN_WIDTH, big, card, paint, spark, svg, text, verdict } from '../hooks/card.js'

const Z = 0 // the tests pin the clock to UTC
const NOW = at(8, 15)

const scanClaude = (lines: string[], id = 'c') => {
  const s = claudeScanner(id)
  for (const l of lines) s.line(l)
  return s.result()
}

const scanCodex = (text: string, id = 'x') => {
  const s = codexScanner(id)
  for (const l of text.split('\n')) if (l) s.line(l)
  return s.result()
}

describe('Claude Code transcripts', () => {
  test('a turn runs from the prompt to its last step; tool results are steps, not prompts', () => {
    const r = scanClaude(claudeTurn(at(7, 12), 3))
    expect(r.prompts).toEqual([at(7, 12)])
    expect(r.spans).toEqual([[at(7, 12), at(7, 12) + 185]])
    expect(r.project).toBe('api')
    expect(r.agent).toBe('claude')
  })

  test('a silence longer than five minutes ends the stretch', () => {
    const t = at(7, 12)
    const lines = claudeTurn(t, 1)
    lines.push(`{"type":"assistant","message":{"content":[]},"timestamp":"${new Date((t + 65 + MAX_GAP + 1) * 1000).toISOString()}"}`)
    lines.push(`{"type":"assistant","message":{"content":[]},"timestamp":"${new Date((t + 65 + MAX_GAP + 61) * 1000).toISOString()}"}`)
    const r = scanClaude(lines)
    expect(r.spans).toEqual([[t, t + 65], [t + 65 + MAX_GAP + 1, t + 65 + MAX_GAP + 61]])
  })

  test("a subagent's lines, meta lines and a command's echo are not the person's prompts", () => {
    const t = at(7, 12)
    const lines = [
      ...claudeTurn(t, 2, { sidechain: true }),
      `{"type":"user","isMeta":true,"message":{"content":"Caveat"},"timestamp":"${new Date(t * 1000).toISOString()}"}`,
      `{"type":"user","message":{"content":"<local-command-stdout>ok</local-command-stdout>"},"timestamp":"${new Date(t * 1000).toISOString()}"}`,
    ]
    expect(scanClaude(lines).prompts).toEqual([])
  })

  test('edits: the file each Edit names, once per path, with its last time', () => {
    const t = at(7, 12)
    const r = scanClaude([
      ...claudeTurn(t, 2, { edit: '/work/api/a.ts' }),
      ...claudeTurn(t + 600, 2, { edit: '/work/api/a.ts' }),
      ...claudeTurn(t + 1200, 2, { edit: '/work/api/b.ts' }),
      ...claudeTurn(t + 1800, 2, { edit: 'relative/c.ts' }),
    ])
    expect(r.edits).toEqual([[hash('/work/api/a.ts'), t + 660], [hash('/work/api/b.ts'), t + 1260]])
  })

  test('a timestamp inside a tool input never stands in for the line’s own', () => {
    const r = scanClaude(claudeTurn(at(7, 12), 2))
    expect(r.spans[0]![0]).toBe(at(7, 12))
  })
})

describe('Codex rollouts', () => {
  test('prompts, turns that end themselves, the cwd and the files a patch touched', () => {
    const t = at(7, 12)
    const r = scanCodex(codexRollout('thread-9', '/work/engine', [{ t, steps: 3, patch: 'src/lib.rs' }, { t: t + 3600, steps: 1 }]))
    expect(r.id).toBe('thread-9')
    expect(r.project).toBe('engine')
    expect(r.prompts).toEqual([t, t + 3600])
    expect(r.spans).toEqual([[t, t + 190], [t + 3600, t + 3670]])
    expect(r.edits.map((e: number[]) => e[0])).toEqual([hash('/work/engine/src/lib.rs'), hash('/work/engine/docs/new.md')])
  })
})

describe('Gemini CLI chats', () => {
  test('the JSON form', () => {
    const t = at(7, 12)
    const r = geminiSummary(geminiChat('g-1', [{ t, steps: 2, edit: '/work/site/index.html' }]), 'file', 'site')
    expect(r).toMatchObject({ agent: 'gemini', id: 'g-1', project: 'site', prompts: [t], spans: [[t, t + 120]] })
    expect(r.edits).toEqual([[hash('/work/site/index.html'), t + 60]])
  })

  test('the JSON Lines form, with the injected session context left out', () => {
    const t = at(7, 12)
    const iso = (x: number) => new Date(x * 1000).toISOString()
    const text = [
      JSON.stringify({ sessionId: 'g-2', startTime: iso(t) }),
      JSON.stringify({ $set: { messages: [{ id: 'm0', timestamp: iso(t - 10), type: 'user', content: [{ text: '<session_context>\nThis is the Gemini CLI.' }] }] } }),
      JSON.stringify({ id: 'm1', timestamp: iso(t), type: 'user', content: [{ text: 'hello' }] }),
      JSON.stringify({ id: 'm2', timestamp: iso(t + 90), type: 'gemini', content: 'hi' }),
      'not json',
    ].join('\n')
    expect(geminiSummary(text, 'file', '')).toMatchObject({ id: 'g-2', prompts: [t], spans: [[t, t + 90]] })
  })
})

describe("AgentBar's history", () => {
  test('the last line for a session wins; broken lines and spans are skipped', () => {
    const rows = historySessions([
      historyLine({ sessionId: 'a', spans: [[1, 2]] }),
      '{nope',
      historyLine({ sessionId: 'a', spans: [[10, 20], [30, 25], 'x'], agentName: 'Aider\u0007' }),
      historyLine({ agent: '', sessionId: 'b' }),
      historyLine({ sessionId: 'c' }),
    ].join('\n'))
    expect(rows.map((r: any) => [r.id, r.spans, r.name])).toEqual([['a', [[10, 20]], 'Aider'], ['c', [], undefined]])
  })
})

describe('reading in ranges', () => {
  test('lines across chunk edges, multi-byte characters cut by a range, a last line with no newline', async () => {
    const lines = ['{"a":"ěščř"}', '{"b":"日本語のテキスト"}', 'x'.repeat(5), '{"c":"🦀🦀"}', 'tail-without-newline']
    const file = ranged(lines.join('\n'))
    for (const chunk of [36, 37, 40, 41, 64, 1 << 20]) {
      const got: string[] = []
      await eachLine(file.size, file.read, (l: string) => got.push(l), chunk)
      expect(got).toEqual(lines)
    }
  })

  test('a line longer than a chunk is skipped whole and the next one is read', async () => {
    const file = ranged(['short', 'y'.repeat(100), 'after'].join('\n') + '\n')
    const got: string[] = []
    await eachLine(file.size, file.read, (l: string) => got.push(l), 16)
    expect(got).toEqual(['short', 'after'])
  })

  test('UTF-8 length matches the bytes', () => {
    for (const s of ['abc', 'ěšč', '日本', '🦀', 'a🦀ě日']) expect(utf8Length(s)).toBe(ranged(s).size)
  })
})

describe('the numbers', () => {
  const session = (agent: string, project: string, spans: number[][], prompts: number[] = spans.map(s => s[0]!)) =>
    ({ agent, id: `${agent}-${project}-${spans[0]?.[0]}`, project, spans, prompts, edits: [] })

  test('agent time is the working stretches inside the span, not how long a session was open', () => {
    const win = windowOf('week', NOW, Z)
    const w = make([session('claude', 'api', [[at(1, 10), at(1, 11)], [at(7, 10), at(7, 11)], [at(8, 14), at(8, 16)]])], win, Z)
    expect(w.agentSeconds).toBe(3600 + 3600) // the 1st is before the week; the 8th is cut at now
    expect(w.prompts).toBe(2)
  })

  test('streaks, the busiest day, and a year that began late says so', () => {
    const days = [1, 2, 3, 5, 6, 7, 8]
    const w = make(days.map(d => session('claude', 'api', [[at(d, 9), at(d, 9) + d * 600]])), windowOf('year', NOW, Z), Z)
    expect(w.streak).toBe(4)
    expect(w.currentStreak).toBe(4)
    expect(w.activeDays).toBe(7)
    expect(w.busiestDay).toEqual({ day: at(8, 0), seconds: 4800 })
    expect(w.partial).toBe(true)
    expect(w.buckets.slice(0, 11)).toEqual(Array(11).fill(null))
    expect(w.buckets[11]).toBe(days.reduce((n, d) => n + d * 600, 0))
  })

  test('most agents at once, and the persona that earns', () => {
    const w = make([
      session('claude', 'a', [[at(8, 10), at(8, 12)]]),
      session('codex', 'b', [[at(8, 11), at(8, 13)]]),
      session('gemini', 'c', [[at(8, 11, 30), at(8, 11, 45)]]),
    ], windowOf('week', NOW, Z), Z)
    expect(w.peak).toBe(3)
    expect(w.peakAt).toBe(at(8, 11, 30))
    expect(w.persona.title).toBe('The Orchestrator')
    expect(w.persona.reason).toBe('3 agents working at once at 11:30 on Tuesday.')
  })

  test('the arena: ranked by agent time, crowned only over a rival, the thin listed apart', () => {
    const turns = (n: number, len: number) => Array.from({ length: n }, (_, i) => len + i)
    const r = arena([
      { id: 'codex', name: 'Codex', seconds: 500, sessions: 2, prompts: 9, turns: turns(MIN_TURNS, 50) },
      { id: 'claude', name: 'Claude', seconds: 900, sessions: 3, prompts: 12, turns: turns(12, 75) },
      { id: 'gemini', name: 'Gemini', seconds: 5000, sessions: 1, prompts: 3, turns: turns(3, 1000) },
    ])
    expect(r.ranked.map((e: any) => e.id)).toEqual(['claude', 'codex'])
    expect(r.unranked.map((e: any) => e.id)).toEqual(['gemini'])
    expect(r.winner).toMatchObject({ id: 'claude', over: 'Codex' })
    expect(Math.round(r.winner.lead * 10) / 10).toBe(1.8)
    expect(r.ranked[0].medianTurn).toBe(80.5)

    const solo = arena([{ id: 'claude', name: 'Claude', seconds: 900, sessions: 3, prompts: 12, turns: turns(12, 75) }])
    expect(solo.winner).toBeNull()
    expect(verdict({ range: 'year', year: 2026, arena: solo } as never)).toBe('Only Claude worked here. The arena needs a rival.')
    const tie = arena([
      { id: 'a', name: 'A', seconds: 900, sessions: 1, prompts: 1, turns: turns(10, 90) },
      { id: 'b', name: 'B', seconds: 900, sessions: 1, prompts: 1, turns: turns(10, 90) },
    ])
    expect(tie.winner).toBeNull()
    expect(verdict({ range: 'week', arena: tie } as never)).toBe('A dead heat at the top: A and B.')
  })

  test('share-safe: project names become letters, everywhere they appear', () => {
    const w = make([session('claude', 'secret-client', [[at(8, 10), at(8, 12)]])], windowOf('week', NOW, Z), Z)
    const safe = shareSafe(w)
    expect(safe.projects[0].name).toBe('Project A')
    expect(safe.longestSession.project).toBe('Project A')
    expect(text(card(safe, { zone: Z }))).not.toContain('secret-client')
  })
})

describe('the card', () => {
  const many = () => {
    const out: any[] = []
    const agents = ['claude', 'codex', 'gemini', 'cursor', 'copilot', 'opencode', 'devin', 'some-new-agent']
    agents.forEach((a, i) => {
      for (let d = 1; d <= 8; d++) {
        const spans = Array.from({ length: i < 6 ? 3 : 1 }, (_, k) => [at(d, 8 + k), at(d, 8 + k) + 400 * (8 - i)])
        out.push({ agent: a, id: `${a}${d}`, project: `a-very-long-project-name-number-${i}`, spans, prompts: spans.map(s => s[0]), edits: [[i * 10 + d, at(d, 9)]] })
      }
    })
    return out
  }

  test('fits 76 columns, and 60 on a narrow terminal, whatever the names', () => {
    for (const range of ['year', 'month', 'week'] as const) {
      const w = make(many(), windowOf(range, NOW, Z), Z)
      for (const width of [MAX_WIDTH, 80, 64, MIN_WIDTH, 30]) {
        const lines = card(w, { width, zone: Z })
        const want = Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, width))
        for (const l of lines) expect([...l].length).toBe(want)
      }
    }
  })

  test('the arena is the headline: every vendor ranked, the winner marked', () => {
    const lines = card(make(many(), windowOf('week', NOW, Z), Z), { zone: Z })
    const arenaRows = lines.slice(lines.findIndex((l: string) => l.includes('AGENT ARENA')) + 1)
    expect(arenaRows[0]).toMatch(/^│ ◆ Claude /)
    expect(arenaRows[1]).toMatch(/^│ {3}Codex /)
    expect(arenaRows.some((l: string) => l.includes('Not enough to rank:') || l.includes('Devin'))).toBe(true)
  })

  test('big digits, sparkline cells', () => {
    expect(big('12h')).toEqual(['▀█  ▀▀█ █  ', ' █  █▀▀ █▀█', '▀▀▀ ▀▀▀ ▀ ▀'])
    expect(spark([null, 0, 5, 10])).toBe('·▁▄█')
  })

  test('colour is read back from the text: the same card always paints the same', () => {
    const t = text(card(make(many(), windowOf('week', NOW, Z), Z), { zone: Z }))
    const painted = paint(t)
    expect(painted.map((runs: any[]) => runs.map(r => r.text).join('')).join('\n')).toBe(t)
    const colors = new Set(painted.flat().map((r: any) => r.color).filter(Boolean))
    for (const c of ['#D97757', '#8FA8FF', '#4FA3F7']) expect(colors.has(c)).toBe(true)
    expect(JSON.stringify(paint(t))).toBe(JSON.stringify(painted))
  })

  test('the SVG escapes what it must and holds every line', () => {
    const w = make([{ agent: 'claude', id: 'x', project: '<script>&', spans: [[at(8, 10), at(8, 12)]], prompts: [at(8, 10)], edits: [] }], windowOf('week', NOW, Z), Z)
    const t = text(card(w, { zone: Z }))
    const out = svg(t)
    expect(out).not.toContain('<script>')
    expect(out).toContain('&lt;script&gt;&amp;')
    expect(out.match(/<text /g)!.length).toBe(t.split('\n').length)
  })

  test('nothing in the span: a quiet card that says where it looked', () => {
    const t = text(card(make([], windowOf('month', NOW, Z), Z), { zone: Z }))
    expect(t).toContain('A quiet month.')
    expect(t).toContain('Claude Code')
  })
})

void joined
void daily

describe('the demo sample', () => {
  test('the same window gives the same sessions, all inside it, from three vendors and more', () => {
    const win = windowOf('month', NOW, Z)
    const a = demoSessions(win, Z)
    expect(demoSessions(win, Z)).toEqual(a)
    expect(a.length).toBeGreaterThan(20)
    for (const s of a) for (const [x, y] of s.spans) { expect(x).toBeGreaterThanOrEqual(win.start); expect(y).toBeGreaterThan(x) }
    const agents = new Set(a.map(s => s.agent))
    for (const id of ['claude', 'codex', 'gemini']) expect(agents.has(id)).toBe(true)
    for (const id of agents) expect(['claude', 'codex', 'gemini', 'cursor']).toContain(id)
    for (const s of a) expect(['api-server', 'web', 'docs']).toContain(s.project)
  })

  test('a year of it crowns a winner over a real rival', () => {
    const win = windowOf('year', NOW, Z)
    const w = make(demoSessions(win, Z), win, Z)
    expect(w.arena.winner?.name).toBe('Claude')
    expect(w.arena.ranked.map(e => e.name)).toEqual(['Claude', 'Codex', 'Gemini'])
    expect(w.partial).toBe(false)
  })
})
