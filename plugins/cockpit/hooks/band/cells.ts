// Widths in terminal cells, not characters: a CJK title or an emoji takes two,
// a combining mark none. Pure. Text is cut here with an ellipsis, never in the
// middle of a character, and a target's name is cut so that a production part
// of it stays in view.
import { nameParts } from './mask'

// East Asian wide and fullwidth ranges, and emoji drawn two cells wide.
const WIDE: readonly (readonly [number, number])[] = [
  [0x1100, 0x115f], [0x231a, 0x231b], [0x2329, 0x232a], [0x23e9, 0x23ec], [0x23f0, 0x23f0], [0x23f3, 0x23f3],
  [0x25fd, 0x25fe], [0x2614, 0x2615], [0x2648, 0x2653], [0x267f, 0x267f], [0x2693, 0x2693], [0x26a1, 0x26a1],
  [0x26aa, 0x26ab], [0x26bd, 0x26be], [0x26c4, 0x26c5], [0x26ce, 0x26ce], [0x26d4, 0x26d4], [0x26ea, 0x26ea],
  [0x26f2, 0x26f3], [0x26f5, 0x26f5], [0x26fa, 0x26fa], [0x26fd, 0x26fd], [0x2705, 0x2705], [0x270a, 0x270b],
  [0x2728, 0x2728], [0x274c, 0x274c], [0x274e, 0x274e], [0x2753, 0x2755], [0x2757, 0x2757], [0x2795, 0x2797],
  [0x27b0, 0x27b0], [0x27bf, 0x27bf], [0x2b1b, 0x2b1c], [0x2b50, 0x2b50], [0x2b55, 0x2b55], [0x2e80, 0x303e],
  [0x3041, 0x33ff], [0x3400, 0x4dbf], [0x4e00, 0x9fff], [0xa000, 0xa4cf], [0xa960, 0xa97f], [0xac00, 0xd7a3],
  [0xf900, 0xfaff], [0xfe10, 0xfe19], [0xfe30, 0xfe6f], [0xff00, 0xff60], [0xffe0, 0xffe6], [0x16fe0, 0x16fe4],
  [0x17000, 0x18cff], [0x1b000, 0x1b2ff], [0x1f004, 0x1f004], [0x1f0cf, 0x1f0cf], [0x1f18e, 0x1f18e],
  [0x1f191, 0x1f19a], [0x1f200, 0x1f251], [0x1f300, 0x1f64f], [0x1f680, 0x1f6ff], [0x1f7e0, 0x1f7eb],
  [0x1f90c, 0x1f9ff], [0x1fa70, 0x1faff], [0x20000, 0x3fffd],
]

const ZERO: readonly (readonly [number, number])[] = [
  [0x0300, 0x036f], [0x0483, 0x0489], [0x0591, 0x05bd], [0x0610, 0x061a], [0x064b, 0x065f], [0x1ab0, 0x1aff],
  [0x1dc0, 0x1dff], [0x200b, 0x200f], [0x2028, 0x202e], [0x2060, 0x2064], [0x20d0, 0x20ff], [0xfe00, 0xfe0f],
  [0xfe20, 0xfe2f], [0xfeff, 0xfeff], [0x1f3fb, 0x1f3ff], [0xe0000, 0xe0fff],
]

const within = (ranges: readonly (readonly [number, number])[], code: number) => {
  let lo = 0
  let hi = ranges.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const [from, to] = ranges[mid]!
    if (code < from) hi = mid - 1
    else if (code > to) lo = mid + 1
    else return true
  }
  return false
}

/** The cells one character takes: 0, 1 or 2. */
export function cellsOf(char: string): number {
  const code = char.codePointAt(0) ?? 0
  if (code < 0x20 || (code >= 0x7f && code < 0xa0)) return 0
  if (code < 0x300) return 1
  if (within(ZERO, code)) return 0
  return within(WIDE, code) ? 2 : 1
}

