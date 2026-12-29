// When the tab reads again: a tool that changes files ends, a turn ends, the
// tab is opened or used, Refresh is pressed. A burst of calls is gathered into
// one read, a read asked for while one runs into one more after it, and a
// folder is listed only once it is open.
import type { EngineInterface } from 'claude-code'

import type { FilesRoot } from '../../types'
import { afterDrawing } from '../shared/after'
import { isTabShown } from '../shared/tabs'
import { findRoot, readGitStatus } from './git'
import { listFolder } from './listing'
import { NOT_READ, buildTree, changedBetween, entryIn, gitFor, hasReadRules, keyOf, nextAgeChange, noteCommand, parentOf } from './model'
import { failedPreview, loadPreview } from './preview'
import {
  changeActivity,
  changeFolds,
  changeListings,
  changeLoad,
  changePreview,
  changeView,
  readActivity,
  readFolds,
  readListings,
  readPreview,
  readRoot,
  readRules,
  readStatus,
  readView,
  setNow,
  setRoot,
  setStatus,
} from './state'

/** What a read covers: the root again, git's status, every open folder, or some. */
export type Want = { isRoot?: boolean; isStatus?: boolean; isAll?: boolean; folders?: readonly string[] }

type Timer = ReturnType<EngineInterface['clock']['after']>

// Calls gathered within this long make one read.
const GATHER_MS = 120
// Folders listed in one read, at most.
const LIST_MOST = 400
// A focus or a scroll on a tab read longer ago than this reads it again.
export const STALE_MS = 20_000
// A shown tab is drawn at least once in this long while any age on it is under an hour: longer, it was hidden.
const SILENCE_MS = 90_000

const live: {
  timer?: Timer
  ager?: Timer
  running?: Promise<void>
  finding?: Promise<FilesRoot>
  isAgain: boolean
  want: Required<Omit<Want, 'folders'>> & { folders: Set<string> }
  /** Commands that ended since git last answered: what a change it shows is put down to, and when each began. */
  commands: { by: string; command: string; startedAt: number }[]
  /** When the tab was last drawn, or its ages last moved: a longer silence means it was hidden meanwhile. */
  drawnAt?: number
  /** A read was passed over because the tab was hidden: it is made when the tab is drawn again. */
  isOwed: boolean
  /** When the main loop's turn began, as far as this build of the mod saw it begin. */
  turnAt?: number
  /** Why git could not be asked at all, from the last look for the root. */
  rootWhy?: string
} = { isAgain: false, isOwed: false, want: { isRoot: false, isStatus: false, isAll: false, folders: new Set() }, commands: [] }

function merge(want: Want) {
  live.want.isRoot ||= Boolean(want.isRoot)
  live.want.isStatus ||= Boolean(want.isStatus)
  live.want.isAll ||= Boolean(want.isAll)
  for (const f of want.folders ?? []) live.want.folders.add(f)
}

/** A command ended: what git shows changed at the next read is put down to it. */
export function commandRan(by: string, command: string, startedAt: number) {
  live.commands = [...live.commands, { by, command, startedAt }].slice(-20)
}

/** A read was passed over for a hidden tab: the next drawing makes it. */
export function owe() {
  live.isOwed = true
}

/** Nobody watched while commands ran: what changed meanwhile is nobody's to name. */
export function forgetCommands() {
  live.commands = []
}

/** A turn of the main loop began: a status read before now does not know what changed between the turns. */
export function turnBegan(now: number) {
  live.commands = []
  live.turnAt = now
}

/** A read soon, gathered with whatever else asks for one meanwhile. */
export function readSoon($: EngineInterface, want: Want) {
  merge(want)
  if (live.running) {
    live.isAgain = true
    return
  }
  if (!live.timer) {
    live.timer = $.clock.after(GATHER_MS, () => {
      live.timer = undefined
      void readNow($, {})
    })
  }
}

/** A read now, for a press that waits on it; folded into the one running, if any. */
export async function readNow($: EngineInterface, want: Want): Promise<void> {
  merge(want)
  if (live.running) {
    live.isAgain = true
    return live.running
  }
  live.timer?.cancel()
  live.timer = undefined
  live.running = readAll($)
    .catch(() => undefined)
    .finally(() => {
      live.running = undefined
      if (live.isAgain) {
        live.isAgain = false
        void readNow($, {})
      }
    })
  return live.running
}

/**
 * The root, looked for once and again whenever the session's folder moves.
 * Two asking at once (the session's start and a first tool call) share one look.
 */
export async function ensureRoot($: EngineInterface, isAgain = false): Promise<FilesRoot> {
  if (!isAgain) {
    const known = await readRoot($)
    // One kept by an older build of the mod does not say whose repository it is: looked for again.
    if (known && known.whose !== undefined) return known
  }
  live.finding ??= findAndKeep($).finally(() => {
    live.finding = undefined
  })
  return live.finding
}

