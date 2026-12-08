import { describe, expect, test } from 'claude-code/testing'

import { ROOT, SESSION, T, bandAt, beatOf, nodesOf, rowOf, textOf, unstamped, worldOf } from './world'

const BENEATH = { type: 'Text', children: ['beneath'] } as const
const row = (id: string) => `${ROOT}/state.d/${id}.json`
const beat = (id: string) => `${ROOT}/fleet.d/${id}.json`

async function drawn($: any) {
  return $.ui.render(bandAt() as never)
}

describe('the band', () => {
  test('nobody needs you: draws nothing of its own', async ($, on) => {
    const world = worldOf(on, {
      files: {
        [row('working')]: rowOf({ state: 'tool' }),
        [row('idle')]: rowOf({ state: 'idle' }),
        [row('sess-1')]: rowOf({ agent: 'claude', state: 'permission' }), // this session
        [row('hidden')]: rowOf({ started: false }),
        [row('ancient')]: rowOf({ ts: T - 86_401, pid: 0 }),
        [row('broken')]: '{"agent":',
        [row('array')]: '[1,2]',
        [row('null')]: 'null',
        [row('agentbar-demo')]: rowOf({ agent: 'claude', project: 'Try AgentBar' }), // the app's demo
      },
    })
    on('ui.render', { component: 'AbovePrompt' }, () => BENEATH as never)
    await $.session.start(SESSION)
    await world.clock.advance(4000)
    expect(unstamped(await drawn($))).toEqual(BENEATH)
  })

  test('another agent waiting: one line, agent, project, what it wants, and Jump', async ($, on) => {
    const world = worldOf(on, { files: { [row('codex-019a')]: rowOf({}) } })
    await $.session.start(SESSION)
    const tree = await drawn($)
    expect(textOf(tree)).toBe('● Codex · api-server needs approvalJump')
    const who = nodesOf(tree).find(n => textOf(n) === 'Codex' && n.props?.color)
    expect(who?.props?.color, 'the agent in its brand colour').toBe('#10A37F')

    await $.ui.press({ plugin: 'fleet', key: 'fleet-jump' })
    expect(world.runs.filter(r => r[0] === '/usr/bin/open'))
      .toEqual([['/usr/bin/open', 'agentbar://focus?session=codex-019a']])
  })

  test('without the AgentBar app there is no Jump', async ($, on) => {
    worldOf(on, { app: false, files: { [row('c')]: rowOf({}) } })
    await $.session.start(SESSION)
    expect(textOf(await drawn($))).toBe('● Codex · api-server needs approval')
  })

  test('a question, a failure, a finish: each in its own words', async ($, on) => {
    const world = worldOf(on, { files: { [row('g')]: rowOf({ agent: 'gemini', state: 'question', project: 'web' }) } })
    await $.session.start(SESSION)
    expect(textOf(await drawn($))).toBe('● Gemini · web has a questionJump')

    world.files.set(row('g'), rowOf({ agent: 'gemini', state: 'error', project: 'web' }))
    await world.clock.advance(2000)
    expect(textOf(await drawn($))).toBe('● Gemini · web failedJump')

    world.files.set(row('g'), rowOf({ agent: 'gemini', state: 'done', project: '' }))
    await world.clock.advance(2000)
    expect(textOf(await drawn($))).toBe('● Gemini finishedJump')
  })

  test('a finish counts for two minutes, then the line goes', async ($, on) => {
    const world = worldOf(on, { files: { [row('c')]: rowOf({ state: 'done' }) } })
    on('ui.render', { component: 'AbovePrompt' }, () => BENEATH as never)
    await $.session.start(SESSION)
    expect(textOf(await drawn($))).toContain('finished')
    await world.clock.advance(118_000)
    expect(textOf(await drawn($))).toContain('finished')
    await world.clock.advance(4000)
    expect(unstamped(await drawn($))).toEqual(BENEATH)
  })

  test('several: the most urgent first, and how many more', async ($, on) => {
    worldOf(on, {
      files: {
        [row('done')]: rowOf({ agent: 'cursor', state: 'done', ts: T - 5 }),
        [row('q')]: rowOf({ agent: 'gemini', state: 'question', ts: T - 50 }),
        [row('p-new')]: rowOf({ agent: 'codex', project: 'new', ts: T - 1 }),
        [row('p-old')]: rowOf({ agent: 'copilot', project: 'old', ts: T - 30 }),
      },
    })
    await $.session.start(SESSION)
    expect(textOf(await drawn($))).toBe('● Copilot · old needs approval · +3 moreJump')
  })

  test('an agent AgentBar does not know is named by its row, in a colour of its own', async ($, on) => {
    worldOf(on, { files: { [row('a')]: rowOf({ agent: 'aider', agent_name: 'Aider\u0007\n', project: 'cli' }) } })
    await $.session.start(SESSION)
    const tree = await drawn($)
    expect(textOf(tree)).toBe('● Aider · cli needs approvalJump')
    const who = nodesOf(tree).find(n => textOf(n) === 'Aider' && n.props?.color)
    expect(who?.props?.color).toMatch(/^#[0-9a-f]{6}$/)
  })

  test('a Claude Code session holding a command for you counts, unless its row moved since', async ($, on) => {
    const held = (since: number) => JSON.stringify({ v: 1, held: { tool: 'Bash', since } })
    worldOf(on, {
      files: {
        [row('moved')]: rowOf({ agent: 'claude', state: 'tool', ts: T }),
        [`${ROOT}/mods.d/moved.json`]: held(T - 10),
        [row('held')]: rowOf({ agent: 'claude', state: 'tool', project: 'web', ts: T - 20 }),
        [`${ROOT}/mods.d/held.json`]: held(T - 10),
      },
    })
    await $.session.start(SESSION)
    expect(textOf(await drawn($))).toBe('● Claude · web is holding a command for youJump')
  })

  test('a row whose process is gone is dead; one whose ps cannot answer is kept', async ($, on) => {
    const world = worldOf(on, {
      alive: [222],
      files: {
        [row('dead')]: rowOf({ agent: 'gemini', pid: 111, ts: T - 1 }),
        [row('live')]: rowOf({ agent: 'codex', pid: 222, ts: T }),
      },
    })
    await $.session.start(SESSION)
    expect(textOf(await drawn($))).toBe('● Codex · api-server needs approvalJump')
    expect(world.runs.some(r => r[0] === '/bin/ps')).toBe(true)
  })

  test('ps refused: nobody is declared dead', async ($, on) => {
    const world = worldOf(on, { files: { [row('x')]: rowOf({ pid: 111 }) } })
    world.psFails.value = true
    await $.session.start(SESSION)
    expect(textOf(await drawn($))).toContain('needs approval')
  })

  test('a cloud row is never checked against local processes', async ($, on) => {
    const world = worldOf(on, { files: { [row('d')]: rowOf({ agent: 'devin', entrypoint: 'cloud', pid: 999, project: '' }) } })
    await $.session.start(SESSION)
    expect(textOf(await drawn($))).toBe('● Devin needs approvalJump')
    expect(world.runs.some(r => r[0] === '/bin/ps')).toBe(false)
  })

  test('a wait with no pid goes quiet after ten minutes', async ($, on) => {
    worldOf(on, { files: { [row('x')]: rowOf({ pid: 0, ts: T - 601 }) } })
    on('ui.render', { component: 'AbovePrompt' }, () => BENEATH as never)
    await $.session.start(SESSION)
    expect(unstamped(await drawn($))).toEqual(BENEATH)
  })

  test('yields to a survey', async ($, on) => {
    worldOf(on, { files: { [row('c')]: rowOf({}) } })
    on('ui.render', { component: 'AbovePrompt' }, () => BENEATH as never)
    await $.session.start(SESSION)
    expect(unstamped(await $.ui.render(bandAt(100, true) as never))).toEqual(BENEATH)
  })

  test('asks for a redraw only when who needs you changes', async ($, on) => {
    const world = worldOf(on)
    await $.session.start(SESSION)
    await world.clock.advance(6000)
    expect(world.invalidations, 'nobody, and still nobody').toBe(0)

    world.files.set(row('c'), rowOf({}))
    await world.clock.advance(2000)
    expect(world.invalidations).toBe(1)
    await world.clock.advance(6000)
    expect(world.invalidations, 'the same one still waiting').toBe(1)

    world.files.set(row('c'), rowOf({ state: 'tool' }))
    await world.clock.advance(2000)
    expect(world.invalidations, 'answered: the line goes').toBe(2)
  })
})

describe('works alone: heartbeats from other fleet sessions', () => {
  test('another Claude Code session running fleet, with no AgentBar at all', async ($, on) => {
    worldOf(on, { app: false, files: { [beat('other')]: beatOf({ state: 'permission', project: 'web' }) } })
    await $.session.start(SESSION)
    expect(textOf(await drawn($))).toBe('● Claude · web needs approval')
  })

  test('a heartbeat never gets Jump: the app has no row to focus', async ($, on) => {
    worldOf(on, { files: { [beat('other')]: beatOf({ state: 'question' }) } })
    await $.session.start(SESSION)
    expect(textOf(await drawn($))).toBe('● Claude · web has a question')
  })

  test('a heartbeat older than a minute is a dead session', async ($, on) => {
    const world = worldOf(on, { files: { [beat('other')]: beatOf({}) } })
    on('ui.render', { component: 'AbovePrompt' }, () => BENEATH as never)
    await $.session.start(SESSION)
    expect(textOf(await drawn($))).toContain('needs approval')
    await world.clock.advance(62_000)
    expect(unstamped(await drawn($))).toEqual(BENEATH)
  })

  test('a finish in a heartbeat counts from when it finished, not the last beat', async ($, on) => {
    worldOf(on, { files: { [beat('other')]: beatOf({ state: 'done', since: T - 200, ts: T }) } })
    on('ui.render', { component: 'AbovePrompt' }, () => BENEATH as never)
    await $.session.start(SESSION)
    expect(unstamped(await drawn($))).toEqual(BENEATH)
  })

  test('a session with a state.d row and a heartbeat is counted once', async ($, on) => {
    worldOf(on, {
      files: {
        [row('both')]: rowOf({ agent: 'claude', state: 'permission', project: 'web' }),
        [beat('both')]: beatOf({ state: 'permission' }),
      },
    })
    await $.session.start(SESSION)
    expect(textOf(await drawn($))).toBe('● Claude · web needs approvalJump')
  })

  test('this session\'s own heartbeat is never shown', async ($, on) => {
    worldOf(on, { files: { [beat('sess-1')]: beatOf({}) } })
    on('ui.render', { component: 'AbovePrompt' }, () => BENEATH as never)
    await $.session.start(SESSION)
    expect(unstamped(await drawn($))).toEqual(BENEATH)
  })
})

describe('options', () => {
  test('band off: nothing drawn, nothing polled, the heartbeat still kept', { options: { band: false } }, async ($, on) => {
    const world = worldOf(on, { files: { [row('c')]: rowOf({}) } })
    on('ui.render', { component: 'AbovePrompt' }, () => BENEATH as never)
    await $.session.start(SESSION)
    await world.clock.advance(4000)
    expect(unstamped(await drawn($))).toEqual(BENEATH)
    expect(world.files.has(beat('sess-1'))).toBe(true)
  })

  test('finished off: only waits', { options: { finished: false } }, async ($, on) => {
    worldOf(on, { files: { [row('c')]: rowOf({ state: 'done' }) } })
    on('ui.render', { component: 'AbovePrompt' }, () => BENEATH as never)
    await $.session.start(SESSION)
    expect(unstamped(await drawn($))).toEqual(BENEATH)
  })
})

describe('edges', () => {
  test('no ~/.agentbar at all: nothing drawn, nothing thrown', async ($, on) => {
    const world = worldOf(on, { app: false })
    on('ui.render', { component: 'AbovePrompt' }, () => BENEATH as never)
    expect(await $.session.start(SESSION)).toEqual({ cwd: SESSION.cwd })
    await world.clock.advance(10_000)
    expect(unstamped(await drawn($))).toEqual(BENEATH)
  })

  test('AGENTBAR_HOME is followed only when absolute', async ($, on) => {
    worldOf(on, {
      env: { HOME: '/Users/me', AGENTBAR_HOME: '/tmp/ab' },
      files: { '/tmp/ab/state.d/c.json': rowOf({}) },
    })
    await $.session.start(SESSION)
    expect(textOf(await drawn($))).toContain('Codex')
  })

  test('a relative AGENTBAR_HOME falls back to ~/.agentbar', async ($, on) => {
    worldOf(on, {
      env: { HOME: '/Users/me', AGENTBAR_HOME: 'rel/ab' },
      files: { [row('c')]: rowOf({}) },
    })
    await $.session.start(SESSION)
    expect(textOf(await drawn($))).toContain('Codex')
  })

  test('a crowded state.d: at most 64 rows read a poll, the band still one line', async ($, on) => {
    const files: Record<string, string> = {}
    for (let i = 0; i < 500; i++) files[row(`s${String(i).padStart(3, '0')}`)] = rowOf({ ts: T - i })
    const world = worldOf(on, { files })
    await $.session.start(SESSION)
    expect(world.reads).toBeLessThanOrEqual(64 * 2 + 4)
    expect(textOf(await drawn($))).toMatch(/needs approval · \+63 moreJump$/)
  })

  test('huge strings in a row are cut, not drawn whole', async ($, on) => {
    worldOf(on, { files: { [row('c')]: rowOf({ agent: 'x'.repeat(5000), agent_name: 'y'.repeat(5000), project: 'p'.repeat(5000) }) } })
    await $.session.start(SESSION)
    const text = textOf(await drawn($))
    expect(text.length).toBeLessThan(120)
  })

  test('absurd times are ignored, never thrown on', async ($, on) => {
    worldOf(on, { files: { [row('c')]: rowOf({ ts: 1e300, pid: -5 }), [row('d')]: rowOf({ ts: 'soon', pid: 2 ** 40 }) } })
    await $.session.start(SESSION)
    expect(textOf(await drawn($))).toContain('needs approval')
  })
})
