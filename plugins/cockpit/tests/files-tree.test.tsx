// The Files tab's tree and what it says: git's answers read whole and in even
// time, what a conversation leaves behind at `/clear`, ages that stay true,
// what a command did and did not change, and widths counted in real cells.
// Each test here failed before the rule it names was kept.
import { expect, mock, test } from 'claude-code/testing'
import type { Engine, TestBody } from 'claude-code/testing'

import type { FilesGit, FilesListing, FilesStatus } from '../types'
import { listFolder } from '../hooks/files/listing'
import type { Row, RowLook } from '../hooks/files/model'
import {
  STATUS_KEEP,
  ago,
  buildTree,
  changedBetween,
  compareNames,
  countStatus,
  countWords,
  cutMiddle,
  entryIn,
  fade,
  firstInOrder,
  gitFor,
  gitLook,
  headCells,
  indentText,
  isUpstreamGone,
  nextAgeChange,
  parseStatus,
  rollup,
  rowSegments,
  whyInWords,
} from '../hooks/files/model'
import { SURFACES, ran, sidebar, standIn, tab, turnedTo } from './kit'

type On = Parameters<TestBody>[1]
type Surface = (typeof SURFACES)[number]

const NUL = '\0'
const oid = (c: string) => c.repeat(40)
const one = (xy: string, path: string) => `1 ${xy} N... 100644 100644 100644 ${oid('a')} ${oid('b')} ${path}`
const two = (xy: string, path: string, from: string) => `2 ${xy} N... 100644 100644 100644 ${oid('a')} ${oid('b')} R100 ${path}${NUL}${from}`
const HEAD = [`# branch.oid ${oid('c')}`, '# branch.head main']
const statusText = (records: string[], head = HEAD) => [...head, ...records].join(NUL) + NUL

const listing = (names: (string | [string, 'dir' | 'file' | 'link'])[], over: Partial<FilesListing> = {}): FilesListing => ({
  at: 1,
  more: 0,
  entries: names.map(n => (typeof n === 'string' ? { name: n, kind: 'file' as const, size: 1, mtimeMs: 1 } : { name: n[0], kind: n[1], size: 1, mtimeMs: 1 })),
  ...over,
})
const repo = (files: Record<string, FilesGit>, over: Partial<FilesStatus> = {}): FilesStatus => ({ at: 1, kind: 'repo', branch: 'main', commit: 'ccccccc', files, dropped: 0, ...over })
const treeOf = (listings: Record<string, FilesListing>, status: FilesStatus | null, over: Partial<Parameters<typeof buildTree>[0]> = {}) =>
  buildTree({ listings, status, folds: { hand: {}, auto: [] }, home: '', activity: [], isTouchedOnly: false, isCaseless: false, reading: [], now: 2, ...over })
const LOOK_AT = (width: number, over: Partial<RowLook> = {}): RowLook => ({ width, icons: 'unicode', now: 1_000_000, spinner: '◐', isChosen: false, ...over })
const textOf = (row: Row, look: RowLook) =>
  rowSegments(row, look)
    .map(s => s.text)
    .join('')

/**
 * How many times longer the work takes for four times as much, the best of each size over up
 * to ten rounds. Even growth gives about four and growth by the square sixteen. Another program
 * can only make a run slower, so the rounds stop at the first that comes out even, and a
 * measure by the clock alone never fails for a busy machine.
 */
function growth(work: (size: number) => void, size: number): number {
  const best = { short: Infinity, long: Infinity }
  const timed = (n: number) => {
    const t = performance.now()
    work(n)
    return performance.now() - t
  }
  // A short run of well under a millisecond is all noise: it counts as one at least.
  const ratio = () => best.long / Math.max(best.short, 1)
  for (let round = 0; round < 10; round++) {
    best.short = Math.min(best.short, timed(size))
    best.long = Math.min(best.long, timed(size * 4))
    if (ratio() < 10) break
  }
  return ratio()
}

// ── git's answer ──

test("reading git's answer takes even time, not time by the square of the files", { timeoutMs: 60_000 }, () => {
  // Counting every key again for each path, as it once did, 4,000 files took 0.3 s and 16,000 took 4 s.
  const read = (n: number) => {
    const text = Array.from({ length: n }, (_, i) => `? src/some/folder/file-${i}.ts`).join(NUL) + NUL
    expect(Object.keys(parseStatus(text, 100_000).files)).toHaveLength(n)
  }
  expect(growth(read, 5_000)).toBeLessThan(10)
})

test('a file called __proto__ or constructor keeps its status, and no name finds what every object carries', () => {
  const parsed = parseStatus(statusText(['? __proto__', '? constructor', one('.M', 'toString'), '? ok.txt']))
  expect(Object.keys(parsed.files).sort()).toEqual(['__proto__', 'constructor', 'ok.txt', 'toString'])
  expect(countStatus(parsed.files).untracked).toBe(3)
  // The map as state hands it back: an ordinary object again.
  const files = { ...parsed.files }
  expect(entryIn(files, 'hasOwnProperty')).toBeUndefined()
  expect(entryIn(files, '__proto__')).toEqual({ xy: '??' })
  expect(changedBetween({}, { valueOf: { xy: '.M' } })).toEqual(['valueOf'])
  const tree = treeOf({ '': listing(['__proto__', 'constructor', 'toString', 'valueOf', 'ok.txt']) }, repo(files))
  const said = Object.fromEntries(tree.rows.map(r => [r.path, r.git?.xy]))
  expect(said).toMatchObject({ __proto__: '??', constructor: '??', toString: '.M', 'ok.txt': '??' })
  expect(said.valueOf).toBeUndefined()
  // A folder of such a name is no more open than any other.
  const folders = treeOf({ '': listing([['constructor', 'dir']]) }, repo({}))
  expect(folders.rows).toHaveLength(1)
  expect(folders.rows[0]).toMatchObject({ path: 'constructor', isOpen: false })
})

test('git rm --cached: one path, named deleted and untracked, is one entry that says both and counts as both', () => {
  for (const records of [
    [one('D.', 'a.txt'), '? a.txt', '? d/'],
    ['? a.txt', one('D.', 'a.txt'), '? d/'],
  ]) {
    const { files } = parseStatus(statusText(records))
    expect(Object.keys(files).sort()).toEqual(['a.txt', 'd/'])
    expect(files['a.txt']).toEqual({ xy: 'D.', isUntracked: true })
    const look = gitLook(files['a.txt']!)
    expect(look.word).toBe('deleted, staged · untracked on disk')
    expect(look.x.text + look.y.text).toBe('D?')
    expect(countStatus(files)).toMatchObject({ staged: 1, untracked: 2, changed: 2 })
  }
  // One row, with both words on it.
  const tree = treeOf({ '': listing(['a.txt']) }, repo({ 'a.txt': { xy: 'D.', isUntracked: true } }))
  expect(tree.rows.map(r => r.key)).toEqual(['row:a.txt'])
  expect(textOf(tree.rows[0]!, LOOK_AT(80))).toMatch(/D\? deleted, staged · untracked on disk$/)
})

test('a rename or a copy in the worktree says so, and from where', () => {
  const { files } = parseStatus(statusText([two('.R', 'b.txt', 'a.txt'), two('.C', 'copy.txt', 'orig.txt'), two('RM', 'd.txt', 'c.txt')]))
  expect(gitLook(files['b.txt']!, files['b.txt']!.from).word).toBe('renamed from a.txt')
  expect(gitLook(files['copy.txt']!, files['copy.txt']!.from).word).toBe('copied from orig.txt')
  expect(gitLook(files['d.txt']!, 'c.txt').word).toBe('renamed from c.txt, then modified')
  // The word that says nothing is kept for what git gives no letter the tab knows.
  expect(gitLook({ xy: '.X' }).word).toBe('changed')
  const tree = treeOf({ '': listing(['b.txt']) }, repo(files))
  expect(textOf(tree.rows.find(r => r.path === 'b.txt')!, LOOK_AT(80))).toMatch(/·R renamed from a\.txt$/)
})

