// The store, the snapshots and the restore: what a snapshot holds, what a
// restore plans and does. Each test names one rule and fails when that rule
// is broken. Real git is tried on real folders elsewhere (the scenarios); the
// world here answers as git does, on a disk in memory.
import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

import { Disk, changedSince, closedFolders, locate, openStore, readModes, readRules, repoArgv, setModes, storeArgv } from '../hooks/timeline/git'
import type { Store } from '../hooks/timeline/git'
import { blockedNow, gitMode, inTheWay, isSameLists, isSameManifest, modeChanges, parseModes, planRestore, ruleLines, rulesOf, setAside, sortOut, storeKey } from '../hooks/timeline/model'
import type { Change, Manifest, There } from '../hooks/timeline/model'
import { lookThere, stillDiffer } from '../hooks/timeline/restore'
import { standIn, tab } from './kit'
import { HOME, ROOT, World } from './timeline-world'

const TAB = 'cockpit-timeline'
const DAY0 = new Date(2026, 11, 24, 14, 0).getTime()
const STORE = `${HOME}/.local/state/cockpit/${storeKey(`${ROOT}/.git`)}`

type Clock = ReturnType<World['engine']>
type Ui = { findAll: (q: { type: string }) => Promise<{ text: string; key?: string }[]>; press: (q: { key: string }) => Promise<unknown>; unmount: () => Promise<unknown> }

async function begin($: Engine, clock: Clock) {
  await clock.set(DAY0)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: ROOT })
  await clock.settle()
}

/** One prompt and its turn, as the engine raises them. */
async function prompt($: Engine, w: World, clock: Clock, text: string, work: () => void = () => undefined) {
  await $.prompt.submit({ text, origin: { kind: 'composer' }, wait: false } as never)
  const uuid = `u${w.rows.length}`
  w.rows.push({ role: 'user', text, toolUses: [], handle: `h${w.rows.length}`, uuid })
  await $.session.append({ message: { type: 'user', role: 'user', content: [{ type: 'text', text }] }, door: 'prompt', origin: { kind: 'composer' }, uuid } as never)
  const turnId = `t${w.rows.length}`
  const started = $.turn.start({ text, turnId })
  await clock.settle()
  await started
  work()
  w.rows.push({ role: 'assistant', text: 'Done.', toolUses: [], handle: `h${w.rows.length}`, uuid: `u${w.rows.length}` })
  await clock.advance(30_000)
  await $.turn.complete({ reason: 'answer', answer: 'Done.', durationMs: 30_000, isAborted: false, turnId } as never)
  await clock.settle()
  await clock.advance(1000)
}

const texts = async (ui: Ui) => (await ui.findAll({ type: 'Text' })).map(t => t.text).join('\n')

/** Opens the newest prompt's point and asks for its files as they were before it: the list, not yet the writing. */
async function list($: Engine): Promise<Ui> {
  const ui = (await $.ui.mount({ ...tab(TAB, { columns: 160, rows: 60 }), surface: 'terminal' })) as unknown as Ui
  await ui.press({ key: (await ui.findAll({ type: 'Button' })).find(b => b.key?.startsWith('pt-'))?.key ?? '' })
  await ui.press({ key: 'act-restore' })
  return ui
}

const change = (path: string, status: Change['status']): Change => ({ path, status, oldMode: '100644', newMode: '100644', oldOid: 'a', newOid: 'b', added: 0, removed: 0, isBinary: false })
const manifest = (over: Partial<Manifest> = {}): Manifest => ({ v: 1, kind: 'start', leftOut: [], nested: [], ...over })
const ok = (stdout = '') => ({ exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false })

// ── the store's folder ───────────────────────────────────────────────────────

test("the store is closed to others with chmod's `--` before the mode, and a chmod that fails is said", async () => {
  const runs: string[][] = []
  const fs = { read: async () => '', write: async () => undefined, stat: async () => ({ kind: 'dir', size: 0, mtimeMs: 0, isLink: false }) }
  const $ = standIn({ process: { run: async (argv: string[]) => (runs.push(argv), ok()) }, fs })
  const opened = await openStore($, { root: ROOT, common: `${ROOT}/.git` }, 's1', `${HOME}/.local/state`)
  expect(opened.isOk).toBe(true)
  const chmods = runs.filter(argv => argv[0] === 'chmod')
  expect(chmods.length).toBe(2)
  // A Mac's chmod reads a `--` after the mode as a file's name, in the folder the session stands in.
  for (const argv of chmods) expect(argv.slice(0, 3)).toEqual(['chmod', '--', '700'])
  expect(chmods.map(argv => argv[3])).toEqual([`${HOME}/.local/state/cockpit`, STORE])

  // Either folder that can't be closed stops the store, and says so.
  for (const folder of [`${HOME}/.local/state/cockpit`, STORE]) {
    const refusing = standIn({ process: { run: async (argv: string[]) => (argv[0] === 'chmod' && argv[3] === folder ? { ...ok(), exitCode: 1, stderr: 'chmod: Operation not permitted' } : ok()) }, fs })
    const closed = await openStore(refusing, { root: ROOT, common: `${ROOT}/.git` }, 's1', `${HOME}/.local/state`)
    expect(closed.isOk).toBe(false)
    expect(closed.isOk ? '' : closed.why).toContain('to other users: chmod: Operation not permitted')
  }
})

test('the world answers chmod as a Mac does: `--` after the mode is a file that is not there', async () => {
  const w = new World()
  expect(w.run(['chmod', '700', '--', ROOT]).exitCode).toBe(1)
  expect(w.run(['chmod', '--', '700', ROOT]).exitCode).toBe(0)
  expect(w.perm(ROOT)).toBe('700')
})

test("a line break in the repository's own folder name: each of git's two answers is asked for alone", async () => {
  const odd = '/work/re\npo'
  const asked: string[][] = []
  const $ = standIn({
    process: {
      run: async (argv: string[]) => {
        const args = argv.slice(argv.indexOf('rev-parse') + 1)
        asked.push(args)
        const both = args.includes('--show-toplevel') && args.includes('--git-common-dir')
        return ok(both ? `${odd}\n${odd}/.git\n` : args.includes('--show-toplevel') ? `${odd}\n` : `${odd}/.git\n`)
      },
    },
  })
  expect(await locate($, odd)).toEqual({ state: 'ready', root: odd, common: `${odd}/.git` })
  expect(asked.length).toBe(3)
})

test('a bare repository is called one, and not "not a git repository"', async () => {
  const $ = standIn({ process: { run: async () => ({ ...ok(), exitCode: 128, stderr: 'fatal: this operation must be run in a work tree' }) } })
  const at = await locate($, '/work/proj.git')
  expect(at.state).toBe('none')
  expect(at.state === 'none' ? at.why : '').toContain('bare repository')
  const none = standIn({ process: { run: async () => ({ ...ok(), exitCode: 128, stderr: 'fatal: not a git repository (or any of the parent directories): .git' }) } })
  const out = await locate(none, '/tmp/x')
  expect(out.state === 'none' ? out.why : '').toBe('this folder is not in a git repository')
})

test("where the state folder lies inside the repository, the cockpit's own folder is known by where it really is", async () => {
  const real: Record<string, string> = { '/home/me': '/Users/me', '/home/me/.local/state/cockpit': '/Users/me/.local/state/cockpit' }
  const fs = { read: async () => '', write: async () => undefined, stat: async (path: string) => ({ kind: 'dir', size: 0, mtimeMs: 0, isLink: false, realPath: real[path] ?? path }) }
  const $ = standIn({ process: { run: async () => ok() }, fs })
  const inside = await openStore($, { root: '/home/me', common: '/home/me/.git' }, 's1', '/home/me/.local/state')
  expect(inside.isOk && inside.store.own).toBe('.local/state/cockpit')
  const beside = await openStore($, { root: ROOT, common: `${ROOT}/.git` }, 's1', '/home/me/.local/state')
  expect(beside.isOk && beside.store.own).toBeUndefined()
})

