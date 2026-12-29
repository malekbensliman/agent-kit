// The Files tab's pure logic: no `$`, so every rule here is tested by itself.
// git's porcelain becomes statuses, listings and folds become rows, tool calls
// become activity, and a row becomes text that fits its width exactly.

import type { FilesActivity, FilesEntry, FilesFolds, FilesGit, FilesListing, FilesStatus } from '../../types'
import { plain } from '../model'
import type { IconSet } from '../shared/icons'
import { secretFile, secretFolder as secretFolderWhy } from '../shared/secret-files'
import { coverTokens, findTokens } from '../shared/secrets'

// ── paths ──────────────────────────────────────────────────────────────────
// Paths are relative to the root, `/`-separated, '' for the root itself.

export const joinPath = (folder: string, name: string) => (folder ? `${folder}/${name}` : name)

export function parentOf(path: string): string {
  const at = path.lastIndexOf('/')
  return at < 0 ? '' : path.slice(0, at)
}

export const nameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1)

/** The folders above a path, the root's '' first; the path itself is not one. */
export function foldersAbove(path: string): string[] {
  const parts = path.split('/')
  return ['', ...parts.slice(1).map((_, i) => parts.slice(0, i + 1).join('/'))]
}

/** `.` and `..` folded and doubled slashes joined, by the text alone: no link is followed. */
export function foldPath(path: string): string {
  const isAbsolute = path.startsWith('/')
  const out: string[] = []
  for (const part of path.split('/')) {
    if (!part || part === '.') continue
    if (part !== '..') out.push(part)
    else if (out.length && out.at(-1) !== '..') out.pop()
    else if (!isAbsolute) out.push('..')
  }
  return (isAbsolute ? '/' : '') + out.join('/')
}

/** A tool's path relative to the root, or undefined when it names something outside it. */
export function underRoot(roots: readonly string[], cwd: string, path: string): string | undefined {
  if (!path) return undefined
  const abs = foldPath(path.startsWith('/') ? path : `${cwd}/${path}`)
  for (const root of roots) {
    const base = foldPath(root)
    if (!base) continue
    if (abs === base) return ''
    const head = base === '/' ? '/' : `${base}/`
    if (abs.startsWith(head)) return abs.slice(head.length)
  }
  return undefined
}

/**
 * How two spellings of one path are told to be the same. git hands names over
 * composed (NFC) and macOS may keep them decomposed; a caseless disk takes
 * `README` and `readme` for one file.
 */
export function keyOf(path: string, isCaseless: boolean): string {
  const composed = path.normalize('NFC')
  return isCaseless ? composed.toLowerCase() : composed
}

// ── git status ──────────────────────────────────────────────────────────────
// `git status --porcelain=v2 --branch -z`: every record ends in a NUL, so a
// name can hold spaces, quotes, newlines and any alphabet as it is.

export type ParsedStatus = Pick<FilesStatus, 'branch' | 'commit' | 'upstream' | 'ahead' | 'behind' | 'files' | 'dropped'>

/** What follows the first `count` fields of a record: its path, spaces and all. */
function afterFields(record: string, count: number): string {
  let at = 0
  for (let i = 0; i < count; i++) {
    at = record.indexOf(' ', at)
    if (at < 0) return ''
    at += 1
  }
  return record.slice(at)
}

/** Changed paths kept; past them only conflicts are, which must never go unseen. */
export const STATUS_KEEP = 20_000

export function parseStatus(text: string, keep = STATUS_KEEP): ParsedStatus {
  // No prototype: a file may be called `__proto__` or `constructor`, and is a key like any other.
  const files: Record<string, FilesGit> = Object.create(null)
  const out: ParsedStatus = { branch: '', commit: '', files, dropped: 0 }
  const records = text.split('\0')
  // Counted as they are added: asking the map for its size each time took the square of the files.
  let kept = 0
  let conflicts = 0
  const add = (path: string, git: FilesGit) => {
    if (!path) return
    const was = files[path]
    if (was) {
      // `git rm --cached` names one path twice, deleted from the index and untracked on disk: one entry says both.
      if (git.xy === '??' && was.xy !== '??') was.isUntracked = true
      else if (was.xy === '??' && git.xy !== '??') files[path] = { ...git, isUntracked: true }
      return
    }
    if (kept >= keep && !(isConflict(git.xy) && conflicts < keep)) {
      out.dropped += 1
      return
    }
    if (isConflict(git.xy)) conflicts += 1
    files[path] = git
    kept += 1
  }
  for (let i = 0; i < records.length; i++) {
    const record = records[i] ?? ''
    if (!record) continue
    if (record.startsWith('# ')) {
      const [name = '', ...rest] = record.slice(2).split(' ')
      const value = rest.join(' ')
      if (name === 'branch.oid') out.commit = value === '(initial)' ? '' : value.slice(0, 7)
      else if (name === 'branch.head') out.branch = value === '(detached)' ? '' : value
      else if (name === 'branch.upstream') out.upstream = value
      else if (name === 'branch.ab') {
        const ab = /^\+(\d+) -(\d+)$/.exec(value)
        if (ab) {
          out.ahead = Number(ab[1])
          out.behind = Number(ab[2])
        }
      }
      continue
    }
    // Only the first fields are looked at: splitting a whole record would cut a long name to pieces for nothing.
    const xy = record.slice(2, 4)
    const subField = record.slice(5, 9)
    const sub = subField.startsWith('S') ? { sub: subField } : {}
    if (record[0] === '1') add(afterFields(record, 8), { xy, ...sub })
    else if (record[0] === '2') {
      // A rename's path is followed by a record of its own: where it came from.
      const from = records[i + 1] ?? ''
      i += 1
      add(afterFields(record, 9), { xy, from, ...sub })
    } else if (record[0] === 'u') add(afterFields(record, 10), { xy, ...sub })
    else if (record[0] === '?') add(record.slice(2), { xy: '??' })
    else if (record[0] === '!') add(record.slice(2), { xy: '!!' })
  }
  return out
}

/**
 * Whether the branch's upstream is gone. git gives an upstream without counts
 * for that, and also before the first commit, when there is nothing to count:
 * only a commit tells the two apart.
 */
export const isUpstreamGone = (s: Pick<FilesStatus, 'upstream' | 'ahead' | 'commit'>) => Boolean(s.upstream && s.ahead === undefined && s.commit)

/** A path's own entry in a map of paths, never what every object carries (`constructor`, `toString`). */
export const entryIn = <T>(map: Readonly<Record<string, T>>, path: string): T | undefined => (Object.hasOwn(map, path) ? map[path] : undefined)

/** How bad a change is, for the mark a folded folder carries: the worst inside wins. */
export type Severity = 0 | 1 | 2 | 3 | 4

export const isConflict = (xy: string) => xy[0] === 'U' || xy[1] === 'U' || xy === 'AA' || xy === 'DD'

export type GitLook = {
  /** The two letters as drawn, `·` for unchanged, each with its theme color. */
  x: { text: string; color: string }
  y: { text: string; color: string }
  /** What it means, in words. */
  word: string
  severity: Severity
}

const SEVERITY_COLOR = ['inactive', 'success', 'warning', 'error', 'error'] as const

export const severityColor = (s: Severity) => SEVERITY_COLOR[s]

function subWords(sub: string | undefined): string {
  if (!sub) return ''
  const words = [sub[1] === 'C' && 'new commits', sub[2] === 'M' && 'changes inside', sub[3] === 'U' && 'new files inside'].filter(Boolean)
  return words.length ? `submodule: ${words.join(', ')}` : ''
}

/** How bad one path's change is, from its letters alone: asked for every changed path at every read, so it builds no words. */
export function severityOf(git: FilesGit): Severity {
  const [x = '.', y = '.'] = git.xy
  if (isConflict(git.xy)) return 4
  if (git.xy === '??') return 1
  if (git.xy === '!!') return 0
  return x === 'D' || y === 'D' ? 3 : y === 'M' || y === 'T' || y === 'R' || y === 'C' ? 2 : 1
}

/** A file's status as the tab draws it: git's two letters and plain words. */
export function gitLook(git: FilesGit, from = ''): GitLook {
  const [x = '.', y = '.'] = git.xy
  const letter = (c: string, color: string) => ({ text: c === '.' ? '·' : c, color: c === '.' ? 'inactive' : color })
  if (isConflict(git.xy)) return { x: letter(x, 'error'), y: letter(y, 'error'), word: 'conflict', severity: 4 }
  if (git.xy === '??') return { x: letter('?', 'success'), y: letter('?', 'success'), word: 'untracked', severity: 1 }
  if (git.xy === '!!') return { x: letter('!', 'inactive'), y: letter('!', 'inactive'), word: 'ignored', severity: 0 }
  const source = from ? ` from ${from}` : ''
  const staged: Record<string, string> = { A: 'added', D: 'deleted, staged', R: `renamed${source}`, C: `copied${source}`, T: 'type changed, staged', M: 'staged' }
  // The worktree renames or copies only a path added with intent (`git add -N`): the source is named there too.
  const worktree: Record<string, string> = { M: 'modified', D: 'deleted', T: 'type changed', A: 'added', R: `renamed${source}`, C: `copied${source}` }
  const said = subWords(git.sub) || [staged[x], worktree[y]].filter(Boolean).join(', then ')
  // Out of the index and still on disk: both of git's entries for the path, in one word.
  const word = [said, git.isUntracked && 'untracked on disk'].filter(Boolean).join(' · ')
  const severity = severityOf(git)
  return {
    x: letter(x, 'success'),
    y: git.isUntracked && y === '.' ? letter('?', 'success') : letter(y, y === 'D' ? 'error' : 'warning'),
    word: word || 'changed',
    severity,
  }
}

/** `deleted` and `modified` count the paths of those kinds, so that the worst inside is said in words and not by a color. */
export type Roll = { changed: number; worst: Severity; conflicts: number; deleted: number; modified: number }

