// Typesetting: formulas through latex and dvipng, diagrams, charts and other
// pictures through typst, PDF pages through pdftoppm. Each result is a PNG in
// the mod's own folder, kept by its source's hash so nothing is made twice.
//
// It all runs after the hook that asked has returned: the text shows at once,
// and each picture takes its place when it is ready, through `$.state`.
//
// What is typeset was written by a model that may have read a hostile page.
// So each run happens in an empty folder of its own, with a time limit:
// latex without shell escape, writing only in that folder, and only formulas
// whose every command is on math.ts's list, each measured in TeX before
// dvipng draws it; dvipng without ghostscript; typst rooted in that folder,
// with no packages, handed only source this mod wrote and pictures whose
// size was read first; pdftoppm on one page at a time, at a bounded size.
// Every picture drawn is a copy in the mod's own folder, checked as it is.
import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { ViewPicture } from '../../types'
import { plain } from '../model'
import { afterDrawing } from '../shared/after'
import { ask, stateHome, whyThrown } from '../shared/engine'
import { CONVERT_TYP, TEX_ENV, chmodArgv, dvipngArgv, latexArgv, mkdirArgv, pdfinfoArgv, pdfinfoPageArgv, pdftoppmArgv, typstArgv, versionArgv, workDirArgv } from './argv'
import type { Formula, Ink } from './math'
import { finalMath, texDocument, texError, texPages } from './math'
import type { CacheEntry, FileKind, ImageFormat } from './model'
import { baseName, frameWhy, fromBase64, imageSize, isWholePng, pagePixels, parsePageSize, pngSize, pruneList, secretWhy, sniff, tooManyPixels } from './model'
import type { Scene } from './scene'
import type { Frame } from './scene'
import { checkTypst, toTypst } from './scene'
import { svgWhy } from './svg'

const pictures = atom({ plugin: 'cockpit', key: 'viewPictures' } as const, {})

/** Every picture made or being made, by its key. Read while drawing. */
export async function readPictures($: EngineInterface): Promise<Record<string, ViewPicture>> {
  return read($, pictures)
}

export type Job =
  | { key: string; kind: 'math'; formulas: Formula[]; ink: Ink; dpi: number }
  | { key: string; kind: 'scene'; scene: Scene; ink: Ink; frame: Frame; ppi: number }
  | { key: string; kind: 'image'; path: string; root: string }
  | { key: string; kind: 'pdf'; path: string; page: number; width: number }

/** Limits on what a run may make. */
export const RUN = {
  /** Formulas in one latex run. */
  batch: 16,
  /** Pixels a side of any picture made. */
  maxPixels: 3000,
  /** The bytes of one picture: larger ones are made again, smaller, so each can be drawn on its own (a drawing holds 2 MiB). */
  maxPngBytes: 1_500_000,
  /** The most one read of a file brings in: the engine refuses more. */
  maxReadBytes: 4 * 1024 * 1024,
  /** Kept pictures: removed after a month, and the oldest once there are more than this many bytes. */
  maxAgeMs: 30 * 24 * 3600_000,
  maxBytes: 100 * 1024 * 1024,
}

// What runs now, and what waits: work started over at a reload.
const live = {
  inFlight: new Set<string>(),
  queue: [] as Job[],
  running: 0,
  tools: new Map<string, { isThere: Promise<boolean>; at: number }>(),
  folders: undefined as Promise<Folders | { why: string }> | undefined,
  bytes: new Map<string, string>(),
  byteCount: 0,
}

/** Whether a picture is being made in this load of the mod. */
export const isInFlight = (key: string) => live.inFlight.has(key)

type Folders = { root: string; pictures: string; work: string }

/**
 * The mod's folders under the state folder. With none known (`''`: no home
 * folder, or one that can't be used) there is nowhere of the mod's own to
 * keep a picture: nothing is written, and each picture says so where it
 * would have been.
 */
export function foldersUnder(stateHome: string): Folders | { why: string } {
  if (!stateHome.startsWith('/')) return { why: 'no home folder is known, so no picture can be kept or drawn' }
  const root = `${stateHome}/cockpit/view`
  return { root, pictures: `${root}/pictures`, work: `${root}/work` }
}

