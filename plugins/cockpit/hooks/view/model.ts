// The View tab's pure rules: which path `/view` means, what a file is by its
// bytes, how big a picture is drawn, which reply is the answer, what a plan's
// state is called. No `$`, so every rule here is tested.
import type { Look } from '../shared/look'
import { pad } from '../model'
import { secretFile } from '../shared/secret-files'
import type { ViewPlanState } from '../../types'

// ── paths ────────────────────────────────────────────────────────────────────

/** `.` and `..` folded, doubled slashes made one. */
export function normalizePath(path: string): string {
  const isAbsolute = path.startsWith('/')
  const out: string[] = []
  for (const seg of path.split('/')) {
    if (!seg || seg === '.') continue
    if (seg === '..') {
      if (out.length && out.at(-1) !== '..') out.pop()
      else if (!isAbsolute) out.push('..')
    } else out.push(seg)
  }
  return `${isAbsolute ? '/' : ''}${out.join('/')}` || (isAbsolute ? '/' : '.')
}

/**
 * The file `/view <args>` names, absolute: the rest of the line is one path,
 * spaces and all, quotes around it taken off, `~` the home folder, relative
 * to the session's folder. Undefined for no path at all.
 */
export function parsePathArg(args: string, home: string, cwd: string): string | { why: string } | undefined {
  let path = args.trim()
  if (!path) return undefined
  const quoted = /^(["'])(.*)\1$/.exec(path)
  if (quoted) path = quoted[2] ?? ''
  // A shell's backslash before a space means the space.
  else path = path.replace(/\\ /g, ' ')
  if (!path.trim()) return undefined
  if (/^~[^/]/.test(path)) return { why: "another user's ~ isn't read: give the path in full" }
  if (path === '~' || path.startsWith('~/')) path = `${home}${path.slice(1)}`
  else if (/^file:\/\//i.test(path)) path = path.replace(/^file:\/\//i, '')
  else if (!path.startsWith('/')) path = `${cwd}/${path}`
  return normalizePath(path)
}

export const baseName = (path: string) => path.slice(path.lastIndexOf('/') + 1)
export const dirName = (path: string) => path.slice(0, Math.max(1, path.lastIndexOf('/')))

/** A picture's path as Markdown wrote it, resolved against the folder of what it stands in. */
export function resolveFrom(path: string, base: string, home: string): string {
  if (path === '~' || path.startsWith('~/')) return normalizePath(`${home}${path.slice(1)}`)
  return normalizePath(path.startsWith('/') ? path : `${base}/${path}`)
}

/**
 * Why a path stays closed, for `.env` files, keys and credentials; undefined
 * for any other. The list is the cockpit's own, shared by every tab that
 * shows files; it compares without case, as this Mac's file system opens
 * `~/.AWS/credentials` as `~/.aws/credentials`. `root` is the project's
 * folder: with it the list knows a program's own folder in someone's home
 * from a project that happens to be called `secrets`.
 */
export function secretWhy(path: string, root: string): string | undefined {
  const why = secretFile(path, root)
  return why ? `not shown: it ${why}` : undefined
}

/**
 * Why a plan's file isn't read, by its path alone, before anything touches
 * it. The engine names a Markdown file of its own, but the note that carries
 * the path can be raised by another plugin too, and `.env` files are never
 * read: so only a path that ends in `.md` and isn't on the list of closed
 * files is a plan's.
 */
export function planFileWhy(path: string, root: string): string | undefined {
  if (!/\.md$/i.test(path)) return "the plan's file isn't a Markdown file"
  const why = secretFile(path, root)
  return why ? `the plan's file is not read: it ${why}` : undefined
}

// ── what a file is, by its bytes ─────────────────────────────────────────────

export type ImageFormat = 'png' | 'jpeg' | 'gif' | 'webp' | 'svg'

export type FileKind = { kind: 'image'; format: ImageFormat } | { kind: 'pdf' } | { kind: 'markdown' } | { kind: 'other'; what: string }

const MARKDOWN_EXT = /\.(md|markdown|mdown|mkd|mkdn|mdx)$/i

const startsWith = (b: Uint8Array, sig: readonly number[], at = 0) => sig.every((v, i) => b[at + i] === v)
const ascii = (b: Uint8Array, from: number, to: number) => String.fromCharCode(...b.slice(from, to))

/**
 * What a file is, from its first bytes and, for Markdown alone, its name:
 * a `.png` that holds a PDF is a PDF, and a picture named `.md` is a picture.
 */
export function sniff(head: Uint8Array, name: string): FileKind {
  if (startsWith(head, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return { kind: 'image', format: 'png' }
  if (startsWith(head, [0xff, 0xd8, 0xff])) return { kind: 'image', format: 'jpeg' }
  if (ascii(head, 0, 4) === 'GIF8') return { kind: 'image', format: 'gif' }
  if (ascii(head, 0, 4) === 'RIFF' && ascii(head, 8, 12) === 'WEBP') return { kind: 'image', format: 'webp' }
  if (ascii(head, 0, 5) === '%PDF-') return { kind: 'pdf' }
  if (ascii(head, 0, 2) === 'BM') return { kind: 'other', what: 'a BMP picture' }
  if (startsWith(head, [0x49, 0x49, 0x2a, 0x00]) || startsWith(head, [0x4d, 0x4d, 0x00, 0x2a])) return { kind: 'other', what: 'a TIFF picture' }
  if (ascii(head, 4, 8) === 'ftyp') {
    const brand = ascii(head, 8, 12)
    if (/^(heic|heix|mif1|msf1|avif)$/.test(brand)) return { kind: 'other', what: `a ${brand === 'avif' ? 'AVIF' : 'HEIC'} picture` }
  }
  const isBinary = head.some(b => b === 0)
  const text = isBinary ? '' : new TextDecoder().decode(head)
  // A private key is one under any name: `id_ed25519.md` is no Markdown.
  if (/^\s*(-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY-----|PuTTY-User-Key-File-\d)/.test(text)) return { kind: 'other', what: 'a private key, which stays closed' }
  // An SVG is text: an XML declaration, comments or a doctype may come before its tag.
  if (/^\s*(<\?xml[\s\S]*?\?>\s*)?(<!--[\s\S]*?-->\s*)*(<!DOCTYPE\s[^[>]*(\[[\s\S]*?\])?\s*>\s*)?(<!--[\s\S]*?-->\s*)*<([\w.-]+:)?svg[\s>]/i.test(text)) return { kind: 'image', format: 'svg' }
  if (!isBinary && MARKDOWN_EXT.test(name)) return { kind: 'markdown' }
  return { kind: 'other', what: isBinary ? 'a binary file' : 'a text file' }
}

/** Bytes from base64, without relying on newer typed-array helpers. */
export function fromBase64(base64: string): Uint8Array {
  const bin = atob(base64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

/** A PNG's own size in pixels, from its header. */
export function pngSize(head: Uint8Array): { width: number; height: number } | undefined {
  if (!startsWith(head, [0x89, 0x50, 0x4e, 0x47]) || ascii(head, 12, 16) !== 'IHDR' || head.length < 24) return undefined
  const read = (at: number) => ((head[at]! << 24) | (head[at + 1]! << 16) | (head[at + 2]! << 8) | head[at + 3]!) >>> 0
  const width = read(16)
  const height = read(20)
  return width > 0 && height > 0 ? { width, height } : undefined
}

/**
 * Whether base64 holds a whole PNG: its signature, its header chunk, and its
 * end chunk last. The engine refuses a whole drawing over one Image that
 * isn't, so a file cut short is never drawn: it is made again.
 */
export function isWholePng(base64: string): boolean {
  if (base64.length < 60) return false
  try {
    const head = fromBase64(base64.slice(0, 44))
    const tail = fromBase64(base64.slice(-20))
    const end = ascii(tail, tail.length - 8, tail.length - 4)
    return pngSize(head) !== undefined && head[11] === 13 && end === 'IEND'
  } catch {
    return false
  }
}

/** What pdfinfo says of a PDF: its pages and its first page's size in points, turned as it is shown. */
export function parsePdfInfo(stdout: string): { pages: number; width: number; height: number; isEncrypted: boolean } | undefined {
  const pages = Number(/^Pages:\s+(\d+)/m.exec(stdout)?.[1])
  if (!Number.isInteger(pages) || pages < 1) return undefined
  const size = /^Page size:\s+([\d.]+)\s+x\s+([\d.]+)/m.exec(stdout)
  const width = Number(size?.[1]) || 612
  const height = Number(size?.[2]) || 792
  const isTurned = Math.abs(Number(/^Page rot:\s+(-?\d+)/m.exec(stdout)?.[1] ?? 0)) % 180 === 90
  return { pages, width: isTurned ? height : width, height: isTurned ? width : height, isEncrypted: /^Encrypted:\s+yes/m.test(stdout) }
}

/** One page's own size from `pdfinfo -f N -l N`, turned as it is shown. */
export function parsePageSize(stdout: string, page: number): { width: number; height: number } | undefined {
  const size = new RegExp(`^Page\\s+${page} size:\\s+([\\d.]+)\\s+x\\s+([\\d.]+)`, 'm').exec(stdout)
  const width = Number(size?.[1])
  const height = Number(size?.[2])
  if (!(width > 0) || !(height > 0) || !Number.isFinite(width) || !Number.isFinite(height)) return undefined
  const rotation = Number(new RegExp(`^Page\\s+${page} rot:\\s+(-?\\d+)`, 'm').exec(stdout)?.[1] ?? 0)
  return Math.abs(rotation) % 180 === 90 ? { width: height, height: width } : { width, height }
}

/** The pixels a page is made at: `want` wide, unless that makes either side longer than `max`. */
export function pagePixels(width: number, height: number, want: number, max: number): { width: number; height: number } {
  let w = want
  let h = (want * height) / width
  if (h > max) {
    w = (w * max) / h
    h = max
  }
  if (w > max) {
    h = (h * max) / w
    w = max
  }
  return { width: Math.max(1, Math.round(w)), height: Math.max(1, Math.round(h)) }
}

/** The most pixels a picture may unpack to before any tool reads it: 40 million, 20,000 a side. */
export const PICTURE_PIXELS = { total: 40_000_000, side: 20_000 }

const le16 = (b: Uint8Array, at: number) => (b[at] ?? 0) | ((b[at + 1] ?? 0) << 8)
const be16 = (b: Uint8Array, at: number) => ((b[at] ?? 0) << 8) | (b[at + 1] ?? 0)

/**
 * A picture's size in pixels, read from its header before anything decodes
 * it: a small file can unpack to billions of pixels. Undefined where the
 * header doesn't say (an SVG has no pixels; a JPEG whose frame header lies
 * past what was read).
 */
export function imageSize(head: Uint8Array, format: ImageFormat): { width: number; height: number } | undefined {
  const sized = (width: number, height: number) => (width > 0 && height > 0 ? { width, height } : undefined)
  if (format === 'png') return pngSize(head)
  if (format === 'gif') return head.length >= 10 ? sized(le16(head, 6), le16(head, 8)) : undefined
  if (format === 'webp') {
    const chunk = ascii(head, 12, 16)
    if (chunk === 'VP8 ' && head.length >= 30) return sized(le16(head, 26) & 0x3fff, le16(head, 28) & 0x3fff)
    if (chunk === 'VP8L' && head.length >= 25) {
      const b = (i: number) => head[i] ?? 0
      return sized(1 + (((b(22) & 0x3f) << 8) | b(21)), 1 + (((b(24) & 0x0f) << 10) | (b(23) << 2) | ((b(22) & 0xc0) >> 6)))
    }
    if (chunk === 'VP8X' && head.length >= 30) return sized(1 + (le16(head, 24) | ((head[26] ?? 0) << 16)), 1 + (le16(head, 27) | ((head[29] ?? 0) << 16)))
    return undefined
  }
  if (format === 'jpeg') {
    // Walk the segments to the frame header, which holds the size.
    let i = 2
    while (i + 9 < head.length) {
      if (head[i] !== 0xff) return undefined
      const marker = head[i + 1] ?? 0
      if (marker === 0xff) {
        i += 1
        continue
      }
      const isFrame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc
      if (isFrame) return sized(be16(head, i + 7), be16(head, i + 5))
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) i += 2
      else i += 2 + be16(head, i + 2)
    }
    return undefined
  }
  return undefined
}

const le24 = (b: Uint8Array, at: number) => le16(b, at) | ((b[at + 2] ?? 0) << 16)
const le32 = (b: Uint8Array, at: number) => (le16(b, at) | (le16(b, at + 2) << 16)) >>> 0

/**
 * Why the first frame a decoder unpacks can't be trusted to the canvas's
 * size, or undefined when it can. A GIF's or an extended WebP's header gives
 * its canvas; a frame inside may claim far more, and is what gets unpacked.
 * A frame larger than its canvas, or not found in what was read, is refused.
 */
export function frameWhy(head: Uint8Array, format: ImageFormat, canvas: { width: number; height: number }): string | undefined {
  const larger = (w: number, h: number) => `its first frame (${w}×${h}) is larger than its canvas (${canvas.width}×${canvas.height}), so it isn't drawn`
  if (format === 'gif') {
    // Every frame is checked, not only the first: a converter that unpacks them all unpacks a huge second one too.
    const packed = head[10] ?? 0
    let i = 13 + (packed & 0x80 ? 3 * (1 << ((packed & 7) + 1)) : 0)
    let frames = 0
    const skipBlocks = () => {
      while (i < head.length && head[i] !== 0) i += (head[i] as number) + 1
      i += 1
    }
    while (i < head.length) {
      const block = head[i]
      if (block === 0x2c) {
        if (i + 10 > head.length) break
        const [left, top, w, h, local] = [le16(head, i + 1), le16(head, i + 3), le16(head, i + 5), le16(head, i + 7), head[i + 9] ?? 0]
        if (!w || !h) return `its ${frames ? 'frames include one' : 'first frame has'} with no size, so it isn't drawn`
        if (left + w > canvas.width || top + h > canvas.height) return `${frames ? `a frame of it` : 'its first frame'} (${w}×${h}) is larger than its canvas (${canvas.width}×${canvas.height}), so it isn't drawn`
        frames++
        // Past its own colors and its code size, then its data in blocks.
        i += 10 + (local & 0x80 ? 3 * (1 << ((local & 7) + 1)) : 0) + 1
        skipBlocks()
        continue
      }
      if (block === 0x21) {
        // An extension: its label, then blocks of data until an empty one.
        i += 2
        skipBlocks()
        continue
      }
      if (block === 0x3b) return frames ? undefined : "it holds no frame, so it isn't drawn"
      return "its blocks can't be read, so it isn't drawn"
    }
    return "its frames run past what was read of it, so it isn't drawn"
  }
  if (format === 'webp' && ascii(head, 12, 16) === 'VP8X') {
    // The chunks after the canvas: the first picture in them, whole or a frame of an animation, is checked.
    const bitstream = (at: number, kind: string): { w: number; h: number } | undefined => {
      if (kind === 'VP8 ' && at + 10 <= head.length) return { w: le16(head, at + 6) & 0x3fff, h: le16(head, at + 8) & 0x3fff }
      if (kind === 'VP8L' && at + 5 <= head.length) {
        const b = (k: number) => head[at + k] ?? 0
        return { w: 1 + (((b(2) & 0x3f) << 8) | b(1)), h: 1 + (((b(4) & 0x0f) << 10) | (b(3) << 2) | ((b(2) & 0xc0) >> 6)) }
      }
      return undefined
    }
    for (let i = 30; i + 8 <= head.length; ) {
      const kind = ascii(head, i, i + 4)
      const size = le32(head, i + 4)
      if (kind === 'VP8 ' || kind === 'VP8L') {
        const f = bitstream(i + 8, kind)
        if (!f) break
        return f.w > canvas.width || f.h > canvas.height ? larger(f.w, f.h) : undefined
      }
      if (kind === 'ANMF') {
        if (i + 24 > head.length) break
        const [x, y, w, h] = [2 * le24(head, i + 8), 2 * le24(head, i + 11), 1 + le24(head, i + 14), 1 + le24(head, i + 17)]
        if (x + w > canvas.width || y + h > canvas.height) return larger(w, h)
        // The frame's own picture, past an alpha chunk if there is one.
        for (let k = i + 24; k + 8 <= Math.min(head.length, i + 8 + size); ) {
          const inner = ascii(head, k, k + 4)
          const f = bitstream(k + 8, inner)
          if (f) return f.w > w || f.h > h ? larger(f.w, f.h) : undefined
          k += 8 + le32(head, k + 4) + (le32(head, k + 4) % 2)
        }
        break
      }
      i += 8 + size + (size % 2)
    }
    return "its first frame isn't where it can be checked, so it isn't drawn"
  }
  return undefined
}

/** Why a picture of this size is not drawn, or undefined when it may be. */
export function tooManyPixels(size: { width: number; height: number }): string | undefined {
  const isOver = size.width * size.height > PICTURE_PIXELS.total || size.width > PICTURE_PIXELS.side || size.height > PICTURE_PIXELS.side
  return isOver ? `too large to draw: ${size.width}×${size.height} pixels (at most 40 million, 20,000 a side)` : undefined
}

// ── how big a picture is drawn ───────────────────────────────────────────────

export type Cells = { cols: number; rows: number }
export type CellPixels = { width: number; height: number } | undefined

/** A cell's height over its width; 2 where the terminal didn't say, as in tmux. */
export function cellAspect(cell: CellPixels): number {
  return cell && cell.width > 0 && cell.height > 0 ? cell.height / cell.width : 2
}

/** A cell's height in pixels, or a sharp guess where the terminal didn't say. */
export const cellHeight = (cell: CellPixels) => (cell && cell.height > 0 ? cell.height : 32)

/** An em of a formula, set on a line of its own, takes more than a row: its thin letters read as large as the text's then. */
export const ROWS_PER_EM = 1.35
/** A diagram's 9pt text comes out about as tall as a row of the terminal's. */
export const ROWS_PER_PT = 0.095

/** The natural cells of a picture `w` by `h` in some unit, `perRow` of that unit to a row. */
export function naturalCells(w: number, h: number, perRow: number, aspect: number): Cells {
  const rows = Math.max(1, Math.round(h / perRow))
  return { rows, cols: Math.max(1, Math.round(rows * (w / h) * aspect)) }
}

/**
 * The cells a picture takes: its natural size, made smaller to fit the room
 * without changing its shape. An Image box is at most 255 cells a side.
 */
export function fitCells(natural: Cells, room: Cells): Cells {
  const maxCols = Math.max(1, Math.min(255, room.cols))
  const maxRows = Math.max(1, Math.min(255, room.rows))
  const ratio = natural.cols / natural.rows
  let rows = Math.min(natural.rows, maxRows)
  let cols = Math.round(rows * ratio)
  // Held by the width: of the whole rows either side, the one whose box keeps the picture's shape best.
  if (cols > maxCols) {
    let bestError = Number.POSITIVE_INFINITY
    for (const r of [Math.floor(maxCols / ratio), Math.ceil(maxCols / ratio)]) {
      const tryRows = Math.max(1, Math.min(maxRows, r))
      const tryCols = Math.max(1, Math.min(maxCols, Math.round(tryRows * ratio)))
      const error = Math.abs(tryCols / tryRows - ratio)
      if (error < bestError) [bestError, rows, cols] = [error, tryRows, tryCols]
    }
  }
  return { rows: Math.max(1, Math.min(rows, maxRows)), cols: Math.max(1, Math.min(cols, maxCols)) }
}

// ── the answer ───────────────────────────────────────────────────────────────

/**
 * Which of a turn's texts the person would call the answer: the last one,
 * unless an earlier one is three times as long and more than a few lines (a
 * write-up followed by "Saved it to notes.md").
 */
export function chooseAnswer(texts: readonly string[]): number {
  if (!texts.length) return -1
  const last = texts.length - 1
  let longest = last
  texts.forEach((t, i) => {
    if (t.length > (texts[longest]?.length ?? 0)) longest = i
  })
  const isLonger = (texts[longest]?.length ?? 0) >= 3 * (texts[last]?.length ?? 0) && (texts[longest]?.length ?? 0) >= 300
  return isLonger ? longest : last
}

// ── words ────────────────────────────────────────────────────────────────────

/** The time of day, as the band shows times. */
export function clockTime(ms: number): string {
  const d = new Date(ms)
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export function byteSize(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}

/**
 * Whether a plan opens the tab by itself: once per plan, never for one the
 * person closed the tab on, and never with the setting off.
 */
export function shouldOpenPlan(path: string, opened: string, closed: string, isEnabled: boolean): boolean {
  return isEnabled && path !== opened && path !== closed
}

/** What each plan state is called and how it looks: only what an event said. */
export const PLAN_STATES: Record<ViewPlanState, { look: Look; words: string }> = {
  writing: { look: 'running', words: 'being written' },
  reentered: { look: 'running', words: 'plan mode entered again' },
  waiting: { look: 'waiting', words: 'waiting for your yes' },
  approved: { look: 'done', words: 'approved' },
  sentBack: { look: 'running', words: 'not approved: still planning' },
  ended: { look: 'idle', words: 'set aside: plan mode ended' },
}

export const TURN_ENDS: Record<string, string> = {
  answer: '',
  aborted: 'interrupted',
  refusal: 'refused',
  error: 'ended on an error',
}

// ── the cache ────────────────────────────────────────────────────────────────

export type CacheEntry = { name: string; size: number; mtimeMs: number }

/**
 * Which cached pictures to remove: those older than `maxAgeMs`, then the
 * oldest until what is left is under `maxBytes`.
 */
export function pruneList(entries: readonly CacheEntry[], now: number, maxAgeMs: number, maxBytes: number): string[] {
  const out: string[] = []
  const young = entries.filter(e => {
    const isOld = now - e.mtimeMs > maxAgeMs
    if (isOld) out.push(e.name)
    return !isOld
  })
  let total = young.reduce((s, e) => s + e.size, 0)
  for (const e of [...young].sort((a, b) => a.mtimeMs - b.mtimeMs)) {
    if (total <= maxBytes) break
    out.push(e.name)
    total -= e.size
  }
  return out
}