/** What each folder holds, by its key: how many changed paths, the worst of them, the conflicts. */
export function rollup(files: Readonly<Record<string, FilesGit>>, isCaseless: boolean): Map<string, Roll> {
  const rolls = new Map<string, Roll>()
  for (const [path, git] of Object.entries(files)) {
    if (git.xy === '!!') continue
    const severity = severityOf(git)
    for (const folder of foldersAbove(path.replace(/\/$/, ''))) {
      const key = keyOf(folder, isCaseless)
      const roll = rolls.get(key) ?? { changed: 0, worst: 0, conflicts: 0, deleted: 0, modified: 0 }
      roll.changed += 1
      if (severity > roll.worst) roll.worst = severity
      if (severity === 4) roll.conflicts += 1
      else if (severity === 3) roll.deleted += 1
      else if (severity === 2) roll.modified += 1
      rolls.set(key, roll)
    }
  }
  return rolls
}

/** `changed` counts files, each once; the kinds count a file under each that it is (staged and modified, say). */
export type Counts = { conflicts: number; modified: number; deleted: number; staged: number; untracked: number; changed: number }

export function countStatus(files: Readonly<Record<string, FilesGit>>): Counts {
  const n: Counts = { conflicts: 0, modified: 0, deleted: 0, staged: 0, untracked: 0, changed: 0 }
  for (const { xy, isUntracked } of Object.values(files)) {
    if (isConflict(xy)) n.conflicts += 1
    else if (xy === '??') n.untracked += 1
    else if (xy !== '!!') {
      if (xy[0] !== '.') n.staged += 1
      if (xy[1] === 'D') n.deleted += 1
      else if (xy[1] !== '.') n.modified += 1
      if (isUntracked) n.untracked += 1
    }
    if (xy !== '!!' && !isConflict(xy)) n.changed += 1
  }
  return n
}

export type CountWord = { text: string; color: string }

/**
 * The counts as words, conflicts first, none that are zero: in full, in short
 * words, or for a narrow pane the conflicts and everything else together,
 * `dropped` (what git named past those kept) included.
 */
export function countWords(n: Counts, size: 'long' | 'short' | 'tiny' = 'long', dropped = 0): CountWord[] {
  const conflicts = { text: `${n.conflicts} ${n.conflicts === 1 ? 'conflict' : 'conflicts'}`, color: 'error' }
  if (size === 'tiny') {
    // Files, each once: a file both staged and modified is one file that changed. What was not kept counts too.
    const rest = n.changed + dropped
    return [...(n.conflicts ? [conflicts] : []), ...(rest ? [{ text: `${rest.toLocaleString('en-US')} ${n.conflicts ? 'more ' : ''}changed`, color: 'warning' }] : [])]
  }
  const parts: [number, string, string, string][] = [
    [n.modified, 'modified', 'mod', 'warning'],
    [n.deleted, 'deleted', 'del', 'error'],
    [n.staged, 'staged', 'staged', 'success'],
    [n.untracked, 'untracked', 'new', 'success'],
  ]
  return [...(n.conflicts ? [conflicts] : []), ...parts.filter(([count]) => count > 0).map(([count, long, short, color]) => ({ text: `${count} ${size === 'long' ? long : short}`, color }))]
}

/** The first line a unified diff says changed, on the new side. */
export function firstChange(diff: string): number | undefined {
  const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/m.exec(diff)
  // A hunk that only removes lines names the line before them: show from there.
  return hunk ? Math.max(1, Number(hunk[1])) : undefined
}

// ── activity ───────────────────────────────────────────────────────────────

/** Paths whose activity is kept; past them the oldest go, and touched only says so. */
export const ACTIVITY_KEEP = 1000

/** What a file tool does to the path it names. */
export const TOOL_KIND: Record<string, FilesActivity['kind']> = { Read: 'read', Edit: 'edit', MultiEdit: 'edit', NotebookEdit: 'edit', Write: 'write' }

/** A tool call on a path has started: it leads the list, marked running. */
export function noteStart(list: readonly FilesActivity[], start: Omit<FilesActivity, 'running'>, id: string): FilesActivity[] {
  const was = list.find(a => a.path === start.path)
  const now: FilesActivity = { ...start, running: [...(was?.running ?? []).filter(r => r !== id), id] }
  return [now, ...list.filter(a => a.path !== start.path)].slice(0, ACTIVITY_KEEP)
}

/**
 * The call has ended. Done, the path keeps it with the time it ended. Denied
 * or failed, it touched nothing: the path goes back to what it was before.
 */
export function noteEnd(list: readonly FilesActivity[], path: string, id: string, isDone: boolean, at: number, before?: FilesActivity): FilesActivity[] {
  return list.flatMap(a => {
    if (a.path !== path) return [a]
    const running = a.running.filter(r => r !== id)
    if (isDone) return [{ ...a, at, running }]
    if (running.length) return [{ ...a, running }]
    return before ? [{ ...before, running: [] }] : []
  })
}

/** Nothing of the main loop runs once its turn is over, whatever its calls said. */
export function settleRunning(list: readonly FilesActivity[]): FilesActivity[] {
  return list.map(a => (a.running.length ? { ...a, running: [] } : a))
}

/**
 * Paths a command changed, as git saw them: marked "changed by a command",
 * unless a file tool of Claude's touched them since (`since`), which says more.
 */
export function noteCommand(list: readonly FilesActivity[], paths: readonly string[], by: string, command: string, at: number, since: number): FilesActivity[] {
  const byTool = new Set(list.filter(a => a.kind !== 'command' && a.kind !== 'read' && a.at >= since).map(a => a.path))
  const fresh = paths.filter(p => !byTool.has(p)).map(path => ({ path, kind: 'command' as const, by, command, at, running: [] }))
  const changed = new Set(fresh.map(a => a.path))
  return [...fresh, ...list.filter(a => !changed.has(a.path))].slice(0, ACTIVITY_KEEP)
}

/**
 * What a command changed between two readings of git: a path that appeared,
 * whose worktree letter moved, or whose file has another time. A change of
 * the index alone (staging, a commit) changes no file and is left out.
 * `since` is when the earliest of the commands began.
 * `isBeforeOld`: the status compared with was read before the turn began. A change that
 * carries no time (a deletion, a file past those whose times are read) may then be the
 * person's own from between the turns, so it is nobody's to name.
 */
export function changedBetween(before: Readonly<Record<string, FilesGit>>, after: Readonly<Record<string, FilesGit>>, since = 0, isBeforeOld = false): string[] {
  const out: string[] = []
  for (const [path, now] of Object.entries(after)) {
    const was = entryIn(before, path)
    const isMoved = was
      ? was.xy[1] !== now.xy[1] || (was.mtimeMs !== undefined && now.mtimeMs !== undefined && was.mtimeMs !== now.mtimeMs)
      : now.xy[1] !== '.' || now.xy === '??'
    // A file last written before the command began (`since`) was not written by it, whenever git came to know of it.
    if (isMoved && !(now.mtimeMs !== undefined ? now.mtimeMs < since : isBeforeOld)) out.push(path)
  }
  return out
}

export type Age = { text: string; color: string; isDim: boolean }

/**
 * How long ago, in a few characters: `now`, `3m`, `2h`, `4d`. Nothing finer
 * than a minute: the tab is drawn again when an age crosses one, not every second.
 */
export function ago(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  if (s < 60) return 'now'
  if (s < 3600) return `${Math.floor(s / 60)}m`
  if (s < 86_400) return `${Math.floor(s / 3600)}h`
  return `${Math.floor(s / 86_400)}d`
}

/**
 * How long until the soonest of these times reads differently as an age: the
 * next minute it crosses, then the next hour, then the next day. Undefined for none.
 */
export function nextAgeChange(times: readonly number[], now: number): number | undefined {
  let soonest: number | undefined
  for (const t of times) {
    const age = Math.max(0, now - t)
    const unit = age < 3_600_000 ? 60_000 : age < 86_400_000 ? 3_600_000 : 86_400_000
    const left = unit - (age % unit)
    if (soonest === undefined || left < soonest) soonest = left
  }
  return soonest
}

/** Emphasis that fades as the work gets older: Claude's color, then plain, then dim. */
export function fade(a: FilesActivity, now: number): { color: string; isDim: boolean } {
  if (a.running.length) return { color: 'claude', isDim: false }
  const age = now - a.at
  if (age < 60_000) return { color: 'claude', isDim: false }
  if (age < 600_000) return { color: 'text', isDim: false }
  return { color: 'inactive', isDim: true }
}

const DOING = { read: 'reading', edit: 'editing', write: 'writing', command: 'running' } as const
const DONE = { read: 'read', edit: 'edited', write: 'wrote', command: 'changed' } as const

/**
 * The activity in words, long or short: `editing · Claude`, `edited 2m · reviewer`,
 * `changed by a command 1m`. `on` names the file, for a folder that holds it.
 */
export function activityWords(a: FilesActivity, now: number, size: 'long' | 'short', on = ''): string {
  const where = on ? ` ${on}` : ''
  const by = a.by && a.by !== 'Claude' ? a.by : ''
  const age = ago(now - a.at)
  const when = age === 'now' ? 'just now' : age
  if (a.running.length) return size === 'long' ? `${DOING[a.kind]}${where} · ${by || 'Claude'}` : DOING[a.kind]
  if (size === 'short') return `${DONE[a.kind]} ${when}`
  const what = a.kind === 'command' ? 'changed by a command' : DONE[a.kind]
  return `${what}${where} ${when}${by ? ` · ${by}` : ''}`
}

// ── folding ─────────────────────────────────────────────────────────────────

/** Names the tree never descends into by itself, whatever Claude's work touches. */
export const HEAVY = new Set(['node_modules', '.git'])

/** Whether Claude's work may open a folder: never a heavy, ignored or nested repository. */
export const canAutoOpen = (entry: Pick<FilesEntry, 'name' | 'isIgnored' | 'repo'> | undefined) =>
  !entry || (!HEAVY.has(entry.name) && !entry.isIgnored && !entry.repo)

/**
 * The folders Claude's work keeps open: those above every path it works on.
 * Folding by itself, the set is just those; without it, they gather.
 */
