import { describe, expect, test } from 'claude-code/testing'

import { ROOT, SESSION, T, bandAt, beatOf, edit, rowOf, textOf, unstamped, worldOf } from './world'

const BENEATH = { type: 'Text', children: ['beneath'] } as const
const row = (id: string) => `${ROOT}/state.d/${id}.json`
const beat = (id: string) => `${ROOT}/radar.d/${id}.json`
const AUTH = '/work/api/src/auth.ts'
const REPO = { '/work/api/.git/HEAD': 'ref: refs/heads/main\n' }

const drawn = ($: any) => $.ui.render(bandAt() as never)

describe('file collisions', () => {
  test('another agent edited the file this session just edited', async ($, on) => {
    const world = worldOf(on, { files: { [row('codex-1')]: rowOf({ edits: [{ path: AUTH, ts: T - 120 }] }) } })
    await $.session.start(SESSION)
    await $.tool.call(edit(AUTH))
    await world.clock.advance(2000)
    expect(textOf(await drawn($))).toBe('■ Codex is editing src/auth.ts too · api-serverJump')

    await $.ui.press({ plugin: 'collision-radar', key: 'radar-jump' })
    expect(world.runs.filter(r => r[0] === '/usr/bin/open'))
      .toEqual([['/usr/bin/open', 'agentbar://focus?session=codex-1']])
  })

  test('the same kind of agent is "another Claude"', async ($, on) => {
    const world = worldOf(on, {
      files: { [row('c2')]: rowOf({ agent: 'claude', project: 'api', edits: [{ path: AUTH, ts: T }] }) },
    })
    await $.session.start(SESSION)
    await $.tool.call(edit(AUTH))
    await world.clock.advance(2000)
    expect(textOf(await drawn($))).toBe('■ Another Claude is editing src/auth.ts too · apiJump')
  })

  test('the same file however it is spelled: a link, `..`, another case', async ($, on) => {
    const world = worldOf(on, {
      links: { '/Users/me/code': '/work' },
      files: { [row('g')]: rowOf({ agent: 'gemini', project: 'web', edits: [{ path: '/Users/me/code/API/src/../src/Auth.ts', ts: T }] }) },
    })
    await $.session.start(SESSION)
    await $.tool.call(edit(AUTH))
    await world.clock.advance(2000)
    expect(textOf(await drawn($))).toContain('Gemini is editing')
  })

  test('two edits more than ten minutes apart are not a collision', async ($, on) => {
    const world = worldOf(on, { files: { [row('codex-1')]: rowOf({ edits: [{ path: AUTH, ts: T - 601 }] }) } })
    on('ui.render', { component: 'AbovePrompt' }, () => BENEATH as never)
    await $.session.start(SESSION)
    await $.tool.call(edit(AUTH))
    await world.clock.advance(2000)
    expect(unstamped(await drawn($))).toEqual(BENEATH)
  })

  test('the line goes once the later edit is fifteen minutes old', async ($, on) => {
    const world = worldOf(on, { files: { [row('codex-1')]: rowOf({ edits: [{ path: AUTH, ts: T }] }) } })
    on('ui.render', { component: 'AbovePrompt' }, () => BENEATH as never)
    await $.session.start(SESSION)
    await $.tool.call(edit(AUTH))
    await world.clock.advance(2000)
    expect(textOf(await drawn($))).toContain('Codex is editing')
    await world.clock.advance(14 * 60_000)
    expect(textOf(await drawn($))).toContain('Codex is editing')
    await world.clock.advance(62_000)
    expect(unstamped(await drawn($))).toEqual(BENEATH)
  })

  test('several on one file: the newest named, the rest counted', async ($, on) => {
    const world = worldOf(on, {
      files: {
        [row('a')]: rowOf({ agent: 'gemini', project: 'web', edits: [{ path: AUTH, ts: T - 60 }] }),
        [row('b')]: rowOf({ agent: 'cursor', project: 'cli', edits: [{ path: AUTH, ts: T - 10 }] }),
      },
    })
    await $.session.start(SESSION)
    await $.tool.call(edit(AUTH))
    await world.clock.advance(2000)
    expect(textOf(await drawn($))).toBe('■ Cursor is editing src/auth.ts too · cli · +1 moreJump')
  })

  test('a file outside this folder is named from ~', async ($, on) => {
    const other = '/Users/me/notes/plan.md'
    const world = worldOf(on, { dirs: ['/Users/me/notes'], files: { [row('c')]: rowOf({ project: '', edits: [{ path: other, ts: T }] }) } })
    await $.session.start(SESSION)
    await $.tool.call({ tool: 'Write', file_path: other, content: 'x', tool_use_id: 't' } as never)
    await world.clock.advance(2000)
    expect(textOf(await drawn($))).toBe('■ Codex is editing ~/notes/plan.md too' + 'Jump')
  })

  test('only edits that went through count, and only absolute paths', async ($, on) => {
    const world = worldOf(on, { files: { [row('c')]: rowOf({ edits: [{ path: AUTH, ts: T }, { path: '/work/api/b.ts', ts: T }] }) } })
    on('ui.render', { component: 'AbovePrompt' }, () => BENEATH as never)
    await $.session.start(SESSION)
    world.toolAnswer.value = { deny: 'refused' }
    await $.tool.call(edit(AUTH))
    world.toolAnswer.value = { result: 'x', text: 'boom', isError: true }
    await $.tool.call(edit('/work/api/b.ts'))
    world.toolAnswer.value = { result: 'ok', text: 'ok' }
    await $.tool.call(edit('src/auth.ts'))
    await world.clock.advance(2000)
    expect(unstamped(await drawn($))).toEqual(BENEATH)
  })

  test('a NotebookEdit counts by its notebook_path', async ($, on) => {
    const nb = '/work/api/n.ipynb'
    const world = worldOf(on, { files: { [row('c')]: rowOf({ edits: [{ path: nb, ts: T }] }) } })
    await $.session.start(SESSION)
    await $.tool.call({ tool: 'NotebookEdit', notebook_path: nb, new_source: 'x', tool_use_id: 'n' } as never)
    await world.clock.advance(2000)
    expect(textOf(await drawn($))).toContain('editing n.ipynb too')
  })
})

