// What the tab body holds at a given size: each part with the rows it takes,
// each picture with its key, its state and the job that would make it, and
// which pictures are near enough the view to be drawn. No `$`.
import type { ViewPicture } from '../../types'
import { layoutGraph } from './arrange'
import type { Direction, Graph } from './graph'
import type { Ink } from './math'
import type { Cells } from './model'
import { ROWS_PER_EM, ROWS_PER_PT, fitCells, naturalCells, resolveFrom } from './model'
import type { Doc, PicturePart } from './parts'
import { estimateRows, formulaEm, hashOf } from './parts'
import type { Frame, Scene } from './scene'
import { inkFrame, wholeFrame } from './scene'
import { chartScene } from './chart'
import { cutText } from './text'
import type { Job } from './typeset'

export type Room = {
  /** Cells a picture may take: the body's width, the view's height. */
  cols: number
  rows: number
  /** A cell's height over its width, and its height in pixels. */
  aspect: number
  cellHeight: number
  ink: Ink
  /** How small a formula, a diagram or a chart may come out for its height's sake, as a share of its natural size: past that it stands taller than `rows`. */
  smallest?: number
  /** The folder relative pictures are found from, and the home folder for `~`. */
  base: string
  home: string
  /** The session's folder: what the list of files that stay closed calls the project. */
  root: string
}

export type PictureState = 'source' | 'pending' | 'ready' | 'failed'

export type Item =
  | { kind: 'text'; text: string; rows: number }
  | {
      kind: 'picture'
      part: PicturePart
      key: string
      state: PictureState
      cells: Cells
      rows: number
      /** Why it shows as source: refused, held by a limit, failed, or asked for. */
      why?: string
      tool?: string
      file?: string
      job?: Job
    }

/** Pixels per inch for dvipng: one em of a 12pt formula as tall as it is to stand. */
export const mathDpi = (cellHeight: number) => Math.max(120, Math.min(600, Math.round((cellHeight * ROWS_PER_EM * 72.27) / 12)))

/** `scale`: how much smaller than natural it stands. */
const fitIn = (natural: Cells, room: Room) => fitCells(natural, { cols: room.cols, rows: Math.max(room.rows, Math.ceil(natural.rows * (room.smallest ?? 0))) })

export type Placed = { cells: Cells; frame: Frame; ppi: number; scale: number }

/**
 * A diagram or chart as it stands in the room: the cells it takes, and the
 * frame and resolution that give it exactly their pixels, so the terminal
 * draws it as it was made. 9pt text comes out about as tall as a row; made
 * smaller to fit, it goes by steps, so that a window being dragged asks for
 * few pictures. Bare ink is cut close, to stand in line with the text.
 */
export function placeScene(scene: Scene, room: Room): Placed {
  const shown = room.ink === 'any' ? wholeFrame(scene) : inkFrame(scene)
  const wide = shown.width * ROWS_PER_PT * room.aspect
  const tall = shown.height * ROWS_PER_PT
  const most = { cols: Math.max(1, Math.min(255, room.cols)), rows: Math.max(1, Math.min(255, room.rows)) }
  const byRows = Math.max(most.rows / tall, Math.min(room.smallest ?? 0, 255 / tall))
  const fits = Math.min(most.cols / wide, byRows)
  const scale = fits >= 1 ? 1 : fits > 0.04 ? Math.floor(fits * 25) / 25 : fits
  const cols = Math.max(1, Math.min(most.cols, Math.ceil(wide * scale - 0.01)))
  const rows = Math.max(1, Math.min(255, Math.ceil(tall * scale - 0.01)))
  const width = cols / (scale * ROWS_PER_PT * room.aspect)
  const height = rows / (scale * ROWS_PER_PT)
  // What the last row has to spare is shared above and below.
  return { cells: { cols, rows }, frame: { x: shown.x, y: shown.y - (height - shown.height) / 2, width, height }, ppi: ROWS_PER_PT * scale * room.cellHeight * 72, scale }
}

