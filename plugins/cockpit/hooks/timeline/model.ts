// The timeline's pure logic: no `$`, so every rule here is unit-tested. What
// a snapshot may hold, how git's NUL-separated answers read, what a restore
// would change, and the words the tab draws.
import type { TimelineCounts, TimelineEnding, TimelinePoint, TimelineSkip } from '../../types'
import { elapsed, pad, plain } from '../model'
import { secretFile } from '../shared/secret-files'
import { coverTokens } from '../shared/secrets'

// ── what a snapshot holds ────────────────────────────────────────────────────

/** Why a file is not in a snapshot. A restore never touches such a file. */
export type LeftOutWhy = 'secret' | 'size' | 'name' | 'submodule' | 'nested' | 'store' | 'unreadable'

export const LEFT_OUT_WORDS: Record<LeftOutWhy, string> = {
  secret: 'looks like a secret',
  size: 'over the size limit',
  name: 'a name git gave in bytes that are not UTF-8',
  submodule: 'a submodule, left alone',
  nested: 'a nested repository, left alone',
  store: "the cockpit's own store of snapshots, left alone",
  unreadable: "can't be read",
}

// Which names hold keys, tokens or passwords is the cockpit's one shared list
// (`hooks/shared/secret-files.ts`). Such a file is never read, tracked or not:
// a snapshot leaves it out, a diff never shows it, and a restore never writes
// or removes it. The path is judged whole: `.ssh/config` by its folder.

/**
 * Whether a path, relative to the repository, looks like it holds a secret.
 * `root` is the repository's folder: with it the list knows a home folder's
 * own settings, and that a folder called `secrets` above the repository is
 * none of its own.
 */
export const isSecretName = (path: string, root = '') => secretFile(path, root) !== undefined

/**
 * A name as a disk that ignores case and the form of accents compares it. Only
 * used where the repository says its disk does (`core.ignorecase`,
 * `core.precomposeunicode`).
 */
export const foldKey = (name: string) => name.normalize('NFC').toLowerCase()

/** git's NUL-separated answer in its parts; the empty part after the last NUL is dropped. */
export function splitZ(out: string): string[] {
  const parts = out.split('\0')
  if (parts.at(-1) === '') parts.pop()
  return parts
}

/** `git ls-files -z -s`: each path once with its mode, a conflicted path's stages folded. */
export function parseStaged(out: string): Map<string, string> {
  const modes = new Map<string, string>()
  for (const part of splitZ(out)) {
    const tab = part.indexOf('\t')
    if (tab < 0) continue
    const mode = part.slice(0, part.indexOf(' '))
    const path = part.slice(tab + 1)
    if (!modes.has(path)) modes.set(path, mode)
  }
  return modes
}

export type Listing = {
  /** The paths a snapshot takes, sorted. */
  keep: string[]
  /** What it leaves out, and why. Sizes are judged later, from the disk. */
  leftOut: [string, LeftOutWhy][]
  /** Repositories inside this one, as folder paths without the slash: left alone. */
  nested: string[]
}

// A decoded name holding U+FFFD came from bytes that are not UTF-8: passed
// back to git it would name another file, so it is left alone.
const isLossy = (path: string) => path.includes('\ufffd')

/**
 * What a snapshot may take from the repository's own lists: its tracked files
 * (`ls-files -z -s`) and the untracked ones it doesn't ignore
 * (`ls-files -z -o --exclude-standard`, where a nested repository is a path
 * ending in `/`). Secret-looking names, submodules and nested repositories
 * are left out, and said to be.
 */
export function sortOut(staged: ReadonlyMap<string, string>, untracked: readonly string[], root = ''): Listing {
  const keep = new Set<string>()
  const leftOut: [string, LeftOutWhy][] = []
  const nested: string[] = []
  const take = (path: string) => {
    if (keep.has(path)) return
    if (isLossy(path)) leftOut.push([path, 'name'])
    else if (isSecretName(path, root)) leftOut.push([path, 'secret'])
    else keep.add(path)
  }
  for (const [path, mode] of staged) {
    if (mode === '160000') {
      nested.push(path)
      leftOut.push([path, 'submodule'])
    } else take(path)
  }
  for (const path of untracked) {
    if (path.endsWith('/')) {
      nested.push(path.slice(0, -1))
      leftOut.push([path.slice(0, -1), 'nested'])
    } else take(path)
  }
  return { keep: [...keep].sort(), leftOut, nested: nested.sort() }
}

/** Whether a path is a nested repository or lies inside one. */
export const isUnder = (path: string, folders: readonly string[]) => folders.some(f => path === f || path.startsWith(`${f}/`))