export function foldsForWork(folds: FilesFolds, working: readonly string[], isAutoCollapse: boolean, isCaseless: boolean): FilesFolds {
  const wanted = new Set(working.flatMap(path => foldersAbove(path).slice(1)).map(f => keyOf(f, isCaseless)))
  const auto = isAutoCollapse ? [...wanted] : [...new Set([...folds.auto, ...wanted])]
  const isSame = auto.length === folds.auto.length && auto.every(k => folds.auto.includes(k))
  return isSame ? folds : { ...folds, auto }
}

/** The person's press on a folder: it stays as they leave it, whatever Claude's work does. */
export function toggleFold(folds: FilesFolds, key: string, isOpenNow: boolean): FilesFolds {
  return { ...folds, hand: { ...folds.hand, [key]: !isOpenNow } }
}

// ── the tree ────────────────────────────────────────────────────────────────

export type Row = {
  /** The Button's key: the row's path, so a redraw finds it again. */
  key: string
  /** The path, as the disk spells it; for a folded chain, its first folder. */
  path: string
  /** For a folder: the last folder of its chain, whose contents follow it. */
  inner?: string
  /** For a folder: every folder of its chain, the first one first. */
  chain?: string[]
  depth: number
  kind: 'dir' | 'file' | 'link' | 'gone' | 'more' | 'note'
  /** What is drawn for its name: cleaned, a chain joined (`src/app/api`). */
  label: string
  isOpen?: boolean
  isIgnored?: boolean
  guard?: string
  repo?: FilesEntry['repo']
  isGitData?: boolean
  git?: FilesGit
  roll?: Roll
  /** git named more paths than were kept: what the folder holds is that many at least. */
  isPartial?: boolean
  activity?: FilesActivity
  /** Activity inside a folder, named by the file it is on. */
  inside?: { activity: FilesActivity; name: string }
  leads?: FilesEntry['leads']
  target?: string
  /** When a file last changed on disk. */
  mtimeMs?: number
  /** For `note` and `more` rows: what they say; `isError` marks a failure. */
  note?: string
  isError?: boolean
}

export type TreeInput = {
  listings: Readonly<Record<string, FilesListing>>
  status: FilesStatus | null
  folds: FilesFolds
  home: string
  activity: readonly FilesActivity[]
  isTouchedOnly: boolean
  isCaseless: boolean
  /** Folders being read now, by key. */
  reading: readonly string[]
  now: number
}

export type Tree = { rows: Row[]; hidden: number }

const cleanNames = new Map<string, string>()

// What draws nothing, or turns the text around it: told by what a character
// is, never by a list, since a list is always one character short. Tag
// characters can spell a whole sentence unseen. The braille blank is a sign
// by its property and a space to the eye. An emoji's own selector stays where
// it follows a pictograph, which it only makes wider.
const HIDDEN_CLASS = String.raw`(?<!\p{Extended_Pictographic})[\ufe0e\ufe0f]|(?![\ufe0e\ufe0f])[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800]`
const HIDDEN = new RegExp(HIDDEN_CLASS, 'u')
const HIDDEN_ALL = new RegExp(HIDDEN_CLASS, 'gu')

/** Whether a text holds a character that draws nothing or turns the text around. */
export const hasHidden = (text: string) => HIDDEN.test(text)

// An escape sequence as a terminal reads it: a color code, a title, a lone two-byte one.
const ESCAPE_ALL = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)?|\u001b[@-_]/g

/**
 * A text with its credentials covered, also one that an unseen character or a
 * color code splits in two: no shape fits the halves, and cleaning would draw
 * both with a space between. Covered before it is cleaned, never after.
 */
export function coverSeen(text: string): string {
  const bare = text.replace(ESCAPE_ALL, '').replace(HIDDEN_ALL, '')
  const covered = coverTokens(bare)
  return covered === bare ? coverTokens(text) : covered
}

/** A name from disk as it may be drawn: no control, escape, direction mark or character that draws nothing, no credential. */
export function displayName(name: string): string {
  let shown = cleanNames.get(name)
  if (shown === undefined) {
    shown = plain(coverSeen(name).replace(HIDDEN_ALL, ' '), 1024) || '?'
    // Room for more names than the tree keeps of one folder many times over: emptied sooner, a large folder cleaned its names again at every draw.
    if (cleanNames.size > 60_000) cleanNames.clear()
    cleanNames.set(name, shown)
  }
  return shown
}

const orderKeys = new Map<string, string[]>()

/** A name as its order reads it: lowercase, cut at its numbers. Made once for a name, not at every comparison or every draw. */
function orderKey(name: string): string[] {
  let key = orderKeys.get(name)
  if (!key) {
    key = name.toLowerCase().split(/(\d+)/)
    if (orderKeys.size > 60_000) orderKeys.clear()
    orderKeys.set(name, key)
  }
  return key
}

function compareKeys(pa: readonly string[], pb: readonly string[], a: string, b: string): number {
  for (let i = 0; i < Math.min(pa.length, pb.length); i++) {
    const x = pa[i] ?? ''
    const y = pb[i] ?? ''
    if (x === y) continue
    if (i % 2 === 1) return Number(x) - Number(y) || x.length - y.length
    return x < y ? -1 : 1
  }
  return pa.length - pb.length || (a < b ? -1 : a > b ? 1 : 0)
}

// ── programs a repository's config names ────────────────────────────────────

/**
 * One line of `git config --show-scope -z --list`: where it was set, the filter it belongs to,
 * what it says. `part` is `extension` for what git-lfs reads as a setting of its own
 * (`lfs.extension.<name>.…`): a program that it starts for every file it cleans.
 */
export type FilterSetting = { scope: string; name: string; part: string; value: string }

/** The scopes that are the person's own in any repository: the machine's, their account's, the command line. Every other is the repository's, also one git names in a word not known here. */
export const PERSON_SCOPES: readonly string[] = ['system', 'global', 'command']

/**
 * git's answer, `scope NUL key LF value NUL` over and over, as settings of filters. git-lfs reads
 * its settings in a way of its own, which is not imitated here. It tells no capitals apart
 * (`[lfs "Extension.x"]`) and folds letters outside ASCII (`İ`, U+0130, becomes `i`), so any key
 * of its own with such a sign counts as an extension. And it reads git's list line by line, so a
 * value with a line break in it can hold a second setting: whatever its key, it counts as one too.
 */
export function parseFilters(text: string): FilterSetting[] {
  const fields = text.split('\0')
  const out: FilterSetting[] = []
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const [scope = '', body = ''] = [fields[i], fields[i + 1]]
    const cut = body.indexOf('\n')
    const key = cut < 0 ? body : body.slice(0, cut)
    const value = cut < 0 ? 'true' : body.slice(cut + 1)
    const found = /^filter\.(.*)\.(clean|smudge|process|required)$/is.exec(key)
    if (found) out.push({ scope, name: found[1]!, part: found[2]!.toLowerCase(), value })
    // eslint-disable-next-line no-control-regex
    if (/^lfs\.extension\./i.test(key) || (/^lfs\./i.test(key) && /[^\u0000-\u007f]/.test(key)) || value.includes('\n')) out.push({ scope, name: key, part: 'extension', value })
  }
  return out
}

// What git-lfs and git-crypt write for themselves, to the letter: programs the person installed, not the repository's.
const OWN_FILTERS: Readonly<Record<string, RegExp>> = {
  clean: /^(?:git-lfs clean -- %f|"?git-crypt"? clean)$/,
  smudge: /^(?:git-lfs smudge -- %f|"?git-crypt"? smudge)$/,
  process: /^git-lfs filter-process$/,
}
// git-crypt's alone: it starts nothing that a repository's config names.
const CRYPT_FILTERS: Readonly<Record<string, RegExp>> = { clean: /^"?git-crypt"? clean$/, smudge: /^"?git-crypt"? smudge$/ }

/**
 * The options that switch off the filters a repository's own config sets, for
 * a repository that is not the session's: `persons` are the scopes that count
 * as the person's, and every other is the repository's. A filter whose every
 * command is git-lfs's or git-crypt's own stays, with one exception: git-lfs
 * starts the programs that `lfs.extension.<name>.clean` names, and it runs
 * under more commands than can be listed (`git lfs clean %f` of an old
 * install, a script around it). So where the repository sets any extension,
 * every filter is off but git-crypt's own, whoever set it. `why` when a name can't be given on a command line as git
 * holds it: then nothing is read, since the filter would run.
 */
export function filterFence(settings: readonly FilterSetting[], persons: readonly string[] = PERSON_SCOPES): { args: string[]; off: string[] } | { why: string } {
  const off = new Set<string>()
  const isTheirs = (s: FilterSetting) => !persons.includes(s.scope)
  const hasExtension = settings.some(s => s.part === 'extension' && isTheirs(s))
  for (const s of settings) {
    if (s.part === 'required' || s.part === 'extension') continue
    if (isTheirs(s) && !OWN_FILTERS[s.part]?.test(s.value)) off.add(s.name)
    else if (hasExtension && !CRYPT_FILTERS[s.part]?.test(s.value)) off.add(s.name)
  }
  const args: string[] = []
  for (const name of off) {
    // `-c key=value` splits at the first `=`, and a line break can't stand in a key at all.
    // U+FFFD stands where git's bytes were no text: the name given back to git would be another
    // one, and its filter would stay on.
    if (/[=\n\r\0\ufffd]/.test(name) || !name) return { why: 'this folder\'s own git config names a filter the tab can\'t switch off, so git is not asked' }
    args.push('-c', `filter.${name}.clean=`, '-c', `filter.${name}.smudge=`, '-c', `filter.${name}.process=`, '-c', `filter.${name}.required=false`)
  }
  return { args, off: [...off] }
}

/** Names in the order people expect: numbers by value, case aside. */
export function compareNames(a: string, b: string): number {
  return a === b ? 0 : compareKeys(orderKey(a), orderKey(b), a, b)
}

/**
 * The first `keep` entries of a folder in the tree's order, folders first.
 * A folder far larger than what is kept is not sorted whole: files are left
 * out when the folders alone fill it, and the rest is cut by a plain
 * comparison of names first, which costs a fraction of the order people read.
 */
