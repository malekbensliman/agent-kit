// Restoring files to a snapshot: the steps that touch the disk. The order is
// the safety: list first, save what is there, check nothing still works,
// remove only what the save holds and is unchanged, write without force, then
// read it all back. Losing someone's work is the worst thing this can do, so
// at every doubt a file is left as it is and the tab says why.
import type { EngineInterface } from 'claude-code'

import type { TimelineSkip } from '../../types'
import { parseJson } from '../shared/engine'
import { OWNER_ONLY, changedSince, changesRules, closeTree, commitInfo, ignoredBy, isOid, openTree, readFolders, readModes, setModes, snapshot, treeChanges, writeFromTree } from './git'
import type { Snapped, Store } from './git'
import { blockedNow, deepestFirst, foldKey, foldersOf, gitMode, isSecretName, modeChanges, planRestore } from './model'
import type { Change, Manifest, Plan, There } from './model'

export type Target = { commit: string; tree: string; manifest: Manifest }

export type Made = { isOk: true; base: Extract<Snapped, { isOk: true }>; target: Target; plan: Plan } | { isOk: false; why: string }

const FAR = 180_000

/** A snapshot's tree and manifest, or why it can't be restored. */
export async function targetOf($: EngineInterface, s: Store, commit: string): Promise<Target | string> {
  const info = await commitInfo($, s, commit)
  return info ? { commit, ...info } : 'that snapshot is no longer in the store'
}

/**
 * What restoring `commit` would do now: a snapshot of what is there (`base`),
 * and the list of files it would put back, change or remove.
 */
export async function makePlan($: EngineInterface, s: Store, commit: string, o: { maxBytes: number; previous?: string }): Promise<Made> {
  const target = await targetOf($, s, commit)
  if (typeof target === 'string') return { isOk: false, why: target }
  const base = await snapshot($, s, 'probe', { deadline: (await $.clock.now()) + FAR, maxBytes: o.maxBytes, previous: o.previous })
  if (!base.isOk) return { isOk: false, why: `could not read what is there now: ${base.why}` }
  return planAgainst($, s, base, target)
}

/** The list against a snapshot of what is there that was made already. */
export async function planAgainst($: EngineInterface, s: Store, base: Extract<Snapped, { isOk: true }>, target: Target): Promise<Made> {
  const between = await treeChanges($, s, base.commit, target.commit)
  if (!between.isOk) return { isOk: false, why: between.why }
  // A file whose permission bits alone differ is a change too, though git sees none.
  const changed = { changes: [...between.changes, ...modeChanges(between.changes, base.manifest, target.manifest)].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)) }
  const paths = (status: Change['status']) => changed.changes.filter(c => c.status === status).map(c => c.path)
  // What stands where the snapshot's files go, and which of the files to
  // remove the snapshot's own ignore rules cover: both before anything is decided.
  const there = await lookThere($, s, paths('A'))
  const ignoredThen = await ignoredBy($, s, target.tree, paths('D'), !changesRules(changed.changes.map(c => c.path)), target.manifest.rules)
  const wroteAnew = await wroteBy($, s, base.commit, target.commit)
  const isSecret = (path: string) => isSecretName(path, s.root)
  return { isOk: true, base, target, plan: planRestore(changed.changes, base.manifest, target.manifest, new Set(), { there, ignoredThen, isSecret, wroteAnew }) }
}

// ── what a restore wrote anew ───────────────────────────────────────────────
// Undoing a restore goes back to the save it made first. A file the restore
// put back that this save's ignore rules cover would stay: the save can't
// know whether it was there. The restore itself does know, since it never
// writes over a file that is there. So it notes, under the save's name, which
// files it wrote anew and what the folder was when it had done.

const MAX_WROTE = 5000
const WROTE_KEPT_MS = 90 * 24 * 3_600_000

const wroteFile = (s: Pick<Store, 'dir'>, before: string) => `${s.dir}/cockpit/restores/${before}.json`

