// One folder of the tree, read when it opens and never before. Links are
// looked up, not followed; a folder holding a `.git` of its own is marked a
// repository, a submodule or a worktree; git says what it ignores; and every
// file a secret's name or a permission rule protects carries a guard.
import type { EngineInterface } from 'claude-code'

import type { FilesEntry, FilesListing, FilesRoot } from '../../types'
import { plain } from '../model'
import { readText } from '../shared/engine'
import { eachLimited, ignoredIn, insideReal, realOf } from './git'
import { leadsGuard, outsideGuard, ruleGuard } from './guard'
import { GONE, HEAVY, coverSeen, firstInOrder, joinPath, secretFolder, secretReason, whyInWords } from './model'

/** Entries kept for one folder; past them the folder says how many more there are. */
export const LISTING_KEEP = 5000
/** Entries of one folder looked up one by one, at most: links for where they lead, folders for a repository of their own, files against the rules. */
export const LINKS_MOST = 200
export const LOOKUPS_MOST = 300

/**
 * `isInIgnored`: the folder is ignored, or is git's own data, so all of it is.
 * `isForeign`: it lies in a repository of its own, whose ignore rules the
 * root's git cannot read.
 */
export type ListOptions = { isInIgnored: boolean; isForeign: boolean; hasRules: boolean; now: number }

export async function listFolder($: EngineInterface, r: FilesRoot, rel: string, o: ListOptions): Promise<FilesListing> {
  const abs = rel ? `${r.root}/${rel}` : r.root
  const failed = (why: string): FilesListing => ({ at: o.now, entries: [], more: 0, why: plain(coverSeen(whyInWords(why)), 120) })
  // Nothing outside the root, through `..` or a link: the real path must lie inside it.
  const real = await realOf($, abs)
  if (real === undefined) return failed(GONE)
  if (insideReal(r.real, real) === undefined) return failed('it leads outside the folder')
  let listed: Awaited<ReturnType<EngineInterface['fs']['list']>>
  try {
    // The place that was checked is the place that is listed, whatever the name leads to a moment later.
    listed = await $.fs.list(real)
  } catch (error) {
    return failed(error instanceof Error ? error.message : String(error))
  }
  const all: FilesEntry[] = listed.map(e => ({ name: e.name, kind: e.isLink ? ('link' as const) : e.kind === 'other' ? ('other' as const) : e.kind, size: e.size, mtimeMs: e.mtimeMs }))
  // Only those kept are put in order: a folder of 200,000 entries is not sorted whole for the 5,000 shown.
  const entries = firstInOrder(all, LISTING_KEEP)
  const skipped: string[] = []
  const past = (n: number, most: number, what: string) => {
    if (n > most) skipped.push(`${what} past the first ${most}: ${(n - most).toLocaleString('en-US')} not looked up`)
  }
  const links = entries.filter(e => e.kind === 'link')
  past(links.length, LINKS_MOST, 'links')

  // A link says where it leads: inside the root, outside it, or nowhere.
  await eachLimited(
    links.slice(0, LINKS_MOST),
    8,
    async e => {
      const stat = await $.fs.stat(`${abs}/${e.name}`, { resolve: true }).catch(() => undefined)
      if (!stat?.realPath) {
        e.leads = 'nowhere'
        return
      }
      const inside = insideReal(r.real, stat.realPath)
      if (inside === undefined) {
        e.leads = 'outside'
        e.target = stat.realPath
        // Outside the folder a secret's name still earns the lock: a link to `~/.aws/credentials`.
        const there = outsideGuard(r, stat.realPath, stat.kind === 'dir')
        if (there) e.guard = there
      } else {
        e.leads = stat.kind === 'dir' ? 'dir' : 'file'
        e.target = inside
        // A link is guarded by where it leads: `notes.txt` leading to `.env` is `.env`.
        const there = leadsGuard(r, inside, stat.realPath, stat.kind === 'dir')
        if (there) e.guard = there
      }
      if (o.hasRules && !e.guard) {
        const there = await ruleGuard($, stat.realPath)
        if (there) e.guard = `it leads to ${inside === undefined ? 'outside the folder' : inside}: ${there}`
      }
    },
  )

  // A folder with a `.git` of its own is a row, never a place the tree descends into by itself.
  if (!o.isInIgnored) {
    const folders = entries.filter(e => e.kind === 'dir' && !HEAVY.has(e.name))
    past(folders.length, LOOKUPS_MOST, 'folders, for a repository of their own,')
    await eachLimited(
      folders.slice(0, LOOKUPS_MOST),
      8,
      async e => {
        const git = await $.fs.stat(`${abs}/${e.name}/.git`).catch(() => undefined)
        if (!git) return
        if (git.kind === 'dir') e.repo = 'repo'
        else {
          const pointer = await readText($, `${abs}/${e.name}/.git`)
          e.repo = /\/worktrees\//.test(pointer) ? 'worktree' : /\/modules\//.test(pointer) ? 'submodule' : 'repo'
        }
      },
    )
  }

  // Inside an ignored folder everything is ignored; elsewhere git says.
  let ignoreWhy: string | undefined
  if (o.isInIgnored) for (const e of entries) e.isIgnored = true
  else if (o.isForeign) ignoreWhy = 'it is a repository of its own'
  else if (r.isRepo && entries.length) {
    const answer = await ignoredIn($, r, entries.map(e => joinPath(rel, e.name)))
    if ('why' in answer) ignoreWhy = answer.why
    else for (const e of entries) if (answer.ignored.has(joinPath(rel, e.name))) e.isIgnored = true
  }

  // Guards: a secret's name always; a permission rule where the session has any that could apply.
  for (const e of entries) {
    if (e.kind === 'dir') continue
    // By its path from the root, and by where the folder really is: one reached through a link, or a root that is itself in `~/.aws`.
    const why = secretReason(joinPath(rel, e.name)) ?? secretReason(`${real}/${e.name}`, r.real)
    if (why) e.guard = why
  }
  // A guard's lock on a folder of credentials, so the person sees it before opening it.
  for (const e of entries) {
    const why = e.kind === 'dir' ? secretFolder(joinPath(rel, e.name)) : undefined
    if (why) e.guard = why
  }
  if (o.hasRules) {
    const unjudged = entries.filter(e => e.kind !== 'dir' && !e.guard)
    past(unjudged.length, LOOKUPS_MOST, 'files, for a rule that locks them,')
    await eachLimited(
      unjudged.slice(0, LOOKUPS_MOST),
      8,
      async e => {
        // Asked by the path as spelled, and by the real one where a link above makes them differ: a rule names the real folder.
        const why = (await ruleGuard($, `${abs}/${e.name}`)) ?? (real === abs ? undefined : await ruleGuard($, `${real}/${e.name}`))
        if (why) e.guard = why
      },
    )
  }
  // The folder's own time, so that one too large to keep whole is listed again only once it changed.
  const own = all.length > entries.length ? await $.fs.stat(abs).catch(() => undefined) : undefined
  return { at: o.now, entries, more: all.length - entries.length, ...(ignoreWhy ? { ignoreWhy } : {}), ...(skipped.length ? { skipped } : {}), ...(own ? { mtimeMs: own.mtimeMs } : {}) }
}