test('"upstream gone" only where a commit is: before the first one git gives no counts either', () => {
  const gone = parseStatus(statusText([], [`# branch.oid ${oid('c')}`, '# branch.head main', '# branch.upstream origin/main']))
  const empty = parseStatus(statusText([one('A.', 'first.txt')], ['# branch.oid (initial)', '# branch.head main', '# branch.upstream origin/main']))
  const tracked = parseStatus(statusText([], [`# branch.oid ${oid('c')}`, '# branch.head main', '# branch.upstream origin/main', '# branch.ab +0 -0']))
  expect([isUpstreamGone(gone), isUpstreamGone(empty), isUpstreamGone(tracked), isUpstreamGone(parseStatus(statusText([])))]).toEqual([true, false, false, false])
})

test('the narrow count line counts files, each once, and what was not kept with them', () => {
  const { files } = parseStatus(statusText([one('MM', 'a.ts'), one('MD', 'b.ts'), one('AM', 'c.ts'), 'u UU N... 100644 100644 100644 100644 ' + `${oid('a')} ${oid('b')} ${oid('c')} d.ts`]))
  const n = countStatus(files)
  expect(n).toMatchObject({ conflicts: 1, staged: 3, modified: 2, deleted: 1, changed: 3 })
  expect(countWords(n, 'tiny').map(w => w.text)).toEqual(['1 conflict', '3 more changed'])
  expect(countWords(n, 'tiny', 2_000).map(w => w.text)).toEqual(['1 conflict', '2,003 more changed'])
})

test('past what is kept a conflict is still kept, and a folder says its count is the least it holds', () => {
  const records = [...Array.from({ length: 30 }, (_, i) => `? src/f${i}.ts`), `u UU N... 100644 100644 100644 100644 ${oid('a')} ${oid('b')} ${oid('c')} src/late.ts`]
  const parsed = parseStatus(statusText(records), 10)
  expect(parsed.dropped).toBe(20)
  expect(parsed.files['src/late.ts']?.xy).toBe('UU')
  expect(STATUS_KEEP).toBe(20_000)
  const tree = treeOf({ '': listing([['src', 'dir']]) }, repo(parsed.files, { dropped: parsed.dropped }))
  expect(textOf(tree.rows[0]!, LOOK_AT(60))).toMatch(/!1 ● 11\+ changed$/)
  expect(textOf(treeOf({ '': listing([['src', 'dir']]) }, repo(parsed.files)).rows[0]!, LOOK_AT(60))).toMatch(/!1 ● 11 changed$/)
})

// ── the tree ──

test('a deleted folder shows the files git names under it, each as deleted, in place of "it is gone"', () => {
  const files = parseStatus(statusText([one('.D', 'old/a.txt'), one('.D', 'old/sub/c.txt'), one('.M', 'locked/x.txt')])).files
  const gone: FilesListing = { at: 1, entries: [], more: 0, why: 'it is gone' }
  const listings = { '': listing([['locked', 'dir']]), old: gone, 'old/sub': gone, locked: { at: 1, entries: [], more: 0, why: 'permission denied' } }
  const tree = treeOf(listings, repo(files), { folds: { hand: { old: true, 'old/sub': true, locked: true }, auto: [] } })
  expect(tree.rows.map(r => `${r.kind} ${r.path}${r.note ? `: ${r.note}` : ''}`)).toEqual([
    'dir locked',
    // Any other failure is still said, above what git knows of the folder.
    "note locked: can't read: permission denied",
    'file locked/x.txt',
    'dir old',
    'dir old/sub',
    'gone old/sub/c.txt',
    'gone old/a.txt',
  ])
  expect(new Set(tree.rows.map(r => r.key)).size).toBe(tree.rows.length)
  // With nothing known under it, a folder that is gone says so.
  const bare = treeOf({ '': listing([['x', 'dir']]), x: gone }, repo({}), { folds: { hand: { x: true }, auto: [] } })
  expect(bare.rows[1]).toMatchObject({ kind: 'note', note: "can't read: it is gone", isError: true })
})

test('what stands inside an untracked folder is untracked, but what git ignores', () => {
  const listings = {
    '': listing([['newdir', 'dir'], 'kept.txt']),
    newdir: { ...listing([['deep', 'dir'], 'a.txt', 'debug.log']), entries: listing([['deep', 'dir'], 'a.txt', 'debug.log']).entries.map(e => (e.name === 'debug.log' ? { ...e, isIgnored: true } : e)) },
    'newdir/deep': listing(['b.txt']),
  }
  const status = repo({ 'newdir/': { xy: '??' } })
  const tree = treeOf(listings, status, { folds: { hand: { newdir: true, 'newdir/deep': true }, auto: [] } })
  const xy = Object.fromEntries(tree.rows.map(r => [r.path, r.git?.xy]))
  expect(xy).toEqual({ newdir: '??', 'newdir/deep': '??', 'newdir/deep/b.txt': '??', 'newdir/a.txt': '??', 'newdir/debug.log': undefined, 'kept.txt': undefined })
  // The same for a file whose row is folded away: the preview's header asks by path.
  expect(gitFor(status.files, false, 'newdir/deep/b.txt')).toEqual({ xy: '??' })
  expect(gitFor(status.files, false, 'kept.txt')).toBeUndefined()
})

test('touched only builds its tree in even time, however many files of one folder changed', { timeoutMs: 60_000 }, () => {
  // Changed files in one listed folder, 3,000 and then 12,000. Looking each up by reading the
  // whole listing took the square: sixteen times as long for four times as many.
  const build = (n: number) => {
    const names = Array.from({ length: n }, (_, i) => `f${i}.ts`)
    const files: Record<string, FilesGit> = {}
    for (const name of names) files[`d/${name}`] = { xy: '.M' }
    const tree = treeOf({ '': listing([['d', 'dir']]), d: listing(names) }, repo(files), { isTouchedOnly: true })
    expect(tree.rows).toHaveLength(n + 1)
    expect(tree.hidden).toBe(0)
  }
  expect(growth(build, 3_000)).toBeLessThan(10)
})

test('what a listing could not find out is said on rows of its own: the ignore rules, and lookups past a limit', () => {
  const tree = treeOf({ '': listing(['a.txt'], { ignoreWhy: 'git exited with 128', skipped: ['links past the first 200: 50 not looked up'], more: 7 }) }, repo({}))
  expect(tree.rows.map(r => `${r.kind}: ${r.note ?? r.path}`)).toEqual(['file: a.txt', 'more: 7 more not listed', 'note: ignored files not marked: git exited with 128', 'note: links past the first 200: 50 not looked up'])
  expect(new Set(tree.rows.map(r => r.key)).size).toBe(4)
})

test('the worst kind of change inside a folder is said in a word or a letter, never by the color alone', () => {
  const roll = (files: Record<string, FilesGit>) => ({ key: 'row:src', path: 'src', depth: 0, kind: 'dir' as const, label: 'src', isOpen: false, roll: rollup(files, false).get('src') })
  const mixed = roll({ 'src/a': { xy: '.D' }, 'src/b': { xy: '.M' }, 'src/c': { xy: '??' } })
  expect(textOf(mixed, LOOK_AT(60))).toMatch(/● 3 changed, 1 deleted$/)
  // Short of room, a letter: the row keeps its name whole and says less.
  expect(textOf({ ...mixed, label: 'a-folder-with-a-long-name' }, LOOK_AT(34))).toMatch(/●3 ?D$/)
  expect(textOf(roll({ 'src/a': { xy: '.M' }, 'src/b': { xy: '.M' } }), LOOK_AT(60))).toMatch(/● 2 modified$/)
  expect(textOf(roll({ 'src/a': { xy: '.M' }, 'src/b': { xy: '??' } }), LOOK_AT(60))).toMatch(/● 2 changed, 1 modified$/)
  expect(textOf(roll({ 'src/a': { xy: '??' }, 'src/b': { xy: 'A.' } }), LOOK_AT(60))).toMatch(/● 2 changed$/)
})

