import { describe, expect, test } from 'claude-code/testing'

import { HOME, NOW, ROOT, SESSION, ledgerLine, outputRow, rowsOf, textOf, worldOf } from './world'
import { WIDTH, dayKey, slip } from '../hooks/receipt.js'
import { dayOf, parseOutput } from '../hooks/register.js'

const NOW_S = Math.floor(NOW / 1000)
const TODAY = `${ROOT}/receipt.d/${dayKey(NOW_S)}.jsonl`

const check = (tool: string, input: Record<string, unknown>, id: string) => ({ tool, input, tool_use_id: id }) as never
const call = (tool: string, input: Record<string, unknown>, id: string) => ({ tool, ...input, tool_use_id: id }) as never

// A mod seated beneath the one under test (the `append` tier is inside `user`).
const beneath = (register: (on: any) => void) =>
  ({ name: 'beneath', tier: 'append', register: register as never }) as const

const receipt = async ($: any, args = '') => {
  const r = await $.command.run({ command: 'receipt', args })
  const m = /^```\n([\s\S]*)\n```$/.exec(r.text)
  return { ...r, slip: m ? m[1]! : '' }
}

// ---- Rule 1: a mod answers nothing --------------------------------------------------------

describe('every hook hands back exactly what was beneath it', () => {
  const verdicts = [
    { decision: 'allow', rule: 'Bash(git status:*)', reason: 'matched' },
    { decision: 'allow' },
    { decision: 'allow', hook: 'PreToolUse' },
    { decision: 'deny', rule: 'Bash(rm:*)', reason: 'Permission to use Bash with command rm x has been denied.' },
    { decision: 'deny', reason: 'a later mod said no' },
    { decision: 'ask', reason: 'touch needs approval' },
    { decision: 'ask' },
  ] as const

  for (const verdict of verdicts) {
    test(`tool.check ${JSON.stringify(verdict)}`, async ($, on) => {
      worldOf(on)
      on('tool.check', () => ({ ...verdict }) as never)
      await $.session.start(SESSION)
      expect(await $.tool.check(check('Bash', { command: 'x' }, 'toolu_1'))).toEqual(verdict)
    })

    test(`tool.check ${JSON.stringify(verdict)}, with the disk refusing every write and no HOME`, async ($, on) => {
      const world = worldOf(on, { env: {} })
      world.failWrites.value = true
      on('tool.check', () => ({ ...verdict }) as never)
      await $.session.start(SESSION)
      expect(await $.tool.check(check('Edit', { file_path: '/x' }, 'toolu_2'))).toEqual(verdict)
      await world.clock.advance(1000)
      expect(world.writes).toEqual([])
    })
  }

  test('tool.call: a refusal beneath is returned as it refused', async ($, on) => {
    worldOf(on)
    on('tool.call', () => ({ deny: 'held by another mod' }))
    await $.session.start(SESSION)
    expect(await $.tool.call(call('Bash', { command: 'rm -rf build' }, 'toolu_9'))).toEqual({ deny: 'held by another mod' })
  })

  test('tool.call: a result is returned as it came', async ($, on) => {
    worldOf(on)
    on('tool.call', () => ({ result: 'ok', text: 'ok' }) as never)
    await $.session.start(SESSION)
    expect(await $.tool.call(call('Bash', { command: 'ls' }, 'toolu_8'))).toMatchObject({ result: 'ok', text: 'ok' })
  })

  test('session.start and session.end hand back what beneath answered', async ($, on) => {
    worldOf(on)
    expect(await $.session.start(SESSION)).toEqual({ cwd: SESSION.cwd })
    expect(await $.session.end({ reason: 'other', sessionId: 'sess-1', resume: { id: 'sess-1' } } as never)).toEqual({ sessionId: 'sess-1' })
  })
})

// ---- What a row says --------------------------------------------------------------------------