// ── what a snapshot holds ────────────────────────────────────────────────────

test('names the shared list knows stay out of a snapshot; an example and ordinary files go in', async () => {
  const secret = ['my.env', '.env/bin/activate', 'serviceAccountKey.json', '.docker/config.json', '.kube/config', '.ssh/config', 'app/.env.staging', 'upper/.ENV']
  const plain = ['.env.example', 'src/app.ts', 'docs/secrets.md', 'config/settings.json']
  const listing = sortOut(new Map(secret.slice(0, 4).map(path => [path, '100644'])), [...secret.slice(4), ...plain], ROOT)
  expect(listing.keep).toEqual([...plain].sort())
  expect(listing.leftOut.map(([path, why]) => `${path}:${why}`).sort()).toEqual(secret.map(path => `${path}:secret`).sort())
})

test("the repository's folder is given to the list: a home folder's own settings are known only with it", async () => {
  expect(sortOut(new Map(), ['.newtool/state.json', 'notes/todo.txt'], '/Users/me').keep).toEqual(['notes/todo.txt'])
  expect(sortOut(new Map(), ['.newtool/state.json'], ROOT).keep).toEqual(['.newtool/state.json'])
})

test("the cockpit's own store and a bare repository are set aside whole, and said to be", async () => {
  const listing = sortOut(new Map(), ['.local/state/cockpit/repo-1/HEAD', '.local/state/other/x', 'backups/proj.git/HEAD', 'backups/proj.git/objects/ab/cd', 'a.txt'])
  const own = setAside(listing, ['.local/state/cockpit'], 'store')
  expect(own.keep).toEqual(['.local/state/other/x', 'a.txt', 'backups/proj.git/HEAD', 'backups/proj.git/objects/ab/cd'])
  const both = setAside(own, ['backups/proj.git'], 'nested')
  expect(both.keep).toEqual(['.local/state/other/x', 'a.txt'])
  expect(both.leftOut).toEqual([
    ['.local/state/cockpit', 'store'],
    ['backups/proj.git', 'nested'],
  ])
  expect(both.nested).toEqual(['.local/state/cockpit', 'backups/proj.git'])
  // On a disk that folds names, the folder is found under any spelling.
  expect(setAside(listing, ['Backups/Proj.git'], 'nested', name => name.toLowerCase()).keep).not.toContain('backups/proj.git/HEAD')
})

test('a bare repository in the folder is left alone: what was pushed to it since is not removed by a restore', { timeoutMs: 30_000 }, async ($, on) => {
  const w = new World()
  w.track('a.txt', 'a\n')
  w.write(`${ROOT}/backups/proj.git/HEAD`, 'ref: refs/heads/main\n')
  w.write(`${ROOT}/backups/proj.git/objects/aa/old`, 'old object')
  w.write(`${ROOT}/backups/proj.git/refs/heads/main`, 'aa\n')
  const clock = w.engine(on)
  await begin($, clock)
  await prompt($, w, clock, 'Push', () => {
    w.write(`${ROOT}/a.txt`, 'changed\n')
    w.write(`${ROOT}/backups/proj.git/objects/bb/new`, 'pushed since')
    w.write(`${ROOT}/backups/proj.git/refs/heads/main`, 'bb\n')
  })
  const ui = await list($)
  expect(await texts(ui)).toContain('change 1')
  await ui.press({ key: 'plan-go' })
  expect(w.read(`${ROOT}/a.txt`)).toBe('a\n')
  expect(w.read(`${ROOT}/backups/proj.git/objects/bb/new`)).toBe('pushed since')
  expect(w.read(`${ROOT}/backups/proj.git/refs/heads/main`)).toBe('bb\n')
  await ui.unmount()
})

test('a file over the size limit stays out of a snapshot, and a restore leaves it', { timeoutMs: 30_000, options: { timelineMaxFileMB: 0.1 } }, async ($, on) => {
  const w = new World()
  w.track('a.txt', 'a\n')
  w.write(`${ROOT}/big.bin`, 'x'.repeat(200 * 1024))
  const clock = w.engine(on)
  await begin($, clock)
  await prompt($, w, clock, 'Shrink it', () => {
    w.write(`${ROOT}/a.txt`, 'changed\n')
    w.write(`${ROOT}/big.bin`, 'small now\n')
  })
  const ui = await list($)
  const listed = await texts(ui)
  expect(listed).toContain('change 1')
  expect(listed).toContain('over the size limit')
  await ui.press({ key: 'plan-go' })
  expect(w.files()).toEqual({ 'a.txt': 'a\n', 'big.bin': 'small now\n' })
  await ui.unmount()
})

// ── permission bits ──────────────────────────────────────────────────────────

test("the bits git gives a file follow those of a file git made; stat's lines are believed only for regular files that were asked for", async () => {
  expect(gitMode('644', false)).toBe('644')
  expect(gitMode('644', true)).toBe('755')
  expect(gitMode('664', true)).toBe('775')
  expect(gitMode('600', true)).toBe('700')
  const asked = new Set(['/r/a', '/r/b', '/r/link', '/r/dir'])
  const out = '100600 /r/a\n100755 /r/b\n120755 /r/link\n40755 /r/dir\n100600 /r/not asked\nnonsense\n'
  expect([...parseModes(out, asked, 8)]).toEqual([
    ['/r/a', '600'],
    ['/r/b', '755'],
  ])
  // GNU's stat gives the mode in hex.
  expect([...parseModes('8180 /r/a\n81ed /r/b\n', asked, 16)]).toEqual([
    ['/r/a', '600'],
    ['/r/b', '755'],
  ])
})

test('bits are read with one command for all files, and set with `--` before the mode', async () => {
  const runs: { argv: string[]; stdin?: string }[] = []
  const $ = standIn({
    process: {
      run: async (argv: string[], init?: { stdin?: string }) => {
        runs.push({ argv, stdin: init?.stdin })
        return ok(`100644 /s/HEAD\n100600 ${ROOT}/private.txt\n100644 ${ROOT}/a.txt\n`)
      },
    },
  })
  const read = await readModes($, { root: ROOT, dir: '/s' }, ['private.txt', 'a.txt', 'odd\nname'])
  expect(read?.like).toBe('644')
  expect([...(read?.of ?? [])]).toEqual([
    ['private.txt', '600'],
    ['a.txt', '644'],
  ])
  expect(runs).toHaveLength(1)
  expect(runs[0]?.argv.slice(0, 3)).toEqual(['xargs', '-0', 'stat'])
  // A name with a line break can't be told from two answers: it is not asked.
  expect(runs[0]?.stdin).toBe(`/s/HEAD\0${ROOT}/private.txt\0${ROOT}/a.txt\0`)

  runs.length = 0
  const failed = await setModes($, ROOT, [
    ['private.txt', '600'],
    ['-dash', '600'],
    ['x', 'u+s'],
  ])
  expect(runs.map(r => r.argv)).toEqual([['chmod', '--', '600', `${ROOT}/private.txt`, `${ROOT}/-dash`]])
  expect([...failed.keys()]).toEqual(['x'])
})

test('two snapshots that differ in bits alone are not the same, and the files are changes to make', async () => {
  const a = manifest({ modes: [['private.txt', '600']] })
  const b = manifest({ modes: [] })
  expect(isSameManifest(a, b)).toBe(false)
  expect(isSameManifest(a, manifest({ modes: [['private.txt', '600']] }))).toBe(true)
  expect(modeChanges([], b, a).map(c => c.path)).toEqual(['private.txt'])
  expect(modeChanges([], a, b).map(c => c.path)).toEqual(['private.txt'])
  // A file git already sees as changed is listed once; a snapshot that doesn't know its bits changes none.
  expect(modeChanges([change('private.txt', 'M')], b, a)).toEqual([])
  expect(modeChanges([], manifest(), a)).toEqual([])
})