/**
 * The mod's own folder for pictures, `…/cockpit/view`, made 0700 when
 * the first picture needs it, once per load: a session that draws none makes
 * nothing. Old pictures are cleared out then, in the background.
 */
export async function viewFolders($: EngineInterface): Promise<Folders | { why: string }> {
  live.folders ??= (async () => {
    const folders = foldersUnder(await stateHome($))
    if ('why' in folders) return folders
    const { root } = folders
    const made = await ask($, '/', mkdirArgv(root, folders.pictures, folders.work))
    if (!made.isOk) return { why: `no folder for pictures: ${made.why}` }
    // A folder made before, under another mode, is closed again; one that can't be is not used.
    const closed = await ask($, '/', chmodArgv(root, folders.pictures, folders.work))
    if (!closed.isOk) return { why: `the folder for pictures couldn't be closed to others: ${closed.why}` }
    void tidy($, folders).catch(() => undefined)
    return folders
  })()
  const got = await live.folders.catch((error: unknown) => ({ why: `no folder for pictures: ${whyThrown(error) || 'no reason given'}` }))
  if ('why' in got) live.folders = undefined
  return got
}

/**
 * Whether a program is installed: asked once per load, and again after 30
 * seconds while it is missing, since it may be installed meanwhile.
 */
export async function hasTool($: EngineInterface, name: string): Promise<boolean> {
  const now = await $.clock.now()
  const had = live.tools.get(name)
  if (had && (await had.isThere || now - had.at < 30_000)) return had.isThere
  const isThere = ask($, '/', versionArgv(name), 10_000).then(a => a.isOk)
  live.tools.set(name, { isThere, at: now })
  return isThere
}

/** What to install for a missing program, named on screen beside the source. */
export const TOOLS: Record<string, string> = {
  latex: 'latex (TeX Live or MacTeX)',
  dvipng: 'dvipng (TeX Live)',
  typst: 'typst',
  pdftoppm: 'pdftoppm (poppler)',
  pdfinfo: 'pdfinfo (poppler)',
}

// Work is started from the drawing that needs it, so its first write can land
// while that drawing still runs, when writes are refused: it tries again.
async function write($: EngineInterface, key: string, fn: (p: ViewPicture | undefined) => ViewPicture) {
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      await update($, pictures, all => {
        const next = { ...all, [key]: fn(all[key]) }
        // At most 400 kept; the oldest go first.
        const keys = Object.keys(next)
        if (keys.length <= 400) return next
        for (const k of keys.sort((a, b) => (next[a]?.at ?? 0) - (next[b]?.at ?? 0)).slice(0, keys.length - 400)) delete next[k]
        return next
      })
      return
    } catch {
      await $.clock.sleep(50).catch(() => undefined)
    }
  }
}

/**
 * Starts making the pictures not yet made or being made, without waiting:
 * each one's state lands in `$.state` as it is done. Two runs at a time.
 */
export function kick($: EngineInterface, jobs: readonly Job[]) {
  const fresh = jobs.filter(j => !live.inFlight.has(j.key))
  if (!fresh.length) return
  for (const j of fresh) live.inFlight.add(j.key)
  live.queue.push(...fresh)
  // Asked by the drawing that needs them.
  afterDrawing($, () => pump($))
}

async function pump($: EngineInterface) {
  while (live.running < 2 && live.queue.length) {
    const first = live.queue.shift() as Job
    // Formulas of one look and size go through one latex run together.
    const batch =
      first.kind === 'math'
        ? [first, ...takeWhere(live.queue, j => j.kind === 'math' && j.ink === first.ink && j.dpi === first.dpi, RUN.batch - 1)]
        : [first]
    live.running++
    void runBatch($, batch).finally(() => {
      live.running--
      for (const j of batch) live.inFlight.delete(j.key)
      void pump($)
    })
  }
}

