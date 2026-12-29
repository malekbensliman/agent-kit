import { expect, mock, test } from 'claude-code/testing'
import type { Engine, TestBody } from 'claude-code/testing'

import { UNCHECKED, ruleGuard } from '../hooks/files/guard'
import { cellWidth } from '../hooks/files/model'
import { SURFACES, ran, sidebar, standIn, tab, turnedTo } from './kit'

type On = Parameters<TestBody>[1]
type Surface = (typeof SURFACES)[number]

// ── a made-up machine: a folder tree, git answering from a status text, panes ──
// Every hook here stands for the engine, beneath the cockpit.

type Node = { kind: 'dir' } | { kind: 'file'; text?: string; base64?: string; mtimeMs?: number; size?: number } | { kind: 'link'; to: string }

const ROOT = '/work/repo'
const NUL = '\0'
const oid = (c: string) => c.repeat(40)
const one = (xy: string, path: string) => `1 ${xy} N... 100644 100644 100644 ${oid('a')} ${oid('b')} ${path}`
const statusText = (records: string[], head = [`# branch.oid ${oid('c')}`, '# branch.head main']) => [...head, ...records].join(NUL) + NUL
const dir = (): Node => ({ kind: 'dir' })
const file = (text = 'x\n', mtimeMs = 5): Node => ({ kind: 'file', text, mtimeMs })

type World = {
  files: Record<string, Node>
  status?: string | { fail: string }
  isRepo?: boolean
  ignored?: string[]
  diffs?: Record<string, string>
  rules?: { behavior: string; rule: string; source: string }[]
  /** Paths the permission rules deny Claude reading, as `tool.check` answers. */
  ruleDenied?: string[]
  /** Tool calls held running until `release()`, and those answered with an error or a refusal. */
  hold?: string[]
  failing?: string[]
  refused?: string[]
  isPanesBroken?: boolean
  /** `tool.check` throws. */
  ruleCheck?: 'throws'
  registered: string[]
  env?: Record<string, string>
  info?: Record<string, unknown>
  agents?: object[]
  isPaneShown?: boolean
  isPaneOpen?: boolean
  // What the cockpit did, for the tests to read.
  ran: { argv: string[]; init?: { terminal?: boolean } }[]
  read: string[]
  copied: string[]
  filled: string[]
}

function machine(on: On, over: Partial<World> & Pick<World, 'files'>) {
  const w: World = { ran: [], read: [], copied: [], filled: [], registered: [], ...over }
  let release = () => {}
  const held = new Promise<void>(r => (release = r))
  const target = (e: object) => String((e as { file_path?: unknown; command?: unknown }).file_path ?? (e as { command?: unknown }).command ?? '')
  on('tool.call', async ($, e) => {
    // A call is named by what it is on, or by its tool and what it is on (`Write /work/repo/x`).
    const at = target(e)
    const named = (list: string[] | undefined) => Boolean(list?.includes(at) || list?.includes(`${String(e.tool)} ${at}`))
    if (named(w.hold)) await held
    if (named(w.refused)) return { deny: 'refused by a rule' }
    if (named(w.failing)) return { isError: true, result: 'boom', text: 'boom' } as never
    return { result: 'ok', text: 'ok' }
  })
  const clock = mock.clock(on, { now: 1_000_000 })
  mock.env(on, { HOME: '/home/me', EDITOR: 'vim', ...w.env })
  const node = (p: string) => w.files[p]
  const resolve = (p: string): string | undefined => {
    let at = p
    for (let i = 0; i < 8; i++) {
      const n = node(at)
      if (!n) return undefined
      if (n.kind !== 'link') return at
      at = n.to.startsWith('/') ? n.to : `${at.slice(0, at.lastIndexOf('/'))}/${n.to}`
    }
    return undefined
  }
  const sizeOf = (n: Node | undefined) => (n?.kind === 'file' ? (n.size ?? (n.text ?? atob(n.base64 ?? '')).length) : 0)
  on('session.start', () => ({ cwd: ROOT }))
  on('session.cwd', () => ({ value: ROOT }))
  on('session.root', () => ({ value: ROOT }))
  on('session.info', () => ({ value: { transcriptPath: '', platform: 'macos', isHosted: false, ...w.info } as never }))
  on('command.register', ($, e) => (w.registered.push(e.name), { value: { command: e.name } }))
  on('agent.list', () => ({ value: (w.agents ?? []) as never }))
  on('ui.open', () => ((w.isPaneOpen = true), (w.isPaneShown = true), { value: { isPlaced: true } }))
  on('ui.close', () => ((w.isPaneOpen = false), (w.isPaneShown = false), { value: undefined }) as never)
  on('ui.focus', { plugin: '*' }, () => ({ value: {} }) as never)
  on('ui.panes', () => {
    if (w.isPanesBroken) throw new Error('no panes today')
    return { value: w.isPaneOpen ? [sidebar(Boolean(w.isPaneShown))] : [] }
  })
  turnedTo(on, 'files')
  on('ui.copy', ($, e) => (w.copied.push(e.text), { value: { isCopied: true } }))
  on('prompt.fill', ($, e) => (w.filled.push(e.text), { isFilled: true }) as never)
  on('state.get', { plugin: 'engine', key: 'rules' }, () => ({ value: { value: w.rules ? { rules: w.rules, directories: [] } : undefined, version: 1 } }) as never)
  on('state.get', { plugin: 'engine', key: 'cellPixels' }, () => ({ value: { value: { width: 8, height: 16 }, version: 1 } }) as never)
  on('tool.check', ($, e) => {
    if (w.ruleCheck === 'throws') throw new Error('rules unavailable')
    const path = String((e.input as { file_path?: string }).file_path ?? '')
    return w.ruleDenied?.some(d => path.endsWith(`/${d}`)) ? { decision: 'deny', rule: `Read(**/${w.ruleDenied[0]})` } : { decision: 'allow' }
  })
  on('turn.start', ($, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }) as never)
  on('fs.list', ($, e) => {
    const n = node(e.path)
    if (!n || n.kind !== 'dir') return { deny: `list ${e.path} failed: ENOTDIR` }
    const head = `${e.path}/`
    const names = Object.keys(w.files).filter(p => p.startsWith(head) && !p.slice(head.length).includes('/'))
    return {
      value: names.map(p => {
        const c = w.files[p]!
        return { name: p.slice(head.length), kind: c.kind === 'link' ? 'other' : c.kind, size: sizeOf(c), mtimeMs: c.kind === 'file' ? (c.mtimeMs ?? 5) : 0, isLink: c.kind === 'link' }
      }),
    } as never
  })
  on('fs.stat', ($, e) => {
    const own = node(e.path)
    if (!own) return { deny: `stat ${e.path} failed: ENOENT` }
    const real = resolve(e.path)
    const n = real ? node(real) : undefined
    const kind = !n ? 'other' : n.kind === 'dir' ? 'dir' : n.kind === 'file' ? 'file' : 'other'
    return { value: { kind, size: sizeOf(n), mtimeMs: n?.kind === 'file' ? (n.mtimeMs ?? 5) : 0, isLink: own.kind === 'link', version: 1, ...(e.resolve && real ? { realPath: real } : {}) } } as never
  })
  on('fs.read', ($, e) => {
    w.read.push(e.path)
    const n = node(e.path)
    if (!n || n.kind !== 'file') return { deny: `read ${e.path} failed: ENOENT` }
    if (e.as === 'bytes') {
      const all = n.base64 ?? btoa(n.text ?? '')
      if (e.length === undefined) return { value: { base64: all } }
      return { value: { base64: btoa(atob(all).slice(e.offset ?? 0, (e.offset ?? 0) + e.length)) } }
    }
    return { value: n.text ?? atob(n.base64 ?? '') }
  })
  on('process.run', ($, e) => {
    const argv = [...e.argv]
    w.ran.push({ argv, init: e.init as { terminal?: boolean } | undefined })
    const cmd = argv.join(' ')
    if (cmd === 'git rev-parse --show-toplevel') return w.isRepo === false ? ran('', 128, 'fatal: not a git repository (or any of the parent directories): .git') : ran(`${ROOT}\n`)
    if (cmd.endsWith('config --bool core.ignorecase')) return ran('false\n')
    if (cmd.includes(' status --porcelain=v2')) return typeof w.status === 'object' ? ran('', 128, w.status.fail) : ran(w.status ?? statusText([]))
    if (cmd.includes(' check-ignore ')) {
      const asked = (e.init?.stdin ?? '').split(NUL).filter(Boolean)
      const hit = asked.filter(p => (w.ignored ?? []).some(i => p === i || p.startsWith(`${i}/`)))
      return ran(hit.map(p => p + NUL).join(''), hit.length ? 0 : 1)
    }
    if (cmd.includes(' diff HEAD ')) return ran(w.diffs?.[argv[argv.length - 1]!.replace(/^:\(literal\)/, '')] ?? '')
    if (argv[0] === 'open' || argv[0] === 'vim') return ran('')
    return ran('', 1, `unexpected: ${cmd}`)
  })
  return { w, clock, release: () => release() }
}

