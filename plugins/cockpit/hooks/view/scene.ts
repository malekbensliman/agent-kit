// A drawing as shapes in points, and the typst source that paints it. Diagrams
// and charts are laid out here in the mod's own code and only painted by typst,
// so a layout is tested without a tool, and typst is handed nothing a model
// wrote but quoted strings.
import type { Ink } from './math'
import { headOf } from './text'

export type Pt = readonly [number, number]

/** What a shape is painted in: a role, given colors per look at the end. */
export type Paint = 'ink' | 'muted' | 'faint' | 'tint' | 'c0' | 'c1' | 'c2' | 'c3' | 'c4' | 'c5'

export type Dash = 'dashed' | 'dotted'

export type Shape =
  /** `round` keeps the radius to one end: a bar is square where it stands. `opacity` lets what is under a fill show through. */
  | { kind: 'rect'; x: number; y: number; w: number; h: number; r?: number; round?: 'top' | 'bottom' | 'left' | 'right'; fill?: Paint; opacity?: number; stroke?: Paint; thick?: number; dash?: Dash }
  | { kind: 'ellipse'; x: number; y: number; w: number; h: number; fill?: Paint; stroke?: Paint; thick?: number }
  /**
   * A line through points; `isSmooth` bends it through them, `flow` has it pass each
   * one going down (`y`) or sideways (`x`), as a diagram's links do. Closed and filled
   * it is a polygon.
   */
  | { kind: 'line'; pts: readonly Pt[]; stroke?: Paint; fill?: Paint; thick?: number; dash?: Dash; isSmooth?: boolean; flow?: 'x' | 'y'; isClosed?: boolean; opacity?: number }
  /** Text in a box: lines break where the list does, nowhere else. */
  | { kind: 'text'; x: number; y: number; w: number; h: number; lines: readonly string[]; size: number; align: 'left' | 'center' | 'right'; valign?: 'top' | 'horizon' | 'bottom'; paint?: Paint; isBold?: boolean }

export type Scene = { width: number; height: number; shapes: Shape[] }

// Blue, orange, aqua, yellow, magenta, green, always in this order. Each set was
// checked on its own grounds: every neighbour told apart by eyes that see fewer
// colors too, and every one of them standing out from the ground.
const ON_LIGHT = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17']
const ON_DARK = ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23']

/** The colors of each look. The card reads on any theme; the bare looks suit one each. */
export const PALETTE: Record<Ink, { page?: string } & Record<Paint, string>> = {
  any: { page: '#f7f5ee', ink: '#1f1f1f', muted: '#5c5c58', faint: '#dcd8cc', tint: '#257de01c', ...series(ON_LIGHT) },
  light: { ink: '#1a1a1a', muted: '#555555', faint: '#d4d4d4', tint: '#257de018', ...series(ON_LIGHT) },
  dark: { ink: '#e6e6e3', muted: '#a8a8a2', faint: '#4a4a47', tint: '#338ced2e', ...series(ON_DARK) },
}

function series(colors: readonly string[]): Record<'c0' | 'c1' | 'c2' | 'c3' | 'c4' | 'c5', string> {
  return { c0: colors[0]!, c1: colors[1]!, c2: colors[2]!, c3: colors[3]!, c4: colors[4]!, c5: colors[5]! }
}

// ── measuring text before typst sees it ──────────────────────────────────────

/** Whether a character is drawn two cells wide (CJK, fullwidth forms, emoji). */
export const isWide = (c: number) =>
  (c >= 0x1100 && c <= 0x115f) || (c >= 0x2e80 && c <= 0xa4cf) || (c >= 0xac00 && c <= 0xd7a3) || (c >= 0xf900 && c <= 0xfaff) || (c >= 0xfe30 && c <= 0xfe6f) || (c >= 0xff00 && c <= 0xff60) || (c >= 0xffe0 && c <= 0xffe6) || (c >= 0x1f300 && c <= 0x1faff)

/** The faces a picture's words are set in: the first one the machine has. The last is typst's own, so there is always one. */
export const FACES = ['Helvetica Neue', 'Arial', 'Liberation Sans', 'DejaVu Sans', 'Libertinus Serif']