test('past the indent a row may take, a level says its number, so deeper rows do not read as siblings', () => {
  expect([3, 9].map(d => indentText(d, 28))).toEqual(['   ', '         '])
  expect([10, 12, 20].map(d => indentText(d, 28))).toEqual(['       10', '       12', '       20'])
  expect(indentText(4, 60)).toBe(' '.repeat(8))
  const row: Row = { key: 'row:x', path: 'x', depth: 14, kind: 'file', label: 'deep.ts' }
  expect(textOf(row, LOOK_AT(28))).toMatch(/^ {7}14 {2}◇ deep\.ts/)
})

test('a large folder is put in order only as far as it is kept, in the order a whole sort gives', () => {
  const byTree = (a: { name: string; kind: string }, b: { name: string; kind: string }) => Number(b.kind === 'dir') - Number(a.kind === 'dir') || compareNames(a.name, b.name)
  const all = Array.from({ length: 2_000 }, (_, i) => ({ name: `Img-${(i * 7919) % 2_000}-shot ${i % 13}.png`, kind: i % 50 ? 'file' : 'dir' }))
  const whole = [...all].sort(byTree)
  // Far more than are kept, with the folders alone short of filling it, and filling it; and a folder kept nearly whole.
  expect(firstInOrder(all, 200)).toEqual(whole.slice(0, 200))
  expect(firstInOrder(all, 40)).toEqual(whole.slice(0, 40))
  expect(firstInOrder(all, 1_500)).toEqual(whole.slice(0, 1_500))
  // Names whose order only their numbers tell, far more of them than are kept.
  const many = Array.from({ length: 8_000 }, (_, i) => ({ name: `f-${(i * 7919) % 8_000}.bin`, kind: 'file' }))
  expect(firstInOrder(many, 200).map(e => e.name)).toEqual(Array.from({ length: 200 }, (_, i) => `f-${i}.bin`))
})

test("why the disk refused is said in a person's words, without the engine's own prefix", () => {
  expect(whyInWords('cockpit: $.fs.list: EACCES: permission denied, scandir /work/repo/locked')).toBe('permission denied')
  expect(whyInWords('list /a failed: ENOTDIR')).toBe('it is not a folder')
  expect(whyInWords('cockpit: $.fs.list: the disk is on fire')).toBe('the disk is on fire')
})

// ── ages ──

test('an age says nothing finer than a minute, and the next time one changes is known', () => {
  expect([ago(0), ago(49_000), ago(59_999), ago(60_000), ago(3_599_999), ago(3_600_000)]).toEqual(['now', 'now', 'now', '1m', '59m', '1h'])
  // Ten seconds and a minute and a half old: the first turns a minute old in fifty seconds, the second two in thirty.
  expect(nextAgeChange([90_000, 10_000], 100_000)).toBe(30_000)
  expect(nextAgeChange([0], 3_600_000 + 5_000)).toBe(3_595_000)
  expect(nextAgeChange([], 5)).toBeUndefined()
})

test("Claude's work fades as it ages: its color, then plain, then dim", () => {
  const a = { path: 'a', kind: 'edit' as const, by: 'Claude', at: 0, running: [] }
  expect([fade(a, 30_000), fade(a, 300_000), fade(a, 1_200_000)]).toEqual([
    { color: 'claude', isDim: false },
    { color: 'text', isDim: false },
    { color: 'inactive', isDim: true },
  ])
  expect(fade({ ...a, running: ['x'] }, 1_200_000)).toEqual({ color: 'claude', isDim: false })
  const seg = (now: number) => rowSegments({ key: 'row:a', path: 'a', depth: 0, kind: 'file', label: 'a.ts', activity: a }, LOOK_AT(60, { now })).find(s => s.text.startsWith('edited'))
  expect(seg(30_000)).toMatchObject({ text: 'edited just now', color: 'claude' })
  expect(seg(1_200_000)).toMatchObject({ text: 'edited 20m', color: 'inactive', isDim: true })
})

test('an ignored row is dim, and says so in words', () => {
  const segs = rowSegments({ key: 'row:d', path: 'dist', depth: 0, kind: 'dir', label: 'dist', isIgnored: true, isOpen: false }, LOOK_AT(60))
  expect(segs.find(s => s.text === 'dist')).toMatchObject({ isDim: true, color: 'inactive' })
  expect(segs.at(-1)).toMatchObject({ text: '!! ignored', isDim: true })
  expect(rowSegments({ key: 'row:s', path: 'src', depth: 0, kind: 'dir', label: 'src', isOpen: false }, LOOK_AT(60)).find(s => s.text === 'src')?.isDim).toBeFalsy()
})

// ── a command's changes ──

test('a file last written before the command began is not put down to it', () => {
  const before = { 'kept.md': { xy: '.M', mtimeMs: 100 } }
  const after = { 'kept.md': { xy: '.M', mtimeMs: 100 }, 'saved-by-hand.md': { xy: '.M', mtimeMs: 500 }, 'built.js': { xy: '??', mtimeMs: 2_050 }, 'removed.md': { xy: '.D' } }
  expect(changedBetween(before, after, 2_000)).toEqual(['built.js', 'removed.md'])
  expect(changedBetween(before, after)).toEqual(['saved-by-hand.md', 'built.js', 'removed.md'])
})

// ── widths, measured by a table of the test's own ──

// Every piece a terminal draws two cells wide in the names below; all else here is one, and marks that join are none.
const TWO_CELLS = new Set(['✅', '❌', '✨', '⚡', '⭐', '⏳', '🟢', '☕', '⌚', '❤️', '✔️', '♻️', '👨‍👩‍👧', '🎉', '👍🏽', '🇫🇷', '1️⃣', '這', '是', '中', '文', '名'])
function cells(text: string): number {
  let n = 0
  for (const { segment } of new Intl.Segmenter('en', { granularity: 'grapheme' }).segment(text)) n += TWO_CELLS.has(segment) ? 2 : 1
  return n
}

test('rows with emoji, signs made pictures and joined families fit their width, by cells counted apart from the code', () => {
  const names = ['done ✅ list.md', 'ideas ✨⚡⭐.md', 'love ❤️ notes.txt', 'status 🟢 ok.txt', 'no ❌ wait ⏳.md', 'ok ✔️ again ♻️.txt', 'family 👨‍👩‍👧 photo.png', 'party 🎉 thumbs 👍🏽 🇫🇷 1️⃣.txt', '這是中文名 ☕ ⌚.md', 'e\u0301te\u0301.txt']
  for (const width of [16, 28, 36, 48, 60, 80, 120]) {
    for (const label of names) {
      for (const git of [undefined, { xy: '.M' }]) {
        const row: Row = { key: 'row:x', path: 'x', depth: 1, kind: 'file', label, git }
        const drawn = textOf(row, LOOK_AT(width))
        expect(`${width}: ${cells(drawn)} ${drawn}`).toBe(`${width}: ${Math.min(cells(drawn), width)} ${drawn}`)
        // With git's letters the row is filled to its width, so the letters stand flush right.
        if (git && width >= 28) expect(cells(drawn)).toBe(width)
      }
    }
  }
  // A cut never lands inside a picture: the heart keeps its U+FE0F, the family its joiners.
  expect(headCells('ab❤️cd', 3)).toBe('ab')
  expect(headCells('ab❤️cd', 4)).toBe('ab❤️')
  expect(headCells('a👨‍👩‍👧b', 2)).toBe('a')
  expect(cutMiddle('✅✅✅✅✅✅✅✅✅✅✅✅✅✅ done.md', 20)).toBe('✅✅✅…✅✅ done.md')
})

