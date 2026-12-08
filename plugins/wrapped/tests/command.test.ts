import { describe, expect, test } from 'claude-code/testing'

import { HOME, NOW, SESSION, at, claudeTurn, codexRollout, colorsOf, daily, geminiChat, historyLine, outputRow, textOf, worldOf } from './world'
import { parseOutput } from '../hooks/register.js'

const CLAUDE = `${HOME}/.claude/projects/-work-api`
const CODEX = `${HOME}/.codex/sessions/2026/12`
const GEMINI = `${HOME}/.gemini/tmp/site`
const AGENTBAR = `${HOME}/.agentbar`

const claudeFile = (days: { t: number; steps: number }[], cwd = '/work/api') =>
  days.flatMap(d => claudeTurn(d.t, d.steps, { cwd, edit: `${cwd}/src/app.ts` })).join('\n') + '\n'

/** Three vendors and a fourth through AgentBar's history. */
const FLEET = {
  [`${CLAUDE}/c-1.jsonl`]: claudeFile(daily(1, 8, 20)),           // 8 days x 2 turns? one turn each, 20 min
  [`${CLAUDE}/c-2.jsonl`]: claudeFile(daily(2, 6, 10)),
  [`${CODEX}/03/rollout-2026-12-03T10-00-00-x-1.jsonl`]: codexRollout('x-1', '/work/engine', daily(3, 4, 8)),
  [`${CODEX}/03/rollout-2026-12-03T11-00-00-x-2.jsonl`]: codexRollout('x-2', '/work/engine', daily(3, 4, 6).map(d => ({ ...d, t: d.t + 3600 }))),
  [`${CODEX}/03/rollout-2026-12-03T12-00-00-x-3.jsonl`]: codexRollout('x-3', '/work/engine', daily(3, 4, 4).map(d => ({ ...d, t: d.t + 7200 }))),
  [`${GEMINI}/.project_root`]: '/work/site\n',
  [`${GEMINI}/chats/session-2026-12-05T10-00-aaaa.json`]: geminiChat('g-1', daily(5, 3, 5)),
  [`${AGENTBAR}/history.jsonl`]: [
    historyLine({ sessionId: 'cur-1', spans: [[at(7, 9), at(7, 10)]] }),
    '{"broken": ',
    historyLine({ agent: 'claude', sessionId: 'c-1', spans: [[at(1, 0), at(1, 23)]] }), // already read from its transcript
  ].join('\n') + '\n',
}

const run = async ($: any, args = '') => {
  const r = await $.command.run({ command: 'wrapped', args })
  return { ...r, card: parseOutput(r.text)?.card ?? '', notes: parseOutput(r.text)?.notes ?? [] }
}