describe('shared working trees', () => {
  test('an agent that reports no edits counts in its cwd\'s tree while it works', async ($, on) => {
    const world = worldOf(on, {
      files: { ...REPO, [row('g')]: rowOf({ agent: 'gemini', state: 'tool', cwd: '/work/api/web' }) },
      dirs: ['/work/api/.git', '/work/api/web'],
    })
    await $.session.start(SESSION)
    await $.tool.call(edit(AUTH))
    await world.clock.advance(2000)
    expect(textOf(await drawn($))).toBe('□ Gemini works in this tree (main)Jump')
  })

  test('not while it is idle', async ($, on) => {
    const world = worldOf(on, {
      files: { ...REPO, [row('g')]: rowOf({ agent: 'gemini', state: 'done' }) }, dirs: ['/work/api/.git'],
    })
    on('ui.render', { component: 'AbovePrompt' }, () => BENEATH as never)
    await $.session.start(SESSION)
    await $.tool.call(edit(AUTH))
    await world.clock.advance(2000)
    expect(unstamped(await drawn($))).toEqual(BENEATH)
  })

  test('a linked worktree is a tree of its own', async ($, on) => {
    const world = worldOf(on, {
      files: {
        ...REPO,
        '/work/api-wt/.git': 'gitdir: /work/api/.git/worktrees/wt\n',
        [row('g')]: rowOf({ agent: 'gemini', state: 'tool', cwd: '/work/api-wt' }),
      },
      dirs: ['/work/api/.git', '/work/api-wt'],
    })
    on('ui.render', { component: 'AbovePrompt' }, () => BENEATH as never)
    await $.session.start(SESSION)
    await $.tool.call(edit(AUTH))
    await world.clock.advance(2000)
    expect(unstamped(await drawn($))).toEqual(BENEATH)
  })

  test('a Claude session counts by its edits, not its cwd', async ($, on) => {
    const world = worldOf(on, {
      files: {
        ...REPO,
        [row('idle-claude')]: rowOf({ agent: 'claude', state: 'tool', edits: [] }),
        [row('busy-claude')]: rowOf({ agent: 'claude', state: 'idle', edits: [{ path: '/work/api/README.md', ts: T - 30 }] }),
      },
      dirs: ['/work/api/.git'],
    })
    await $.session.start(SESSION)
    await $.tool.call(edit(AUTH))
    await world.clock.advance(2000)
    expect(textOf(await drawn($))).toBe('□ Another Claude works in this tree (main)Jump')
  })

  test('a detached HEAD shows its short sha; a worktree its own branch', async ($, on) => {
    const world = worldOf(on, {
      files: {
        '/work/api/.git': 'gitdir: /repos/api/.git/worktrees/api\n',
        '/repos/api/.git/worktrees/api/HEAD': '4f9c2e1ab3d4e5f6\n',
        [row('g')]: rowOf({ agent: 'gemini', state: 'thinking', cwd: '/work/api' }),
      },
    })
    await $.session.start(SESSION)
    await $.tool.call(edit(AUTH))
    await world.clock.advance(2000)
    expect(textOf(await drawn($))).toBe('□ Gemini works in this tree (4f9c2e1)Jump')
  })

  test('a file collision outranks a shared tree', async ($, on) => {
    const world = worldOf(on, {
      files: {
        ...REPO,
        [row('g')]: rowOf({ agent: 'gemini', state: 'tool' }),
        [row('c')]: rowOf({ agent: 'codex', edits: [{ path: AUTH, ts: T - 100 }] }),
      },
      dirs: ['/work/api/.git'],
    })
    await $.session.start(SESSION)
    await $.tool.call(edit(AUTH))
    await world.clock.advance(2000)
    expect(textOf(await drawn($))).toBe('■ Codex is editing src/auth.ts too · api-serverJump')
  })

  test('trees off: only files', { options: { trees: false } }, async ($, on) => {
    const world = worldOf(on, {
      files: { ...REPO, [row('g')]: rowOf({ agent: 'gemini', state: 'tool' }) }, dirs: ['/work/api/.git'],
    })
    on('ui.render', { component: 'AbovePrompt' }, () => BENEATH as never)
    await $.session.start(SESSION)
    await $.tool.call(edit(AUTH))
    await world.clock.advance(2000)
    expect(unstamped(await drawn($))).toEqual(BENEATH)
  })
})

