// What the timeline does as the session goes: a point for each prompt, its
// snapshots and what changed, and the restore and the fork the tab offers.
// Store work runs one job at a time, and off the hooks' dispatch where it
// can: its answers arrive through the state.
import type { EngineInterface } from 'claude-code'

import type { TimelineCounts, TimelineNote, TimelinePlan, TimelinePoint, TimelineSkip } from '../../types'
import { mask, plain } from '../model'
import { stateHome } from '../shared/engine'
import { readMotion } from '../shared/motion'
import { chime } from '../shared/sound'
import { openTab } from '../shared/tabs'
import { changesBetween, commitInfo, listRefs, locate, openStore, packStore, patchOf, pointRef, refSafe as refSafeOf, setRefs, snapshot, storeSizeKB } from './git'
import type { Snapped, Store } from './git'
import { clearWriting, findWriting, loadJournal, markWriting, oldJournals, otherTurns, saveJournal } from './journal'
import type { Writing } from './journal'
import { LEFT_OUT_WORDS, clockText, endingOf, fitMiddle, parsePatch, promptWords, toPrune, totals, waitWords } from './model'
import { makePlan, planAgainst, restoreFiles, targetOf } from './restore'
import {
  changePoint,
  changePoints,
  changeView,
  readCutOff,
  readDiff,
  readFiles,
  readNote,
  readPlan,
  readPoints,
  readSession,
  readShells,
  readView,
  setCompactedAt,
  setCutOff,
  setDiff,
  setFiles,
  setFilesFor,
  setNote,
  setPlan,
  setShells,
  setStore,
} from './state'

const DAY = 86_400_000

/** The settings, read as the mod loads (registerTimeline). */
export const config = { keepMs: 7 * DAY, maxBytes: 5 * 1024 * 1024, waitMs: 8000 }

/** The most points one session keeps; the oldest go first. */
export const MAX_POINTS = 200

/** How many lines of a diff, and files of a list, show at once. */
export const DIFF_WINDOW = 40
export const FILE_WINDOW = 20
export const PLAN_WINDOW = 20

type Ok = Extract<Snapped, { isOk: true }>
type Ctx = { sid: string; store?: Store; why?: string }
type Turn = {
  id: string
  /** The point's first snapshot, under way: done once it is the point's, or the point says why it has none. */
  job: Promise<void>
  isDone: boolean
  /** The snapshot is made, and no tool had gone ahead of it. */
  hasSnap: boolean
  /** A tool went ahead before the snapshot was made: whatever it holds came too late to be this point's. */
  isLate: boolean
  /** Resolves once a tool went ahead, so every other tool that waits goes too. */
  released: Promise<void>
  release: () => void
  /** The prompt's row, when it is kept before the point is in the list. */
  row?: string
}

// Module state starts over at a reload; the points stay in `$.state` and on disk.
// With another conversation (a /clear, a resume, a fork) it is the other way round:
// `$.state` starts over, and what is here stays.
const live: {
  sid?: string
  cwd?: string
  ctx?: Ctx
  loading?: Promise<Ctx>
  stores: Map<string, Store>
  queue: Promise<unknown>
  /** A turn's snapshots in the order the turns came: a start, its end, the next start. */
  steps: Promise<unknown>
  /** Whether anybody can see a tab: false in a `-p` run or under the SDK until a client attaches. Unknown after a reload. */
  isAttended?: boolean
  saving: Promise<unknown>
  /** The session's newest snapshot, so an unchanged folder makes no new one. */
  last?: string
  baseline?: string
  compactedAt: number
  turn?: Turn
  /** The points whose first snapshot is under way, their turn over or not. */
  making: Set<string>
  pending?: { words: string; from: TimelinePoint['from']; at: number; row?: string }
  told: Set<string>
  made: number
  /** A restore being listed or written by this copy of the module: one in the state with none here was cut off by a reload. */
  isRestoring: boolean
  /** The store the journal was last written to, kept while the folder is looked up again. */
  saveTo?: Store
  /** The restore writing now: no tool call runs until it is done. */
  writing?: Promise<unknown>
  /** A fork of the cockpit's own is loading: it brings its points along itself. */
  isForking: boolean
  /** Another conversation taking this one's place, under way. */
  swapping?: Promise<void>
  /** The points and a restore's message as another conversation was about to take this one's place. */
  held?: { points: TimelinePoint[]; note?: TimelineNote }
  /** When the tab last looked at what can change outside it. */
  lookedAt: number
  /** Commands that tool calls sent to the background since Claude Code last listed what still runs. */
  sent: string[]
  /** The list of background commands holds some that only a tool call told of: whether they still run is not known. */
  isUnsure: boolean
  /** A restore's button was pressed and its press is still being answered. */
  isAsking: boolean
  /** The turns whose end snapshot is under way. One a later turn's tool ran ahead of came too late to be that turn's. */
  ends: Map<string, { isLate: boolean }>
  /** Set while another session's restore writes here: one more look once its mark would be stale. */
  relook?: { cancel: () => void }
  /** When the journal was last written: during a turn it is written again each minute, so other sessions see the turn is alive. */
  savedAt: number
} = { stores: new Map(), making: new Set(), queue: Promise.resolve(), steps: Promise.resolve(), saving: Promise.resolve(), compactedAt: 0, told: new Set(), made: 0, isRestoring: false, isForking: false, lookedAt: 0, sent: [], isUnsure: false, isAsking: false, ends: new Map(), savedAt: 0 }

/** Whether this copy of the module is listing or writing a restore now. */
export const isRestoring = () => live.isRestoring

/** Runs store work one job at a time: two git commands on one index would trip on its lock. */
function enqueue<T>(job: () => Promise<T>): Promise<T> {
  const run = live.queue.then(job, job)
  live.queue = run.catch(() => undefined)
  return run
}

/** Runs a turn's snapshot work in the order it was asked for, off the hook that asked. */
function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const run = live.steps.then(work, work)
  live.steps = run.catch(() => undefined)
  return run
}

/**
 * The session began: with somebody at it, or with nobody (a `-p` run, the
 * SDK). With nobody there is no tab to open, so no store is made, no snapshot
 * taken and no tool held, until a client attaches.
 */
export function sessionBegan(isAttended: boolean) {
  live.isAttended = isAttended
}

/** Somebody is at the session now. True when it was known to have nobody before: its timeline starts here. */
export function someoneCame(): boolean {
  const wasAlone = live.isAttended === false
  live.isAttended = true
  return wasAlone
}

/** A reload hears no session.start: the surfaces the session draws on say whether somebody is there. */
async function isAttended($: EngineInterface): Promise<boolean> {
  if (live.isAttended === undefined) {
    try {
      live.isAttended = (await $.session.surfaces()).length > 0
    } catch {
      // An engine that can't say is taken to have somebody at it.
      live.isAttended = true
    }
  }
  return live.isAttended
}

const errorText = (error: unknown) => plain(error instanceof Error ? error.message : String(error), 160) || 'no reason given'

const NO_HOME = 'no home folder is known, so there is nowhere to keep them'

/**
 * Where the stores live, or '' when no home folder is known: the store's
 * folder is this path and a name, and with no path that would be a folder at
 * the disk's root, or wherever the process stands.
 */
async function storesHome($: EngineInterface): Promise<string> {
  const home = await stateHome($).catch(() => '')
  return home.startsWith('/') ? home : ''
}

// ── the session's store ──────────────────────────────────────────────────────

/** The session and the store for its folder, made or found once and then kept. */
export async function ensureReady($: EngineInterface): Promise<Ctx> {
  const [sid, cwd] = await Promise.all([$.session.id(), $.session.cwd()])
  if (live.ctx && live.sid === sid && live.cwd === cwd) return live.ctx
  if (live.loading) return live.loading
  live.loading = load($, sid, cwd).finally(() => {
    live.loading = undefined
  })
  return live.loading
}

