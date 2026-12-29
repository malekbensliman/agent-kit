// Two small languages for charts in an answer. A ```plot block holds functions
// of x, worked out here by a reader of its own (nothing a model wrote is ever
// run as code); a ```chart block holds rows of data under a few head lines.
// Both read well as text, for where they aren't drawn. No `$`.
import type { Chart, ChartResult } from './chart'
import { chartFromRows, parseCsv, pieChart, readDate, readNumber, tableRows } from './chart'
import { headOf } from './text'

// ── expressions ──────────────────────────────────────────────────────────────

type Names = Record<string, number>
/** An expression ready to be worked out for the names' values. */
type Work = (names: Names) => number

export const EXPRESSION_LIMITS = { characters: 500, nested: 40 }

const LANCZOS = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7]

function gamma(x: number): number {
  if (x < 0.5) return Math.PI / (Math.sin(Math.PI * x) * gamma(1 - x))
  const t = x + 6.5
  const sum = LANCZOS.reduce((s, c, i) => (i ? s + c / (x - 1 + i) : c), 0)
  return Math.sqrt(2 * Math.PI) * t ** (x - 0.5) * Math.exp(-t) * sum
}

// The error function by its series near nothing, by its continued fraction far out.
function erf(x: number): number {
  const a = Math.abs(x)
  if (a > 6) return Math.sign(x)
  if (a < 2.5) {
    let term = a
    let sum = a
    for (let n = 1; n < 80 && Math.abs(term) > 1e-17; n++) sum += (term *= (-a * a) / n) / (2 * n + 1)
    return (Math.sign(x) * 2 * sum) / Math.sqrt(Math.PI)
  }
  let f = 0
  for (let n = 60; n > 0; n--) f = (n / 2) / (a + f)
  return Math.sign(x) * (1 - Math.exp(-a * a) / ((a + f) * Math.sqrt(Math.PI)))
}

type Fn = { least: number; most: number; of: (...a: number[]) => number }
const one = (of: (x: number) => number): Fn => ({ least: 1, most: 1, of })

const FUNCTIONS: Record<string, Fn> = {
  exp: one(Math.exp), sqrt: one(Math.sqrt), cbrt: one(Math.cbrt), abs: one(Math.abs), sign: one(Math.sign), sgn: one(Math.sign),
  floor: one(Math.floor), ceil: one(Math.ceil), round: one(Math.round),
  sin: one(Math.sin), cos: one(Math.cos), tan: one(Math.tan), sec: one(x => 1 / Math.cos(x)), csc: one(x => 1 / Math.sin(x)), cot: one(x => 1 / Math.tan(x)),
  asin: one(Math.asin), acos: one(Math.acos), atan: one(Math.atan), arcsin: one(Math.asin), arccos: one(Math.acos), arctan: one(Math.atan),
  sinh: one(Math.sinh), cosh: one(Math.cosh), tanh: one(Math.tanh),
  // As in every programming language, `log` is the natural one.
  ln: one(Math.log), log: one(Math.log), log10: one(Math.log10), log2: one(Math.log2),
  gamma: one(gamma), erf: one(erf), sigmoid: one(x => 1 / (1 + Math.exp(-x))), relu: one(x => Math.max(0, x)),
  atan2: { least: 2, most: 2, of: Math.atan2 },
  mod: { least: 2, most: 2, of: (a, b) => a - b * Math.floor(a / b) },
  pow: { least: 2, most: 2, of: Math.pow },
  min: { least: 1, most: 9, of: Math.min },
  max: { least: 1, most: 9, of: Math.max },
  if: { least: 3, most: 3, of: (is, a, b) => (is ? a! : b!) },
  normpdf: { least: 1, most: 3, of: (x, m = 0, s = 1) => Math.exp(-(((x! - m) / s) ** 2) / 2) / (s * Math.sqrt(2 * Math.PI)) },
  normcdf: { least: 1, most: 3, of: (x, m = 0, s = 1) => (1 + erf((x! - m) / (s * Math.SQRT2))) / 2 },
}

const CONSTANTS: Names = { pi: Math.PI, 'π': Math.PI, tau: 2 * Math.PI, 'τ': 2 * Math.PI, e: Math.E }

type Token = { kind: 'number'; value: number } | { kind: 'name'; name: string } | { kind: 'sign'; sign: string }

class Unread extends Error {}

