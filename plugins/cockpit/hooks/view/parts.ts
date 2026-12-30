// A plan, an answer or a Markdown file as a list of parts: Markdown text for
// the Markdown element, and pictures in between, each with what it is made
// from and what it says in words. No `$`: the splitter is tested hard.
import { chartFromMermaid, chartFromRows, chartFromVegaLite, chartScene, describeChart, parseCsv, tableAsksForChart, tableRows } from './chart'
import type { Chart, ChartResult } from './chart'
import { coverAll, spellsToken } from './cover'
import { describeDiagram, diagramScene, mermaidKind } from './graph'
import type { Graph } from './graph'
import { checkTex, estimateEm, finalMath, toUnicode, uprightWords } from './math'
import type { Check, Formula } from './math'
import { chartFromBlock, chartFromPlot } from './plot'
import type { Scene } from './scene'
import { cutText, headOf } from './text'

export type TextPart = { kind: 'text'; text: string }

export type PictureType = 'math' | 'diagram' | 'chart' | 'image'

export type PicturePart = {
  kind: 'picture'
  /** The same source makes the same id: a picture is typeset once. */
  id: string
  type: PictureType
  /** How the source is shown: `latex`, `mermaid`, `dot`, `plot`, `chart`, `csv`, `json`, or `markdown` for a table. */
  lang: string
  source: string
  /** What the picture says, for where pictures can't be drawn and for screen readers. */
  alt: string
  formulas?: Formula[]
  /** A diagram or chart laid out already: its shape is known before typst runs. */
  scene?: Scene
  /** A chart's figures, to lay it out again for a pane narrower than its scene. */
  chart?: Chart
  /** A diagram's nodes and links, to lay it out the other way where it is far too wide or too tall. */
  graph?: Graph
  /** What a drawn diagram leaves out, said under it: `subgraph boxes`. */
  skipped?: string
  /** An image's path as written, and the folder it is relative to. */
  path?: string
  /** Why it stays as source, known before anything runs. */
  why?: string
  /** The tool that would draw what this mod doesn't. */
  tool?: string
  /** Held back by a limit: more pictures of its kind than one view typesets. */
  isHeld?: boolean
}

export type Part = TextPart | PicturePart

export type Doc = {
  parts: Part[]
  /** Pictures held back by the limits, by kind. */
  held: Partial<Record<PictureType, number>>
  /** Characters of text left out past what one drawing draws. */
  cut: number
}

/** How many pictures of each kind one view typesets; the rest stay as source. */
export const PICTURE_LIMITS: Record<PictureType, number> = { math: 60, diagram: 12, chart: 12, image: 16 }

/** What one drawing draws of text (the engine's limit is 100,000 characters). */
export const MAX_TEXT = 90_000

// ── ids ──────────────────────────────────────────────────────────────────────

/** A short stable hash of a string (cyrb53), as hex: ids and cache names. */
export function hashOf(text: string): string {
  let h1 = 0xdeadbeef
  let h2 = 0x41c6ce57
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i)
    h1 = Math.imul(h1 ^ ch, 2654435761)
    h2 = Math.imul(h2 ^ ch, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0')
}

// ── text that is safe to draw ────────────────────────────────────────────────

/**
 * Markdown the element may draw: tab and newline its only control characters,
 * no bidi tricks, and none of the characters that take no room (a soft
 * hyphen, say). They are taken out, not made spaces, before credentials are
 * covered: a key split by one reads whole on screen, so it is whole here too.
 */
export function markdownSafe(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u034f\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g, '')
}

/** What one text, a plan's or an answer's, may hold in state. */
export const MAX_DOC = 200_000
/** Longer than any credential: a text is cut here, covered, and only then cut to MAX_DOC, so no key is cut in half and left showing. */
const TOKEN_MARGIN = 8192

/**
 * A text from a file, a tool or the transcript as the tab may hold it: no
 * control characters, no credentials, no more than one view draws, and how
 * much was left out. Cut before it is covered, so covering costs no more than
 * the text kept, and with a margin, so no credential is cut and left showing.
 */
export function keptText(text: string): { text: string; cut: number } {
  const head = headOf(text, MAX_DOC + TOKEN_MARGIN)
  const safe = coverAll(markdownSafe(head))
  const kept = headOf(safe, MAX_DOC)
  return { text: kept, cut: text.length - head.length + safe.length - kept.length }
}

// Unicode from a formula, made safe to stand in Markdown: its marks are escaped.
const escapeMarkdown = (text: string) => text.replace(/([\\`*_[\]<>|])/g, '\\$1')

// A code span that holds `text` whatever backticks it has.
function codeSpan(text: string): string {
  const inside = Math.max(0, ...(text.match(/`+/g) ?? []).map(r => r.length))
  const fence = '`'.repeat(inside + 1)
  return inside ? `${fence} ${text} ${fence}` : `${fence}${text}${fence}`
}

/**
 * The runs of backticks in a text, as Markdown pairs them: a run opens a code
 * span that the next run of exactly its length closes, whatever stands
 * between, a backslash or a longer run included. The answer is where the next
 * run of `n` starts at or after `from`, or -1. One pass, then a search by
 * halves for each question.
 */
function backticks(text: string): (from: number, n: number) => number {
  const byLength = new Map<number, number[]>()
  for (let i = text.indexOf('`'); i >= 0; ) {
    let n = 1
    while (text[i + n] === '`') n++
    const list = byLength.get(n)
    if (list) list.push(i)
    else byLength.set(n, [i])
    i = text.indexOf('`', i + n)
  }
  return (from, n) => {
    const list = byLength.get(n)
    if (!list) return -1
    let low = 0
    let high = list.length
    while (low < high) {
      const mid = (low + high) >> 1
      if ((list[mid] as number) < from) low = mid + 1
      else high = mid
    }
    return low < list.length ? (list[low] as number) : -1
  }
}

// A file's address set as code in a stranger's text, with a blank where a backtick would touch it. This is for
// the look: that no reader makes a link of it is the last step's doing (`breakFileAddresses`).
const fileCode = (address: string, before: string | undefined, after: string | undefined) => `${before === '`' ? ' ' : ''}${codeSpan(address)}${after === '`' ? ' ' : ''}`