async function noteWrote($: EngineInterface, s: Store, before: string, after: string, wrote: readonly string[]) {
  if (!isOid(before) || !isOid(after) || !wrote.length || wrote.length > MAX_WROTE) return
  const folder = `${s.dir}/cockpit/restores`
  try {
    await $.process.run(['mkdir', '-p', '--', folder], { timeoutMs: 10_000 })
    await $.fs.write(wroteFile(s, before), `${JSON.stringify({ v: 1, after, wrote })}\n`)
    // Notes of restores long past go: this folder is the store's own.
    const now = await $.clock.now()
    for (const e of await $.fs.list(folder)) if (e.kind === 'file' && now - e.mtimeMs > WROTE_KEPT_MS) await $.fs.remove(`${folder}/${e.name}`).catch(() => undefined)
  } catch {
    // Without the note an undo leaves such files and says so: nothing is lost.
  }
}

/** Where `target` is the save a restore made first: the files that restore wrote anew that are still as it left them. */
async function wroteBy($: EngineInterface, s: Store, base: string, target: string): Promise<Set<string> | undefined> {
  const note = parseJson(await $.fs.read(wroteFile(s, target)).catch(() => '')) as { v?: unknown; after?: unknown; wrote?: unknown } | undefined
  if (note?.v !== 1 || !isOid(note.after) || !Array.isArray(note.wrote)) return undefined
  const wrote = note.wrote.filter((path): path is string => typeof path === 'string')
  if (base === note.after) return new Set(wrote)
  const since = await treeChanges($, s, note.after, base)
  if (!since.isOk) return undefined
  const touched = new Set(since.changes.map(c => c.path))
  return new Set(wrote.filter(path => !touched.has(path)))
}

// Past this many entries a folder in the way is not listed further: it stays.
const WALK_MAX = 2000

/** The files and links in a folder, and the folders, as the disk spells them, from the work tree's top. A link is never entered. */
async function walk($: EngineInterface, root: string, folder: string): Promise<{ files: string[]; dirs: string[]; isCut: boolean }> {
  const files: string[] = []
  const dirs: string[] = []
  const todo = [folder]
  while (todo.length) {
    const at = todo.pop() as string
    let list
    try {
      list = await $.fs.list(`${root}/${at}`)
    } catch {
      // A folder that can't be read may hold anything.
      return { files, dirs, isCut: true }
    }
    for (const e of list) {
      const path = `${at}/${e.name}`
      if (e.kind === 'dir' && !e.isLink) {
        dirs.push(path)
        todo.push(path)
      } else files.push(path)
      if (files.length + dirs.length > WALK_MAX) return { files, dirs, isCut: true }
    }
  }
  return { files, dirs, isCut: false }
}

/**
 * What is on the disk where files would be put back, by the folders' own
 * listings: a path is there only in that very spelling, and never through a
 * link (`stat` would follow one, and on a Mac finds `Notes.txt` where
 * `notes.txt` is).
 */
export async function lookThere($: EngineInterface, s: Store, paths: readonly string[]): Promise<Map<string, There>> {
  const there = new Map<string, There>()
  if (!paths.length) return there
  const disk = await readFolders($, s.root, paths, s.folds === true)
  for (const path of paths) {
    const by = disk.beyond(path)
    if (by !== undefined) {
      there.set(path, { state: 'through', by: disk.spelling(by), isLink: disk.entry(by)?.isLink === true })
      continue
    }
    const entry = disk.entry(path)
    if (!entry) continue
    const as = disk.spelling(path)
    if (entry.kind === 'dir' && !entry.isLink) {
      const inside = await walk($, s.root, as)
      there.set(path, { state: 'dir', as, holds: inside.files, isCut: inside.isCut })
    } else there.set(path, as === path ? { state: 'there' } : { state: 'other', as })
  }
  return there
}

export type Restored = {
  /** Files written as the snapshot has them, and files removed. */
  written: string[]
  removed: string[]
  /** Files it tried and could not, or found not as the snapshot says afterwards. */
  failed: TimelineSkip[]
  /** The snapshot of the files once it was done, when one could be made. */
  after?: Extract<Snapped, { isOk: true }>
  /** Why it stopped before writing anything, when it did. */
  refused?: string
  /** Folders it removed because nothing was left in them. No snapshot holds a folder, so undoing does not bring an empty one back. */
  emptied?: string[]
}