describe('who counts as live', () => {
  for (const [what, fields] of [
    ['a cloud row', { entrypoint: 'cloud' }],
    ['a row never started', { started: false }],
    ['a row a day old', { ts: T - 86_401 }],
    ['a row whose process is gone', { pid: 4242 }],
  ] as const) {
    test(`${what} is ignored`, async ($, on) => {
      const world = worldOf(on, { files: { [row('c')]: rowOf({ ...fields, edits: [{ path: AUTH, ts: T }] }) } })
      on('ui.render', { component: 'AbovePrompt' }, () => BENEATH as never)
      await $.session.start(SESSION)
      await $.tool.call(edit(AUTH))
      await world.clock.advance(2000)
      expect(unstamped(await drawn($))).toEqual(BENEATH)
    })
  }

  test('AgentBar\'s demo row is ignored', async ($, on) => {
    const world = worldOf(on, { files: { [row('agentbar-demo')]: rowOf({ agent: 'claude', edits: [{ path: AUTH, ts: T }] }) } })
    on('ui.render', { component: 'AbovePrompt' }, () => BENEATH as never)
    await $.session.start(SESSION)
    await $.tool.call(edit(AUTH))
    await world.clock.advance(2000)
    expect(unstamped(await drawn($))).toEqual(BENEATH)
  })

  test('a row whose process is alive counts', async ($, on) => {
    const world = worldOf(on, { alive: [4242], files: { [row('c')]: rowOf({ pid: 4242, edits: [{ path: AUTH, ts: T }] }) } })
    await $.session.start(SESSION)
    await $.tool.call(edit(AUTH))
    await world.clock.advance(2000)
    expect(textOf(await drawn($))).toContain('Codex is editing')
  })
})