// Each printable ASCII character's width in hundredths of an em, from the space
// on: the wider of Helvetica Neue and Arial, as measured.
const ADVANCE = [
  28, 28, 43, 56, 56, 100, 67, 28, 33, 33, 39, 60, 28, 39, 28, 33, 56, 56, 56, 56, 56, 56, 56, 56, 56, 56, 28, 28, 60, 60, 60, 56,
  102, 67, 69, 72, 72, 67, 61, 78, 72, 28, 52, 67, 56, 87, 72, 78, 67, 78, 72, 67, 61, 72, 67, 94, 67, 67, 61, 28, 33, 28, 60, 56,
  33, 56, 59, 54, 59, 56, 29, 57, 56, 22, 22, 52, 22, 85, 56, 57, 59, 59, 33, 50, 32, 56, 50, 76, 52, 50, 50, 33, 26, 33, 60,
]

/**
 * How wide a line of text comes out, in points, in the faces above at `size`.
 * On the generous side: a box a little too wide reads better than a word that
 * spills out of it.
 */
export function textWidth(text: string, size: number, isBold = false): number {
  let hundredths = 0
  for (const ch of text) {
    const c = ch.codePointAt(0) ?? 0
    if (c >= 32 && c < 127) hundredths += ADVANCE[c - 32]!
    else if (isWide(c)) hundredths += 100
    // Arrows, an ellipsis and a long dash take a whole em or more.
    else hundredths += c >= 0x2190 && c <= 0x2bff ? 113 : c === 0x2026 || c === 0x2014 ? 100 : 63
  }
  return (hundredths / 100) * size * (isBold ? 1.07 : 1)
}

/** Words broken into lines of at most `max` points, a long word cut with an ellipsis. */
export function wrap(text: string, size: number, max: number, maxLines = 4): string[] {
  // No line is wider than a few hundred characters: what is cut is measured from there, not from 100,000.
  const words = headOf(text, 600).split(/\s+/).filter(Boolean)
  const lines: string[] = []
  let line = ''
  for (const word of words) {
    const next = line ? `${line} ${word}` : word
    if (textWidth(next, size) <= max || !line) line = next
    else {
      lines.push(line)
      line = word
    }
  }
  if (line) lines.push(line)
  const kept = lines.slice(0, maxLines).map(l => cutTo(l, size, max))
  if (lines.length > maxLines) kept[maxLines - 1] = cutTo(`${kept[maxLines - 1]}…`, size, max)
  return kept.length ? kept : ['']
}

function cutTo(whole: string, size: number, max: number): string {
  const line = headOf(whole, 300)
  if (textWidth(line, size) <= max) return line
  let out = ''
  for (const ch of line) {
    if (textWidth(`${out}${ch}…`, size) > max) break
    out += ch
  }
  return `${out}…`
}

// ── typst ────────────────────────────────────────────────────────────────────