function tokensOf(text: string): Token[] {
  const source = text
    .replace(/[−–]/g, '-')
    .replace(/[·×∗⋅]/g, '*')
    .replace(/÷/g, '/')
    .replace(/²/g, '^2')
    .replace(/³/g, '^3')
    .replace(/≤/g, '<=')
    .replace(/≥/g, '>=')
    .replace(/\*\*/g, '^')
  const out: Token[] = []
  const each = /\s*(?:(\d+(?:\.\d*)?(?:[eE][-+]?\d+)?|\.\d+(?:[eE][-+]?\d+)?)|([\p{L}_][\p{L}\p{N}_]*)|(<=|>=|==|!=|[-+*/^(),<>|√!?:]))/uy
  while (each.lastIndex < source.length) {
    const from = each.lastIndex
    const m = each.exec(source)
    if (!m) {
      if (!source.slice(from).trim()) break
      throw new Unread(`"${headOf(source.slice(from).trim(), 12)}" can't be read in a formula`)
    }
    if (m[1] !== undefined) out.push({ kind: 'number', value: Number(m[1]) })
    else if (m[2] !== undefined) out.push({ kind: 'name', name: m[2] })
    else out.push({ kind: 'sign', sign: m[3]! })
  }
  return out
}

/** A formula in `x` and the names given, ready to work out, or why it can't be read. */
export function readExpression(text: string, names: readonly string[]): Work | { why: string } {
  if (text.length > EXPRESSION_LIMITS.characters) return { why: `a formula longer than ${EXPRESSION_LIMITS.characters} characters` }
  try {
    const tokens = tokensOf(text)
    if (!tokens.length) return { why: 'an empty formula' }
    let at = 0
    let depth = 0
    // Bars open around what is being read: the next one closes. A bracket starts over.
    let bars = 0
    const sign = (...signs: string[]) => {
      const t = tokens[at]
      return t?.kind === 'sign' && signs.includes(t.sign) ? t.sign : undefined
    }
    const take = (...signs: string[]) => {
      const s = sign(...signs)
      if (s !== undefined) at++
      return s
    }
    const close = () => {
      if (!take(')')) throw new Unread('a bracket is not closed')
    }
    /** As in a program: this, or by a test one of two. */
    const chosen = (): Work => {
      const is = compared()
      if (!take('?')) return is
      if (++depth > EXPRESSION_LIMITS.nested) throw new Unread(`choices nested more than ${EXPRESSION_LIMITS.nested} deep`)
      const a = chosen()
      if (!take(':')) throw new Unread('a choice needs both its sides: x > 0 ? 1 : 0')
      const b = chosen()
      depth--
      return n => (is(n) ? a(n) : b(n))
    }
    const compared = (): Work => {
      if (++depth > EXPRESSION_LIMITS.nested) throw new Unread(`brackets nested more than ${EXPRESSION_LIMITS.nested} deep`)
      const a = summed()
      const s = take('<=', '>=', '==', '!=', '<', '>')
      depth--
      if (!s) return a
      const b = summed()
      const is: Record<string, (p: number, q: number) => boolean> = { '<=': (p, q) => p <= q, '>=': (p, q) => p >= q, '==': (p, q) => p === q, '!=': (p, q) => p !== q, '<': (p, q) => p < q, '>': (p, q) => p > q }
      return n => (is[s]!(a(n), b(n)) ? 1 : 0)
    }
    const summed = (): Work => {
      let left = multiplied()
      for (let s = take('+', '-'); s; s = take('+', '-')) {
        const [a, b] = [left, multiplied()]
        left = s === '+' ? n => a(n) + b(n) : n => a(n) - b(n)
      }
      return left
    }
    const multiplied = (): Work => {
      let left = signed()
      let isAfterDivision = false
      for (;;) {
        const s = take('*', '/')
        const next = tokens[at]
        // Two things side by side are multiplied: 2x, 3(x + 1), x sin(x).
        const isBeside = !s && next !== undefined && (next.kind !== 'sign' || next.sign === '(' || next.sign === '√' || (next.sign === '|' && !bars))
        if (!s && !isBeside) return left
        // Is a/bc over b, or over bc? Nobody can tell: whoever wrote it is asked to say.
        if (isBeside && isAfterDivision) throw new Unread('a/bc can mean two things: write a/(b*c) or a/b*c')
        const [a, b] = [left, s ? signed() : raised()]
        left = s === '/' ? n => a(n) / b(n) : n => a(n) * b(n)
        isAfterDivision = s === '/'
      }
    }
    const signed = (): Work => {
      if (take('-')) {
        const a = signed()
        return n => -a(n)
      }
      if (take('+')) return signed()
      return raised()
    }
    const raised = (): Work => {
      let a = single()
      while (take('!')) {
        const n1 = a
        a = n => gamma(n1(n) + 1)
      }
      if (!take('^')) return a
      if (++depth > EXPRESSION_LIMITS.nested) throw new Unread(`powers nested more than ${EXPRESSION_LIMITS.nested} deep`)
      const b = signed()
      depth--
      return n => a(n) ** b(n)
    }
    const within = (open: 0 | 1): Work => {
      const held = bars
      bars = open
      const a = chosen()
      bars = held
      return a
    }
    const single = (): Work => {
      const t = tokens[at++]
      if (!t) throw new Unread('the formula ends too early')
      if (t.kind === 'number') return () => t.value
      if (t.kind === 'sign') {
        if (t.sign === '√') {
          const a = single()
          if (sign('^')) throw new Unread('√x^2 can mean two things: write sqrt(x^2) or sqrt(x)^2')
          return n => Math.sqrt(a(n))
        }
        if (t.sign === '|') {
          const a = within(1)
          if (!take('|')) throw new Unread('a bar is not closed')
          return n => Math.abs(a(n))
        }
        if (t.sign !== '(') throw new Unread(`"${t.sign}" stands where a number or a name should`)
        const a = within(0)
        close()
        return a
      }
      const { name } = t
      if (names.includes(name)) return n => n[name]!
      const fn = Object.hasOwn(FUNCTIONS, name) ? FUNCTIONS[name]! : undefined
      if (fn) {
        if (!take('(')) throw new Unread(`${name} needs its brackets: ${name}(x)`)
        const given: Work[] = [within(0)]
        while (take(',')) given.push(within(0))
        close()
        if (given.length < fn.least || given.length > fn.most) throw new Unread(`${name} takes ${fn.least === fn.most ? fn.least : `${fn.least} to ${fn.most}`} number${fn.most === 1 ? '' : 's'}, not ${given.length}`)
        return n => fn.of(...given.map(g => g(n)))
      }
      if (Object.hasOwn(CONSTANTS, name)) return () => CONSTANTS[name]!
      throw new Unread(`${headOf(name, 24)} has no value here`)
    }
    const whole = chosen()
    if (at < tokens.length) throw new Unread(sign(')') ? 'a bracket closes that was never opened' : 'the formula goes on where it should end')
    return whole
  } catch (error) {
    if (error instanceof Unread) return { why: error.message }
    throw error
  }
}