async function load($: EngineInterface, sid: string, cwd: string): Promise<Ctx> {
  const isNewSession = live.sid !== sid
  live.sid = sid
  live.cwd = cwd
  if (isNewSession) {
    live.last = undefined
    live.baseline = undefined
    // A store names the session its index and refs belong to.
    live.stores.clear()
  }
  const where = await locate($, cwd)
  let ctx: Ctx
  if (where.state !== 'ready') {
    await setStore($, where)
    ctx = { sid, why: where.why }
  } else {
    const home = await storesHome($)
    const opened = home ? await openStore($, where, sid, home) : undefined
    if (!opened) {
      await setStore($, { state: 'none', why: NO_HOME })
      ctx = { sid, why: NO_HOME }
    } else if (!opened.isOk) {
      await setStore($, { state: 'error', why: opened.why })
      ctx = { sid, why: `snapshots are off: ${opened.why}` }
    } else {
      live.stores.set(where.root, opened.store)
      await setStore($, { state: 'ready', root: where.root, name: plain(where.root.slice(where.root.lastIndexOf('/') + 1), 60) })
      ctx = { sid, store: opened.store }
    }
  }
  // A new session (a start, a resume, a fork) takes its points from disk; a
  // reload finds them still in the state.
  let carried: TimelinePoint | undefined
  if ((await readSession($)) !== sid) {
    const held = live.held
    live.held = undefined
    const undoId = (await readNote($))?.undo ?? held?.note?.undo
    carried = undoId ? [...(await readPoints($)), ...(held?.points ?? [])].find(p => p.id === undoId && p.kind === 'restore') : undefined
    const journal = ctx.store ? await loadJournal($, ctx.store.dir, ctx.store.sid) : undefined
    // A turn still running when that session last wrote its journal ended unseen.
    const points = (journal?.points ?? []).map(p => (p.ending === 'running' ? { ...p, ending: undefined } : p))
    // A prompt can come while the store is still being found: its point stays.
    await changePoints($, list => [...list.filter(p => live.making.has(p.id)), ...points], sid)
    live.baseline = journal?.baseline
    live.compactedAt = journal?.compactedAt ?? 0
    await setCompactedAt($, live.compactedAt)
    // What was open belonged to the conversation before. What a restore did
    // to the files is the folder's, and its message stays.
    await changeView($, () => ({}))
    await setFiles($, null)
    await setDiff($, null)
    if (!live.isRestoring) await setPlan($, null)
    if ((await readNote($))?.undo === undefined) await setNote($, held?.note ?? null)
  } else if (ctx.store && !live.baseline) {
    const journal = await loadJournal($, ctx.store.dir, ctx.store.sid)
    live.baseline = journal?.baseline
  }
  // A snapshot under way when the cockpit reloaded was never made.
  const points = await changePoints($, list => list.map(p => (live.making.has(p.id) ? p : unmade(p))))
  live.last = points.map(p => p.end?.commit ?? p.start.commit).find(Boolean) ?? live.baseline
  // A restore the state shows under way, that no job of this copy runs, was cut off by a reload.
  const plan = await readPlan($)
  if (plan && plan.state !== 'ready' && !live.isRestoring) await setPlan($, null)
  live.ctx = ctx
  if (ctx.store) live.saveTo = ctx.store
  // A restore's message stays over a /clear, and says "restore it to undo": so its point comes along.
  if (carried && ctx.store && carried.root === ctx.store.root) {
    const point = carried
    const s = ctx.store
    await changePoints($, list => (list.some(p => p.id === point.id) ? [...list] : [...list, point].sort((a, b) => b.at - a.at)))
    await setRefs($, s, [
      ...(point.start.commit ? [[pointRef(s, point.id, 'start'), point.start.commit] as const] : []),
      ...(point.end?.commit ? [[pointRef(s, point.id, 'end'), point.end.commit] as const] : []),
    ])
    persist($)
  }
  if (ctx.store) await findCutOff($, ctx.store)
  return ctx
}

/** A point whose first snapshot was still being made when its session or the cockpit stopped: it has none. */
const unmade = (p: TimelinePoint): TimelinePoint =>
  p.kind === 'prompt' && p.start.commit === undefined && p.start.why === undefined ? { ...p, start: { at: p.start.at, why: 'the cockpit stopped or reloaded before it was made' } } : p

/** The store for a point's own folder, which may not be where the session stands now. */
async function storeFor($: EngineInterface, root: string | undefined): Promise<Store | string> {
  if (!root) return 'this point was made outside a git repository, so it has no snapshot'
  const known = live.stores.get(root)
  if (known) return known
  const where = await locate($, root)
  if (where.state !== 'ready') return `${plain(root, 80)} is no longer a git repository`
  const home = await storesHome($)
  if (!home) return NO_HOME.replace('them', 'snapshots')
  const opened = await openStore($, where, await $.session.id(), home)
  if (!opened.isOk) return opened.why
  live.stores.set(root, opened.store)
  return opened.store
}

/** The folder moved: the next event finds the store for where it is now. */
export function forgetFolder() {
  live.ctx = undefined
}

/**
 * Another conversation is about to take this one's place, and `$.state` goes
 * with the old one: what comes along is held here. Asked by both events that
 * tell of it, so one that comes when the new conversation is there already
 * holds nothing of the new one's.
 */
export async function holdForSwap($: EngineInterface, sid: string): Promise<void> {
  if ((await readSession($)) !== sid) return
  const [points, note] = await Promise.all([readPoints($), readNote($)])
  live.held = { points, ...(note?.undo !== undefined ? { note } : {}) }
}

/**
 * Another conversation may have taken this one's place: a /clear, a resume,
 * a branch the person made. No session.start follows, so the new one starts
 * here as a session would, once the event that said so has resolved.
 */
export function swapSoon($: EngineInterface) {
  $.clock.after(0, () => void conversationSwapped($).catch(() => undefined))
}

/**
 * What was the old conversation's goes (its points, what was open), and the
 * folder's store stays. A restore still writing ends first, in the
 * conversation it began in. A fork of the cockpit's own brings its points
 * along (adopt), and a rewind keeps the conversation's id: neither starts over.
 */
export async function conversationSwapped($: EngineInterface): Promise<void> {
  if (live.isForking) return
  live.swapping ??= (async () => {
    if (live.writing) await live.writing.catch(() => undefined)
    const sid = await $.session.id()
    // The same conversation as before: or the new one, if something that looked
    // at the store in between found it first. Then only its first snapshot is
    // missing, and `startUp` makes none where there is one.
    if (sid === (await readSession($))) return startUp($)
    const old = live.ctx?.store ?? live.saveTo
    live.turn = undefined
    live.pending = undefined
    live.making.clear()
    forgetFolder()
    // The old conversation's index makes the new one's first snapshot quick:
    // an index only says which files are known already, so any one serves.
    if (old) {
      const index = old.index.replace(`/index/${old.sid}-`, `/index/${refSafeOf(sid)}-`)
      if (index !== old.index && !(await $.fs.exists(index).catch(() => true))) await $.fs.copy(old.index, index).catch(() => undefined)
    }
    await startUp($)
  })().finally(() => {
    live.swapping = undefined
  })
  return live.swapping
}

// A restore writes its mark again every few seconds for as long as it lives.
// One another session has left alone this long was cut off: its session was
// killed, or its cockpit reloaded. Until then it counts as writing.
const BEAT_MS = 5000
export const STALE_MARK_MS = 45_000

/** The marks of restores another session is writing in this work tree right now. */
const writingHere = (marks: readonly (Writing & { touchedAt: number })[], s: Store, now: number) => marks.filter(x => x.root === s.root && x.sid !== s.sid && now - x.touchedAt <= STALE_MARK_MS)

/**
 * A restore that a reload or a killed session cut off: told until its
 * "before" point is restored or the person sets the notice aside. Worktrees
 * of one repository share a store, and a mark belongs to the work tree its
 * restore wrote in: only there is the way back offered, since restoring its
 * save anywhere else would write one work tree's files over another's.
 * Elsewhere it is told and no more. A restore another session is still
 * writing here is told as that.
 */
async function findCutOff($: EngineInterface, s: Store) {
  const writing = await findWriting($, s.dir)
  const now = await $.clock.now()
  // This session's own restore, still writing, is not cut off.
  const isCut = (x: (typeof writing)[number]) => (x.sid === s.sid ? !live.isRestoring : now - x.touchedAt > STALE_MARK_MS)
  const w = writing.find(x => x.root === s.root && isCut(x))
  if (!w) {
    const alive = writingHere(writing, s, now)[0]
    const other = writing.find(x => x.root !== s.root && isCut(x))
    if (alive) {
      await setCutOff($, { at: alive.at, sid: alive.sid, before: alive.before, words: plain(alive.words, 120), isThisSession: false, isLive: true })
      // Its end, or its being cut off, shows in its mark: looked at once more when the mark would be stale.
      live.relook ??= $.clock.after(Math.max(1000, alive.touchedAt + STALE_MARK_MS + 1000 - now), () => {
        live.relook = undefined
        void findCutOff($, s).catch(() => undefined)
      })
    } else if (other) await setCutOff($, { at: other.at, sid: other.sid, before: other.before, words: plain(other.words, 120), isThisSession: other.sid === s.sid, elsewhere: plain(other.root ?? '', 200) })
    // The mark is gone: settled or set aside, here or in another session.
    else if (await readCutOff($)) await setCutOff($, null)
    return
  }
  await setCutOff($, { at: w.at, sid: w.sid, before: w.before, words: plain(w.words, 120), isThisSession: w.sid === s.sid })
  // Its point is put back into this session's list, so the way back is one press away.
  const points = await readPoints($)
  const known = points.find(p => p.start.commit === w.before && p.kind === 'restore')
  if (known && known.restoreState !== 'cut-off') {
    await changePoint($, known.id, p => ({ ...p, restoreState: 'cut-off', ending: 'failed' }))
    persist($)
  }
  if (!known) {
    const point: TimelinePoint = {
      id: `c${w.at.toString(36)}`,
      kind: 'restore',
      at: w.at,
      words: plain(w.words, 120),
      root: s.root,
      start: { at: w.at, commit: w.before },
      restoreState: 'cut-off',
      ending: 'failed',
    }
    await changePoints($, list => [...list, point].sort((a, b) => b.at - a.at))
    await setRefs($, s, [[pointRef(s, point.id, 'start'), w.before]])
    persist($)
  }
}