function takeWhere<T>(list: T[], fn: (t: T) => boolean, max: number): T[] {
  const out: T[] = []
  for (let i = 0; i < list.length && out.length < max; ) {
    if (fn(list[i] as T)) out.push(...list.splice(i, 1))
    else i++
  }
  return out
}

async function runBatch($: EngineInterface, batch: Job[]) {
  const now = await $.clock.now().catch(() => 0)
  for (const j of batch) await write($, j.key, p => ({ ...p, state: 'working', at: now }))
  try {
    const folders = await viewFolders($)
    if ('why' in folders) {
      for (const j of batch) await fail($, j.key, folders.why)
      return
    }
    // Made before, by this session or another: taken from the folder as it is.
    // A picture of a file is kept under the file's time and size, so a file changed since is made again.
    const waiting: Job[] = []
    for (const j of batch) {
      const kept = `${folders.pictures}/${j.key}.png`
      const size = await pngOf($, kept)
      if (size && size.width <= RUN.maxPixels && size.height <= RUN.maxPixels && size.bytes <= RUN.maxPngBytes) await ready($, j.key, kept, size, now)
      else waiting.push(j)
    }
    if (!waiting.length) return
    const first = waiting[0] as Job
    if (first.kind === 'math') await runMath($, folders, waiting as Extract<Job, { kind: 'math' }>[], now)
    else if (first.kind === 'scene') await runScene($, folders, first, now)
    else if (first.kind === 'image') await runImage($, folders, first, now)
    else await runPdf($, folders, first, now)
  } catch (error) {
    for (const j of batch) await fail($, j.key, error instanceof Error ? error.message : String(error))
  }
}

async function ready($: EngineInterface, key: string, file: string, size: { width: number; height: number }, at: number) {
  await write($, key, () => ({ state: 'ready', file, width: size.width, height: size.height, at }))
}

// Being made, at a size already known: its rows are kept as they will be.
async function sized($: EngineInterface, key: string, size: { width: number; height: number }) {
  await write($, key, p => ({ ...(p ?? { at: 0 }), state: 'working', width: size.width, height: size.height }))
}

async function fail($: EngineInterface, key: string, why: string, tool?: string) {
  const at = await $.clock.now().catch(() => 0)
  await write($, key, () => ({ state: 'failed', why: why.slice(0, 200), ...(tool ? { tool } : {}), at }))
}

/**
 * A PNG's size from its header and its bytes, or undefined when it isn't
 * there or isn't a whole PNG: the whole file is read, since one cut short is
 * never drawn and would otherwise be taken as made, again and again. One of
 * more bytes than a picture may have is not read in: its header gives its
 * size, so it can be made again smaller.
 */
async function pngOf($: EngineInterface, path: string): Promise<{ width: number; height: number; bytes: number } | undefined> {
  try {
    const stat = await $.fs.stat(path)
    if (stat.kind !== 'file') return undefined
    if (stat.size > RUN.maxPngBytes) {
      const head = (await $.fs.read(path, { as: 'bytes', length: 64 })) as { base64: string }
      const size = pngSize(fromBase64(head.base64))
      return size ? { ...size, bytes: stat.size } : undefined
    }
    const { base64 } = (await $.fs.read(path, { as: 'bytes' })) as { base64: string }
    const size = isWholePng(base64) ? pngSize(fromBase64(base64.slice(0, 44))) : undefined
    return size ? { ...size, bytes: Math.floor((base64.length * 3) / 4) } : undefined
  } catch {
    return undefined
  }
}

// An empty folder for one run, removed with all it holds once the run is over.
async function withWork<T>($: EngineInterface, folders: Folders, fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = `${folders.work}/${crypto.randomUUID()}`
  const made = await ask($, folders.work, workDirArgv(dir))
  if (!made.isOk) throw new Error(`no work folder: ${made.why}`)
  try {
    return await fn(dir)
  } finally {
    await removeFolder($, dir)
  }
}

async function removeFolder($: EngineInterface, dir: string) {
  const entries = await $.fs.list(dir).catch(() => [])
  for (const e of entries) {
    if (e.kind === 'dir') await removeFolder($, `${dir}/${e.name}`)
    else await $.fs.remove(`${dir}/${e.name}`).catch(() => undefined)
  }
  await $.fs.remove(dir).catch(() => undefined)
}