test('a private file comes back private: changed, removed or only made readable, and undoing keeps its bits too', { timeoutMs: 30_000 }, async ($, on) => {
  const w = new World()
  w.track('private.txt', 'mine alone\n')
  w.track('gone.txt', 'also mine\n')
  w.track('wide.txt', 'no bytes change\n')
  w.track('normal.txt', 'ordinary\n')
  for (const name of ['private.txt', 'gone.txt', 'wide.txt']) w.chmod(`${ROOT}/${name}`, '600')
  const clock = w.engine(on)
  await begin($, clock)
  await prompt($, w, clock, 'Touch them', () => {
    w.write(`${ROOT}/private.txt`, 'changed\n')
    w.chmod(`${ROOT}/private.txt`, '600')
    w.remove(`${ROOT}/gone.txt`)
    w.chmod(`${ROOT}/wide.txt`, '644')
    w.write(`${ROOT}/normal.txt`, 'changed\n')
  })
  const ui = await list($)
  // The file whose bits alone changed is a change too.
  expect(await texts(ui)).toContain('put back 1 · change 3')
  await ui.press({ key: 'plan-go' })
  expect(await texts(ui)).toContain('Restored 4 files')
  expect(w.files()).toEqual({ 'private.txt': 'mine alone\n', 'gone.txt': 'also mine\n', 'wide.txt': 'no bytes change\n', 'normal.txt': 'ordinary\n' })
  expect(['private.txt', 'gone.txt', 'wide.txt', 'normal.txt'].map(name => w.perm(`${ROOT}/${name}`))).toEqual(['600', '600', '600', '644'])
  await ui.press({ key: 'note-undo' })
  await ui.press({ key: 'plan-go' })
  expect(w.files()).toEqual({ 'private.txt': 'changed\n', 'wide.txt': 'no bytes change\n', 'normal.txt': 'changed\n' })
  expect(['private.txt', 'wide.txt'].map(name => w.perm(`${ROOT}/${name}`))).toEqual(['600', '644'])
  await ui.unmount()
})

test("where bits can't be read, a changed file keeps the ones it has", { timeoutMs: 30_000 }, async ($, on) => {
  const w = new World()
  w.track('private.txt', 'mine alone\n')
  w.chmod(`${ROOT}/private.txt`, '600')
  const clock = w.engine(on)
  // No stat on this machine while the snapshots are made: they don't know their files' bits.
  const run = w.run.bind(w)
  let hasStat = false
  w.run = (argv, stdin) => (!hasStat && argv[0] === 'xargs' ? { exitCode: 127, stdout: '', stderr: 'xargs: stat: No such file or directory', isStdoutTruncated: false, isStderrTruncated: false } : run(argv, stdin))
  await begin($, clock)
  await prompt($, w, clock, 'Edit', () => {
    w.write(`${ROOT}/private.txt`, 'changed\n')
    w.chmod(`${ROOT}/private.txt`, '600')
  })
  const ui = await list($)
  // stat is there again once what is there has been saved, as the restore begins.
  let asked = 0
  w.onAgentList = () => {
    asked += 1
    if (asked === 2) hasStat = true
  }
  await ui.press({ key: 'plan-go' })
  expect(w.read(`${ROOT}/private.txt`)).toBe('mine alone\n')
  expect(w.perm(`${ROOT}/private.txt`)).toBe('600')
  await ui.unmount()
})

// ── what a restore plans ─────────────────────────────────────────────────────

test('a path is there only as its folder spells it: another spelling is the file to replace, once it is removed', async () => {
  const removing = new Set(['notes.txt'])
  const other: There = { state: 'other', as: 'notes.txt' }
  expect(inTheWay('Notes.txt', other, removing)).toBe('')
  expect(inTheWay('Notes.txt', other, new Set())).toContain('under another spelling (notes.txt)')
  expect(inTheWay('Notes.txt', { state: 'there' }, removing)).toContain("isn't overwritten")
  expect(inTheWay('Notes.txt', undefined, new Set())).toBe('')
  const plan = planRestore([change('Notes.txt', 'A'), change('notes.txt', 'D')], manifest(), manifest(), new Set(), { there: new Map([['Notes.txt', other]]) })
  expect(plan.items).toEqual([
    { path: 'Notes.txt', does: 'put back' },
    { path: 'notes.txt', does: 'remove' },
  ])
  expect(plan.skipped).toEqual([])
})

test('a disk that folds names finds a file under any spelling and says how the disk spells it; one that does not, does not', async () => {
  const folding = new Disk(true)
  folding.put('', [{ name: 'notes.txt', kind: 'file', size: 1, isLink: false }, { name: 'Docs', kind: 'dir', size: 0, isLink: false }])
  folding.put('docs', [{ name: 'caf\u00e9.md', kind: 'file', size: 1, isLink: false }])
  expect(folding.entry('Notes.txt')?.name).toBe('notes.txt')
  expect(folding.spelling('Notes.txt')).toBe('notes.txt')
  // é as one sign and as e with an accent after it are one name there.
  expect(folding.spelling('docs/cafe\u0301.md')).toBe('Docs/caf\u00e9.md')
  const exact = new Disk(false)
  exact.put('', [{ name: 'notes.txt', kind: 'file', size: 1, isLink: false }])
  expect(exact.entry('Notes.txt')).toBeUndefined()
})

test('what stands where a file goes is read from the folders, never through a link', async () => {
  const lists: Record<string, { name: string; kind: 'file' | 'dir' | 'other'; size: number; isLink: boolean; mtimeMs: number }[]> = {
    [ROOT]: [
      { name: 'notes.txt', kind: 'file', size: 1, isLink: false, mtimeMs: 0 },
      { name: 'e', kind: 'other', size: 0, isLink: true, mtimeMs: 0 },
      { name: 'b', kind: 'dir', size: 0, isLink: false, mtimeMs: 0 },
      { name: 'same.txt', kind: 'file', size: 1, isLink: false, mtimeMs: 0 },
    ],
    [`${ROOT}/b`]: [
      { name: 'x.txt', kind: 'file', size: 1, isLink: false, mtimeMs: 0 },
      { name: 'empty', kind: 'dir', size: 0, isLink: false, mtimeMs: 0 },
    ],
    [`${ROOT}/b/empty`]: [],
    // What the link leads to holds a file of that name: it is not this path's file.
    [`${ROOT}/e`]: [{ name: 'f.txt', kind: 'file', size: 1, isLink: false, mtimeMs: 0 }],
  }
  const $ = standIn({ fs: { list: async (path: string) => lists[path] ?? Promise.reject(new Error('ENOENT')) } })
  const s = { root: ROOT, folds: true } as Store
  const there = await lookThere($, s, ['Notes.txt', 'e/f.txt', 'b', 'same.txt', 'free.txt'])
  expect(there.get('Notes.txt')).toEqual({ state: 'other', as: 'notes.txt' })
  expect(there.get('e/f.txt')).toEqual({ state: 'through', by: 'e', isLink: true })
  expect(there.get('b')).toEqual({ state: 'dir', as: 'b', holds: ['b/x.txt'], isCut: false })
  expect(there.get('same.txt')).toEqual({ state: 'there' })
  expect(there.has('free.txt')).toBe(false)
})

test('a folder that Claude turned into a link: its files go back where the folder was, and nothing beyond the link is touched', { timeoutMs: 30_000 }, async ($, on) => {
  const w = new World()
  w.track('e/f.txt', 'old\n')
  w.track('z.txt', 'z\n')
  const clock = w.engine(on)
  await begin($, clock)
  await prompt($, w, clock, 'Move it', () => {
    w.remove(`${ROOT}/e`)
    w.write(`${ROOT}/e.real/f.txt`, 'new\n')
    w.link(`${ROOT}/e`, 'e.real')
  })
  const ui = await list($)
  expect(await texts(ui)).toContain('put back 1 · remove 2')
  await ui.press({ key: 'plan-go' })
  expect(await texts(ui)).toContain('Restored 3 files')
  expect(w.files()).toEqual({ 'e/f.txt': 'old\n', 'z.txt': 'z\n' })
  expect(w.fs.get(`${ROOT}/e`)?.kind).toBe('dir')
  await ui.unmount()
})