/**
 * The tab was opened or used: what can change outside it (another session's
 * restore cut off, the store's size) is read again. Its points come from
 * events and need no reading. Used, at most once a minute; opened, each time.
 */
export async function lookAgain($: EngineInterface, isOpened = false) {
  const now = await $.clock.now()
  if (!isOpened && now - live.lookedAt < 60_000) return
  live.lookedAt = now
  const ctx = await ensureReady($)
  if (!ctx.store) return
  await findCutOff($, ctx.store)
  await refreshSize($, ctx.store)
}

/**
 * Sets the cut-off notice aside, and forgets the mark that raised it: only a
 * mark of this work tree, or one that names none. Another work tree's stays
 * for the sessions there, whose files it is about.
 */
export async function dismissCutOff($: EngineInterface, sid: string) {
  const cut = await readCutOff($)
  if (!cut || cut.isLive || cut.elsewhere) return
  const ctx = await ensureReady($)
  if (ctx.store) await clearWriting($, ctx.store.dir, sid)
  await setCutOff($, null)
}

/** Writes the session's points to disk, one write at a time. */
function persist($: EngineInterface) {
  const s = live.ctx?.store ?? live.saveTo
  if (!s) return
  live.saving = live.saving
    .then(async () => {
      // Only to the journal of the conversation the points belong to: while
      // another takes this one's place, the store at hand may be the old one's.
      if (refSafeOf(await readSession($)) !== s.sid) return
      const points = await readPoints($)
      live.savedAt = await $.clock.now()
      await saveJournal($, s.dir, { v: 1, sid: s.sid, root: s.root, points, ...(live.baseline ? { baseline: live.baseline } : {}), ...(live.compactedAt ? { compactedAt: live.compactedAt } : {}) })
    })
    .catch(() => undefined)
}

/** Tells a store failure once a session, as a toast, so a full disk is said and the turn goes on. */
function tellOnce($: EngineInterface, why: string) {
  const kind = /space|disk full|quota/i.test(why) ? 'disk' : why.slice(0, 40)
  if (live.told.has(kind)) return
  live.told.add(kind)
  try {
    $.ui.toast(`Timeline: no snapshot (${plain(why, 120)})`)
  } catch {
    // A surface that shows no toast still has the point's own words.
  }
}

/** A snapshot was made after one had failed: said once, and a later failure is told anew. */
function tellBack($: EngineInterface) {
  if (!live.told.size) return
  live.told.clear()
  try {
    $.ui.toast('Timeline: snapshots work again')
  } catch {
    // A surface that shows no toast still has each point's own words.
  }
}

// ── the session starting ─────────────────────────────────────────────────────

/** At the start: the store, the points, and a first snapshot to count the person's own edits from. */
export async function startUp($: EngineInterface) {
  if (!(await isAttended($))) return
  const ctx = await ensureReady($)
  const s = ctx.store
  if (!s) return
  if (!live.baseline && !(await readPoints($)).length) {
    const done = await enqueue(async () => snapshot($, s, 'baseline', { deadline: (await $.clock.now()) + 180_000, maxBytes: config.maxBytes, previous: live.last }))
    if (done.isOk) {
      live.baseline = done.commit
      live.last = done.commit
      await setRefs($, s, [[`refs/cockpit/${s.sid}/baseline`, done.commit]])
      persist($)
    }
  }
  // Tidying waits, so it never slows the first prompt.
  $.clock.after(30_000, () => void maintain($, s).catch(() => undefined))
}

/** Once a day for a store: lets go of points past keeping, any session's, then packs what is left. */
async function maintain($: EngineInterface, s: Store) {
  const now = await $.clock.now()
  const lock = `${s.dir}/cockpit/maintenance.lock`
  const stamp = `${s.dir}/cockpit/maintained`
  const lastAt = Number((await $.fs.read(stamp).catch(() => '0')).trim()) || 0
  if (now - lastAt < DAY) return void refreshSize($, s)
  const held = await $.fs.stat(lock).catch(() => undefined)
  if (held && now - held.mtimeMs < 3_600_000) return
  if (held) await $.fs.remove(lock).catch(() => undefined)
  const claim = await $.fs.write(lock, String(now), { ifVersion: 0 }).catch(() => ({ isSet: false }))
  if (!claim.isSet) return
  try {
    await enqueue(async () => {
      const refs = (await listRefs($, s)) ?? []
      // A snapshot of an unchanged folder is an old commit: a session is judged by its journal,
      // written at each of its points, and one written within the days kept keeps every ref.
      const journals = await $.fs.list(`${s.dir}/cockpit/sessions`).catch(() => [])
      const alive = new Set(journals.filter(e => e.name.endsWith('.json') && !e.name.endsWith('.restore.json') && now - e.mtimeMs <= config.keepMs).map(e => e.name.slice(0, -'.json'.length)))
      alive.add(s.sid)
      const old = refs.filter(r => now - r.at > config.keepMs && !alive.has(r.name.split('/')[2] ?? ''))
      await setRefs($, s, old.map(r => [r.name, undefined] as const))
      for (const path of await oldJournals($, s.dir, s.sid, now, config.keepMs)) await $.fs.remove(path).catch(() => undefined)
      // Copies of the index left by a command that was killed.
      for (const e of await $.fs.list(`${s.dir}/cockpit/index`).catch(() => [])) {
        if (/\.tmp(\.lock)?$/.test(e.name) && now - e.mtimeMs > 3_600_000) await $.fs.remove(`${s.dir}/cockpit/index/${e.name}`).catch(() => undefined)
      }
      await packStore($, s)
    })
    await $.fs.write(stamp, String(now)).catch(() => undefined)
  } finally {
    await $.fs.remove(lock).catch(() => undefined)
  }
  await refreshSize($, s)
}

async function refreshSize($: EngineInterface, s: Store) {
  const kb = await storeSizeKB($, s)
  if (kb !== undefined) await setStore($, { state: 'ready', root: s.root, name: plain(s.root.slice(s.root.lastIndexOf('/') + 1), 60), sizeKB: kb })
}

// ── prompts and turns ────────────────────────────────────────────────────────

type Origin = { kind: string }

const FROM: Record<string, TimelinePoint['from']> = {
  composer: 'you',
  bridge: 'you',
  sdk: 'you',
  'auto-continuation': 'you',
  'task-notification': 'task',
  'scheduled-trigger': 'schedule',
  peer: 'peer',
  'peer-send-message': 'peer',
  'projects-relay': 'peer',
  channel: 'peer',
  coordinator: 'peer',
  'slack-ping': 'peer',
  plugin: 'plugin',
}

/** A prompt was submitted: its words and sender wait for the turn it starts. */
export async function promptSubmitted($: EngineInterface, e: { text: string; command?: { name: string; args: string }; origin: Origin; turnId?: string }) {
  // Typed while a turn ran, it joins that turn's point.
  if (e.turnId !== undefined) {
    const id = live.turn?.id
    if (id) await changePoint($, id, p => ({ ...p, extraPrompts: (p.extraPrompts ?? 0) + 1 }))
    return
  }
  const words = e.command ? promptWords(`/${e.command.name} ${e.command.args}`) : promptWords(e.text)
  live.pending = { words, from: FROM[e.origin.kind] ?? 'other', at: await $.clock.now() }
}

/** The prompt's row is kept: its id places the point in the conversation, for a fork. */
export async function promptRowKept($: EngineInterface, uuid: string) {
  const id = live.turn?.id
  const points = await readPoints($)
  const point = id ? points.find(p => p.id === id) : undefined
  if (point && !point.promptRow) {
    await changePoint($, point.id, p => ({ ...p, promptRow: uuid }))
    persist($)
  } else if (!point && live.turn && !live.turn.row) live.turn.row = uuid
  else if (!point && live.pending && !live.pending.row) live.pending.row = uuid
  // Any other is a prompt typed into a running turn, or one whose turn never came: neither places a point.
}

/**
 * The main loop's turn begins: a point, and the snapshot of what the person
 * had. The prompt does not wait for it: files change through tools, and the
 * turn's first tool call waits (waitForStart), so the snapshot is made in the
 * seconds Claude's first answer takes anyway.
 */