/**
 * A listing less what lies in folders that are left alone as a whole: a bare
 * repository (git lists its objects as ordinary files), or the cockpit's own
 * store where it lies inside the repository it keeps. `key` folds names where
 * the disk does.
 */
export function setAside(listing: Listing, folders: readonly string[], why: 'nested' | 'store', key: (name: string) => string = name => name): Listing {
  if (!folders.length) return listing
  const keys = folders.map(key)
  const isIn = (path: string) => isUnder(key(path), keys)
  const leftOut = listing.leftOut.filter(([path]) => !isIn(path))
  for (const folder of folders) leftOut.push([folder, why])
  return { keep: listing.keep.filter(path => !isIn(path)), leftOut, nested: [...new Set([...listing.nested.filter(path => !isIn(path)), ...folders])].sort() }
}

/** The folders a path lies in, outermost first: `a/b/c` → `a`, `a/b`. */
export function foldersOf(path: string): string[] {
  const parts = path.split('/')
  return parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join('/'))
}

// ── the manifest a snapshot carries ──────────────────────────────────────────
// Each snapshot is one commit in the store. Its message says what it left out,
// so a restore knows which files a snapshot never knew, made later or not.

export type SnapKind = 'baseline' | 'start' | 'end' | 'before' | 'after' | 'probe'

export type Manifest = {
  v: 1
  kind: SnapKind
  leftOut: [string, LeftOutWhy][]
  nested: string[]
  /** True when the list of what was left out was too long to keep whole. */
  isCut?: boolean
  /**
   * Files whose permission bits are not what git would give them back with
   * (it keeps one bit, whether a file can be run): path and bits in octal,
   * `600`. Absent when the bits could not be read, or in a snapshot made
   * before they were kept: a restore then keeps the bits a file has.
   */
  modes?: [string, string][]
  /**
   * The ignore rules that live in no file of the work tree, as they were when
   * the snapshot was made: the repository's own `info/exclude` and the
   * person's global list, each less its comments. A file they covered then is
   * not in the snapshot, whether it was there or not. `isHash` when they were
   * too long to keep: both then hold a hash, enough to tell that they changed.
   * Absent in a snapshot made before they were kept.
   */
  rules?: Rules
}

export type Rules = { info: string; global: string; isHash?: true }

// Past this many characters the two lists are kept as hashes.
const MAX_RULES = 16_384

/** An ignore file's rules: its lines less the blank ones and the comments, each as written (a trailing blank can be part of a pattern). */
export const ruleLines = (text: string) =>
  text
    .split('\n')
    .map(line => line.replace(/\r$/, ''))
    .filter(line => line.trim() && !line.startsWith('#'))
    .join('\n')

/** The two lists as a snapshot keeps them. */
export function rulesOf(info: string, global: string): Rules {
  const a = ruleLines(info)
  const b = ruleLines(global)
  return a.length + b.length > MAX_RULES ? { info: hash(a), global: hash(b), isHash: true } : { info: a, global: b }
}

/** Whether a snapshot's two lists are the ones given: a snapshot that kept only hashes is compared by them. */
export function isSameLists(then: Rules, now: Rules): boolean {
  const hashed = (r: Rules): Rules => (r.isHash ? r : { info: hash(r.info), global: hash(r.global), isHash: true })
  if (then.isHash || now.isHash) return hashed(then).info === hashed(now).info && hashed(then).global === hashed(now).global
  return then.info === now.info && then.global === now.global
}

// Past this many, the bits are not kept at all: the snapshot says it doesn't know them.
export const MAX_MODES = 5000

/**
 * The permission bits git gives a file it writes, from those of a file git
 * made itself (`like`, in octal: 644 under the usual umask): the same, and
 * for one that can be run, x wherever there is r.
 */
export function gitMode(like: string, isExecutable: boolean): string {
  const bits = Number.parseInt(like, 8) & 0o666
  return (isExecutable ? bits | ((bits & 0o444) >> 2) : bits).toString(8)
}

/**
 * `stat`'s answer in its lines, `<mode> <path>` each, the mode whole (kind and
 * bits) in octal or, from GNU's stat, in hex: the bits of each regular file
 * that was asked for. A line that names nothing asked for is not believed.
 */
export function parseModes(out: string, asked: ReadonlySet<string>, radix: 8 | 16): Map<string, string> {
  const modes = new Map<string, string>()
  for (const line of out.split('\n')) {
    const cut = line.indexOf(' ')
    if (cut < 1) continue
    const mode = Number.parseInt(line.slice(0, cut), radix)
    const path = line.slice(cut + 1)
    if (!Number.isFinite(mode) || !asked.has(path) || (mode & 0o170000) !== 0o100000) continue
    modes.set(path, (mode & 0o7777).toString(8))
  }
  return modes
}