/** Where a picture in a text is, resolved against the folder the text stands in. */
export const picturePath = (part: PicturePart, room: Room) => resolveFrom(part.path ?? '', room.base, room.home)

/**
 * The key a picture is kept under: its source, the look and the resolution it
 * is made at; for a file, also its time and size (`stamp`), so a file made
 * again is a new picture.
 */
export function pictureKey(part: PicturePart, room: Room, stamp = '0'): string {
  if (part.type === 'math') return `m-${part.id}-${room.ink}-${mathDpi(room.cellHeight)}`
  // `s3`: the third look of diagrams and charts. One kept from before it is made again.
  if (part.type === 'image') return `i-${hashOf(picturePath(part, room))}-${stamp}`
  const scene = sceneFor(part, room)
  if (!scene) return `s3-${part.id}-${room.ink}`
  // Its pixels and its resolution say which part of the scene it shows.
  const { cells, ppi } = placeScene(scene, room)
  return `s3-${part.id}-${room.ink}-${Math.round((cells.cols * room.cellHeight) / room.aspect)}x${Math.round(cells.rows * room.cellHeight)}-${Math.round(ppi)}${scene === part.scene ? '' : `-w${Math.round(scene.width)}`}`
}

/**
 * A picture's scene for the room. A chart wider than the pane is laid out
 * again at the pane's width, in steps of 20 points, rather than shrunk: its
 * labels stay as tall as a row.
 */
export function sceneFor(part: PicturePart, room: Room): Scene | undefined {
  if (part.scene && part.graph) return turnedOr(part.scene, part.graph, part.id, room)
  if (!part.scene || !part.chart) return part.scene
  const natural = naturalCells(part.scene.width, part.scene.height, 1 / ROWS_PER_PT, room.aspect)
  if (natural.cols <= room.cols) return part.scene
  const width = Math.max(200, Math.floor(room.cols / (ROWS_PER_PT * room.aspect) / 20) * 20)
  if (width >= part.scene.width) return part.scene
  const key = `${part.id}-${width}`
  const had = laid.get(key)
  if (had) return had
  return keep(key, chartScene(part.chart, width))
}

const ACROSS: Record<Direction, Direction> = { TB: 'LR', LR: 'TB', BT: 'RL', RL: 'BT' }

/** A diagram as it was asked for, or laid out the other way where it would come out far too small and the other way clearly larger. */
function turnedOr(scene: Scene, graph: Graph, id: string, room: Room): Scene {
  const { scale } = placeScene(scene, room)
  if (scale >= 0.7) return scene
  const key = `${id}-turned`
  let other = laid.get(key)
  if (!other) {
    const made = layoutGraph({ ...graph, dir: ACROSS[graph.dir] })
    other = keep(key, 'why' in made ? scene : made)
  }
  return placeScene(other, room).scale >= scale * 1.3 ? other : scene
}

// Charts and diagrams laid out for a room lately: a drawing lays out none twice.
const laid = new Map<string, Scene>()

function keep(key: string, scene: Scene): Scene {
  laid.set(key, scene)
  if (laid.size > 64) laid.delete(laid.keys().next().value as string)
  return scene
}

/** What the source of a picture shows, at most: a source of 200,000 characters is shown in part, said. */
export const SOURCE_SHOWN = { chars: 3000, lines: 40 }

/** A picture's source as shown, and how many characters of it are left out. */
export function shownSource(source: string): { text: string; more: number } {
  let text = source.length > SOURCE_SHOWN.chars ? cutText(source, SOURCE_SHOWN.chars - 1).replace(/…$/, '') : source
  const lines = text.split('\n')
  if (lines.length > SOURCE_SHOWN.lines) text = lines.slice(0, SOURCE_SHOWN.lines).join('\n')
  return { text, more: source.length - text.length }
}