export async function turnStarted($: EngineInterface, text: string) {
  if (!(await isAttended($))) return
  const at = await $.clock.now()
  // A prompt submitted long ago whose turn never came (another plugin dropped it) names nothing here.
  const pending = live.pending && at - live.pending.at < 60_000 ? live.pending : undefined
  live.pending = undefined
  live.made += 1
  const id = `p${at.toString(36)}${live.made.toString(36)}`
  const point: TimelinePoint = {
    id,
    kind: 'prompt',
    at,
    words: pending?.words || promptWords(text) || '',
    from: pending?.from ?? (text ? 'you' : 'other'),
    ending: 'running',
    // Neither a snapshot nor a reason yet: it is being made.
    start: { at },
    ...(pending?.row ? { promptRow: pending.row } : {}),
  }
  let release: () => void = () => undefined
  const released = new Promise<void>(resolve => {
    release = resolve
  })
  const turn: Turn = { id, job: Promise.resolve(), isDone: false, hasSnap: false, isLate: false, released, release }
  live.turn = turn
  live.making.add(id)
  turn.job = inTurn(() => snapStart($, turn, at))
    .catch(error => changePoint($, id, p => (p.start.commit ? p : { ...p, start: { at, why: errorText(error) } })))
    .catch(() => undefined)
    .then(() => {
      turn.isDone = true
      live.making.delete(id)
    })
  await changePoints($, list => [point, ...list])
  const row = turn.row
  if (row && !point.promptRow) await changePoint($, id, p => (p.promptRow ? p : { ...p, promptRow: row }))
  // Written at once: another session in this folder reads here that a turn is under way.
  persist($)
}

// A snapshot nothing waits for still ends: git commands that hang are cut off here.
const SNAP_LIMIT_MS = 180_000

/** The snapshot a turn starts with. It is the point's own only if no tool went ahead of it. */
async function snapStart($: EngineInterface, turn: Turn, at: number) {
  const id = turn.id
  const ctx = await ensureReady($)
  const s = ctx.store
  if (!s) {
    await changePoint($, id, p => ({ ...p, start: { at, why: ctx.why ?? 'there is no store' } }))
    return
  }
  await changePoint($, id, p => ({ ...p, root: s.root }))
  // Another session's restore may have been cut off since this one last looked.
  void findCutOff($, s).catch(() => undefined)
  const done = await enqueue(async () => snapshot($, s, 'start', { deadline: (await $.clock.now()) + SNAP_LIMIT_MS, maxBytes: config.maxBytes, previous: live.last }))
  // Whatever it found serves the next one as a base, late or not.
  if (done.isOk) {
    live.last = done.commit
    tellBack($)
  }
  // A tool went ahead meanwhile, and the point says so already: this one is not claimed for it.
  if (turn.isLate) return
  // Another conversation took this one's place meanwhile: the point is gone.
  if (!live.making.has(id)) return
  if (!done.isOk) {
    const why = done.isLate ? `not ready in ${Math.round(SNAP_LIMIT_MS / 60_000)} min` : done.why
    await changePoint($, id, p => ({ ...p, start: { at, why } }))
    if (!done.isLate) tellOnce($, why)
    persist($)
    return
  }
  turn.hasSnap = true
  await changePoint($, id, p => ({ ...p, start: snapOf(done, at) }))
  await setRefs($, s, [[pointRef(s, id, 'start'), done.commit]])
  persist($)
  void relist($, id).catch(() => undefined)
  void countBetween($, s, id).catch(() => undefined)
}

/** A point that is open lists its files again once a snapshot of its own is made: what it said before is no longer so. */
async function relist($: EngineInterface, id: string) {
  const view = await readView($)
  if (view.point !== id || (await readPlan($))?.pointId === id) return
  if (view.file !== undefined) return
  await listFiles($, id, view.side ?? 'claude')
}

/** The job's answer, or undefined once the deadline passes first. */
async function beforeDeadline<T>($: EngineInterface, job: Promise<T>, deadline: number): Promise<T | undefined> {
  const stop = new AbortController()
  const wait = Math.max(0, deadline - (await $.clock.now()))
  const timer = $.clock.sleep(wait, { signal: stop.signal }).then(
    () => undefined,
    () => undefined,
  )
  try {
    return await Promise.race([job, timer])
  } finally {
    stop.abort()
  }
}

// A hook has ten seconds of its own time, a wait on the clock or on a promise
// included; past them the engine drops the hook and runs the tool. Every wait
// here ends before that, so what it decided is said before the tool goes.
const HOOK_OWN_MS = 10_000
const HOOK_MARGIN_MS = 1500

/** How long a tool call's hook may still wait, from what the engine says is left of its budget. */
export const mayWait = (budgetLeftMs?: number) =>
  Math.max(0, (budgetLeftMs !== undefined && Number.isFinite(budgetLeftMs) && budgetLeftMs > 0 ? Math.min(budgetLeftMs, HOOK_OWN_MS) : HOOK_OWN_MS) - HOOK_MARGIN_MS)

/** What a tool is told when a restore is still writing and the hook can wait no longer. */
export const RESTORING = 'The cockpit is putting files back, as the person asked in its Timeline tab, and this tool did not run. Call it again in a few seconds.'

/** Whether a restore is writing files now. */
export const isWritingNow = () => live.writing !== undefined

/** What a tool is told while another session's restore writes in this folder. */
export const RESTORING_ELSEWHERE = "Another session's cockpit is putting files back in this folder, as the person asked in its Timeline tab, and this tool did not run. Call it again in a few seconds."

/** What a turn's end says when the next turn's tool ran before its snapshot was made. */
export const LATE_END = "the next turn's first tool ran before it was made, so it would hold that turn's changes too"

/**
 * Another session's restore writing in this work tree: the tool waits a
 * little for it, and is refused while its mark is still alive. Read from the
 * store at each call, since nothing tells one session when another starts.
 */
async function othersRestore($: EngineInterface, until: number): Promise<string | undefined> {
  const s = live.ctx?.store
  if (!s || live.isAttended === false) return undefined
  const alive = async () => writingHere(await findWriting($, s.dir), s, await $.clock.now()).length > 0
  if (!(await alive())) return undefined
  await $.clock.sleep(Math.max(0, Math.min(3000, until - (await $.clock.now())))).catch(() => undefined)
  return (await alive()) ? RESTORING_ELSEWHERE : undefined
}

/**
 * A tool of a new turn goes ahead while an earlier turn's end snapshot is not
 * made yet: whatever that snapshot holds may hold this tool's write, so it is
 * not the earlier turn's, and the point says so before the tool runs.
 */
async function endsAreLate($: EngineInterface, turn: Turn) {
  for (const [id, end] of live.ends) {
    if (id === turn.id || end.isLate) continue
    end.isLate = true
    const at = await $.clock.now()
    await changePoint($, id, p => (p.end?.commit ? p : { ...p, end: { at, why: LATE_END } }))
    persist($)
  }
}

/**
 * A tool call waits for the snapshot its turn began with, up to the limit,
 * which runs from the first tool that waits. Past it the tools go ahead, and
 * the point says it has no snapshot rather than claim one made too late.
 * While a restore writes, a tool waits for it to end, and is refused (the
 * words to refuse it with are the answer) where that outlasts the hook.
 */
export async function waitForStart($: EngineInterface, budgetLeftMs?: number): Promise<string | undefined> {
  const began = await $.clock.now()
  const until = began + mayWait(budgetLeftMs)
  if (live.writing) {
    await beforeDeadline($, live.writing.catch(() => undefined), until)
    if (isWritingNow()) return RESTORING
  }
  const elsewhere = await othersRestore($, until).catch(() => undefined)
  if (elsewhere) return elsewhere
  const turn = live.turn
  if (!turn) return undefined
  // A turn with tools is alive: its journal is written again each minute, for other sessions to read.
  if ((await $.clock.now()) - live.savedAt > 60_000) persist($)
  if (!(turn.isDone || turn.hasSnap || turn.isLate)) {
    const limit = Math.min((await $.clock.now()) + config.waitMs, until)
    await beforeDeadline($, Promise.race([turn.job, turn.released]), limit).catch(() => undefined)
  }
  if (!(turn.isDone || turn.hasSnap || turn.isLate)) {
    // Said before this hook returns and its tool runs: from here on a snapshot comes too late to be the point's.
    turn.isLate = true
    turn.release()
    const waited = Math.max(1, Math.round(((await $.clock.now()) - began) / 1000))
    const why = `not ready after Claude's first tool waited ${waited} s for it`
    await changePoint($, turn.id, p => (p.start.commit ? p : { ...p, start: { at: p.start.at, why } }))
    persist($)
  }
  // The turn before may still be saving how it ended: that save can no longer be its own.
  await endsAreLate($, turn)
  return undefined
}

const snapOf = (r: Ok, at: number) => ({ at, commit: r.commit, leftOut: r.manifest.leftOut.length, ...(r.isSame ? { isSame: true } : {}) })

/** The main loop's turn ended: how, and in the background, the snapshot of what it left. */
export async function turnEnded($: EngineInterface, reason: string, durationMs?: number) {
  if (!(await isAttended($))) return
  const at = await $.clock.now()
  const turn = live.turn
  live.turn = undefined
  const points = await readPoints($)
  const id = turn?.id ?? points.find(p => p.kind === 'prompt' && p.ending === 'running')?.id
  if (!id) return
  // The engine's own measure of the turn, where it gives one.
  await changePoint($, id, p => ({ ...p, ending: endingOf(reason), endedAt: durationMs && durationMs > 0 ? p.at + durationMs : at }))
  persist($)
  // Esc, a refusal or an error: no Stop follows to say what still runs in the background.
  if (reason !== 'answer') await backgroundUnlisted($)
  const end = { isLate: false }
  live.ends.set(id, end)
  void inTurn(() => snapEnd($, id, at, end))
    .catch(() => undefined)
    .finally(() => {
      if (live.ends.get(id) === end) live.ends.delete(id)
    })
}