// Past this many left-out paths the list is cut, and a restore to it removes
// nothing: it can no longer tell a file made later from one left out.
export const MAX_LEFT_OUT = 20_000

export const MANIFEST_TITLE = 'cockpit snapshot'

export function manifestText(m: Manifest): string {
  const isCut = m.leftOut.length > MAX_LEFT_OUT
  const kept: Manifest = { ...m, leftOut: m.leftOut.slice(0, MAX_LEFT_OUT), ...(isCut || m.isCut ? { isCut: true } : {}) }
  return `${MANIFEST_TITLE} (${m.kind})\n\n${JSON.stringify(kept)}\n`
}

/** The manifest from `git cat-file commit`'s text, or undefined when it isn't one of ours. */
export function parseManifest(commit: string): Manifest | undefined {
  const at = commit.indexOf('\n\n')
  if (at < 0) return undefined
  const body = commit.slice(at + 2)
  const brace = body.indexOf('{')
  if (!body.startsWith(MANIFEST_TITLE) || brace < 0) return undefined
  try {
    const value = JSON.parse(body.slice(brace)) as Manifest
    if (value?.v !== 1 || !Array.isArray(value.leftOut) || !Array.isArray(value.nested)) return undefined
    return value
  } catch {
    return undefined
  }
}

/** Two snapshots hold the same thing when their trees and what they left out agree. */
export const isSameManifest = (a: Manifest, b: Manifest) =>
  JSON.stringify([a.leftOut, a.nested, a.isCut ?? false, a.modes ?? null, a.rules ?? null]) === JSON.stringify([b.leftOut, b.nested, b.isCut ?? false, b.modes ?? null, b.rules ?? null])

/**
 * Files that differ between two snapshots in their permission bits alone, as
 * changes to make (now → target): git sees none, since it keeps one bit only.
 * None where either snapshot doesn't know its files' bits.
 */
export function modeChanges(changes: readonly Change[], now: Manifest, target: Manifest): Change[] {
  if (!now.modes || !target.modes) return []
  const has = new Set(changes.map(c => c.path))
  const was = new Map(now.modes)
  const want = new Map(target.modes)
  const paths = [...new Set([...was.keys(), ...want.keys()])].filter(path => !has.has(path) && was.get(path) !== want.get(path))
  return paths.sort().map(path => ({ path, status: 'M' as const, oldMode: '', newMode: '', oldOid: '', newOid: '', added: 0, removed: 0, isBinary: false }))
}

// ── what changed between two snapshots ───────────────────────────────────────

export type Change = {
  path: string
  /** A: only in the second; D: only in the first; M: content; T: kind (file, link). */
  status: 'A' | 'D' | 'M' | 'T'
  oldMode: string
  newMode: string
  oldOid: string
  newOid: string
  added: number
  removed: number
  isBinary: boolean
}

const RAW = /^:(\d{6}) (\d{6}) ([0-9a-f]+) ([0-9a-f]+) ([ADMT])$/

/** `git diff-tree -r -z --raw --numstat --no-renames a b`: one change per path. */
export function parseDiffTree(out: string): Change[] {
  const parts = splitZ(out)
  const changes = new Map<string, Change>()
  let i = 0
  for (; i < parts.length; i++) {
    const raw = RAW.exec(parts[i] ?? '')
    if (!raw) break
    const path = parts[++i] ?? ''
    changes.set(path, { path, status: raw[5] as Change['status'], oldMode: raw[1] ?? '', newMode: raw[2] ?? '', oldOid: raw[3] ?? '', newOid: raw[4] ?? '', added: 0, removed: 0, isBinary: false })
  }
  for (; i < parts.length; i++) {
    const part = parts[i] ?? ''
    const a = part.indexOf('\t')
    const b = part.indexOf('\t', a + 1)
    if (a < 0 || b < 0) continue
    const change = changes.get(part.slice(b + 1))
    if (!change) continue
    const added = part.slice(0, a)
    const removed = part.slice(a + 1, b)
    if (added === '-' || removed === '-') change.isBinary = true
    else {
      change.added = Number(added) || 0
      change.removed = Number(removed) || 0
    }
  }
  return [...changes.values()].sort((x, y) => (x.path < y.path ? -1 : x.path > y.path ? 1 : 0))
}

export function totals(changes: readonly Change[]): TimelineCounts {
  return {
    files: changes.length,
    added: changes.reduce((n, c) => n + c.added, 0),
    removed: changes.reduce((n, c) => n + c.removed, 0),
  }
}

/** `3 files +12 −4`, or `no changes`. */
export function countsText(c: TimelineCounts | undefined): string {
  if (!c) return 'unknown'
  if (c.files === 0) return 'no changes'
  return `${c.files} ${c.files === 1 ? 'file' : 'files'} +${c.added} −${c.removed}`
}