test('a link on the way that the restore leaves: nothing is written through it', async () => {
  const through: There = { state: 'through', by: 'e', isLink: true }
  expect(inTheWay('e/f.txt', through, new Set())).toContain('e is a link here that the restore leaves')
  expect(inTheWay('e/f.txt', through, new Set(['e']))).toBe('')
})

test('a folder in the way that cannot all go stays whole, with what would have been removed in it', async () => {
  const there = new Map<string, There>([['b', { state: 'dir', as: 'b', holds: ['b/x.txt', 'b/.env'], isCut: false }]])
  const plan = planRestore([change('b', 'A'), change('b/x.txt', 'D'), change('other.txt', 'D')], manifest({ leftOut: [['b/.env', 'secret']] }), manifest(), new Set(), { there })
  expect(plan.items).toEqual([{ path: 'other.txt', does: 'remove' }])
  expect(plan.skipped.map(k => k.path)).toEqual(['b', 'b/x.txt'])
  expect(plan.skipped[1]?.why).toBe('b stays as it is, whole, and this with it')
  // A folder whose every file goes is no obstacle, and one too large to list stays.
  const free = new Map<string, There>([['b', { state: 'dir', as: 'b', holds: ['b/x.txt'], isCut: false }]])
  expect(planRestore([change('b', 'A'), change('b/x.txt', 'D')], manifest(), manifest(), new Set(), { there: free }).skipped).toEqual([])
  const cut = new Map<string, There>([['b', { state: 'dir', as: 'b', holds: ['b/x.txt'], isCut: true }]])
  expect(planRestore([change('b', 'A'), change('b/x.txt', 'D')], manifest(), manifest(), new Set(), { there: cut }).items).toEqual([])
})

test('a file that became a folder holding a secret: the folder stays as it is, whole', { timeoutMs: 30_000 }, async ($, on) => {
  const w = new World()
  w.track('b', 'a file\n')
  w.track('a.txt', 'a\n')
  const clock = w.engine(on)
  await begin($, clock)
  await prompt($, w, clock, 'Make it a folder', () => {
    w.remove(`${ROOT}/b`)
    w.write(`${ROOT}/b/x.txt`, 'x\n')
    w.write(`${ROOT}/b/.env`, 'KEY=1\n')
    w.write(`${ROOT}/a.txt`, 'changed\n')
  })
  const ui = await list($)
  const listed = await texts(ui)
  expect(listed).toContain('change 1')
  expect(listed).toContain('b stays as it is, whole, and this with it')
  await ui.press({ key: 'plan-go' })
  expect(w.files()).toEqual({ 'a.txt': 'a\n', 'b/x.txt': 'x\n', 'b/.env': 'KEY=1\n' })
  await ui.unmount()
})

test('a folder in the way that holds only empty folders goes, and the file is put back', { timeoutMs: 30_000 }, async ($, on) => {
  const w = new World()
  w.track('c', 'a file\n')
  const clock = w.engine(on)
  await begin($, clock)
  await prompt($, w, clock, 'Make it a folder', () => {
    w.remove(`${ROOT}/c`)
    w.mkdir(`${ROOT}/c/empty/deeper`)
  })
  const ui = await list($)
  expect(await texts(ui)).toContain('put back 1')
  await ui.press({ key: 'plan-go' })
  expect(w.files()).toEqual({ c: 'a file\n' })
  await ui.unmount()
})

test("files the point's own ignore rules cover are left: it can't know whether they were there", { timeoutMs: 30_000 }, async ($, on) => {
  const w = new World()
  w.track('.gitignore', 'build/\n*.log\n')
  w.track('src/app.ts', 'one\n')
  w.write(`${ROOT}/build/out.js`, "the person's own build\n")
  const clock = w.engine(on)
  await begin($, clock)
  await prompt($, w, clock, 'Stop ignoring build', () => {
    w.write(`${ROOT}/.gitignore`, '*.log\n')
    w.ignored = [/\.log$/]
    w.write(`${ROOT}/src/app.ts`, 'two\n')
    w.write(`${ROOT}/made.ts`, 'made by the turn\n')
  })
  const ui = await list($)
  const listed = await texts(ui)
  // made.ts goes; build/out.js looks made since too, but the point's rules ignored it.
  expect(listed).toContain('change 2 · remove 1')
  expect(listed).toContain("the snapshot's own ignore rules cover it")
  await ui.press({ key: 'plan-go' })
  expect(w.files()).toEqual({ '.gitignore': 'build/\n*.log\n', 'src/app.ts': 'one\n', 'build/out.js': "the person's own build\n" })
  // The rules were laid out in the store, never in the repository.
  expect([...w.fs.keys()].filter(path => path.includes('/cockpit/rules/'))).toEqual([])
  await ui.unmount()
})

test("when the point's ignore rules can't be asked, nothing is removed", { timeoutMs: 30_000 }, async ($, on) => {
  const w = new World()
  w.track('.gitignore', 'build/\n')
  w.track('a.txt', 'a\n')
  const clock = w.engine(on)
  await begin($, clock)
  await prompt($, w, clock, 'Make files', () => {
    w.write(`${ROOT}/.gitignore`, '')
    w.write(`${ROOT}/made.ts`, 'made\n')
    w.write(`${ROOT}/a.txt`, 'changed\n')
  })
  w.broken['check-ignore'] = 'fatal: pathspec magic not supported by this command'
  const ui = await list($)
  const listed = await texts(ui)
  expect(listed).toContain('change 2')
  expect(listed).toContain("the snapshot's ignore rules could not be asked")
  await ui.press({ key: 'plan-go' })
  expect(w.read(`${ROOT}/made.ts`)).toBe('made\n')
  expect(w.read(`${ROOT}/a.txt`)).toBe('a\n')
  await ui.unmount()
})

test('names are asked of check-ignore with `./` before them and with no --literal-pathspecs, which it refuses', { timeoutMs: 30_000 }, async ($, on) => {
  const w = new World()
  w.track('a.txt', 'a\n')
  const clock = w.engine(on)
  const asked: { args: readonly string[]; stdin: string }[] = []
  const run = w.run.bind(w)
  w.run = (argv, stdin) => {
    if (argv.includes('check-ignore')) asked.push({ args: argv, stdin: stdin ?? '' })
    return run(argv, stdin)
  }
  await begin($, clock)
  await prompt($, w, clock, 'Make one', () => w.write(`${ROOT}/:(top)odd`, 'made\n'))
  const ui = await list($)
  expect(asked).toHaveLength(1)
  expect(asked[0]?.args).not.toContain('--literal-pathspecs')
  expect(asked[0]?.args.slice(-4)).toEqual(['check-ignore', '--no-index', '-z', '--stdin'])
  expect(asked[0]?.stdin).toBe('./:(top)odd\0')
  await ui.unmount()
})

// ── what a restore does ──────────────────────────────────────────────────────