type Kept = { file: string; size: { width: number; height: number } } | { why: string; bytes?: number }

// A picture made in a work folder, checked and moved into the mod's own; one of too many bytes says how many, to be made smaller.
async function keep($: EngineInterface, from: string, folders: Folders, key: string, tool: string): Promise<Kept> {
  const size = await pngOf($, from)
  if (!size) return { why: `${tool} made no picture` }
  if (size.width > RUN.maxPixels || size.height > RUN.maxPixels) return { why: `too large to draw (${size.width}×${size.height} pixels)` }
  if (size.bytes > RUN.maxPngBytes) return { why: `too large to draw (${(size.bytes / 1024 / 1024).toFixed(1)} MB)`, bytes: size.bytes }
  const file = `${folders.pictures}/${key}.png`
  await $.fs.rename(from, file)
  return { file, size: { width: size.width, height: size.height } }
}

// How much smaller, on a side, to make a picture of `bytes` so that it fits, with room to spare.
const shrinkFor = (bytes: number) => Math.sqrt(RUN.maxPngBytes / bytes) * 0.85

// ── formulas ─────────────────────────────────────────────────────────────────

async function runMath($: EngineInterface, folders: Folders, all: Extract<Job, { kind: 'math' }>[], now: number) {
  // The text sent is checked as sent: a formula its cleaning changed into something refused stays as source.
  const jobs: Extract<Job, { kind: 'math' }>[] = []
  for (const j of all) {
    const final = j.formulas[0] ? finalMath(j.formulas[0]) : { isOk: false as const, why: 'no formula' }
    if (final.isOk) jobs.push(j)
    else await fail($, j.key, `not typeset: ${final.why}`)
  }
  if (!jobs.length) return
  for (const tool of ['latex', 'dvipng']) {
    if (!(await hasTool($, tool))) {
      for (const j of jobs) await fail($, j.key, `${tool} isn't installed`, TOOLS[tool])
      return
    }
  }
  const first = jobs[0] as Extract<Job, { kind: 'math' }>
  const outcome = await withWork($, folders, async dir => {
    await $.fs.write(`${dir}/f.tex`, texDocument(jobs.flatMap(j => j.formulas.slice(0, 1)), first.ink, first.dpi))
    // An empty standard input, closed: a formula that got latex to ask something would wait on an open one.
    const tex = await $.process.run(latexArgv(), { cwd: dir, env: { ...TEX_ENV }, stdin: '', timeoutMs: 20_000 }).catch((e: unknown) => ({ exitCode: -1, stdout: '', stderr: e instanceof Error ? e.message : String(e) }))
    if (tex.exitCode !== 0) return { why: `latex: ${texError(tex.stdout) || tex.stderr.split('\n')[0] || `exited with ${tex.exitCode}`}` }
    // One page for each formula, or the pictures would land under another formula's name.
    const pages = texPages(tex.stdout)
    if (pages !== jobs.length) return { why: `latex made ${pages ?? 'no'} page${pages === 1 ? '' : 's'} for ${jobs.length} formula${jobs.length === 1 ? '' : 's'}` }
    const png = await ask($, dir, dvipngArgv(first.dpi), 20_000)
    if (!png.isOk) return { why: `dvipng: ${png.why}` }
    const kept: Kept[] = []
    for (let k = 0; k < jobs.length; k++) kept.push(await keep($, `${dir}/p${k + 1}.png`, folders, (jobs[k] as Job).key, 'dvipng'))
    return { kept }
  })
  if ('why' in outcome) {
    // One bad formula stops the run: each is tried alone, to say which.
    if (jobs.length > 1) {
      for (const j of jobs) await runMath($, folders, [j], now)
      return
    }
    await fail($, first.key, outcome.why ?? 'latex made no picture')
    return
  }
  for (let k = 0; k < jobs.length; k++) {
    const r = outcome.kept[k]
    const key = (jobs[k] as Job).key
    if (!r || 'why' in r) await fail($, key, r?.why ?? 'no picture')
    else await ready($, key, r.file, r.size, now)
  }
}