export const statusWord = (status: Change['status']) =>
  status === 'A' ? 'added' : status === 'D' ? 'removed' : status === 'T' ? 'changed kind' : 'changed'

// ── what a restore would do ──────────────────────────────────────────────────

export type PlanItem = { path: string; does: 'put back' | 'change' | 'remove' }

export type Plan = { items: PlanItem[]; skipped: TimelineSkip[] }

/**
 * What stands on the disk where a restore would put a file back, as the
 * folders themselves list it. A path is `there` only in that very spelling,
 * and never through a link: beyond a link nothing is this path's file.
 */
export type There =
  /** A file or a link under this very name: one git ignores now, since the save doesn't hold it. */
  | { state: 'there' }
  /** The same name in another spelling, on a disk that takes both for one: `as` is the path as the disk spells it. */
  | { state: 'other'; as: string }
  /** A folder, with the files and links inside it (`holds`, as the disk spells them); `isCut` when it held too much to list. */
  | { state: 'dir'; as: string; holds: readonly string[]; isCut: boolean }
  /** A folder on the way to it is a link or a file: `by`, as the disk spells it. */
  | { state: 'through'; by: string; isLink: boolean }

export type PlanFacts = {
  /** What is on the disk where the snapshot's files go; a path not named is free. */
  there?: ReadonlyMap<string, There>
  /**
   * Files that the snapshot's own ignore rules cover: it can't know whether
   * they were there, so they stay. `unknown` when the rules could not be
   * asked, with why: nothing is removed then.
   */
  ignoredThen?: ReadonlySet<string> | { unknown: string }
  /** Whether a name looks like a secret by today's list, which grows: a file the snapshot holds under such a name is never written. */
  isSecret?: (path: string) => boolean
  /**
   * Where the snapshot is the save a restore made first: the files that
   * restore wrote anew and that are still as it wrote them. It never writes
   * over a file that is there, so these were not there before it, whatever
   * the ignore rules of that moment cover.
   */
  wroteAnew?: ReadonlySet<string>
}

/** Why a file can't be put back over what stands there, given the files the restore removes first; '' when it can. */
export function inTheWay(path: string, there: There | undefined, removing: ReadonlySet<string>): string {
  if (!there) return ''
  if (there.state === 'there') return "a file is there that no snapshot holds (git ignores it), so it isn't overwritten"
  if (there.state === 'other') return removing.has(there.as) ? '' : `it is there under another spelling (${there.as}) that no snapshot holds, so it isn't overwritten`
  if (there.state === 'through') return removing.has(there.by) ? '' : `${there.by} is a ${there.isLink ? 'link' : 'file'} here that the restore leaves, so nothing is written through it`
  if (there.isCut) return 'a folder is in the way, holding more than could be listed, so it is left as it is'
  const stays = there.holds.find(held => !removing.has(held))
  return stays === undefined ? '' : `a folder is in the way, holding ${stays}, which the restore leaves; the folder stays as it is, whole`
}

/**
 * What restoring `target` over what is there now (`now`, a snapshot just made)
 * would do, from the changes between them (now → target). It touches only
 * files both snapshots account for: a file either one left out is skipped and
 * said to be, and so is one that sits on the disk unsaved (`unsaved`, ignored
 * files the restore would have to overwrite) or in a nested repository.
 *
 * Everything is decided before anything is removed: a file that can't be put
 * back because something in its way stays is skipped together with what would
 * have been removed for it, so no path is left as neither the old nor the new.
 */