async function findAndKeep($: EngineInterface): Promise<FilesRoot> {
  const found = await findRoot($, await $.session.cwd())
  live.rootWhy = found.why
  const known = await readRoot($)
  if (known && known.root !== found.root.root) {
    // Another folder: what was known of the last one says nothing of this one.
    await changeListings($, () => ({}))
    await changeFolds($, () => ({ hand: {}, auto: [] }))
    await changeActivity($, () => [])
    await changeView($, v => ({ isTouchedOnly: v.isTouchedOnly }))
    await changePreview($, () => null)
    await setStatus($, null)
  }
  await setRoot($, found.root)
  return found.root
}

async function readAll($: EngineInterface) {
  const want = live.want
  live.want = { isRoot: false, isStatus: false, isAll: false, folders: new Set() }
  // The debt is paid as a whole read begins, not as it ends: one that fails part of the way is
  // still a read made, and a debt left standing would have every drawing ask for the next.
  if (want.isRoot || (want.isStatus && want.isAll)) live.isOwed = false
  const r = await ensureRoot($, want.isRoot)
  const now = await $.clock.now()
  if (want.isStatus || want.isAll || want.isRoot) {
    await changeLoad($, l => ({ ...l, isStatus: true }))
    try {
      const before = await readStatus($)
      const fresh = await readGitStatus($, r, now, live.rootWhy)
      await setStatus($, fresh)
      const commands = live.commands
      live.commands = []
      if (commands.length && before?.kind === 'repo' && fresh.kind === 'repo') {
        // Only what was written since the first of them began: a file the person saved before that is theirs.
        // A second of slack, for a disk that keeps its times more coarsely than the clock.
        const since = Math.min(...commands.map(c => c.startedAt)) - 1000
        // Compared with a status from before the turn (the tab was not open as it began, or the mod
        // was loaded since), a change with no time on disk is not put down to anyone.
        const isBeforeOld = live.turnAt === undefined || before.at < live.turnAt
        const changed = changedBetween(before.files, fresh.files, since, isBeforeOld).filter(p => !p.endsWith('/'))
        const last = commands[commands.length - 1]!
        const what = commands.length === 1 ? last.command : `one of ${commands.length} commands`
        if (changed.length) await changeActivity($, a => noteCommand(a, changed, last.by, what, now, before.at))
        for (const path of changed) want.folders.add(parentOf(path))
      }
    } finally {
      await changeLoad($, l => ({ ...l, isStatus: false }))
    }
  }
  await listOpen($, r, want.isAll || want.isRoot, want.folders, now)
  await freshenPreview($, r, now)
  await armAger($)
}

/**
 * Lists what the tree shows open and has not read, then what was asked for,
 * and lets go of folders nothing shows any more, so state holds only what
 * is drawn.
 */
async function listOpen($: EngineInterface, r: FilesRoot, isAll: boolean, asked: Set<string>, now: number) {
  const hasRules = hasReadRules((await readRules($))?.rules)
  const key = (path: string) => keyOf(path, r.isCaseless)
  const done = new Set<string>()
  // A pass lists one level more. The bound is in folders, not levels: a file twenty
  // folders down is reached, and a tree that opens without end is not followed for ever.
  for (let pass = 0; pass < 64 && done.size < LIST_MOST; pass++) {
    const [listings, folds, activity, status] = await Promise.all([readListings($), readFolds($), readActivity($), readStatus($)])
    const tree = buildTree({ listings, status, folds, home: r.home, activity, isTouchedOnly: false, isCaseless: r.isCaseless, reading: [], now })
    // Rows come parent first, so a folder's marks are known before its own folders'.
    const ignored = new Set<string>()
    const foreign = new Set<string>()
    for (const row of tree.rows) {
      if (row.kind !== 'dir') continue
      const parent = key(parentOf(row.path))
      const members = (row.chain ?? [row.path]).map(key)
      if (row.isIgnored || row.isGitData || ignored.has(parent)) for (const f of members) ignored.add(f)
      if (row.repo || foreign.has(parent)) for (const f of members) foreign.add(f)
    }
    const need = new Set<string>()
    for (const row of tree.rows) {
      if (row.kind === 'note' && row.note === NOT_READ) need.add(row.path)
      if (pass === 0 && isAll && row.kind === 'dir' && row.isOpen) for (const f of row.chain ?? []) need.add(f)
    }
    if (pass === 0) {
      if (isAll || !entryIn(listings, key(''))) need.add('')
      for (const f of asked) if (entryIn(listings, key(f))) need.add(f)
    }
    for (const f of [...need]) if (done.has(key(f))) need.delete(f)
    if (!need.size) break
    const folders = [...need].slice(0, LIST_MOST - done.size)
    await changeLoad($, l => ({ ...l, folders: [...new Set([...l.folders, ...folders.map(key)])] }))
    try {
      for (const folder of folders) {
        done.add(key(folder))
        // A folder too large to keep whole is listed again only when it changed: listing it costs the most.
        const was = entryIn(listings, key(folder))
        if (was?.more && was.mtimeMs !== undefined && !was.why) {
          const stat = await $.fs.stat(folder ? `${r.root}/${folder}` : r.root).catch(() => undefined)
          if (stat && stat.mtimeMs === was.mtimeMs) continue
        }
        const listing = await listFolder($, r, folder, { isInIgnored: ignored.has(key(folder)), isForeign: foreign.has(key(folder)), hasRules, now })
        await changeListings($, l => ({ ...l, [key(folder)]: listing }))
      }
    } finally {
      await changeLoad($, l => ({ ...l, folders: l.folders.filter(f => !folders.some(g => key(g) === f)) }))
    }
  }
  // Keep the root and every folder the tree draws a row for; drop the rest.
  const [listings, folds, activity, status] = await Promise.all([readListings($), readFolds($), readActivity($), readStatus($)])
  const tree = buildTree({ listings, status, folds, home: r.home, activity, isTouchedOnly: false, isCaseless: r.isCaseless, reading: [], now })
  const kept = new Set([key(''), ...tree.rows.flatMap(row => (row.kind === 'dir' ? (row.chain ?? [row.path]).map(key) : []))])
  if (Object.keys(listings).some(k => !kept.has(k))) {
    await changeListings($, l => Object.fromEntries(Object.entries(l).filter(([k]) => kept.has(k))))
  }
}