describe('/wrapped', () => {
  test('with nothing on the machine at all: a quiet card, no error', async ($, on) => {
    worldOf(on)
    await $.session.start(SESSION)
    const r = await run($)
    expect(r.card).toContain('A quiet year.')
    expect(r.card).toContain('/plugin install wrapped@agentbar-mods')
    expect(r.isTextDisplayOnly).toBe(true)
  })

  test('with no HOME at all: still a card', async ($, on) => {
    worldOf(on, { env: {} })
    await $.session.start(SESSION)
    expect((await run($)).card).toContain('A quiet year.')
  })

  test('every vendor in one arena, Claude crowned, history adds the rest without counting twice', async ($, on) => {
    worldOf(on, { files: FLEET })
    await $.session.start(SESSION)
    const { card } = await run($, 'month')
    expect(card).toContain('AGENT WRAPPED · YOUR MONTH')
    expect(card).toContain('AGENT ARENA')
    expect(card).toMatch(/◆ Claude +█/)
    expect(card).toMatch(/ Codex +█/)
    expect(card).toContain('Not enough to rank: Cursor (1 turn), Gemini (3 turns)')
    // 8 x 20m + 6 x 10m of Claude, plus each turn's last tool result: 3h 41m. The history
    // line for c-1 claims 23 h and must not count.
    expect(card).toMatch(/Claude takes the month: 3h 41m of agent time, \d\.\dx Codex\./)
    expect(card).toContain('api')
    expect(card).toContain('engine')
    expect(card).toContain('site')
    // Every line fits an 80-column terminal.
    for (const line of card.split('\n')) expect([...line].length).toBeLessThanOrEqual(76)
  })

  test('the week leaves out what happened before it', async ($, on) => {
    worldOf(on, {
      files: {
        [`${CLAUDE}/old.jsonl`]: claudeFile([{ t: at(1, 12), steps: 30 }]),
        [`${CLAUDE}/new.jsonl`]: claudeFile([{ t: at(7, 12), steps: 15 }]),
      },
    })
    await $.session.start(SESSION)
    const { card } = await run($, 'week')
    expect(card).toContain('YOUR WEEK')
    expect(card).toContain('1 session · 1 prompt')
  })

  test('a file untouched since before the span is never opened', async ($, on) => {
    const world = worldOf(on, {
      files: { [`${CLAUDE}/ancient.jsonl`]: claudeFile([{ t: Date.UTC(2025, 5, 1, 12) / 1000, steps: 5 }]) },
      mtimes: { [`${CLAUDE}/ancient.jsonl`]: Date.UTC(2025, 5, 1, 13) },
    })
    await $.session.start(SESSION)
    expect((await run($)).card).toContain('A quiet year.')
    expect(world.reads.filter(p => p.endsWith('ancient.jsonl'))).toEqual([])
  })

  test('the second run reads no transcript that did not change', async ($, on) => {
    const world = worldOf(on, { files: FLEET })
    await $.session.start(SESSION)
    const first = await run($, 'month')
    const before = world.reads.length
    const second = await run($, 'month')
    const transcripts = world.reads.slice(before).filter(p => p.endsWith('.jsonl') && !p.endsWith('history.jsonl'))
    expect(transcripts).toEqual([])
    expect(second.card).toBe(first.card)
  })

  test('a transcript that grew is read again', async ($, on) => {
    const world = worldOf(on, { files: { [`${CLAUDE}/c-1.jsonl`]: claudeFile(daily(7, 1, 10)) } })
    await $.session.start(SESSION)
    expect((await run($, 'week')).card).toContain('1 session · 1 prompt')
    world.files.set(`${CLAUDE}/c-1.jsonl`, claudeFile([...daily(7, 1, 10), { t: at(8, 12), steps: 5 }]))
    expect((await run($, 'week')).card).toContain('1 session · 2 prompts')
  })

  test('honours CLAUDE_CONFIG_DIR and every ~/.claude-* folder, each session once', async ($, on) => {
    worldOf(on, {
      env: { HOME, CLAUDE_CONFIG_DIR: '/cfg/claude' },
      files: {
        '/cfg/claude/projects/-w/a.jsonl': claudeFile(daily(7, 1, 10)),
        [`${HOME}/.claude-work/projects/-w/b.jsonl`]: claudeFile(daily(8, 1, 10)),
        [`${HOME}/.claude-work/projects/-w/a.jsonl`]: claudeFile(daily(7, 1, 10)), // the same session, copied
      },
    })
    await $.session.start(SESSION)
    expect((await run($, 'week')).card).toContain('2 sessions · 2 prompts')
  })

  test('malformed transcripts, rows and history cost their lines, never the card', async ($, on) => {
    worldOf(on, {
      files: {
        [`${CLAUDE}/bad.jsonl`]: '{"type":"user","timestamp":"nope"\nnot json\n\u0000\u0001\n' + claudeFile(daily(7, 1, 10)),
        [`${CODEX}/07/rollout-bad.jsonl`]: '{"timestamp":"2026-12-07T12:00:00Z","type":"event_msg"\n[]\n',
        [`${GEMINI}/chats/session-bad.json`]: '{"messages": [1, null, {"type": 4}]',
        [`${AGENTBAR}/history.jsonl`]: '\n{}\n{"agent":"devin"}\n{"agent":"devin","sessionId":"d","endedAt":1796731200,"spans":[["a",1],[5,2],null]}\n[1,2]\n',
      },
    })
    await $.session.start(SESSION)
    const { card } = await run($, 'week')
    expect(card).toContain('AGENT ARENA')
    expect(card).toContain('2 sessions · 1 prompt')
    expect(card).toContain('Devin')
  })

  test('a huge history is read from its newest 4 MiB, fast', async ($, on) => {
    const line = (i: number) => historyLine({ agent: 'copilot', sessionId: `s${i}`, spans: [[at(8, 10), at(8, 10) + 60]], endedAt: at(8, 10) + 60 })
    const lines: string[] = []
    for (let i = 0; i < 30000; i++) lines.push(line(i))
    worldOf(on, { files: { [`${AGENTBAR}/history.jsonl`]: lines.join('\n') + '\n' } })
    await $.session.start(SESSION)
    const { card } = await run($, 'week')
    expect(card).toContain('Copilot')
    const sessions = Number(/│ .*?([\d,]+) sessions/.exec(card)![1]!.replace(/,/g, ''))
    expect(sessions).toBeGreaterThan(10000)
    expect(sessions).toBeLessThan(30000)
  })

  test('share: copies the card without project names and saves an SVG in Downloads', async ($, on) => {
    const world = worldOf(on, { files: { ...FLEET, [`${HOME}/Downloads/.keep`]: '' } })
    await $.session.start(SESSION)
    const r = await run($, 'month share')
    expect(world.copies).toHaveLength(1)
    expect(world.copies[0]).toContain('AGENT ARENA')
    expect(world.copies[0]).toContain('Project A')
    expect(world.copies[0]).not.toContain('engine')
    expect(r.card).toContain('engine') // the card on screen keeps them
    const svg = world.writes.find(w => w.path.startsWith(`${HOME}/Downloads/agent-wrapped-month-`))!
    expect(svg.path).toMatch(/\.svg$/)
    expect(svg.text).toStartWith('<svg xmlns="http://www.w3.org/2000/svg"')
    expect(svg.text).toContain('#D97757')
    expect(svg.text).not.toContain('engine')
    expect(r.notes.join('\n')).toContain(`Saved ${svg.path}`)
    expect(r.notes.join('\n')).toContain('project names hidden')
  })

  test('share --names keeps them; no clipboard is said, not hidden', async ($, on) => {
    const world = worldOf(on, { files: FLEET, clipboard: false })
    await $.session.start(SESSION)
    const r = await run($, 'share month --names')
    expect(world.copies).toEqual([])
    expect(r.notes[0]).toContain('Could not reach the clipboard')
    const svg = world.writes.find(w => w.path.startsWith(`${HOME}/agent-wrapped-month-`))!
    expect(svg.text).toContain('engine')
  })

  test('nothing is written unless share is asked for', async ($, on) => {
    const world = worldOf(on, { files: FLEET })
    await $.session.start(SESSION)
    await run($, 'month')
    expect(world.writes).toEqual([])
    expect(world.copies).toEqual([])
  })

  test('an unknown word gets the usage, not a guess', async ($, on) => {
    worldOf(on)
    await $.session.start(SESSION)
    const r = await $.command.run({ command: 'wrapped', args: 'decade' })
    expect(r.text).toContain('Unknown option: decade')
    expect(r.text).toContain('Usage: /wrapped')
  })

  test('every line of the card is the same width', async ($, on) => {
    worldOf(on, { files: FLEET })
    await $.session.start(SESSION)
    const r = await run($, 'month')
    expect(r.card.split('\n').every((l: string) => [...l].length === 76)).toBe(true)
  })
})