// ── inline formulas ──────────────────────────────────────────────────────────

// Words in a row with no TeX in them are prose: `$5 and you have $` is money.
function isProse(content: string): boolean {
  if (/[\\^_{}=+<>|]/.test(content)) return false
  if (/^\d[\d,.]*\s/.test(content)) return true
  return /\b[A-Za-z]{2,}\s+[A-Za-z]{2,}\b/.test(content)
}

/** An inline formula is at most this long: a `$` further on closes nothing. */
const INLINE_REACH = 200

/**
 * For each position, the next `$` at or after it that may close an inline
 * formula: not escaped, after a non-space, and before neither a digit nor
 * another `$` (`the $n$th term` holds a formula). Made in two passes, so a text of forty thousand `$a`
 * costs no more than forty thousand letters (each opener once looked 200 on).
 */
function closersOf(text: string): Int32Array {
  const next = new Int32Array(text.length + 1).fill(-1)
  let backslashes = 0
  const isCloser = new Uint8Array(text.length)
  for (let k = 0; k < text.length; k++) {
    const ch = text[k] as string
    if (ch === '$' && backslashes % 2 === 0 && k > 0 && !/\s/.test(text[k - 1] as string) && !/[\p{N}$]/u.test(text[k + 1] ?? '')) isCloser[k] = 1
    backslashes = ch === '\\' ? backslashes + 1 : 0
  }
  for (let k = text.length - 1; k >= 0; k--) next[k] = isCloser[k] ? k : (next[k + 1] as number)
  return next
}

// Where an inline `$…$` that starts at `at` ends, by the table of closers; -1 when it is no formula (a price, say).
function inlineEndBy(text: string, closers: Int32Array, at: number, paragraphEnd: number): number {
  const first = text[at + 1]
  if (first === undefined || /\s/.test(first) || first === '$') return -1
  const end = closers[at + 1] as number
  if (end < 0 || end - at >= INLINE_REACH || end > paragraphEnd) return -1
  const content = text.slice(at + 1, end)
  // A name with a letter right after its second dollar is a shell's `$HOME$PATH`, not a formula with a suffix.
  if (/^[A-Za-z_][A-Za-z0-9_]/.test(content) && /\p{L}/u.test(text[end + 1] ?? '')) return -1
  return isProse(content) ? -1 : end
}

/** Where an inline `$…$` that starts at `at` ends, or -1 when it is no formula (a price, say). */
export function inlineEnd(text: string, at: number): number {
  const blank = /\n[ \t]*\n/g
  blank.lastIndex = at
  const paragraphEnd = blank.exec(text)?.index ?? text.length
  return inlineEndBy(text, closersOf(text), at, paragraphEnd)
}

// ── the splitter ─────────────────────────────────────────────────────────────

const MATH_LANGS = new Set(['math', 'latex', 'tex', 'katex'])
const DIAGRAM_LANGS = new Set(['mermaid', 'dot', 'graphviz', 'gv'])
const CHART_LANGS = new Set(['csv', 'tsv', 'vega-lite', 'vegalite', 'vl', 'plot', 'chart'])

// The text being built: its last few thousand characters in `text`, where a link's bracket is looked for and the
// last character is read, and all before them in `head`. Read as one string, a text of twenty thousand links
// would be copied whole for each of them. For the chat only formulas are looked for: `formulas` counts them.
type Builder = { parts: Part[]; head: string[]; text: string; last: string | undefined; isStranger: boolean; isChat?: boolean; formulas: number }

function pushText(b: Builder, text: string) {
  b.text += text
  if (text) b.last = text[text.length - 1]
  if (b.text.length > 8000) {
    b.head.push(b.text.slice(0, -3000))
    b.text = b.text.slice(-3000)
  }
}

function flushText(b: Builder) {
  // What follows a formula set mid-line starts with the space before it; four or more would be code.
  const text = `${b.head.join('')}${b.text}`.replace(/^\s*\n/, '').replace(/^[ \t]{1,3}(?=\S)/, '').replace(/\s+$/, '')
  if (text.trim()) b.parts.push({ kind: 'text', text })
  b.head = []
  b.text = ''
  b.last = undefined
}

const withId = (part: Omit<PicturePart, 'kind' | 'id'>): PicturePart => ({ kind: 'picture', id: hashOf(`${part.type}\u0000${part.lang}\u0000${part.path ?? ''}\u0000${part.source}`), ...part })

function pushPicture(b: Builder, part: Omit<PicturePart, 'kind' | 'id'>) {
  flushText(b)
  b.parts.push(withId(part))
}

// A formula as written, then as it would be sent: both must pass the list.
function checked(f: Formula): Check {
  const asWritten = checkTex(f.tex)
  if (!asWritten.isOk) return asWritten
  const asSent = finalMath(f)
  return asSent.isOk ? { isOk: true } : asSent
}

// A formula that latex would draw as a credential stays as source, and its source is covered too.
const COVERED: Omit<PicturePart, 'kind' | 'id'> = { type: 'math', lang: 'latex', source: '…', alt: 'a formula that spells a credential, covered', why: 'not typeset: it spells what looks like a credential' }

function mathPart(tex: string, isDisplay: boolean, source = tex): Omit<PicturePart, 'kind' | 'id'> {
  if (spellsToken(tex)) return COVERED
  const check = checked({ tex, isDisplay })
  return {
    type: 'math',
    lang: 'latex',
    source,
    alt: oneLine(source, 300),
    formulas: [{ tex, isDisplay }],
    ...(check.isOk ? {} : { why: `not typeset: ${check.why}` }),
  }
}

// One line of words for an alt or a label, cut between whole characters.
const oneLine = (text: string, max: number) => cutText(headOf(text, max * 8).replace(/\s+/g, ' ').trim(), max)

// What isn't drawn says why, and which tool would draw it where there is one.
const notDrawn = (why: string, tool?: string) => (tool ? `${why}; ${tool} would draw it` : `not drawn: ${why}`)

