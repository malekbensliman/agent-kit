// The cockpit's own store of snapshots: a bare git repository under
// `$XDG_STATE_HOME/cockpit/`, one for each repository, with an index of
// its own for each session and work tree. The person's repository is only ever
// read: no ref, index, object, config or lock of its `.git` is written.
//
// Git is run as it would run on a machine with no configuration at all: a
// global config can turn on hooks, signing, filters (`filter=lfs`), line-ending
// conversion or an fsmonitor, each of which runs a program or changes bytes. A
// snapshot holds the bytes as they are on disk, its modes, and links as links.
import type { EngineInterface } from 'claude-code'

import { mask, plain } from '../model'
import { MAX_LEFT_OUT, MAX_MODES, foldKey, foldersOf, gitMode, isSameLists, isSameManifest, isSecretName, isUnder, manifestText, parseDiffTree, parseManifest, parseModes, parseStaged, rulesOf, setAside, sortOut, splitZ, storeKey } from './model'
import type { Change, LeftOutWhy, Manifest, Rules, SnapKind } from './model'

/** Where a session's snapshots of one work tree live. */
export type Store = {
  /** The work tree's top folder. */
  root: string
  /** The repository's own git data, shared by its worktrees. */
  common: string
  /** The store: a bare repository of the cockpit's. */
  dir: string
  /** This session's index for this work tree. */
  index: string
  /** The session, as a ref name holds it. */
  sid: string
  /** `-c` settings for the store's own commands: names are kept as the disk spells them, byte for byte. */
  flags: readonly string[]
  /** Whether the work tree's disk takes two spellings of a name for one (case, the form of accents), by the repository's own word. */
  folds?: boolean
  /** The cockpit's own folder, relative to the work tree, where it lies inside it: a home folder that is itself a repository. */
  own?: string
}

// Variables that could point git at another repository, index or config, or
// have it run more than it is asked. Every command drops them first.
const DROP = [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_COMMON_DIR',
  'GIT_NAMESPACE',
  'GIT_CEILING_DIRECTORIES',
  'GIT_CONFIG',
  'GIT_CONFIG_PARAMETERS',
  'GIT_CONFIG_COUNT',
  'GIT_CONFIG_GLOBAL',
  'GIT_CONFIG_SYSTEM',
  'GIT_CONFIG_NOSYSTEM',
  'GIT_ATTR_SOURCE',
  'GIT_REPLACE_REF_BASE',
  'GIT_NO_REPLACE_OBJECTS',
  'GIT_LITERAL_PATHSPECS',
  'GIT_GLOB_PATHSPECS',
  'GIT_NOGLOB_PATHSPECS',
  'GIT_ICASE_PATHSPECS',
  'GIT_EXTERNAL_DIFF',
  'GIT_DIFF_OPTS',
  'GIT_EXEC_PATH',
  'GIT_TEMPLATE_DIR',
  'GIT_INDEX_VERSION',
  'GIT_OPTIONAL_LOCKS',
  'GIT_TRACE',
  'GIT_TRACE2',
  'GIT_TRACE2_EVENT',
  'GIT_TRACE2_PERF',
]

const dropped = DROP.flatMap(name => ['-u', name])

// git's words are read here ("not a git repository", "invalid object"), so it
// speaks plain English whatever the terminal's language: `LC_ALL=C` changes no
// byte of a file's name. And it fetches nothing: a partial clone's config
// names a program that git would start for an object it lacks.
const SAFE = ['LC_ALL=C', 'GIT_NO_LAZY_FETCH=1', 'GIT_ALLOW_PROTOCOL=none'] as const

/**
 * A read of the person's repository: no optional lock (a `git status` would
 * refresh its index), no fsmonitor. Its global config is read, since that is
 * where its ignore rules can live, but nothing here runs a filter or a hook.
 */
export const repoArgv = (root: string, args: readonly string[], isLiteral = true) => [
  'env',
  ...dropped,
  ...SAFE,
  'GIT_OPTIONAL_LOCKS=0',
  'git',
  '-C',
  root,
  '-c',
  'core.fsmonitor=false',
  '-c',
  'core.untrackedCache=false',
  ...(isLiteral ? ['--literal-pathspecs'] : []),
  ...args,
]

// Settings for every command on the store, over a config that is otherwise
// empty: no hooks, signing, filters, conversions, fsmonitor or automatic gc.
const HARD = [
  'core.hooksPath=/dev/null',
  'core.fsmonitor=false',
  'core.untrackedCache=false',
  'core.splitIndex=false',
  'core.autocrlf=false',
  'core.safecrlf=false',
  'core.symlinks=true',
  'core.fileMode=true',
  'core.attributesFile=/dev/null',
  'core.logAllRefUpdates=false',
  'core.quotePath=false',
  'commit.gpgSign=false',
  'gc.auto=0',
  'maintenance.auto=false',
  'submodule.recurse=false',
  'diff.renames=false',
  'color.ui=false',
].flatMap(setting => ['-c', setting])

/** What the store's attributes say for every path: bytes in, bytes out, nothing converted or filtered. */
export const ATTRIBUTES = '* -text -eol -crlf -filter -ident -working-tree-encoding\n'

/** A command on the store, over the session's work tree and index (or another index given). */
export const storeArgv = (s: Pick<Store, 'dir' | 'root' | 'index' | 'flags'>, args: readonly string[], index = s.index) => [
  'env',
  ...dropped,
  ...SAFE,
  `GIT_DIR=${s.dir}`,
  `GIT_WORK_TREE=${s.root}`,
  `GIT_INDEX_FILE=${index}`,
  'GIT_CONFIG_GLOBAL=/dev/null',
  'GIT_CONFIG_NOSYSTEM=1',
  'GIT_ATTR_NOSYSTEM=1',
  'GIT_TERMINAL_PROMPT=0',
  'GIT_AUTHOR_NAME=cockpit',
  'GIT_AUTHOR_EMAIL=cockpit@localhost',
  'GIT_COMMITTER_NAME=cockpit',
  'GIT_COMMITTER_EMAIL=cockpit@localhost',
  'git',
  // Paths are named from the top of the work tree, wherever the session stands.
  '-C',
  s.root,
  ...HARD,
  ...s.flags,
  '--literal-pathspecs',
  ...args,
]

