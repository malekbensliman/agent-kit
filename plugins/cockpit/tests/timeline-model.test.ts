import { expect, test } from 'claude-code/testing'

import { ATTRIBUTES, changesBetween, commitInfo, isOid, patchOf, pointRef, refSafe, repoArgv, setRefs, storeArgv, zList } from '../hooks/timeline/git'
import type { Store } from '../hooks/timeline/git'
import { loadJournal } from '../hooks/timeline/journal'
import { standIn } from './kit'
import {
  cells,
  clockText,
  codeSafe,
  countsText,
  deepestFirst,
  diffWindow,
  endingLook,
  endingOf,
  fit,
  fitMiddle,
  foldersOf,
  isSameManifest,
  isSecretName,
  manifestText,
  parseDiffTree,
  parseManifest,
  parsePatch,
  parseStaged,
  planCounts,
  planRestore,
  promptWords,
  shownPath,
  sortOut,
  splitZ,
  storeKey,
  toPrune,
  totals,
  waitWords,
} from '../hooks/timeline/model'
import type { Change, Manifest } from '../hooks/timeline/model'
import { stillDiffer } from '../hooks/timeline/restore'

const STORE = { dir: '/state/cockpit/repo-x', root: '/work/repo', index: '/state/cockpit/repo-x/cockpit/index/s1-w', flags: [] as string[] }

// ── what a snapshot may hold ──

test('names that hold secrets are never kept: .env and its kin, keys, credentials', () => {
  for (const name of ['.env', 'app/.env', '.env.local', '.env.production', 'config/.ENV.staging', '.envrc', '.netrc', '.npmrc', '.pypirc', '.git-credentials', 'credentials.json', 'service-account-prod.json', 'client_secret_123.json', 'x-firebase-adminsdk-abc.json', 'id_ed25519', 'tls/server.key', 'cert.pem', 'store.p12', 'prod.tfstate', 'vars.tfvars', '.dev.vars', 'secrets.yaml']) {
    expect(isSecretName(name)).toBe(true)
  }
  for (const name of ['.env.example', 'src/env.ts', 'environment.md', 'id_ed25519.pub', 'keys.ts', 'README.md', 'credentials-form.tsx']) {
    expect(isSecretName(name)).toBe(false)
  }
})

test("a listing keeps tracked and untracked files, and leaves out secrets, submodules, nested repositories and names that aren't UTF-8", () => {
  const staged = parseStaged(['100644 aa 0\tsrc/a.ts', '160000 bb 0\tvendor/lib', '100644 cc 0\t.env', '100644 dd 1\tboth.txt', '100644 ee 2\tboth.txt', '120000 ff 0\tlink'].map(l => `${l}\0`).join(''))
  expect(staged.get('both.txt')).toBe('100644')
  const listing = sortOut(staged, ['notes.md', 'nested/', 'bad\ufffd.txt', '.env.local', 'src/a.ts'])
  expect(listing.keep).toEqual(['both.txt', 'link', 'notes.md', 'src/a.ts'])
  expect(listing.nested).toEqual(['nested', 'vendor/lib'])
  expect(Object.fromEntries(listing.leftOut)).toEqual({ 'vendor/lib': 'submodule', '.env': 'secret', nested: 'nested', 'bad\ufffd.txt': 'name', '.env.local': 'secret' })
})

test("git's NUL-separated answers keep every name whole: spaces, quotes, newlines, any alphabet", () => {
  const names = ['sp ace.txt', `quo"te'.txt`, 'new\nline.txt', '日本語.txt', '-dash.txt', '*star*.txt']
  expect(splitZ(zList(names))).toEqual(names)
  expect(splitZ('')).toEqual([])
})

test('a manifest says what a snapshot left out, and reads back; one cut short removes nothing', () => {
  const m: Manifest = { v: 1, kind: 'start', leftOut: [['.env', 'secret']], nested: ['nested'] }
  const text = manifestText(m)
  expect(text.startsWith('cockpit snapshot (start)\n\n')).toBe(true)
  expect(parseManifest(`tree abc\nauthor x\n\n${text}`)).toEqual(m)
  expect(parseManifest('tree abc\n\nsomething else')).toBeUndefined()
  expect(isSameManifest(m, { ...m, kind: 'end' })).toBe(true)
  expect(isSameManifest(m, { ...m, nested: [] })).toBe(false)
  const many: Manifest = { ...m, leftOut: Array.from({ length: 20_001 }, (_, i) => [`f${i}`, 'size'] as [string, 'size']) }
  expect(parseManifest(`tree x\n\n${manifestText(many)}`)?.isCut).toBe(true)
})