function chartPart(result: ChartResult, lang: string, source: string): Omit<PicturePart, 'kind' | 'id'> {
  if ('why' in result) return { type: 'chart', lang, source, alt: result.why, why: notDrawn(result.why, result.tool) }
  return { type: 'chart', lang, source, alt: oneLine(describeChart(result), 400), scene: chartScene(result), chart: result }
}

function fencedPart(lang: string, body: string): Omit<PicturePart, 'kind' | 'id'> | undefined {
  if (MATH_LANGS.has(lang)) {
    // A whole LaTeX document is no formula: only formulas are typeset.
    if (/\\documentclass|\\begin\{document\}|\\usepackage/.test(body)) return { type: 'math', lang: 'latex', source: body, alt: 'a LaTeX document', why: 'not typeset: only formulas are, not whole LaTeX documents' }
    return mathPart(body.trim(), true, body.trim())
  }
  if (DIAGRAM_LANGS.has(lang)) {
    const isMermaid = lang === 'mermaid'
    if (isMermaid && /^(pie|xychart(-beta)?)$/.test(mermaidKind(body).kind)) return chartPart(chartFromMermaid(body), 'mermaid', body)
    const laid = diagramScene(isMermaid ? 'mermaid' : 'dot', body)
    const shown = isMermaid ? 'mermaid' : 'dot'
    if ('why' in laid) return { type: 'diagram', lang: shown, source: body, alt: laid.why, why: notDrawn(laid.why, laid.tool) }
    // What the layout leaves out is said, under the picture and in its words.
    const skipped = skippedWords(laid.diagram.kind === 'other' ? [] : laid.diagram.skipped)
    const alt = oneLine(`${describeDiagram(laid.diagram)}${skipped ? `; ${skipped}` : ''}`, 400)
    return { type: 'diagram', lang: shown, source: body, alt, scene: laid.scene, ...(laid.diagram.kind === 'graph' ? { graph: laid.diagram } : {}), ...(skipped ? { skipped } : {}) }
  }
  if (CHART_LANGS.has(lang)) {
    if (lang === 'plot') return chartPart(chartFromPlot(body), 'plot', body)
    if (lang === 'chart') return chartPart(chartFromBlock(body), 'chart', body)
    if (lang === 'csv' || lang === 'tsv') return chartPart(chartFromRows(parseCsv(body)), 'csv', body)
    return chartPart(chartFromVegaLite(body), 'json', body)
  }
  // A JSON block that names vega-lite's schema is a chart too.
  if (lang === 'json' && /"\$schema"\s*:\s*"[^"]*vega-lite/.test(body)) return chartPart(chartFromVegaLite(body), 'json', body)
  return undefined
}

/** One fenced block as the picture it asks to be, or undefined for a block that is code. */
export function fencePicture(lang: string, body: string): PicturePart | undefined {
  const part = fencedPart(lang.toLowerCase(), markdownSafe(body))
  return part && withId(part)
}

/**
 * What a drawn diagram leaves out, as one line: the things it has none of
 * after `drawn without its`, and what reads as a sentence of its own
 * (`nested states are drawn flat`, `2 lines could not be read`) as written.
 */
export function skippedWords(left: readonly string[]): string | undefined {
  const things = left.filter(x => !/ (are|is|could) /.test(x))
  const said = left.filter(x => / (are|is|could) /.test(x))
  const all = [...(things.length ? [`drawn without its ${things.join(', ')}`] : []), ...said]
  return all.length ? all.join('; ') : undefined
}

// `my%20plot.png` is `my plot.png`; a path that isn't valid escaping is taken as written.
function decoded(path: string): string {
  try {
    return decodeURI(path)
  } catch {
    return path
  }
}

/** A path written in Markdown that names a file on this machine, not a page on the web. */
export function isLocalPath(path: string): boolean {
  return /^file:\/\//i.test(path) || !/^[a-z][a-z0-9+.-]*:/i.test(path)
}

// ── blocks: code is found first, and nothing in it is ever read as a formula ─

// Columns of leading space, tabs to the next stop of four.
function indentOf(line: string): number {
  let cols = 0
  for (const ch of line) {
    if (ch === ' ') cols++
    else if (ch === '\t') cols += 4 - (cols % 4)
    else break
  }
  return cols
}

// Up to `cols` columns of leading space taken off.
function dedent(line: string, cols: number): string {
  let at = 0
  let taken = 0
  while (at < line.length && taken < cols) {
    const ch = line[at]
    if (ch === ' ') taken++
    else if (ch === '\t') taken += 4 - (taken % 4)
    else break
    at++
  }
  return line.slice(at)
}

type Line = { raw: string; depth: number; rest: string }

// A line with its block quote's marks apart: `> > text` is text at depth two.
function readLine(raw: string): Line {
  const m = /^(?:[ ]{0,3}>[ ]?)+/.exec(raw)
  if (!m) return { raw, depth: 0, rest: raw }
  return { raw, depth: (m[0].match(/>/g) ?? []).length, rest: raw.slice(m[0].length) }
}