describe('the rows', () => {
  test('a rule allow, written a second later, only the four input keys kept', async ($, on) => {
    const world = worldOf(on)
    on('tool.check', () => ({ decision: 'allow', rule: 'Bash(git status:*)' }))
    await $.session.start(SESSION)
    await $.tool.check(check('Bash', { command: 'git status --short', description: 'Status', timeout: 5, env: { SECRET: 'x' } }, 'toolu_1'))
    expect(world.writes).toEqual([]) // debounced
    await world.clock.advance(1000)
    expect(rowsOf(world, TODAY)).toEqual([{
      v: 1, id: 'toolu_1', ts: NOW_S, session: 'sess-1', project: 'api', tool: 'Bash',
      input: { command: 'git status --short', description: 'Status' },
      verdict: 'allow', by: 'rule', rule: 'Bash(git status:*)', reason: '',
    }])
  })

  test('who decided: rule, mode, a hook by name, a mod by its reason', async ($, on) => {
    const world = worldOf(on)
    const answers: Record<string, unknown> = {
      t_rule: { decision: 'deny', rule: 'Bash(rm:*)', reason: 'Permission to use Bash with command rm x has been denied.' },
      t_mode: { decision: 'allow' },
      t_hook: { decision: 'allow', hook: 'PreToolUse' },
      t_mod: { decision: 'deny', reason: 'sec policy: no curl here' },
    }
    on('tool.check', ($, e) => answers[e.tool_use_id ?? ''] as never)
    await $.session.start(SESSION)
    for (const id of Object.keys(answers)) await $.tool.check(check('Bash', { command: id }, id))
    await world.clock.advance(1000)
    expect(rowsOf(world, TODAY).map(r => [r.id, r.verdict, r.by, r.rule])).toEqual([
      ['t_rule', 'deny', 'rule', 'Bash(rm:*)'],
      ['t_mode', 'allow', 'mode', ''],
      ['t_hook', 'allow', 'hook', ''],
      ['t_mod', 'deny', 'hook', ''],
    ])
  })

  test('read-only tools, queries and asks are left out, and the deny an asked prompt returns', async ($, on) => {
    const world = worldOf(on)
    on('tool.check', ($, e) => (e.tool_use_id === 'ask' ? { decision: 'ask' } : { decision: 'allow' }) as never)
    on('tool.call', () => ({ deny: 'the user said no' }))
    await $.session.start(SESSION)
    for (const [i, tool] of ['Read', 'Glob', 'Grep', 'LS', 'TodoWrite', 'NotebookRead', 'WebSearch', 'ToolSearch', 'BashOutput'].entries()) {
      await $.tool.check(check(tool, { file_path: '/x' }, `r${i}`))
      await $.tool.call(call(tool, { file_path: '/x' }, `c${i}`))
    }
    await $.tool.check({ tool: 'Bash', input: { command: 'ls' } } as never) // a query, no call
    await $.tool.check(check('Bash', { command: 'touch x' }, 'ask'))
    await $.tool.call(call('Bash', { command: 'touch x' }, 'ask'))
    await $.tool.check(check('NotebookEdit', { notebook_path: '/n.ipynb' }, 'e1'))
    await world.clock.advance(1000)
    expect(rowsOf(world, TODAY).map(r => [r.tool, r.input])).toEqual([['NotebookEdit', { file_path: '/n.ipynb' }]])
  })

  // A hook beneath this mod in tool.call answers before tool.check is ever raised. The
  // test's own tool.call hook stands for the engine after the check, so the mod that
  // refuses is a plugin seated beneath, as in a session.
  test('a refusal from a hook beneath, in tool.call, is a hook deny with its reason', { plugins: [beneath((on: any) => {
    on('tool.call', () => ({ deny: 'held: outside the repo' }))
  })] }, async ($, on) => {
    const world = worldOf(on)
    await $.session.start(SESSION)
    expect(await $.tool.call(call('Bash', { command: 'touch /etc/x' }, 'toolu_h'))).toEqual({ deny: 'held: outside the repo' })
    await world.clock.advance(1000)
    expect(rowsOf(world, TODAY)).toMatchObject([{ id: 'toolu_h', verdict: 'deny', by: 'hook', reason: 'held: outside the repo', input: { command: 'touch /etc/x' } }])
  })

  // tool.check sees an ask before the mode settles it; tool.call sees what came of it.
  const STATE = { [`${ROOT}/state.d/sess-1.json`]: '{"agent":"claude","state":"tool"}' }
  const MARK = `${ROOT}/mods.d/.prompted-sess-1`
  const askThenRun = async ($: any, on: any, files: Record<string, string>, during?: (w: any) => void) => {
    const world = worldOf(on, { files })
    on('tool.check', () => ({ decision: 'ask', reason: 'mkdir needs approval' }))
    // The kit asks the call's own tool.check again inside $.tool.call, as a background
    // subagent's loop does: the mode settling the ask is a PermissionRequest allowing it.
    on('classic.PermissionRequest', () => ({ decision: { behavior: 'allow' } }) as never)
    on('tool.call', () => { during?.(world); return { result: 'ok' } as never })
    await $.session.start(SESSION)
    await $.tool.check(check('Bash', { command: 'mkdir out' }, 'toolu_auto'))
    const r = await $.tool.call(call('Bash', { command: 'mkdir out' }, 'toolu_auto'))
    await world.clock.advance(1000)
    return { world, r }
  }

  test('auto mode: an ask that ran with no prompt stamped by AgentBar is an auto allow', async ($, on) => {
    const { world, r } = await askThenRun($, on, STATE)
    expect(r).toEqual({ result: 'ok' })
    expect(rowsOf(world, TODAY).map(x => [x.id, x.by, x.verdict, x.input])).toEqual([['toolu_auto', 'auto', 'allow', { command: 'mkdir out' }]])
  })

  test('an ask the person was prompted for is not auto mode', async ($, on) => {
    const { world } = await askThenRun($, on, STATE, (w) => { w.files.set(MARK, String(NOW)) })
    expect(world.writes).toEqual([])
  })

  test('without AgentBar, an ask that ran is never called auto: nobody can tell it was not you', async ($, on) => {
    const { world } = await askThenRun($, on, {})
    expect(world.writes).toEqual([])
  })

  test('two sessions appending at once: the conditional write misses, retries, and keeps both', async ($, on) => {
    const world = worldOf(on)
    on('tool.check', () => ({ decision: 'allow' }))
    await $.session.start(SESSION)
    await $.tool.check(check('Edit', { file_path: '/a' }, 'mine'))
    world.race.value = () => {
      world.files.set(TODAY, JSON.stringify({ v: 1, id: 'theirs', ts: NOW_S, tool: 'Write', input: {}, verdict: 'allow', by: 'mode' }) + '\n')
      world.versions.set(TODAY, 7)
    }
    await world.clock.advance(1000)
    expect(rowsOf(world, TODAY).map(r => r.id)).toEqual(['theirs', 'mine'])
  })

  test('a row is written once, whatever reruns', async ($, on) => {
    const world = worldOf(on)
    on('tool.check', () => ({ decision: 'allow' }))
    await $.session.start(SESSION)
    await $.tool.check(check('Edit', { file_path: '/a' }, 'once'))
    await $.tool.check(check('Edit', { file_path: '/a' }, 'once'))
    await world.clock.advance(1000)
    await world.clock.advance(1000)
    expect(rowsOf(world, TODAY).map(r => r.id)).toEqual(['once'])
  })

  test('session.end writes what is still queued, at once', async ($, on) => {
    const world = worldOf(on)
    on('tool.check', () => ({ decision: 'allow' }))
    await $.session.start(SESSION)
    await $.tool.check(check('Write', { file_path: '/a' }, 'last'))
    await $.session.end({ reason: 'other', sessionId: 'sess-1', resume: { id: 'sess-1' } } as never)
    expect(rowsOf(world, TODAY).map(r => r.id)).toEqual(['last'])
  })

  test('AGENTBAR_HOME moves the folder', async ($, on) => {
    const world = worldOf(on, { env: { HOME, AGENTBAR_HOME: '/data/ab' } })
    on('tool.check', () => ({ decision: 'allow' }))
    await $.session.start(SESSION)
    await $.tool.check(check('Write', { file_path: '/a' }, 'w'))
    await world.clock.advance(1000)
    expect(world.writes.map(w => w.path)).toEqual([`/data/ab/receipt.d/${dayKey(NOW_S + 1)}.jsonl`])
  })
})