test('a file changed after the save was made is left as it is, and the rest is restored', { timeoutMs: 30_000 }, async ($, on) => {
  const w = new World()
  w.track('a.txt', 'a\n')
  w.track('b.txt', 'b\n')
  const clock = w.engine(on)
  await begin($, clock)
  await prompt($, w, clock, 'Change both', () => {
    w.write(`${ROOT}/a.txt`, 'changed\n')
    w.write(`${ROOT}/b.txt`, 'changed\n')
  })
  const ui = await list($)
  // After what is there is saved, and as the restore checks that nothing works, the person saves a.txt.
  let asked = 0
  w.onAgentList = () => {
    asked += 1
    if (asked === 2) w.write(`${ROOT}/a.txt`, "the person's late edit\n")
  }
  await ui.press({ key: 'plan-go' })
  expect(w.files()).toEqual({ 'a.txt': "the person's late edit\n", 'b.txt': 'b\n' })
  const all = await texts(ui)
  expect(all).toContain('Restored 1 of 2 files')
  expect(all).toContain('changed after the save, so it was left as it is')
  await ui.unmount()
})

test('a file written in the last moment before its removal stays, and is said to', { timeoutMs: 30_000 }, async ($, on) => {
  const w = new World()
  w.track('a.txt', 'a\n')
  const clock = w.engine(on)
  await begin($, clock)
  await prompt($, w, clock, 'Make one', () => {
    w.write(`${ROOT}/made.txt`, 'made by the turn\n')
    w.write(`${ROOT}/a.txt`, 'changed\n')
  })
  const ui = await list($)
  // The person's editor saves made.txt after the restore's last comparison with the save.
  let isLate = true
  w.onRemove = path => {
    if (isLate && path === `${ROOT}/made.txt`) {
      isLate = false
      w.write(path, 'saved by the person just now\n')
    }
  }
  await ui.press({ key: 'plan-go' })
  expect(w.files()).toEqual({ 'a.txt': 'a\n', 'made.txt': 'saved by the person just now\n' })
  const all = await texts(ui)
  expect(all).toContain('Restored 1 of 2 files')
  expect(all).toContain('changed in the moment before it would have been removed')
  await ui.unmount()
})

test('when git stops part-way, each file is judged by reading it back: the one written counts, the one in the way is not overwritten', { timeoutMs: 30_000 }, async ($, on) => {
  const w = new World()
  w.track('a.txt', 'a\n')
  w.track('b.txt', 'b\n')
  const clock = w.engine(on)
  const session = mock.session(on)
  await begin($, clock)
  await prompt($, w, clock, 'Remove both', () => {
    w.remove(`${ROOT}/a.txt`)
    w.remove(`${ROOT}/b.txt`)
  })
  const ui = await list($)
  // A build still running makes b.txt after the restore's last look.
  w.ignored.push(/^b\.txt$/)
  w.onRun = sub => {
    if (sub === 'checkout-index' && !w.fs.has(`${ROOT}/b.txt`)) w.write(`${ROOT}/b.txt`, 'made by a build still running\n')
    return undefined
  }
  await ui.press({ key: 'plan-go' })
  expect(w.files()).toEqual({ 'a.txt': 'a\n', 'b.txt': 'made by a build still running\n' })
  const all = await texts(ui)
  expect(all).toContain('Restored 1 of 2 files')
  expect(all).toContain('is not as the snapshot says (git stopped with: b.txt already exists, no checkout)')
  expect(all).not.toContain('a.txt: git could not write it')
  // Claude hears of the file that did change.
  const said = (session.appended().find(r => r.door === 'note')?.message.content[0] as { text?: string } | undefined)?.text ?? ''
  expect(said).toContain('"a.txt"')
  await ui.unmount()
})

test('every file written is read back: one that is not as the snapshot has it is said to have failed', { timeoutMs: 30_000 }, async ($, on) => {
  const w = new World()
  w.track('a.txt', 'a\n')
  const clock = w.engine(on)
  await begin($, clock)
  await prompt($, w, clock, 'Change it', () => w.write(`${ROOT}/a.txt`, 'changed\n'))
  const ui = await list($)
  // git says it wrote the file, and other bytes are there.
  w.onRun = sub => {
    if (sub !== 'checkout-index') return undefined
    w.write(`${ROOT}/a.txt`, 'not what the snapshot holds\n')
    return ok()
  }
  await ui.press({ key: 'plan-go' })
  const all = await texts(ui)
  expect(all).toContain('Restored 0 of 1 files')
  expect(all).toContain('is not as the snapshot says')
  await ui.unmount()
})

test('a file that came into the way after the list was made is found before anything is written over it', async () => {
  const items = [
    { path: 'a.txt', does: 'put back' as const },
    { path: 'old.txt', does: 'remove' as const },
  ]
  expect(blockedNow(items, new Map())).toEqual([])
  expect(blockedNow(items, new Map<string, There>([['a.txt', { state: 'there' }]])).map(k => k.path)).toEqual(['a.txt'])
})

test('on a disk that folds names, the same bytes under two spellings are no difference after a restore', async () => {
  const added: Change = { ...change('Docs/a.md', 'A'), newOid: 'x', newMode: '100644' }
  const removed: Change = { ...change('docs/a.md', 'D'), oldOid: 'x', oldMode: '100644' }
  expect([...stillDiffer([added, removed], true)]).toEqual([])
  expect([...stillDiffer([added, removed], false)].sort()).toEqual(['Docs/a.md', 'docs/a.md'])
  expect([...stillDiffer([added, { ...removed, oldOid: 'y' }], true)].sort()).toEqual(['Docs/a.md', 'docs/a.md'])
})

// ── a store that failed ──────────────────────────────────────────────────────

test("a full disk leaves nothing half written of this snapshot's in the store, and with room again snapshots are made", { timeoutMs: 30_000 }, async ($, on) => {
  const w = new World()
  w.track('a.txt', 'a\n')
  const clock = w.engine(on)
  await begin($, clock)
  await prompt($, w, clock, 'One')
  // Another session's command is at work in the store: its half-written objects are not this one's to take.
  w.write(`${STORE}/objects/tmp_objdir-transaction-other/aa/tmp_obj_1`, 'theirs')
  let isFull = true
  w.onRun = (sub, _args, env) => {
    if (!isFull || sub !== 'update-index') return undefined
    // As git leaves it when a write is cut off: a lock on the index, a folder of objects, a pack being streamed.
    w.write(`${env.GIT_INDEX_FILE}.lock`, '')
    w.write(`${STORE}/objects/tmp_objdir-transaction-mine/75/tmp_obj_2`, 'half')
    w.write(`${STORE}/objects/pack/tmp_pack_3`, 'half')
    return { exitCode: 153, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false }
  }
  let tries = 0
  const full = w.onRun
  w.onRun = (sub, args, env, stdin) => {
    if (isFull && sub === 'update-index') tries += 1
    return full(sub, args, env, stdin)
  }
  await prompt($, w, clock, 'Two', () => w.write(`${ROOT}/a.txt`, 'changed\n'))
  expect(w.toasts.some(t => /git exited with 153/.test(t))).toBe(true)
  // A full disk is no lost object: the snapshot is not tried a second time from nothing.
  expect(tries).toBe(1)
  const left = [...w.fs.keys()].filter(path => path.startsWith(`${STORE}/`) && /\.lock$|\.tmp$|tmp_objdir-|tmp_pack_/.test(path))
  expect(left).toEqual([`${STORE}/objects/tmp_objdir-transaction-other`, `${STORE}/objects/tmp_objdir-transaction-other/aa`, `${STORE}/objects/tmp_objdir-transaction-other/aa/tmp_obj_1`])
  isFull = false
  await prompt($, w, clock, 'Three', () => w.write(`${ROOT}/a.txt`, 'changed again\n'))
  const ui = (await $.ui.mount({ ...tab(TAB, { columns: 160, rows: 60 }), surface: 'terminal' })) as unknown as Ui
  // Only the turn the disk was full for has none.
  // Only the turn the disk was full for has none.
  expect((await texts(ui)).match(/no (start |end )?snapshot/g) ?? []).toHaveLength(1)
  await ui.unmount()
})