const FENCE_OPEN = /^(`{3,}|~{3,})(.*)$/
const LIST_ITEM = /^([-*+]|\d{1,9}[.)])([ \t]+|$)/

type Segment = { kind: 'prose' | 'code'; lines: string[] } | { kind: 'picture'; part: Omit<PicturePart, 'kind' | 'id'>; lines: string[] }

/**
 * The text in blocks: prose, code shown as written (every fence, closed or
 * not, and code indented four spaces), and fences that are pictures. A list's
 * indent is a list's, not code: each item's content column is kept.
 */
function blocksOf(lines: readonly string[]): Segment[] {
  const out: Segment[] = []
  const add = (kind: 'prose' | 'code', line: string) => {
    const last = out.at(-1)
    if (last && last.kind === kind) last.lines.push(line)
    else out.push({ kind, lines: [line] })
  }
  // The content columns of the list items open around the line, innermost last; and what the line before was.
  let lists: number[] = []
  let depth = 0
  let before: 'blank' | 'prose' | 'other' = 'blank'
  for (let i = 0; i < lines.length; i++) {
    const line = readLine(lines[i] as string)
    if (line.depth !== depth) {
      lists = []
      depth = line.depth
    }
    if (!line.rest.trim()) {
      add('prose', line.raw)
      before = 'blank'
      continue
    }
    const indent = indentOf(line.rest)
    while (lists.length && (lists.at(-1) as number) > indent) lists.pop()
    const base = lists.at(-1) ?? 0
    const inner = indent - base
    // Code indented four past its container, where a paragraph isn't going on.
    if (inner >= 4 && before !== 'prose') {
      let end = i
      for (let j = i; j < lines.length; j++) {
        const next = readLine(lines[j] as string)
        if (next.depth !== depth) break
        if (!next.rest.trim()) continue
        if (indentOf(next.rest) - base < 4) break
        end = j
      }
      for (let j = i; j <= end; j++) add('code', lines[j] as string)
      i = end
      before = 'other'
      continue
    }
    // A fence may open on a list marker's own line (`- \`\`\`python`): its indent is then the item's content column.
    let fenceText = inner <= 3 ? line.rest.trimStart() : ''
    let fenceIndent = indent
    if (fenceText && LIST_ITEM.test(fenceText)) {
      const columns: number[] = []
      let rest = fenceText
      let column = indent
      for (let m = LIST_ITEM.exec(rest); m && m[2] && columns.length < 8; m = LIST_ITEM.exec(rest)) {
        column += (m[1] as string).length + Math.max(1, Math.min(4, indentOf(m[2])))
        columns.push(column)
        rest = rest.slice(m[0].length)
      }
      if (FENCE_OPEN.test(rest)) {
        fenceText = rest
        fenceIndent = column
        lists.push(...columns)
      }
    }
    const fence = fenceText ? FENCE_OPEN.exec(fenceText) : null
    // Backticks can't stand in a backtick fence's info string: then it is a code span.
    if (fence && !(fence[1]?.startsWith('`') && fence[2]?.includes('`'))) {
      const marker = fence[1] as string
      const lang = (/^[^\s{]*/.exec((fence[2] ?? '').trim())?.[0] ?? '').toLowerCase()
      let close = -1
      let end = lines.length
      // The content column of the list item the fence stands in, if it stands in one.
      const column = lists.at(-1) ?? 0
      for (let j = i + 1; j < lines.length; j++) {
        const next = readLine(lines[j] as string)
        // A quote that ends ends its fence, and so does a list item: a line that stands left of the item's content is no longer in it.
        if (next.depth < depth || (column > 0 && next.depth === depth && next.rest.trim() !== '' && indentOf(next.rest) < column)) {
          end = j
          break
        }
        const m = /^[ \t]*(`{3,}|~{3,})[ \t]*$/.exec(next.rest)
        if (next.depth === depth && m && m[1]![0] === marker[0] && m[1]!.length >= marker.length) {
          close = j
          break
        }
      }
      // An unclosed fence is code to its end: a picture of half a diagram is no picture.
      if (close < 0) {
        for (let j = i; j < end; j++) add('code', lines[j] as string)
        i = end - 1
        before = 'other'
        continue
      }
      const body = lines
        .slice(i + 1, close)
        .map(l => dedent(readLine(l).rest, fenceIndent))
        .join('\n')
      const picture = fencedPart(lang, body)
      if (picture) out.push({ kind: 'picture', part: picture, lines: lines.slice(i, close + 1) })
      else for (let j = i; j <= close; j++) add('code', lines[j] as string)
      i = close
      before = 'other'
      continue
    }
    const item = LIST_ITEM.exec(line.rest.trimStart())
    if (item) lists.push(indent + (item[1] as string).length + Math.max(1, Math.min(4, indentOf(item[2] ?? ' '))))
    add('prose', line.raw)
    before = /^\s*#{1,6}(\s|$)/.test(line.rest) ? 'other' : 'prose'
  }
  return out
}

/**
 * A text in parts. `isStranger` is for a file's text, which anyone may have
 * written: its links to files are taken out, their words and addresses left
 * as text, since a click on one would open a file, or run a program, on this
 * machine. Answers and plans are Claude's own words, drawn as the chat draws them.
 */
export function splitDocument(markdown: string, options: { isStranger?: boolean } = {}): Doc {
  const b: Builder = { parts: [], head: [], text: '', last: undefined, isStranger: options.isStranger === true, formulas: 0 }
  for (const segment of blocksOf(markdownSafe(markdown).split('\n'))) {
    if (segment.kind === 'picture') {
      // The fence's indent stays with the text after it, so a list reads on.
      pushPicture(b, segment.part)
      continue
    }
    if (b.text || b.head.length) pushText(b, '\n')
    if (segment.kind === 'code') pushText(b, segment.lines.join('\n'))
    else scanBlock(b, segment.lines.join('\n'))
  }
  flushText(b)
  // A credential the splitting made whole (an inline formula's text) is covered as it will be drawn.
  // In a stranger's text every `file:` is broken last of all, once nothing more is put together or taken out.
  const parts = b.parts.map(p => (p.kind === 'text' ? { kind: 'text' as const, text: b.isStranger ? breakFileAddresses(coverAll(p.text)) : coverAll(p.text) } : p))
  return limit(parts)
}

/** A formula the chat can draw, or undefined for one that stays as it was written. */
const chatFormula = (tex: string, isDisplay: boolean) => !spellsToken(tex) && !tex.includes('```') && checked({ tex, isDisplay }).isOk

/**
 * A reply as the chat draws it: a display formula as a ```math block, which
 * is drawn as a picture in its place; an inline one in Unicode where that says
 * the same, else in code with its picture under the paragraph. The very same
 * string where there is no formula, and every block without one as written:
 * whatever else the chat's own Markdown does is left to it. Where no picture
 * can be drawn, nothing is said twice: Unicode where it says the same, else
 * the formula as code.
 */
export function chatText(markdown: string, hasPictures = true): string {
  if (!/\$|\\[([]/.test(markdown)) return markdown
  let isChanged = false
  const out: string[] = []
  for (const segment of blocksOf(markdown.replace(/\r\n?/g, '\n').split('\n'))) {
    const raw = segment.lines.join('\n')
    // A quote's marks stand on each of its lines: a formula can't be taken out of one.
    if (segment.kind !== 'prose' || !/\$|\\[([]/.test(raw) || segment.lines.some(l => readLine(l).depth > 0)) {
      out.push(raw)
      continue
    }
    const b: Builder = { parts: [], head: [], text: '', last: undefined, isStranger: false, isChat: true, formulas: 0 }
    scanBlock(b, raw)
    if (!b.formulas) {
      out.push(raw)
      continue
    }
    flushText(b)
    isChanged = true
    // A group of inline ones that can't be set together stays in the text alone, as the code it is there.
    const blocks = b.parts.flatMap(p => {
      if (p.kind === 'text') return [p.text]
      const formula = p.formulas?.[0]
      if (!formula || p.why || (!hasPictures && !formula.isDisplay)) return []
      const said = hasPictures ? undefined : (toUnicode(formula.tex) ?? toUnicode(formula.tex, true))
      return [said === undefined ? `\`\`\`math\n${formula.tex}\n\`\`\`` : italicLetters(escapeMarkdown(said), formula.tex)]
    })
    // Blank lines before and after it stay: they part its paragraphs from the blocks around.
    out.push(`${/^\s*\n/.test(raw) ? '\n' : ''}${blocks.join('\n\n')}${/\n\s*$/.test(raw) ? '\n' : ''}`)
  }
  return isChanged ? out.join('\n') : markdown
}

// `file:` in any spelling that a reader of Markdown or of addresses takes for it: each letter as itself in either
// case or as a character reference, and between them what those readers drop: a backslash, tabs, line ends and
// their references. No repeat stands inside another, so a long text is read once.
const asLetter = (small: string) => {
  const codes = [small.charCodeAt(0), small.toUpperCase().charCodeAt(0)]
  return `(?:${small}|&#0{0,6}(?:${codes.join('|')});?|&#x0{0,5}(?:${codes.map(c => c.toString(16)).join('|')});?)`
}
const DROPPED = '(?:[\\\\\\t\\r\\n]|&#0{0,6}(?:9|10|13);?|&#x0{0,5}[9ad];?|&tab;|&newline;)*'
const FILE_SCHEME = new RegExp(`${asLetter('f')}(?=(${DROPPED}${asLetter('i')}${DROPPED}${asLetter('l')}${DROPPED}${asLetter('e')}${DROPPED}(?::|&#0{0,6}58;?|&#x0{0,5}3a;?|&colon;)))`, 'gi')

/**
 * A finished text in which no reader finds a `file:` address: one unseen sign
 * (a word joiner) behind the `f`, wherever the word stands before something.
 * The last step for a stranger's text. It asks nothing of Markdown, since its
 * readers differ in their corners, and makes no exception for code: what one
 * takes for code another takes for a link. Nothing changes on screen, and an
 * address copied from there holds the sign.
 */
export function breakFileAddresses(text: string): string {
  return text.replace(FILE_SCHEME, (f: string, rest: string, at: number) => {
    const before = text[at - 1] ?? ''
    const next = text[at + f.length + rest.length] ?? ' '
    // `profile:x`, `Dockerfile:12` are words, and `file: notes.md` is prose.
    const isWord = /[\p{L}\p{N}]/u.test(before) && next !== '/'
    return isWord || (/\s/.test(next) && before !== '<') ? f : `${f}\u2060`
  })
}

/**
 * Where each needle is next, for a scan that only moves forward: the last
 * answer is kept, so a text of fifty thousand `$$` or unclosed `\[` costs one
 * pass, not a search from each of them to the end.
 */
function finder(text: string) {
  const last = new Map<string, { from: number; at: number }>()
  return (needle: string, from: number): number => {
    let found = last.get(needle)
    if (!found || (found.at >= 0 && found.at < from) || from < found.from) {
      found = { from, at: text.indexOf(needle, from) }
      last.set(needle, found)
    }
    return found.at
  }
}

// At the start of its line, past a list's or a quote's marks: walked back, not matched against all before it.
function isAtLineStart(text: string, at: number): boolean {
  let k = at - 1
  while (k >= 0 && ' \t>*+-'.includes(text[k] as string)) k--
  return k < 0 || text[k] === '\n'
}

const BLANKS = /\n(?:[ \t]*\n)+/y
const LINK_DESTINATION = /\]\(\s*(<[^<>\n]{0,2000}>|[^\s()<>]{0,2000}(?:\([^\s()]{0,500}\)[^\s()<>]{0,500})*)(?:\s+(?:"[^"\n]{0,300}"|'[^'\n]{0,300}'|\([^()\n]{0,300}\)))?\s*\)/y
const REFERENCE = / {0,3}\[(?!\^)[^\]\n]{1,999}\]:[ \t]*(<[^<>\n]{0,2000}>|\S{1,2000})[^\n]*/y
const ADDRESS = /([ \t]*)(<[^<>\n`]{0,2000}>|[^\s`]{1,2000})/y
const LIST_MARK = /(?:[-*+]|\d{1,9}[.)])(?=[ \t])/y
const DEFINED = /[ \t]*(<[^<>\n]{0,2000}>|[^\s<]\S{0,1999})(?:[ \t]+(?:"[^"\n]{0,300}"|'[^'\n]{0,300}'|\([^()\n]{0,300}\)))?[ \t]*(?=\n|$)/y

/**
 * A link's definition in a stranger's text, where a line starts with one:
 * also behind a quote's or a list's marks, where Markdown finds them too, and
 * with escaped brackets in its label. Kept as written only when all of it is
 * read (an address, perhaps a title, the line's end) and the address leads to
 * no file. Otherwise its `[` is escaped, so that it defines nothing, and the
 * rest of the line is read on as text. Undefined where no definition starts.
 */
function strangersDefinition(text: string, at: number): { text: string; end: number } | undefined {
  let p = at
  // However deep the marks go: one pass over the line's start.
  for (;;) {
    while (text[p] === ' ' || text[p] === '\t') p++
    if (text[p] === '>') {
      p++
      continue
    }
    const mark = stick(LIST_MARK, text, p)
    if (!mark) break
    p += mark[0].length
  }
  if (text[p] !== '[' || text[p + 1] === '^') return undefined
  const escaped = { text: `${text.slice(at, p)}\\[`, end: p + 1 }
  let k = p + 1
  for (; k < p + 1000; k++) {
    const ch = text[k]
    if (ch === undefined || ch === '[') return undefined
    // A label goes on over the end of a line, and a blank line ends it.
    if (ch === '\n') {
      let next = k + 1
      while (next < p + 1000 && (text[next] === ' ' || text[next] === '\t')) next++
      if (text[next] === '\n' || text[next] === undefined) return undefined
    }
    if (ch === '\\') k++
    else if (ch === ']') break
  }
  // A label longer than is read here: what can't be read whole defines nothing.
  if (k >= p + 1000) return escaped
  if (text[k] !== ']' || text[k + 1] !== ':' || !text.slice(p + 1, k).trim()) return undefined
  const defined = stick(DEFINED, text, k + 2)
  if (defined && !leadsToFile(defined[1] ?? '')) return { text: text.slice(at, k + 2 + defined[0].length), end: k + 2 + defined[0].length }
  // An address that leads to a file is set as code as well.
  const address = stick(ADDRESS, text, k + 2)
  if (address && leadsToFile(address[2] ?? '')) return { text: `${escaped.text}${text.slice(p + 1, k + 2)}${address[1]}${fileCode((address[2] ?? '').replace(/^<|>$/g, ''), undefined, text[k + 2 + address[0].length])}`, end: k + 2 + address[0].length }
  return escaped
}

/**
 * Where the code span that a run of `n` backticks at `at` opens ends, past its
 * closing run, or -1 where it opens none before `limit`, its paragraph's end.
 */
function codeSpanEnd(at: number, n: number, closeOf: (from: number, n: number) => number, limit: number): number {
  const close = closeOf(at + n, n)
  return close < 0 || close >= limit ? -1 : close + n
}

const BARE_FILE = /file:[^\s<>`]{1,2000}/iy

/**
 * Whether a link's address, as written, may lead to a file on this machine:
 * read as Markdown reads it, with backslashes and character references taken
 * out, without case, and yes where its scheme can't be told (an entity this
 * doesn't know). An address on the web, a relative path or an anchor is none:
 * the Markdown element draws anything but `http:`, `https:` and `file:` as text.
 */
export function leadsToFile(written: string): boolean {
  const raw = written.replace(/^<|>$/g, '')
  if (/^https?:\/\//i.test(raw)) return false
  let isUnknown = false
  const read = raw
    .replace(/\\([!-/:-@[-`{-~])/g, '$1')
    .replace(/&(#[0-9]{1,7}|#[xX][0-9a-fA-F]{1,6}|[A-Za-z][A-Za-z0-9]{1,31});/g, (whole, body: string) => {
      if (body[0] !== '#') {
        const named = LINK_ENTITIES[body]
        if (named !== undefined) return named
        isUnknown = true
        return '\ufffd'
      }
      const code = body[1] === 'x' || body[1] === 'X' ? Number.parseInt(body.slice(2), 16) : Number.parseInt(body.slice(1), 10)
      return code > 0 && code < 0x110000 ? String.fromCodePoint(code) : whole
    })
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0020]/g, '')
    .toLowerCase()
  const colon = read.indexOf(':')
  const scheme = colon < 0 ? read : read.slice(0, colon)
  if (read.startsWith('file:')) return true
  // An entity in what would be the scheme: what it spells there isn't known, so it is taken for the worst.
  return isUnknown && scheme.includes('\ufffd')
}

// The named entities an address is likely to hold; any other is one this doesn't know.
const LINK_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", colon: ':', sol: '/', period: '.', Tab: '\t', NewLine: '\n', nbsp: '\u00a0' }

// The `[` that opens the link whose `](` the scan stands at, taken out of the text built so far: the words stay.
function unlink(b: Builder) {
  let depth = 0
  for (let k = b.text.length - 1; k >= 0 && b.text.length - k < 2000; k--) {
    const ch = b.text[k]
    const isEscaped = b.text[k - 1] === '\\' && b.text[k - 2] !== '\\'
    if (isEscaped) continue
    if (ch === ']') depth++
    else if (ch === '[') {
      if (depth === 0) {
        b.text = b.text.slice(0, k) + b.text.slice(k + 1)
        b.last = b.text.at(-1) ?? b.head.at(-1)?.at(-1)
        return
      }
      depth--
    }
  }
}
const AUTOLINK = /<[A-Za-z][A-Za-z0-9+.-]{1,31}:[^\s<>]{0,2000}>/y
const BARE_URL = /(?:https?:\/\/|www\.)[^\s<]{0,2000}/y
const IMAGE = /!\[([^\]\n]{0,300})\]\(\s*(?:<([^<>\n]{1,1000})>|([^\s()<>]{1,1000}(?:\([^\s()]{0,200}\)[^\s()<>]{0,200})*))(?:\s+"[^"\n]{0,300}")?\s*\)/y

const LONG_IMAGE = /!\[([^\]\n]{0,300})\]\(\s*([^\s()<>]{1001,400000})\s*\)/y

// The signs a backslash escapes in Markdown, but for `(` and `[`, which open a formula behind one.
const ESCAPED = /^[!-'*-/:-@\\\]^_`{-~)]$/

const stick = (re: RegExp, text: string, at: number) => {
  re.lastIndex = at
  return re.exec(text)
}

// Text between code blocks: paragraphs, with display formulas, inline ones,
// local pictures and tables that ask to be charts. Links, addresses and
// comments are passed as written: a `$` in an address is part of it.
function scanBlock(b: Builder, text: string) {
  const findNear = finder(text)
  const closers = closersOf(text)
  const closeOf = backticks(text)
  // Where the line that holds `at` starts, for positions asked in rising order: each line's end is passed once.
  let line = { start: 0, next: text.indexOf('\n') }
  const lineStart = (at: number) => {
    while (line.next >= 0 && line.next < at) line = { start: line.next + 1, next: text.indexOf('\n', line.next + 1) }
    return line.start
  }
  let breakAt = { from: -1, at: -1 }
  // Where the paragraph that holds `at` ends: the next blank line, found once for all of it.
  const paragraphEnd = (at: number) => {
    if (at < breakAt.from || at > breakAt.at) {
      const blank = /\n[ \t]*\n/g
      blank.lastIndex = at
      breakAt = { from: at, at: blank.exec(text)?.index ?? text.length }
    }
    return breakAt.at
  }
  let leftovers: string[] = []
  let images: { path: string; alt: string; isTooLong?: boolean }[] = []
  let paragraphStart = 0
  const endParagraph = (end: number) => {
    const raw = text.slice(paragraphStart, end)
    const rows = raw.split('\n').filter(l => l.trim())
    const isTable = rows.length >= 3 && rows.every(l => l.trim().startsWith('|')) && /^\s*\|?\s*:?-{2,}/.test(rows[1] ?? '')
    const extras: Omit<PicturePart, 'kind' | 'id'>[] = []
    for (let k = 0; k < leftovers.length; k += 4) {
      const group = leftovers.slice(k, k + 4)
      const joined = group.join(' \\qquad ')
      if (spellsToken(joined)) {
        extras.push(COVERED)
        continue
      }
      const check = checked({ tex: joined, isDisplay: false })
      extras.push({
        type: 'math',
        lang: 'latex',
        source: group.map(g => `$${g}$`).join('   '),
        alt: oneLine(group.join('  ·  '), 300),
        formulas: [{ tex: joined, isDisplay: false }],
        ...(check.isOk ? {} : { why: `not typeset: ${check.why}` }),
      })
    }
    for (const image of images) {
      if (image.isTooLong) extras.push({ type: 'image', lang: 'image', source: cutText(image.path, 200), alt: image.alt || cutText(image.path, 80), path: image.path, why: 'not drawn: its path is longer than any file can have' })
      else extras.push({ type: 'image', lang: 'image', source: image.path, alt: image.alt || image.path, path: image.path.replace(/^file:\/\//i, '') })
    }
    if (isTable && !b.isChat && tableAsksForChart(rows)) {
      const result = chartFromRows(tableRows(rows))
      if (!('why' in result)) extras.push({ type: 'chart', lang: 'markdown', source: rows.join('\n'), alt: oneLine(describeChart(result), 400), scene: chartScene(result), chart: result })
    }
    for (const extra of extras) pushPicture(b, extra)
    leftovers = []
    images = []
  }
  let i = 0
  while (i < text.length) {
    const ch = text[i] as string
    if (ch === '`') {
      const run = /^`+/.exec(text.slice(i, i + 1000))![0]
      const end = codeSpanEnd(i, run.length, closeOf, paragraphEnd(i))
      // A code span: nothing in it is a formula.
      if (end > 0) {
        pushText(b, text.slice(i, end))
        i = end
      } else {
        pushText(b, run)
        i += run.length
      }
      continue
    }
    if (ch === '\n') {
      const blank = stick(BLANKS, text, i)
      if (blank) {
        endParagraph(i)
        // The blank run as written: the next line keeps its indent, so a list stays a list.
        pushText(b, blank[0])
        i += blank[0].length
        paragraphStart = i
        continue
      }
    }
    // A link's definition, at the start of a line: its address is passed as written.
    if (i === 0 || text[i - 1] === '\n') {
      if (b.isStranger) {
        // A stranger's is kept only when it is read to its end and leads to no file; any other is no definition at all.
        const definition = strangersDefinition(text, i)
        if (definition) {
          pushText(b, definition.text)
          i = definition.end
          continue
        }
      } else {
        const reference = stick(REFERENCE, text, i)
        if (reference) {
          pushText(b, reference[0])
          i += reference[0].length
          continue
        }
      }
    }
    // A backslash and the sign after it are one sign, written: two backslashes are one, and an escaped backtick
    // opens no code. (`\(` and `\[` open a formula, further down.)
    if (ch === '\\' && ESCAPED.test(text[i + 1] ?? '')) {
      pushText(b, text.slice(i, i + 2))
      i += 2
      continue
    }
    if (ch === ']' && text[i + 1] === '(') {
      const link = stick(LINK_DESTINATION, text, i)
      if (link && !(b.isStranger && leadsToFile(link[1] ?? ''))) {
        pushText(b, link[0])
        i += link[0].length
        continue
      }
      if (b.isStranger) {
        // The link's words, then its address as text; one this can't read to its end is no link either.
        if (link) {
          unlink(b)
          pushText(b, ` (${fileCode((link[1] ?? '').replace(/^<|>$/g, ''), undefined, undefined)})`)
          i += link[0].length
        } else {
          pushText(b, ']\\(')
          i += 2
        }
        continue
      }
    }
    if (ch === '<') {
      if (!b.isStranger && text.startsWith('<!--', i)) {
        const end = findNear('-->', i + 4)
        if (end >= 0) {
          pushText(b, text.slice(i, end + 3))
          i = end + 3
          continue
        }
      }
      const auto = stick(AUTOLINK, text, i)
      if (auto) {
        pushText(b, b.isStranger && leadsToFile(auto[0]) ? fileCode(auto[0].slice(1, -1), b.last, text[i + auto[0].length]) : auto[0])
        i += auto[0].length
        continue
      }
    }
    // A bare `file:` address in a stranger's text: as code, so nothing makes a link of it.
    if (b.isStranger && (ch === 'f' || ch === 'F') && !/[\p{L}\p{N}]/u.test(text[i - 1] ?? '')) {
      const bare = stick(BARE_FILE, text, i)
      if (bare) {
        pushText(b, fileCode(bare[0], b.last, text[i + bare[0].length]))
        i += bare[0].length
        continue
      }
    }
    if ((ch === 'h' || ch === 'w') && !/[\p{L}\p{N}]/u.test(text[i - 1] ?? '')) {
      const url = stick(BARE_URL, text, i)
      if (url) {
        pushText(b, url[0])
        i += url[0].length
        continue
      }
    }
    if (text.startsWith('$$', i) || text.startsWith('\\[', i)) {
      const isDollar = ch === '$'
      const end = findNear(isDollar ? '$$' : '\\]', i + 2)
      const content = end < 0 || end > paragraphEnd(i) ? '' : text.slice(i + 2, end)
      const isFormula = content.trim() && (isDollar || isAtLineStart(text, i) || /[\\^_=]/.test(content)) && !(b.isChat && !chatFormula(content.trim(), true))
      if (isFormula) {
        b.formulas++
        endParagraph(i)
        pushPicture(b, mathPart(content.trim(), true))
        i = end + 2
        paragraphStart = i
        continue
      }
      pushText(b, text.slice(i, i + 2))
      i += 2
      continue
    }
    if (text.startsWith('\\(', i)) {
      const end = findNear('\\)', i + 2)
      const content = end < 0 || end > paragraphEnd(i) ? '' : text.slice(i + 2, end)
      if (content.trim() && !(b.isChat && !chatFormula(content, false))) {
        b.formulas++
        pushText(b, inlineFormula(content, leftovers))
        i = end + 2
        continue
      }
    }
    if (ch === '$') {
      const end = inlineEndBy(text, closers, i, paragraphEnd(i))
      // A table's cells are read each on its own: a dollar in one never pairs with one in the next.
      if (end > 0 && !(/(^|[^\\])\|/.test(text.slice(i + 1, end)) && /^[ \t>]*\|/.test(text.slice(lineStart(i), i + 1)))) {
        const tex = text.slice(i + 1, end)
        if (b.isChat && !chatFormula(tex, false)) pushText(b, text.slice(i, end + 1))
        else {
          b.formulas++
          pushText(b, inlineFormula(tex, leftovers))
        }
        i = end + 1
        continue
      }
    }
    if (ch === '!' && text[i + 1] === '[' && !b.isChat) {
      const m = stick(IMAGE, text, i)
      const path = m ? (m[2] ?? m[3] ?? '') : ''
      if (m && isLocalPath(path)) {
        // In pointy brackets a path may hold spaces, and is taken as written.
        images.push({ alt: m[1] ?? '', path: m[2] !== undefined ? path : decoded(path) })
        // In the middle of a sentence its words stay where it stood: `see … below` still reads.
        // Read outwards from it to the first thing that isn't blank: a search for the line's ends would cross a
        // text of one long line once for each picture.
        let left = i - 1
        while (left >= 0 && (text[left] === ' ' || text[left] === '\t')) left--
        let right = i + m[0].length
        while (text[right] === ' ' || text[right] === '\t') right++
        const isAlone = (left < 0 || text[left] === '\n') && (right >= text.length || text[right] === '\n')
        if (!isAlone) pushText(b, escapeMarkdown(m[1] || 'the picture below'))
        i += m[0].length
        continue
      }
      // A path longer than any file can have: said, and drawn cut, before any program is started with it.
      const long = m ? null : stick(LONG_IMAGE, text, i)
      if (long && isLocalPath((long[2] ?? '').slice(0, 40))) {
        images.push({ alt: long[1] ?? '', path: long[2] ?? '', isTooLong: true })
        i += long[0].length
        continue
      }
    }
    pushText(b, ch)
    i++
  }
  endParagraph(text.length)
}

// Letters that stand for something are set in italics, as in a book: `ax²`, `μ`. The formula's words (`sin`, `if`) stay upright.
function italicLetters(text: string, tex: string): string {
  const upright = uprightWords(tex)
  return text.replace(/[A-Za-z\u03b1-\u03c9][A-Za-z\u03b1-\u03c9\u0300-\u036f\u20d7]*/g, run => (upright.has(run) ? run : `*${run}*`))
}

// An inline formula as Unicode when that is faithful; else as near as characters
// come, or as written in code, with the picture kept for below the paragraph.
function inlineFormula(tex: string, leftovers: string[]): string {
  const text = toUnicode(tex)
  if (text !== undefined) return italicLetters(escapeMarkdown(text), tex)
  leftovers.push(tex.trim())
  const loose = toUnicode(tex, true)
  return loose === undefined ? codeSpan(tex.trim()) : italicLetters(escapeMarkdown(loose), tex)
}

// The limits: what passes them stays as source, counted.
function limit(parts: Part[]): Doc {
  const seen: Partial<Record<PictureType, number>> = {}
  const held: Partial<Record<PictureType, number>> = {}
  let chars = 0
  let cut = 0
  const out: Part[] = []
  for (const part of parts) {
    if (part.kind === 'text') {
      const room = MAX_TEXT - chars
      if (room <= 0) {
        cut += part.text.length
        continue
      }
      if (part.text.length > room) {
        const kept = cutText(part.text, room)
        cut += part.text.length - kept.length + 1
        out.push({ kind: 'text', text: kept })
        chars = MAX_TEXT
        continue
      }
      chars += part.text.length
      out.push(part)
      continue
    }
    chars += Math.min(part.source.length, 2000)
    const n = (seen[part.type] = (seen[part.type] ?? 0) + 1)
    if (n > PICTURE_LIMITS[part.type] && !part.why) {
      held[part.type] = (held[part.type] ?? 0) + 1
      out.push({ ...part, isHeld: true })
    } else out.push(part)
  }
  return { parts: out, held, cut }
}

// ── how tall things come out ─────────────────────────────────────────────────

/**
 * Rows a Markdown text takes at a width, roughly: the engine wraps it, so
 * this only decides which pictures are near enough to the view to draw.
 */
export function estimateRows(text: string, width: number): number {
  const cols = Math.max(10, width)
  let rows = 0
  let isCode = false
  for (const line of text.split('\n')) {
    if (/^\s*(`{3,}|~{3,})/.test(line)) {
      isCode = !isCode
      rows += 1
      continue
    }
    if (!line.trim()) {
      rows += 1
      continue
    }
    const len = [...line].length
    rows += isCode || line.trim().startsWith('|') ? 1 : Math.max(1, Math.ceil(len / cols))
    if (/^#{1,6}\s/.test(line)) rows += 1
  }
  return rows
}

/** How tall a formula picture will be before it is typeset, in ems (rows per em are set by the drawing). */
export function formulaEm(part: PicturePart): number {
  const f = part.formulas?.[0]
  return f ? estimateEm(f.tex, f.isDisplay) : 1.6
}