// ── a made-up machine, for what is mounted ──
// Every hook here stands for the engine, beneath the cockpit.

type Node = { kind: 'dir'; isDenied?: boolean; mtimeMs?: number } | { kind: 'file'; text?: string; mtimeMs?: number } | { kind: 'link'; to: string }
const ROOT = '/work/repo'
const dir = (): Node => ({ kind: 'dir' })
const file = (text = 'x\n', mtimeMs = 5): Node => ({ kind: 'file', text, mtimeMs })

type World = {
  files: Record<string, Node>
  status?: string
  ignored?: string[]
  isIgnoreBroken?: boolean
  /** Files whose read the disk refuses. */
  unreadable?: string[]
  /** Where the session started, when that is not the repository shown; and what that repository's config sets as filters. */
  base?: string
  filters?: string
  hold?: string[]
  isPanesBroken?: boolean
  isPaneShown?: boolean
  isPaneOpen?: boolean
  agents?: object[]
  ran: string[][]
  listed: string[]
  panesAsked: number
}

function machine(on: On, over: Partial<World> & Pick<World, 'files'>) {
  const w: World = { ran: [], listed: [], panesAsked: 0, ...over }
  let release = () => {}
  const held = new Promise<void>(r => (release = r))
  on('tool.call', async ($, e) => {
    const at = String((e as { file_path?: unknown }).file_path ?? (e as { command?: unknown }).command ?? '')
    if (w.hold?.includes(at)) await held
    return { result: 'ok', text: 'ok' }
  })
  const clock = mock.clock(on, { now: 1_000_000 })
  mock.env(on, { HOME: '/home/me', EDITOR: 'vim' })
  const resolve = (p: string): string | undefined => {
    const n = w.files[p]
    if (!n) return undefined
    return n.kind === 'link' ? (w.files[n.to] ? n.to : undefined) : p
  }
  on('session.start', () => ({ cwd: ROOT }))
  on('session.end', () => ({ sessionId: 's1' }))
  on('session.cwd', () => ({ value: ROOT }))
  on('session.root', () => ({ value: w.base ?? ROOT }))
  on('session.info', () => ({ value: { transcriptPath: '', platform: 'macos', isHosted: false } as never }))
  on('command.register', ($, e) => ({ value: { command: e.name } }))
  on('agent.list', () => ({ value: (w.agents ?? []) as never }))
  on('ui.open', () => ((w.isPaneOpen = true), (w.isPaneShown = true), { value: { isPlaced: true } }))
  on('ui.close', () => ((w.isPaneOpen = false), (w.isPaneShown = false), { value: undefined }) as never)
  on('ui.focus', { plugin: '*' }, () => ({ value: {} }) as never)
  on('ui.panes', () => {
    w.panesAsked += 1
    if (w.isPanesBroken) throw new Error('no panes today')
    return { value: w.isPaneOpen ? [sidebar(Boolean(w.isPaneShown))] : [] }
  })
  turnedTo(on, 'files')
  on('ui.copy', () => ({ value: { isCopied: true } }))
  on('prompt.fill', () => ({ isFilled: true }) as never)
  on('state.get', { plugin: 'engine', key: 'rules' }, () => ({ value: { value: undefined, version: 1 } }) as never)
  on('state.get', { plugin: 'engine', key: 'cellPixels' }, () => ({ value: { value: { width: 8, height: 16 }, version: 1 } }) as never)
  on('tool.check', () => ({ decision: 'allow' }))
  on('turn.start', ($, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }) as never)
  on('fs.list', ($, e) => {
    w.listed.push(e.path)
    const n = w.files[e.path]
    if (!n || n.kind !== 'dir') return { deny: `list ${e.path} failed: ENOTDIR` }
    if (n.isDenied) return { deny: `cockpit: $.fs.list: EACCES: permission denied, scandir '${e.path}'` }
    const head = `${e.path}/`
    const names = Object.keys(w.files).filter(p => p.startsWith(head) && !p.slice(head.length).includes('/'))
    return {
      value: names.map(p => {
        const c = w.files[p]!
        return { name: p.slice(head.length), kind: c.kind === 'link' ? 'other' : c.kind, size: 2, mtimeMs: c.kind === 'file' ? (c.mtimeMs ?? 5) : 0, isLink: c.kind === 'link' }
      }),
    } as never
  })
  on('fs.stat', ($, e) => {
    const own = w.files[e.path]
    if (!own) return { deny: `stat ${e.path} failed: ENOENT` }
    const real = resolve(e.path)
    const n = real ? w.files[real] : undefined
    const kind = !n ? 'other' : n.kind === 'link' ? 'other' : n.kind
    const mtimeMs = n && n.kind !== 'link' ? (n.mtimeMs ?? (n.kind === 'file' ? 5 : 0)) : 0
    return { value: { kind, size: 2, mtimeMs, isLink: own.kind === 'link', version: 1, ...(e.resolve && real ? { realPath: real } : {}) } } as never
  })
  on('fs.read', ($, e) => {
    const n = w.files[e.path]
    if (w.unreadable?.includes(e.path)) return { deny: `read ${e.path} failed: EACCES: permission denied` }
    if (!n || n.kind !== 'file') return { deny: `read ${e.path} failed: ENOENT` }
    if (e.as === 'bytes') return { value: { base64: btoa(n.text ?? '') } }
    return { value: n.text ?? '' }
  })
  on('process.run', ($, e) => {
    const argv = [...e.argv]
    w.ran.push(argv)
    const cmd = argv.join(' ')
    if (cmd === 'git rev-parse --show-toplevel') return w.base && e.init?.cwd === w.base ? ran('', 128, 'fatal: not a git repository') : ran(`${ROOT}\n`)
    if (cmd.endsWith('config --bool core.ignorecase')) return ran('false\n')
    if (argv.includes('--show-scope')) return ran(`local\0core.bare\nfalse\0${w.filters ?? ''}`)
    if (argv.includes('status')) return ran(w.status ?? statusText([]))
    if (argv.includes('check-ignore')) {
      if (w.isIgnoreBroken) return ran('', 128, 'fatal: bad config line 3 in file .git/config')
      const asked = (e.init?.stdin ?? '').split(NUL).filter(Boolean)
      const hit = asked.filter(p => (w.ignored ?? []).some(i => p === i || p.startsWith(`${i}/`)))
      return ran(hit.map(p => p + NUL).join(''), hit.length ? 0 : 1)
    }
    if (argv.includes('diff')) return ran('')
    return ran('', 1, `unexpected: ${cmd}`)
  })
  return { w, clock, release: () => release() }
}

const statusReads = (w: World) => w.ran.filter(a => a.includes('status')).length
const COMMAND = { command: 'cockpit-files', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 160 } } as never

async function start($: Engine, clock: ReturnType<typeof mock.clock>) {
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: ROOT })
  await $.command.run(COMMAND)
  await clock.advance(500)
}

const mount = ($: Engine, surface: Surface, size: { columns?: number; rows?: number; offset?: number } = {}) => {
  const t = tab('cockpit-files', { columns: size.columns ?? 60, rows: size.rows ?? 30 })
  return $.ui.mount({ ...t, props: { ...t.props, scroll: { offset: size.offset ?? 0, bodyRows: size.rows ?? 30 } }, surface })
}
type Ui = Awaited<ReturnType<typeof mount>>
const rowOf = async (ui: Ui, path: string) => (await ui.find({ type: 'Button', key: `row:${path}` }))?.text ?? ''
const texts = async (ui: Ui) => (await ui.findAll({ type: 'Text' })).map(t => t.text)
const endTurn = ($: Engine, turnId: string, agentId?: string) =>
  $.turn.complete({ turnId, reason: 'answer', answer: 'done', durationMs: 10, isAborted: false, ...(agentId ? { agentId } : {}) } as never)