const LETTERS: Record<string, string> = { pi: 'π', mu: 'μ', sigma: 'σ', lambda: 'λ', theta: 'θ', alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', rho: 'ρ', tau: 'τ', omega: 'ω', phi: 'φ' }

/** Words with a Greek letter given a value in them, as in "Normal distribution, mu = 0": the letter itself. */
const withLetters = (text: string) => text.replace(/(?<![\p{L}\d_])([a-z]+)(?=\s*=)/gu, w => LETTERS[w] ?? w)

/** A name someone gave a curve or a place: read as a formula where it is one (`pi/2`), else as words. */
const named = (text: string) => ('why' in readExpression(text, ['x', ...Object.keys(LETTERS)]) ? withLetters(text) : prettyExpression(text))

/** Steps of π along a range that was written with it: −2π, −π, 0, π, 2π. */
export function piTicks(from: number, to: number): { at: number; name: string }[] {
  // Each step as a share of π, the smallest one that keeps to eight places or so.
  const share = [0.25, 0.5, 1, 2, 5, 10, 20, 50, 100].find(s => (to - from) / (s * Math.PI) <= 8.01)
  if (!share) return []
  const step = share * Math.PI
  const over = share < 1 ? 1 / share : 1
  const ticks: { at: number; name: string }[] = []
  for (let k = Math.ceil(from / step - 1e-9); k <= Math.floor(to / step + 1e-9); k++) {
    const common = [4, 2, 1].find(d => k % d === 0 && over % d === 0) ?? 1
    const top = Math.abs((k * Math.max(share, 1)) / common)
    const under = over / common
    ticks.push({ at: k * step, name: k === 0 ? '0' : `${k < 0 ? '−' : ''}${top === 1 ? '' : top}π${under === 1 ? '' : `/${under}`}` })
  }
  return ticks
}

/** A formula as people write it: π for pi, x² for x^2. */
export function prettyExpression(text: string): string {
  return text
    .trim()
    .replace(/\*\*/g, '^')
    .replace(/[\p{L}_]+/gu, w => (w === 'sqrt' ? '√' : (LETTERS[w] ?? w)))
    .replace(/\^2(?![\d.])/g, '²')
    .replace(/\^3(?![\d.])/g, '³')
    .replace(/\s*\*\s*/g, '·')
    .replace(/-/g, '−')
}

// ── lines of `key: value` ────────────────────────────────────────────────────

/** `"name"` at a line's end, and what stands before it. */
function namedValue(raw: string): { value: string; name: string } {
  const m = /^(.*?)\s*(?:"([^"]*)"|“([^”]*)”)\s*$/.exec(raw)
  return m ? { value: (m[1] ?? '').trim(), name: (m[2] ?? m[3] ?? '').trim() } : { value: raw.trim(), name: '' }
}

