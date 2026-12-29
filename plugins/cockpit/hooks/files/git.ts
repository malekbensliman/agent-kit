// What the Files tab asks git: where the repository is, what changed, what it
// ignores and where a file first changed. It only reads. `--no-optional-locks`
// keeps git from taking the index lock, so a refresh never makes one of
// Claude's own git commands fail on it.
import type { EngineInterface } from 'claude-code'

import type { FilesRoot, FilesStatus } from '../../types'
import { mask, plain } from '../model'
import { GIT_ENV, ask } from '../shared/engine'
import { PERSON_SCOPES, coverSeen, entryIn, filterFence, firstChange, parseFilters, parseStatus, underRoot } from './model'

// `--literal-pathspecs` is not among these: tried with git 2.98, `check-ignore` then refuses every
// path ("pathspec magic not supported by this command: 'literal'"), and nothing is marked ignored.
// The one command that takes a name as a pattern, the diff, says `:(literal)` before it instead;
// with the flag as well, that prefix would be read as part of the name.
// A tab that reads by itself starts as little of what a repository chose as it can: not the
// program its config names in `core.fsmonitor`, which `status` would run, and for the diff no
// `textconv` and no external diff program. A clean filter (`filter.x.clean`, named in
// `.gitattributes`) is another matter. In the repository the session started in it runs for
// `status` and `diff`, as for the person's own `git status` there: it is nearly always git-lfs
// or git-crypt, and without it every such file would read as changed. In any other repository
// (Claude's `cd` can lead into an unpacked archive or a clone under `vendor/`) the filters its
// own config sets are switched off first, see `fenceOf`, and the tab says so.
// Every call goes with the shared `GIT_ENV`: git's words in English, and nothing fetched, so a
// clone that left files out never starts the program its config names for a missing one.
const GIT = ['git', '--no-optional-locks', '-c', 'core.quotePath=false', '-c', 'core.fsmonitor=false'] as const

const inWords = (text: string) => plain(coverSeen(mask(text.split('\n').find(line => line.trim()) ?? '')), 120)

/** A few at a time: enough to be quick, few enough to leave the machine to the session. */
export async function eachLimited<T>(items: readonly T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0
  const lanes = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const item = items[next++] as T
      await fn(item).catch(() => undefined)
    }
  })
  await Promise.all(lanes)
}

/** Where a path really is, every link resolved; undefined where it leads nowhere or can't be looked at. */
export async function realOf($: EngineInterface, path: string): Promise<string | undefined> {
  return $.fs.stat(path, { resolve: true }).then(
    s => s.realPath,
    () => undefined,
  )
}

/** A path relative to a real root, when it lies inside it; undefined outside. */
export function insideReal(real: string, path: string | undefined): string | undefined {
  if (!path) return undefined
  if (path === real) return ''
  const head = real.endsWith('/') ? real : `${real}/`
  return path.startsWith(head) ? path.slice(head.length) : undefined
}

// Outside a repository nothing says whether the disk tells case apart: ask it,
// by looking the root up under another case.
async function isCaselessDisk($: EngineInterface, root: string, real: string | undefined): Promise<boolean> {
  const at = root.lastIndexOf('/')
  const name = root.slice(at + 1)
  const swapped = [...name].map(c => (c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase())).join('')
  if (!real || swapped === name) return false
  return (await realOf($, `${root.slice(0, at)}/${swapped}`)) !== undefined
}

export type Found = { root: FilesRoot; why?: string }

const lineOf = (text: string) => text.replace(/\n$/, '')

/**
 * Whose repository `root` is. The session's own is the one its first folder is in; a worktree
 * of it shares its config, and only what is set for that worktree alone is not the person's.
 * Where the session's folder can't be asked, the answer is `other`.
 */
async function whoseRepo($: EngineInterface, cwd: string, root: string): Promise<NonNullable<FilesRoot['whose']>> {
  const base = await Promise.resolve()
    .then(() => $.session.root())
    .catch(() => undefined)
  if (!base) return 'other'
  if (base === cwd) return 'session'
  const top = await ask($, base, ['git', 'rev-parse', '--show-toplevel'], 10_000)
  if (top.isOk && lineOf(top.stdout) === root) return 'session'
  const common = (at: string) => ask($, at, ['git', 'rev-parse', '--path-format=absolute', '--git-common-dir'], 10_000)
  const [here, there] = [await common(root), await common(base)]
  return here.isOk && there.isOk && lineOf(here.stdout) !== '' && lineOf(here.stdout) === lineOf(there.stdout) ? 'worktree' : 'other'
}

export type Fence = { args: string[]; off: string[] }

/**
 * What switches off the programs a repository that is not the session's names as filters:
 * asked of git each time, without running any, since its config can change between two reads.
 * `why` when that can't be known: then git is not asked for a status or a diff at all.
 */