/** An object id as git spells one. Ids read back from the journal are held to this before they reach an argv, where one that began with a dash would be read as an option. */
export const isOid = (id: unknown): id is string => typeof id === 'string' && /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(id)

const NOT_OID: GitAnswer = { isOk: false, why: 'that snapshot is not one the store made' }

/** NUL-separated paths as git reads them from stdin. */
export const zList = (paths: readonly string[]) => paths.map(p => `${p}\0`).join('')

/** What a git command answered, or why it didn't. */
export type GitAnswer = { isOk: true; stdout: string; isCut: boolean; said?: string } | { isOk: false; why: string; isTimeout?: boolean; code?: number }

const firstLine = (text: string) => text.split('\n').find(line => line.trim()) ?? ''

/** Runs a command (git, or mkdir and chmod for the store's folder) and keeps why it failed: the first line of what it said, cleaned. */
export async function exec($: EngineInterface, argv: readonly string[], options: { stdin?: string; timeoutMs?: number } = {}): Promise<GitAnswer> {
  try {
    const r = await $.process.run(argv, { timeoutMs: Math.min(600_000, Math.max(250, options.timeoutMs ?? 60_000)), ...(options.stdin !== undefined ? { stdin: options.stdin } : {}) })
    if (r.exitCode === 0) return { isOk: true, stdout: r.stdout, isCut: r.isStdoutTruncated, ...(r.stderr ? { said: r.stderr } : {}) }
    return { isOk: false, why: plain(mask(firstLine(r.stderr)), 160) || `git exited with ${r.exitCode}`, code: r.exitCode }
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error)
    return { isOk: false, why: plain(mask(firstLine(text)), 160) || 'git gave no answer', isTimeout: /time|killed|signal/i.test(text) }
  }
}

// ── finding the repository and its store ────────────────────────────────────

export type Located = { state: 'ready'; root: string; common: string } | { state: 'none'; why: string } | { state: 'error'; why: string }

/** The repository a folder is in, or why there is none. */
export async function locate($: EngineInterface, cwd: string): Promise<Located> {
  const ask = (args: string[]) => exec($, repoArgv(cwd, ['rev-parse', '--path-format=absolute', ...args]), { timeoutMs: 10_000 })
  const r = await ask(['--show-toplevel', '--git-common-dir'])
  if (!r.isOk) {
    // A bare repository, or a `.git` folder itself: git is there, files to keep are not.
    if (/must be run in a work tree/i.test(r.why)) return { state: 'none', why: 'this folder is a bare repository (or inside a .git folder): git is here, but no files of its own to keep snapshots of' }
    if (/not a git repository/i.test(r.why)) return { state: 'none', why: 'this folder is not in a git repository' }
    return { state: 'error', why: r.why }
  }
  let [root = '', common = '', ...rest] = r.stdout.replace(/\n$/, '').split('\n')
  if (rest.length) {
    // A line break in a folder's own name: two answers can't be told apart, so each is asked for alone.
    const [top, shared] = await Promise.all([ask(['--show-toplevel']), ask(['--git-common-dir'])])
    if (!top.isOk || !shared.isOk) return { state: 'error', why: top.isOk ? (shared.isOk ? '' : shared.why) : top.why }
    root = top.stdout.replace(/\n$/, '')
    common = shared.stdout.replace(/\n$/, '')
  }
  if (!root.startsWith('/') || !common.startsWith('/')) return { state: 'error', why: 'git named no top folder for this repository' }
  return { state: 'ready', root, common }
}

export type Opened = { isOk: true; store: Store } | { isOk: false; why: string }

/** A ref-safe spelling of a session id. */
export const refSafe = (id: string) => id.replace(/[^A-Za-z0-9-]/g, '_').slice(0, 80) || 'session'

/**
 * The store for a repository, made the first time: its folder is the owner's
 * alone (0700). It also records which repository it is for, so two whose
 * names hash alike never share one.
 */
export async function openStore($: EngineInterface, located: { root: string; common: string }, sid: string, stateDir: string): Promise<Opened> {
  // No home folder is known: `'' + '/cockpit'` would be a folder at the disk's root, and a relative one would land wherever the session stands.
  if (!stateDir.startsWith('/')) return { isOk: false, why: 'no home folder is known, so there is nowhere to keep snapshots' }
  const home = `${stateDir.replace(/\/+$/, '')}/cockpit`
  const made = await exec($, ['mkdir', '-p', '-m', '700', '--', home], { timeoutMs: 10_000 })
  if (!made.isOk) return { isOk: false, why: `could not make ${plain(home, 120)}: ${made.why}` }
  // `--` before the mode: a Mac's chmod takes none after it, and would look for a file called `--` where the session stands.
  const closed = await exec($, ['chmod', '--', '700', home], { timeoutMs: 10_000 })
  if (!closed.isOk) return { isOk: false, why: `could not close ${plain(home, 120)} to other users: ${closed.why}` }
  const base = storeKey(located.common)
  for (const suffix of ['', '-2', '-3']) {
    const dir = `${home}/${base}${suffix}`
    const owner = (await $.fs.read(`${dir}/cockpit/repo`).catch(() => '')).trim()
    if (owner && owner !== located.common) continue
    if (!owner) {
      const init = await exec($, ['env', ...dropped, ...SAFE, 'GIT_CONFIG_GLOBAL=/dev/null', 'GIT_CONFIG_NOSYSTEM=1', 'git', 'init', '--bare', '--quiet', '--template=', dir], { timeoutMs: 20_000 })
      if (!init.isOk) return { isOk: false, why: `could not make the store: ${init.why}` }
      const shut = await exec($, ['chmod', '--', '700', dir], { timeoutMs: 10_000 })
      if (!shut.isOk) return { isOk: false, why: `could not close the store to other users: ${shut.why}` }
      try {
        await $.fs.write(`${dir}/info/attributes`, ATTRIBUTES)
        await $.fs.write(`${dir}/cockpit/repo`, `${located.common}\n`)
      } catch (error) {
        return { isOk: false, why: `could not write to the store: ${plain(error instanceof Error ? error.message : String(error), 120)}` }
      }
    } else {
      // Kept in step on every open, in case an older cockpit wrote it differently.
      await $.fs.write(`${dir}/info/attributes`, ATTRIBUTES).catch(() => undefined)
    }
    const folders = await exec($, ['mkdir', '-p', '--', `${dir}/cockpit/index`, `${dir}/cockpit/sessions`], { timeoutMs: 10_000 })
    if (!folders.isOk) return { isOk: false, why: `could not write to the store: ${folders.why}` }
    const folds = await readFolds($, located.root)
    const own = await ownFolder($, located.root, home, folds)
    const wt = storeKey(located.root)
    const safe = refSafe(sid)
    return { isOk: true, store: { root: located.root, common: located.common, dir, index: `${dir}/cockpit/index/${safe}-${wt}`, sid: safe, flags: EXACT, folds, ...(own !== undefined ? { own } : {}) } }
  }
  return { isOk: false, why: 'three other repositories hold the store names this one hashes to' }
}