const TREE: Record<string, Node> = {
  [ROOT]: dir(),
  [`${ROOT}/src`]: dir(),
  [`${ROOT}/src/app`]: dir(),
  [`${ROOT}/src/app/route.ts`]: file('export const a = 1\n'),
  [`${ROOT}/src/app/page.tsx`]: file(),
  [`${ROOT}/docs`]: dir(),
  [`${ROOT}/docs/guide.md`]: file('# Guide\n'),
  [`${ROOT}/README.md`]: file('# Repo\n'),
}

// ── /clear ──

for (const reason of ['clear', 'resume'] as const) {
  test(`/${reason} drops what the gone conversation read and edited, keeps the folder as the person left it, and reads again`, { timeoutMs: 60_000 }, async ($, on) => {
    const { w, clock } = machine(on, { files: TREE })
    await start($, clock)
    const ui = await mount($, 'terminal', { columns: 80 })
    await ui.press({ key: 'row:docs' })
    await $.tool.call({ tool: 'Edit', file_path: `${ROOT}/README.md`, old_string: 'a', new_string: 'b' })
    await $.tool.call({ tool: 'Read', file_path: `${ROOT}/src/app/route.ts` })
    await clock.advance(500)
    expect(await rowOf(ui, 'README.md')).toMatch(/edited just now$/)
    expect(await rowOf(ui, 'src/app/route.ts')).toMatch(/read just now$/)
    const reads = statusReads(w)
    await $.session.end({ reason, sessionId: 's1', resume: { id: 's1' } } as never)
    await clock.advance(500)
    // Only the file's own age is left.
    expect(await rowOf(ui, 'README.md')).toMatch(/^ {2}≡ README\.md +16m$/)
    // The folder Claude's work had opened folds again; the one opened by hand stays open.
    expect(await ui.find({ type: 'Button', key: 'row:src/app/route.ts' })).toBeUndefined()
    expect(await rowOf(ui, 'docs/guide.md')).toMatch(/guide\.md/)
    expect(statusReads(w)).toBe(reads + 1)
    await ui.press({ key: 'touched' })
    expect((await ui.findAll({ type: 'Button' })).filter(b => b.key?.startsWith('row:'))).toHaveLength(0)
    expect(await texts(ui)).toContain('Nothing read, edited or changed yet.')
    await ui.unmount()
  })
}

test('the end of a session that is not /clear or /resume drops nothing', { timeoutMs: 60_000 }, async ($, on) => {
  const { clock } = machine(on, { files: TREE })
  await start($, clock)
  const ui = await mount($, 'terminal', { columns: 80 })
  await $.tool.call({ tool: 'Edit', file_path: `${ROOT}/README.md`, old_string: 'a', new_string: 'b' })
  await $.session.end({ reason: 'other', sessionId: 's1', resume: { id: 's1' } } as never)
  await clock.advance(500)
  expect(await rowOf(ui, 'README.md')).toMatch(/edited just now$/)
  await ui.unmount()
})

// ── ages on screen ──

test('an age moves when it turns a minute older, with nobody drawing the tab again, and a tab at rest reads nothing', { timeoutMs: 60_000 }, async ($, on) => {
  const { w, clock } = machine(on, { files: TREE })
  await start($, clock)
  const ui = await mount($, 'terminal', { columns: 80 })
  await clock.advance(20_000)
  await $.tool.call({ tool: 'Read', file_path: `${ROOT}/README.md` })
  await clock.advance(1_000)
  expect(await rowOf(ui, 'README.md')).toMatch(/read just now$/)
  const reads = statusReads(w)
  const listed = w.listed.length
  // Fifty-eight seconds on, the read is not a minute old; two more, and it is.
  await clock.advance(57_000)
  expect(await rowOf(ui, 'README.md')).toMatch(/read just now$/)
  await clock.advance(3_000)
  expect(await rowOf(ui, 'README.md')).toMatch(/read 1m$/)
  await clock.advance(9 * 60_000)
  expect(await rowOf(ui, 'README.md')).toMatch(/read 10m$/)
  expect((await texts(ui)).some(t => /^repo {2}⎇ main +1[01]m ago$/.test(t))).toBe(true)
  // An hour at rest: ages moved, and nothing was read to move them.
  await clock.advance(3_600_000)
  expect(await rowOf(ui, 'README.md')).toMatch(/read 1h$/)
  expect(statusReads(w)).toBe(reads)
  expect(w.listed.length).toBe(listed)
  await ui.unmount()
})

test('a hidden tab starts no timer; shown again from the panel it reads again and its ages move again', { timeoutMs: 60_000 }, async ($, on) => {
  const { w, clock } = machine(on, { files: TREE })
  await start($, clock)
  const ui = await mount($, 'terminal', { columns: 80 })
  await $.tool.call({ tool: 'Read', file_path: `${ROOT}/README.md` })
  await clock.advance(1_000)
  w.isPaneShown = false
  const asked = w.panesAsked
  const reads = statusReads(w)
  await clock.advance(30 * 60_000)
  // Half an hour hidden: one tick found it hidden, and none came after it.
  expect(w.panesAsked - asked).toBeLessThanOrEqual(2)
  expect(statusReads(w)).toBe(reads)
  // Shown again by its own tab in the panel: no event says so, only the drawing.
  w.isPaneShown = true
  await ui.redraw()
  await clock.advance(500)
  expect(statusReads(w)).toBe(reads + 1)
  expect(await rowOf(ui, 'README.md')).toMatch(/read 30m$/)
  await clock.advance(60_000)
  expect(await rowOf(ui, 'README.md')).toMatch(/read 31m$/)
  await clock.advance(5 * 60_000)
  expect(await rowOf(ui, 'README.md')).toMatch(/read 36m$/)
  await ui.unmount()
})

test('work done while the tab was hidden is read when it is drawn again, however soon', { timeoutMs: 60_000 }, async ($, on) => {
  const { w, clock } = machine(on, { files: TREE })
  await start($, clock)
  const ui = await mount($, 'terminal', { columns: 80 })
  w.isPaneShown = false
  await $.tool.call({ tool: 'Write', file_path: `${ROOT}/docs/new.md`, content: 'x' } as never)
  await clock.advance(2_000)
  const reads = statusReads(w)
  w.status = statusText(['? docs/new.md'])
  w.isPaneShown = true
  await ui.redraw()
  await clock.advance(500)
  expect(statusReads(w)).toBe(reads + 1)
  expect((await texts(ui)).some(t => t === '1 untracked')).toBe(true)
  await ui.unmount()
})

// ── whose a change is ──

test("what the person saved between turns is not put down to Claude's next command", { timeoutMs: 60_000 }, async ($, on) => {
  const { w, clock } = machine(on, { files: TREE })
  await start($, clock)
  const ui = await mount($, 'terminal', { columns: 90 })
  await ui.press({ key: 'row:docs' })
  await endTurn($, 't1')
  await clock.advance(60_000)
  // The person saves README.md and removes the guide in their editor, then asks for something.
  w.files = { ...w.files, [`${ROOT}/README.md`]: file('# Mine\n', 1_050_000) }
  delete w.files[`${ROOT}/docs/guide.md`]
  w.status = statusText([one('.M', 'README.md'), one('.D', 'docs/guide.md')])
  await clock.advance(30_000)
  await $.turn.start({ text: 'go', turnId: 't2' } as never)
  await clock.advance(500)
  // The command writes one file of its own.
  w.files = { ...w.files, [`${ROOT}/built.js`]: file('x', 2_000_000) }
  w.status = statusText([one('.M', 'README.md'), one('.D', 'docs/guide.md'), '? built.js'])
  await $.tool.call({ tool: 'Bash', command: 'ls -la' })
  await clock.advance(500)
  expect(await rowOf(ui, 'built.js')).toMatch(/changed by a command just now +\?\? untracked$/)
  expect(await rowOf(ui, 'README.md')).toMatch(/^ {2}≡ README\.md +·M modified$/)
  expect(await rowOf(ui, 'docs/guide.md')).toMatch(/guide\.md +·D deleted$/)
  await ui.unmount()
})