describe('works alone: heartbeats', () => {
  test('this session\'s heartbeat carries its edits ring, written atomically', async ($, on) => {
    const world = worldOf(on)
    await $.session.start(SESSION)
    await $.tool.call(edit(AUTH))
    const b = JSON.parse(world.files.get(beat('sess-1'))!)
    expect(b).toMatchObject({ v: 1, agent: 'claude', session_id: 'sess-1', cwd: '/work/api', edits: [{ path: AUTH, ts: T }] })
    expect(world.writes.every(w => w.path.endsWith('.tmp'))).toBe(true)
  })

  test('the ring holds 20, one entry a path, newest last', async ($, on) => {
    const world = worldOf(on)
    await $.session.start(SESSION)
    for (let i = 0; i < 25; i++) await $.tool.call(edit(`/work/api/f${i}.ts`, `t${i}`))
    await world.clock.advance(1000)
    await $.tool.call(edit('/work/api/f10.ts', 'again'))
    const edits = JSON.parse(world.files.get(beat('sess-1'))!).edits
    expect(edits.length).toBe(20)
    expect(edits[edits.length - 1]).toEqual({ path: '/work/api/f10.ts', ts: T + 1 })
    expect(edits.filter((e: any) => e.path === '/work/api/f10.ts').length).toBe(1)
  })

  test('another Claude Code session running collision-radar, no AgentBar at all', async ($, on) => {
    const world = worldOf(on, { app: false, files: { [beat('other')]: beatOf({ edits: [{ path: AUTH, ts: T }] }) } })
    await $.session.start(SESSION)
    await $.tool.call(edit(AUTH))
    await world.clock.advance(2000)
    expect(textOf(await drawn($))).toBe('■ Another Claude is editing src/auth.ts too · api')
  })

  test('a heartbeat never gets Jump: the app has no row for it', async ($, on) => {
    const world = worldOf(on, { files: { [beat('other')]: beatOf({ edits: [{ path: AUTH, ts: T }] }) } })
    await $.session.start(SESSION)
    await $.tool.call(edit(AUTH))
    await world.clock.advance(2000)
    expect(textOf(await drawn($)).endsWith('Jump')).toBe(false)
  })

  test('a heartbeat older than a minute is a dead session', async ($, on) => {
    const world = worldOf(on, { files: { [beat('other')]: beatOf({ ts: T - 61, edits: [{ path: AUTH, ts: T - 61 }] }) } })
    on('ui.render', { component: 'AbovePrompt' }, () => BENEATH as never)
    await $.session.start(SESSION)
    await $.tool.call(edit(AUTH))
    await world.clock.advance(2000)
    expect(unstamped(await drawn($))).toEqual(BENEATH)
  })

  test('a session with a row and a heartbeat is counted once, from the row', async ($, on) => {
    const world = worldOf(on, {
      files: {
        [row('both')]: rowOf({ agent: 'claude', project: 'from-row', edits: [{ path: AUTH, ts: T }] }),
        [beat('both')]: beatOf({ project: 'from-beat', edits: [{ path: AUTH, ts: T }] }),
      },
    })
    await $.session.start(SESSION)
    await $.tool.call(edit(AUTH))
    await world.clock.advance(2000)
    expect(textOf(await drawn($))).toBe('■ Another Claude is editing src/auth.ts too · from-rowJump')
  })

  test('removed at session end, and not written again', async ($, on) => {
    const world = worldOf(on)
    await $.session.start(SESSION)
    expect(world.files.has(beat('sess-1'))).toBe(true)
    await $.session.end({ reason: 'other', sessionId: 'sess-1' } as never)
    expect(world.files.has(beat('sess-1'))).toBe(false)
    await world.clock.advance(30_000)
    expect(world.files.has(beat('sess-1'))).toBe(false)
  })

  test('the AgentBar hook\'s ring for this session joins its own', async ($, on) => {
    const world = worldOf(on, {
      files: {
        [row('sess-1')]: rowOf({ agent: 'claude', edits: [{ path: AUTH, ts: T - 30 }] }),
        [row('c')]: rowOf({ edits: [{ path: AUTH, ts: T }] }),
        '/work/api/other.ts': '',
      },
    })
    await $.session.start(SESSION)
    await $.tool.call(edit('/work/api/other.ts'))
    await world.clock.advance(2000)
    expect(textOf(await drawn($))).toContain('Codex is editing src/auth.ts too')
  })
})