/** The file shown is read again when it changed on disk since. */
async function freshenPreview($: EngineInterface, r: FilesRoot, now: number) {
  const [view, shown, status] = await Promise.all([readView($), readPreview($), readStatus($)])
  if (!view.chosen) return
  const path = view.chosen
  const stat = await $.fs.stat(`${r.root}/${path}`).catch(() => undefined)
  const isSame = shown && shown.path === path && stat && shown.mtimeMs === stat.mtimeMs && shown.size === stat.size
  if (isSame) return
  if (shown?.path === path && !stat && (shown.kind === 'gone' || shown.kind === 'deleted')) return
  const git = status?.kind === 'repo' ? gitFor(status.files, r.isCaseless, path) : undefined
  // A file that can't be read says so, as it does when first chosen; the rest of the read goes on.
  const fresh = await loadPreview($, r, path, { git, now, ...(shown?.path === path && shown.from ? { from: shown.from } : {}) }).catch((error: unknown) => failedPreview(path, now, error))
  // The same failure again changes nothing, so nothing is written and nothing drawn.
  if (fresh.kind === 'failed' && shown?.path === path && shown.kind === 'failed' && shown.why === fresh.why) return
  const still = await readView($)
  if (still.chosen === path) await changePreview($, () => fresh)
}

/**
 * Ages on screen ("3m ago") stay true. The tab is drawn again when the
 * soonest of them crosses a minute, an hour or a day, only while it is shown;
 * a tab with no age on it waits for nothing.
 */
export async function armAger($: EngineInterface) {
  const isShown = await isTabShown($, 'files')
  const [status, activity, shown, listings, now] = await Promise.all([readStatus($), readActivity($), readPreview($), readListings($), $.clock.now()])
  // A file's own age stands at its row's end; those of the last day are the ones that move.
  const listed = Object.values(listings).flatMap(l => l.entries.filter(f => f.kind === 'file' && f.mtimeMs && now - f.mtimeMs < 86_400_000).map(f => f.mtimeMs))
  const times = [...(status ? [status.at] : []), ...activity.filter(a => !a.running.length).map(a => a.at), ...(shown?.mtimeMs ? [shown.mtimeMs] : []), ...listed]
  const wait = isShown ? nextAgeChange(times, now) : undefined
  // Whoever armed it meanwhile is replaced: one timer, for the soonest age as things stand now.
  live.ager?.cancel()
  live.ager = undefined
  if (wait === undefined) return
  live.ager = $.clock.after(wait + 20, () => {
    live.ager = undefined
    void ageTick($).catch(() => undefined)
  })
}

async function ageTick($: EngineInterface) {
  // Hidden, nothing is drawn: the next drawing starts the ages again.
  if (!(await isTabShown($, 'files'))) return
  const now = await $.clock.now()
  live.drawnAt = now
  await setNow($, now)
  await armAger($)
}

/**
 * The tab is being drawn. Nothing says when a tab is shown again, by its own
 * tab in the panel or after a reload, so the drawing itself is the sign: after
 * a silence, or with a read owed, it reads again, and its ages move again.
 */
export function tabDrawn($: EngineInterface, now: number) {
  const wasAt = live.drawnAt
  live.drawnAt = now
  const isBack = wasAt === undefined || now - wasAt > SILENCE_MS || live.isOwed
  if (!isBack && live.ager) return
  afterDrawing($, async () => {
    if (!(await isTabShown($, 'files'))) return
    if (isBack && ((await isStale($)) || live.isOwed)) readSoon($, { isStatus: true, isAll: true })
    else if (!live.ager) await armAger($)
  })
}

/**
 * The conversation ended and the session goes on (`/clear`, `/resume`): what
 * the commands of the one that is gone did is nobody's to name now.
 */
export function forgetConversation() {
  live.commands = []
}

/** Whether the tab's view of git is older than `STALE_MS`, or was never read. */
export async function isStale($: EngineInterface): Promise<boolean> {
  const status = await readStatus($)
  return !status || (await $.clock.now()) - status.at > STALE_MS
}