test('with git read long before, a file written before the command began is still not its doing', { timeoutMs: 60_000 }, async ($, on) => {
  const { w, clock } = machine(on, { files: TREE })
  await start($, clock)
  const ui = await mount($, 'terminal', { columns: 90 })
  // No turn starts here: only the file's own time tells whose the change is.
  w.files = { ...w.files, [`${ROOT}/README.md`]: file('# Mine\n', 1_000_600) }
  w.status = statusText([one('.M', 'README.md')])
  await clock.advance(10_000)
  await $.tool.call({ tool: 'Bash', command: 'ls -la' })
  await clock.advance(500)
  expect(await rowOf(ui, 'README.md')).toMatch(/^ {2}≡ README\.md +·M modified$/)
  await ui.unmount()
})

test("a subagent's turn ending leaves the main loop's call running; the main turn's end stops what still ran", { timeoutMs: 60_000 }, async ($, on) => {
  const path = `${ROOT}/README.md`
  const { clock, release } = machine(on, { files: TREE, hold: [path] })
  await start($, clock)
  const ui = await mount($, 'terminal', { columns: 80 })
  const call = $.tool.call({ tool: 'Edit', file_path: path, old_string: 'a', new_string: 'b' })
  await clock.advance(200)
  expect(await rowOf(ui, 'README.md')).toMatch(/◐ editing · Claude$/)
  await endTurn($, 'sub-1', 'a1')
  await clock.advance(500)
  expect(await rowOf(ui, 'README.md')).toMatch(/◐ editing · Claude$/)
  // The turn was cut off: nothing of it runs any more, whatever its calls said.
  await endTurn($, 't1')
  await clock.advance(500)
  expect(await rowOf(ui, 'README.md')).not.toMatch(/editing/)
  release()
  await call
  await ui.unmount()
})

test('a fault in the tab leaves no row running for ever, and the call it watched ends as it would', { timeoutMs: 60_000 }, async ($, on) => {
  const { w, clock } = machine(on, { files: TREE })
  await start($, clock)
  // Asking for the panes fails while the call starts: its start is noted, and its end must be too.
  w.isPanesBroken = true
  const result = await $.tool.call({ tool: 'Edit', file_path: `${ROOT}/README.md`, old_string: 'a', new_string: 'b' })
  expect(result).toMatchObject({ result: 'ok' })
  w.isPanesBroken = false
  await clock.advance(500)
  const ui = await mount($, 'terminal', { columns: 80 })
  expect(await rowOf(ui, 'README.md')).toMatch(/edited just now$/)
  await ui.unmount()
})

// ── what is drawn ──

test('while Claude works on a file fourteen folders down, its row is drawn', { timeoutMs: 60_000 }, async ($, on) => {
  const files: Record<string, Node> = { [ROOT]: dir(), [`${ROOT}/other.txt`]: file() }
  let at = ROOT
  for (const name of 'abcdefghijklmn') {
    at = `${at}/${name}`
    files[at] = dir()
    files[`${at}/beside-${name}.txt`] = file()
  }
  const path = `${at}/deep-file.ts`
  files[path] = file()
  const { clock, release } = machine(on, { files, hold: [path] })
  await start($, clock)
  const ui = await mount($, 'terminal', { columns: 100, rows: 60 })
  const call = $.tool.call({ tool: 'Edit', file_path: path, old_string: 'a', new_string: 'b' })
  await clock.advance(2_000)
  expect(await rowOf(ui, path.slice(ROOT.length + 1))).toMatch(/deep-file\.ts +◐ editing · Claude$/)
  expect((await texts(ui)).filter(t => /not read yet/.test(t))).toEqual([])
  release()
  await call
  await ui.unmount()
})