export type RestoreOptions = {
  target: Target
  plan: Plan
  maxBytes: number
  /** What still works and could write, in words; '' when nothing does. Asked again right before writing. */
  waits: () => Promise<string>
  /** Called as files are written. */
  progress: (done: number, total: number) => Promise<void>
  /** The save made first, by its commit: what the restore wrote anew is noted under it, for undoing. */
  before?: string
}

// Files written in one step. The old copies of a step's files go right before
// it, so a session killed in the middle leaves at most this many files missing.
const BATCH = 100

/**
 * Writes the plan out. The caller has saved what is there as a snapshot of
 * its own point, and found it the same as when the list was made: the
 * session's index is that snapshot, so `changedSince` names any file changed
 * after it, and such a file is not touched.
 */
export async function restoreFiles($: EngineInterface, s: Store, o: RestoreOptions): Promise<Restored> {
  const failed: TimelineSkip[] = []
  const fail = (path: string, why: string) => failed.push({ path, why })
  const isFailed = (path: string) => failed.some(f => f.path === path)

  const waiting = await o.waits()
  if (waiting) return { written: [], removed: [], failed, refused: `waits for ${waiting}` }
  // What each file to remove stands at, read before the files are compared
  // with the save: a write after this look changes it, and the removal then
  // doesn't happen. A write before it shows in the comparison.
  const stands = new Map<string, number>()
  const leaving = o.plan.items.filter(i => i.does !== 'put back').map(i => i.path)
  for (let i = 0; i < leaving.length; i += 16) {
    await Promise.all(
      leaving.slice(i, i + 16).map(async path => {
        const version = (await $.fs.stat(`${s.root}/${path}`).catch(() => undefined))?.version
        if (version !== undefined) stands.set(path, version)
      }),
    )
  }
  // Where the snapshot doesn't know its files' permission bits, a changed file keeps the ones it has.
  const kept = o.target.manifest.modes ? undefined : await readModes($, s, o.plan.items.filter(i => i.does === 'change').map(i => i.path))
  const changed = await changedSince($, s)
  if (!changed) return { written: [], removed: [], failed, refused: 'could not check that the files are as they were saved' }
  for (const item of o.plan.items) if (changed.has(item.path)) fail(item.path, 'changed after the save, so it was left as it is')
  // The disk is looked at once more, as the list was made: a file git ignores
  // shows in no save. One that came into a folder the restore would empty
  // stops it all before anything is removed: the folder would be left half
  // emptied, neither as it was nor as the snapshot has it.
  const there = await lookThere($, s, o.plan.items.filter(i => i.does === 'put back').map(i => i.path))
  const inWay = blockedNow(o.plan.items.filter(i => !isFailed(i.path)), there)
  const half = inWay.find(i => there.get(i.path)?.state === 'dir')
  if (half) return { written: [], removed: [], failed: [], refused: `found ${half.path} changed since the list was made (${half.why}), so the list has to be made again` }

  // Every folder a file goes into must be a folder of the work tree, not a
  // link that leads elsewhere and not a file: a folder that is a file or a
  // link the restore removes is fine, as it goes first.
  const removing = new Set(o.plan.items.filter(i => i.does === 'remove').map(i => i.path))
  const folderOk = new Map<string, boolean>()
  for (const item of o.plan.items) {
    if (isFailed(item.path)) continue
    for (const folder of foldersOf(item.path)) {
      if (!folderOk.has(folder)) {
        const st = await $.fs.stat(`${s.root}/${folder}`).catch(() => undefined)
        folderOk.set(folder, st === undefined || removing.has(folder) || (!st.isLink && st.kind === 'dir'))
      }
      if (!folderOk.get(folder)) {
        fail(item.path, `${folder} is a link or a file here, so nothing is written through it`)
        break
      }
    }
  }

  // Anything else that came into the way costs only its own file.
  for (const i of inWay) if (!isFailed(i.path)) fail(i.path, i.why)

  // Removals first: each file is held by the save, unchanged since, so each can come back.
  const removed: string[] = []
  const takeOld = async (path: string): Promise<boolean> => {
    const took = await take($, `${s.root}/${path}`, stands.get(path))
    if (took === 'changed') fail(path, 'changed in the moment before it would have been removed, so it was left as it is')
    else if (took !== 'gone') fail(path, `could not be removed: ${took}`)
    return took === 'gone'
  }
  for (const path of deepestFirst([...removing].filter(path => !isFailed(path)))) if (await takeOld(path)) removed.push(path)
  // Folders the removals emptied go too, deepest first; one still holding
  // anything (an ignored file, say) stays, and so does what's in it.
  const emptied: string[] = []
  const dropFolder = async (folder: string) => {
    const isGone = await $.fs.remove(`${s.root}/${folder}`).then(
      () => true,
      () => false,
    )
    if (isGone) emptied.push(folder)
  }
  for (const folder of deepestFirst([...new Set(removed.flatMap(foldersOf))])) await dropFolder(folder)
  // A folder where a file goes, emptied of its files, may still hold empty
  // folders: those go too. One that holds anything refuses to, and stays.
  for (const item of o.plan.items) {
    const was = there.get(item.path)
    if (was?.state !== 'dir' || isFailed(item.path)) continue
    const inside = await walk($, s.root, was.as)
    if (inside.files.length || inside.isCut) continue
    for (const folder of deepestFirst([was.as, ...inside.dirs])) await dropFolder(folder)
  }

  // A folder still where a file goes holds what no snapshot has: leave it.
  for (const item of o.plan.items) {
    if (item.does === 'remove' || isFailed(item.path)) continue
    const st = await $.fs.stat(`${s.root}/${item.path}`).catch(() => undefined)
    if (st && !st.isLink && st.kind === 'dir') fail(item.path, 'a folder is in the way that could not be emptied, so it was left as it is')
  }
  // Then the writes, a step at a time. A changed file's old copy goes right
  // before the step that writes it anew, not all of them first: until then
  // the folder holds it, and a restore cut off leaves little missing.
  const changing = new Set(o.plan.items.filter(i => i.does === 'change').map(i => i.path))
  const planned = o.plan.items.filter(i => i.does !== 'remove' && !isFailed(i.path)).map(i => i.path)
  let gitSaid = ''
  const tree = planned.length ? await openTree($, s, o.target.tree) : undefined
  if (tree && !tree.isOk) {
    // Nothing more was removed: the files to change are as they were.
    for (const path of planned) fail(path, `could not be written: the snapshot could not be read (${tree.why})`)
  } else if (tree) {
    try {
      for (let i = 0; i < planned.length; i += BATCH) {
        const batch: string[] = []
        for (const path of planned.slice(i, i + BATCH)) if (!changing.has(path) || (await takeOld(path))) batch.push(path)
        // git stops at the first file it cannot write and names only that one:
        // which files were written is for the check below to say, file by file.
        const out = batch.length ? await writeFromTree($, s, tree.index, batch) : { isOk: true }
        if (!out.isOk) gitSaid = out.why ?? ''
        await o.progress(Math.min(planned.length, i + BATCH), planned.length)
      }
    } finally {
      await closeTree($, tree.index)
    }
  }
  const writes = planned.filter(path => !isFailed(path))

  // The permission bits. git keeps one of them and writes the rest by the
  // umask of this moment, so each written file is looked at: it gets the bits
  // the snapshot notes, or those git gave such a file when the snapshot was
  // made (`like`, from a file of the store's that git made then). Where the
  // snapshot doesn't know its files' bits, a file is never opened wider than
  // it was today: it keeps the bits it had, or its owner's alone if it was
  // not there.
  const got = writes.length ? await readModes($, s, writes) : undefined
  const noted = o.target.manifest.modes ? new Map(o.target.manifest.modes) : undefined
  const runs = (mode: string) => (Number.parseInt(mode, 8) & 0o100) !== 0
  const bits: [string, string][] = []
  for (const path of writes) {
    const has = got?.of.get(path)
    // A link has no bits of its own, and a file git could not write is not there to set.
    if (got && has === undefined) continue
    const had = kept?.of.get(path)
    const want = noted
      ? (noted.get(path) ?? (got && has !== undefined ? gitMode(got.like, runs(has)) : undefined))
      : has === undefined
        ? OWNER_ONLY
        : had !== undefined
          ? gitMode(had, runs(has))
          : (Number.parseInt(has, 8) & 0o700).toString(8)
    if (want !== undefined && want !== has) bits.push([path, want])
  }
  const unset = bits.length ? await setModes($, s.root, await thereNow($, s, bits)) : new Map<string, string>()

  // Read it all back: every file touched must now be as the snapshot says.
  const after = await snapshot($, s, 'after', { deadline: (await $.clock.now()) + FAR, maxBytes: o.maxBytes })
  if (!after.isOk) {
    for (const path of [...writes, ...removed]) if (!isFailed(path)) fail(path, `could not be checked: ${after.why}`)
    return { written: writes.filter(p => !isFailed(p)), removed: removed.filter(p => !isFailed(p)), failed, ...(emptied.length ? { emptied } : {}) }
  }
  const left = await treeChanges($, s, after.commit, o.target.commit)
  const differs = left.isOk ? stillDiffer(left.changes, s.folds === true) : undefined
  const wrongBits = new Set(modeChanges(left.isOk ? left.changes : [], after.manifest, o.target.manifest).map(c => c.path))
  for (const path of [...writes, ...removed]) {
    if (isFailed(path)) continue
    if (!differs) fail(path, 'could not be checked afterwards')
    else if (differs.has(path)) fail(path, removing.has(path) ? 'is still there' : `is not as the snapshot says${gitSaid ? ` (git stopped with: ${gitSaid})` : ''}`)
    else if (unset.has(path) || wrongBits.has(path)) fail(path, `was written, but its permission bits could not be set as the snapshot has them${unset.has(path) ? `: ${unset.get(path)}` : ''}`)
  }
  const written = writes.filter(p => !isFailed(p))
  const isWritten = new Set(written)
  if (o.before) await noteWrote($, s, o.before, after.commit, o.plan.items.filter(i => i.does === 'put back' && isWritten.has(i.path)).map(i => i.path))
  return { written, removed: removed.filter(p => !isFailed(p)), failed, after, ...(emptied.length ? { emptied } : {}) }
}