test("after another session's tidy took an object this session's index names, the next snapshot begins anew and is made", { timeoutMs: 30_000 }, async ($, on) => {
  const w = new World()
  w.track('a.txt', 'a\n')
  w.track('feature.txt', 'only here\n')
  const clock = w.engine(on)
  await begin($, clock)
  await prompt($, w, clock, 'One')
  // From here the store lacks feature.txt's object. git finds out when it writes the tree, for as
  // long as the index still names the object without the file having been read again.
  let isReadAgain = false
  let failures = 0
  w.onRun = (sub, _args, _env, stdin) => {
    if (sub === 'update-index' && stdin.split('\0').includes('feature.txt')) isReadAgain = true
    if (sub !== 'write-tree' || isReadAgain) return undefined
    failures += 1
    return { exitCode: 128, stdout: '', stderr: "error: invalid object 100644 8baef1b4abc478178b004d62031cf7fe6db6f903 for 'feature.txt'\nfatal: git-write-tree: error building trees", isStdoutTruncated: false, isStderrTruncated: false }
  }
  await prompt($, w, clock, 'Two', () => w.write(`${ROOT}/a.txt`, 'changed\n'))
  expect(failures).toBe(1)
  expect(w.toasts.filter(t => /invalid object/.test(t))).toEqual([])
  const ui = await list($)
  expect(await texts(ui)).toContain('change 1')
  await ui.press({ key: 'plan-go' })
  expect(w.files()).toEqual({ 'a.txt': 'a\n', 'feature.txt': 'only here\n' })
  await ui.unmount()
})

// ── git as the timeline starts it ────────────────────────────────────────────

test("git speaks plain English and fetches nothing, whatever the terminal's language: its words are read", async () => {
  const store = { dir: '/state/s', root: ROOT, index: '/state/s/i', flags: [] as string[] }
  for (const argv of [repoArgv(ROOT, ['status']), storeArgv(store, ['write-tree'])]) {
    for (const name of ['LC_ALL=C', 'GIT_NO_LAZY_FETCH=1', 'GIT_ALLOW_PROTOCOL=none']) expect(argv).toContain(name)
    // Set before git starts, not after it as an argument of its own.
    expect(argv.indexOf('LC_ALL=C')).toBeLessThan(argv.indexOf('git'))
  }
})

test('with no home folder known there is nowhere for a store: nothing is made at the top of the disk or where the session stands', async () => {
  for (const home of ['', 'undefined/.local/state', '.']) {
    const ran: string[][] = []
    const $ = standIn({ process: { run: async (argv: string[]) => (ran.push(argv), ok()) }, fs: { read: async () => '', write: async () => undefined } })
    const opened = await openStore($, { root: ROOT, common: `${ROOT}/.git` }, 's1', home)
    expect(opened).toEqual({ isOk: false, why: 'no home folder is known, so there is nowhere to keep snapshots' })
    expect(ran).toEqual([])
  }
})

// ── answers cut at 4 MiB ─────────────────────────────────────────────────────

test("a list of changed files that was cut is no answer: the restore's last check refuses", async () => {
  const s = { dir: '/state/s', root: ROOT, common: `${ROOT}/.git`, index: '/state/s/i', sid: 's1', flags: [] as string[] }
  const answer = (isCut: boolean) => standIn({ process: { run: async () => ({ ...ok('a.txt\0b.txt\0'), isStdoutTruncated: isCut }) } })
  expect(await changedSince(answer(false), s)).toEqual(new Set(['a.txt', 'b.txt']))
  expect(await changedSince(answer(true), s)).toBeUndefined()
})

test("when the store's own list of files is cut, there is no snapshot, and the point says why", { timeoutMs: 30_000 }, async ($, on) => {
  const w = new World()
  w.track('a.txt', 'a\n')
  const clock = w.engine(on)
  await begin($, clock)
  // The store's index holds tracked and untracked files together: its list can pass 4 MiB where the repository's two did not.
  const run = w.run.bind(w)
  w.run = (argv, stdin) => {
    const r = run(argv, stdin)
    return argv.includes('ls-files') && argv.some(a => a.startsWith('GIT_DIR=')) && argv.includes('-s') ? { ...r, isStdoutTruncated: true } : r
  }
  await prompt($, w, clock, 'Edit', () => w.write(`${ROOT}/a.txt`, 'changed\n'))
  const ui = (await $.ui.mount({ ...tab(TAB, { columns: 160, rows: 60 }), surface: 'terminal' })) as unknown as Ui
  expect(await texts(ui)).toContain('the store lists more than 4 MiB of file names')
  await ui.unmount()
})

// ── files that can't be read ─────────────────────────────────────────────────

test("one file that can't be read is left out and named; the rest is kept, and a restore leaves that file alone", { timeoutMs: 30_000 }, async ($, on) => {
  const w = new World()
  w.track('a.txt', 'a\n')
  w.track('locked.txt', 'made by another user\n')
  w.chmod(`${ROOT}/locked.txt`, '000')
  const clock = w.engine(on)
  await begin($, clock)
  await prompt($, w, clock, 'Edit', () => w.write(`${ROOT}/a.txt`, 'changed\n'))
  const ui = (await $.ui.mount({ ...tab(TAB, { columns: 160, rows: 60 }), surface: 'terminal' })) as unknown as Ui
  await ui.press({ key: (await ui.findAll({ type: 'Button' })).find(b => b.key?.startsWith('pt-'))?.key ?? '' })
  expect(await texts(ui)).toContain("locked.txt (can't be read)")
  await ui.press({ key: 'act-restore' })
  expect(await texts(ui)).toContain('change 1')
  await ui.press({ key: 'plan-go' })
  expect(w.files()).toEqual({ 'a.txt': 'a\n', 'locked.txt': 'made by another user\n' })
  expect(w.log).not.toContain('remove locked.txt')
  await ui.unmount()
})

test("a file the turn deleted is a deleted file, not one that can't be read: a restore puts it back", { timeoutMs: 30_000 }, async ($, on) => {
  const w = new World()
  w.track('a.txt', 'a\n')
  w.track('gone.txt', 'deleted by the turn\n')
  const clock = w.engine(on)
  await begin($, clock)
  // Deleted from the folder, still in the repository's own index: git lists it, and nothing is there to read.
  await prompt($, w, clock, 'Delete one', () => w.fs.delete(`${ROOT}/gone.txt`))
  const ui = await list($)
  const listed = await texts(ui)
  expect(listed).toContain('put back 1')
  expect(listed).not.toContain("can't be read")
  await ui.press({ key: 'plan-go' })
  expect(w.files()).toEqual({ 'a.txt': 'a\n', 'gone.txt': 'deleted by the turn\n' })
  await ui.unmount()
})

test("a folder that can't be entered: git's warning names it, its files are no change of the turn's, and nothing in it is restored", { timeoutMs: 30_000 }, async ($, on) => {
  expect(closedFolders("warning: could not open directory 'vault/': Permission denied\nwarning: could not open directory 'a b/it's/': Permission denied\nhint: something else\n")).toEqual(["a b/it's", 'vault'])
  expect(closedFolders('')).toEqual([])
  const w = new World()
  w.track('a.txt', 'a\n')
  w.write(`${ROOT}/vault/one.txt`, 'one\n')
  w.write(`${ROOT}/vault/two.txt`, 'two\n')
  const clock = w.engine(on)
  await begin($, clock)
  await prompt($, w, clock, 'Edit', () => {
    w.write(`${ROOT}/a.txt`, 'changed\n')
    w.closed.add(`${ROOT}/vault`)
  })
  const ui = (await $.ui.mount({ ...tab(TAB, { columns: 160, rows: 60 }), surface: 'terminal' })) as unknown as Ui
  // Only a.txt: the two files git could no longer list are not Claude's removals.
  expect(await texts(ui)).toContain('Claude 1 file +1 −1')
  await ui.press({ key: (await ui.findAll({ type: 'Button' })).find(b => b.key?.startsWith('pt-'))?.key ?? '' })
  await ui.press({ key: 'act-restore' })
  const listed = await texts(ui)
  expect(listed).toContain('change 1')
  expect(listed).not.toContain('put back')
  expect(listed).toContain("vault can't be read, so nothing in it is touched")
  await ui.press({ key: 'plan-go' })
  expect(w.files()).toEqual({ 'a.txt': 'a\n', 'vault/one.txt': 'one\n', 'vault/two.txt': 'two\n' })
  await ui.unmount()
})

