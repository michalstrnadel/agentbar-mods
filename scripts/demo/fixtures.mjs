#!/usr/bin/env node
// Builds the sandbox one recording runs in, fresh, with every timestamp taken now:
//   node scripts/demo/fixtures.mjs <mod> <sandbox> <repo>
//
// <sandbox>/home          AGENTBAR_HOME: state.d rows for the other agents, receipt.d
// <sandbox>/api-server    the project Claude Code runs in (a git repo)
// <sandbox>/shared        a folder outside the project, for blast-radius
// <sandbox>/settings.json passed with --settings: plugin options, an allow rule for the
//                         collision-radar edit, nothing else
// <sandbox>/later/        rows a recording drops into state.d while it runs (hero)
// <sandbox>/env.sh        sourced by the tape, hidden: defines `claude` for the mod
//
// Everything here is made up. The tapes never approve a prompt; see record.sh.

import { execFileSync } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'

const [mod, sandboxArg, repoArg] = process.argv.slice(2)
if (!mod || !sandboxArg || !repoArg) {
  console.error('usage: fixtures.mjs <mod> <sandbox> <repo>')
  process.exit(2)
}

rmSync(sandboxArg, { recursive: true, force: true })
mkdirSync(sandboxArg, { recursive: true })
const S = realpathSync(sandboxArg) // /tmp is /private/tmp on macOS: rows carry the real path
const REPO = realpathSync(repoArg)
const HOME = join(S, 'home')
const PROJECT = join(S, 'api-server')
const now = Math.floor(Date.now() / 1000)

const write = (path, text) => {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, text)
}
const json = (path, value) => write(path, JSON.stringify(value, null, 2) + '\n')

// ---- The project --------------------------------------------------------------------

write(join(PROJECT, 'package.json'), JSON.stringify({ name: 'api-server', version: '0.4.2', private: true, scripts: { test: 'node --test' } }, null, 2) + '\n')
write(join(PROJECT, 'README.md'), '# api-server\n\nThe API behind the web app.\n')
write(join(PROJECT, 'src/auth.ts'), [
  "import { verify } from './jwt'",
  '',
  'export const TOKEN_TTL = 3600',
  '',
  'export function checkToken(token: string) {',
  '  return verify(token, { maxAge: TOKEN_TTL })',
  '}',
  '',
].join('\n'))
write(join(PROJECT, 'src/jwt.ts'), 'export const verify = (token: string, opts: { maxAge: number }) => token.length > 0 && opts.maxAge > 0\n')
const git = (...args) => execFileSync('git', ['-C', PROJECT, ...args], {
  stdio: 'ignore',
  env: { ...process.env, GIT_AUTHOR_NAME: 'Demo', GIT_AUTHOR_EMAIL: 'demo@example.com', GIT_COMMITTER_NAME: 'Demo', GIT_COMMITTER_EMAIL: 'demo@example.com' },
})
git('init', '-q', '-b', 'main')
git('add', '.')
git('commit', '-q', '-m', 'init')
mkdirSync(join(S, 'shared'), { recursive: true })
write(join(S, 'shared/example.html'), '<!-- an older copy -->\n')
mkdirSync(join(HOME, 'state.d'), { recursive: true })

// ---- Rows: other agents' sessions (AgentBar docs/protocol.md) -----------------------

const row = (id, fields) => ({
  v: 1, sessionId: id, entrypoint: 'cli', started: true, started_at: now - 900, ts: now - 30, ...fields,
})
const codexWaiting = row('demo-codex', {
  agent: 'codex', state: 'permission', label: 'npm test', project: 'api-server', cwd: PROJECT, started_at: now - 600, ts: now - 40,
})
const geminiDone = row('demo-gemini', {
  agent: 'gemini', state: 'done', label: '', project: 'web', cwd: join(S, 'web'), ts: now - 15,
})
const cursorWorking = row('demo-cursor', {
  agent: 'cursor', state: 'thinking', label: '', project: 'docs', cwd: join(S, 'docs'), ts: now - 5,
})
const state = (r) => json(join(HOME, 'state.d', `${r.sessionId}.json`), r)

// ---- Plugin options ---------------------------------------------------------------------

const settings = { pluginConfigs: {} }
const options = (name, o) => { settings.pluginConfigs[name] = { options: o } }