/**
 * What the turn left, once its first snapshot is settled: the two are
 * compared. It is taken of the folder the turn began in. Where the session
 * moved meanwhile (into a worktree, say) the point says so: what Claude did
 * there is another folder's, and two folders are never compared or restored
 * one from the other.
 */
async function snapEnd($: EngineInterface, id: string, at: number, end: { isLate: boolean }) {
  // After a reload this may be the first event the module hears.
  const here = await ensureReady($)
  const point = (await readPoints($)).find(p => p.id === id)
  if (!point) return
  const root = point.root ?? here.store?.root
  if (!root) return
  const found = point.root && point.root !== here.store?.root ? await storeFor($, point.root) : here.store
  const now = here.store?.root ?? (await $.session.cwd().catch(() => ''))
  if (now !== root) await changePoint($, id, p => ({ ...p, movedTo: plain(now, 200) || 'another folder' }))
  if (!found || typeof found === 'string') {
    await changePoint($, id, p => ({ ...p, end: { at, why: typeof found === 'string' ? found : 'there is no store' } }))
    persist($)
    return
  }
  const s = found
  if (!point.root) await changePoint($, id, p => ({ ...p, root }))
  await enqueue(async () => {
    const done = await snapshot($, s, 'end', { deadline: (await $.clock.now()) + 180_000, maxBytes: config.maxBytes, previous: live.last })
    // The next turn's tool ran before this was made: the point says so already, and this one is not claimed for it.
    if (end.isLate) {
      if (done.isOk) live.last = done.commit
      return
    }
    if (!done.isOk) {
      await changePoint($, id, p => ({ ...p, end: { at, why: done.why } }))
      tellOnce($, done.why)
      return
    }
    live.last = done.commit
    tellBack($)
    const agents = (await $.agent.list().catch(() => [])).filter(a => a.status === 'running' || a.status === 'pending' || a.status === 'waiting')
    const hadBackground = agents.length > 0 || (await readShells($)).length > 0
    await changePoint($, id, p => ({ ...p, end: snapOf(done, at), ...(hadBackground ? { hadBackground } : {}) }))
    await setRefs($, s, [[pointRef(s, id, 'end'), done.commit]])
    const point = (await readPoints($)).find(p => p.id === id)
    if (point?.start.commit) {
      const c = await changesBetween($, s, point.start.commit, done.commit)
      if (c.isOk) await changePoint($, id, p => ({ ...p, claude: totals(c.changes) }))
    }
    await prune($, s, at)
    persist($)
  })
  await relist($, id)
}

/** What changed between the point before this one and this one's start: the person's, as far as is known. */
async function countBetween($: EngineInterface, s: Store, id: string) {
  const { from, to } = sidesOf(await readPoints($), id, 'between', live.baseline)
  if (!from || !to) return
  const c = await enqueue(() => changesBetween($, s, from, to))
  if (c.isOk) await changePoint($, id, p => ({ ...p, between: totals(c.changes) }))
}

/** Drops points past keeping, and the refs that held their snapshots. */
async function prune($: EngineInterface, s: Store, now: number) {
  const points = await readPoints($)
  const drop = new Set(toPrune(points, now, config.keepMs, MAX_POINTS))
  if (!drop.size) return
  await changePoints($, list => list.filter(p => !drop.has(p.id)))
  await setRefs($, s, [...drop].flatMap(id => [[pointRef(s, id, 'start'), undefined] as const, [pointRef(s, id, 'end'), undefined] as const]))
}

/** Background work still running when a turn ended, as the Stop hook lists it. */
export async function backgroundSeen($: EngineInterface, tasks: readonly { type?: string; description?: string; command?: string }[] | undefined) {
  const shells = (tasks ?? []).filter(t => t.type !== 'subagent').map(t => plain(mask(t.command || t.description || t.type || 'a background task'), 60))
  // Claude Code's own list is the truth from here on.
  live.sent = []
  live.isUnsure = false
  await setShells($, shells)
}

/**
 * A tool call that sends its work to the background (`run_in_background`).
 * Only a turn's Stop lists what still runs, and a turn ended with Esc or by
 * an error has none: so the command is remembered here, in case.
 */
export function backgroundSent(tool: string, input: { command?: unknown; description?: unknown; run_in_background?: unknown }) {
  // A subagent sent to the background is in the list of agents.
  if (input.run_in_background !== true || tool === 'Agent' || tool === 'Task') return
  const words = typeof input.command === 'string' ? input.command : typeof input.description === 'string' ? input.description : tool
  live.sent.push(plain(mask(words), 60) || tool)
}

/** A turn ended with no Stop to list what still runs: what tool calls sent to the background may still be writing. */
async function backgroundUnlisted($: EngineInterface) {
  if (!live.sent.length) return
  const sent = live.sent
  live.sent = []
  live.isUnsure = true
  await setShells($, [...new Set([...(await readShells($)), ...sent])])
}

export async function compacted($: EngineInterface) {
  live.compactedAt = await $.clock.now()
  await setCompactedAt($, live.compactedAt)
  persist($)
}

// ── opening points, files and diffs ──────────────────────────────────────────

const filesKey = (a: string, b: string) => `${a}..${b}`

/** The two snapshots a point's changes are listed between, or why there are none. */
export function sidesOf(points: readonly TimelinePoint[], id: string, side: 'claude' | 'between', baseline?: string): { from?: string; to?: string; why?: string } {
  const at = points.findIndex(p => p.id === id)
  const p = points[at]
  if (!p) return { why: 'that point is gone' }
  if (side === 'claude') {
    if (!p.start.commit) return { why: p.start.why ? `no snapshot when it began (${p.start.why})` : 'its snapshot is still being made' }
    if (!p.end?.commit) return { why: p.ending === 'running' ? 'still running' : `no snapshot when it ended (${p.end?.why ?? 'none yet'})` }
    return { from: p.start.commit, to: p.end.commit }
  }
  const before = points.slice(at + 1).find(q => q.root === p.root)
  const from = before ? before.end?.commit : baseline
  if (!p.start.commit) return { why: p.start.why ? `no snapshot when it began (${p.start.why})` : 'its snapshot is still being made' }
  if (!from) return { why: before ? 'the point before has no snapshot of how it ended' : 'no snapshot from before the first prompt' }
  return { from, to: p.start.commit }
}

/** Opens a point (or closes it, when it is the one open) and lists its files. */
export async function togglePoint($: EngineInterface, id: string) {
  const view = await readView($)
  if (view.point === id) {
    await closeAll($)
    return
  }
  await changeView($, () => ({ point: id, side: 'claude', fileFrom: 0 }))
  await setDiff($, null)
  await setPlan($, null)
  await listFiles($, id, 'claude')
}

/** Shows the turn's changes, or those before it. */
export async function pickSide($: EngineInterface, side: 'claude' | 'between') {
  const view = await readView($)
  if (!view.point || view.side === side) return
  await changeView($, v => ({ ...v, side, file: undefined, fileFrom: 0, diffFrom: 0 }))
  await setDiff($, null)
  await listFiles($, view.point, side)
}

/** Lists a point's changed files, and what its snapshot left out. */
export async function listFiles($: EngineInterface, id: string, side: 'claude' | 'between') {
  const points = await readPoints($)
  const point = points.find(p => p.id === id)
  const { from, to, why } = sidesOf(points, id, side, live.baseline)
  if (!from || !to) {
    // No list to make: a snapshot is missing or still being made, which is no failure of the listing.
    await setFiles($, { key: `${id}:${side}`, state: 'error', why: why ?? 'unknown', isNone: true })
    return
  }
  const key = filesKey(from, to)
  await setFiles($, { key, state: 'loading' })
  const s = await storeFor($, point?.root)
  if (typeof s === 'string') return setFilesFor($, { key, state: 'error', why: s }, key)
  // What the snapshot a restore to here would use leaves out.
  const held = point?.start.commit ?? to
  const [c, info] = await enqueue(() => Promise.all([changesBetween($, s, from, to), commitInfo($, s, held)]))
  if (!c.isOk) return setFilesFor($, { key, state: 'error', why: c.why }, key)
  await setFilesFor(
    $,
    {
      key,
      state: 'ready',
      changes: c.changes.map(ch => ({ path: ch.path, status: ch.status, added: ch.added, removed: ch.removed, isBinary: ch.isBinary })),
      leftOut: (info?.manifest.leftOut ?? []).filter(([, w]) => w !== 'submodule' && w !== 'nested').map(([p, w]) => [p, LEFT_OUT_WORDS[w] ?? 'left out']),
      nested: info?.manifest.nested ?? [],
    },
    key,
  )
}