const unquoted = (text: string) => text.trim().replace(/^["'“](.*)["'”]$/, '$1').trim()

// ── plot ─────────────────────────────────────────────────────────────────────

/** How many places along x a function is worked out at. */
const SAMPLES = 240
const MAX_CURVES = 6

/** A ```plot block: functions of x over a range, as a chart. */
export function chartFromPlot(text: string): ChartResult {
  const names: Names = {}
  let title = ''
  let xTitle = ''
  let yTitle = ''
  let range: readonly [number, number] = [-5, 5]
  let hasPi = false
  let yRange: readonly [number, number] | undefined
  const curves: { text: string; name: string }[] = []
  const regions: { from: number; to: number; name: string }[] = []
  const marks: { at: number; name: string }[] = []
  // A place or a value may be a formula too: -pi, mu + sigma.
  const valueOf = (raw: string): number => {
    const work = readExpression(raw, Object.keys(names))
    if ('why' in work) throw new Unread(work.why)
    const value = work(names)
    if (!Number.isFinite(value)) throw new Unread(`${headOf(raw.trim(), 30)} has no value`)
    return value
  }
  const rangeOf = (raw: string): readonly [number, number] => {
    const inner = raw.trim().replace(/^\[(.*)\]$/, '$1')
    const ends = inner.split(/\s*(?:\.{2,3}|…|\bto\b)\s*/)
    const [a, b] = ends.length === 2 ? ends : inner.split(',')
    if (a === undefined || b === undefined || !a.trim() || !b.trim()) throw new Unread(`${headOf(raw.trim(), 30)} is no range: write -4..4`)
    const [from, to] = [valueOf(a), valueOf(b)]
    if (from === to) throw new Unread('a range from a number to itself')
    return from < to ? [from, to] : [to, from]
  }
  try {
    for (const raw of text.replace(/\r/g, '').split('\n')) {
      const line = raw.trim()
      if (!line || /^(#|\/\/|%%)/.test(line)) continue
      const m = /^([\p{L}_][\p{L}\p{N}_ -]*?)\s*(\(\s*x\s*\))?\s*(?::=|[:=])\s*(.*)$/u.exec(line)
      if (!m) throw new Unread(`"${headOf(line, 40)}" is no line of a plot`)
      const key = m[1]!.toLowerCase().replace(/[\s_-]/g, '')
      const value = m[3]!
      if (m[2] || /^(y\d*|curve|line|plot|f|function)$/.test(key)) {
        const { value: formula, name } = namedValue(value.replace(/^(?:[\p{L}_]\w*\s*\(\s*x\s*\)|y)\s*=\s*/u, ''))
        if (curves.length === MAX_CURVES) throw new Unread(`more than ${MAX_CURVES} curves`)
        curves.push({ text: formula, name: named(name) || (m[2] ? `${m[1]}(x)` : '') })
      } else if (key === 'title') title = withLetters(unquoted(value))
      else if (key === 'x' || key === 'xlim' || key === 'xrange' || key === 'domain') {
        range = rangeOf(value)
        hasPi = /pi|π/i.test(value)
      }
      else if (key === 'ylim' || key === 'yrange' || key === 'range') yRange = rangeOf(value)
      else if (key === 'xlabel' || key === 'xtitle') xTitle = unquoted(value)
      else if (key === 'ylabel' || key === 'ytitle') yTitle = unquoted(value)
      else if (key === 'fill' || key === 'shade' || key === 'area' || key === 'region') {
        const { value: at, name } = namedValue(value)
        const [from, to] = rangeOf(at)
        if (regions.length < 4) regions.push({ from, to, name: named(name) || at.split(/\s*\.{2,3}\s*/).map(prettyExpression).join(' to ') })
      } else if (key === 'mark' || key === 'vline' || key === 'at') {
        const { value: at, name } = namedValue(value)
        if (marks.length < 6) marks.push({ at: valueOf(at.replace(/^x\s*=\s*/, '')), name: named(name) || prettyExpression(at) })
      } else names[m[1]!.trim()] = valueOf(value)
    }
    if (!curves.length) throw new Unread('a plot with no function: write y: sin(x)')
    const xs = Array.from({ length: SAMPLES + 1 }, (_, i) => Number((range[0] + ((range[1] - range[0]) * i) / SAMPLES).toPrecision(12)))
    const series = curves.map(c => {
      const work = readExpression(c.text, ['x', ...Object.keys(names)])
      if ('why' in work) throw new Unread(work.why)
      const values = xs.map(x => {
        const v = work({ ...names, x })
        return Number.isFinite(v) ? v : null
      })
      if (values.every(v => v === null)) throw new Unread(`${headOf(c.text, 40)} has no value anywhere on this range`)
      return { name: c.name || prettyExpression(c.text), values }
    })
    const steps = hasPi ? piTicks(range[0], range[1]) : []
    const seen = yRange ?? calmRange(series.flatMap(s => s.values.filter((v): v is number => v !== null)))
    return {
      kind: 'line',
      title,
      xTitle,
      yTitle: yTitle || (title || series.length > 1 ? '' : series[0]!.name),
      labels: xs.map(String),
      positions: xs,
      isFunction: true,
      ...(steps.length > 1 ? { xTicks: steps } : {}),
      regions: regions.filter(r => r.to > range[0] && r.from < range[1]),
      marks,
      yRange: seen,
      series,
      unit: '',
      dropped: [],
    }
  } catch (error) {
    if (error instanceof Unread) return { why: error.message }
    throw error
  }
}

/** Where a function shoots up to nowhere, as tan does, the range that shows the rest of it; undefined where all of it fits. */
function calmRange(values: readonly number[]): readonly [number, number] | undefined {
  const sorted = [...values].sort((a, b) => a - b)
  const at = (q: number) => sorted[Math.round(q * (sorted.length - 1))]!
  const [low, high] = [at(0.05), at(0.95)]
  const span = high - low
  if (!(span > 0) || at(1) - at(0) <= span * 8) return undefined
  return [Math.max(at(0), low - span / 4), Math.min(at(1), high + span / 4)]
}

// ── chart ────────────────────────────────────────────────────────────────────

const KINDS: Record<string, Chart['kind']> = { bar: 'bar', bars: 'bar', column: 'bar', columns: 'bar', hbar: 'bar', line: 'line', lines: 'line', area: 'area', point: 'point', points: 'point', scatter: 'point', pie: 'pie', donut: 'pie', doughnut: 'pie' }

/** A ```chart block: head lines (`type`, `title`, `x`, `y`, `unit`), then rows, comma-separated or as a Markdown table. */
export function chartFromBlock(text: string): ChartResult {
  const head: Record<string, string> = {}
  const lines = text.replace(/\r/g, '').split('\n').filter(l => l.trim())
  let n = 0
  for (; n < lines.length; n++) {
    const m = /^\s*(type|kind|title|x|y|xlabel|ylabel|unit|data)\s*:\s*(.*)$/i.exec(lines[n]!)
    if (!m) break
    head[m[1]!.toLowerCase()] = unquoted(m[2]!)
  }
  const type = (head.type ?? head.kind ?? '').toLowerCase()
  const kind = KINDS[type]
  if (type && !kind) return { why: `a ${headOf(type, 20)} chart is not drawn here: bar, line, area, point and pie are` }
  const body = lines.slice(n)
  if (!body.length) return { why: 'a chart with no rows' }
  const rows = body[0]!.trim().startsWith('|') ? tableRows(body.map(l => l.trim())) : parseCsv(body.join('\n'))
  const read = chartFromRows(rows, head.title ?? '')
  if ('why' in read) return read
  const chart: Chart = { ...read, xTitle: head.x ?? head.xlabel ?? read.xTitle, yTitle: head.y ?? head.ylabel ?? read.yTitle, unit: head.unit ?? read.unit }
  if (!kind) return chart
  if (kind === 'pie') return pieChart(chart.title, chart.labels.map((label, i) => ({ label, value: chart.series[0]?.values[i] ?? 0 })))
  // Points may stand one above the other: their places are numbers even where two are the same.
  const places = chart.labels.map(l => readNumber(l)?.value)
  const positions = chart.positions ?? (kind === 'point' && places.every((p): p is number => p !== undefined) ? places : undefined)
  if (kind === 'bar') return { ...chart, kind, positions: undefined, isTime: undefined }
  return { ...chart, kind, positions, isTime: chart.isTime ?? (positions && !chart.positions && chart.labels.every(l => readDate(l) !== undefined) ? true : undefined) }
}