describe('/wrapped demo', () => {
  test('a made-up sample, marked SAMPLE, with every vendor in the arena and a winner', async ($, on) => {
    worldOf(on)
    await $.session.start(SESSION)
    const { card } = await run($, 'demo')
    expect(card.split('\n')[0]).toContain('AGENT WRAPPED · SAMPLE')
    expect(card).toMatch(/◆ Claude +█/)
    expect(card).toMatch(/ Codex +█/)
    expect(card).toMatch(/ Gemini +█/)
    expect(card).toMatch(/Claude takes \d{4}: /)
    expect(card).toContain('api-server')
    expect(card).toContain('web')
    expect(card).not.toContain('A quiet year.')
  })

  test('reads nothing on the machine and writes nothing, even with transcripts there', async ($, on) => {
    const world = worldOf(on, { files: FLEET })
    await $.session.start(SESSION)
    const { card } = await run($, 'demo month')
    expect(world.reads).toEqual([])
    expect(world.writes).toEqual([])
    expect(world.copies).toEqual([])
    expect(card).not.toContain('engine') // the real project on this machine
    expect(card).toContain('api-server')
  })

  test('combines with month and week, in either order', async ($, on) => {
    worldOf(on)
    await $.session.start(SESSION)
    expect((await run($, 'month demo')).card.split('\n')[0]).toContain('AGENT WRAPPED · YOUR MONTH · SAMPLE')
    expect((await run($, 'demo week')).card.split('\n')[0]).toContain('AGENT WRAPPED · YOUR WEEK · SAMPLE')
  })

  test('the same sample every time, every line 76 wide', async ($, on) => {
    worldOf(on)
    await $.session.start(SESSION)
    const first = await run($, 'demo')
    const second = await run($, 'demo')
    expect(second.card).toBe(first.card)
    expect(first.card.split('\n').every((l: string) => [...l].length === 76)).toBe(true)
  })

  test('is not for sharing: demo share is refused and nothing is written', async ($, on) => {
    const world = worldOf(on)
    await $.session.start(SESSION)
    const r = await $.command.run({ command: 'wrapped', args: 'demo share' })
    expect(r.text).toContain('Usage: /wrapped')
    expect(world.writes).toEqual([])
    expect(world.copies).toEqual([])
  })

  test('the sample is drawn in colour like a real card', async ($, on) => {
    worldOf(on)
    await $.session.start(SESSION)
    const r = await $.command.run({ command: 'wrapped', args: 'demo week' })
    const colors = colorsOf(await $.ui.render(outputRow('wrapped', r.text!) as never))
    expect(colors).toContain('#D97757') // Claude
    expect(colors).toContain('#8FA8FF') // Codex
  })
})

