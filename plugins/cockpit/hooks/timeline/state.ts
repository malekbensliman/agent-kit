// The timeline's state for the session. Every read and write goes through the
// functions here, since an atom is read and written only in the file that
// makes it.
import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type {
  TimelineCutOff,
  TimelineDiff,
  TimelineFiles,
  TimelineNote,
  TimelinePlan,
  TimelinePoint,
  TimelineStore,
  TimelineView,
} from '../../types'
import type { Glance } from '../shared/glance'

const store = atom({ plugin: 'cockpit', key: 'timelineStore' } as const, { state: 'loading' } as TimelineStore)
const session = atom({ plugin: 'cockpit', key: 'timelineSession' } as const, '')
const points = atom({ plugin: 'cockpit', key: 'timelinePoints' } as const, [])
const view = atom({ plugin: 'cockpit', key: 'timelineView' } as const, {})
const files = atom({ plugin: 'cockpit', key: 'timelineFiles' } as const, null)
const diff = atom({ plugin: 'cockpit', key: 'timelineDiff' } as const, null)
const plan = atom({ plugin: 'cockpit', key: 'timelinePlan' } as const, null)
const note = atom({ plugin: 'cockpit', key: 'timelineNote' } as const, null)
const cutOff = atom({ plugin: 'cockpit', key: 'timelineCutOff' } as const, null)
const shells = atom({ plugin: 'cockpit', key: 'timelineShells' } as const, [])
const compactedAt = atom({ plugin: 'cockpit', key: 'timelineCompactedAt' } as const, 0)

export type Drawn = {
  store: TimelineStore
  session: string
  points: TimelinePoint[]
  view: TimelineView
  files: TimelineFiles | null
  diff: TimelineDiff | null
  plan: TimelinePlan | null
  note: TimelineNote | null
  cutOff: TimelineCutOff | null
  shells: string[]
  compactedAt: number
}

/** The snapshots in a few words, for the home page. */
export async function timelineGlance($: EngineInterface): Promise<Glance | undefined> {
  const [s, p] = await Promise.all([read($, store), read($, points)])
  if (s.state === 'error') return { text: 'no snapshots: see why', look: 'error' }
  if (s.state === 'none') return { text: 'no repository here' }
  return { text: p.length ? `${p.length} point${p.length === 1 ? '' : 's'} to go back to` : 'starts at your next prompt' }
}

/** Everything the tab draws from: reading it while drawing redraws on each change. */
export async function readDrawn($: EngineInterface): Promise<Drawn> {
  const [a, b, c, d, e, f, g, h, i, j, k] = await Promise.all([
    read($, store),
    read($, session),
    read($, points),
    read($, view),
    read($, files),
    read($, diff),
    read($, plan),
    read($, note),
    read($, cutOff),
    read($, shells),
    read($, compactedAt),
  ])
  return { store: a, session: b, points: c, view: d, files: e, diff: f, plan: g, note: h, cutOff: i, shells: j, compactedAt: k }
}

export async function readPoints($: EngineInterface): Promise<TimelinePoint[]> {
  return read($, points)
}

export async function readSession($: EngineInterface): Promise<string> {
  return read($, session)
}

export async function readView($: EngineInterface): Promise<TimelineView> {
  return read($, view)
}

export async function readPlan($: EngineInterface): Promise<TimelinePlan | null> {
  return read($, plan)
}

export async function readShells($: EngineInterface): Promise<string[]> {
  return read($, shells)
}

export async function readCompactedAt($: EngineInterface): Promise<number> {
  return read($, compactedAt)
}

export async function readFiles($: EngineInterface): Promise<TimelineFiles | null> {
  return read($, files)
}

export async function readDiff($: EngineInterface): Promise<TimelineDiff | null> {
  return read($, diff)
}

export async function readNote($: EngineInterface): Promise<TimelineNote | null> {
  return read($, note)
}

export async function readCutOff($: EngineInterface): Promise<TimelineCutOff | null> {
  return read($, cutOff)
}

export async function setStore($: EngineInterface, value: TimelineStore) {
  await update($, store, () => value)
}

/** The points as `fn` makes them, and the session they now belong to. */
export async function changePoints($: EngineInterface, fn: (list: readonly TimelinePoint[]) => TimelinePoint[], sid?: string): Promise<TimelinePoint[]> {
  const next = await update($, points, fn)
  if (sid !== undefined) await update($, session, () => sid)
  return next
}

/** One point changed in place, if it is still there. */
export async function changePoint($: EngineInterface, id: string, fn: (p: TimelinePoint) => TimelinePoint): Promise<TimelinePoint[]> {
  return update($, points, list => list.map(p => (p.id === id ? fn(p) : p)))
}

export async function changeView($: EngineInterface, fn: (v: TimelineView) => TimelineView) {
  await update($, view, fn)
}

export async function setFiles($: EngineInterface, value: TimelineFiles | null) {
  await update($, files, () => value)
}

/** Sets the diff, unless a newer one was asked for meanwhile: `key` names which. */
export async function setDiff($: EngineInterface, value: TimelineDiff | null, onlyFor?: string) {
  await update($, diff, was => (onlyFor !== undefined && was?.key !== onlyFor ? was : value))
}

export async function setFilesFor($: EngineInterface, value: TimelineFiles, onlyFor: string) {
  await update($, files, was => (was?.key !== onlyFor ? was : value))
}

export async function setPlan($: EngineInterface, value: TimelinePlan | null) {
  await update($, plan, () => value)
}

export async function setNote($: EngineInterface, value: TimelineNote | null) {
  await update($, note, () => value)
}

export async function setCutOff($: EngineInterface, value: TimelineCutOff | null) {
  await update($, cutOff, () => value)
}

export async function setShells($: EngineInterface, value: string[]) {
  await update($, shells, was => (JSON.stringify(was) === JSON.stringify(value) ? was : value))
}

export async function setCompactedAt($: EngineInterface, at: number) {
  await update($, compactedAt, () => at)
}