function jobFor(part: PicturePart, key: string, room: Room): Job | undefined {
  if (part.type === 'math' && part.formulas?.length) return { key, kind: 'math', formulas: part.formulas, ink: room.ink, dpi: mathDpi(room.cellHeight) }
  const scene = sceneFor(part, room)
  if (scene) {
    const { frame, ppi } = placeScene(scene, room)
    return { key, kind: 'scene', scene, ink: room.ink, frame, ppi }
  }
  if (part.type === 'image' && part.path) return { key, kind: 'image', path: picturePath(part, room), root: room.root }
  return undefined
}

/** A picture's natural cells once made, from its pixels. */
export function madeCells(part: PicturePart, picture: ViewPicture, room: Room): Cells {
  const w = picture.width ?? 1
  const h = picture.height ?? 1
  if (part.type === 'math') return fitIn(naturalCells(w, h, (mathDpi(room.cellHeight) * 12) / 72.27 / ROWS_PER_EM, room.aspect), room)
  const scene = sceneFor(part, room)
  if (scene) return placeScene(scene, room).cells
  return fitCells(naturalCells(w, h, room.cellHeight, room.aspect), room)
}

/**
 * The cells a picture takes before it is made, so its rows are kept free: a
 * picture of a file at the size its header gave, once that is read.
 */
export function expectedCells(part: PicturePart, room: Room, picture?: ViewPicture): Cells {
  const scene = sceneFor(part, room)
  if (scene) return placeScene(scene, room).cells
  if (part.type === 'math') {
    const rows = Math.max(1, Math.round(formulaEm(part) * ROWS_PER_EM))
    return fitIn({ rows, cols: Math.min(room.cols, Math.max(8, part.source.length)) }, room)
  }
  if (picture?.width && picture.height) return fitCells(naturalCells(picture.width, picture.height, room.cellHeight, room.aspect), room)
  return fitCells({ rows: Math.min(12, room.rows), cols: room.cols }, room)
}

export type Options = {
  hasPictures: boolean
  allSources: boolean
  /** Pictures pressed: each shows the other way from the rest, source or picture. */
  sources: ReadonlySet<string>
  isInFlight: (key: string) => boolean
  /** Each picture file's time and size, by its resolved path, as last seen. */
  stamps?: ReadonlyMap<string, string>
}

/** The rows the line under a diagram takes, wrapped at the body's width: what it leaves out is never cut. */
export const skippedRows = (part: PicturePart, cols: number) => (part.skipped ? Math.max(1, Math.ceil([...part.skipped].length / Math.max(1, cols))) : 0)

/** The body's items, and the jobs for the pictures nobody has made or is making. */
export function layoutDoc(doc: Doc, pictures: Readonly<Record<string, ViewPicture>>, room: Room, options: Options): { items: Item[]; jobs: Job[] } {
  const items: Item[] = []
  const jobs: Job[] = []
  for (const part of doc.parts) {
    if (part.kind === 'text') {
      items.push({ kind: 'text', text: part.text, rows: estimateRows(part.text, room.cols) })
      continue
    }
    const key = pictureKey(part, room, part.type === 'image' ? options.stamps?.get(picturePath(part, room)) : undefined)
    const shown = shownSource(part.source)
    const sourceRows = shown.text.split('\n').length + (shown.more ? 2 : 1)
    const asSource = (why?: string, tool?: string, state: PictureState = 'source'): Item => ({ kind: 'picture', part, key, state, cells: { cols: room.cols, rows: sourceRows }, rows: sourceRows + 1, why, tool })
    if (part.why) {
      items.push(asSource(part.why, part.tool))
      continue
    }
    if (part.isHeld) {
      items.push(asSource('held'))
      continue
    }
    if (!options.hasPictures) {
      items.push(asSource())
      continue
    }
    const picture = pictures[key]
    if (picture?.state === 'failed') {
      items.push(asSource(picture.why, picture.tool, 'failed'))
      continue
    }
    if (options.allSources !== options.sources.has(part.id)) {
      items.push(asSource('asked'))
      continue
    }
    const job = jobFor(part, key, room)
    if (picture?.state === 'ready' && picture.file) {
      const cells = madeCells(part, picture, room)
      // Its job stays with it: a file removed since is made again. What a diagram leaves out takes a row under it.
      items.push({ kind: 'picture', part, key, state: 'ready', cells, rows: cells.rows + skippedRows(part, room.cols), file: picture.file, job })
      continue
    }
    const cells = expectedCells(part, room, picture)
    if (job && (!picture || !options.isInFlight(key))) jobs.push(job)
    items.push({ kind: 'picture', part, key, state: 'pending', cells, rows: cells.rows + skippedRows(part, room.cols), job })
  }
  return { items, jobs }
}