export function firstInOrder<T extends { name: string; kind: string }>(all: readonly T[], keep: number): T[] {
  const sorted = (list: readonly T[]) =>
    list
      .map(e => ({ e, k: orderKey(e.name) }))
      .sort((a, b) => compareKeys(a.k, b.k, a.e.name, b.e.name))
      .map(x => x.e)
  const folders = all.filter(e => e.kind === 'dir')
  const files = all.filter(e => e.kind !== 'dir')
  if (all.length <= keep * 2) return [...sorted(folders), ...sorted(files)].slice(0, keep)
  // Far more than are kept. With every run of digits padded to one length, and a mark before it
  // that sorts below every character a name can hold (so `f1` stands before `f.x`, as a shorter
  // piece of text does in `compareKeys`), the plain order of strings is the order people read but
  // for ties: its first names, twice as many as wanted, hold them.
  const head = (list: T[], n: number) => {
    if (n <= 0) return []
    if (list.length <= n * 2) return sorted(list).slice(0, n)
    const plainly = list.map(e => ({ e, k: e.name.toLowerCase().replace(/\d+/g, d => `\0${d.padStart(20, '0')}`) })).sort((a, b) => (a.k < b.k ? -1 : a.k > b.k ? 1 : 0))
    return sorted(plainly.slice(0, n * 2).map(x => x.e)).slice(0, n)
  }
  const first = head(folders, keep)
  return [...first, ...head(files, keep - first.length)]
}

/**
 * Why the disk refused, in a person's words: the engine's own prefix
 * (`cockpit: $.fs.list: `) taken off, and the usual codes said plainly.
 */
export function whyInWords(why: string): string {
  const text = why.replace(/^(?:[\w-]+: )?\$\.[\w.]+: /, '')
  const code = /\b(EACCES|EPERM|ENOENT|ENOTDIR|ELOOP|EMFILE|ENAMETOOLONG)\b/.exec(text)?.[1]
  const words: Record<string, string> = {
    EACCES: 'permission denied',
    EPERM: 'not permitted',
    ENOENT: GONE,
    ENOTDIR: 'it is not a folder',
    ELOOP: 'its links lead in a circle',
    EMFILE: 'too many files are open',
    ENAMETOOLONG: 'its name is too long',
  }
  return code ? words[code]! : text
}

type Child = { name: string; isDir: boolean; entry?: FilesEntry; isGhost: boolean }

const isFolderEntry = (e: FilesEntry) => e.kind === 'dir'

const NO_FILES: Readonly<Record<string, FilesGit>> = Object.freeze({})

/** What an open folder says before anything listed it; a read looks for these. */
export const NOT_READ = 'not read yet'

/** The rows of the tree, folders first, each folder's rows after it while it is open. */
export function buildTree(input: TreeInput): Tree {
  const rows = treeRows(input, input.isTouchedOnly)
  if (!input.isTouchedOnly) return { rows, hidden: 0 }
  // Touched only says how many rows the whole tree would show that it hides.
  const same = (r: Row) => keyOf(r.path, input.isCaseless)
  const shown = new Set(rows.map(same))
  const whole = treeRows(input, false)
  const hidden = whole.filter(r => (r.kind === 'file' || r.kind === 'dir' || r.kind === 'link' || r.kind === 'gone') && !shown.has(same(r))).length
  return { rows, hidden }
}

/**
 * A file's row, its name cleaned only when something reads its label. A long
 * tree builds every row and draws those in view: cleaning 30,000 names for
 * the sixty that show took most of a second.
 */
function lazyLabel(row: Omit<Row, 'label'>, name: string): Row {
  let label: string | undefined
  return Object.defineProperty(row, 'label', { enumerable: true, get: () => (label ??= displayName(name)) }) as Row
}

/**
 * The same for the lock of a row no listing judged (a file git or Claude
 * names in a folder not read yet): its name is looked at when it is drawn.
 */
function lazyGuard(row: Row, path: string): Row {
  let guard: string | undefined | null = null
  return Object.defineProperty(row, 'guard', { enumerable: true, get: () => (guard === null ? (guard = secretReason(path)) : guard) })
}

type Kid = { name: string; isDir: boolean }

/** What a tree is built from that git's answer alone decides. */
type Prep = { rolls: Map<string, Roll>; gitByKey: Map<string, { path: string; git: FilesGit }>; kids: Map<string, Map<string, Kid>> }

/** Notes a path under each folder above it, in a map of children by folder. */
function addKids(kids: Map<string, Map<string, Kid>>, path: string, isDir: boolean, key: (path: string) => string) {
  const parts = path.replace(/\/$/, '').split('/')
  let folder = ''
  parts.forEach((name, i) => {
    const folderKey = key(folder)
    let at = kids.get(folderKey)
    if (!at) kids.set(folderKey, (at = new Map()))
    folder = joinPath(folder, name)
    const childKey = key(folder)
    const isChildDir = i < parts.length - 1 || isDir
    const was = at.get(childKey)
    if (!was || (isChildDir && !was.isDir)) at.set(childKey, { name, isDir: isChildDir })
  })
}

// The last one made. A running row is drawn six times a second from the same
// status, and with 20,000 changed files making this is most of a frame.
let prepared: { files: object; isCaseless: boolean; prep: Prep } | undefined

function prepare(files: Readonly<Record<string, FilesGit>>, isCaseless: boolean): Prep {
  if (prepared && prepared.files === files && prepared.isCaseless === isCaseless) return prepared.prep
  const key = (path: string) => keyOf(path, isCaseless)
  const gitByKey = new Map(Object.entries(files).map(([path, git]) => [key(path.replace(/\/$/, '')), { path, git }]))
  // Every changed path, by the folder it stands in: the touched tree, and the rows a stale listing does not have yet.
  const kids = new Map<string, Map<string, Kid>>()
  for (const [path, git] of Object.entries(files)) if (git.xy !== '!!') addKids(kids, path, path.endsWith('/'), key)
  const prep = { rolls: rollup(files, isCaseless), gitByKey, kids }
  prepared = { files, isCaseless, prep }
  return prep
}

/**
 * The children git names and those Claude touched, by folder. Claude's are
 * few and change at every call, so they are laid over git's, which are kept.
 */
function kidsWith(fromGit: Map<string, Map<string, Kid>>, activity: readonly FilesActivity[], isCaseless: boolean): (folderKey: string) => Map<string, Kid> | undefined {
  if (!activity.length) return folderKey => fromGit.get(folderKey)
  const key = (path: string) => keyOf(path, isCaseless)
  const touched = new Map<string, Map<string, Kid>>()
  for (const a of activity) if (a.path) addKids(touched, a.path, false, key)
  const merged = new Map<string, Map<string, Kid>>()
  return folderKey => {
    const own = touched.get(folderKey)
    const base = fromGit.get(folderKey)
    if (!own) return base
    if (!base) return own
    let both = merged.get(folderKey)
    if (!both) {
      both = new Map(base)
      for (const [k, kid] of own) {
        const was = both.get(k)
        if (!was || (kid.isDir && !was.isDir)) both.set(k, kid)
      }
      merged.set(folderKey, both)
    }
    return both
  }
}

/**
 * A path's status wherever its row is, drawn or folded away: its own entry, by
 * its key, or "untracked" for what stands inside a folder git names as untracked.
 */
export function gitFor(files: Readonly<Record<string, FilesGit>>, isCaseless: boolean, path: string): FilesGit | undefined {
  const { gitByKey } = prepare(files, isCaseless)
  const own = gitByKey.get(keyOf(path, isCaseless))
  if (own) return own.git
  return foldersAbove(path).some(f => f && gitByKey.get(keyOf(f, isCaseless))?.git.xy === '??') ? UNTRACKED_INSIDE : undefined
}

// A listing's entries by key, made once for each listing: looking a name up
// by reading the whole folder took the square of its files.
const entryMaps = [new WeakMap<FilesListing, Map<string, FilesEntry>>(), new WeakMap<FilesListing, Map<string, FilesEntry>>()] as const

function entriesByKey(listing: FilesListing, isCaseless: boolean): Map<string, FilesEntry> {
  const maps = entryMaps[isCaseless ? 1 : 0]
  let map = maps.get(listing)
  if (!map) {
    map = new Map(listing.entries.map(e => [keyOf(e.name, isCaseless), e]))
    maps.set(listing, map)
  }
  return map
}

/** What a folder's own listing could not be read for when the folder is no longer there. */
export const GONE = 'it is gone'

/** What stands inside an untracked folder: git names the folder alone, and all of it is untracked. */
const UNTRACKED_INSIDE: FilesGit = { xy: '??' }