// ── what changed ──

const RAW = (status: string, path: string, om = '100644', nm = '100644', oo = 'a'.repeat(40), no = 'b'.repeat(40)) => `:${om} ${nm} ${oo} ${no} ${status}\0${path}\0`

test('diff-tree answers become one change per path, with its lines added and removed', () => {
  const out = RAW('M', 'src/a.ts') + RAW('A', 'new\nline.txt', '000000') + RAW('D', ':colon') + '3\t1\tsrc/a.ts\0' + '-\t-\tnew\nline.txt\0' + '0\t2\t:colon\0'
  const changes = parseDiffTree(out)
  expect(changes.map(c => [c.path, c.status, c.added, c.removed, c.isBinary])).toEqual([
    [':colon', 'D', 0, 2, false],
    ['new\nline.txt', 'A', 0, 0, true],
    ['src/a.ts', 'M', 3, 1, false],
  ])
  expect(totals(changes)).toEqual({ files: 3, added: 3, removed: 3 })
  expect(countsText(totals(changes))).toBe('3 files +3 −3')
  expect(countsText({ files: 0, added: 0, removed: 0 })).toBe('no changes')
  expect(countsText(undefined)).toBe('unknown')
})

const change = (path: string, status: Change['status'], over: Partial<Change> = {}): Change => ({ path, status, oldMode: '100644', newMode: '100644', oldOid: 'o', newOid: 'n', added: 0, removed: 0, isBinary: false, ...over })
const EMPTY: Manifest = { v: 1, kind: 'probe', leftOut: [], nested: [] }

test('a restore puts back, changes and removes only files both snapshots account for', () => {
  const now: Manifest = { ...EMPTY, leftOut: [['big.bin', 'size'], ['data', 'size']], nested: ['vendor'] }
  const target: Manifest = { ...EMPTY, kind: 'start', leftOut: [['.env', 'secret']] }
  const plan = planRestore(
    [change('gone.txt', 'A'), change('edited.ts', 'M'), change('made-later.txt', 'D'), change('.env', 'D'), change('big.bin', 'A'), change('ignored.log', 'A'), change('vendor/x', 'M'), change('data/inside.txt', 'A'), change('link', 'T')],
    now,
    target,
    new Set(['ignored.log']),
  )
  expect(plan.items).toEqual([
    { path: 'gone.txt', does: 'put back' },
    { path: 'edited.ts', does: 'change' },
    { path: 'made-later.txt', does: 'remove' },
    { path: 'link', does: 'change' },
  ])
  expect(plan.skipped.map(s => s.path)).toEqual(['.env', 'big.bin', 'ignored.log', 'vendor/x', 'data/inside.txt'])
  expect(plan.skipped[0]?.why).toBe('the snapshot left it out (looks like a secret), so it stays')
  expect(plan.skipped[4]?.why).toBe('data is in the way, and no snapshot holds it')
  expect(planCounts(plan.items)).toEqual({ putBack: 1, change: 2, remove: 1 })
  // A snapshot whose list of what it left out was cut removes nothing.
  expect(planRestore([change('x', 'D')], EMPTY, { ...target, isCut: true }).items).toEqual([])
})

test('removals go deepest first, so a folder empties before it goes', () => {
  expect(deepestFirst(['a', 'a/b/c', 'a/b', 'z'])).toEqual(['a/b/c', 'a/b', 'z', 'a'])
  expect(foldersOf('a/b/c.txt')).toEqual(['a', 'a/b'])
  expect(foldersOf('top.txt')).toEqual([])
})

test('after a restore, the same file under another case is no difference where the file system ignores case', () => {
  const changes = [change('README.md', 'D', { oldOid: 'x' }), change('Readme.md', 'A', { newOid: 'x' }), change('other.txt', 'M')]
  expect([...stillDiffer(changes, true)]).toEqual(['other.txt'])
  expect([...stillDiffer(changes, false)].sort()).toEqual(['README.md', 'Readme.md', 'other.txt'])
})