export function planRestore(changes: readonly Change[], now: Manifest, target: Manifest, unsaved: ReadonlySet<string> = new Set(), facts: PlanFacts = {}): Plan {
  const nowOut = new Map(now.leftOut)
  const targetOut = new Map(target.leftOut)
  const nested = [...now.nested, ...target.nested]
  // A path both written and in the way: a left-out or unsaved file where the
  // target needs a folder, or under a folder the target needs as a file.
  const blocked = new Set([...nowOut.keys(), ...unsaved])
  const ignoredThen = facts.ignoredThen
  const skipped: TimelineSkip[] = []
  const skip = (path: string, why: string) => skipped.push({ path, why })

  // Removals first: what goes decides what can be written.
  const removes: string[] = []
  for (const c of changes) {
    if (c.status !== 'D' || isUnder(c.path, nested)) continue
    const why = targetOut.get(c.path)
    // A folder the snapshot could not enter: it knows nothing of what lies in it.
    const closed = foldersOf(c.path).find(f => targetOut.get(f) === 'unreadable')
    if (why) skip(c.path, `the snapshot left it out (${LEFT_OUT_WORDS[why]}), so it stays`)
    else if (closed !== undefined) skip(c.path, `the snapshot could not read ${closed}, so it can't know whether this was there: it stays`)
    else if (facts.wroteAnew?.has(c.path)) removes.push(c.path)
    else if (target.isCut) skip(c.path, "the snapshot's list of what it left out was cut, so nothing is removed")
    else if (ignoredThen && 'unknown' in ignoredThen) skip(c.path, `the snapshot's ignore rules could not be asked (${ignoredThen.unknown}), so nothing is removed`)
    else if (ignoredThen?.has(c.path)) skip(c.path, "the snapshot's own ignore rules cover it, so it can't know whether this was there: it stays")
    else removes.push(c.path)
  }

  // Then the writes. A folder in the way that can't all go stays whole: what
  // would have been removed inside it stays too, which can put another write
  // in doubt, so this goes round until nothing changes.
  const writes = changes.filter(c => c.status !== 'D' && !isUnder(c.path, nested))
  const stay: string[] = []
  let removing = new Set(removes)
  let whys = new Map<string, string>()
  for (;;) {
    whys = new Map()
    let isGrown = false
    for (const c of writes) {
      const why = nowOut.get(c.path)
      const inWay = foldersOf(c.path).find(f => blocked.has(f))
      const below = [...blocked].find(p => p.startsWith(`${c.path}/`))
      const there = facts.there?.get(c.path)
      const reason = why
        ? `left out of the save made first (${LEFT_OUT_WORDS[why]}), so it isn't overwritten`
        : unsaved.has(c.path)
          ? "a file is there that no snapshot holds (git ignores it), so it isn't overwritten"
          : facts.isSecret?.(c.path)
            ? c.status === 'A'
              ? 'its name looks like a secret now, and such a file is never written: it stays gone'
              : 'its name looks like a secret now, and such a file is never written: it stays as it is'
            : inWay
              ? nowOut.get(inWay) === 'unreadable'
                ? `${inWay} can't be read, so nothing in it is touched`
                : `${inWay} is in the way, and no snapshot holds it`
              : below
                ? `a folder is in the way, holding ${below}, which no snapshot holds`
                : inTheWay(c.path, there, removing)
      if (!reason) continue
      whys.set(c.path, reason)
      const folder = there?.state === 'dir' ? there.as : below ? c.path : undefined
      if (folder !== undefined && !stay.includes(folder)) {
        stay.push(folder)
        isGrown = true
      }
    }
    if (!isGrown) break
    removing = new Set(removes.filter(path => !isUnder(path, stay)))
  }

  const wanted = new Set(removes)
  const items: PlanItem[] = []
  for (const c of changes) {
    if (isUnder(c.path, nested)) skip(c.path, 'inside a nested repository, left alone')
    else if (c.status === 'D') {
      const folder = stay.find(f => isUnder(c.path, [f]))
      if (folder !== undefined && wanted.has(c.path)) skip(c.path, `${folder} stays as it is, whole, and this with it`)
      else if (removing.has(c.path)) items.push({ path: c.path, does: 'remove' })
    } else {
      const why = whys.get(c.path)
      if (why) skip(c.path, why)
      else items.push({ path: c.path, does: c.status === 'A' ? 'put back' : 'change' })
    }
  }
  return { items, skipped }
}

/** The files of a list that can no longer be put back as it says, with why: the disk changed since it was made. */
export function blockedNow(items: readonly PlanItem[], there: ReadonlyMap<string, There>): TimelineSkip[] {
  const removing = new Set(items.filter(i => i.does === 'remove').map(i => i.path))
  return items.flatMap(i => {
    const why = i.does === 'put back' ? inTheWay(i.path, there.get(i.path), removing) : ''
    return why ? [{ path: i.path, why }] : []
  })
}

export function planCounts(items: readonly PlanItem[]) {
  return {
    putBack: items.filter(i => i.does === 'put back').length,
    change: items.filter(i => i.does === 'change').length,
    remove: items.filter(i => i.does === 'remove').length,
  }
}

/** Removals deepest first, so a folder empties before it goes. */
export const deepestFirst = (paths: readonly string[]) => [...paths].sort((a, b) => b.split('/').length - a.split('/').length || (a < b ? 1 : -1))

// ── waiting before a restore ─────────────────────────────────────────────────

export type Waits = { isWorking: boolean; agents: number; shells: readonly string[] }