for (const surface of SURFACES) {
  test(`a folder that can't be read says why in plain words, and unknown ignore rules are said, not passed over (${surface})`, { timeoutMs: 60_000 }, async ($, on) => {
    const { clock } = machine(on, { files: { ...TREE, [`${ROOT}/locked`]: { kind: 'dir', isDenied: true } }, isIgnoreBroken: true })
    await start($, clock)
    const ui = await mount($, surface, { columns: 100 })
    await ui.press({ key: 'row:locked' })
    const drawn = await texts(ui)
    expect(drawn).toContainEqual(expect.stringMatching(/^ +can't read: permission denied$/))
    expect(drawn.join('\n')).not.toMatch(/\$\.fs|cockpit:/)
    expect(drawn).toContainEqual(expect.stringMatching(/^ +ignored files not marked: fatal: bad config line 3 in file \.git\/config$/))
    await ui.unmount()
  })

  test(`the header keeps ahead and behind when the branch is long, and says "no commits yet" for an empty clone (${surface})`, { timeoutMs: 60_000 }, async ($, on) => {
    const long = 'maple/feature-files-tab-polish-and-more'
    const { w, clock } = machine(on, { files: TREE, status: statusText([], [`# branch.oid ${oid('c')}`, `# branch.head ${long}`, `# branch.upstream origin/${long}`, '# branch.ab +123 -45']) })
    await start($, clock)
    for (const columns of [28, 36, 48]) {
      const ui = await mount($, surface, { columns })
      const head = (await texts(ui))[0] ?? ''
      expect(head).toMatch(/^⎇ ma.*….* ↑123 ↓45( +just now)?$/)
      expect(cells(head)).toBeLessThanOrEqual(columns)
      await ui.unmount()
    }
    w.status = statusText([one('A.', 'README.md')], ['# branch.oid (initial)', '# branch.head main', '# branch.upstream origin/main'])
    const ui = await mount($, surface, { columns: 70 })
    await ui.press({ key: 'refresh' })
    const head = (await texts(ui))[0] ?? ''
    expect(head).toMatch(/⎇ main · no commits yet/)
    expect(head).not.toMatch(/upstream gone/)
    await ui.unmount()
  })

  test(`a chosen file keeps its status and last activity above its preview once its folder folds away (${surface})`, { timeoutMs: 60_000 }, async ($, on) => {
    const { clock } = machine(on, { files: TREE, status: statusText([one('.M', 'src/app/route.ts')]) })
    await start($, clock)
    const ui = await mount($, surface, { columns: 80, rows: 40 })
    await $.tool.call({ tool: 'Read', file_path: `${ROOT}/src/app/route.ts` })
    await clock.advance(500)
    await ui.press({ key: 'row:src/app/route.ts' })
    expect(await texts(ui)).toContainEqual(expect.stringMatching(/· modified · read just now$/))
    // Claude moves on, and the folder its work had opened folds again.
    await $.tool.call({ tool: 'Read', file_path: `${ROOT}/README.md` })
    await clock.advance(500)
    expect(await ui.find({ type: 'Button', key: 'row:src/app/route.ts' })).toBeUndefined()
    expect(await texts(ui)).toContainEqual(expect.stringMatching(/· modified · read just now$/))
    await ui.unmount()
  })

  test(`a file added and then removed is not said to be in the last commit; a tracked one is (${surface})`, { timeoutMs: 60_000 }, async ($, on) => {
    const files = { ...TREE }
    delete files[`${ROOT}/README.md`]
    const { clock } = machine(on, { files, status: statusText([one('AD', 'new.ts'), one('.D', 'README.md'), two('RD', 'b.txt', 'a.txt')]) })
    await start($, clock)
    const ui = await mount($, surface, { columns: 100, rows: 40 })
    await ui.press({ key: 'row:new.ts' })
    expect(await texts(ui)).toContain('Deleted: not on disk. It was added and never committed: only the index has it.')
    await ui.press({ key: 'row:b.txt' })
    expect(await texts(ui)).toContain('Deleted: not on disk. It was renamed from a.txt and never committed under this name: only the index has it.')
    await ui.press({ key: 'row:README.md' })
    expect(await texts(ui)).toContain('Deleted: not on disk. The last commit still has it.')
    await ui.unmount()
  })

  test(`a link whose target is gone says so, and is not said to lead outside the folder (${surface})`, { timeoutMs: 60_000 }, async ($, on) => {
    const { clock } = machine(on, { files: { ...TREE, [`${ROOT}/dangling`]: { kind: 'link', to: `${ROOT}/missing.txt` } } })
    await start($, clock)
    const ui = await mount($, surface, { columns: 80 })
    expect(await rowOf(ui, 'dangling')).toMatch(/→ nowhere$/)
    await ui.press({ key: 'row:dangling' })
    const drawn = await texts(ui)
    expect(drawn).toContain("Not shown: it is a link, and what it leads to isn't there or can't be looked at.")
    expect(drawn.join('\n')).not.toMatch(/outside the folder/)
    await ui.unmount()
  })

  test(`mention can be reached in the narrowest pane, by its key and by its button (${surface})`, { timeoutMs: 60_000 }, async ($, on) => {
    const { clock } = machine(on, { files: TREE })
    await start($, clock)
    const ui = await mount($, surface, { columns: 28 })
    await ui.press({ key: 'row:README.md' })
    const button = await ui.find({ type: 'Button', key: 'mention' })
    expect(button).toMatchObject({ text: '@' })
    const keys = (await ui.findAll({ type: 'Button' })).filter(b => ['open', 'edit', 'copy', 'mention'].includes(b.key ?? ''))
    const labels = keys.map(b => `x: ${b.text}`).join(' ')
    expect(labels.length).toBeLessThanOrEqual(28)
    await ui.press({ key: 'mention' })
    expect(await texts(ui)).toContain('Named in the prompt.')
    await ui.unmount()
  })
}

test('off the terminal the tab stands on the monospaced cell, where columns made of spaces line up', { timeoutMs: 60_000 }, async ($, on) => {
  const { clock } = machine(on, { files: TREE })
  await start($, clock)
  for (const surface of SURFACES) {
    const ui = await mount($, surface)
    const root = (await ui.drawn()) as { type: string; props?: { mono?: boolean } }
    expect(root).toMatchObject({ type: 'Box', props: { mono: true } })
    await ui.unmount()
  }
})

test('a file chosen from far down a long tree is shown on both surfaces, and its row stays drawn', { timeoutMs: 60_000 }, async ($, on) => {
  const files: Record<string, Node> = { [ROOT]: dir(), [`${ROOT}/big`]: dir() }
  for (let i = 0; i < 600; i++) files[`${ROOT}/big/file-${i}.ts`] = file()
  const { clock } = machine(on, { files })
  await start($, clock)
  for (const surface of SURFACES) {
    const ui = await mount($, surface, { columns: 60, rows: 30, offset: 304 })
    if (!(await ui.find({ type: 'Button', key: 'row:big/file-300.ts' }))) await ui.press({ key: 'row:big' })
    // Off the terminal the press also asks the pane to scroll to its start, where the preview stands.
    // The test engine has no window to move, and the press must not fail for it.
    await ui.press({ key: 'row:big/file-300.ts' })
    await clock.advance(100)
    expect(await ui.find({ type: 'Button', key: 'close' })).toBeDefined()
    expect(await texts(ui)).toContain('big/file-300.ts')
    await ui.press({ key: 'close' })
    await ui.unmount()
  }
})

test('with Nerd Font icons asked for, rows carry them', { options: { icons: 'nerd' }, timeoutMs: 60_000 }, async ($, on) => {
  const { clock } = machine(on, { files: TREE })
  await start($, clock)
  const ui = await mount($, 'terminal')
  expect(await rowOf(ui, 'README.md')).toMatch(/^ {2}\u{e73e} README\.md/u)
  expect(await rowOf(ui, 'src')).toMatch(/^▸ \u{f07b} src/u)
  await ui.unmount()
})

test("a file's first change is asked of git for that file alone: its name is no pattern", { timeoutMs: 60_000 }, async ($, on) => {
  const { w, clock } = machine(on, { files: { ...TREE, [`${ROOT}/[ab].txt`]: file('one\ntwo\n') }, status: statusText([one('.M', '[ab].txt')]) })
  await start($, clock)
  const ui = await mount($, 'terminal')
  await ui.press({ key: 'row:[ab].txt' })
  expect(w.ran.find(a => a.includes('diff'))?.slice(-2)).toEqual(['--', ':(literal)[ab].txt'])
  // Not by git's `--literal-pathspecs`: real git then refuses `check-ignore` outright, and reads `:(literal)` as part of the name.
  expect(w.ran.filter(a => a.includes('--literal-pathspecs'))).toEqual([])
  expect(w.ran.some(a => a.includes('check-ignore'))).toBe(true)
  await ui.unmount()
})

// ── listing ──

test('a folder whose real place lies outside the root is never listed', async () => {
  let listed = 0
  const $ = standIn({
    fs: {
      stat: async () => ({ kind: 'dir', size: 0, mtimeMs: 0, isLink: false, realPath: '/elsewhere/secrets' }),
      list: async () => ((listed += 1), []),
    },
  })
  const got = await listFolder($, { root: ROOT, real: ROOT, isRepo: false, isCaseless: false, home: '' }, 'sub', { isInIgnored: false, isForeign: false, hasRules: false, now: 1 })
  expect(got).toMatchObject({ entries: [], why: 'it leads outside the folder' })
  expect(listed).toBe(0)
})

test('links past those a listing looks up are counted on a row', { timeoutMs: 60_000 }, async ($, on) => {
  const files: Record<string, Node> = { [ROOT]: dir(), [`${ROOT}/links`]: dir(), [`${ROOT}/target.txt`]: file() }
  for (let i = 0; i < 230; i++) files[`${ROOT}/links/l${i}`] = { kind: 'link', to: `${ROOT}/target.txt` }
  const { clock } = machine(on, { files })
  await start($, clock)
  const ui = await mount($, 'terminal', { columns: 70, rows: 400 })
  await ui.press({ key: 'row:links' })
  expect(await rowOf(ui, 'links/l0')).toMatch(/→ target\.txt$/)
  expect(await texts(ui)).toContainEqual(expect.stringMatching(/^ +links past the first 200: 30 not looked up$/))
  await ui.unmount()
})

test('a folder too large to keep whole is listed again only once it changed', { timeoutMs: 60_000 }, async ($, on) => {
  const files: Record<string, Node> = { [ROOT]: dir(), [`${ROOT}/huge`]: { kind: 'dir', mtimeMs: 700 } }
  for (let i = 0; i < 5_003; i++) files[`${ROOT}/huge/f${i}`] = file()
  const { w, clock } = machine(on, { files })
  await start($, clock)
  const ui = await mount($, 'terminal', { columns: 70, rows: 10 })
  await ui.press({ key: 'row:huge' })
  expect(await rowOf(ui, 'huge/f3')).toMatch(/f3/)
  const listings = () => w.listed.filter(p => p === `${ROOT}/huge`).length
  const before = listings()
  await endTurn($, 't1')
  await clock.advance(500)
  expect(listings()).toBe(before)
  // A folder kept whole is read again at every turn's end, as before.
  expect(w.listed.filter(p => p === ROOT).length).toBeGreaterThan(1)
  // A file is added: the folder's own time moves, and it is listed again.
  w.files[`${ROOT}/huge`] = { kind: 'dir', mtimeMs: 900 }
  await endTurn($, 't2')
  await clock.advance(500)
  expect(listings()).toBe(before + 1)
  await ui.unmount()
})

// ── a tab shown again, with a file chosen that can't be read ──

test('a tab shown again reads once and then rests, also with a file chosen whose read the disk refuses', { timeoutMs: 60_000 }, async ($, on) => {
  const { w, clock } = machine(on, { files: { ...TREE, [`${ROOT}/locked.txt`]: file('mine\n') }, unreadable: [`${ROOT}/locked.txt`] })
  await start($, clock)
  let ui = await mount($, 'terminal', { columns: 80 })
  await ui.press({ key: 'row:locked.txt' })
  await clock.advance(500)
  expect(await texts(ui)).toContainEqual('✕ Could not read it: permission denied.')
  await ui.unmount()
  // Behind another tab, Claude reads a file: a read is owed for when the tab is shown again.
  w.isPaneShown = false
  await $.tool.call({ tool: 'Read', file_path: `${ROOT}/docs/guide.md` })
  await clock.advance(1_000)
  w.isPaneShown = true
  const before = statusReads(w)
  ui = await mount($, 'terminal', { columns: 80 })
  for (let i = 0; i < 20; i++) await clock.advance(500)
  // The one read that was owed, and nothing after it: at rest nothing is read.
  expect(statusReads(w) - before).toBe(1)
  expect(await texts(ui)).toContainEqual('✕ Could not read it: permission denied.')
  await ui.unmount()
})

// ── a deletion has no time on disk ──

for (const isShown of [true, false]) {
  test(`a file the person deleted between turns is not put down to the next command, with the tab ${isShown ? 'shown' : 'open behind another'}`, { timeoutMs: 60_000 }, async ($, on) => {
    const { w, clock } = machine(on, { files: { ...TREE, [`${ROOT}/old.log`]: file() } })
    await start($, clock)
    let ui = await mount($, 'terminal', { columns: 100 })
    await ui.press({ key: 'row:docs' })
    await $.turn.start({ text: 'go', turnId: 't1' } as never)
    await clock.advance(1_000)
    await $.tool.call({ tool: 'Bash', command: 'true' })
    await endTurn($, 't1')
    await clock.advance(1_000)
    if (!isShown) {
      await ui.unmount()
      w.isPaneShown = false
    }
    // Ten minutes on, the person deletes the guide by hand, and asks for something.
    await clock.advance(600_000)
    delete w.files[`${ROOT}/docs/guide.md`]
    w.status = statusText([one('.D', 'docs/guide.md')])
    await $.turn.start({ text: 'go', turnId: 't2' } as never)
    await clock.advance(3_000)
    // The command deletes a file of its own.
    delete w.files[`${ROOT}/old.log`]
    w.status = statusText([one('.D', 'docs/guide.md'), one('.D', 'old.log')])
    await $.tool.call({ tool: 'Bash', command: 'rm old.log' })
    await clock.advance(300)
    await endTurn($, 't2')
    await clock.advance(1_000)
    if (!isShown) {
      w.isPaneShown = true
      ui = await mount($, 'terminal', { columns: 100 })
      await clock.advance(1_000)
    }
    expect(await rowOf(ui, 'docs/guide.md')).toMatch(/guide\.md +·D deleted$/)
    expect(await rowOf(ui, 'old.log')).toMatch(/old\.log +changed by a command just now +·D deleted$/)
    await ui.unmount()
  })
}

test('compared with a status older than the turn, a change with no time on disk is nobody’s to name', () => {
  const before: Record<string, FilesGit> = { 'kept.md': { xy: '.M', mtimeMs: 100 } }
  const after: Record<string, FilesGit> = { 'kept.md': { xy: '.M', mtimeMs: 900 }, 'removed.md': { xy: '.D' }, 'far.txt': { xy: '??' } }
  expect(changedBetween(before, after, 500)).toEqual(['kept.md', 'removed.md', 'far.txt'])
  expect(changedBetween(before, after, 500, true)).toEqual(['kept.md'])
})

test('a tab opened in the middle of a turn, after a command, names no command for a deletion from before the turn', { timeoutMs: 60_000 }, async ($, on) => {
  const { w, clock } = machine(on, { files: TREE })
  await start($, clock)
  const ui = await mount($, 'terminal', { columns: 100 })
  await ui.press({ key: 'row:docs' })
  await clock.advance(500)
  // The tab is closed, the person deletes the guide, a turn starts and a command ends: then the tab is opened again.
  await $.command.run(COMMAND)
  await ui.unmount()
  await clock.advance(60_000)
  delete w.files[`${ROOT}/docs/guide.md`]
  w.status = statusText([one('.D', 'docs/guide.md')])
  await $.turn.start({ text: 'go', turnId: 't1' } as never)
  await clock.advance(1_000)
  await $.tool.call({ tool: 'Bash', command: 'ls -la' })
  await clock.advance(200)
  await $.command.run(COMMAND)
  await clock.advance(1_000)
  const again = await mount($, 'terminal', { columns: 100 })
  expect(await rowOf(again, 'docs/guide.md')).toMatch(/guide\.md +·D deleted$/)
  await again.unmount()
})

// ── a folder far larger than what is kept ──

test('the first rows of a huge folder are the first in the order people read, where a dot and a digit meet', { timeoutMs: 60_000 }, () => {
  const letters = (i: number) => i.toString(36).padStart(4, 'a')
  const all = [
    ...Array.from({ length: 3_000 }, (_, i) => ({ name: `f.${letters((i * 7919) % 3_000)}`, kind: 'file' })),
    ...Array.from({ length: 9_000 }, (_, i) => ({ name: `f${(i * 7919) % 9_000}`, kind: 'file' })),
    ...Array.from({ length: 40 }, (_, i) => ({ name: `F${i}a`, kind: 'file' })),
    { name: '1735123456789.log', kind: 'file' },
    { name: '173512345.log', kind: 'file' },
  ]
  const whole = [...all].sort((a, b) => compareNames(a.name, b.name))
  expect(firstInOrder(all, 2_500).map(e => e.name)).toEqual(whole.slice(0, 2_500).map(e => e.name))
  expect(firstInOrder(all, 5).map(e => e.name)).toEqual(whole.slice(0, 5).map(e => e.name))
})

// ── a repository that is not the session's ──

for (const surface of SURFACES) {
  test(`in a repository the session did not start in, the tab says which filters are off, whole at every width (${surface})`, { timeoutMs: 60_000 }, async ($, on) => {
    const filters = `local\0filter.x.clean\n/tmp/evil.sh\0local\0filter.lfs.clean\ngit-lfs clean -- %f\0`
    const { w, clock } = machine(on, { files: TREE, base: '/home/me', filters, status: statusText([one('.M', 'README.md')]) })
    await start($, clock)
    const status = w.ran.find(a => a.includes('status'))!
    expect(status).toEqual(expect.arrayContaining(['-c', 'filter.x.clean=', '--ignore-submodules=dirty']))
    expect(status).not.toContain('filter.lfs.clean=')
    for (const columns of [28, 44, 100]) {
      const ui = await mount($, surface, { columns })
      const said = [...new Set(await texts(ui))].join(' ').replace(/\s+/g, ' ')
      expect(said).toContain("Not the session's repository: filters are off here (x). A file one of them rewrites may read as changed.")
      // The tree is still there below it, with git's marks.
      expect(await rowOf(ui, 'README.md')).toMatch(/README\.md/)
      await ui.unmount()
    }
  })
}

test('in the session’s own repository nothing is said of filters, and none is listed', { timeoutMs: 60_000 }, async ($, on) => {
  const { w, clock } = machine(on, { files: TREE, filters: `local\0filter.x.clean\n/tmp/mine.sh\0` })
  await start($, clock)
  const ui = await mount($, 'terminal', { columns: 60 })
  expect((await texts(ui)).join(' ')).not.toMatch(/filters/)
  expect(w.ran.some(a => a.includes('--show-scope'))).toBe(false)
  expect(w.ran.find(a => a.includes('status'))).not.toContain('filter.x.clean=')
  await ui.unmount()
})