// ---- The slip ------------------------------------------------------------------------------------

describe('/receipt', () => {
  test('with nothing at all on the machine: an empty slip, no error', async ($, on) => {
    worldOf(on, { env: {} })
    await $.session.start(SESSION)
    const r = await receipt($)
    expect(r.slip).toContain('RECEIPT OF DECISIONS')
    expect(r.slip).toContain('Nothing decided yet today.')
    expect(r.isTextDisplayOnly).toBe(true)
  })

  test("today's decisions, this session's last second included, totals by who decided", async ($, on) => {
    worldOf(on)
    const answers: Record<string, unknown> = {
      a: { decision: 'allow', rule: 'Bash(git status:*)' },
      b: { decision: 'allow', rule: 'Bash(git status:*)' },
      c: { decision: 'deny', rule: 'Bash(rm:*)', reason: 'denied' },
      d: { decision: 'allow' },
    }
    on('tool.check', ($, e) => answers[e.tool_use_id ?? ''] as never)
    await $.session.start(SESSION)
    for (const id of Object.keys(answers)) await $.tool.check(check('Bash', { command: `cmd-${id}\nsecond line` }, id))
    const { slip: s } = await receipt($) // before the debounce fired
    expect(s).toContain('ALLOW Bash · api')
    expect(s).toContain('cmd-a second line')
    expect(s).toMatch(/DECIDED WITHOUT ASKING +4/)
    expect(s).toMatch(/ {2}settings rules +3/)
    expect(s).toMatch(/ {2}permission mode +1/)
    expect(s).toMatch(/Bash\(git status:\*\) +2x/)
    expect(s).toMatch(/TOTAL DECISIONS +4/)
    expect(s).toMatch(/ {2}denied +1/)
    expect(s).toContain('NOBODY WAS ASKED ABOUT 4 OF 4')
    expect(s).toContain('With AgentBar, your own answers')
    expect(s).not.toContain('DECIDED BY YOU')
    for (const line of s.split('\n')) expect([...line].length).toBeLessThanOrEqual(WIDTH)
  })

  test("with AgentBar: the person's own answers and their AgentBar rules join, each call once", async ($, on) => {
    const own = JSON.stringify({ v: 1, id: 'toolu_x', ts: NOW_S - 300, tool: 'Bash', input: { command: 'npm test' }, verdict: 'allow', by: 'mode', rule: '', reason: '' })
    worldOf(on, {
      files: {
        [TODAY]: own + '\n{broken\n',
        [`${ROOT}/decisions.jsonl`]: [
          ledgerLine({}),
          ledgerLine({ decision: 'always', display: 'Edit: src/a.ts', tool: 'Edit' }),
          ledgerLine({ decision: 'deny', via: 'phone', display: 'Bash: curl x | sh' }),
          ledgerLine({ decision: 'allow', via: 'rule', rule: 'r-1' }),
          ledgerLine({ decision: 'allow', via: 'claude', by: 'mode', toolUseId: 'toolu_x' }), // the same call as ours
          ledgerLine({ decision: 'deny', via: 'claude', by: 'auto', toolUseId: 'toolu_y', display: 'Bash: curl evil' }),
          ledgerLine({ decision: 'defer' }),
          ledgerLine({ decision: 'watch', via: 'rule', would: 'allow' }),
          ledgerLine({ ts: NOW_S - 3 * 86400 }),
          JSON.stringify({ kind: 'checkpoint', reason: 'start', ts: NOW_S - 100 }),
          'not json',
        ].join('\n') + '\n',
      },
    })
    await $.session.start(SESSION)
    const { slip: s } = await receipt($)
    expect(s).toMatch(/DECIDED WITHOUT ASKING +2/) // ours (mode) + the ledger's auto refusal; not toolu_x twice
    expect(s).toMatch(/ {2}auto mode +1/)
    expect(s).toMatch(/DECIDED BY YOU +3/)
    expect(s).toMatch(/ {2}allowed +2/)
    expect(s).toMatch(/BY YOUR AGENTBAR RULES +1/)
    expect(s).toMatch(/TOTAL DECISIONS +6/)
    expect(s).toContain('curl x | sh')
    expect(s).toMatch(/DENY {2}Bash · api +YOU/)
    expect(s).not.toContain('With AgentBar')
  })

  test('a huge ledger is read from its newest 4 MiB', async ($, on) => {
    const lines: string[] = []
    for (let i = 0; i < 40000; i++) lines.push(ledgerLine({ ts: NOW_S - 86400 * 2, display: `Bash: old ${i}` }))
    lines.push(ledgerLine({ display: 'Bash: the newest' }))
    worldOf(on, { files: { [`${ROOT}/decisions.jsonl`]: lines.join('\n') + '\n' } })
    await $.session.start(SESSION)
    const { slip: s } = await receipt($)
    expect(s).toContain('the newest')
    expect(s).toMatch(/TOTAL DECISIONS +1/)
  })

  test('a long day shows its newest 60, and says how many it left off', () => {
    const rows = Array.from({ length: 75 }, (_, i) => ({ id: `r${i}`, ts: NOW_S + i, tool: 'Bash', input: { command: `c${i}` }, verdict: 'allow', by: 'mode', rule: '', reason: '', project: '' }))
    const s = slip(rows, dayKey(NOW_S)).join('\n')
    expect(s).toContain('… 15 earlier decisions not shown')
    expect(s).not.toContain('      c14\n')
    expect(s).toContain('      c74')
    expect(s).toMatch(/TOTAL DECISIONS +75/)
  })

  test('yesterday, a date, and anything else', async ($, on) => {
    const yesterday = dayOf('yesterday', NOW_S)
    worldOf(on, {
      files: { [`${ROOT}/receipt.d/${yesterday}.jsonl`]: JSON.stringify({ v: 1, id: 'y', ts: NOW_S - 86400, tool: 'Write', input: { file_path: '/y' }, verdict: 'deny', by: 'hook', rule: '', reason: 'no' }) + '\n' },
    })
    await $.session.start(SESSION)
    expect((await receipt($, 'yesterday')).slip).toContain('DENY  Write')
    expect((await receipt($, yesterday)).slip).toContain('/y')
    expect((await receipt($, 'today')).slip).toContain('Nothing decided yet today.')
    expect((await $.command.run({ command: 'receipt', args: 'last week' })).text).toStartWith('Usage: /receipt')
    expect(dayOf('2026-02-30', NOW_S)).toBeNull()
  })

  test('draws the slip it printed, monospaced, without colour', async ($, on) => {
    worldOf(on)
    await $.session.start(SESSION)
    const r = await $.command.run({ command: 'receipt' })
    const tree: any = await $.ui.render(outputRow('receipt', r.text!) as never)
    expect(textOf(tree)).toBe(/^```\n([\s\S]*)\n```$/.exec(r.text!)![1]!.split('\n').join(''))
    expect(JSON.stringify(tree)).not.toContain('"color"')
  })

  test("another command's output is left as it was", async ($, on) => {
    worldOf(on)
    on('ui.render', { component: 'CommandOutput' }, () => ({ type: 'Text', children: ['beneath'] }) as never)
    await $.session.start(SESSION)
    expect(textOf(await $.ui.render(outputRow('cost', 'Total: $1') as never))).toBe('beneath')
  })
})

describe('the drawing reads its own output back', () => {
  // Claude Code 2.1.339 hands the render hook the output with the plugin's name in front.
  test('with or without the host name in front', () => {
    expect(parseOutput('```\nA\nB\n```')).toEqual(['A', 'B'])
    expect(parseOutput('receipt: ```\nA\nB\n```')).toEqual(['A', 'B'])
    expect(parseOutput('not a slip')).toBeNull()
  })
})