describe('edges', () => {
  test('no edits of its own: reads nobody, draws nothing', async ($, on) => {
    const world = worldOf(on, { files: { [row('c')]: rowOf({ edits: [{ path: AUTH, ts: T }] }) } })
    on('ui.render', { component: 'AbovePrompt' }, () => BENEATH as never)
    await $.session.start(SESSION)
    await world.clock.advance(10_000)
    expect(world.lists).toBe(0)
    expect(unstamped(await drawn($))).toEqual(BENEATH)
  })

  test('no ~/.agentbar at all: nothing drawn, nothing thrown', async ($, on) => {
    const world = worldOf(on, { app: false })
    on('ui.render', { component: 'AbovePrompt' }, () => BENEATH as never)
    await $.session.start(SESSION)
    await $.tool.call(edit(AUTH))
    await world.clock.advance(10_000)
    expect(unstamped(await drawn($))).toEqual(BENEATH)
  })

  test('malformed rows and rings are skipped', async ($, on) => {
    const world = worldOf(on, {
      files: {
        [row('broken')]: '{"edits":[',
        [row('arr')]: '[]',
        [row('bad-ring')]: rowOf({ edits: 'nope' }),
        [row('bad-items')]: rowOf({ edits: [null, 5, { path: 7 }, { path: 'rel.ts', ts: T }, { path: AUTH, ts: 1e300 }, { path: AUTH + '\n', ts: T }] }),
        [row('good')]: rowOf({ agent: 'qwen', project: 'q', edits: [{ path: AUTH, ts: T }] }),
      },
    })
    await $.session.start(SESSION)
    await $.tool.call(edit(AUTH))
    await world.clock.advance(2000)
    expect(textOf(await drawn($))).toBe('■ Qwen is editing src/auth.ts too · qJump')
  })

  test('a huge ring: only the newest 20 are read', async ($, on) => {
    const edits = Array.from({ length: 10_000 }, (_, i) => ({ path: `/work/api/g${i}.ts`, ts: T }))
    edits[0] = { path: AUTH, ts: T } // the oldest, past the 20 kept
    const world = worldOf(on, { files: { [row('c')]: rowOf({ edits }) } })
    on('ui.render', { component: 'AbovePrompt' }, () => BENEATH as never)
    await $.session.start(SESSION)
    await $.tool.call(edit(AUTH))
    await world.clock.advance(2000)
    expect(unstamped(await drawn($))).toEqual(BENEATH)
  })

  test('yields to a survey', async ($, on) => {
    const world = worldOf(on, { files: { [row('c')]: rowOf({ edits: [{ path: AUTH, ts: T }] }) } })
    on('ui.render', { component: 'AbovePrompt' }, () => BENEATH as never)
    await $.session.start(SESSION)
    await $.tool.call(edit(AUTH))
    await world.clock.advance(2000)
    expect(unstamped(await $.ui.render(bandAt(100, true) as never))).toEqual(BENEATH)
  })

  test('band off: nothing drawn, the heartbeat still kept', { options: { band: false } }, async ($, on) => {
    const world = worldOf(on, { files: { [row('c')]: rowOf({ edits: [{ path: AUTH, ts: T }] }) } })
    on('ui.render', { component: 'AbovePrompt' }, () => BENEATH as never)
    await $.session.start(SESSION)
    await $.tool.call(edit(AUTH))
    await world.clock.advance(2000)
    expect(unstamped(await drawn($))).toEqual(BENEATH)
    expect(JSON.parse(world.files.get(beat('sess-1'))!).edits.length).toBe(1)
  })

  test('every hook hands back what was beneath it', async ($, on) => {
    const world = worldOf(on)
    await $.session.start(SESSION)
    world.toolAnswer.value = { deny: 'held by another mod' }
    expect(await $.tool.call(edit(AUTH))).toEqual({ deny: 'held by another mod' })
    expect(await $.session.start(SESSION)).toEqual({ cwd: SESSION.cwd })
  })
})