// Characters that make one drawn character of several: a joiner, an emoji's
// presentation, a keycap, a flag's letters and tags.
const CLUSTERING = /[\u200d\ufe0e\ufe0f\u20e3\u{1f1e6}-\u{1f1ff}\u{e0020}-\u{e007f}]/u
const PICTURE = /\p{Extended_Pictographic}/u
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

/** The cells one drawn character takes, however many code points make it. */
function clusterCells(cluster: string): number {
  const chars = [...cluster]
  if (chars.length === 1) return cellsOf(cluster)
  // An emoji shown as one, `⚠️`, `1️⃣`, `👩‍💻`, a flag: two cells, as terminals draw them.
  if (cluster.includes('\ufe0f') || cluster.includes('\u20e3') || (cluster.includes('\u200d') && PICTURE.test(cluster))) return 2
  if (/^[\u{1f1e6}-\u{1f1ff}]{2}$/u.test(cluster) || (cluster.startsWith('\u{1f3f4}') && cluster.includes('\u{e007f}'))) return 2
  // A letter and its marks: as wide as the letter.
  return Math.min(2, chars.reduce((n, c) => n + cellsOf(c), 0))
}

/** The drawn characters of a text, each with its cells. */
function* drawn(text: string): Generator<[string, number]> {
  if (!CLUSTERING.test(text)) {
    for (const char of text) yield [char, cellsOf(char)]
    return
  }
  for (const { segment } of graphemes.segment(text)) yield [segment, clusterCells(segment)]
}

/** The cells a text takes. */
export function cells(text: string): number {
  let n = 0
  for (const [, w] of drawn(text)) n += w
  return n
}

/** The text in at most `width` cells, ending in `…` when anything was cut; never inside a character. */
export function cut(text: string, width: number): string {
  if (width <= 0) return ''
  if (cells(text) <= width) return text
  if (width === 1) return '…'
  let out = ''
  let used = 0
  for (const [char, w] of drawn(text)) {
    if (used + w > width - 1) break
    out += char
    used += w
  }
  // A joiner or a space left at the cut would join or stand before the ellipsis.
  return `${out.replace(/[\u200d\s]+$/u, '')}…`
}

/** The text padded with spaces to `width` cells. */
export const padCells = (text: string, width: number) => text + ' '.repeat(Math.max(0, width - cells(text)))

// The parts of a target's name that decide its color, as isSafeName reads them.
const PROD = new Set(['prod', 'production', 'prd', 'live'])
const SAFE = new Set(['staging', 'stage', 'stg', 'dev', 'test', 'sandbox', 'local', 'emulator'])

function spanOf(name: string, set: ReadonlySet<string>): { start: number; end: number } | undefined {
  let from = 0
  const lower = name.toLowerCase()
  for (const part of nameParts(name)) {
    const at = lower.indexOf(part, from)
    if (at < 0) continue
    from = at + part.length
    if (set.has(part.replace(/(?<=[a-z])\d+$/, ''))) return { start: at, end: at + part.length }
  }
  return undefined
}

/** Where the first production part of a name stands, or undefined when it has none. */
export const prodSpan = (name: string) => spanOf(name, PROD)

/** The part that decides a name's color: its first production part, else its first safe one. */
export const decidingSpan = (name: string) => spanOf(name, PROD) ?? spanOf(name, SAFE)

/**
 * A target's name in at most `width` cells, cut around the part that decides
 * its color, so `prod` never disappears (`…pany-prod-eu…`) and neither does
 * the word that made a name safe. Names are plain ASCII by now (`clean`), so
 * a character is a cell.
 */
export function cutName(name: string, width: number): string {
  if (name.length <= width) return name
  const prod = decidingSpan(name)
  if (!prod || width < 3) return cut(name, width)
  const len = prod.end - prod.start
  if (prod.end <= width - 1) return `${name.slice(0, width - 1)}…`
  if (name.length - prod.start <= width - 1) return `…${name.slice(name.length - (width - 1))}`
  const room = width - 2
  if (room <= len) return `…${name.slice(prod.start, prod.start + Math.max(1, room))}…`
  const lead = Math.floor((room - len) / 2)
  const start = Math.max(0, prod.start - lead)
  return `…${name.slice(start, start + room)}…`
}