test('what a closed folder held is not removed by a restore to a point that could not read it', () => {
  const now = manifest()
  const then = manifest({ leftOut: [['vault', 'unreadable']] })
  const plan = planRestore([change('vault/new.txt', 'D'), change('made.txt', 'D')], now, then)
  expect(plan.items).toEqual([{ path: 'made.txt', does: 'remove' }])
  expect(plan.skipped[0]?.why).toContain('could not read vault')
})

// ── a name that is locked later ──────────────────────────────────────────────

test('a file the point holds whose name looks like a secret today is not written, deleted meanwhile or not', () => {
  const isSecret = (path: string) => path === 'secrets.py'
  const plan = planRestore([change('secrets.py', 'A'), change('other.py', 'A'), change('notes.py', 'M')], manifest(), manifest(), new Set(), { isSecret })
  expect(plan.items).toEqual([{ path: 'other.py', does: 'put back' }, { path: 'notes.py', does: 'change' }])
  expect(plan.skipped).toEqual([{ path: 'secrets.py', why: 'its name looks like a secret now, and such a file is never written: it stays gone' }])
  const still = planRestore([change('secrets.py', 'M')], manifest(), manifest(), new Set(), { isSecret })
  expect(still.items).toEqual([])
  expect(still.skipped[0]?.why).toContain('it stays as it is')
})

test("a restore asks today's list of secret names: a key the point holds from before the list knew it stays gone", { timeoutMs: 30_000 }, async ($, on) => {
  const w = new World()
  w.track('a.txt', 'a\n')
  const clock = w.engine(on)
  await begin($, clock)
  await prompt($, w, clock, 'Edit', () => w.write(`${ROOT}/a.txt`, 'changed\n'))
  // The point as an older cockpit made it, before the list knew this name: its tree holds a private key.
  const trees = [...w.objects.values()].filter((o): o is Extract<typeof o, { type: 'tree' }> => o.type === 'tree' && o.entries['a.txt'] !== undefined)
  for (const tree of trees) if (w.objects.get(tree.entries['a.txt']?.oid ?? '')?.type === 'blob') tree.entries.id_rsa = tree.entries['a.txt'] as never
  const ui = await list($)
  const listed = await texts(ui)
  expect(listed).not.toContain('put back')
  expect(listed).toContain('its name looks like a secret now')
  await ui.press({ key: 'plan-go' })
  expect(w.files()).toEqual({ 'a.txt': 'a\n' })
  await ui.unmount()
})

// ── the ignore rules outside the work tree ───────────────────────────────────

test("an ignore file's rules are its lines less comments and blanks; long lists are kept as hashes that still tell a change", () => {
  expect(ruleLines('# a comment\n\nscratch/\r\n  \n*.tmp \n')).toBe('scratch/\n*.tmp ')
  expect(rulesOf('# only comments\n', '')).toEqual({ info: '', global: '' })
  const long = rulesOf(`${'x'.repeat(20_000)}\n`, '*.o\n')
  expect(long.isHash).toBe(true)
  expect(long.info.length).toBeLessThan(20)
  expect(isSameLists(long, rulesOf(`${'x'.repeat(20_000)}\n`, '# new comment\n*.o\n'))).toBe(true)
  expect(isSameLists(long, rulesOf(`${'x'.repeat(20_000)}\n`, '*.obj\n'))).toBe(false)
  expect(isSameLists(rulesOf('a\n', 'b\n'), rulesOf('a\n', 'b\n'))).toBe(true)
  expect(isSameLists(rulesOf('a\n', 'b\n'), rulesOf('b\n', 'a\n'))).toBe(false)
  // Two snapshots that differ in these lists alone are not the same snapshot.
  expect(isSameManifest(manifest({ rules: rulesOf('a\n', '') }), manifest({ rules: rulesOf('', '') }))).toBe(false)
})

test("the two lists are read where git reads them: the repository's info/exclude, and the global file git names or its usual place", async () => {
  const files: Record<string, string> = { [`${ROOT}/.git/info/exclude`]: '# mine\nscratch/\n', '/etc/my-ignore': '*.swp\n', [`${HOME}/.config/git/ignore`]: '.DS_Store\n' }
  const make = (config: { exitCode: number; stdout: string }, isThere = (path: string) => path in files) =>
    standIn({
      process: { run: async () => ({ ...ok(config.stdout), exitCode: config.exitCode }) },
      env: { get: async (name: string) => (name === 'HOME' ? HOME : undefined) },
      fs: {
        read: async (path: string) => {
          if (!(path in files)) throw new Error('ENOENT')
          return files[path]
        },
        exists: async (path: string) => isThere(path),
      },
    })
  const s = { root: ROOT, common: `${ROOT}/.git` }
  expect(await readRules(make({ exitCode: 0, stdout: '/etc/my-ignore\n' }), s)).toEqual({ info: 'scratch/', global: '*.swp' })
  // Not set: git's usual place.
  expect(await readRules(make({ exitCode: 1, stdout: '' }), s)).toEqual({ info: 'scratch/', global: '.DS_Store' })
  // Set to a file that is not there: no rules. There but unread, or git gave no answer: not known.
  expect(await readRules(make({ exitCode: 0, stdout: '/nowhere\n' }), s)).toEqual({ info: 'scratch/', global: '' })
  expect(await readRules(make({ exitCode: 0, stdout: '/nowhere\n' }, () => true), s)).toBeUndefined()
  expect(await readRules(make({ exitCode: 128, stdout: '' }), s)).toBeUndefined()
})