// The store's own config was probed on the folder it lives in, which may treat
// names unlike the work tree's. The store itself compares names byte for byte,
// so a snapshot holds each as the disk spells it; whether the disk takes two
// spellings for one file is the repository's own word.
const EXACT: readonly string[] = ['-c', 'core.ignorecase=false', '-c', 'core.precomposeunicode=false']

async function readFolds($: EngineInterface, root: string): Promise<boolean> {
  const read = async (key: string) => {
    const r = await exec($, repoArgv(root, ['config', '--bool', '--get', key]), { timeoutMs: 10_000 })
    return r.isOk ? r.stdout.trim() : ''
  }
  const [ignoreCase, precompose] = await Promise.all([read('core.ignorecase'), read('core.precomposeunicode')])
  return ignoreCase === 'true' || precompose === 'true'
}

// Where `~/.local/state` is inside the repository (a home folder that is
// one), the cockpit's own folder is no file of the person's: by where both
// really are, links followed. A place that can't be resolved is compared as named.
async function ownFolder($: EngineInterface, root: string, home: string, folds: boolean): Promise<string | undefined> {
  const real = async (path: string) => (await $.fs.stat(path, { resolve: true }).catch(() => undefined))?.realPath ?? path
  const [top, mine] = await Promise.all([real(root), real(home)])
  const key = (name: string) => (folds ? foldKey(name) : name)
  const above = top.replace(/\/+$/, '').split('/')
  const parts = mine.split('/')
  if (parts.length <= above.length || above.some((part, at) => key(part) !== key(parts[at] ?? ''))) return undefined
  return parts.slice(above.length).join('/')
}

// An exclude pattern that names one folder from the top, its special characters taken literally.
const excludeOf = (folder: string) => `/${folder.replace(/[\\*?[\]]/g, '\\$&').replace(/ +$/, spaces => '\\ '.repeat(spaces.length))}/`

// ── snapshots ────────────────────────────────────────────────────────────────

export type Snapped =
  | { isOk: true; commit: string; tree: string; manifest: Manifest; isSame: boolean }
  | { isOk: false; why: string; isLate?: boolean }

export type SnapOptions = {
  /** When it must be done, by `$.clock.now()`. */
  deadline: number
  /** Files over this many bytes are left out. */
  maxBytes: number
  /** The session's last snapshot, so an unchanged folder makes no new one. */
  previous?: string
}

export type Entry = { name: string; kind: 'file' | 'dir' | 'other'; size: number; isLink: boolean }

// Past this many files to add at once, they go into a pack of their own.
const BULK = 200

/**
 * Takes a snapshot of the work tree: its tracked files and the untracked ones
 * it doesn't ignore, less what looks like a secret, what is over the size
 * limit, submodules and nested repositories. Works on a copy of the session's
 * index, swapped in only once it is whole, so a command killed halfway leaves
 * nothing behind that a later snapshot trips on.
 */
export async function snapshot($: EngineInterface, s: Store, kind: SnapKind, o: SnapOptions): Promise<Snapped> {
  const left = async () => o.deadline - (await $.clock.now())
  const late = (): Snapped => ({ isOk: false, why: 'not ready in time', isLate: true })
  if ((await left()) <= 0) return late()

  // The repository's own lists, read-only. The cockpit's own folder is not walked at all.
  const [staged, untracked, rules] = await Promise.all([
    exec($, repoArgv(s.root, ['ls-files', '-z', '-s']), { timeoutMs: await left() }),
    exec($, repoArgv(s.root, ['ls-files', '-z', '-o', '--exclude-standard', ...(s.own ? ['-x', excludeOf(s.own)] : [])]), { timeoutMs: await left() }),
    readRules($, s, await left()),
  ])
  for (const r of [staged, untracked]) {
    if (!r.isOk) return r.isTimeout || (await left()) <= 0 ? late() : { isOk: false, why: `git could not list the files: ${r.why}` }
    if (r.isCut) return { isOk: false, why: 'the repository lists more than 4 MiB of file names: too many to keep snapshots of' }
  }
  const key = (name: string) => (s.folds ? foldKey(name) : name)
  let listing = sortOut(parseStaged(staged.isOk ? staged.stdout : ''), splitZ(untracked.isOk ? untracked.stdout : ''), s.root)
  if (s.own) listing = setAside(listing, [s.own], 'store', key)
  listing = setAside(listing, await bareRepos($, s.root, listing.keep), 'nested', key)
  // A folder git could not enter: it warns and goes on, so the files in it
  // look deleted. The snapshot says it could not read the folder instead.
  for (const folder of closedFolders(untracked.isOk ? (untracked.said ?? '') : '')) if (!isUnder(folder, listing.nested)) listing.leftOut.push([folder, 'unreadable'])

  const nonce = `${(await $.clock.now()).toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`
  const work = `${s.index}.${nonce}.tmp`
  const hasIndex = await $.fs.exists(s.index).catch(() => false)
  if (hasIndex) {
    try {
      await $.fs.copy(s.index, work)
    } catch {
      // A copy that fails starts over from nothing: slower, never wrong.
    }
  }
  const halves = await halfWritten($, s)
  try {
    const done = await snapIn($, s, kind, o, listing, rules, work, left, late)
    if (done.isOk) return done
    // A command cut off (a full disk, the deadline, a kill) leaves what it
    // had half written; git itself would only take it away at the next tidy.
    await sweepHalves($, s, halves)
    if (done.isLate || !hasIndex || !MISSING.test(done.why)) return done
    // The index names an object the store no longer has (another session's
    // tidy took it): every later snapshot would fail the same way. Begin
    // anew from nothing, which reads each file again.
    await $.fs.remove(work).catch(() => undefined)
    await $.fs.remove(`${work}.lock`).catch(() => undefined)
    const anew = await snapIn($, s, kind, { ...o, previous: undefined }, listing, rules, work, left, late)
    if (!anew.isOk) await sweepHalves($, s, halves)
    return anew
  } finally {
    await $.fs.remove(work).catch(() => undefined)
    await $.fs.remove(`${work}.lock`).catch(() => undefined)
  }
}