// ── git, run as on a machine with no configuration ──

test('every git command drops the variables that could point it elsewhere, and the store runs with nothing configured', () => {
  const repo = repoArgv('/work/repo', ['ls-files', '-z', '-s'])
  expect(repo.slice(0, 1)).toEqual(['env'])
  expect(repo).toContain('GIT_DIR')
  expect(repo.indexOf('GIT_OPTIONAL_LOCKS=0')).toBeLessThan(repo.indexOf('git'))
  expect(repo.slice(repo.indexOf('git'))).toEqual(['git', '-C', '/work/repo', '-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false', '--literal-pathspecs', 'ls-files', '-z', '-s'])
  const store = storeArgv(STORE, ['write-tree'])
  for (const v of ['GIT_DIR=/state/cockpit/repo-x', 'GIT_WORK_TREE=/work/repo', `GIT_INDEX_FILE=${STORE.index}`, 'GIT_CONFIG_GLOBAL=/dev/null', 'GIT_CONFIG_NOSYSTEM=1']) expect(store).toContain(v)
  for (const c of ['core.hooksPath=/dev/null', 'core.fsmonitor=false', 'core.autocrlf=false', 'commit.gpgSign=false', 'gc.auto=0', 'core.symlinks=true', 'core.fileMode=true']) expect(store).toContain(c)
  expect(store.slice(store.indexOf('git'), store.indexOf('git') + 3)).toEqual(['git', '-C', '/work/repo'])
  expect(store.at(-1)).toBe('write-tree')
  expect(store.at(-2)).toBe('--literal-pathspecs')
  expect(storeArgv(STORE, ['read-tree', 'x'], '/tmp-index')).toContain('GIT_INDEX_FILE=/tmp-index')
  // Bytes in, bytes out: no line-ending change, filter, keyword or re-encoding.
  expect(ATTRIBUTES).toBe('* -text -eol -crlf -filter -ident -working-tree-encoding\n')
})

test('store names: one per repository, and refs only under the cockpit name', () => {
  expect(storeKey('/work/my repo/.git')).toMatch(/^myrepo-[0-9a-z]+$/)
  expect(storeKey('/a/repo/.git')).not.toBe(storeKey('/b/repo/.git'))
  // A bare repository's git data is its own folder.
  expect(storeKey('/srv/project.git')).toMatch(/^project-/)
  expect(refSafe('b2c7…/x y')).toBe('b2c7__x_y')
  expect(pointRef({ sid: 's1' }, 'p1', 'start')).toBe('refs/cockpit/s1/p1-start')
})

// ── words ──