const n = (v: number) => `${Math.round(v * 100) / 100}pt`
const quote = (text: string) => `"${text.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
const point = ([x, y]: Pt) => `(${n(x)}, ${n(y)})`

function stroke(paint: string | undefined, thick = 0.8, dash?: Dash, isRound = false): string {
  if (!paint) return 'none'
  if (dash) return `(paint: rgb("${paint}"), thickness: ${n(thick)}, dash: "${dash}")`
  // A line's ends and corners are round; a dash keeps its own square ones.
  if (isRound) return `(paint: rgb("${paint}"), thickness: ${n(thick)}, cap: "round", join: "round")`
  return `${n(thick)} + rgb("${paint}")`
}

const ENDS = { top: ['top-left', 'top-right'], bottom: ['bottom-left', 'bottom-right'], left: ['top-left', 'bottom-left'], right: ['top-right', 'bottom-right'] } as const

// A Catmull-Rom spline through the points: for each step, the two points that steer its cubic Bézier.
function steers(pts: readonly Pt[]): [Pt, Pt][] {
  return pts.slice(1).map((p2, i) => {
    const p1 = pts[i]!
    const p0 = pts[i - 1] ?? p1
    const p3 = pts[i + 2] ?? p2
    return [
      [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6],
      [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6],
    ]
  })
}

const smoothSegments = (pts: readonly Pt[]) => steers(pts).map(([c1, c2], i) => `curve.cubic(${point(c1)}, ${point(c2)}, ${point(pts[i + 1]!)})`)

/** The points that steer one easy bend from `a` to `b`: straight down or straight across at both. */
const bend = (a: Pt, b: Pt, flow: 'x' | 'y'): [Pt, Pt] => (flow === 'x' ? [[(a[0] + b[0]) / 2, a[1]], [(a[0] + b[0]) / 2, b[1]]] : [[a[0], (a[1] + b[1]) / 2], [b[0], (a[1] + b[1]) / 2]])

function flowingSegments(pts: readonly Pt[], flow: 'x' | 'y'): string[] {
  return pts.slice(1).map((b, i) => {
    const a = pts[i]!
    if (Math.abs(a[flow === 'x' ? 1 : 0] - b[flow === 'x' ? 1 : 0]) < 0.05) return `curve.line(${point(b)})`
    const [c1, c2] = bend(a, b, flow)
    return `curve.cubic(${point(c1)}, ${point(c2)}, ${point(b)})`
  })
}

/** Points along a line that flows, close enough together to tell what it runs through. */
export function alongFlow(pts: readonly Pt[], flow: 'x' | 'y'): Pt[] {
  return pts.slice(1).flatMap((b, i) => {
    const a = pts[i]!
    const [c1, c2] = bend(a, b, flow)
    return Array.from({ length: 25 }, (_, k): Pt => {
      const t = k / 24
      const s = 1 - t
      const at = (d: 0 | 1) => s ** 3 * a[d] + 3 * s * s * t * c1[d] + 3 * s * t * t * c2[d] + t ** 3 * b[d]
      return [at(0), at(1)]
    })
  })
}

/** The part of a scene that a picture shows, in the scene's points. It may reach past the scene: there is nothing there. */
export type Frame = { x: number; y: number; width: number; height: number }

export const wholeFrame = (scene: Scene): Frame => ({ x: 0, y: 0, width: scene.width, height: scene.height })

// Text as typst sets it: a capital's height, a line's pitch, what hangs under the line and what stands above a capital.
const TEXT = { capital: 0.72, pitch: 1.22, below: 0.24, above: 0.12 }

/** The smallest frame around all that a scene draws: its margin is for paper, and there is none behind bare ink. */
export function inkFrame(scene: Scene): Frame {
  let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity]
  const reach = (x: number, y: number, by = 0) => {
    left = Math.min(left, x - by)
    right = Math.max(right, x + by)
    top = Math.min(top, y - by)
    bottom = Math.max(bottom, y + by)
  }
  for (const s of scene.shapes) {
    const by = s.kind !== 'text' && s.stroke ? (s.thick ?? 0.8) / 2 : 0
    if (s.kind === 'line') {
      for (const [x, y] of s.pts) reach(x, y, by)
      // A spline bends a little past its points, never past what steers it.
      if (s.isSmooth) for (const [c1, c2] of steers(s.pts)) (reach(...c1, by), reach(...c2, by))
      continue
    }
    if (s.kind !== 'text') {
      reach(s.x, s.y, by)
      reach(s.x + s.w, s.y + s.h, by)
      continue
    }
    const wide = Math.min(s.w, Math.max(0, ...s.lines.map(l => textWidth(l, s.size, s.isBold))))
    if (!wide) continue
    const x = s.x + (s.align === 'left' ? 0 : s.align === 'right' ? s.w - wide : (s.w - wide) / 2)
    const tall = (TEXT.capital + TEXT.pitch * (s.lines.length - 1)) * s.size
    const y = s.y + (s.valign === 'top' ? 0 : s.valign === 'bottom' ? s.h - tall : (s.h - tall) / 2)
    reach(x, y - TEXT.above * s.size)
    reach(x + wide, y + tall + TEXT.below * s.size)
  }
  if (!(right > left)) return wholeFrame(scene)
  return { x: left - 0.5, y: top - 0.5, width: right - left + 1, height: bottom - top + 1 }
}

/** The whole typst source for a scene, in the look asked for: all of it, or the frame given. */
export function toTypst(all: Scene, ink: Ink, frame: Frame = wholeFrame(all)): string {
  const p = PALETTE[ink]
  const by = (s: Shape): Shape => (s.kind === 'line' ? { ...s, pts: s.pts.map(([x, y]): Pt => [x - frame.x, y - frame.y]) } : { ...s, x: s.x - frame.x, y: s.y - frame.y })
  const scene = { ...all, shapes: frame.x || frame.y ? all.shapes.map(by) : all.shapes }
  const color = (paint: Paint | undefined) => (paint ? p[paint] : undefined)
  const fill = (paint: Paint | undefined, opacity = 1) =>
    !paint ? 'none' : opacity >= 1 ? `rgb("${p[paint]}")` : `rgb("${p[paint]}").transparentize(${Math.round((1 - Math.max(0, opacity)) * 100)}%)`
  const body = scene.shapes.map(s => {
    switch (s.kind) {
      case 'rect': {
        const radius = s.round && s.r ? `(${ENDS[s.round].map(corner => `${corner}: ${n(s.r!)}`).join(', ')})` : n(s.r ?? 0)
        return `#place(dx: ${n(s.x)}, dy: ${n(s.y)}, rect(width: ${n(s.w)}, height: ${n(s.h)}, radius: ${radius}, fill: ${fill(s.fill, s.opacity)}, stroke: ${stroke(color(s.stroke), s.thick, s.dash)}))`
      }
      case 'ellipse':
        return `#place(dx: ${n(s.x)}, dy: ${n(s.y)}, ellipse(width: ${n(s.w)}, height: ${n(s.h)}, fill: ${fill(s.fill)}, stroke: ${stroke(color(s.stroke), s.thick)}))`
      case 'line': {
        if (s.pts.length < 2) return ''
        const way = s.flow ? flowingSegments(s.pts, s.flow) : s.isSmooth && s.pts.length > 2 ? smoothSegments(s.pts) : s.pts.slice(1).map(q => `curve.line(${point(q)})`)
        const parts = [`curve.move(${point(s.pts[0]!)})`, ...way]
        if (s.isClosed) parts.push('curve.close()')
        return `#place(curve(fill: ${fill(s.fill, s.opacity)}, stroke: ${stroke(color(s.stroke), s.thick, s.dash, true)}, ${parts.join(', ')}))`
      }
      case 'text': {
        const content = s.lines.length === 1 ? quote(s.lines[0] ?? '') : `(${s.lines.map(quote).join(', ')}).join(linebreak())`
        const weight = s.isBold ? ', weight: "bold"' : ''
        return `#place(dx: ${n(s.x)}, dy: ${n(s.y)}, box(width: ${n(s.w)}, height: ${n(s.h)}, align(${s.align} + ${s.valign ?? 'horizon'}, text(size: ${n(s.size)}, fill: rgb("${p[s.paint ?? 'ink']}")${weight}, ${content}))))`
      }
    }
  })
  return [
    `#set page(width: ${n(frame.width)}, height: ${n(frame.height)}, margin: 0pt, fill: ${p.page ? `rgb("${p.page}")` : 'none'})`,
    `#set text(font: (${FACES.map(quote).join(', ')}), size: 9pt)`,
    '#set par(leading: 0.5em)',
    ...body.filter(Boolean),
    '',
  ].join('\n')
}

// ── the source typst is handed, checked as sent ──────────────────────────────

/** Every word the typst source this mod writes may hold outside its quoted strings. */
const TYPST_WORDS = new Set(
  'set page width height margin fill none text font size par leading place dx dy rect radius stroke ellipse curve move line cubic close box align left center right top horizon bottom paint thickness dash cap weight join linebreak transparentize rgb pt em top-left top-right bottom-left bottom-right'.split(' '),
)

/**
 * Whether typst source holds only what this mod writes: text from a model
 * only inside quoted strings, and outside them none but the words above.
 * So no `read`, `import`, `include`, `image` or `eval` can come from a label.
 */
export function checkTypst(source: string): { isOk: true } | { isOk: false; why: string } {
  const bare = source.replace(/"(?:[^"\\\n]|\\.)*"/g, '""')
  if (/"[^"]/.test(bare.replace(/""/g, ''))) return { isOk: false, why: 'a string in the typst source is not closed' }
  for (const word of bare.match(/[A-Za-z_][A-Za-z0-9_-]*/g) ?? []) {
    if (!TYPST_WORDS.has(word)) return { isOk: false, why: `the typst source holds "${word}"` }
  }
  return { isOk: true }
}