// git's words for an object that an index or a tree names and the store lacks.
// Narrow on purpose: "could not read" alone is also how a full disk is told here.
const MISSING = /invalid object|missing (blob|tree|object)|bad object|not a valid object name|unable to (read|find) (tree|blob|sha1 file|[0-9a-f]{7,})/i

// What git writes objects into before they are whole: a folder for each
// command's objects, and a pack being streamed.
const HALVES = [
  ['objects', 'tmp_objdir-'],
  ['objects/pack', 'tmp_pack_'],
] as const

/** The half-written things in the store now: another session's command may be at work on any of them. */
async function halfWritten($: EngineInterface, s: Store): Promise<Set<string>> {
  const found = new Set<string>()
  for (const [folder, start] of HALVES) {
    const list = await $.fs.list(`${s.dir}/${folder}`).catch(() => [])
    for (const e of list) if (e.name.startsWith(start)) found.add(`${folder}/${e.name}`)
  }
  return found
}

/** Takes away what a failed command of this snapshot left half written: only what was not there before it began. */
async function sweepHalves($: EngineInterface, s: Store, before: ReadonlySet<string>) {
  for (const path of await halfWritten($, s)) {
    if (before.has(path)) continue
    if (path.startsWith('objects/pack/')) await $.fs.remove(`${s.dir}/${path}`).catch(() => undefined)
    // A folder of the store's own, under git's own name for it.
    else await exec($, ['rm', '-r', '--', `${s.dir}/${path}`], { timeoutMs: 30_000 })
  }
}

async function snapIn(
  $: EngineInterface,
  s: Store,
  kind: SnapKind,
  o: SnapOptions,
  listing: ReturnType<typeof sortOut>,
  rules: Rules | undefined,
  work: string,
  left: () => Promise<number>,
  late: () => Snapped,
): Promise<Snapped> {
  const on = (args: string[]) => storeArgv(s, args, work)
  // A command cut off at the deadline is lateness, not a fault of the store.
  const fail = async (r: { why: string; isTimeout?: boolean }, what: string): Promise<Snapped> =>
    r.isTimeout || (await left()) <= 0 ? late() : { isOk: false, why: `${what}: ${r.why}` }

  // What the copy holds already, and which of those files changed on disk.
  const [had, changed] = await Promise.all([exec($, on(['ls-files', '-z', '-s']), { timeoutMs: await left() }), exec($, on(['ls-files', '-z', '-m']), { timeoutMs: await left() })])
  if (!had.isOk) return await fail(had, 'the store could not read its index')
  if (!changed.isOk) return await fail(changed, 'the store could not compare its index')
  // The store's index lists tracked and untracked files together, so its answer can be cut where
  // each of the repository's own two lists was whole. A list cut short would leave changed files
  // unread, and files gone from the disk in every later snapshot.
  if (had.isCut || changed.isCut) return { isOk: false, why: 'the store lists more than 4 MiB of file names: too many to keep snapshots of' }
  const have = parseStaged(had.stdout)
  const modified = new Set(splitZ(changed.stdout))
  const secrets: [string, LeftOutWhy][] = []
  let kept = listing.keep
  let disk: Disk | undefined
  if (s.folds) {
    // git names a tracked file as its index spells it, and any file with its
    // accents composed; the disk may spell it otherwise. Each name is matched
    // against its folder's real entries, so a snapshot holds the disk's spelling
    // and a rename that changes only that is a change.
    disk = await readFolders($, s.root, kept, true)
    if ((await left()) <= 0) return late()
    const spelled = new Set<string>()
    for (const path of kept) {
      const as = disk.spelling(path)
      if (as !== path && isSecretName(as, s.root)) secrets.push([as, 'secret'])
      else spelled.add(as)
    }
    kept = [...spelled].sort()
  }
  const keep = new Set(kept)
  const candidates = kept.filter(p => !have.has(p) || modified.has(p))
  // Every file's permission bits, asked while the files are read: git keeps one of them.
  const bits = readModes($, s, kept, await left())

  // Sizes and links, from listings of the folders the new and changed files
  // are in: a file over the limit is left out, and one whose folder is a
  // link is not a file of this work tree at all.
  disk ??= await readFolders($, s.root, candidates, false)
  // git stops at the first file it can't open, and the whole snapshot with
  // it: one file locked away (mode 000, or made by another user in a
  // container) would mean no snapshot of anything. Such a file is left out
  // and said to be, and so is one in a folder that can't be entered.
  const closed = listing.leftOut.filter(([, why]) => why === 'unreadable').map(([folder]) => folder)
  const shut = await unreadable($, s.root, candidates.filter(path => !isUnder(path, closed)), await left())
  const big: [string, LeftOutWhy][] = []
  const updates: string[] = []
  for (const path of candidates) {
    if (isUnder(path, closed)) {
      keep.delete(path)
      continue
    }
    if (disk.beyond(path) !== undefined) {
      keep.delete(path)
      continue
    }
    const entry = disk.entry(path)
    // A file that became a folder: its files come from the listing by their
    // own names, and git refuses to add the folder itself.
    if (entry?.kind === 'dir' && !entry.isLink) keep.delete(path)
    else if (shut.has(path)) {
      big.push([path, 'unreadable'])
      keep.delete(path)
    } else if (entry?.kind === 'file' && !entry.isLink && entry.size > o.maxBytes) {
      big.push([path, 'size'])
      keep.delete(path)
    } else updates.push(path)
  }
  const removals = [...have.keys()].filter(p => !keep.has(p))
  if ((await left()) <= 0) return late()
  if (removals.length) {
    const r = await exec($, on(['update-index', '-z', '--force-remove', '--stdin']), { stdin: zList(removals), timeoutMs: await left() })
    if (!r.isOk) return await fail(r, 'the store could not drop files from its index')
  }
  if (updates.length) {
    // Many new files are streamed into one pack rather than a loose file each:
    // on a first snapshot of 10,000 files that is a quarter of the system time.
    // A few stay loose, so a long session leaves no pile of small packs. Only
    // here: the same setting would make diffs call every file binary.
    const bulk = updates.length > BULK ? ['-c', 'core.bigFileThreshold=1'] : []
    const r = await exec($, on([...bulk, 'update-index', '-z', '--add', '--remove', '--stdin']), { stdin: zList(updates), timeoutMs: await left() })
    if (!r.isOk) return await fail(r, 'the store could not read the files')
  }
  const tree = await exec($, on(['write-tree']), { timeoutMs: await left() })
  if (!tree.isOk) return await fail(tree, 'the store could not write the snapshot')
  const treeId = tree.stdout.trim()
  const modes = oddModes(await bits, keep)
  const manifest: Manifest = { v: 1, kind, leftOut: [...listing.leftOut, ...secrets, ...big].sort((a, b) => (a[0] < b[0] ? -1 : 1)), nested: listing.nested, ...(modes ? { modes } : {}), ...(rules ? { rules } : {}) }

  // Nothing changed since the last snapshot: that one stands for this one too.
  if (o.previous && isOid(o.previous)) {
    const was = await commitInfo($, s, o.previous)
    if (was && was.tree === treeId && isSameManifest(was.manifest, manifest)) {
      await swapIndex($, s, work)
      return { isOk: true, commit: o.previous, tree: treeId, manifest: was.manifest, isSame: true }
    }
  }
  const commit = await exec($, on(['commit-tree', treeId, '-F', '-']), { stdin: manifestText(manifest), timeoutMs: await left() })
  if (!commit.isOk) return await fail(commit, 'the store could not keep the snapshot')
  const commitId = commit.stdout.trim()
  // The latest snapshot holds every object the index names, so the store's
  // pruning never takes one the next snapshot still needs.
  const ref = await exec($, on(['update-ref', `refs/cockpit/${s.sid}/latest`, commitId]), { timeoutMs: 20_000 })
  if (!ref.isOk) return { isOk: false, why: `the store could not keep the snapshot: ${ref.why}` }
  await swapIndex($, s, work)
  return { isOk: true, commit: commitId, tree: treeId, manifest: { ...manifest, ...(manifest.leftOut.length > MAX_LEFT_OUT ? { isCut: true } : {}) }, isSame: false }
}