/**
 * Removes one file, only while it stands at the version it was seen at when
 * one is known: a file written since stays (`changed`). Whatever the removal
 * answers, a file that is gone afterwards is gone: a file counted as still
 * there would not be written again, and be neither the old nor the new.
 */
async function take($: EngineInterface, path: string, at: number | undefined): Promise<'gone' | 'changed' | string> {
  let why = 'the removal gave no answer'
  try {
    if (at === undefined) {
      await $.fs.remove(path)
      return 'gone'
    }
    const answer: { isDeleted?: unknown } | undefined = await $.fs.remove(path, { ifVersion: at })
    if (typeof answer?.isDeleted === 'boolean') return answer.isDeleted ? 'gone' : 'changed'
  } catch (error) {
    why = String(error instanceof Error ? error.message : error).slice(0, 120)
  }
  const isThere = await $.fs.stat(path).then(
    () => true,
    () => false,
  )
  return isThere ? why : 'gone'
}

/** Those of the files that are regular files on the disk now, by their folders' listings: bits are set on nothing else. */
async function thereNow($: EngineInterface, s: Store, bits: readonly (readonly [string, string])[]): Promise<(readonly [string, string])[]> {
  const disk = await readFolders($, s.root, bits.map(([path]) => path), false)
  return bits.filter(([path]) => {
    const entry = disk.entry(path)
    return entry?.kind === 'file' && !entry.isLink && disk.beyond(path) === undefined
  })
}

/**
 * The paths still different after a restore. On a disk that takes two
 * spellings for one name, a file written into a folder that stayed under its
 * other spelling is the same file: the same content under two spellings is no
 * difference.
 */
export function stillDiffer(changes: readonly Change[], ignoreCase: boolean): Set<string> {
  const differs = new Set(changes.map(c => c.path))
  if (!ignoreCase) return differs
  const added = changes.filter(c => c.status === 'A')
  for (const d of changes.filter(c => c.status === 'D')) {
    const twin = added.find(a => foldKey(a.path) === foldKey(d.path) && a.newOid === d.oldOid && a.newMode === d.oldMode)
    if (twin) {
      differs.delete(d.path)
      differs.delete(twin.path)
    }
  }
  return differs
}