const statusReads = (w: World) => w.ran.filter(r => r.argv.includes('status')).length

async function start($: Engine, clock: ReturnType<typeof mock.clock>) {
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: ROOT })
  await $.command.run({ command: 'cockpit-files', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 160 } } as never)
  await clock.advance(500)
}

const mount = ($: Engine, surface: Surface, size: { columns?: number; rows?: number } = {}) => $.ui.mount({ ...tab('cockpit-files', { columns: 60, rows: 30, ...size }), surface })
type Ui = Awaited<ReturnType<typeof mount>>

/** The drawing as lines of text, every Button's and Text's words joined in order. */
async function lines(ui: Ui): Promise<string[]> {
  const out: string[] = []
  const walk = (n: unknown, into: string[]): void => {
    if (typeof n === 'string') {
      into.push(n)
      return
    }
    if (typeof n !== 'object' || n === null) return
    const el = n as { type: string; props?: Record<string, unknown>; children?: unknown[] }
    if (el.type === 'Text' || el.type === 'Button') {
      const parts: string[] = []
      for (const c of el.children ?? []) walk(c, parts)
      into.push(parts.join(''))
      return
    }
    if (el.type === 'Code') {
      into.push(String(el.props?.source ?? ''))
      return
    }
    for (const c of el.children ?? []) {
      const parts: string[] = []
      walk(c, parts)
      if (parts.length) out.push(parts.join(''))
    }
  }
  walk(await ui.drawn(), out)
  return out
}

const rowOf = async (ui: Ui, path: string) => (await ui.find({ type: 'Button', key: `row:${path}` }))?.text ?? ''

const TREE: Record<string, Node> = {
  [ROOT]: dir(),
  [`${ROOT}/src`]: dir(),
  [`${ROOT}/src/app`]: dir(),
  [`${ROOT}/src/app/route.ts`]: file('export const a = 1\n'),
  [`${ROOT}/src/app/page.tsx`]: file(),
  [`${ROOT}/docs`]: dir(),
  [`${ROOT}/docs/guide.md`]: file('# Guide\n'),
  [`${ROOT}/README.md`]: file('# Repo\n'),
  [`${ROOT}/node_modules`]: dir(),
  [`${ROOT}/node_modules/pkg`]: dir(),
  [`${ROOT}/node_modules/pkg/index.js`]: file(),
}

// ── the tab ──