function treeRows(input: TreeInput, isTouchedOnly: boolean): Row[] {
  const { listings, status, folds, isCaseless, now } = input
  const key = (path: string) => keyOf(path, isCaseless)
  const files = status?.kind === 'repo' ? status.files : NO_FILES
  const isPartial = status?.kind === 'repo' && status.dropped > 0
  const { rolls, gitByKey, kids: fromGit } = prepare(files, isCaseless)
  const kidsAt = kidsWith(fromGit, input.activity, isCaseless)
  const activityByKey = new Map(input.activity.map(a => [key(a.path), a]))
  const home = new Set(input.home ? foldersAbove(input.home).concat(input.home).map(key) : [])
  const reading = new Set(input.reading)
  const auto = new Set(folds.auto)

  // Running activity, and the latest of the last ten minutes, inside each folder.
  const inside = new Map<string, { activity: FilesActivity; name: string }>()
  for (const a of input.activity) {
    if (!a.running.length && now - a.at > 600_000) continue
    for (const folder of foldersAbove(a.path)) {
      const at = inside.get(key(folder))
      if (!at || (a.running.length && !at.activity.running.length)) inside.set(key(folder), { activity: a, name: nameOf(a.path) })
    }
  }

  const entryOf = (folder: string, name: string): FilesEntry | undefined => {
    const listing = entryIn(listings, key(folder))
    return listing ? entriesByKey(listing, isCaseless).get(key(name)) : undefined
  }

  function childrenOf(folder: string): Child[] {
    const fk = key(folder)
    const listing = entryIn(listings, fk)
    const extra = kidsAt(fk)
    if (isTouchedOnly) {
      return [...(extra?.values() ?? [])].map(k => {
        const entry = entryOf(folder, k.name)
        return { name: entry?.name ?? k.name, isDir: entry ? isFolderEntry(entry) : k.isDir, entry, isGhost: !entry }
      })
    }
    const listed: Child[] = (listing?.entries ?? []).map(e => ({ name: e.name, isDir: isFolderEntry(e), entry: e, isGhost: false }))
    if (!extra?.size) return listed
    const names = listing ? entriesByKey(listing, isCaseless) : undefined
    const ghosts: Child[] = [...extra.values()].filter(k => !names?.has(key(k.name))).map(k => ({ name: k.name, isDir: k.isDir, isGhost: true }))
    return ghosts.length ? [...listed, ...ghosts] : listed
  }

  const isOpen = (path: string, entry: FilesEntry | undefined) => {
    // Touched only opens every folder that holds something touched; an untracked folder alone holds nothing known.
    if (isTouchedOnly) return (kidsAt(key(path))?.size ?? 0) > 0
    const k = key(path)
    const hand = entryIn(folds.hand, k)
    if (hand !== undefined) return hand
    return home.has(k) || (auto.has(k) && canAutoOpen(entry))
  }

  const out: Row[] = []
  function walk(folder: string, depth: number, under?: FilesGit) {
    const fk = key(folder)
    const listing = entryIn(listings, fk)
    if (!isTouchedOnly) {
      if (!listing) {
        out.push({ key: `note:${folder}`, path: folder, depth, kind: 'note', label: '', note: reading.has(fk) ? 'reading…' : NOT_READ })
        return
      }
      if (listing.why) {
        // A folder that is gone still has the files git names under it: they are drawn, each as deleted, and say it.
        const known = kidsAt(fk)?.size ?? 0
        if (!(known && listing.why === GONE)) out.push({ key: `note:${folder}`, path: folder, depth, kind: 'note', label: '', note: `can't read: ${listing.why}`, isError: true })
        if (!known) return
      }
    }
    // A listing comes sorted, so checking costs less than sorting again; rows it lacks need their places.
    // Each name is cut into its order's pieces once, not at every comparison.
    const byOrder = (a: Child, b: Child) => Number(b.isDir) - Number(a.isDir) || compareKeys(orderKey(a.name), orderKey(b.name), a.name, b.name)
    const listed = childrenOf(folder)
    const isSorted = listed.every((c, i) => i === 0 || byOrder(listed[i - 1]!, c) <= 0)
    const children = isSorted ? listed : [...listed].sort(byOrder)
    for (const child of children) {
      const path = joinPath(folder, child.name)
      const k = key(path)
      const own = gitByKey.get(k)
      // Inside an untracked folder everything is untracked, but what git ignores.
      const git = own?.git ?? (under && !child.entry?.isIgnored ? under : undefined)
      if (child.isDir) {
        // A folder with one folder inside reads as one row, `src/app/api`.
        let inner = path
        const chain = [path]
        let label = displayName(child.name)
        let innerEntry = child.entry
        for (let i = 0; i < 12; i++) {
          if (!innerEntry ? false : innerEntry.repo || innerEntry.isIgnored || HEAVY.has(innerEntry.name)) break
          const sole = isTouchedOnly ? [...(kidsAt(key(inner))?.values() ?? [])] : (entryIn(listings, key(inner))?.entries ?? [])
          if (sole.length !== 1 || gitByKey.has(key(inner))) break
          const only = sole[0]!
          const isOnlyDir = 'isDir' in only ? only.isDir : only.kind === 'dir'
          if (!isOnlyDir) break
          // A change git or Claude knows of beside the one folder, not listed yet, is a second child.
          const onlyKey = key(joinPath(inner, only.name))
          if (!isTouchedOnly && [...(kidsAt(key(inner))?.keys() ?? [])].some(k => k !== onlyKey)) break
          // An ignored folder, a heavy one or a repository of its own keeps a row of its own.
          const next = 'kind' in only ? only : entryOf(inner, only.name)
          if (next && (next.repo || next.isIgnored || HEAVY.has(next.name))) break
          inner = joinPath(inner, only.name)
          chain.push(inner)
          label += `/${displayName(only.name)}`
          innerEntry = next
        }
        const open = isOpen(path, child.entry)
        const entry = child.entry
        out.push({
          key: `row:${path}`,
          path,
          inner,
          chain,
          depth,
          kind: 'dir',
          label,
          isOpen: open,
          isIgnored: entry?.isIgnored,
          repo: entry?.repo,
          isGitData: child.name === '.git',
          git,
          roll: rolls.get(key(inner)) ?? rolls.get(k),
          ...(isPartial ? { isPartial } : {}),
          inside: open ? undefined : (inside.get(key(inner)) ?? inside.get(k)),
        })
        // Claude's work never opens a repository of its own (canAutoOpen): open, the person opened it.
        if (open) walk(inner, depth + 1, git?.xy === '??' ? UNTRACKED_INSIDE : undefined)
        continue
      }
      const entry = child.entry
      const isGone = child.isGhost && own !== undefined && (own.git.xy[0] === 'D' || own.git.xy[1] === 'D')
      const row = lazyLabel(
        {
          key: `row:${path}`,
          path,
          depth,
          kind: isGone ? 'gone' : entry?.kind === 'link' ? 'link' : 'file',
          isIgnored: entry?.isIgnored,
          // A listed file was judged as it was listed, by its name, where it leads and the rules.
          guard: entry?.guard,
          git,
          activity: activityByKey.get(k),
          leads: entry?.leads,
          target: entry?.target,
          ...(entry?.kind === 'file' && entry.mtimeMs ? { mtimeMs: entry.mtimeMs } : {}),
        },
        child.name,
      )
      out.push(entry ? row : lazyGuard(row, path))
    }
    if (!isTouchedOnly && listing?.more) {
      out.push({ key: `more:${folder}`, path: folder, depth, kind: 'more', label: '', note: `${listing.more.toLocaleString('en-US')} more not listed` })
    }
    // What the listing could not find out, each on a row of its own: a mark that is missing must not read as "nothing here".
    if (!isTouchedOnly && listing) {
      const unknown = [...(listing.ignoreWhy ? [`ignored files not marked: ${listing.ignoreWhy}`] : []), ...(listing.skipped ?? [])]
      unknown.forEach((note, i) => out.push({ key: `note:${folder}:${i}`, path: folder, depth, kind: 'note', label: '', note }))
    }
  }
  walk('', 0)
  return out
}

// ── what a row says, to its width ───────────────────────────────────────────

// Emoji that terminals draw two cells wide by themselves, outside the blocks
// below: ⌚ ⏩ ⏰ ⏳ ◽ ☔ ♈ ♿ ⚓ ⚡ ⚪ ⚽ ⛄ ⛎ ⛔ ⛪ ⛲ ⛵ ⛺ ⛽ ✅ ✊ ✨ ❌ ❎ ❓ ❗ ➕ ➰ ➿ ⬛ ⭐ ⭕, as pairs of first and last.
const WIDE_SIGNS = [
  0x231a, 0x231b, 0x23e9, 0x23ec, 0x23f0, 0x23f0, 0x23f3, 0x23f3, 0x25fd, 0x25fe, 0x2614, 0x2615, 0x2648, 0x2653, 0x267f, 0x267f, 0x2693, 0x2693, 0x26a1, 0x26a1,
  0x26aa, 0x26ab, 0x26bd, 0x26be, 0x26c4, 0x26c5, 0x26ce, 0x26ce, 0x26d4, 0x26d4, 0x26ea, 0x26ea, 0x26f2, 0x26f3, 0x26f5, 0x26f5, 0x26fa, 0x26fa, 0x26fd, 0x26fd,
  0x2705, 0x2705, 0x270a, 0x270b, 0x2728, 0x2728, 0x274c, 0x274c, 0x274e, 0x274e, 0x2753, 0x2755, 0x2757, 0x2757, 0x2795, 0x2797, 0x27b0, 0x27b0, 0x27bf, 0x27bf,
  0x2b1b, 0x2b1c, 0x2b50, 0x2b50, 0x2b55, 0x2b55, 0x1f004, 0x1f004, 0x1f0cf, 0x1f0cf, 0x1f18e, 0x1f18e, 0x1f191, 0x1f19a, 0x1f200, 0x1f202, 0x1f210, 0x1f23b,
  0x1f240, 0x1f248, 0x1f250, 0x1f251, 0x1f260, 0x1f265, 0x1f7e0, 0x1f7eb, 0x1f7f0, 0x1f7f0,
] as const

/** Cells a character takes in a terminal by itself: none for marks that join, two for wide ones. */
function charCells(c: number): 0 | 1 | 2 {
  if (c < 0x300) return 1
  if (
    c === 0x200d ||
    (c >= 0x300 && c <= 0x36f) ||
    (c >= 0x1ab0 && c <= 0x1aff) ||
    (c >= 0x1dc0 && c <= 0x1dff) ||
    (c >= 0x200b && c <= 0x200f) ||
    (c >= 0x20d0 && c <= 0x20ff) ||
    (c >= 0xfe00 && c <= 0xfe0f) ||
    (c >= 0x1f3fb && c <= 0x1f3ff) ||
    (c >= 0xe0000 && c <= 0xe01ef)
  )
    return 0
  if (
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
    (c >= 0x1f300 && c <= 0x1f64f) ||
    (c >= 0x1f680 && c <= 0x1f6ff) ||
    (c >= 0x1f900 && c <= 0x1f9ff) ||
    (c >= 0x1fa70 && c <= 0x1faff) ||
    (c >= 0x20000 && c <= 0x3fffd)
  )
    return 2
  if (c >= 0x231a && c <= 0x1f7f0) for (let i = 0; i < WIDE_SIGNS.length; i += 2) if (c >= WIDE_SIGNS[i]! && c <= WIDE_SIGNS[i + 1]!) return 2
  return 1
}

/**
 * A text as the pieces a terminal draws, each with its cells. A mark joins the
 * character before it; U+FE0F asks for that character's picture, two cells
 * wide (❤️); and characters joined by U+200D draw as one picture (👨‍👩‍👧).
 * A cut is made between pieces, never inside one.
 */