/** The pixels wide a PDF page is made at: the body's width, in steps of 200 so a small resize makes nothing new. */
export const pageWidth = (cols: number, cellHeight: number, aspect: number) => Math.max(600, Math.min(2000, Math.ceil((cols * (cellHeight / aspect)) / 200) * 200))

/** A PDF page as one picture: its cells come from the page's own shape, so nothing jumps when it arrives. */
export function pageItem(
  file: { path: string; mtimeMs: number; page: number; pageWidth?: number; pageHeight?: number },
  pictures: Readonly<Record<string, ViewPicture>>,
  room: Room,
  isInFlight: (key: string) => boolean,
): { item: Item; jobs: Job[] } {
  const width = pageWidth(room.cols, room.cellHeight, room.aspect)
  const key = `p-${hashOf(file.path)}-${Math.round(file.mtimeMs)}-${file.page}-${width}`
  const part: PicturePart = { kind: 'picture', id: key, type: 'image', lang: 'image', source: file.path, alt: `page ${file.page} of the PDF` }
  const picture = pictures[key]
  const shape = picture?.state === 'ready' && picture.width && picture.height ? picture.height / picture.width : (file.pageHeight ?? 792) / (file.pageWidth ?? 612)
  const natural: Cells = { cols: room.cols, rows: Math.max(1, Math.round((room.cols * shape) / room.aspect)) }
  const cells = fitCells(natural, room)
  if (picture?.state === 'failed') return { item: { kind: 'picture', part, key, state: 'failed', cells: { cols: room.cols, rows: 2 }, rows: 3, why: picture.why, tool: picture.tool }, jobs: [] }
  const job: Job = { key, kind: 'pdf', path: file.path, page: file.page, width }
  if (picture?.state === 'ready' && picture.file) return { item: { kind: 'picture', part, key, state: 'ready', cells, rows: cells.rows, file: picture.file, job }, jobs: [] }
  return { item: { kind: 'picture', part, key, state: 'pending', cells, rows: cells.rows, job }, jobs: !picture || !isInFlight(key) ? [job] : [] }
}

/**
 * Which ready pictures to draw: those in view first, then the nearest, until
 * the bytes run out (a tree's pictures share 2 MiB). `offset` and `rows`
 * are the scroll window. Each with how far it is from the view, 0 in it.
 */
export function placed(items: readonly Item[], offset: number, rows: number): { key: string; distance: number }[] {
  let at = 0
  const out: { key: string; distance: number }[] = []
  for (const item of items) {
    const top = at
    // Each part is followed by a blank row.
    at += item.rows + 1
    if (item.kind !== 'picture' || item.state !== 'ready') continue
    const bottom = at
    const isInView = bottom > offset && top < offset + rows
    const distance = isInView ? 0 : top >= offset + rows ? top - (offset + rows) : offset - bottom
    out.push({ key: item.key, distance })
  }
  return out.sort((a, b) => a.distance - b.distance)
}

/** The ready pictures' keys, those in view first, then the nearest. */
export const nearestFirst = (items: readonly Item[], offset: number, rows: number) => placed(items, offset, rows).map(p => p.key)