// The files among these that this user can't read, as the system itself
// answers (`test -r`: owner, groups and access lists alike). A link is read as
// a link, wherever it leads, and a file that is gone is a deleted file, not
// one locked away. One command for all of them; if it can't be asked, none is
// named and git says what it can't open.
const CAN_READ = 'for f do [ -L "$f" ] || [ ! -e "$f" ] || [ -r "$f" ] || printf "%s\\0" "$f"; done'

async function unreadable($: EngineInterface, root: string, paths: readonly string[], timeoutMs: number): Promise<Set<string>> {
  if (!paths.length) return new Set()
  try {
    const out = await $.process.run(['xargs', '-0', 'sh', '-c', CAN_READ, 'sh'], { stdin: zList(paths.map(path => `${root}/${path}`)), timeoutMs: Math.min(600_000, Math.max(250, timeoutMs)) })
    if (out.exitCode !== 0 || out.isStdoutTruncated) return new Set()
    return new Set(splitZ(out.stdout).filter(abs => abs.startsWith(`${root}/`)).map(abs => abs.slice(root.length + 1)))
  } catch {
    return new Set()
  }
}

/** The folders git said it could not open as it listed the files, without the slash at their end. */
export function closedFolders(said: string): string[] {
  const found = new Set<string>()
  for (const line of said.split('\n')) {
    const name = /^warning: could not open directory '(.*)': /.exec(line)?.[1]
    if (name) found.add(name.replace(/\/+$/, ''))
  }
  return [...found].filter(Boolean).sort()
}

// ── the ignore rules that live in no file of the work tree ──────────────────

/**
 * The repository's own `info/exclude` and the person's global ignore list as
 * they are now, the way a snapshot keeps them. Undefined when they can't be
 * known: git would not say where the global list is, or a list that is there
 * could not be read.
 */
export async function readRules($: EngineInterface, s: Pick<Store, 'root' | 'common'>, timeoutMs = 10_000): Promise<Rules | undefined> {
  const asked = await exec($, repoArgv(s.root, ['config', '--path', '--get', 'core.excludesFile']), { timeoutMs })
  let file = ''
  if (asked.isOk) file = asked.stdout.replace(/\n$/, '')
  else if (asked.code === 1) {
    // Not set: git reads `$XDG_CONFIG_HOME/git/ignore`, or `~/.config/git/ignore`.
    const [xdg, home] = await Promise.all([$.env.get('XDG_CONFIG_HOME'), $.env.get('HOME')]).catch(() => [undefined, undefined])
    file = xdg ? `${xdg}/git/ignore` : home ? `${home}/.config/git/ignore` : ''
  } else return undefined
  if (file && !file.startsWith('/')) file = `${s.root}/${file}`
  const text = async (path: string): Promise<string | undefined> => {
    if (!path) return ''
    try {
      return await $.fs.read(path)
    } catch {
      // Not there is no rules; there and unread is not known.
      return (await $.fs.exists(path).catch(() => true)) ? undefined : ''
    }
  }
  const [info, global] = await Promise.all([text(`${s.common}/info/exclude`), text(file)])
  return info === undefined || global === undefined ? undefined : rulesOf(info, global)
}

// ── permission bits ──────────────────────────────────────────────────────────
// git keeps whether a file can be run and nothing else: a private file (600)
// would come back readable by everyone. So a snapshot notes the bits of each
// file that has others than git would write, and a restore sets them again.

type Modes = { of: Map<string, string>; like: string }

// Which `stat` this machine has, once it is known: BSD's (`-f`) or GNU's (`-c`).
let statKind: 'bsd' | 'gnu' | undefined

const STAT = { bsd: ['-f', '%p %N'], gnu: ['-c', '%f %n'] } as const

/**
 * The permission bits of the files, and of a file git made itself (the
 * store's `HEAD`), which tells what git writes a file with here. Undefined
 * when they can't be read: no `stat`, an answer cut, a folder name that a
 * line can't hold. One command for all of them, whatever their number.
 */
