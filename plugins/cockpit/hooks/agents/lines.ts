// A line of the tab as runs of text, each with its theme key, laid out to a
// width before anything is drawn: what matters most stays, the rest gives way
// in order, and nothing is cut without an ellipsis. No `$`.
import { cutTo, widthOf } from './text'

/** The theme keys the tab draws with. */
export type Ink = 'text' | 'inactive' | 'subtle' | 'claude' | 'success' | 'error' | 'warning'

/** A run of one look. `isTabular`: a time that changes by itself, drawn in digits of one width. */
export type Run = { text: string; color?: Ink; isBold?: boolean; isTabular?: boolean }
export type Line = readonly Run[]

export const widthOfLine = (line: Line) => line.reduce((n, r) => n + widthOf(r.text), 0)

export const textOfLine = (line: Line) => line.map(r => r.text).join('')

/** The line cut to `width` cells, the ellipsis where the cut falls. */
export function cutLine(line: Line, width: number): Run[] {
  if (widthOfLine(line) <= width) return [...line]
  const out: Run[] = []
  let left = width
  for (const run of line) {
    const w = widthOf(run.text)
    if (w < left) {
      out.push(run)
      left -= w
      continue
    }
    if (left > 0) out.push({ ...run, text: cutTo(run.text, left, true) })
    break
  }
  return out
}

/**
 * One part of a line laid out by `fit`. `rank` 0 is never dropped; the
 * higher the rank, the sooner a part takes its `short` form, then goes. One
 * part may be `isFlexible`: it is cut, down to `min` cells, before anything
 * else gives way, and takes back what room is left at the end. A part
 * `isGlued` follows the one before it with no gap. A part with `reserve`
 * (`shortReserve` for its short form) takes at least that many cells, so a
 * time or a count that grows moves nothing after it, and the layout does not
 * change with each new value.
 */
export type Part = {
  line: Line
  short?: Line
  rank: number
  isFlexible?: boolean
  min?: number
  isGlued?: boolean
  reserve?: number
  shortReserve?: number
  /** How a flexible part is cut to a width, where an ellipsis at its end would cut what matters. */
  cut?: (width: number) => Line
}

/** The parts in their order, a gap between, made to fit `width`. */
export function fit(parts: readonly Part[], width: number, gap: Line = [{ text: '  ' }]): Run[] {
  const shown = parts.filter(p => widthOfLine(p.line) > 0).map(p => ({ p, line: p.line, isShort: false, isGone: false }))
  const flex = shown.find(s => s.p.isFlexible)
  const flexMin = flex ? Math.min(widthOfLine(flex.p.line), flex.p.min ?? 8) : 0
  const gapWidth = widthOfLine(gap)
  const room = (s: (typeof shown)[number]) => Math.max(widthOfLine(s.line), (s.isShort ? s.p.shortReserve : s.p.reserve) ?? 0)
  const others = () => shown.filter(s => !s.isGone && s !== flex)
  const gaps = () => shown.filter((s, i) => !s.isGone && i > 0 && !s.p.isGlued && shown.slice(0, i).some(b => !b.isGone)).length
  const widthWith = (flexWidth: number) => others().reduce((n, s) => n + room(s), 0) + (flex ? flexWidth : 0) + gapWidth * gaps()
  const byRank = [...shown].sort((a, b) => b.p.rank - a.p.rank)
  for (const s of byRank) {
    if (widthWith(flexMin) <= width) break
    if (s.p.short) {
      s.line = s.p.short
      s.isShort = true
    }
  }
  for (const s of byRank) {
    if (widthWith(flexMin) <= width) break
    if (s.p.rank > 0 && s !== flex) s.isGone = true
  }
  if (flex) {
    const room = Math.max(3, width - widthWith(0))
    flex.line = flex.p.cut ? flex.p.cut(room) : cutLine(flex.p.line, room)
  }
  const kept = shown.filter(s => !s.isGone)
  const out: Run[] = []
  kept.forEach((s, i) => {
    if (out.length && !s.p.isGlued) out.push(...gap)
    out.push(...s.line)
    // What a part reserved stays blank after it, unless nothing follows.
    const blank = room(s) - widthOfLine(s.line)
    if (blank > 0 && i < kept.length - 1) out.push({ text: ' '.repeat(blank) })
  })
  return cutLine(out, width)
}

/**
 * The parts laid out as many to a line as fit, the rest on the lines after:
 * every part is drawn, none dropped. Each takes its short form only if the
 * whole set doesn't fit on one line at its full forms.
 */
export function flow(parts: readonly Part[], width: number, gap: Line): Run[][] {
  const lineOf = (useShort: boolean) => parts.map(p => (useShort ? (p.short ?? p.line) : p.line))
  const full = lineOf(false)
  const widthAll = full.reduce((n, l) => n + widthOfLine(l), 0) + widthOfLine(gap) * Math.max(0, full.length - 1)
  const chosen = widthAll <= width ? full : lineOf(true)
  const lines: Run[][] = []
  let row: Run[] = []
  for (const line of chosen) {
    const next = row.length ? [...row, ...gap, ...line] : [...line]
    if (row.length && widthOfLine(next) > width) {
      lines.push(row)
      row = [...line]
    } else row = next
  }
  if (row.length) lines.push(row)
  return lines.map(l => cutLine(l, width))
}