/** What a restore waits for, in words, or '' when nothing can write. */
export function waitWords(w: Waits): string {
  const parts = [
    ...(w.isWorking ? ["Claude's turn"] : []),
    ...(w.agents ? [`${w.agents} ${w.agents === 1 ? 'subagent' : 'subagents'}`] : []),
    ...(w.shells.length ? [`${w.shells.length} background ${w.shells.length === 1 ? 'command' : 'commands'} (${w.shells.map(s => plain(s, 40)).join(', ')})`] : []),
  ]
  return parts.join(' · ')
}

// ── a point's words ──────────────────────────────────────────────────────────

// What the engine writes to Claude in a person's place. Its markup says nothing to a reader: it is named in words.
const WRITTEN = new Map([
  ['task-notification', 'a background task reported'],
  ['agent-message', 'a subagent reported back'],
  ['cross-session-message', 'another session wrote'],
])

function writtenWords(text: string): string {
  const words = WRITTEN.get(/^\s{0,20}<([a-z-]{1,40})[\s>]/.exec(text)?.[1] ?? '')
  if (!words) return text
  // A task's own summary says more: what ran, and how it ended.
  return /<summary>([^<]{1,400})<\/summary>/.exec(text.slice(0, 4000))?.[1]?.trim() || words
}

/** A prompt's opening words, as kept and drawn: credentials covered, then cleaned. */
export const promptWords = (text: string, max = 160) => plain(coverTokens(writtenWords(text)), max)

/** The glyph state and word for how a turn ended. */
export function endingLook(ending: TimelineEnding | undefined): { state: 'running' | 'done' | 'waiting' | 'error' | 'idle'; word: string } {
  switch (ending) {
    case 'running':
      return { state: 'running', word: 'working' }
    case 'answered':
      return { state: 'done', word: 'answered' }
    case 'stopped':
      return { state: 'waiting', word: 'stopped' }
    case 'failed':
      return { state: 'error', word: 'failed' }
    case 'refused':
      return { state: 'error', word: 'refused' }
    default:
      return { state: 'idle', word: 'unknown' }
  }
}

export function endingOf(reason: string): TimelineEnding {
  return reason === 'answer' ? 'answered' : reason === 'aborted' ? 'stopped' : reason === 'refusal' ? 'refused' : 'failed'
}