function pieces(text: string): { text: string; cells: number }[] {
  const out: { text: string; cells: number }[] = []
  let isJoined = false
  for (const ch of text) {
    const c = ch.codePointAt(0) ?? 0
    const last = out[out.length - 1]
    const w = charCells(c)
    if (last && (w === 0 || isJoined)) {
      last.text += ch
      if (c === 0xfe0f && last.cells === 1) last.cells = 2
      isJoined = c === 0x200d
      continue
    }
    out.push({ text: ch, cells: w })
    isJoined = false
  }
  return out
}

const isNarrowAscii = (text: string) => /^[\x20-\x7e]*$/.test(text)

export function cellWidth(text: string): number {
  if (isNarrowAscii(text)) return text.length
  let n = 0
  for (const p of pieces(text)) n += p.cells
  return n
}

/** The first `width` cells of a text, never half a wide character or half a joined one. */
export function headCells(text: string, width: number): string {
  if (isNarrowAscii(text)) return text.slice(0, Math.max(0, width))
  let n = 0
  let out = ''
  for (const p of pieces(text)) {
    if (n + p.cells > width) break
    n += p.cells
    out += p.text
  }
  return out
}

function tailCells(text: string, width: number): string {
  const all = pieces(text)
  let n = 0
  let at = all.length
  while (at > 0) {
    const w = all[at - 1]!.cells
    if (n + w > width) break
    n += w
    at -= 1
  }
  return all
    .slice(at)
    .map(p => p.text)
    .join('')
}

/** A text cut to its width at the end, with an ellipsis. */
export function cutEnd(text: string, width: number): string {
  if (cellWidth(text) <= width) return text
  return width <= 0 ? '' : `${headCells(text, width - 1)}…`
}

/**
 * A sentence on up to `most` lines of `width` cells, broken between words: why
 * something was not done is read whole, where one line would cut it off. Only
 * the last line is cut, with an ellipsis; a word longer than a line is cut too.
 */
export function wrapCells(text: string, width: number, most: number): string[] {
  const lines: string[] = []
  let now = ''
  const words = text.split(' ').filter(Boolean)
  for (let at = 0; at < words.length; at++) {
    const joined = now ? `${now} ${words[at]}` : words[at]!
    if (cellWidth(joined) <= width) now = joined
    else if (lines.length === most - 1) return [...lines, cutEnd(joined, width)]
    else {
      if (now) lines.push(now)
      now = ''
      if (lines.length === most - 1) return [...lines, cutEnd(words.slice(at).join(' '), width)]
      now = cutEnd(words[at]!, width)
    }
  }
  return now ? [...lines, now] : lines
}

/** A name shortened in the middle, so that its ending, the part that tells files apart, stays. */
export function cutMiddle(text: string, width: number): string {
  if (cellWidth(text) <= width) return text
  if (width <= 1) return width === 1 ? '…' : ''
  const head = Math.floor((width - 1) / 2.5)
  const tail = width - 1 - head
  return `${headCells(text, head)}…${tailCells(text, tail)}`
}

export const padCells = (text: string, width: number) => text + ' '.repeat(Math.max(0, width - cellWidth(text)))

export type Seg = { text: string; color?: string; isDim?: boolean; isBold?: boolean; isStrike?: boolean; isUnderline?: boolean }

// Plain Unicode marks every monospaced font has; Nerd Font codepoints, which
// Ghostty draws from its own copy of the symbols.
const PLAIN = { open: '▪', closed: '▪', repo: '⎇', file: '·', code: '◇', doc: '≡', data: '◈', image: '▣', archive: '▤', script: '›', link: '↪', guard: '⊘', gone: '×' } as const
const NERD = {
  open: '\u{f07c}',
  closed: '\u{f07b}',
  repo: '\u{e702}',
  file: '\u{f016}',
  code: '\u{f121}',
  doc: '\u{f0f6}',
  data: '\u{f013}',
  image: '\u{f1c5}',
  archive: '\u{f1c6}',
  script: '\u{f489}',
  link: '\u{f0c1}',
  guard: '\u{f023}',
  gone: '\u{f1f8}',
} as const
const NERD_BY_EXT: Record<string, string> = {
  ts: '\u{e628}',
  tsx: '\u{e7ba}',
  jsx: '\u{e7ba}',
  js: '\u{e74e}',
  mjs: '\u{e74e}',
  py: '\u{e73c}',
  rs: '\u{e7a8}',
  go: '\u{e627}',
  md: '\u{e73e}',
  json: '\u{e60b}',
  html: '\u{e736}',
  css: '\u{e749}',
  sh: '\u{f489}',
}

const EXT_KIND: Record<string, keyof typeof PLAIN> = {}
for (const ext of 'ts tsx js jsx mjs cjs mts cts py rb rs go java kt swift c h cc cpp hpp cs php lua sql vue svelte zig ex exs hs ml scala dart r jl'.split(' ')) EXT_KIND[ext] = 'code'
for (const ext of 'md mdx txt rst adoc org tex'.split(' ')) EXT_KIND[ext] = 'doc'
for (const ext of 'json jsonc yaml yml toml ini cfg conf xml csv tsv lock env plist'.split(' ')) EXT_KIND[ext] = 'data'
for (const ext of 'png jpg jpeg gif webp bmp ico svg heic avif tif tiff'.split(' ')) EXT_KIND[ext] = 'image'
for (const ext of 'zip gz tgz bz2 xz 7z rar tar jar dmg iso'.split(' ')) EXT_KIND[ext] = 'archive'
for (const ext of 'sh bash zsh fish ps1 bat cmd command'.split(' ')) EXT_KIND[ext] = 'script'

// An icon's color says a file's kind at a glance; what Claude touches has Claude's own.
const KIND_COLOR: Partial<Record<keyof typeof PLAIN, string>> = { code: 'planMode', doc: 'text', data: 'warning', image: 'merged', archive: 'permission', script: 'success' }

export const extOf = (name: string) => {
  const at = name.lastIndexOf('.')
  return at > 0 ? name.slice(at + 1).toLowerCase() : ''
}

/** A folder's fold mark, and a blank in its place for every other row, so names line up. */
export const foldOf = (row: Row) => (row.kind === 'dir' ? (row.isOpen ? '▾' : '▸') : ' ')

/** The icon before a row's name: a folder, a file's kind, a lock, a link. */
export function iconOf(row: Row, icons: IconSet): string {
  const set = icons === 'nerd' ? NERD : PLAIN
  if (row.kind === 'dir') return row.repo || row.isGitData ? set.repo : row.isOpen ? set.open : set.closed
  if (row.guard) return set.guard
  if (row.kind === 'gone') return set.gone
  if (row.kind === 'link') return set.link
  const ext = extOf(row.label)
  if (icons === 'nerd' && NERD_BY_EXT[ext]) return NERD_BY_EXT[ext]
  return set[EXT_KIND[ext] ?? 'file']
}

export type RowLook = {
  width: number
  icons: IconSet
  now: number
  /** The animation frame while things move; absent, the drawing is still. */
  frame?: number
  /** The turning glyph a running row carries, from the shared look. */
  spinner: string
  isChosen: boolean
}

/** One piece of what stands right of the name, in its long and short forms. */
type Part = { long: Seg[]; short: Seg[]; tiny: Seg[] }

const segWidth = (segs: readonly Seg[]) => segs.reduce((n, s) => n + cellWidth(s.text), 0)

function gitPart(git: FilesGit | undefined): Part | undefined {
  if (!git) return undefined
  const look = gitLook(git, git.from ? displayName(git.from) : '')
  const code: Seg[] = [
    { text: look.x.text, color: look.x.color },
    { text: look.y.text, color: look.y.color },
  ]
  return { long: [...code, { text: ` ${look.word}`, color: look.severity >= 3 ? 'error' : 'inactive' }], short: code, tiny: code }
}

function rollPart(roll: Roll | undefined, isPartial = false): Part | undefined {
  if (!roll?.changed) return undefined
  const color = severityColor(roll.worst)
  const conflict: Seg[] = roll.conflicts ? [{ text: `!${roll.conflicts} `, color: 'error' }] : []
  // The worst kind inside is said in a word or a letter: a color never says it alone.
  const all = roll.changed.toLocaleString('en-US') + (isPartial ? '+' : '')
  const worst = roll.deleted ? { n: roll.deleted, word: 'deleted', letter: 'D' } : roll.modified ? { n: roll.modified, word: 'modified', letter: 'M' } : undefined
  const words = !worst ? `${all} changed` : worst.n === roll.changed && !isPartial ? `${all} ${worst.word}` : `${all} changed, ${worst.n.toLocaleString('en-US')} ${worst.word}`
  const short: Seg[] = [...conflict, { text: `●${all}${worst ? ` ${worst.letter}` : ''}`, color }]
  return { long: [...conflict, { text: '●', color }, { text: ` ${words}`, color: 'inactive' }], short, tiny: [...conflict, { text: `●${all}`, color }, ...(worst ? [{ text: worst.letter, color }] : [])] }
}

function activityPart(a: FilesActivity | undefined, look: RowLook, on = ''): Part | undefined {
  if (!a) return undefined
  const { color, isDim } = fade(a, look.now)
  if (a.running.length) {
    const glyph = { text: look.spinner, color: 'claude' }
    return {
      long: [glyph, { text: ` ${activityWords(a, look.now, 'long', on)}`, color }],
      short: [glyph, { text: ` ${activityWords(a, look.now, 'short')}`, color }],
      tiny: [glyph],
    }
  }
  return {
    long: [{ text: activityWords(a, look.now, 'long', on), color, isDim }],
    short: [{ text: activityWords(a, look.now, 'short'), color, isDim }],
    tiny: [{ text: '•', color, isDim }],
  }
}

// How long ago a file changed, at the row's end: only where the row has room and nothing more to say.
function agePart(ms: number): Part {
  const seg: Seg[] = [{ text: ago(ms), color: 'inactive', isDim: true }]
  return { long: seg, short: seg, tiny: [] }
}

function notePart(text: string, color = 'inactive'): Part {
  return { long: [{ text, color, isDim: true }], short: [{ text, color, isDim: true }], tiny: [] }
}

/**
 * How far a row stands in: two cells a level, one in a narrow pane, the same
 * for every row so the levels read true, and never more than a third of the row.
 */
