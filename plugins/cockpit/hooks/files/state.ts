// What the Files tab keeps in $.state, and the one place it is read and
// written. The engine follows `$.state` through an atom only in the file that
// made it, so every other file of the tab comes here, through these functions.
import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { FilesActivity, FilesFolds, FilesListing, FilesLoad, FilesNote, FilesPreview, FilesRoot, FilesStatus, FilesView } from '../../types'

const root = atom({ plugin: 'cockpit', key: 'filesRoot' } as const, null)
const status = atom({ plugin: 'cockpit', key: 'filesStatus' } as const, null)
const listings = atom({ plugin: 'cockpit', key: 'filesListings' } as const, {})
const folds = atom({ plugin: 'cockpit', key: 'filesFolds' } as const, { hand: {}, auto: [] })
const activity = atom({ plugin: 'cockpit', key: 'filesActivity' } as const, [])
const view = atom({ plugin: 'cockpit', key: 'filesView' } as const, { isTouchedOnly: false })
const preview = atom({ plugin: 'cockpit', key: 'filesPreview' } as const, null)
const note = atom({ plugin: 'cockpit', key: 'filesNote' } as const, null)
const load = atom({ plugin: 'cockpit', key: 'filesLoad' } as const, { isStatus: false, folders: [] })
const now = atom({ plugin: 'cockpit', key: 'filesNow' } as const, 0)

export type FilesState = {
  root: FilesRoot | null
  status: FilesStatus | null
  listings: Record<string, FilesListing>
  folds: FilesFolds
  activity: FilesActivity[]
  view: FilesView
  preview: FilesPreview | null
  note: FilesNote | null
  load: FilesLoad
}

/** Everything the tab draws from: read while drawing, so each write draws it again. */
export async function readFiles($: EngineInterface): Promise<FilesState> {
  const [r, s, l, f, a, v, p, n, d] = await Promise.all([
    read($, root),
    read($, status),
    read($, listings),
    read($, folds),
    read($, activity),
    read($, view),
    read($, preview),
    read($, note),
    read($, load),
  ])
  // The minute's tick, read so that ages are drawn again while nothing else changes.
  await read($, now)
  return { root: r, status: s, listings: l, folds: f, activity: a, view: v, preview: p, note: n, load: d }
}

export async function readRoot($: EngineInterface): Promise<FilesRoot | null> {
  return read($, root)
}

export async function readStatus($: EngineInterface): Promise<FilesStatus | null> {
  return read($, status)
}

export async function readListings($: EngineInterface): Promise<Record<string, FilesListing>> {
  return read($, listings)
}

export async function readFolds($: EngineInterface): Promise<FilesFolds> {
  return read($, folds)
}

export async function readActivity($: EngineInterface): Promise<FilesActivity[]> {
  return read($, activity)
}

export async function readView($: EngineInterface): Promise<FilesView> {
  return read($, view)
}

export async function readPreview($: EngineInterface): Promise<FilesPreview | null> {
  return read($, preview)
}

export async function setRoot($: EngineInterface, value: FilesRoot | null) {
  await update($, root, () => value)
}

export async function setStatus($: EngineInterface, value: FilesStatus | null) {
  await update($, status, () => value)
}

export async function changeListings($: EngineInterface, fn: (l: Record<string, FilesListing>) => Record<string, FilesListing>) {
  await update($, listings, fn)
}

export async function changeFolds($: EngineInterface, fn: (f: FilesFolds) => FilesFolds) {
  await update($, folds, fn)
}

export async function changeActivity($: EngineInterface, fn: (a: FilesActivity[]) => FilesActivity[]) {
  await update($, activity, fn)
}

export async function changeView($: EngineInterface, fn: (v: FilesView) => FilesView) {
  await update($, view, fn)
}

export async function changePreview($: EngineInterface, fn: (p: FilesPreview | null) => FilesPreview | null) {
  await update($, preview, fn)
}

export async function setNote($: EngineInterface, value: FilesNote | null) {
  await update($, note, () => value)
}

export async function changeLoad($: EngineInterface, fn: (l: FilesLoad) => FilesLoad) {
  await update($, load, fn)
}

export async function setNow($: EngineInterface, value: number) {
  await update($, now, () => value)
}

/** The session's permission rules, as the engine publishes them; undefined where it does not. */
export async function readRules($: EngineInterface) {
  const { value } = await $.state.get({ plugin: 'engine', key: 'rules' })
  return value
}

/** The size of a cell in pixels, to draw a picture in proportion; undefined where none was said. */
export async function readCellPixels($: EngineInterface) {
  const { value } = await $.state.get({ plugin: 'engine', key: 'cellPixels' })
  return value
}