export async function readModes($: EngineInterface, s: Pick<Store, 'root' | 'dir'>, paths: readonly string[], timeoutMs = 60_000): Promise<Modes | undefined> {
  if (s.root.includes('\n') || s.dir.includes('\n')) return undefined
  const own = `${s.dir}/HEAD`
  // A name with a line break in it can't be told from two answers: its bits stay unknown.
  const asked = new Map(paths.filter(path => !path.includes('\n')).map(path => [`${s.root}/${path}`, path]))
  const names = new Set([own, ...asked.keys()])
  for (const kind of statKind ? [statKind] : (['bsd', 'gnu'] as const)) {
    let out
    try {
      // A file gone meanwhile makes stat exit 1 with the others answered: the answer is read all the same.
      out = await $.process.run(['xargs', '-0', 'stat', ...STAT[kind], '--'], { stdin: zList([...names]), timeoutMs: Math.min(600_000, Math.max(250, timeoutMs)) })
    } catch {
      return undefined
    }
    if (out.isStdoutTruncated) return undefined
    const read = parseModes(out.stdout, names, kind === 'bsd' ? 8 : 16)
    const like = read.get(own)
    if (like === undefined) continue
    statKind = kind
    read.delete(own)
    return { of: new Map([...read].map(([abs, mode]) => [asked.get(abs) ?? '', mode])), like }
  }
  return undefined
}

/** The files among `keep` whose bits are not what git would write them with, sorted; undefined when unknown or too many. */
function oddModes(modes: Modes | undefined, keep: ReadonlySet<string>): [string, string][] | undefined {
  if (!modes) return undefined
  const plain = gitMode(modes.like, false)
  const runs = gitMode(modes.like, true)
  const odd = [...modes.of].filter(([path, mode]) => keep.has(path) && mode !== plain && mode !== runs).sort((a, b) => (a[0] < b[0] ? -1 : 1))
  return odd.length > MAX_MODES ? undefined : odd
}

/** In place of bits: take from a file what others than its owner may do, where nothing better is known. */
export const OWNER_ONLY = 'go-rwx'

/** Sets files' permission bits; answers the files it could not set, with why. */
export async function setModes($: EngineInterface, root: string, modes: readonly (readonly [string, string])[]): Promise<Map<string, string>> {
  const failed = new Map<string, string>()
  const byMode = new Map<string, string[]>()
  for (const [path, mode] of modes) {
    if (!/^[0-7]{1,4}$/.test(mode) && mode !== OWNER_ONLY) failed.set(path, 'the snapshot notes bits that are none')
    else byMode.set(mode, [...(byMode.get(mode) ?? []), path])
  }
  for (const [mode, paths] of byMode) {
    for (let i = 0; i < paths.length; i += 200) {
      const batch = paths.slice(i, i + 200)
      // `--` before the mode, as a Mac's chmod wants it; whole paths, so none reads as an option.
      const r = await exec($, ['chmod', '--', mode, ...batch.map(path => `${root}/${path}`)], { timeoutMs: 30_000 })
      if (!r.isOk) for (const path of batch) failed.set(path, r.why)
    }
  }
  return failed
}

async function swapIndex($: EngineInterface, s: Store, work: string) {
  // A snapshot that holds no file writes no index: there is nothing to swap in.
  if (await $.fs.exists(work).catch(() => false)) await $.fs.rename(work, s.index).catch(() => undefined)
}

/**
 * Folders as the disk lists them, read once each: what a path is there, and
 * how the disk spells it. Where the disk folds names, a path is found under
 * any spelling of it, and `spelling` says which the disk holds.
 */
export class Disk {
  private folders = new Map<string, Map<string, Entry>>()
  constructor(private isFolding: boolean) {}
  private key(name: string) {
    return this.isFolding ? foldKey(name) : name
  }
  put(folder: string, list: readonly Entry[]) {
    this.folders.set(this.key(folder), new Map(list.map(e => [this.key(e.name), e])))
  }
  has(folder: string) {
    return this.folders.has(this.key(folder))
  }
  /** What the path's own name is in its folder: a link is the link, never what it leads to. */
  entry(path: string): Entry | undefined {
    const cut = path.lastIndexOf('/')
    return this.folders.get(this.key(cut < 0 ? '' : path.slice(0, cut)))?.get(this.key(path.slice(cut + 1)))
  }
  /** The path as the disk spells each part of it; a part that isn't there stays as given. */
  spelling(path: string): string {
    const parts = path.split('/')
    return parts.map((part, at) => this.entry(parts.slice(0, at + 1).join('/'))?.name ?? part).join('/')
  }
  /** The first folder on the way to a path that is a link, or no folder at all: nothing beyond it is this path's file. */
  beyond(path: string): string | undefined {
    return foldersOf(path).find(folder => {
      const e = this.entry(folder)
      return e !== undefined && (e.isLink || e.kind !== 'dir')
    })
  }
}

/** The listings of every folder the paths lie in ('' is the top), each read once. */
export async function readFolders($: EngineInterface, root: string, paths: readonly string[], isFolding: boolean, into = new Disk(isFolding)): Promise<Disk> {
  const folders = new Set<string>([''])
  for (const path of paths) for (const f of foldersOf(path)) folders.add(f)
  const all = [...folders].filter(folder => !into.has(folder))
  for (let i = 0; i < all.length; i += 16) {
    await Promise.all(
      all.slice(i, i + 16).map(async folder => {
        const list = await $.fs.list(folder ? `${root}/${folder}` : root).catch(() => [])
        into.put(folder, list.map(e => ({ name: e.name, kind: e.kind, size: e.size, isLink: e.isLink })))
      }),
    )
  }
  return into
}

// A bare repository keeps no `.git` folder for git to stop at: its objects and
// refs are listed as ordinary files, and a restore would remove what was
// pushed to it since. A folder with `HEAD`, `objects/` and `refs/` in it is one.
async function bareRepos($: EngineInterface, root: string, keep: readonly string[]): Promise<string[]> {
  const folders = [...new Set(keep.filter(path => path.endsWith('/HEAD')).map(path => path.slice(0, -'/HEAD'.length)))]
  const found: string[] = []
  for (const folder of folders) {
    if (isUnder(folder, found)) continue
    const list = await $.fs.list(`${root}/${folder}`).catch(() => [])
    const has = (name: string, kind: 'file' | 'dir') => list.some(e => e.name === name && e.kind === kind && !e.isLink)
    if (has('HEAD', 'file') && has('objects', 'dir') && has('refs', 'dir')) found.push(folder)
  }
  return found
}