test("a file the repository's own exclude list covered when the point was made stays, though the line is gone since", { timeoutMs: 30_000 }, async ($, on) => {
  const w = new World()
  w.track('app.js', 'one\n')
  w.write(`${ROOT}/.git/info/exclude`, '# my own files\nscratch/\n')
  w.ignored = [/^scratch\//]
  w.write(`${ROOT}/scratch/notes.md`, 'never committed, never shown to Claude\n')
  const clock = w.engine(on)
  await begin($, clock)
  await prompt($, w, clock, 'Tidy up', () => {
    w.write(`${ROOT}/.git/info/exclude`, '# my own files\n')
    w.ignored = []
    w.write(`${ROOT}/app.js`, 'two\n')
    w.write(`${ROOT}/made.js`, 'made by the turn\n')
  })
  const ui = await list($)
  const listed = await texts(ui)
  // made.js goes. scratch/notes.md looks made since too, but the list of that moment covered it.
  expect(listed).toContain('change 1 · remove 1')
  expect(listed).toContain("the snapshot's own ignore rules cover it")
  await ui.press({ key: 'plan-go' })
  expect(w.files()).toEqual({ 'app.js': 'one\n', 'scratch/notes.md': 'never committed, never shown to Claude\n' })
  // The list was laid out in the store and taken away again; the repository's own file is as the person left it.
  expect([...w.fs.keys()].filter(path => path.includes('/cockpit/rules/'))).toEqual([])
  expect(w.read(`${ROOT}/.git/info/exclude`)).toBe('# my own files\n')
  await ui.unmount()
})

// ── a restore cut off ────────────────────────────────────────────────────────

test("a changed file's old copy goes right before the step that writes it, not all of them first", { timeoutMs: 60_000 }, async ($, on) => {
  const w = new World()
  const names = Array.from({ length: 150 }, (_, i) => `f${String(i).padStart(3, '0')}.txt`)
  for (const name of names) w.track(name, 'one\n')
  const clock = w.engine(on)
  await begin($, clock)
  await prompt($, w, clock, 'Edit all', () => {
    for (const name of names) w.write(`${ROOT}/${name}`, 'two\n')
  })
  const ui = await list($)
  w.log.length = 0
  await ui.press({ key: 'plan-go' })
  expect(Object.values(w.files()).every(text => text === 'one\n')).toBe(true)
  // When the first step's files were written, the second step's were still in the folder: a
  // session killed there leaves a hundred files missing at most, and not every one.
  const firstWrite = w.log.indexOf('write f000.txt')
  expect(firstWrite).toBeGreaterThan(-1)
  expect(w.log.indexOf('remove f149.txt')).toBeGreaterThan(firstWrite)
  expect(w.log.indexOf('remove f099.txt')).toBeLessThan(firstWrite)
  // The tree is read once for all the steps.
  expect(w.log.filter(line => line === 'git read-tree')).toHaveLength(1)
  await ui.unmount()
})

// ── permission bits under another umask ──────────────────────────────────────

test("a file comes back with the bits it had, whatever umask git writes under now and whatever it was when the store was made", { timeoutMs: 30_000 }, async ($, on) => {
  const w = new World()
  // The store is made under a private umask: git's own files, and the baseline, are 600.
  w.umask = 0o077
  w.track('private.txt', 'mine alone\n')
  w.track('gone.txt', 'mine too\n')
  w.track('open.txt', 'for everyone\n')
  w.chmod(`${ROOT}/private.txt`, '600')
  w.chmod(`${ROOT}/gone.txt`, '600')
  w.chmod(`${ROOT}/open.txt`, '644')
  const clock = w.engine(on)
  await begin($, clock)
  await prompt($, w, clock, 'Edit', () => {
    w.write(`${ROOT}/private.txt`, 'changed\n')
    w.chmod(`${ROOT}/private.txt`, '600')
    w.remove(`${ROOT}/gone.txt`)
    w.write(`${ROOT}/open.txt`, 'changed\n')
  })
  // The restore runs under the usual umask: git writes every file as 644.
  w.umask = 0o022
  const ui = await list($)
  await ui.press({ key: 'plan-go' })
  expect(w.files()).toEqual({ 'private.txt': 'mine alone\n', 'gone.txt': 'mine too\n', 'open.txt': 'for everyone\n' })
  expect(['private.txt', 'gone.txt', 'open.txt'].map(name => w.perm(`${ROOT}/${name}`))).toEqual(['600', '600', '644'])
  await ui.unmount()
})

test("where the point doesn't know its files' bits, a file that is put back is its owner's alone: never wider than today", { timeoutMs: 30_000 }, async ($, on) => {
  const w = new World()
  w.track('gone.txt', 'was private, for all the point knows\n')
  w.chmod(`${ROOT}/gone.txt`, '600')
  const clock = w.engine(on)
  const run = w.run.bind(w)
  let hasStat = false
  w.run = (argv, stdin) => (!hasStat && argv[0] === 'xargs' ? { exitCode: 127, stdout: '', stderr: 'xargs: stat: No such file or directory', isStdoutTruncated: false, isStderrTruncated: false } : run(argv, stdin))
  await begin($, clock)
  await prompt($, w, clock, 'Remove it', () => w.remove(`${ROOT}/gone.txt`))
  const ui = await list($)
  let asked = 0
  w.onAgentList = () => {
    asked += 1
    if (asked === 2) hasStat = true
  }
  await ui.press({ key: 'plan-go' })
  expect(w.read(`${ROOT}/gone.txt`)).toBe('was private, for all the point knows\n')
  expect(w.perm(`${ROOT}/gone.txt`)).toBe('600')
  await ui.unmount()
})

// ── undoing a restore ────────────────────────────────────────────────────────

test("undoing a restore removes a file the restore itself wrote anew, though the save's ignore rules cover it", { timeoutMs: 30_000 }, async ($, on) => {
  const w = new World()
  w.track('.gitignore', '*.log\n')
  w.track('app.ts', 'one\n')
  w.write(`${ROOT}/gone.json`, '{"kept": "by the point"}\n')
  const clock = w.engine(on)
  await begin($, clock)
  await prompt($, w, clock, 'Ignore json and drop it', () => {
    w.write(`${ROOT}/.gitignore`, '*.log\n*.json\n')
    w.ignored = [/\.log$/, /\.json$/]
    w.remove(`${ROOT}/gone.json`)
  })
  const ui = await list($)
  expect(await texts(ui)).toContain('put back 1 · change 1')
  // The restore brings the old rules back with the file.
  w.onAgentList = () => undefined
  const real = w.run.bind(w)
  w.run = (argv, stdin) => {
    const r = real(argv, stdin)
    if (argv.includes('checkout-index') && w.read(`${ROOT}/.gitignore`) === '*.log\n') w.ignored = [/\.log$/]
    return r
  }
  await ui.press({ key: 'plan-go' })
  expect(w.files()).toEqual({ '.gitignore': '*.log\n', 'app.ts': 'one\n', 'gone.json': '{"kept": "by the point"}\n' })
  // Undo: back to the save made first, whose own rules ignore *.json.
  w.run = (argv, stdin) => {
    const r = real(argv, stdin)
    if (argv.includes('checkout-index') && w.read(`${ROOT}/.gitignore`) === '*.log\n*.json\n') w.ignored = [/\.log$/, /\.json$/]
    return r
  }
  await ui.press({ key: 'note-undo' })
  expect(await texts(ui)).toContain('change 1 · remove 1')
  await ui.press({ key: 'plan-go' })
  expect(w.files()).toEqual({ '.gitignore': '*.log\n*.json\n', 'app.ts': 'one\n' })
  await ui.unmount()
})

test('a file the restore wrote anew that was changed since stays at its undo: only what is still as the restore left it goes', { timeoutMs: 30_000 }, async ($, on) => {
  const w = new World()
  w.track('.gitignore', '*.log\n')
  w.write(`${ROOT}/gone.json`, '{}\n')
  const clock = w.engine(on)
  await begin($, clock)
  await prompt($, w, clock, 'Ignore json and drop it', () => {
    w.write(`${ROOT}/.gitignore`, '*.log\n*.json\n')
    w.ignored = [/\.log$/, /\.json$/]
    w.remove(`${ROOT}/gone.json`)
  })
  const ui = await list($)
  const real = w.run.bind(w)
  w.run = (argv, stdin) => {
    const r = real(argv, stdin)
    if (argv.includes('checkout-index')) w.ignored = w.read(`${ROOT}/.gitignore`) === '*.log\n' ? [/\.log$/] : [/\.log$/, /\.json$/]
    return r
  }
  await ui.press({ key: 'plan-go' })
  expect(w.read(`${ROOT}/gone.json`)).toBe('{}\n')
  // The person works on in the file the restore brought back.
  w.write(`${ROOT}/gone.json`, '{"mine": true}\n')
  await ui.press({ key: 'note-undo' })
  const listed = await texts(ui)
  expect(listed).not.toContain('remove 1')
  expect(listed).toContain("the snapshot's own ignore rules cover it")
  await ui.press({ key: 'plan-go' })
  expect(w.read(`${ROOT}/gone.json`)).toBe('{"mine": true}\n')
  await ui.unmount()
})

test('a file a restore wrote anew is removed by its undo; one the save could not know stays, and so does one changed since', () => {
  const ignoredThen = new Set(['wrote.json', 'unknown.json'])
  const plan = planRestore([change('wrote.json', 'D'), change('unknown.json', 'D')], manifest(), manifest(), new Set(), { ignoredThen, wroteAnew: new Set(['wrote.json']) })
  expect(plan.items).toEqual([{ path: 'wrote.json', does: 'remove' }])
  expect(plan.skipped.map(skip => skip.path)).toEqual(['unknown.json'])
})