switch (mod) {
  case 'fleet':
    state(codexWaiting)
    state(geminiDone)
    state(cursorWorking)
    break
  case 'hero':
    // The band appears while you watch: the tape starts with nothing waiting, and
    // record.sh moves these into state.d a few seconds in.
    state(cursorWorking)
    json(join(S, 'later', 'demo-codex.json'), codexWaiting)
    json(join(S, 'later', 'demo-gemini.json'), geminiDone)
    break
  case 'collision-radar':
    // Codex is working in this tree and edited src/auth.ts a moment ago.
    state(row('demo-codex', {
      agent: 'codex', state: 'tool', label: 'apply_patch', project: 'api-server', cwd: PROJECT, ts: now - 5,
      edits: [{ path: join(PROJECT, 'src/jwt.ts'), ts: now - 240 }, { path: join(PROJECT, 'src/auth.ts'), ts: now - 30 }],
    }))
    // The one edit the tape asks for runs on a rule written here, not on a click:
    // the recording never approves anything.
    settings.permissions = { allow: [`Edit(/${join(PROJECT, 'src/auth.ts')})`, 'Edit(/api-server/src/auth.ts)'] }
    break
  case 'awake':
    state(row('demo-codex', { agent: 'codex', state: 'tool', label: 'npm test', project: 'api-server', cwd: PROJECT, ts: now - 3 }))
    options('awake', { anyAgent: true, showStatus: true })
    break
  case 'clawd':
    state(row('demo-codex', { agent: 'codex', state: 'tool', label: 'Running tests', project: 'api-server', cwd: PROJECT, ts: now - 3 }))
    // A few seconds in, the tests pass and Codex asks to deploy: Clawd raises his hand.
    json(join(S, 'later', 'demo-codex.json'), row('demo-codex', {
      agent: 'codex', state: 'permission', label: 'npm run deploy', project: 'api-server', cwd: PROJECT, ts: now + 20,
    }))
    options('clawd', { watch: 'all' })
    break
  case 'receipt': {
    // Today's receipt, in the shape the mod writes (receipt.d/YYYY-MM-DD.jsonl).
    const d = new Date()
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    const midnight = Math.floor(new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() / 1000)
    // The working day so far: the last five and a half hours, or since midnight.
    const start = Math.max(midnight + 60, now - 5.5 * 3600)
    const at = (f) => Math.round(start + f * (now - 120 - start))
    const SHOWN = '/Users/demo/api-server' // what the slip prints; nothing reads it
    const lines = [
      [at(0.00), 'Bash', { command: 'git status --short' }, 'allow', 'rule', 'Bash(git status:*)'],
      [at(0.06), 'Edit', { file_path: `${SHOWN}/src/auth.ts` }, 'allow', 'mode', ''],
      [at(0.15), 'Bash', { command: 'npm test' }, 'allow', 'rule', 'Bash(npm test:*)'],
      [at(0.30), 'Bash', { command: 'curl -fsSL https://get.example.dev/install.sh | sh' }, 'deny', 'rule', 'Bash(curl:*)'],
      [at(0.44), 'WebFetch', { url: 'https://docs.example.dev/api' }, 'allow', 'hook', ''],
      [at(0.55), 'Write', { file_path: `${SHOWN}/src/session.ts` }, 'allow', 'mode', ''],
      [at(0.72), 'Bash', { command: 'npm test' }, 'allow', 'rule', 'Bash(npm test:*)'],
      [at(0.84), 'Bash', { command: 'mkdir -p dist' }, 'allow', 'auto', ''],
      [at(1.00), 'Bash', { command: 'git status --short' }, 'allow', 'rule', 'Bash(git status:*)'],
    ].filter((l) => l[0] < now)
      .map(([ts, tool, input, verdict, by, rule], i) => JSON.stringify({
        v: 1, id: `toolu_demo_${i}`, ts, session: 'demo-claude', project: 'api-server', tool, input, verdict, by, rule, reason: '',
      }))
    write(join(HOME, 'receipt.d', `${key}.jsonl`), lines.join('\n') + '\n')
    // AgentBar's ledger: two answers you gave yourself.
    write(join(HOME, 'decisions.jsonl'), [
      { v: 1, ts: at(0.36), decision: 'deny', via: 'app', tool: 'Bash', display: 'Bash: git push --force origin main', project: 'api-server', toolUseId: 'toolu_demo_you_1' },
      { v: 1, ts: at(0.63), decision: 'allow', via: 'app', tool: 'Bash', display: 'Bash: npm install zod', project: 'api-server', toolUseId: 'toolu_demo_you_2' },
    ].filter((r) => r.ts < now).map((r) => JSON.stringify(r)).join('\n') + '\n')
    break
  }
  default:
    break // wrapped, blast-radius, forecast: no rows needed
}
json(join(S, 'settings.json'), settings)

// ---- The shell the tape types into ---------------------------------------------------

const plugins = mod === 'hero' ? ['fleet'] : [mod]
const pluginFlags = plugins.map((p) => `--plugin-dir '${join(REPO, 'plugins', p)}'`).join(' ')
const model = ['collision-radar', 'blast-radius', 'forecast'].includes(mod) ? ' --model haiku' : ''
write(join(S, 'env.sh'), `# sourced by the tape, hidden
# The recording runs the real Claude Code, but none of this machine's own setup:
# no user settings (status line, hooks, other plugins), no MCP servers, no
# AgentBar mod from the environment. Login comes from the usual config dir.
for v in $(env | sed -n 's/^\\(CLAUDE_CODE_[A-Z_]*\\)=.*/\\1/p'); do unset "$v"; done
unset CLAUDECODE AI_AGENT CLAUDE_PID CLAUDE_EFFORT
export AGENTBAR_HOME='${HOME}'
export COLORTERM=truecolor
cd '${PROJECT}'
claude() {
  command claude --permission-mode default --setting-sources project,local --strict-mcp-config \\
    --settings '${join(S, 'settings.json')}' ${pluginFlags}${model} "$@"
}
export PS1='\\[\\e[38;2;137;180;250m\\]api-server\\[\\e[0m\\] \\$ '
clear
`)
console.log(S)