// ── reading snapshots back ───────────────────────────────────────────────────

/** A snapshot's tree and what it left out. */
export async function commitInfo($: EngineInterface, s: Store, commit: string): Promise<{ tree: string; manifest: Manifest } | undefined> {
  if (!isOid(commit)) return undefined
  const r = await exec($, storeArgv(s, ['cat-file', 'commit', commit]), { timeoutMs: 20_000 })
  if (!r.isOk) return undefined
  const tree = /^tree ([0-9a-f]+)/.exec(r.stdout)?.[1]
  const manifest = parseManifest(r.stdout)
  return tree && manifest ? { tree, manifest } : undefined
}

export type Changed = { isOk: true; changes: Change[] } | { isOk: false; why: string }

/**
 * What changed from one snapshot to another, file by file, as a person reads
 * it. A file that either snapshot left out (it could not be read, grew past
 * the size limit, got a secret's name) is in one tree and not the other, and
 * would read as made or removed in between: it is no change, since one of
 * the two doesn't know it.
 */
export async function changesBetween($: EngineInterface, s: Store, from: string, to: string): Promise<Changed> {
  if (!isOid(from) || !isOid(to)) return { isOk: false, why: 'that snapshot is not one the store made' }
  const [raw, a, b] = await Promise.all([treeChanges($, s, from, to), commitInfo($, s, from), commitInfo($, s, to)])
  if (!raw.isOk) return raw
  const out = [...(a?.manifest.leftOut ?? []), ...(b?.manifest.leftOut ?? [])].map(([path]) => path)
  return out.length ? { isOk: true, changes: raw.changes.filter(c => !isUnder(c.path, out)) } : raw
}

/** Every path whose entry differs between two snapshots' trees: what a restore plans from and checks by. */
export async function treeChanges($: EngineInterface, s: Store, from: string, to: string): Promise<Changed> {
  if (!isOid(from) || !isOid(to)) return { isOk: false, why: 'that snapshot is not one the store made' }
  const r = await exec($, storeArgv(s, ['diff-tree', '-r', '-z', '--raw', '--numstat', '--no-renames', '--no-ext-diff', '--no-textconv', from, to]), { timeoutMs: 60_000 })
  if (!r.isOk) return { isOk: false, why: r.why }
  if (r.isCut) return { isOk: false, why: 'too many changed files to list (more than 4 MiB of names)' }
  return { isOk: true, changes: parseDiffTree(r.stdout) }
}

/** One file's diff between two snapshots, as git writes it; `isCut` past 4 MiB. */
export async function patchOf($: EngineInterface, s: Store, from: string, to: string, path: string): Promise<GitAnswer> {
  if (!isOid(from) || !isOid(to)) return NOT_OID
  return exec($, storeArgv(s, ['diff-tree', '-p', '--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', '-U3', from, to, '--', path]), { timeoutMs: 60_000 })
}

/** Keeps snapshots alive under refs of the session's, or lets them go (`commit` absent). */
export async function setRefs($: EngineInterface, s: Store, refs: readonly (readonly [string, string | undefined])[]): Promise<GitAnswer> {
  if (!refs.length) return { isOk: true, stdout: '', isCut: false }
  if (refs.some(([name, commit]) => !/^refs\/cockpit\/[A-Za-z0-9_\/-]+$/.test(name) || (commit !== undefined && !isOid(commit)))) return NOT_OID
  const lines = refs.map(([name, commit]) => (commit ? `update ${name} ${commit}\n` : `delete ${name}\n`)).join('')
  return exec($, storeArgv(s, ['update-ref', '--stdin']), { stdin: lines, timeoutMs: 30_000 })
}

/** The ref a point's snapshot is kept under. */
export const pointRef = (s: Pick<Store, 'sid'>, pointId: string, side: 'start' | 'end') => `refs/cockpit/${s.sid}/${pointId}-${side}`

/** Every ref in the store with when its snapshot was made: other sessions' too. */
export async function listRefs($: EngineInterface, s: Store): Promise<{ name: string; at: number }[] | undefined> {
  const r = await exec($, storeArgv(s, ['for-each-ref', '--format=%(refname) %(committerdate:unix)', 'refs/cockpit/']), { timeoutMs: 30_000 })
  if (!r.isOk) return undefined
  return r.stdout
    .split('\n')
    .map(line => line.split(' '))
    .filter(parts => parts.length === 2)
    .map(([name, at]) => ({ name: name ?? '', at: Number(at) * 1000 }))
}

/** How much disk the store takes, in KiB. */
export async function storeSizeKB($: EngineInterface, s: Store): Promise<number | undefined> {
  const r = await exec($, storeArgv(s, ['count-objects', '-v']), { timeoutMs: 20_000 })
  if (!r.isOk) return undefined
  const kb = (key: string) => Number(new RegExp(`^${key}: (\\d+)`, 'm').exec(r.stdout)?.[1] ?? 0)
  return kb('size') + kb('size-pack') + kb('size-garbage')
}

/** Packs the store and lets go of what no ref holds, sparing anything an hour old or newer: another session may be writing it. */
export async function packStore($: EngineInterface, s: Store): Promise<GitAnswer> {
  return exec($, storeArgv(s, ['gc', '--quiet', '--prune=1.hour.ago']), { timeoutMs: 600_000 })
}

// ── what the snapshot's own ignore rules cover ──────────────────────────────

const isIgnoreFile = (path: string) => path === '.gitignore' || path.endsWith('/.gitignore')

/** Whether a change touches the ignore rules a folder carries. */
export const changesRules = (paths: readonly string[]) => paths.some(isIgnoreFile)

/**
 * Which of the paths a snapshot's own ignore rules cover. A file git ignored
 * when the snapshot was made is not in it, whether it was there or not; if the
 * rules changed since, the file is held now and looks made since. So the
 * snapshot's rules are asked: its `.gitignore` files, with the repository's
 * own `info/exclude` and the person's global list as the snapshot kept them
 * (`then`; as they are now for a snapshot made before they were kept).
 *
 * Where no `.gitignore` differs (`isSameRules`) the work tree's own are the
 * snapshot's, and one command asks. Otherwise the snapshot's are written into
 * a folder of the store's and asked there. Nothing of the repository is
 * written either way: `--no-index` doesn't so much as read its index.
 */