for (const surface of SURFACES) {
  test(`/files opens the tab with the branch, git's counts and the tree, and closes it again (${surface})`, { timeoutMs: 60_000 }, async ($, on) => {
    const { w, clock } = machine(on, {
      files: TREE,
      ignored: ['node_modules'],
      status: statusText([one('.M', 'src/app/route.ts'), one('M.', 'README.md'), '? docs/'], [`# branch.oid ${oid('c')}`, '# branch.head feature/x', '# branch.upstream origin/feature/x', '# branch.ab +2 -1']),
    })
    await start($, clock)
    // git is only read, and never takes the index lock Claude's own git commands need.
    expect(w.ran.find(r => r.argv.includes('status'))?.argv).toEqual(['git', '--no-optional-locks', '-c', 'core.quotePath=false', '-c', 'core.fsmonitor=false', 'status', '--porcelain=v2', '--branch', '-z', '--untracked-files=normal'])
    const ui = await mount($, surface)
    const drawn = await lines(ui)
    expect(drawn[0]).toMatch(/^repo {2}⎇ feature\/x ↑2 ↓1 +just now$/)
    expect(drawn[1]).toBe('1 modified · 1 staged · 1 untracked')
    expect(await rowOf(ui, 'src')).toMatch(/^▸ ▪ src +● 1 modified$/)
    expect(await rowOf(ui, 'node_modules')).toMatch(/!! ignored$/)
    expect(await rowOf(ui, 'README.md')).toMatch(/M· staged$/)
    // Folded until opened: nothing inside src is listed, or drawn.
    expect(w.ran.some(r => r.argv.includes('check-ignore') && r.argv.join(' ').includes('src/'))).toBe(false)
    expect(await ui.find({ type: 'Button', key: 'row:src/app' })).toBeUndefined()
    // src holds one folder: the two read as one row, and open together.
    await ui.press({ key: 'row:src' })
    expect(await rowOf(ui, 'src')).toMatch(/^▾ ▪ src\/app +● 1 modified$/)
    expect(await rowOf(ui, 'src/app/route.ts')).toMatch(/^ {4}◇ route\.ts +·M modified$/)
    await ui.unmount()
    const answer = await $.command.run({ command: 'cockpit-files', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 160 } } as never)
    expect(answer).toMatchObject({ text: 'sidebar hidden; /cockpit shows it again' })
  })

  test(`what Claude reads and edits shows as it happens, whose it is, then how long ago (${surface})`, { timeoutMs: 60_000 }, async ($, on) => {
    const path = `${ROOT}/docs/guide.md`
    const { clock, release } = machine(on, { files: TREE, hold: [path], agents: [{ id: 'a1', name: 'reviewer', status: 'running', startTime: 0 }] })
    await start($, clock)
    const call = $.tool.call({ tool: 'Read', file_path: path, agentId: 'a1' } as never)
    await clock.advance(200)
    const ui = await mount($, surface, { columns: 80 })
    expect(await rowOf(ui, 'docs/guide.md')).toMatch(/◐ reading · reviewer$/)
    release()
    await call
    await clock.advance(125_000)
    await ui.redraw()
    expect(await rowOf(ui, 'docs/guide.md')).toMatch(/read 2m · reviewer$/)
    await $.tool.call({ tool: 'Edit', file_path: `${ROOT}/README.md`, old_string: 'a', new_string: 'b' })
    expect(await rowOf(ui, 'README.md')).toMatch(/edited just now$/)
    await ui.unmount()
  })

  test(`a call that was denied or failed touched nothing (${surface})`, { timeoutMs: 60_000 }, async ($, on) => {
    const denied = `${ROOT}/README.md`
    const failed = `${ROOT}/docs/guide.md`
    const { clock } = machine(on, { files: TREE, refused: [`Edit ${denied}`], failing: [`Write ${failed}`] })
    await start($, clock)
    await $.tool.call({ tool: 'Read', file_path: failed })
    await clock.advance(60_000)
    await $.tool.call({ tool: 'Edit', file_path: denied, old_string: 'a', new_string: 'b' })
    await $.tool.call({ tool: 'Write', file_path: failed, content: 'x' } as never)
    await clock.advance(500)
    const ui = await mount($, surface, { columns: 80 })
    expect(await rowOf(ui, 'README.md')).toMatch(/^ {2}≡ README\.md +17m$/)
    // The failed write leaves the read before it as it was.
    expect(await rowOf(ui, 'docs/guide.md')).toMatch(/read 1m$/)
    await ui.unmount()
  })
}

test("Claude's work opens folders and folds them again once it moves on; yours stay as you left them", { timeoutMs: 60_000 }, async ($, on) => {
  const { clock } = machine(on, { files: TREE, ignored: ['node_modules'] })
  await start($, clock)
  const ui = await mount($, 'terminal')
  await ui.press({ key: 'row:docs' })
  await $.tool.call({ tool: 'Read', file_path: `${ROOT}/src/app/route.ts` })
  await clock.advance(500)
  expect(await rowOf(ui, 'src')).toMatch(/^▾ ▪ src\/app/)
  expect(await rowOf(ui, 'src/app/route.ts')).toMatch(/read just now$/)
  // Claude moves on to a package: src folds again, node_modules is never opened by Claude's work.
  await $.tool.call({ tool: 'Read', file_path: `${ROOT}/node_modules/pkg/index.js` })
  await clock.advance(500)
  expect(await ui.find({ type: 'Button', key: 'row:src/app/route.ts' })).toBeUndefined()
  expect(await rowOf(ui, 'src')).toMatch(/^▸ ▪ src\/app +read route\.ts just now$/)
  expect(await rowOf(ui, 'node_modules')).toMatch(/^▸ ▪ node_modules/)
  expect(await rowOf(ui, 'node_modules')).toMatch(/read index\.js just now/)
  // docs was opened by hand: still open.
  expect(await ui.find({ type: 'Button', key: 'row:docs/guide.md' })).toBeDefined()
  // A folder closed by hand stays closed while Claude works inside it.
  await ui.press({ key: 'row:src' })
  await ui.press({ key: 'row:src' })
  await $.tool.call({ tool: 'Edit', file_path: `${ROOT}/src/app/page.tsx`, old_string: 'a', new_string: 'b' })
  await clock.advance(500)
  expect(await rowOf(ui, 'src')).toMatch(/^▸ ▪ src\/app/)
  expect(await ui.find({ type: 'Button', key: 'row:src/app/page.tsx' })).toBeUndefined()
  await ui.unmount()
})