describe('the card in colour', () => {
  test('draws the card it printed, each agent in its colour', async ($, on) => {
    worldOf(on, { files: FLEET })
    await $.session.start(SESSION)
    const r = await $.command.run({ command: 'wrapped', args: 'month' })
    const tree = await $.ui.render(outputRow('wrapped', r.text!) as never)
    const card = parseOutput(r.text)!.card
    expect(textOf(tree)).toBe(card.split('\n').join(''))
    const colors = colorsOf(tree)
    expect(colors).toContain('#D97757') // Claude
    expect(colors).toContain('#8FA8FF') // Codex
  })

  test('draws the card when the row comes back under the plugin name', async ($, on) => {
    worldOf(on)
    await $.session.start(SESSION)
    const r = await $.command.run({ command: 'wrapped', args: 'demo week' })
    const tree = await $.ui.render(outputRow('wrapped', `wrapped: ${r.text!}`) as never)
    expect(textOf(tree)).toBe(parseOutput(r.text)!.card.split('\n').join(''))
    expect(colorsOf(tree)).toContain('#D97757')
  })

  test("another command's output is left as it was", async ($, on) => {
    worldOf(on)
    on('ui.render', { component: 'CommandOutput' }, () => ({ type: 'Text', children: ['beneath'] }) as never)
    await $.session.start(SESSION)
    expect(textOf(await $.ui.render(outputRow('cost', 'Total cost: $1') as never))).toBe('beneath')
    expect(textOf(await $.ui.render(outputRow('wrapped', 'Unknown option: x') as never))).toBe('beneath')
  })
})

void NOW