export async function ignoredBy($: EngineInterface, s: Store, tree: string, paths: readonly string[], isSameRules: boolean, then?: Rules): Promise<Set<string> | { unknown: string }> {
  if (!paths.length) return new Set()
  if (!isOid(tree)) return { unknown: 'that snapshot is not one the store made' }
  // The two lists outside the work tree, where the snapshot kept them and they
  // are others today: the snapshot's are asked, from a file of the store's.
  let lists: string | undefined
  if (then) {
    const now = await readRules($, s)
    if (!now) return { unknown: "today's ignore lists outside the folder could not be read" }
    if (!isSameLists(then, now)) {
      if (then.isHash) return { unknown: "the ignore lists outside the folder changed since, and the snapshot's were too long to keep" }
      lists = `${then.global}\n${then.info}\n`
    }
  }
  const ask = async (argv: readonly string[]): Promise<Set<string> | { unknown: string }> => {
    // check-ignore refuses `--literal-pathspecs` ("pathspec magic not supported
    // by this command"). A name that starts with `./` is read as it stands: no
    // `:(…)` magic, and check-ignore matches no pattern in a name it is given.
    const r = await exec($, argv, { stdin: zList(paths.map(path => `./${path}`)), timeoutMs: 60_000 })
    if (r.isOk) return r.isCut ? { unknown: 'more than 4 MiB of names are covered' } : new Set(splitZ(r.stdout).map(path => path.replace(/^\.\//, '')))
    // git's way of saying that none is covered.
    return r.code === 1 ? new Set() : { unknown: r.why }
  }
  const check = ['check-ignore', '--no-index', '-z', '--stdin']
  if (isSameRules && lists === undefined) return ask(repoArgv(s.root, check, false))

  const names = await exec($, storeArgv(s, ['ls-tree', '-r', '-z', '--name-only', tree]), { timeoutMs: 60_000 })
  if (!names.isOk) return { unknown: names.why }
  if (names.isCut) return { unknown: 'the snapshot lists more than 4 MiB of names' }
  const rules = splitZ(names.stdout).filter(isIgnoreFile)
  const nonce = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`
  const folder = `${s.dir}/cockpit/rules/${nonce}`
  const index = `${folder}.index`
  try {
    const made = await exec($, ['mkdir', '-p', '--', folder], { timeoutMs: 10_000 })
    if (!made.isOk) return { unknown: made.why }
    if (rules.length) {
      const read = await exec($, storeArgv(s, ['read-tree', tree], index), { timeoutMs: 120_000 })
      if (!read.isOk) return { unknown: read.why }
      const out = await exec($, storeArgv(s, ['checkout-index', '-z', '--stdin', `--prefix=${folder}/`], index), { stdin: zList(rules), timeoutMs: 120_000 })
      if (!out.isOk) return { unknown: out.why }
    }
    if (lists === undefined) return await ask(['env', ...dropped, ...SAFE, 'GIT_OPTIONAL_LOCKS=0', 'git', '--git-dir', s.common, '--work-tree', folder, '-C', folder, '-c', 'core.fsmonitor=false', ...check])
    // Asked of the store, which has no list of its own and reads no config but
    // what is given here: the global list first, the repository's own after it,
    // so that the repository's has the last word as it does in git.
    await $.fs.write(`${folder}.lists`, lists)
    const own = ['GIT_CONFIG_GLOBAL=/dev/null', 'GIT_CONFIG_NOSYSTEM=1', 'GIT_OPTIONAL_LOCKS=0', 'git', '--git-dir', s.dir, '--work-tree', folder, '-C', folder]
    return await ask(['env', ...dropped, ...SAFE, ...own, '-c', 'core.fsmonitor=false', '-c', `core.excludesFile=${folder}.lists`, '-c', `core.ignorecase=${s.folds === true}`, ...check])
  } catch (error) {
    return { unknown: plain(error instanceof Error ? error.message : String(error), 120) }
  } finally {
    await $.fs.remove(`${folder}.lists`).catch(() => undefined)
    // The folder is the store's own, made a moment ago under a name of its own.
    await exec($, ['rm', '-r', '--', folder], { timeoutMs: 30_000 })
    await $.fs.remove(index).catch(() => undefined)
    await $.fs.remove(`${index}.lock`).catch(() => undefined)
  }
}

// ── writing files back ───────────────────────────────────────────────────────

/** Files changed on disk since the session's index was last made: since its last snapshot. */
export async function changedSince($: EngineInterface, s: Store): Promise<Set<string> | undefined> {
  const r = await exec($, storeArgv(s, ['ls-files', '-z', '-m']), { timeoutMs: 60_000 })
  // A list cut short names not every changed file: that is no answer.
  return r.isOk && !r.isCut ? new Set(splitZ(r.stdout)) : undefined
}

/**
 * Writes files from a snapshot's tree into the work tree, through an index of
 * its own that the session's is never mixed with. Without `-f`: a file already
 * there is not overwritten and a folder in the way is not emptied, so the
 * caller removes what it saved first, and anything unexpected is refused.
 * The tree is read once (`openTree`), and written from in as many steps as
 * the caller likes.
 */
export async function openTree($: EngineInterface, s: Store, tree: string): Promise<{ isOk: true; index: string } | { isOk: false; why: string }> {
  if (!isOid(tree)) return { isOk: false, why: NOT_OID.isOk ? '' : NOT_OID.why }
  // A name of its own each time: a lock a killed command left on an earlier one trips nothing.
  const index = `${s.index}.${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}.restore.tmp`
  const read = await exec($, storeArgv(s, ['read-tree', tree], index), { timeoutMs: 120_000 })
  if (read.isOk) return { isOk: true, index }
  await closeTree($, index)
  return { isOk: false, why: read.why }
}

export async function writeFromTree($: EngineInterface, s: Store, index: string, paths: readonly string[]): Promise<{ isOk: boolean; why?: string }> {
  const out = await exec($, storeArgv(s, ['checkout-index', '-z', '--stdin'], index), { stdin: zList(paths), timeoutMs: 600_000 })
  return out.isOk ? { isOk: true } : { isOk: false, why: out.why }
}

export async function closeTree($: EngineInterface, index: string) {
  await $.fs.remove(index).catch(() => undefined)
  await $.fs.remove(`${index}.lock`).catch(() => undefined)
}