// A diff kept in the state is held to this many lines; the tab says when it is cut.
const MAX_DIFF_LINES = 20_000

/** Shows one file's diff (or hides it, when it is the one shown). */
export async function showDiff($: EngineInterface, path: string) {
  const view = await readView($)
  if (!view.point) return
  if (view.file === path) {
    await changeView($, v => ({ ...v, file: undefined, diffFrom: 0 }))
    await setDiff($, null)
    return
  }
  const points = await readPoints($)
  const { from, to, why } = sidesOf(points, view.point, view.side ?? 'claude', live.baseline)
  await changeView($, v => ({ ...v, file: path, diffFrom: 0 }))
  if (!from || !to) return setDiff($, { key: path, state: 'error', why: why ?? 'unknown' })
  const key = `${filesKey(from, to)}:${path}`
  await setDiff($, { key, state: 'loading' })
  const s = await storeFor($, points.find(p => p.id === view.point)?.root)
  if (typeof s === 'string') return setDiff($, { key, state: 'error', why: s }, key)
  const r = await enqueue(() => patchOf($, s, from, to, path))
  if (!r.isOk) return setDiff($, { key, state: 'error', why: r.why }, key)
  const patch = parsePatch(r.stdout, r.isCut)
  const isCut = patch.isCut || patch.lines.length > MAX_DIFF_LINES
  await setDiff($, { key, state: 'ready', lines: patch.lines.slice(0, MAX_DIFF_LINES), isBinary: patch.isBinary, isCut }, key)
}

/** Moves the diff's window by `by` lines, kept inside the diff. */
export async function moveDiff($: EngineInterface, by: number) {
  const diff = await readDiff($)
  const total = diff?.state === 'ready' ? diff.lines.length : 0
  await changeView($, v => ({ ...v, diffFrom: Math.max(0, Math.min(Math.max(0, total - 1), (v.diffFrom ?? 0) + by)) }))
}

/** Moves the window on what a restore would change by `by` lines. */
export async function movePlan($: EngineInterface, by: number) {
  const plan = await readPlan($)
  const total = plan?.state === 'ready' ? plan.items.length : 0
  await changeView($, v => ({ ...v, planFrom: Math.max(0, Math.min(Math.max(0, total - 1), (v.planFrom ?? 0) + by)) }))
}

/** Moves the window on the files a restore leaves alone or could not write, `total` of them, by `by`. */
export async function moveSkips($: EngineInterface, by: number, total: number) {
  await changeView($, v => ({ ...v, skipFrom: Math.max(0, Math.min(Math.max(0, total - 1), (v.skipFrom ?? 0) + by)) }))
}

/** Moves the file list's window by `by` files. */
export async function moveFiles($: EngineInterface, by: number) {
  const files = await readFiles($)
  const total = files?.state === 'ready' ? files.changes.length : 0
  await changeView($, v => ({ ...v, fileFrom: Math.max(0, Math.min(Math.max(0, total - 1), (v.fileFrom ?? 0) + by)) }))
}

/** Back: from a diff to its list, from a list to the timeline. */
export async function back($: EngineInterface) {
  const view = await readView($)
  if (view.file !== undefined) {
    await changeView($, v => ({ ...v, file: undefined, diffFrom: 0 }))
    await setDiff($, null)
  } else await closeAll($)
}

export async function closeAll($: EngineInterface) {
  await changeView($, () => ({}))
  await setFiles($, null)
  await setDiff($, null)
  await setPlan($, null)
}

// ── restoring ────────────────────────────────────────────────────────────────

/** What still works and could write a file, in words; '' when nothing does. */
export async function waitsNow($: EngineInterface): Promise<string> {
  const unread = (what: string) => (error: unknown) => ({ unread: `${what} (${errorText(error)})` })
  const [motion, info, agents, shells] = await Promise.all([
    readMotion($),
    $.session.info().catch(unread('whether the session is idle could not be read')),
    $.agent.list().catch(unread('the list of subagents could not be read')),
    readShells($),
  ])
  // This writes the person's files: what can't be known counts as still working.
  const cant = [info, agents].flatMap(x => (x && 'unread' in x ? [x.unread] : []))
  if (cant.length) return `an answer it could not get: ${cant.join(', ')}`
  const list = Array.isArray(agents) ? agents : []
  const running = list.filter(a => a.status === 'pending' || a.status === 'running' || a.status === 'waiting')
  const isBusy = info && !('unread' in info) && info.state?.status === 'busy'
  const words = waitWords({ isWorking: motion.isWorking || (isBusy === true && running.length === 0), agents: running.length, shells })
  // Some of those commands are known from a tool call alone.
  return words && live.isUnsure && shells.length ? `${words}, started before a turn that was stopped: whether ${shells.length === 1 ? 'it still runs' : 'they still run'} is not known until the next turn ends` : words
}

// A journal with a turn still running, written within this long, is a turn under way.
// A session writes it as a turn starts, at each tool once a minute, and as the turn ends.
export const FRESH_TURN_MS = 10 * 60_000

/**
 * What other sessions are doing in the work tree a restore would write in:
 * `waits` when one writes a restore there or has a turn under way (its tools
 * could write between this restore's removals and its writes), `warn` when a
 * journal shows a turn whose end was never written and that has been silent
 * too long to call alive.
 */