// ── diagrams, charts and pictures, through typst ─────────────────────────────

async function typst($: EngineInterface, dir: string, source: string, ppi: number, inputs: string[] = [], hasWords = false) {
  await $.fs.write(`${dir}/d.typ`, source)
  return ask($, dir, typstArgv(dir, ppi, inputs, hasWords), 30_000)
}

async function runScene($: EngineInterface, folders: Folders, job: Extract<Job, { kind: 'scene' }>, now: number) {
  if (!(await hasTool($, 'typst'))) return fail($, job.key, "typst isn't installed", TOOLS.typst)
  const source = toTypst(job.scene, job.ink, job.frame)
  // Built from a model's labels: checked in the form typst gets it.
  const check = checkTypst(source)
  if (!check.isOk) return fail($, job.key, `not drawn: ${check.why}`)
  // As large as the cells ask, but never past the pixel limit, nor the bytes one picture may have.
  let ppi = Math.min(job.ppi, Math.floor((RUN.maxPixels * 72) / Math.max(job.frame.width, job.frame.height)))
  for (let attempt = 0; attempt < 3; attempt++) {
    const r = await withWork($, folders, async dir => {
      const made = await typst($, dir, source, ppi, [], true)
      return made.isOk ? keep($, `${dir}/d.png`, folders, job.key, 'typst') : ({ why: `typst: ${made.why}` } as Kept)
    })
    if ('file' in r) return ready($, job.key, r.file, r.size, now)
    if (!r.bytes) return fail($, job.key, r.why)
    ppi = Math.max(24, Math.floor(ppi * shrinkFor(r.bytes)))
  }
  return fail($, job.key, 'too many bytes to draw, even made smaller')
}

export type Found = { kind: FileKind; size: number; mtimeMs: number; real: string }

/**
 * A file's kind by its first bytes, or why it can't be read: what `/view` and
 * pictures in Markdown both ask. Where a path lands is judged as well as how
 * it is spelled, and one whose landing place can't be known isn't opened:
 * what is read afterwards is read from where it landed. `root` is the
 * session's folder, for the list of files that stay closed.
 */
export async function fileKind($: EngineInterface, path: string, root: string): Promise<Found | { why: string }> {
  const secret = secretWhy(path, root)
  if (secret) return { why: secret }
  const name = plain(baseName(path), 80)
  const stat = await $.fs.stat(path, { resolve: true }).catch(() => undefined)
  if (!stat) return { why: `no file at ${plain(path, 200)}` }
  if (!stat.realPath) return { why: `where ${name} leads can't be known, so it isn't opened` }
  // A link with an innocent name can lead to a key: where it lands is judged too.
  const landed = secretWhy(stat.realPath, root)
  if (landed) return { why: landed }
  if (stat.kind === 'dir') return { why: `${name} is a folder` }
  if (stat.kind !== 'file') return { why: `${name} is not a regular file` }
  try {
    const head = fromBase64(((await $.fs.read(stat.realPath, { as: 'bytes', length: 1024 })) as { base64: string }).base64)
    let kind = sniff(head, baseName(path))
    // A Markdown file is one by its name: the link's own, and where it lands.
    if (kind.kind === 'markdown' && sniff(head, baseName(stat.realPath)).kind !== 'markdown') kind = { kind: 'other', what: 'a text file' }
    return { kind, size: stat.size, mtimeMs: stat.mtimeMs, real: stat.realPath }
  } catch (error) {
    return { why: `couldn't read ${name}: ${plain(error instanceof Error ? error.message : String(error), 120)}` }
  }
}