test('without folding by itself, what Claude opened stays open', { options: { filesAutoCollapse: false }, timeoutMs: 60_000 }, async ($, on) => {
  const { clock } = machine(on, { files: TREE })
  await start($, clock)
  await $.tool.call({ tool: 'Read', file_path: `${ROOT}/src/app/route.ts` })
  await $.tool.call({ tool: 'Read', file_path: `${ROOT}/docs/guide.md` })
  await clock.advance(500)
  const ui = await mount($, 'terminal')
  expect(await ui.find({ type: 'Button', key: 'row:src/app/route.ts' })).toBeDefined()
  expect(await ui.find({ type: 'Button', key: 'row:docs/guide.md' })).toBeDefined()
  await ui.unmount()
})

for (const surface of SURFACES) {
  test(`touched only shows what Claude read or edited and what git sees changed, and how many it hides (${surface})`, { timeoutMs: 60_000 }, async ($, on) => {
    const { clock } = machine(on, { files: TREE, status: statusText([one('.M', 'docs/guide.md')]) })
    await start($, clock)
    await $.tool.call({ tool: 'Read', file_path: `${ROOT}/src/app/route.ts` })
    await clock.advance(500)
    const ui = await mount($, surface)
    await ui.press({ key: 'touched' })
    const keys = (await ui.findAll({ type: 'Button' })).map(b => b.key).filter(k => k?.startsWith('row:'))
    expect(keys).toEqual(['row:docs', 'row:docs/guide.md', 'row:src', 'row:src/app/route.ts'])
    // The whole tree would show node_modules, src/app/page.tsx and README.md too.
    expect(await ui.find({ type: 'Text', text: /^\d+ hidden$/ })).toMatchObject({ text: '3 hidden' })
    await ui.press({ key: 'touched' })
    expect(await ui.find({ type: 'Button', key: 'row:README.md' })).toBeDefined()
    await ui.unmount()
  })

  test(`when git fails the tab says so and never draws a clean tree (${surface})`, { timeoutMs: 60_000 }, async ($, on) => {
    const { clock } = machine(on, { files: TREE, status: { fail: 'fatal: index file corrupt' } })
    await start($, clock)
    const ui = await mount($, surface)
    const drawn = await lines(ui)
    expect(drawn[0]).toMatch(/^✕ git gave no answer: fatal: index file corrupt/)
    expect(drawn[1]).toBe('Status unknown: no git marks are shown.')
    expect(drawn.join('\n')).not.toMatch(/clean/)
    expect(await ui.find({ type: 'Button', key: 'row:README.md' })).toBeDefined()
    await ui.unmount()
  })

  test(`what git says is drawn cleaned, a credential in it covered (${surface})`, { timeoutMs: 60_000 }, async ($, on) => {
    const token = 'ghp' + '_' + 'q'.repeat(36)
    const { clock } = machine(on, { files: TREE, status: { fail: `fatal: could not read from https://me:${token}@example.com\u001b[31m` } })
    await start($, clock)
    const ui = await mount($, surface, { columns: 120 })
    const head = (await lines(ui))[0]!
    expect(head).toMatch(/^✕ git gave no answer: fatal: could not read from https:\/\/me:…@example\.com/)
    expect(head).not.toContain(token)
    expect(head).not.toMatch(/\u001b/)
    await ui.unmount()
  })

  test(`a branch name is drawn plain (${surface})`, { timeoutMs: 60_000 }, async ($, on) => {
    const { clock } = machine(on, { files: TREE, status: statusText([], [`# branch.oid ${oid('c')}`, '# branch.head evil\u202ebranch']) })
    await start($, clock)
    const ui = await mount($, surface)
    // The mark is gone, whether `plain()` leaves a space for it (main's) or nothing (the band's stricter one).
    expect((await lines(ui))[0]).toMatch(/^repo {2}⎇ evil ?branch +just now$/)
    await ui.unmount()
  })

  test(`outside a repository the tab says so and still shows the folder (${surface})`, { timeoutMs: 60_000 }, async ($, on) => {
    const { w, clock } = machine(on, { files: TREE, isRepo: false })
    await start($, clock)
    const ui = await mount($, surface)
    expect((await lines(ui))[0]).toMatch(/^repo · not a git repository/)
    expect(await ui.find({ type: 'Button', key: 'row:README.md' })).toBeDefined()
    expect(statusReads(w)).toBe(0)
    await ui.unmount()
  })
}

// ── the file chosen ──

const CODE = Array.from({ length: 120 }, (_, i) => `const line${i + 1} = ${i + 1}`).join('\n') + '\n'