export async function fenceOf($: EngineInterface, r: FilesRoot): Promise<Fence | { why: string }> {
  if (!r.isRepo || r.whose === 'session') return { args: [], off: [] }
  try {
    // All of them, and told apart here: a pattern given to git leaves out a filter whose name is no
    // text in the terminal's language, and a setting whose value holds one of git-lfs's.
    const ran = await $.process.run([...GIT, 'config', '--show-scope', '-z', '--list'], { cwd: r.root, timeoutMs: 10_000, env: { ...GIT_ENV } })
    if (ran.exitCode !== 0) return { why: `its filters could not be listed: ${inWords(ran.stderr) || `git exited with ${ran.exitCode}`}` }
    // A list cut short names only some of them.
    if (ran.isStdoutTruncated) return { why: 'its filters could not be listed: git answered more than can be read here' }
    // A worktree of the session's repository shares its config: what is set there is the person's too.
    return filterFence(parseFilters(ran.stdout), r.whose === 'worktree' ? [...PERSON_SCOPES, 'local'] : PERSON_SCOPES)
  } catch (error) {
    return { why: `its filters could not be listed: ${inWords(error instanceof Error ? error.message : String(error)) || 'git gave no answer'}` }
  }
}

/**
 * The folder the tab shows: the repository the session's folder is in, or
 * the folder itself outside one. `why` says git could not be asked at all.
 */
export async function findRoot($: EngineInterface, cwd: string): Promise<Found> {
  const top = await ask($, cwd, ['git', 'rev-parse', '--show-toplevel'], 10_000)
  const isRepo = top.isOk && top.stdout.replace(/\n$/, '') !== ''
  const why = !top.isOk && !/not a git repository/i.test(top.why) ? top.why : undefined
  const root = isRepo && top.isOk ? top.stdout.replace(/\n$/, '') : cwd
  const real = await realOf($, root)
  const caseless = isRepo ? await ask($, root, [...GIT, 'config', '--bool', 'core.ignorecase'], 10_000) : undefined
  const isCaseless = caseless ? caseless.isOk && caseless.stdout.trim() === 'true' : await isCaselessDisk($, root, real)
  const home = underRoot([root, real ?? root], cwd, cwd) ?? ''
  const whose = isRepo ? await whoseRepo($, cwd, root) : 'session'
  return { root: { root, real: real ?? root, isRepo, isCaseless, home, whose }, why }
}

/** git's status of the root: what changed, the branch, how far ahead and behind. Never a clean tree for a failure. */
export async function readGitStatus($: EngineInterface, r: FilesRoot, now: number, rootWhy?: string): Promise<FilesStatus> {
  const empty = { at: now, branch: '', commit: '', files: {}, dropped: 0 }
  if (rootWhy) return { ...empty, kind: 'failed', why: rootWhy }
  if (!r.isRepo) return { ...empty, kind: 'none' }
  const fence = await fenceOf($, r)
  if ('why' in fence) return { ...empty, kind: 'failed', why: fence.why }
  // git looks into a submodule with that submodule's own config: in a repository that is not the session's, it doesn't.
  const apart = r.whose === 'session' || r.whose === 'worktree' ? [] : ['--ignore-submodules=dirty']
  const answer = await ask($, r.root, [...GIT, ...fence.args, 'status', '--porcelain=v2', '--branch', '-z', '--untracked-files=normal', ...apart], 20_000)
  if (!answer.isOk) return { ...empty, kind: 'failed', why: answer.why }
  const parsed = parseStatus(answer.stdout)
  // Each changed file's time, so a command's change shows even where git's letters stay the same.
  const paths = Object.keys(parsed.files)
    .filter(p => !p.endsWith('/'))
    .slice(0, 300)
  await eachLimited(paths, 8, async path => {
    const stat = await $.fs.stat(`${r.root}/${path}`).catch(() => undefined)
    const git = entryIn(parsed.files, path)
    if (stat && git) git.mtimeMs = stat.mtimeMs
  })
  return { at: now, kind: 'repo', ...parsed, ...(fence.off.length ? { filtersOff: fence.off } : {}) }
}

/** Which of these paths git ignores, or why it could not say. Exit 1 is git's "none of them". */
export async function ignoredIn($: EngineInterface, r: FilesRoot, paths: readonly string[]): Promise<{ ignored: Set<string> } | { why: string }> {
  if (!paths.length) return { ignored: new Set() }
  try {
    const ran = await $.process.run([...GIT, 'check-ignore', '-z', '--stdin'], { cwd: r.root, stdin: `${paths.join('\0')}\0`, timeoutMs: 15_000, env: { ...GIT_ENV } })
    if (ran.exitCode > 1) return { why: inWords(ran.stderr) || `git exited with ${ran.exitCode}` }
    return { ignored: new Set(ran.stdout.split('\0').filter(Boolean)) }
  } catch (error) {
    return { why: inWords(error instanceof Error ? error.message : String(error)) || 'git gave no answer' }
  }
}

/** The first line of a file that differs from the last commit, where git can say. */
export async function firstChangeOf($: EngineInterface, r: FilesRoot, path: string): Promise<number | undefined> {
  if (!r.isRepo) return undefined
  // The name is this file's and no pattern: `[ab].txt` would else take `a.txt`'s first change for its own.
  // And no `textconv` program of the repository's runs to compare it.
  // A diff runs the clean filter too: fenced as the status is, or not asked.
  const fence = await fenceOf($, r)
  if ('why' in fence) return undefined
  const apart = r.whose === 'session' || r.whose === 'worktree' ? [] : ['--ignore-submodules=dirty']
  const answer = await ask($, r.root, [...GIT, ...fence.args, 'diff', 'HEAD', '--no-color', '--no-ext-diff', '--no-textconv', '--unified=0', ...apart, '--', `:(literal)${path}`], 10_000)
  return answer.isOk ? firstChange(answer.stdout) : undefined
}