/** `14:32` today, `Dec 23 14:32` on another day, in local time. */
export function clockText(at: number, now: number): string {
  const d = new Date(at)
  const today = new Date(now)
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`
  if (d.toDateString() === today.toDateString()) return hm
  const month = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getMonth()]
  return `${month} ${d.getDate()} ${hm}`
}

/** How long a point's turn took, or ran so far. */
export const durationText = (p: Pick<TimelinePoint, 'at' | 'endedAt'>, now: number) => elapsed((p.endedAt ?? now) - p.at)

// ── keeping the store small ──────────────────────────────────────────────────

/** The points to drop: older than `keepMs`, and past the newest `max`. The newest is always kept. */
export function toPrune(points: readonly Pick<TimelinePoint, 'id' | 'at'>[], now: number, keepMs: number, max: number): string[] {
  const newest = [...points].sort((a, b) => b.at - a.at)
  return newest.filter((p, i) => i > 0 && (i >= max || now - p.at > keepMs)).map(p => p.id)
}

/** A short, stable folder name for a repository, the same from each of its worktrees: its name and a hash of where its git data lives. */
export function storeKey(commonDir: string): string {
  const top = commonDir.replace(/\/\.git\/?$/, '').replace(/\.git$/, '')
  const name = (top.slice(top.lastIndexOf('/') + 1) || 'repo').replace(/[^A-Za-z0-9._-]/g, '').slice(0, 40) || 'repo'
  return `${name}-${hash(commonDir)}`
}

// cyrb53: 53 bits are plenty to tell a machine's repositories apart, and the
// store also records which repository it is for.
function hash(text: string): string {
  let h1 = 0xdeadbeef
  let h2 = 0x41c6ce57
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i)
    h1 = Math.imul(h1 ^ ch, 2654435761)
    h2 = Math.imul(h2 ^ ch, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)
}

// ── diffs as the tab draws them ──────────────────────────────────────────────

// Code takes tab and newline as its only control characters; bidi and
// zero-width marks could make a line read as something it isn't.
// eslint-disable-next-line no-control-regex
const UNSAFE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g

/** Text from a file, fit to draw as code: credentials covered, control characters shown as `·`. */
export const codeSafe = (text: string) => coverTokens(text.replace(/\r\n/g, '\n')).replace(UNSAFE, '·')

export type Patch = { lines: string[]; isBinary: boolean; isCut: boolean }

/**
 * A one-file `git diff`'s hunks, the file header dropped (it can hold any
 * name). A binary file has no hunks to draw.
 */
export function parsePatch(out: string, isCut = false): Patch {
  const at = out.search(/^@@ /m)
  if (at < 0) return { lines: [], isBinary: /^Binary files /m.test(out), isCut }
  const lines = codeSafe(out.slice(at)).split('\n')
  if (lines.at(-1) === '') lines.pop()
  // A cut answer may end inside a line: drop it rather than draw half of it.
  if (isCut) lines.pop()
  return { lines, isBinary: false, isCut }
}

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/

/**
 * One window of a diff's lines, `size` of them from `from`, as a source that
 * `Code` with `format="diff"` reads: every hunk in it gets a header whose
 * numbers and counts fit the lines shown, so a window that starts or ends
 * inside a hunk still parses.
 */
export function diffWindow(lines: readonly string[], from: number, size: number): string {
  const start = Math.max(0, Math.min(from, lines.length))
  const end = Math.min(lines.length, start + Math.max(1, size))
  type Hunk = { oldAt: number; newAt: number; old: number; new: number; rest: string; body: string[] }
  const hunks: Hunk[] = []
  let oldNo = 1
  let newNo = 1
  let rest = ''
  for (let i = 0; i < end; i++) {
    const line = lines[i] ?? ''
    const head = HUNK.exec(line)
    if (head) {
      // A side with no lines names the line before the change: the next is one on.
      oldNo = Number(head[1]) + (head[2] === '0' ? 1 : 0)
      newNo = Number(head[3]) + (head[4] === '0' ? 1 : 0)
      rest = head[5] ?? ''
      if (i >= start) hunks.push({ oldAt: oldNo, newAt: newNo, old: 0, new: 0, rest, body: [] })
      continue
    }
    if (i >= start) {
      if (!hunks.length) hunks.push({ oldAt: oldNo, newAt: newNo, old: 0, new: 0, rest: '', body: [] })
      const hunk = hunks.at(-1) as Hunk
      hunk.body.push(line)
      if (!line.startsWith('+') && !line.startsWith('\\')) hunk.old += 1
      if (!line.startsWith('-') && !line.startsWith('\\')) hunk.new += 1
    }
    if (line.startsWith('-')) oldNo += 1
    else if (line.startsWith('+')) newNo += 1
    else if (!line.startsWith('\\')) {
      oldNo += 1
      newNo += 1
    }
  }
  // git starts an empty side at 0 (a new or a removed file).
  const at = (n: number, count: number) => (count === 0 ? Math.max(0, n - 1) : n)
  return hunks
    .filter(h => h.body.length)
    .flatMap(h => [`@@ -${at(h.oldAt, h.old)},${h.old} +${at(h.newAt, h.new)},${h.new} @@${h.rest}`, ...h.body])
    .join('\n')
}

// ── fitting text to the tab's width ──────────────────────────────────────────
// A terminal draws East Asian wide characters and most emoji two cells wide,
// and joiners and variation selectors none. Lines are cut to fit here, with
// an ellipsis, so nothing wraps by accident. Where terminals differ (a family
// joined by ZWJ is two cells in Ghostty and six in tmux), the larger count is
// taken: a line cut a little early is better than one that wraps.

// Signs among narrow ones that show as pictures by default, two cells wide:
// ✅ ❌ ✨ ⚡ ⭐ ⏳ and their kin.
const WIDE_SIGNS = new Set([
  0x231a, 0x231b, 0x23e9, 0x23ea, 0x23eb, 0x23ec, 0x23f0, 0x23f3, 0x25fd, 0x25fe, 0x2614, 0x2615, 0x2648, 0x2649, 0x264a, 0x264b, 0x264c, 0x264d,
  0x264e, 0x264f, 0x2650, 0x2651, 0x2652, 0x2653, 0x267f, 0x2693, 0x26a1, 0x26aa, 0x26ab, 0x26bd, 0x26be, 0x26c4, 0x26c5, 0x26ce, 0x26d4, 0x26ea,
  0x26f2, 0x26f3, 0x26f5, 0x26fa, 0x26fd, 0x2705, 0x270a, 0x270b, 0x2728, 0x274c, 0x274e, 0x2753, 0x2754, 0x2755, 0x2757, 0x2795, 0x2796, 0x2797,
  0x27b0, 0x27bf, 0x2b1b, 0x2b1c, 0x2b50, 0x2b55,
])

const isWide = (c: number) =>
  WIDE_SIGNS.has(c) ||
  (c >= 0x1100 && c <= 0x115f) ||
  (c >= 0x2e80 && c <= 0x303e) ||
  (c >= 0x3041 && c <= 0x33ff) ||
  (c >= 0x3400 && c <= 0x4dbf) ||
  (c >= 0x4e00 && c <= 0x9fff) ||
  (c >= 0xa000 && c <= 0xa4cf) ||
  (c >= 0xac00 && c <= 0xd7a3) ||
  (c >= 0xf900 && c <= 0xfaff) ||
  (c >= 0xfe30 && c <= 0xfe4f) ||
  (c >= 0xff00 && c <= 0xff60) ||
  (c >= 0xffe0 && c <= 0xffe6) ||
  // Every emoji block, 🟢 and the cards and tiles among them.
  (c >= 0x1f000 && c <= 0x1faff) ||
  (c >= 0x20000 && c <= 0x3fffd)

const isZeroWidth = (c: number) =>
  (c >= 0x300 && c <= 0x36f) || (c >= 0x200b && c <= 0x200f) || (c >= 0x20d0 && c <= 0x20ff) || (c >= 0xfe00 && c <= 0xfe0f) || (c >= 0xe0020 && c <= 0xe007f)

const cellsOf = (c: number) => (isZeroWidth(c) ? 0 : isWide(c) ? 2 : 1)

type Cluster = { text: string; cells: number }

/**
 * The text in the pieces a terminal draws as one: a sign with the marks,
 * variation selector and joined signs that follow it, so a cut never parts
 * them. A narrow sign followed by U+FE0F asks for its picture: two cells.
 */
function clusters(text: string): Cluster[] {
  const out: Cluster[] = []
  let isJoining = false
  for (const ch of text) {
    const c = ch.codePointAt(0) ?? 0
    const last = out.at(-1)
    if (last && (isJoining || isZeroWidth(c))) {
      last.text += ch
      if (c === 0xfe0f && last.cells === 1) last.cells = 2
      else last.cells += cellsOf(c)
      isJoining = c === 0x200d
      continue
    }
    out.push({ text: ch, cells: cellsOf(c) })
    isJoining = false
  }
  return out
}

/** How many terminal cells a text takes. */
export const cells = (text: string) => clusters(text).reduce((n, k) => n + k.cells, 0)

/** The text cut to `width` cells, an ellipsis at the end when cut. */
export function fit(text: string, width: number): string {
  if (cells(text) <= width) return text
  if (width <= 0) return ''
  let out = ''
  let used = 0
  for (const k of clusters(text)) {
    if (used + k.cells > width - 1) break
    out += k.text
    used += k.cells
  }
  return `${out}…`
}

/** The text cut to `width` cells in its middle: a path keeps its folder's start and its file's name. */
export function fitMiddle(text: string, width: number): string {
  if (cells(text) <= width) return text
  if (width <= 1) return fit(text, width)
  const parts = clusters(text)
  const room = width - 1
  let head = ''
  let tail = ''
  let used = 0
  let i = 0
  let j = parts.length - 1
  // The end keeps the file's whole name where it leaves room for a little of
  // the folder; otherwise it takes the larger half.
  const name = text.slice(text.lastIndexOf('/') + 1)
  const want = cells(name) <= room - 4 ? cells(name) : Math.ceil(room / 2) + 1
  while (i <= j) {
    const back = parts[j] as Cluster
    if (used + back.cells > room || used >= want) break
    tail = back.text + tail
    used += back.cells
    j -= 1
  }
  while (i <= j) {
    const front = parts[i] as Cluster
    if (used + front.cells > room) break
    head += front.text
    used += front.cells
    i += 1
  }
  return `${head}…${tail}`
}

/** A path as the tab shows it: control characters and line breaks made visible spaces. */
export const shownPath = (path: string) => plain(path.replace(/\n/g, '↵').replace(/\t/g, '→'), 600)

/**
 * A text broken into lines of at most `width` cells, at spaces where it can
 * be. A word longer than a line (a path, say) goes on over the next lines:
 * nothing of it is cut away.
 */
export function wrapWords(text: string, width: number): string[] {
  const room = Math.max(1, width)
  const lines: string[] = []
  let line = ''
  for (const word of text.split(' ').filter(Boolean)) {
    const next = line ? `${line} ${word}` : word
    if (cells(next) <= room) line = next
    else {
      if (line) lines.push(line)
      line = ''
      let used = 0
      for (const k of clusters(word)) {
        // A sign wider than the whole line still gets a line of its own.
        if (line && used + k.cells > room) {
          lines.push(line)
          line = ''
          used = 0
        }
        line += k.text
        used += k.cells
      }
    }
  }
  if (line) lines.push(line)
  return lines.length ? lines : ['']
}

/** As many of the parts as fit in `width` cells, joined by ` · `, first ones first. */
export function joinFitting(parts: readonly string[], width: number): string {
  let out = ''
  for (const part of parts) {
    const next = out ? `${out} · ${part}` : part
    if (cells(next) > width) return out || fit(part, width)
    out = next
  }
  return out
}