async function runImage($: EngineInterface, folders: Folders, job: Extract<Job, { kind: 'image' }>, now: number) {
  const found = await fileKind($, job.path, job.root)
  if ('why' in found) return fail($, job.key, found.why)
  if (found.kind.kind !== 'image') return fail($, job.key, `not a picture: ${found.kind.kind === 'other' ? found.kind.what : `a ${found.kind.kind === 'pdf' ? 'PDF' : 'Markdown file'}`}`)
  if (found.size > 50 * 1024 * 1024) return fail($, job.key, `too large to draw (${Math.round(found.size / 1024 / 1024)} MB)`)
  const format: ImageFormat = found.kind.format
  // Copied in first, and everything after is asked of the copy: what is checked is what is drawn.
  return withWork($, folders, async dir => {
    const name = `src.${format === 'jpeg' ? 'jpg' : format}`
    const copy = `${dir}/${name}`
    await $.fs.copy(found.real, copy)
    const stat = await $.fs.stat(copy).catch(() => undefined)
    if (!stat || stat.size > 50 * 1024 * 1024) return fail($, job.key, 'the picture changed as it was read')
    // Its pixels, from its header, before anything decodes it: a small file can unpack to billions.
    let pixels: { width: number; height: number } | undefined
    if (format === 'svg') {
      if (stat.size > 2 * 1024 * 1024) return fail($, job.key, `an SVG of ${Math.round(stat.size / 1024 / 1024)} MB isn't drawn: at most 2 MB`)
      const why = svgWhy(String(await $.fs.read(copy)))
      if (why) return fail($, job.key, why)
    } else {
      // A GIF is read further, to see each of its frames; anything else's size is in its first bytes.
      const head = fromBase64(((await $.fs.read(copy, { as: 'bytes', length: format === 'gif' ? RUN.maxReadBytes : 262_144 }).catch(() => ({ base64: '' }))) as { base64: string }).base64)
      pixels = imageSize(head, format)
      if (!pixels) return fail($, job.key, `its size couldn't be read from its header, so it isn't drawn`)
      const tooMany = tooManyPixels(pixels) ?? frameWhy(head, format, pixels)
      if (tooMany) return fail($, job.key, tooMany)
    }
    // A PNG small enough is drawn as it is: the copy, checked whole.
    if (format === 'png' && stat.size <= RUN.maxPngBytes) {
      const kept = await keep($, copy, folders, job.key, 'the PNG')
      if ('file' in kept) return ready($, job.key, kept.file, kept.size, now)
    }
    if (!(await hasTool($, 'typst'))) return fail($, job.key, `typst isn't installed, and a ${format.toUpperCase()} picture is drawn through it`, TOOLS.typst)
    // Its rows are kept for the size it will be: at most 1,600 pixels a side.
    if (pixels) {
      const k = Math.min(1, 1600 / pixels.width, 1600 / pixels.height)
      await sized($, job.key, { width: Math.max(1, Math.round(pixels.width * k)), height: Math.max(1, Math.round(pixels.height * k)) })
    }
    let ppi = 72
    for (let attempt = 0; attempt < 3; attempt++) {
      const out = await typst($, dir, CONVERT_TYP, ppi, [`src=${name}`, `grow=${format === 'svg' ? '1' : '0'}`])
      if (!out.isOk) return fail($, job.key, `typst couldn't read the picture: ${out.why}`)
      const r = await keep($, `${dir}/d.png`, folders, job.key, 'typst')
      if ('file' in r) return ready($, job.key, r.file, r.size, now)
      // A photo's PNG can pass what one drawing holds: made again with fewer pixels until it fits.
      if (!r.bytes) return fail($, job.key, r.why)
      ppi = Math.max(8, ppi * shrinkFor(r.bytes))
    }
    return fail($, job.key, 'too many bytes to draw, even made smaller')
  })
}

// ── PDF pages ────────────────────────────────────────────────────────────────