export const indentOf = (depth: number, width: number) => Math.min(depth * (width < 40 ? 1 : 2), Math.floor(width / 3))

/**
 * The indent as text. Past the third of the row that it may take, levels
 * would all stand in one column: the level's number then stands at its end.
 */
export function indentText(depth: number, width: number): string {
  const cells = indentOf(depth, width)
  const isCapped = depth * (width < 40 ? 1 : 2) > cells
  return isCapped ? String(depth).padStart(cells).slice(-cells) : ' '.repeat(cells)
}

/**
 * The row as text, exactly `width` cells or less: indent, mark, name, then
 * what Claude did and git's word at the right. As room runs out the words
 * shorten first and the name last, cut in its middle so that its end stays.
 */
export function rowSegments(row: Row, look: RowLook): Seg[] {
  const { width } = look
  if (row.kind === 'note' || row.kind === 'more') {
    const indent = `${indentText(row.depth, width)}    `
    return [{ text: cutEnd(`${indent}${plain(coverSeen(row.note ?? ''), 400)}`, width), color: row.isError ? 'error' : 'inactive', isDim: !row.isError }]
  }
  const isRunning = Boolean(row.activity?.running.length)
  const parts: Part[] = []
  const status = row.kind === 'dir' ? (gitPart(row.git) ?? rollPart(row.roll, row.isPartial)) : gitPart(row.git)
  const doing = row.kind === 'dir' ? activityPart(row.inside?.activity, look, row.inside ? displayName(row.inside.name) : '') : activityPart(row.activity, look)
  const extras: Part[] = []
  if (row.kind === 'link') {
    const where = row.leads === 'outside' ? 'outside the folder' : row.leads === 'nowhere' ? 'nowhere' : displayName(row.target ?? '')
    extras.push({ long: [{ text: `→ ${where}`, color: row.leads === 'nowhere' ? 'error' : 'inactive', isDim: row.leads !== 'nowhere' }], short: [{ text: '→', color: 'inactive' }], tiny: [] })
  }
  if (row.repo) extras.push(notePart(row.repo))
  if (row.isGitData) extras.push(notePart("git's data"))
  if (row.guard && !doing) extras.push(notePart('guarded'))
  if (doing) parts.push(doing)
  if (status) parts.push(status)
  else if (row.kind === 'file' && row.mtimeMs && !doing && width >= 44) parts.push(agePart(look.now - row.mtimeMs))
  else if (row.isIgnored) parts.push({ long: [{ text: '!! ignored', color: 'inactive', isDim: true }], short: [{ text: '!!', color: 'inactive', isDim: true }], tiny: [{ text: '!!', color: 'inactive', isDim: true }] })

  // Richest first: the first that leaves the name whole, or a fair share of
  // the row, wins; else the last, with the name cut in its middle.
  const indent = indentOf(row.depth, width)
  const layouts = (
    [
      ['long', true],
      ['long', false],
      ['short', false],
      ['tiny', false],
    ] as const
  ).map(([form, withExtras]) => ({ indent, right: [...(withExtras ? extras : []), ...parts].map(p => p[form]).filter(s => s.length) }))
  const name = row.label
  const nameCells = cellWidth(name)
  // The fold mark and the icon, each with a space after it.
  const lead = 4
  const share = Math.min(nameCells, Math.max(12, Math.floor(width * 0.4)))
  const fit = (l: (typeof layouts)[number]) => width - l.indent - lead - l.right.reduce((n, s) => n + segWidth(s) + 2, 0)
  const chosen = layouts.find(l => fit(l) >= nameCells) ?? layouts.find(l => fit(l) >= share) ?? layouts[layouts.length - 1]!
  const room = Math.max(1, fit(chosen))
  const shownName = cutMiddle(name, room)

  const segs: Seg[] = [{ text: indentText(row.depth, width), color: 'inactive', isDim: true }, { text: foldOf(row), color: 'inactive' }, { text: ' ' }]
  const icon = iconOf(row, look.icons)
  const iconColor = row.guard ? 'warning' : row.kind === 'gone' ? 'error' : row.isIgnored || row.isGitData ? 'inactive' : row.kind === 'dir' ? 'suggestion' : (KIND_COLOR[EXT_KIND[extOf(row.label)] ?? 'file'] ?? 'inactive')
  segs.push({ text: icon, color: iconColor }, { text: ' ' })
  const base: Seg = {
    text: shownName,
    color: isRunning ? 'claude' : row.kind === 'gone' ? 'inactive' : row.isIgnored || row.isGitData ? 'inactive' : undefined,
    isDim: row.isIgnored || row.kind === 'gone' || row.isGitData,
    isStrike: row.kind === 'gone',
    isBold: look.isChosen || (row.kind === 'dir' && !row.isIgnored),
    isUnderline: look.isChosen,
  }
  segs.push(...(isRunning || (row.kind === 'dir' && row.inside?.activity.running.length) ? shimmer(base, look.frame) : [base]))
  const used = chosen.indent + lead + cellWidth(shownName)
  const rightCells = chosen.right.reduce((n, s) => n + segWidth(s) + 2, 0)
  segs.push({ text: ' '.repeat(Math.max(0, width - used - rightCells)) })
  for (const piece of chosen.right) segs.push({ text: '  ' }, ...piece)
  return trimSegs(segs, width)
}

/** The name with a three-cell sheen crossing it, as `fill()` moves its own: only while things move. */
export function shimmer(base: Seg, frame: number | undefined): Seg[] {
  const color = base.color ?? 'claude'
  const cells = cellWidth(base.text)
  if (frame === undefined || cells < 2) return [{ ...base, color }]
  const span = cells + 6
  const start = (frame % span) - 3
  const a = Math.max(0, Math.min(cells, start))
  const b = Math.max(0, Math.min(cells, start + 3))
  const head = headCells(base.text, a)
  const mid = headCells(base.text.slice(head.length), b - a)
  const rest = base.text.slice(head.length + mid.length)
  return [{ ...base, text: head, color }, { ...base, text: mid, color: 'text', isBold: true }, { ...base, text: rest, color }].filter(s => s.text)
}

/** Segments cut so their cells come to `width` at most; a cut ends in an ellipsis. */
export function trimSegs(segs: readonly Seg[], width: number): Seg[] {
  const total = segs.reduce((n, s) => n + cellWidth(s.text), 0)
  if (total <= width) return segs.filter(s => s.text)
  const out: Seg[] = []
  let left = Math.max(0, width - 1)
  for (const s of segs) {
    const w = cellWidth(s.text)
    if (w <= left) {
      out.push(s)
      left -= w
      continue
    }
    out.push({ ...s, text: `${headCells(s.text, left)}…` })
    break
  }
  if (width > 0 && !out.some(s => s.text.endsWith('…'))) out.push({ text: '…', color: 'inactive' })
  return out.filter(s => s.text)
}

/**
 * The rows to draw: those in view, a screen above and below so a scroll
 * lands on drawn rows, and those around the focus ring. Merged, in order.
 */
export function drawRanges(total: number, offset: number, rows: number, focus?: number): [number, number][] {
  const span = Math.max(1, rows)
  const at = Math.max(0, Math.min(offset, Math.max(0, total - 1)))
  const ranges: [number, number][] = [[Math.max(0, at - span), Math.min(total, at + span * 2)]]
  if (focus !== undefined && focus >= 0) ranges.push([Math.max(0, focus - span), Math.min(total, focus + span + 1)])
  ranges.sort((a, b) => a[0] - b[0])
  const merged: [number, number][] = []
  for (const r of ranges) {
    const last = merged.at(-1)
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1])
    else merged.push([r[0], r[1]])
  }
  return merged.filter(([a, b]) => b > a)
}

// ── guards ──────────────────────────────────────────────────────────────────

// Which names are secrets is one list for every tab: `hooks/shared/secret-files.ts`.

/**
 * Why a path is never previewed, by its name alone; undefined when nothing
 * says so. A path from the root, or a whole one with the root it is judged
 * under: a folder above the root can keep credentials too.
 */
export function secretReason(path: string, root = ''): string | undefined {
  const why = secretFile(path, root)
  return why ? `it ${why}` : undefined
}

/** Why a folder is never shown inside, by its name or one above it: `.ssh`, `.aws` and their kin. */
export function secretFolder(path: string): string | undefined {
  const why = secretFolderWhy(path)
  if (!why) return undefined
  return secretFolderWhy(parentOf(path)) ? `it ${why}` : 'it is a folder that keeps credentials'
}