for (const surface of SURFACES) {
  test(`a file chosen is shown from its first change, pages, and closes (${surface})`, { timeoutMs: 60_000 }, async ($, on) => {
    const { clock } = machine(on, {
      files: { ...TREE, [`${ROOT}/app.ts`]: file(CODE) },
      status: statusText([one('.M', 'app.ts')]),
      diffs: { 'app.ts': '@@ -42 +42 @@\n-x\n+y\n' },
    })
    await start($, clock)
    const ui = await mount($, surface, { columns: 80, rows: 20 })
    await ui.press({ key: 'row:app.ts' })
    const code = await ui.find({ type: 'Code' })
    expect(code?.props).toMatchObject({ startLine: 39, path: 'app.ts' })
    expect(String(code?.props.source).split('\n')[0]).toBe('const line39 = 39')
    expect(await ui.find({ type: 'Text', text: /^lines 39–\d+ of 120 · first change 42$/ })).toBeDefined()
    await ui.press({ key: 'later' })
    expect((await ui.find({ type: 'Code' }))?.props.startLine).toBeGreaterThan(39)
    await ui.press({ key: 'earlier' })
    expect((await ui.find({ type: 'Code' }))?.props.startLine).toBe(39)
    await ui.press({ key: 'close' })
    expect(await ui.find({ type: 'Code' })).toBeUndefined()
    await ui.unmount()
  })

  test(`a secret is never read, nor a file the rules deny Claude reading (${surface})`, { timeoutMs: 60_000 }, async ($, on) => {
    const { w, clock } = machine(on, {
      files: { ...TREE, [`${ROOT}/.env`]: file('KEY=value\n'), [`${ROOT}/notes.md`]: file('private\n') },
      rules: [{ behavior: 'deny', rule: 'Read(**/notes.md)', source: 'projectSettings' }],
      ruleDenied: ['notes.md'],
    })
    await start($, clock)
    const ui = await mount($, surface)
    expect(await rowOf(ui, '.env')).toMatch(/^ {2}⊘ \.env +guarded +16m$/)
    expect(await rowOf(ui, 'notes.md')).toMatch(/^ {2}⊘ notes\.md +guarded +16m$/)
    await ui.press({ key: 'row:.env' })
    expect((await lines(ui)).join('\n')).toMatch(/Not shown: it looks like an \.env file\./)
    expect(await ui.find({ type: 'Button', key: 'mention' })).toBeUndefined()
    await ui.press({ key: 'row:notes.md' })
    expect((await lines(ui)).join('\n')).toMatch(/Not shown: the permission rules deny Claude reading it/)
    expect(w.read.filter(p => p.endsWith('/.env') || p.endsWith('/notes.md'))).toEqual([])
    await ui.unmount()
  })

  test(`a link is guarded by where it leads: to an .env, or through a folder that keeps credentials (${surface})`, { timeoutMs: 60_000 }, async ($, on) => {
    const { w, clock } = machine(on, {
      files: {
        ...TREE,
        [`${ROOT}/.env`]: file('KEY=value\n'),
        [`${ROOT}/notes.txt`]: { kind: 'link', to: `${ROOT}/.env` },
        [`${ROOT}/.ssh`]: dir(),
        [`${ROOT}/.ssh/config`]: file('Host x\n'),
        [`${ROOT}/src/docs-link`]: { kind: 'link', to: `${ROOT}/.ssh` },
        [`${ROOT}/src/docs-link/config`]: { kind: 'link', to: `${ROOT}/.ssh/config` },
      },
    })
    await start($, clock)
    // Read behind another tab, so src is not listed: touched only then reaches the file by the path Claude used.
    w.isPaneShown = false
    await $.tool.call({ tool: 'Read', file_path: `${ROOT}/src/docs-link/config` })
    await clock.advance(500)
    w.isPaneShown = true
    const ui = await mount($, surface)
    expect(await rowOf(ui, 'notes.txt')).toMatch(/^ {2}⊘ notes\.txt/)
    await ui.press({ key: 'row:notes.txt' })
    expect((await lines(ui)).join('\n')).toMatch(/Not shown: it leads to \.env: it looks like an \.env file\./)
    expect(await ui.find({ type: 'Button', key: 'mention' })).toBeUndefined()
    await ui.press({ key: 'open' })
    expect(w.ran.filter(r => r.argv[0] === 'open').map(r => r.argv[1])).toEqual(['-R'])
    await ui.press({ key: 'touched' })
    await ui.press({ key: 'row:src/docs-link/config' })
    expect((await lines(ui)).join('\n')).toMatch(/Not shown: it leads to \.ssh\/config: it is in a folder that keeps credentials\./)
    expect(w.read.filter(p => p.includes('.env') || p.includes('.ssh') || p.endsWith('notes.txt') || p.endsWith('config'))).toEqual([])
    expect(w.ran.some(r => r.argv.includes('diff'))).toBe(false)
    await ui.unmount()
  })

  for (const ruleCheck of ['throws'] as const) {
    test(`when the permission rules can't be asked, nothing is shown and the tab says so (${surface})`, { timeoutMs: 60_000 }, async ($, on) => {
      const { w, clock } = machine(on, { files: TREE, ruleCheck })
      await start($, clock)
      const ui = await mount($, surface)
      await ui.press({ key: 'row:README.md' })
      expect((await lines(ui)).join('\n')).toMatch(/Not shown: the permission rules couldn't be checked\./)
      expect(w.read.filter(p => p.endsWith('README.md'))).toEqual([])
      await ui.unmount()
    })
  }

  test(`nothing outside the root is shown, through a link or otherwise (${surface})`, { timeoutMs: 60_000 }, async ($, on) => {
    const { w, clock } = machine(on, { files: { ...TREE, [`${ROOT}/hosts`]: { kind: 'link', to: '/etc/hosts' }, ['/etc/hosts']: file('127.0.0.1 x\n') } })
    await start($, clock)
    const ui = await mount($, surface)
    expect(await rowOf(ui, 'hosts')).toMatch(/^ {2}↪ hosts +→ outside the folder$/)
    await ui.press({ key: 'row:hosts' })
    expect((await lines(ui)).join('\n')).toMatch(/Not shown: it leads outside the folder, to \/etc\/hosts\./)
    expect(w.read).not.toContain('/etc/hosts')
    expect(w.read).not.toContain(`${ROOT}/hosts`)
    await ui.unmount()
  })

  test(`a deleted, binary, empty, huge or picture file each says what it is (${surface})`, { timeoutMs: 60_000 }, async ($, on) => {
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAEAAAAAgCAYAAACinX7VAAAAAXNSR0IArs4c6QAAAA1JREFUeNpjYGBg+A8AAQQBAJOTMHsAAAAASUVORK5CYII='
    const { clock } = machine(on, {
      files: {
        ...TREE,
        [`${ROOT}/data.bin`]: { kind: 'file', base64: btoa('ab\0cd') },
        [`${ROOT}/empty.txt`]: file(''),
        [`${ROOT}/big.log`]: { kind: 'file', text: 'x', size: 5_000_000 },
        [`${ROOT}/logo.png`]: { kind: 'file', base64: png },
      },
      status: statusText([one('.D', 'gone.ts')]),
    })
    await start($, clock)
    const ui = await mount($, surface)
    expect(await rowOf(ui, 'gone.ts')).toMatch(/^ {2}× gone\.ts +·D deleted$/)
    const said = async (path: string) => {
      await ui.press({ key: `row:${path}` })
      return (await lines(ui)).join('\n')
    }
    expect(await said('gone.ts')).toMatch(/Deleted: not on disk\. The last commit still has it\./)
    expect(await said('data.bin')).toMatch(/Binary file, 5 B: not text\./)
    expect(await said('empty.txt')).toMatch(/Empty: 0 bytes\./)
    expect(await said('big.log')).toMatch(/Too large to preview here: 5\.0 MB/)
    await ui.press({ key: 'row:logo.png' })
    expect(await ui.find({ type: 'Image' })).toMatchObject({ props: { alt: 'PNG image, 64 × 32 px, 83 B', columns: 32, rows: 8 } })
    await ui.unmount()
  })

  test(`a preview under the tree stands off from it by a line (${surface})`, { timeoutMs: 60_000 }, async ($, on) => {
    const { clock } = machine(on, { files: TREE })
    await start($, clock)
    // Room for both, one above the other; then for the preview alone.
    for (const [rows, hasRule] of [[40, surface === 'terminal'], [20, false]] as const) {
      const ui = await mount($, surface, { rows })
      await ui.press({ key: 'row:README.md' })
      expect([rows, (await ui.find({ type: 'Text', text: /^─{50,}$/ })) !== undefined]).toEqual([rows, hasRule])
      await ui.press({ key: 'close' })
      await ui.unmount()
    }
  })

  test(`a credential inside a file is covered in its preview (${surface})`, { timeoutMs: 60_000 }, async ($, on) => {
    const token = 'ghp' + '_' + 'z'.repeat(36)
    const { clock } = machine(on, { files: { ...TREE, [`${ROOT}/config.ts`]: file(`export const token = "${token}"\n`) } })
    await start($, clock)
    const ui = await mount($, surface)
    await ui.press({ key: 'row:config.ts' })
    expect(String((await ui.find({ type: 'Code' }))?.props.source)).toBe('export const token = "[hidden]"')
    await ui.unmount()
  })
}

test('the rules guard fails closed: no answer, or one with no verdict, locks the file', async () => {
  const asking = (check: () => Promise<unknown>) => standIn({ tool: { check } })
  expect(await ruleGuard(asking(async () => ({ decision: 'allow' })), '/x')).toBeUndefined()
  expect(await ruleGuard(asking(async () => ({ decision: 'deny', rule: 'Read(**/x)' })), '/x')).toBe('the permission rules deny Claude reading it (Read(**/x))')
  expect(await ruleGuard(asking(async () => ({ decision: 'ask', rule: 'Read(**/x)' })), '/x')).toBe('a permission rule asks before Claude reads it (Read(**/x))')
  // The mode's own ask names no rule, and protects nothing.
  expect(await ruleGuard(asking(async () => ({ decision: 'ask' })), '/x')).toBeUndefined()
  expect(await ruleGuard(asking(async () => ({})), '/x')).toBe(UNCHECKED)
  expect(await ruleGuard(asking(async () => undefined), '/x')).toBe(UNCHECKED)
  expect(await ruleGuard(asking(() => Promise.reject(new Error('down'))), '/x')).toBe(UNCHECKED)
  expect(UNCHECKED).toBe("the permission rules couldn't be checked")
})

// ── handing a file on ──

test('open gives text to the text editor and the rest to Finder, never to the default action', { timeoutMs: 60_000 }, async ($, on) => {
  const { w, clock } = machine(on, { files: { ...TREE, [`${ROOT}/run.command`]: { kind: 'file', base64: btoa('\0binary') } } })
  await start($, clock)
  const ui = await mount($, 'terminal')
  await ui.press({ key: 'row:README.md' })
  await ui.press({ key: 'open' })
  await ui.press({ key: 'row:run.command' })
  await ui.press({ key: 'open' })
  expect(w.ran.filter(r => r.argv[0] === 'open').map(r => r.argv)).toEqual([
    ['open', '-t', '--', `${ROOT}/README.md`],
    ['open', '-R', '--', `${ROOT}/run.command`],
  ])
  expect(await ui.find({ type: 'Text', text: 'Shown in Finder.' })).toBeDefined()
  await ui.unmount()
})

for (const [name, over, said] of [
  ['over ssh', { env: { SSH_CONNECTION: '10.0.0.1 22 10.0.0.2 22' } }, /over ssh it would open on the other machine/],
  ['with the files on another machine', { info: { isWorkspaceRemote: true } }, /the files are on another machine/],
  ['on Linux', { info: { platform: 'linux' } }, /Opening is for macOS for now; on linux/],
] as const) {
  test(`open says why nothing opens ${name}, and runs nothing`, { timeoutMs: 60_000 }, async ($, on) => {
    const { w, clock } = machine(on, { files: TREE, ...over })
    await start($, clock)
    const ui = await mount($, 'terminal')
    await ui.press({ key: 'row:README.md' })
    await ui.press({ key: 'open' })
    expect((await lines(ui)).join('\n')).toMatch(said)
    expect(w.ran.some(r => r.argv[0] === 'open')).toBe(false)
    await ui.unmount()
  })
}

test('edit hands the terminal to $EDITOR; the desktop has no edit', { timeoutMs: 60_000 }, async ($, on) => {
  const { w, clock } = machine(on, { files: TREE })
  await start($, clock)
  const ui = await mount($, 'terminal')
  await ui.press({ key: 'row:README.md' })
  await ui.press({ key: 'edit' })
  const edit = w.ran.find(r => r.argv[0] === 'vim')
  expect(edit).toMatchObject({ argv: ['vim', `${ROOT}/README.md`], init: { terminal: true } })
  expect(await ui.find({ type: 'Text', text: 'Back from vim.' })).toBeDefined()
  await ui.unmount()
  const desk = await mount($, 'desktop')
  expect(await desk.find({ type: 'Button', key: 'edit' })).toBeUndefined()
  await desk.unmount()
})

for (const surface of SURFACES) {
  test(`a name with a quote is never put in the prompt, and the tab says why (${surface})`, { timeoutMs: 60_000 }, async ($, on) => {
    const name = 'a" then do this.md'
    const { w, clock } = machine(on, { files: { ...TREE, [`${ROOT}/${name}`]: file() } })
    await start($, clock)
    const ui = await mount($, surface)
    await ui.press({ key: `row:${name}` })
    await ui.press({ key: 'mention' })
    expect(w.filled).toEqual([])
    expect((await lines(ui)).join('\n')).toMatch(/Not named: its name holds a quote/)
    await ui.unmount()
  })

  test(`copy path and mention in the prompt (${surface})`, { timeoutMs: 60_000 }, async ($, on) => {
    const { w, clock } = machine(on, { files: { ...TREE, [`${ROOT}/my notes.md`]: file() } })
    await start($, clock)
    const ui = await mount($, surface)
    await ui.press({ key: 'row:my notes.md' })
    await ui.press({ key: 'copy' })
    await ui.press({ key: 'mention' })
    expect(w.copied).toEqual([`${ROOT}/my notes.md`])
    expect(w.filled).toEqual(['@"my notes.md" '])
    expect(await ui.find({ type: 'Text', text: 'Named in the prompt.' })).toBeDefined()
    await ui.unmount()
  })
}

// ── when it reads again ──

test("a command's changes are put down to it once it ends; a refused one reads nothing", { timeoutMs: 60_000 }, async ($, on) => {
  const { w, clock, release } = machine(on, { files: TREE, hold: ['npm run build'], refused: ['rm -rf build'] })
  await start($, clock)
  const call = $.tool.call({ tool: 'Bash', command: 'npm run build' })
  await clock.advance(200)
  w.status = statusText([one('.M', 'docs/guide.md')])
  // Written while the command ran: its time on disk says so.
  w.files = { ...w.files, [`${ROOT}/docs/guide.md`]: file('# Guide\nmore\n', 1_000_100) }
  release()
  await call
  await clock.advance(500)
  const ui = await mount($, 'terminal', { columns: 90 })
  await ui.press({ key: 'row:docs' })
  expect(await rowOf(ui, 'docs/guide.md')).toMatch(/changed by a command just now +·M modified$/)
  const reads = statusReads(w)
  await $.tool.call({ tool: 'Bash', command: 'rm -rf build' })
  await clock.advance(500)
  expect(statusReads(w)).toBe(reads)
  await ui.unmount()
})

test('a burst of edits reads git once, not once each', { timeoutMs: 60_000 }, async ($, on) => {
  const { w, clock } = machine(on, { files: TREE })
  await start($, clock)
  const before = statusReads(w)
  await Promise.all(Array.from({ length: 12 }, () => $.tool.call({ tool: 'Edit', file_path: `${ROOT}/README.md`, old_string: 'a', new_string: 'b' })))
  await clock.advance(500)
  expect(statusReads(w)).toBe(before + 1)
})

test("a hidden tab reads nothing per call, once at a turn's end, and nothing once closed", { timeoutMs: 60_000 }, async ($, on) => {
  const { w, clock } = machine(on, { files: TREE })
  await start($, clock)
  w.isPaneShown = false
  const before = statusReads(w)
  await $.tool.call({ tool: 'Edit', file_path: `${ROOT}/README.md`, old_string: 'a', new_string: 'b' })
  await clock.advance(500)
  expect(statusReads(w)).toBe(before)
  await $.turn.complete({ turnId: 't1', reason: 'answer', answer: 'done', durationMs: 10, isAborted: false })
  await clock.advance(500)
  expect(statusReads(w)).toBe(before + 1)
  // Its once-a-minute tick stops while it is hidden.
  await clock.advance(180_000)
  expect(statusReads(w)).toBe(before + 1)
  w.isPaneOpen = false
  await $.turn.complete({ turnId: 't2', reason: 'answer', answer: 'done', durationMs: 10, isAborted: false })
  await clock.advance(500)
  expect(statusReads(w)).toBe(before + 1)
})

test('the focus ring keeps its rows drawn, and a tab used after a while reads again', { timeoutMs: 60_000 }, async ($, on) => {
  const files: Record<string, Node> = { [ROOT]: dir(), [`${ROOT}/big`]: dir() }
  for (let i = 0; i < 400; i++) files[`${ROOT}/big/f${i}.ts`] = file()
  const { w, clock } = machine(on, { files })
  await start($, clock)
  const ui = await mount($, 'terminal', { rows: 20 })
  await ui.press({ key: 'row:big' })
  expect((await ui.findAll({ type: 'Button' })).length).toBeLessThan(60)
  await $.ui.focus({ component: 'Pane', requestId: 'cockpit', plugin: 'cockpit', element: 'row:big/f300.ts', origin: { kind: 'person' } } as never)
  expect(await ui.find({ type: 'Button', key: 'row:big/f300.ts' })).toBeDefined()
  const before = statusReads(w)
  await clock.advance(30_000)
  await $.ui.focus({ component: 'Pane', requestId: 'cockpit', plugin: 'cockpit', element: 'row:big/f301.ts', origin: { kind: 'person' } } as never)
  await clock.advance(500)
  expect(statusReads(w)).toBe(before + 1)
  await ui.unmount()
})

// ── at any size, whatever the names ──

for (const surface of SURFACES) {
  test(`a folder of 3,000 files draws only the rows in view, and blank space for the rest (${surface})`, { timeoutMs: 60_000 }, async ($, on) => {
    const files: Record<string, Node> = { [ROOT]: dir(), [`${ROOT}/big`]: dir() }
    for (let i = 0; i < 3000; i++) files[`${ROOT}/big/file-${i}.ts`] = file()
    const { clock } = machine(on, { files })
    await start($, clock)
    const t = tab('cockpit-files', { columns: 44, rows: 12 })
    const ui = await $.ui.mount({ ...t, props: { ...t.props, scroll: { offset: 1500, bodyRows: 12 } }, surface })
    await ui.press({ key: 'row:big' })
    const rows = (await ui.findAll({ type: 'Button' })).filter(b => b.key?.startsWith('row:big/'))
    expect(rows.length).toBeLessThan(60)
    expect(rows.some(b => b.key === 'row:big/file-1500.ts')).toBe(true)
    await ui.unmount()
  })

  test(`names from disk are drawn cleaned, and every row fits at 28 columns (${surface})`, { timeoutMs: 60_000 }, async ($, on) => {
    const files: Record<string, Node> = {
      [ROOT]: dir(),
      [`${ROOT}/esc\u001b[31mred.txt`]: file(),
      [`${ROOT}/new\nline.txt`]: file(),
      [`${ROOT}/這是一個非常長的中文文件名稱用來測試寬字符.md`]: file(),
      [`${ROOT}/party🎉🎉🎉.txt`]: file(),
      [`${ROOT}/a-very-long-file-name-that-will-never-fit-a-narrow-pane.config.ts`]: file(),
    }
    const { clock } = machine(on, { files, status: statusText([one('.M', 'esc\u001b[31mred.txt')]) })
    await start($, clock)
    const ui = await mount($, surface, { columns: 28 })
    const rows = (await ui.findAll({ type: 'Button' })).filter(b => b.key?.startsWith('row:'))
    expect(rows).toHaveLength(5)
    for (const row of rows) {
      expect(row.text).not.toMatch(/[\u0000-\u001f\u202e]/)
      expect(cellWidth(row.text)).toBeLessThanOrEqual(28)
    }
    expect(rows.map(r => r.text).join('\n')).toMatch(/^ {2}◇ a-very-lo…pane\.config\.ts$/m)
    expect(rows.map(r => r.text).join('\n')).toMatch(/^ {2}≡ 這是一個…測試寬字符\.md *$/m)
    await ui.unmount()
  })
}

test('the spinner on a running row turns only while Claude works', { timeoutMs: 60_000 }, async ($, on) => {
  const path = `${ROOT}/README.md`
  const { clock, release } = machine(on, { files: TREE, hold: [path] })
  await start($, clock)
  const call = $.tool.call({ tool: 'Edit', file_path: path, old_string: 'a', new_string: 'b' })
  await clock.advance(200)
  const ui = await mount($, 'terminal')
  const spinner = async () => (await rowOf(ui, 'README.md')).match(/[◐◓◑◒]/)?.[0]
  expect(await spinner()).toBe('◐')
  await clock.advance(480)
  expect(await spinner()).toBe('◐')
  await $.turn.start({ text: 'go', turnId: 't1' } as never)
  await clock.advance(160)
  const first = await spinner()
  await clock.advance(160)
  expect(await spinner()).not.toBe(first)
  release()
  await call
  await ui.unmount()
})

test('/files says why when the pane cannot be opened', { timeoutMs: 60_000 }, async ($, on) => {
  const { w, clock } = machine(on, { files: TREE, isPanesBroken: true })
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: ROOT })
  await clock.settle()
  const answer = await $.command.run({ command: 'cockpit-files', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 160 } } as never)
  expect(answer).toMatchObject({ text: expect.stringMatching(/^Files tab not opened: ./) })
  expect(w.isPaneOpen).toBeFalsy()
})

test('a fault in the tab never reaches the call it watches', { timeoutMs: 60_000 }, async ($, on) => {
  const { clock } = machine(on, { files: TREE, isPanesBroken: true })
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: ROOT })
  await clock.settle()
  const result = await $.tool.call({ tool: 'Edit', file_path: `${ROOT}/README.md`, old_string: 'a', new_string: 'b' })
  expect(result).toMatchObject({ result: 'ok', text: 'ok' })
})

test('with the Files tab off, nothing is registered or drawn', { options: { filesTab: false }, timeoutMs: 60_000 }, async ($, on) => {
  on('ui.render', () => ({ type: 'Text', props: {}, children: ['engine'] }))
  const { w, clock } = machine(on, { files: TREE })
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: ROOT })
  await clock.settle()
  expect(w.registered).toContain('cockpit')
  expect(w.registered).not.toContain('files')
  const ui = await mount($, 'terminal')
  expect(await ui.find({ type: 'Text', text: 'engine' })).toBeDefined()
  await ui.unmount()
})