async function runPdf($: EngineInterface, folders: Folders, job: Extract<Job, { kind: 'pdf' }>, now: number) {
  if (!(await hasTool($, 'pdftoppm'))) return fail($, job.key, "pdftoppm isn't installed", TOOLS.pdftoppm)
  // This page's own size, since pages differ: a page a hundred times as high as wide is made no larger.
  const info = await ask($, '/', pdfinfoPageArgv(job.path, job.page), 15_000)
  const page = info.isOk ? parsePageSize(info.stdout, job.page) : undefined
  if (!page) return fail($, job.key, info.isOk ? `pdfinfo gave no size for page ${job.page}` : `pdfinfo: ${info.why}`)
  let pixels = pagePixels(page.width, page.height, job.width, RUN.maxPixels)
  for (let attempt = 0; attempt < 3; attempt++) {
    const r = await withWork($, folders, async dir => {
      const made = await ask($, dir, pdftoppmArgv(job.path, job.page, pixels.width, pixels.height, `${dir}/page`), 30_000)
      return made.isOk ? keep($, `${dir}/page.png`, folders, job.key, 'pdftoppm') : ({ why: `pdftoppm: ${made.why}` } as Kept)
    })
    if ('file' in r) return ready($, job.key, r.file, r.size, now)
    // A scanned page can pass what one drawing holds: made again with fewer pixels until it fits.
    if (!r.bytes) return fail($, job.key, r.why)
    const k = shrinkFor(r.bytes)
    pixels = { width: Math.max(1, Math.round(pixels.width * k)), height: Math.max(1, Math.round(pixels.height * k)) }
  }
  return fail($, job.key, 'too many bytes to draw, even made smaller')
}

// ── drawing a picture's bytes ────────────────────────────────────────────────

/**
 * A ready picture's PNG as base64, kept in memory up to 24 MB; undefined when
 * the file is gone, larger than any picture this mod keeps, or no longer a
 * whole PNG (then it is made again).
 */
export async function pictureBytes($: EngineInterface, file: string): Promise<string | undefined> {
  const kept = live.bytes.get(file)
  if (kept !== undefined) {
    // Most recently drawn last, so the oldest goes first when memory runs out.
    live.bytes.delete(file)
    live.bytes.set(file, kept)
    return kept
  }
  try {
    const stat = await $.fs.stat(file)
    if (stat.kind !== 'file' || stat.size > RUN.maxPngBytes) return undefined
    const { base64 } = (await $.fs.read(file, { as: 'bytes' })) as { base64: string }
    if (!isWholePng(base64) || base64.length > (RUN.maxPngBytes * 4) / 3 + 4) return undefined
    live.bytes.set(file, base64)
    live.byteCount += base64.length
    for (const [k, v] of live.bytes) {
      if (live.byteCount <= 24 * 1024 * 1024) break
      live.bytes.delete(k)
      live.byteCount -= v.length
    }
    return base64
  } catch {
    return undefined
  }
}

/** Forgets a picture whose file has gone, so it is made again. */
export async function forget($: EngineInterface, key: string) {
  await update($, pictures, all => {
    const next = { ...all }
    delete next[key]
    return next
  }).catch(() => undefined)
}

// ── keeping the folder small ─────────────────────────────────────────────────

/** Old pictures out, and work folders a crash left behind: once a load, when the folder is first used. */
async function tidy($: EngineInterface, folders: Folders) {
  const now = await $.clock.now()
  const entries = (await $.fs.list(folders.pictures).catch(() => [])).filter(e => e.kind === 'file')
  const list: CacheEntry[] = entries.map(e => ({ name: e.name, size: e.size, mtimeMs: e.mtimeMs }))
  for (const name of pruneList(list, now, RUN.maxAgeMs, RUN.maxBytes)) await $.fs.remove(`${folders.pictures}/${name}`).catch(() => undefined)
  for (const e of await $.fs.list(folders.work).catch(() => [])) {
    if (e.kind !== 'dir') continue
    const stat = await $.fs.stat(`${folders.work}/${e.name}`).catch(() => undefined)
    if (stat && now - stat.mtimeMs > 3600_000) await removeFolder($, `${folders.work}/${e.name}`)
  }
}

// ── reading a PDF's pages ────────────────────────────────────────────────────

/** pdfinfo's answer for a PDF, or why there is none. */
export async function pdfInfo($: EngineInterface, path: string): Promise<{ isOk: true; stdout: string } | { isOk: false; why: string; tool?: string }> {
  if (!(await hasTool($, 'pdfinfo'))) return { isOk: false, why: "pdfinfo isn't installed", tool: TOOLS.pdfinfo }
  return ask($, '/', pdfinfoArgv(path), 15_000)
}