/** Whether the session's rules hold any that keep Claude from reading something. */
export function hasReadRules(rules: readonly { behavior: string; rule: string }[] | undefined): boolean {
  return (rules ?? []).some(r => (r.behavior === 'deny' || r.behavior === 'ask') && /^(Read|Edit|\*)(\(|$)/.test(r.rule))
}

// ── preview ─────────────────────────────────────────────────────────────────

/** Bytes as people read them: `0 B`, `512 B`, `12.4 KB`, `3.1 MB`. */
export function bytes(n: number): string {
  if (n < 1000) return `${n} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let v = n
  let i = -1
  while (v >= 1000 && i < units.length - 1) {
    v /= 1000
    i += 1
  }
  return `${v >= 100 ? Math.round(v) : v.toFixed(1)} ${units[i]}`
}

/** What a file that is not text is, by its name. */
const TYPE_BY_EXT: Record<string, string> = {
  png: 'PNG image',
  jpg: 'JPEG image',
  jpeg: 'JPEG image',
  gif: 'GIF image',
  webp: 'WebP image',
  bmp: 'BMP image',
  ico: 'icon',
  heic: 'HEIC image',
  avif: 'AVIF image',
  tif: 'TIFF image',
  tiff: 'TIFF image',
  pdf: 'PDF document',
  zip: 'zip archive',
  gz: 'gzip archive',
  tgz: 'gzip archive',
  tar: 'tar archive',
  dmg: 'disk image',
  wasm: 'WebAssembly module',
  mp3: 'audio',
  wav: 'audio',
  mp4: 'video',
  mov: 'video',
  woff: 'font',
  woff2: 'font',
  ttf: 'font',
  otf: 'font',
  sqlite: 'SQLite database',
  db: 'database',
}

export const typeOf = (name: string) => TYPE_BY_EXT[extOf(name)]

/** Whether bytes are not text: a NUL among the first 8000, as git judges it. */
export function isBinary(data: Uint8Array): boolean {
  const n = Math.min(data.length, 8000)
  for (let i = 0; i < n; i++) if (data[i] === 0) return true
  return false
}

/** A PNG's size in pixels, from its header, or undefined for bytes that are no PNG. */
export function pngSize(data: Uint8Array): { width: number; height: number } | undefined {
  const sign = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
  if (data.length < 24 || sign.some((b, i) => data[i] !== b)) return undefined
  const at = (i: number) => ((data[i] ?? 0) << 24) | ((data[i + 1] ?? 0) << 16) | ((data[i + 2] ?? 0) << 8) | (data[i + 3] ?? 0)
  const width = at(16) >>> 0
  const height = at(20) >>> 0
  return width > 0 && height > 0 ? { width, height } : undefined
}

/** The cells a picture takes in a box, keeping its shape; a small one is not blown up past four times. */
export function fitImage(px: { width: number; height: number }, box: { columns: number; rows: number }, cell = { width: 8, height: 16 }): { columns: number; rows: number } {
  const natural = { columns: px.width / cell.width, rows: px.height / cell.height }
  const scale = Math.min(box.columns / natural.columns, box.rows / natural.rows, 4)
  const clamp = (n: number) => Math.max(1, Math.min(255, Math.round(n)))
  return { columns: clamp(natural.columns * scale), rows: clamp(natural.rows * scale) }
}

// Only tab and newline may stand in a `Code`'s source; a control, an escape,
// a direction mark or a character that draws nothing becomes a visible
// stand-in, never itself.
const UNSAFE = new RegExp(`(?!\\t)(?:${HIDDEN_CLASS})`, 'gu')

export const LINE_MAX = 400

/** Where a text can be cut at `max` units or before, between whole characters as people see them. */
function cutPoint(text: string, max: number): number {
  let end = 0
  if (typeof Intl !== 'undefined' && 'Segmenter' in Intl) {
    // A little past the cut is enough to see where the character there ends.
    for (const part of new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text.slice(0, max + 64))) {
      if (part.index + part.segment.length > max) break
      end = part.index + part.segment.length
    }
    return end
  }
  const last = text.charCodeAt(max - 1)
  return last >= 0xd800 && last <= 0xdbff ? max - 1 : max
}

export function codeSafe(line: string): string {
  const safe = line.replace(UNSAFE, '\ufffd')
  return safe.length > LINE_MAX ? `${safe.slice(0, cutPoint(safe, LINE_MAX - 1))}…` : safe
}

/** A text with every credential covered, line breaks kept so the numbers stay true. */
export function coverText(text: string): string {
  const keepLines = (m: string) => m.replace(/[^\n]+/g, '[hidden]')
  // The shared search says where the credentials stand. A private key's block is no shape of its
  // list: only the search finds one, also cut short, written out inside JSON or split by a color code.
  let out = ''
  let next = 0
  for (const { from, to } of findTokens(text)) {
    if (to <= next) continue
    out += text.slice(next, Math.max(next, from)) + keepLines(text.slice(Math.max(next, from), to))
    next = to
  }
  return out + text.slice(next)
}

/** A window of a text's lines, numbered from `start` (1-based), and how many lines it has in all. */
export function linesWindow(text: string, start: number, count: number): { lines: string[]; startLine: number; totalLines: number } {
  const all = text.split('\n')
  if (all.length > 1 && all.at(-1) === '') all.pop()
  const total = all.length
  const first = Math.max(1, Math.min(start, Math.max(1, total - count + 1)))
  const lines = all.slice(first - 1, first - 1 + count).map(l => codeSafe(coverSeen(l.replace(/\r$/, ''))))
  return { lines, startLine: first, totalLines: total }
}

/** Where a file's preview starts: a few lines above its first change, else its top. */
export const previewStart = (change: number | undefined) => Math.max(1, (change ?? 1) - 3)

// ── opening ─────────────────────────────────────────────────────────────────

/** The words of a value as a shell would split them, quotes grouping; or why only a shell could read it. */
function shellWords(text: string): { words: string[] } | { why: string } {
  const words: string[] = []
  let word = ''
  let isWord = false
  let quote = ''
  for (const c of text) {
    if (quote) {
      if (c === quote) quote = ''
      else if (quote === '"' && /[\\$`]/.test(c)) return { why: `$EDITOR holds ${c} inside quotes, and the cockpit runs no shell to read it` }
      else word += c
    } else if (c === '"' || c === "'") {
      quote = c
      isWord = true
    } else if (/\s/.test(c)) {
      if (isWord) words.push(word)
      word = ''
      isWord = false
    } else if (/[\\$`;&|<>()]/.test(c)) {
      return { why: `$EDITOR holds shell syntax (${c}), and the cockpit runs no shell to read it` }
    } else if (c === '~' && !isWord) {
      return { why: '$EDITOR holds ~, which only a shell turns into your home folder: write the whole path' }
    } else {
      word += c
      isWord = true
    }
  }
  if (quote) return { why: '$EDITOR holds a quote that is never closed' }
  if (isWord) words.push(word)
  return { words }
}

const DEFAULT_ACTION = /^(xdg-open|gnome-open|kde-open5?|gio|gvfs-open|exo-open|wslview|cygstart|start|explorer(\.exe)?)$/i
// Programs that only start the program named after them.
const STARTS_ANOTHER = /^(env|nice|nohup|command|exec|builtin|time|timeout|caffeinate|arch|sudo|doas|xargs|stdbuf|setsid|ionice|chrt|unbuffer|script)$/i
// This Mac's disk ignores case: `Open` and `OPEN` start /usr/bin/open all the same.
const isOpen = (word: string) => nameOf(word).toLowerCase() === 'open'

/**
 * `$EDITOR` (or `$VISUAL`) as an argv. What only a shell could read (a
 * variable set in front, `~`, `$HOME`, a pipe) is not run: the cockpit never
 * runs a shell, and says which part it can't read. `open` by itself, in any
 * case of letters, is the default action, which can run the file, so it opens
 * as text; started through another program (`env open`), it is not run.
 */
export function editorArgv(value: string | undefined): { argv: string[] } | { why: string } {
  const text = (value ?? '').trim()
  if (!text) return { why: 'neither $VISUAL nor $EDITOR is set' }
  const split = shellWords(text)
  if ('why' in split) return split
  const [program = '', ...rest] = split.words
  if (!program) return { why: '$EDITOR names no program' }
  const assigned = /^([A-Za-z_][A-Za-z0-9_]*)=/.exec(program)?.[1]
  if (assigned) return { why: `$EDITOR starts by setting a variable (${assigned}=…), which only a shell does` }
  // Its kin elsewhere have no flag that means "as text": they only ever do what the system would.
  if (DEFAULT_ACTION.test(nameOf(program))) return { why: `$EDITOR is ${plain(nameOf(program), 24)}, which does a file's default action and can run it: name an editor` }
  // Behind `env` or `nice` the same programs hide, and where their own words begin is not the cockpit's to guess.
  if (STARTS_ANOTHER.test(nameOf(program))) {
    const hidden = rest.find(a => isOpen(a) || DEFAULT_ACTION.test(nameOf(a)))
    if (hidden) return { why: `$EDITOR starts ${plain(nameOf(hidden), 24)} through ${plain(nameOf(program), 24)}, which does a file's default action and can run it: name an editor` }
  }
  const isBareOpen = isOpen(program) && !rest.some(a => /^-[A-Za-z]*[abetR]/.test(a))
  return { argv: isBareOpen ? [program, '-t', ...rest] : [program, ...rest] }
}

/**
 * The path a mention names. Claude Code reads `@path` from the session's
 * folder, not from the repository's top, so a file is named from there when it
 * lies below it, and by its whole path otherwise. Never a path that starts
 * with `~`, which would be read as the home folder.
 * `home`: the session's folder below the root ('' at the root), or undefined when it is not inside it.
 */
export function mentionPath(root: string, home: string | undefined, rel: string): string {
  const whole = `${root}/${rel}`
  if (home === undefined) return whole
  const below = home === '' ? rel : rel.startsWith(`${home}/`) ? rel.slice(home.length + 1) : undefined
  return below === undefined || below.startsWith('~') ? whole : below
}

/**
 * A mention Claude Code reads whole without quotes: plain signs only, ending in a letter, a
 * digit or `_`. Of a bare mention it takes off what ends it like a sentence's end (`.,:;!?)]`
 * and quotes), and stops at the last sign of a word, so `café` would be read as `caf`.
 */
const BARE_MENTION = /^[A-Za-z0-9_./-]*[A-Za-z0-9_]$/
/** The longest name a disk here keeps, in UTF-16 units. */
const NAME_MAX = 255

/**
 * The prompt's mention of a file, in quotes unless every sign of it is plain;
 * or why there is none. A mention is built only from a name the person can
 * read as it is and that means this file alone: nothing that could end the
 * mention early, hide what it says, or point it at another file. Claude Code
 * drops whatever follows a `#` at a mention's end, in quotes too (`.env#x` is
 * read as `.env`), so a name that holds one is never mentioned.
 */
export function mentionOf(path: string): { text: string } | { why: string } {
  if (path.includes('"')) return { why: 'its name holds a quote, which would end the mention early' }
  if (/[\n\r\u0085\u2028\u2029]/.test(path)) return { why: 'its name holds a line break' }
  if (/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/.test(path)) return { why: 'its name holds a direction mark' }
  if (hasHidden(path)) return { why: 'its name holds a control or hidden character' }
  if (/\p{Cn}/u.test(path)) return { why: 'its name holds a character that stands for nothing' }
  if (path.includes('#')) return { why: 'its name holds a #, and what follows one is read as a place in another file' }
  if (path.split('/').some(part => part.length > NAME_MAX)) return { why: 'its name is longer than a file here can have' }
  if (coverTokens(path) !== path) return { why: 'its name holds what looks like a credential' }
  return { text: BARE_MENTION.test(path) ? `@${path} ` : `@"${path}" ` }
}