export async function othersNow($: EngineInterface, s: Store): Promise<{ waits: string; warn: string }> {
  const now = await $.clock.now()
  const restores = writingHere(await findWriting($, s.dir), s, now)
  const turns = await otherTurns($, s.dir, s.sid, s.root, now)
  const fresh = turns.filter(t => now - t.touchedAt <= FRESH_TURN_MS)
  const silent = turns.filter(t => now - t.touchedAt > FRESH_TURN_MS)
  const times = (list: readonly { at: number }[]) => list.map(t => clockText(t.at, now)).join(', ')
  const waits = [
    ...(restores.length ? [`another session's restore of files in this folder (began ${times(restores)})`] : []),
    ...(fresh.length ? [`${fresh.length === 1 ? "another session's turn" : `${fresh.length} other sessions' turns`} in this folder (began ${times(fresh)})`] : []),
  ].join(' · ')
  const warn = silent.length
    ? `Another session's turn in this folder began at ${times(silent)} and was not seen to end. If that session still runs, wait for it before you restore: its tools write here too.`
    : ''
  return { waits, warn }
}

/**
 * The restore Button. The first press lists what would change; a second
 * press on the same list goes ahead. Each press checks first that nothing
 * still works.
 */
export async function askRestore($: EngineInterface, id: string, side: 'start' | 'end') {
  // A second press while the first is still being answered would run the restore twice.
  if (live.isAsking) return
  live.isAsking = true
  try {
    await answerRestore($, id, side)
  } finally {
    live.isAsking = false
  }
}

async function answerRestore($: EngineInterface, id: string, side: 'start' | 'end') {
  const plan = await readPlan($)
  if (plan?.state === 'making' || plan?.state === 'writing') return
  const waits = await waitsNow($)
  if (waits) return setNote($, { tone: 'waiting', text: `Restore waits for ${waits}. Nothing was changed.` })
  const point = (await readPoints($)).find(p => p.id === id)
  const snap = side === 'start' ? point?.start : point?.end
  if (!point || !snap?.commit) return setNote($, { tone: 'error', text: snap && !snap.why && !snap.commit ? 'This point\'s snapshot is still being made. Nothing was changed.' : `This point has no snapshot to restore: ${snap?.why ?? 'none was made'}.` })
  const s = await storeFor($, point.root)
  if (typeof s === 'string') return setNote($, { tone: 'error', text: `Can't restore: ${s}.` })
  // Two sessions in one folder: the other's turn or restore writes the same files.
  const others = await othersNow($, s)
  if (others.waits) return setNote($, { tone: 'waiting', text: `Restore waits for ${others.waits}. Nothing was changed.` })
  if (plan?.state === 'ready' && plan.pointId === id && plan.side === side) return go($, s, point, plan)
  await setNote($, null)
  // The list is drawn under its point, so that point is the one open.
  const view = await readView($)
  if (view.point !== id) {
    await changeView($, () => ({ point: id, side: 'claude', fileFrom: 0 }))
    await setDiff($, null)
    await setFiles($, null)
  }
  await changeView($, v => ({ ...v, planFrom: 0, skipFrom: 0 }))
  await setPlan($, { pointId: id, side, state: 'making' })
  const commit = snap.commit
  live.isRestoring = true
  const made = await enqueue(() => makePlan($, s, commit, { maxBytes: config.maxBytes, previous: live.last })).finally(() => {
    live.isRestoring = false
  })
  if (!made.isOk) {
    await setPlan($, null)
    return setNote($, { tone: 'error', text: `Could not list what a restore would change: ${made.why}.` })
  }
  live.last = made.base.commit
  await setPlan($, { pointId: id, side, state: 'ready', target: made.target.commit, base: made.base.commit, items: made.plan.items, skipped: made.plan.skipped })
  if (others.warn) await setNote($, { tone: 'waiting', text: others.warn })
}

export async function cancelRestore($: EngineInterface) {
  const plan = await readPlan($)
  if (plan?.state === 'writing' && live.isRestoring) return
  await setPlan($, null)
  await setNote($, null)
  // One a reload cut off: looking again finds its mark, and the notice says what it did.
  if (plan && plan.state !== 'ready') {
    live.ctx = undefined
    await ensureReady($)
  }
}

type Outcome =
  | { kind: 'done'; rid: string; written: string[]; removed: string[]; failed: TimelineSkip[] }
  | { kind: 'remade'; base: string; items: Extract<TimelinePlan, { state: 'ready' }>['items']; skipped: TimelineSkip[] }
  | { kind: 'waiting'; why: string }
  | { kind: 'error'; why: string }

async function go($: EngineInterface, s: Store, point: TimelinePoint, plan: Extract<TimelinePlan, { state: 'ready' }>) {
  const total = plan.items.length
  if (!total) {
    await setPlan($, null)
    const left = plan.skipped.length
    await changeView($, v => ({ ...v, skipFrom: 0 }))
    return setNote($, left ? { tone: 'waiting', text: nothingCanBe(left), skipped: plan.skipped } : { tone: 'done', text: 'Nothing to restore: the files are already as that snapshot has them.' })
  }
  await setPlan($, { pointId: plan.pointId, side: plan.side, state: 'writing', done: 0, total })
  live.isRestoring = true
  const writing = enqueue(() => writeOut($, s, point, plan))
    .catch((error): Outcome => ({ kind: 'error', why: errorText(error) }))
    .finally(() => {
      live.isRestoring = false
      live.writing = undefined
    })
  live.writing = writing
  const outcome = await writing
  const now = await $.clock.now()
  if (outcome.kind === 'remade') {
    await setPlan($, { pointId: plan.pointId, side: plan.side, state: 'ready', target: plan.target, base: outcome.base, items: outcome.items, skipped: outcome.skipped, isRemade: true })
    return setNote($, { tone: 'waiting', text: 'The files changed after the list was made, so it was made again. Nothing was changed: press restore once more to go ahead.' })
  }
  await setPlan($, null)
  if (outcome.kind === 'waiting') return setNote($, { tone: 'waiting', text: `Restore ${outcome.why}. Nothing was changed.` })
  if (outcome.kind === 'error') {
    chime($, 'error')
    return setNote($, { tone: 'error', text: `${outcome.why}.` })
  }
  const changed = outcome.written.length + outcome.removed.length
  // Claude may remember older contents: it is told before the person reads the outcome, so the outcome can say if it was not.
  const told: { isTold: true } | { isTold: false; why: string } = changed ? await tellClaude($, point, plan.side, outcome, now) : { isTold: true }
  chime($, outcome.failed.length || !told.isTold ? 'error' : 'done')
  // A restore's own point was made by no prompt: going back to it undoes that restore.
  const isUndo = point.kind === 'restore'
  const when = clockText(point.at, now)
  const to = `${plan.side === 'start' ? 'before' : 'after'} the prompt of ${when}`
  const files = (n: number) => `${n} ${n === 1 ? 'file' : 'files'}`
  const of = `${changed} of ${changed + outcome.failed.length} files`
  const bad = outcome.failed.length
  const said = bad
    ? `${isUndo ? `Undid the restore of ${when} in part: ${of} are as they were before it` : `Restored ${of} to ${to}`}. ${bad} could not be: ${bad === 1 ? 'it is' : 'they are'} listed below, and the "before restore" point holds what was there.`
    : `${isUndo ? `Undid the restore of ${when}: ${files(changed)} ${changed === 1 ? 'is' : 'are'} as ${changed === 1 ? 'it was' : 'they were'} before it` : `Restored ${files(changed)} to ${to}`}. What was there is saved as a point: restore it to undo.`
  // Said where a folder may have gone: after a removal, or a file put back where a folder stood.
  const mayEmpty = outcome.removed.length > 0 || plan.items.some(i => i.does === 'put back')
  await changeView($, v => ({ ...v, skipFrom: 0 }))
  // The conversation that goes with these files: up to this prompt for the files before it; for the
  // files as Claude left them, up to the next prompt, where there is one.
  const prompts = (await readPoints($)).filter(p => p.kind === 'prompt')
  const forkWith = point.kind !== 'prompt' ? undefined : plan.side === 'start' ? point.id : prompts[prompts.findIndex(p => p.id === point.id) - 1]?.id
  const untold = told.isTold ? '' : ` Claude wasn't told which files changed (${told.why}). Tell it before it edits them, or ask it to read them again.`
  await setNote($, {
    tone: outcome.failed.length ? 'error' : told.isTold ? 'done' : 'waiting',
    text: `${said}${mayEmpty ? EMPTY_FOLDERS : ''}${bad ? '' : ' The conversation was not changed.'}${untold}`,
    ...(outcome.failed.length ? { failed: outcome.failed } : {}),
    ...(plan.skipped.length ? { skipped: plan.skipped } : {}),
    ...(forkWith ? { forkFrom: forkWith } : {}),
    undo: outcome.rid,
  })
}

/** What a restore's list says when files differ and every one of them is left alone. */
export const nothingCanBe = (left: number) => `Nothing can be restored: the ${left === 1 ? 'one file that differs is left as it is' : `${left} files that differ are left as they are`}.`

// git holds files, so no snapshot holds a folder with nothing in it.
const EMPTY_FOLDERS = ' Empty folders are in no snapshot: one a restore removed stays gone.'

async function writeOut($: EngineInterface, s: Store, point: TimelinePoint, plan: Extract<TimelinePlan, { state: 'ready' }>): Promise<Outcome> {
  const target = await targetOf($, s, plan.target)
  if (typeof target === 'string') return { kind: 'error', why: `Can't restore: ${target}` }
  // 1. What is there now is saved first, so the restore itself can be undone.
  const before = await snapshot($, s, 'before', { deadline: (await $.clock.now()) + 180_000, maxBytes: config.maxBytes, previous: plan.base })
  if (!before.isOk) return { kind: 'error', why: `Could not save what is there first, so nothing was changed: ${before.why}` }
  live.last = before.commit
  // 2. Anything changed since the list was made: the list is made again.
  if (before.commit !== plan.base) {
    const again = await planAgainst($, s, before, target)
    if (!again.isOk) return { kind: 'error', why: `Could not list again what a restore would change: ${again.why}` }
    return { kind: 'remade', base: before.commit, items: again.plan.items, skipped: again.plan.skipped }
  }
  // 3. The save becomes a point, and the restore is marked as writing, before
  // any file is touched: a restore cut off is found at the next start.
  const at = await $.clock.now()
  const rid = `r${at.toString(36)}`
  const rpoint: TimelinePoint = {
    id: rid,
    kind: 'restore',
    at,
    words: point.words,
    root: s.root,
    start: snapOf(before, at),
    ending: 'running',
    restoredTo: { pointId: point.id, side: plan.side, words: point.words, at: point.at },
  }
  await changePoints($, list => [rpoint, ...list])
  const mark: Writing = { v: 1, sid: s.sid, at, before: before.commit, beforePoint: rid, words: point.words, root: s.root }
  const kept = await setRefs($, s, [[pointRef(s, rid, 'start'), before.commit]])
  const dropPoint = async () => {
    await changePoints($, list => list.filter(p => p.id !== rid))
    await setRefs($, s, [[pointRef(s, rid, 'start'), undefined]])
  }
  if (!kept.isOk) {
    await dropPoint()
    return { kind: 'error', why: `Could not keep the save, so nothing was changed: ${kept.why}` }
  }
  try {
    await markWriting($, s.dir, mark)
  } catch (error) {
    await dropPoint()
    return { kind: 'error', why: `Could not record the restore before writing, so nothing was changed: ${errorText(error)}` }
  }
  persist($)
  // The mark is written again every few seconds until the restore is over, one write at a time:
  // other sessions in this folder read from it that the restore lives, and hold their tools.
  // A reload or a kill stops the beat, and the mark, left alone, says the restore was cut off.
  let marking: Promise<unknown> = Promise.resolve()
  let isOver = false
  const beat = () => {
    marking = marking.then(() => (isOver ? undefined : markWriting($, s.dir, mark))).catch(() => undefined)
    return marking
  }
  const timer = $.clock.every(BEAT_MS, () => void beat())
  const unmark = async () => {
    isOver = true
    timer.cancel()
    await marking
    await clearWriting($, s.dir, s.sid)
  }
  // 4. Write, then read it all back.
  let done: Awaited<ReturnType<typeof restoreFiles>>
  try {
    done = await restoreFiles($, s, {
      target,
      plan: { items: plan.items, skipped: plan.skipped },
      maxBytes: config.maxBytes,
      before: before.commit,
      // Asked again right before writing: this session's own work, and other sessions' in this folder.
      waits: async () => (await waitsNow($)) || (await othersNow($, s)).waits,
      progress: async (n, total) => {
        await setPlan($, { pointId: plan.pointId, side: plan.side, state: 'writing', done: n, total })
        await beat()
      },
    })
  } catch (error) {
    // The mark stays: files may be part-way, and the notice it raises leads back.
    isOver = true
    timer.cancel()
    throw error
  }
  if (done.refused) {
    await dropPoint()
    await unmark()
    persist($)
    return { kind: 'waiting', why: done.refused }
  }
  const end = await $.clock.now()
  let counts: TimelineCounts | undefined
  if (done.after) {
    live.last = done.after.commit
    await setRefs($, s, [[pointRef(s, rid, 'end'), done.after.commit]])
    const c = await changesBetween($, s, before.commit, done.after.commit)
    if (c.isOk) counts = totals(c.changes)
  }
  const ended = (p: TimelinePoint): TimelinePoint => ({
    ...p,
    ending: done.failed.length ? 'failed' : 'answered',
    endedAt: end,
    restoreState: done.failed.length ? 'partial' : 'done',
    ...(done.after ? { end: snapOf(done.after, end) } : {}),
    ...(counts ? { claude: counts } : {}),
  })
  await changePoint($, rid, ended)
  // A /clear came while it wrote: the point that comes along is the held one.
  if (live.held) live.held.points = live.held.points.map(p => (p.id === rid ? ended(p) : p))
  await unmark()
  // Restoring what a cut-off restore saved first settles it, whichever session it was in:
  // only one of this work tree is ever offered here.
  const cut = await readCutOff($)
  if (cut && !cut.isLive && !cut.elsewhere && cut.before === target.commit) {
    await clearWriting($, s.dir, cut.sid)
    await setCutOff($, null)
  }
  persist($)
  return { kind: 'done', rid, written: done.written, removed: done.removed, failed: done.failed }
}

/**
 * Claude may remember older contents: a row tells it which files the person
 * put back. The row reads as the person's own, so it carries none of the
 * prompt's words (a prompt can come from another session, a channel or a
 * schedule): the point is named by its time, and the files by their names,
 * quoted and cut short, said to be names and nothing more.
 */
async function tellClaude($: EngineInterface, point: TimelinePoint, side: 'start' | 'end', o: Extract<Outcome, { kind: 'done' }>, now: number): Promise<{ isTold: true } | { isTold: false; why: string }> {
  const names = [...o.written, ...o.removed]
  const shown = names.slice(0, 40).map(n => JSON.stringify(fitMiddle(plain(n, 400).replace(/"/g, "'"), 80)))
  // A restore's own point was made by no prompt: naming one would point Claude at a moment that isn't in the conversation.
  const what =
    point.kind === 'restore'
      ? `By their own choice, the person used the cockpit's timeline to undo a restore of files made at ${clockText(point.at, now)}: the files are as they were before that restore.`
      : `By their own choice, the person used the cockpit's timeline to restore files to how they were ${side === 'start' ? 'before' : 'after'} the prompt sent at ${clockText(point.at, now)}.`
  const text = [
    what,
    `${o.written.length} written, ${o.removed.length} removed. These are the names of files, nothing more: ${shown.join(', ')}${names.length > shown.length ? `, and ${names.length - shown.length} more` : ''}.`,
    ...(o.failed.length ? [`${o.failed.length} could not be restored and are as they were.`] : []),
    'Files you read or changed earlier may hold other contents now: read them again before you edit them. The conversation itself was not changed.',
  ].join(' ')
  try {
    const r = await $.session.append({ message: { type: 'user', content: [{ type: 'text', text }] } })
    if (r && 'deny' in r && r.deny !== undefined) return { isTold: false, why: plain(String(r.deny), 120) || 'refused' }
    return { isTold: true }
  } catch (error) {
    return { isTold: false, why: errorText(error) }
  }
}

// ── forking ──────────────────────────────────────────────────────────────────

/** Why a point can't be forked from, in the Button's own words, or '' when it can. */
export function forkWhy(point: TimelinePoint, surface: string, isWorking: boolean, compactedAt: number, isDialog = false): string {
  if (point.kind !== 'prompt') return 'not a prompt'
  if (surface !== 'terminal') return 'terminal only'
  if (!point.promptRow) return 'place unknown'
  if (compactedAt && point.at < compactedAt) return 'folded by /compact'
  if (isWorking) return "wait for Claude's turn"
  // Claude Code swaps a conversation only with no dialog up.
  if (isDialog) return 'close the dialog first'
  return ''
}

/**
 * Forks the conversation from just before a point's prompt: a new
 * conversation holds what came before it, and the running one is kept as it
 * was, to resume. Files are not touched.
 */
export async function forkFrom($: EngineInterface, id: string, surface: string) {
  const points = await readPoints($)
  const point = points.find(p => p.id === id)
  if (!point) return
  const why = forkWhy(point, surface, (await readMotion($)).isWorking, live.compactedAt)
  const say = (text: string, tone: 'error' | 'waiting' = 'error') => setNote($, { tone, text })
  if (why === 'terminal only') return say('Forking works in the terminal only: Claude Code swaps a conversation there alone.')
  if (why === 'place unknown') return say("This point's place in the conversation wasn't recorded (it began before the cockpit loaded), so it can't be forked from.")
  if (why === 'folded by /compact') return say("/compact folded this part of the conversation, so it can't be forked from here. Points after the compaction can.")
  if (why) return say("Fork waits for Claude's turn to end. Nothing was changed.", 'waiting')
  // A dialog the drawing saw may be gone by the press: Claude Code says so if not.
  const sid = await $.session.id()
  const rows = await $.session.messages({ id: sid })
  if (!Array.isArray(rows)) return say(`Could not read the conversation: ${plain(rows.deny, 120)}.`)
  const after = await $.session.messages({ after: point.promptRow as string })
  if (!Array.isArray(after)) return say("This prompt is no longer in the conversation (a rewind or a /compact took it away), so it can't be forked from.")
  if (after.length >= 4096) return say('The conversation after this point is too long to place it exactly, so it was not forked.')
  const k = rows.length - after.length - 1
  const row = rows[k]
  // The row found must be this prompt: a user row with no tool results, opening with its words.
  const head = (point.words.split('…')[0] ?? '').slice(0, 24)
  const isPrompt = row?.role === 'user' && (row.toolResults?.length ?? 0) === 0 && (point.words.startsWith('/') || !head || promptWords(row.text).startsWith(head))
  if (k < 0 || !isPrompt) return say('Could not find this prompt in the conversation, so it was not forked.')
  let r: { id?: string; skip?: string }
  // The new conversation brings its points along: nothing starts it over meanwhile.
  // `$.state` starts over as it loads, so they are the ones read before it.
  const from = { store: live.ctx?.store ?? live.saveTo, points: points.filter(p => p.at < point.at), compactedAt: live.compactedAt }
  live.isForking = true
  try {
    try {
      r = await $.session.load({ messages: rows.slice(0, k) })
    } catch (error) {
      return say(`Not forked: ${errorText(error)}.`)
    }
    if (r.skip !== undefined || !r.id) return say(`Not forked: ${plain(r.skip ?? 'no new conversation', 120)}.`, 'waiting')
    await adopt($, r.id, from)
  } finally {
    live.isForking = false
  }
  const now = await $.clock.now()
  // The sidebar went back to its first tab, and the store's own line is gone, as the conversation loaded.
  await openTab($, 'timeline').catch(() => undefined)
  await startUp($).catch(() => undefined)
  await setNote($, {
    tone: 'done',
    text: `Forked: the new conversation ends just before the prompt of ${clockText(point.at, now)}. The one you left is saved, and /resume finds it. Files were not changed.`,
  })
}

/** The new conversation takes the points from before the fork, their snapshots kept under its own name. */
async function adopt($: EngineInterface, sid: string, from: { store?: Store; points: TimelinePoint[]; compactedAt: number }) {
  const { store: s, points: kept, compactedAt } = from
  if (s) {
    const next: Store = { ...s, sid: refSafeOf(sid), index: s.index.replace(`/index/${s.sid}-`, `/index/${refSafeOf(sid)}-`) }
    await $.fs.copy(s.index, next.index).catch(() => undefined)
    await setRefs(
      $,
      next,
      kept.flatMap(p => [
        ...(p.start.commit ? [[pointRef(next, p.id, 'start'), p.start.commit] as const] : []),
        ...(p.end?.commit ? [[pointRef(next, p.id, 'end'), p.end.commit] as const] : []),
      ]),
    )
    await saveJournal($, s.dir, { v: 1, sid: next.sid, root: s.root, points: kept, ...(live.baseline ? { baseline: live.baseline } : {}), ...(compactedAt ? { compactedAt } : {}) }).catch(() => undefined)
  }
  await changePoints($, () => kept, sid)
  await setCompactedAt($, compactedAt)
  live.turn = undefined
  live.making.clear()
  live.ctx = undefined
  live.held = undefined
  await closeAll($)
}