test("a prompt's words are kept with credentials covered and control characters gone", () => {
  const token = 'ghp' + '_' + 'x7Q'.repeat(12)
  // The escape goes: its sign alone, or the whole sequence where plain() knows sequences.
  expect(promptWords(`use ${token} to push\x1b[2J`)).toMatch(/^use … to push( \[2J)?$/)
  expect(promptWords('x'.repeat(300)).length).toBe(160)
})

test("what the engine writes in a person's place is said in words, not shown as markup", () => {
  const told = 'Background command "Run the tests" completed (exit code 0)'
  expect(promptWords(`<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>\n<summary>${told}</summary>\n</task-notification>`)).toBe(told)
  expect(promptWords('<task-notification>\n<task-id>b1</task-id>\n</task-notification>')).toBe('a background task reported')
  expect(promptWords('<agent-message from="a1">All routes mapped.</agent-message>')).toBe('a subagent reported back')
  expect(promptWords('<cross-session-message from="other">hello</cross-session-message>')).toBe('another session wrote')
  // Markup of the person's own stays as they typed it.
  for (const own of ['<div class="x"> is never closed', 'why does <summary>x</summary> fold?', '<task-notifications> is a list']) expect(promptWords(own)).toBe(own)
})

test('how a turn ended, in a glyph state and a word', () => {
  expect(endingOf('answer')).toBe('answered')
  expect(endingOf('aborted')).toBe('stopped')
  expect(endingOf('refusal')).toBe('refused')
  expect(endingOf('error')).toBe('failed')
  expect(endingLook('answered')).toEqual({ state: 'done', word: 'answered' })
  expect(endingLook('stopped').state).toBe('waiting')
  expect(endingLook('failed').state).toBe('error')
  expect(endingLook('running').state).toBe('running')
  expect(endingLook(undefined).word).toBe('unknown')
})

test('what a restore waits for, said plainly', () => {
  expect(waitWords({ isWorking: false, agents: 0, shells: [] })).toBe('')
  expect(waitWords({ isWorking: true, agents: 2, shells: ['npm run dev'] })).toBe("Claude's turn · 2 subagents · 1 background command (npm run dev)")
  expect(waitWords({ isWorking: false, agents: 1, shells: [] })).toBe('1 subagent')
})

test('times are local: today as hours and minutes, another day with its date', () => {
  const now = new Date(2026, 11, 24, 15, 0).getTime()
  expect(clockText(new Date(2026, 11, 24, 9, 5).getTime(), now)).toBe('09:05')
  expect(clockText(new Date(2026, 11, 23, 23, 59).getTime(), now)).toBe('Dec 23 23:59')
})

test('points past keeping: older than the limit or past the most, never the newest', () => {
  const day = 86_400_000
  const points = [0, 1, 2, 3].map(i => ({ id: `p${i}`, at: 10 * day - i * day }))
  expect(toPrune(points, 10 * day, 2.5 * day, 10)).toEqual(['p3'])
  expect(toPrune(points, 10 * day, 100 * day, 2)).toEqual(['p2', 'p3'])
  expect(toPrune([{ id: 'only', at: 0 }], 100 * day, day, 1)).toEqual([])
})

// ── drawing text ──

test('text is cut to the cells it takes: wide characters count twice, and a cut ends in an ellipsis', () => {
  expect(cells('abc')).toBe(3)
  expect(cells('日本語')).toBe(6)
  expect(cells('😀x')).toBe(3)
  expect(fit('hello world', 8)).toBe('hello w…')
  expect(fit('日本語のテキスト', 7)).toBe('日本語…')
  expect(cells(fit('日本語のテキスト', 7))).toBeLessThanOrEqual(7)
  expect(fit('short', 10)).toBe('short')
  const path = 'packages/very/long/folder/names/component-file.tsx'
  const cut = fitMiddle(path, 30)
  expect(cells(cut)).toBe(30)
  expect(cut.endsWith('component-file.tsx')).toBe(true)
  expect(cut.includes('…')).toBe(true)
  const shown = shownPath('new\nline\tx\x1b[31m.txt')
  // What is left of the terminal's code depends on which plain() is merged: nothing, a blank, or its printable end. Never the escape itself.
  expect(shown).toMatch(/^new↵line→x( \[31m| )?\.txt$/)
  expect(shown).not.toContain('\x1b')
})

test('signs shown as pictures take two cells, a sign with U+FE0F too, and a cut never parts a sign from what follows it', () => {
  // Widths as a terminal draws them, written out here, not worked out by the code under test.
  const two = ['✅', '❌', '✨', '⚡', '⭐', '⏳', '🟢', '😀', '日', 'Ａ', '❤\ufe0f', '☀\ufe0f', '1\ufe0f\u20e3']
  expect(two.map(sign => [sign, cells(sign)])).toEqual(two.map(sign => [sign, 2]))
  // The tab's own marks are one cell each.
  const one = ['✓', '✕', '◆', '◐', '◓', '◑', '◒', '○', '●', '▸', '▾', '·', '…', '−', '↑', '↓', '→', '↵', '–', 'e\u0301']
  expect(one.map(sign => [sign, cells(sign)])).toEqual(one.map(sign => [sign, 1]))
  expect(fit('ok ❤\ufe0f then', 4)).toBe('ok …')
  expect(fit('ok ❤\ufe0f then', 6)).toBe('ok ❤\ufe0f…')
  expect(fit('done ✅ now', 7)).toBe('done …')
  expect(fitMiddle('src/✅✅✅✅/done.ts', 12)).toBe('src/…done.ts')
})

test('diffs drawn as code: credentials covered, control characters shown, the file header dropped', () => {
  const token = 'sk-ant-' + 'a'.repeat(30)
  const patch = parsePatch(`diff --git "a/x\\ny" b/y\nindex 1..2\n--- a/x\n+++ b/y\n@@ -1,2 +1,2 @@\n-old\x07\n+key ${token}\n ctx\r\n`)
  expect(patch.lines).toEqual(['@@ -1,2 +1,2 @@', '-old·', '+key …', ' ctx'])
  expect(parsePatch('Binary files a/x and b/x differ\n').isBinary).toBe(true)
  expect(codeSafe('a\u202eb\tc')).toBe('a·b\tc')
  // A cut answer may end inside a line: that line is dropped.
  expect(parsePatch('@@ -1 +1 @@\n-a\n+b\n+hal', true).lines).toEqual(['@@ -1 +1 @@', '-a', '+b'])
})

test('a window of a diff gets hunk headers that fit the lines it shows', () => {
  const lines = ['@@ -10,4 +10,5 @@ fn', ' a', '-b', '+B', '+C', ' d', ' e', '@@ -40,2 +41,2 @@', '-x', '+y', ' z']
  expect(diffWindow(lines, 0, 100)).toBe(['@@ -10,4 +10,5 @@ fn', ' a', '-b', '+B', '+C', ' d', ' e', '@@ -40,2 +41,2 @@', '-x', '+y', ' z'].join('\n'))
  // Starting inside the first hunk, after ' a' and '-b'.
  expect(diffWindow(lines, 3, 4)).toBe(['@@ -12,2 +11,4 @@', '+B', '+C', ' d', ' e'].join('\n'))
  // Ending inside the second hunk.
  expect(diffWindow(lines, 6, 3)).toBe(['@@ -13,1 +14,1 @@', ' e', '@@ -40,1 +40,0 @@', '-x'].join('\n'))
  // A new file's side with no lines starts at 0.
  expect(diffWindow(['@@ -0,0 +1,2 @@', '+a', '+b'], 1, 1)).toBe(['@@ -0,0 +1,1 @@', '+a'].join('\n'))
})

test('an id read back from disk reaches git only if it is spelled as git spells one', async () => {
  expect(isOid('a'.repeat(40))).toBe(true)
  expect(isOid('a'.repeat(64))).toBe(true)
  expect(isOid('--output=/tmp/x')).toBe(false)
  expect(isOid('A'.repeat(40))).toBe(false)
  expect(isOid(undefined)).toBe(false)
  const runs: string[][] = []
  const $ = standIn({ process: { run: async (argv: string[]) => (runs.push(argv), { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false }) } })
  const s: Store = { ...STORE, common: '/work/repo/.git', sid: 's1' }
  expect(await commitInfo($, s, '--output=/tmp/x')).toBeUndefined()
  expect((await changesBetween($, s, '--output=/tmp/x', 'b'.repeat(40))).isOk).toBe(false)
  expect((await patchOf($, s, 'a'.repeat(40), '-p', 'x')).isOk).toBe(false)
  expect((await setRefs($, s, [['refs/cockpit/s1/p1-start', 'x\ndelete refs/heads/main']])).isOk).toBe(false)
  expect((await setRefs($, s, [['refs/heads/main', 'a'.repeat(40)]])).isOk).toBe(false)
  expect(runs).toEqual([])
})

test('a journal with a snapshot id that is not one drops that point', async () => {
  const good = { id: 'p1', kind: 'prompt', at: 1, words: 'ok', start: { at: 1, commit: 'a'.repeat(40) } }
  const bad = { id: 'p2', kind: 'prompt', at: 2, words: 'bad', start: { at: 2, commit: '--output=/tmp/x' } }
  const odd = { id: '../x', kind: 'prompt', at: 3, words: 'bad id', start: { at: 3 } }
  const text = JSON.stringify({ v: 1, sid: 's1', root: '/work/repo', points: [good, bad, odd], baseline: '-x' })
  const $ = standIn({ fs: { read: async () => text } })
  const journal = await loadJournal($, '/store', 's1')
  expect(journal?.points.map(p => p.id)).toEqual(['p1'])
  expect(journal?.baseline).toBeUndefined()
})
