// A session's timeline on disk, in the store: its points, so a reload, a
// restart or a resume finds them again, and a restore under way, so one that
// a reload or a killed session cut off is found and told at the next start.
// Each file is written whole to a new name and then moved over the old one,
// so a reader never finds half of it.
import type { EngineInterface } from 'claude-code'

import type { TimelinePoint } from '../../types'
import { parseJson } from '../shared/engine'
import { isOid } from './git'

export type Journal = {
  v: 1
  sid: string
  root: string
  points: TimelinePoint[]
  /** The snapshot made as the session started, before any prompt. */
  baseline?: string
  compactedAt?: number
}

/** A restore that has saved what was there and is writing files. */
export type Writing = {
  v: 1
  sid: string
  at: number
  /** The snapshot made first: restoring it undoes the restore. */
  before: string
  beforePoint: string
  /** The words of the point it was restoring to. */
  words: string
  /** The work tree whose files it writes: worktrees of one repository share a store, and a mark is one work tree's alone. */
  root?: string
}

const sessionFile = (dir: string, sid: string) => `${dir}/cockpit/sessions/${sid}.json`
const writingFile = (dir: string, sid: string) => `${dir}/cockpit/sessions/${sid}.restore.json`

const isPoint = (p: unknown): p is TimelinePoint => {
  const x = p as TimelinePoint
  // The journal is a file anyone with the account can edit: what reaches git from it is held to git's own spelling.
  const isSnap = (s: unknown) => s === undefined || ((s as { commit?: unknown }).commit === undefined || isOid((s as { commit?: unknown }).commit))
  const isFrom = x?.from === undefined || ['you', 'task', 'schedule', 'peer', 'plugin', 'other'].includes(x.from)
  return isFrom && typeof x?.id === 'string' && /^[A-Za-z0-9-]+$/.test(x.id) && (x.kind === 'prompt' || x.kind === 'restore') && typeof x.at === 'number' && typeof x.words === 'string' && typeof x.start?.at === 'number' && isSnap(x.start) && isSnap(x.end)
}

/** The session's journal, or undefined when it has none (or one this cockpit can't read). */
export async function loadJournal($: EngineInterface, dir: string, sid: string): Promise<Journal | undefined> {
  const value = parseJson(await $.fs.read(sessionFile(dir, sid)).catch(() => '')) as Journal | undefined
  if (value?.v !== 1 || !Array.isArray(value.points)) return undefined
  return { ...value, points: value.points.filter(isPoint), ...(isOid(value.baseline) ? {} : { baseline: undefined }) }
}

async function writeWhole($: EngineInterface, path: string, text: string): Promise<void> {
  const temp = `${path}.${(await $.clock.now()).toString(36)}.tmp`
  await $.fs.write(temp, text)
  try {
    await $.fs.rename(temp, path)
  } catch (error) {
    await $.fs.remove(temp).catch(() => undefined)
    throw error
  }
}

export async function saveJournal($: EngineInterface, dir: string, journal: Journal): Promise<void> {
  await writeWhole($, sessionFile(dir, journal.sid), `${JSON.stringify(journal)}\n`)
}

/** Records that a restore is about to write. It must land before any file is touched. */
export async function markWriting($: EngineInterface, dir: string, w: Writing): Promise<void> {
  await writeWhole($, writingFile(dir, w.sid), `${JSON.stringify(w)}\n`)
}

export async function clearWriting($: EngineInterface, dir: string, sid: string): Promise<void> {
  await $.fs.remove(writingFile(dir, sid)).catch(() => undefined)
}

/** Every restore in this store with its mark still there, any session's, and when its mark was last written. */
export async function findWriting($: EngineInterface, dir: string): Promise<(Writing & { touchedAt: number })[]> {
  const entries = await $.fs.list(`${dir}/cockpit/sessions`).catch(() => [])
  const found: (Writing & { touchedAt: number })[] = []
  for (const e of entries) {
    if (e.kind !== 'file' || !e.name.endsWith('.restore.json')) continue
    const w = parseJson(await $.fs.read(`${dir}/cockpit/sessions/${e.name}`).catch(() => '')) as Writing | undefined
    if (w?.v === 1 && isOid(w.before) && typeof w.sid === 'string' && /^[A-Za-z0-9_-]+$/.test(w.sid)) found.push({ ...w, root: typeof w.root === 'string' ? w.root : undefined, touchedAt: e.mtimeMs })
  }
  return found.sort((a, b) => b.at - a.at)
}

/** Journals older than `keepMs` of sessions other than this one: their points are past keeping. */
export async function oldJournals($: EngineInterface, dir: string, sid: string, now: number, keepMs: number): Promise<string[]> {
  const entries = await $.fs.list(`${dir}/cockpit/sessions`).catch(() => [])
  return entries
    .filter(e => e.kind === 'file' && e.name.endsWith('.json') && !e.name.endsWith('.restore.json') && e.name !== `${sid}.json` && now - e.mtimeMs > keepMs)
    .map(e => `${dir}/cockpit/sessions/${e.name}`)
}

/** A turn that another session's journal shows running in this work tree, and when that journal was last written. */
export type OtherTurn = { sid: string; at: number; touchedAt: number }

// A journal not written for a day says nothing about now, and is not read.
const READ_WITHIN_MS = 86_400_000

/**
 * The turns other sessions' journals show still running in the work tree
 * `root`. A session writes its journal as a turn starts, as it goes and as it
 * ends, so one written lately with a point still running is a turn under way.
 */
export async function otherTurns($: EngineInterface, dir: string, sid: string, root: string, now: number): Promise<OtherTurn[]> {
  const entries = await $.fs.list(`${dir}/cockpit/sessions`).catch(() => [])
  const found: OtherTurn[] = []
  for (const e of entries) {
    if (e.kind !== 'file' || !e.name.endsWith('.json') || e.name.endsWith('.restore.json') || e.name === `${sid}.json` || now - e.mtimeMs > READ_WITHIN_MS) continue
    const journal = await loadJournal($, dir, e.name.slice(0, -'.json'.length))
    const running = journal?.points.find(p => p.kind === 'prompt' && p.ending === 'running' && (p.root ?? journal.root) === root)
    if (journal && running) found.push({ sid: journal.sid, at: running.at, touchedAt: e.mtimeMs })
  }
  return found
}
