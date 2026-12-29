// Charts: a ```csv block, a small table of numbers, a vega-lite spec, or a
// mermaid pie or xychart, read into one shape and drawn as a scene (`plot.ts`
// reads ```plot and ```chart blocks into the same shape). No `$`.
import type { Dash, Paint, Pt, Scene, Shape } from './scene'
import { textWidth, wrap } from './scene'
import { cutText, headOf } from './text'

export type Series = { name: string; values: (number | null)[]; kind?: 'line' | 'bar' | 'point' | 'area' }

export type Chart = {
  kind: 'line' | 'bar' | 'point' | 'area' | 'pie'
  title: string
  xTitle: string
  yTitle: string
  /** One label per point; `positions` places them on a number line when x is a number or a date. */
  labels: string[]
  positions?: number[]
  /** Whether the positions are dates: the labels then stand along the bottom as written. */
  isTime?: boolean
  /** A function worked out along x, not points someone measured: it has no dots. */
  isFunction?: boolean
  /** Places along the bottom that say more than round numbers would: steps of π. */
  xTicks?: { at: number; name: string }[]
  /** Ranges of x shaded under the first line, each named in the legend. */
  regions?: { from: number; to: number; name: string }[]
  /** Places along x with a dashed line and a name. */
  marks?: { at: number; name: string }[]
  /** The range of the values, where the values themselves wouldn't give a good one. */
  yRange?: readonly [number, number]
  series: Series[]
  /** What the values are in, as written: `%`, `$`, `ms`. */
  unit: string
  /** What was left out, in words. */
  dropped: string[]
}

export type ChartResult = Chart | { why: string; tool?: string }

export const MAX_POINTS = 500
export const MAX_SERIES = 6

// ── numbers as people write them ─────────────────────────────────────────────

/** A cell's number and its unit: `$1,200` is 1200 in `$`, `12.5%` is 12.5 in `%`. */
export function readNumber(cell: string): { value: number; unit: string } | undefined {
  const text = cell.trim().replace(/\u2212/g, '-').replace(/^\*\*(.*)\*\*$/, '$1')
  const m = /^([-+]?)\s*([$€£¥]?)\s*([-+]?)(\d{1,3}(?:,\d{3})+|\d*\.?\d+(?:[eE][-+]?\d+)?)\s*(%|[a-zA-Zµ]{1,3})?$/.exec(text)
  if (!m) return undefined
  const sign = m[1] === '-' || m[3] === '-' ? -1 : 1
  const value = sign * Number((m[4] ?? '').replace(/,/g, ''))
  if (!Number.isFinite(value)) return undefined
  return { value, unit: m[2] || m[5] || '' }
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']

/** A date's time, for the dates a table or a CSV holds: years, `2024-03`, ISO days and times, `Q1 2024`, `Mar 2024`. */
export function readDate(cell: string): number | undefined {
  const text = cell.trim()
  let m = /^(\d{4})$/.exec(text)
  if (m && Number(m[1]) >= 1800 && Number(m[1]) <= 2200) return Date.UTC(Number(m[1]), 0, 1)
  m = /^(\d{4})-(\d{1,2})(?:-(\d{1,2}))?(?:[T ](\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?Z?)?$/.exec(text)
  if (m) return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3] ?? 1), Number(m[4] ?? 0), Number(m[5] ?? 0), Number(m[6] ?? 0))
  m = /^Q([1-4])\s*[-/ ]?\s*(\d{4})$/i.exec(text) ?? /^(\d{4})\s*[-/ ]?\s*Q([1-4])$/i.exec(text)
  if (m) {
    const [q, y] = /^Q/i.test(text) ? [m[1], m[2]] : [m[2], m[1]]
    return Date.UTC(Number(y), (Number(q) - 1) * 3, 1)
  }
  m = /^([A-Za-z]{3})[a-z]*\.?\s+(\d{4})$/.exec(text)
  if (m && MONTHS.includes((m[1] ?? '').toLowerCase())) return Date.UTC(Number(m[2]), MONTHS.indexOf((m[1] ?? '').toLowerCase()), 1)
  return undefined
}

// ── rows from text ───────────────────────────────────────────────────────────

/** A CSV's rows, quoted fields and all; the separator is whichever of tab, `;` and `,` the first line holds most. */
export function parseCsv(text: string): string[][] {
  const lines = text.replace(/\r/g, '').split('\n').filter(l => l.trim())
  const first = lines[0] ?? ''
  const sep = ['\t', ';', ','].map(s => ({ s, n: first.split(s).length })).sort((a, b) => b.n - a.n)[0]!.s
  return lines.map(line => {
    const out: string[] = []
    let cell = ''
    let isQuoted = false
    // Whether the cell holds more than spaces yet: kept, so a quote never trims the whole cell again.
    let hasText = false
    for (let i = 0; i < line.length; i++) {
      const ch = line[i] as string
      if (isQuoted) {
        if (ch === '"' && line[i + 1] === '"') (cell += '"', i++)
        else if (ch === '"') isQuoted = false
        else cell += ch
        hasText = true
      } else if (ch === '"' && !hasText) isQuoted = true
      else if (ch === sep) (out.push(cell.trim()), (cell = ''), (hasText = false))
      else {
        cell += ch
        if (ch !== ' ' && ch !== '\t') hasText = true
      }
    }
    out.push(cell.trim())
    return out
  })
}

/** A Markdown table's rows, header first, without its `|---|` line. */
export function tableRows(lines: readonly string[]): string[][] {
  return lines
    .filter((l, i) => !(i === 1 && /^\s*\|?\s*:?-{2,}/.test(l)))
    .map(l => {
      const inner = l.trim().replace(/^\|/, '').replace(/\|$/, '')
      return inner.split(/(?<!\\)\|/).map(c => c.trim().replace(/\\\|/g, '|').replace(/[*_`]/g, ''))
    })
}

/** Rows as a chart: the first column along the bottom, every column of numbers a series. */
export function chartFromRows(rows: readonly string[][], title = ''): ChartResult {
  if (rows.length < 2) return { why: 'fewer than two rows' }
  // The rows drawn at most: a spread over a hundred thousand rows would throw.
  const width = rows.slice(0, MAX_POINTS + 1).reduce((w, r) => Math.max(w, r.length), 0)
  if (width < 2) return { why: 'only one column' }
  const head = rows[0]!
  const isWord = !readNumber(head[0] ?? '') && !readDate(head[0] ?? '')
  // Years can head columns: `quarter,2024,2025` over numbers that aren't years.
  const hasYears = isWord && head.slice(1).every(isYear) && rows.slice(1, 6).some(r => r.slice(1).some(c => c.trim() && !isYear(c)))
  const isHeader = hasYears || head.slice(1).some(c => c.trim() && !readNumber(c)) || (isWord && head.slice(1).every(c => !c.trim()))
  const body = (isHeader ? rows.slice(1) : rows).filter(r => r.some(c => c.trim()))
  if (body.length < 2) return { why: 'fewer than two rows of numbers' }
  const dropped: string[] = []
  const kept = body.slice(0, MAX_POINTS)
  if (body.length > MAX_POINTS) dropped.push(`${body.length - MAX_POINTS} rows past the first ${MAX_POINTS}`)
  const series: Series[] = []
  let unit = ''
  for (let c = 1; c < width; c++) {
    const cells = kept.map(r => (r[c] ?? '').trim())
    const read = cells.map(cell => (cell === '' || /^(-|—|n\/a|null|nan)$/i.test(cell) ? null : readNumber(cell)))
    if (read.some(v => v === undefined) || read.every(v => v === null)) continue
    const units = new Set(read.filter((v): v is { value: number; unit: string } => !!v).map(v => v.unit))
    if (units.size > 1) continue
    unit = unit || [...units][0] || ''
    series.push({ name: (isHeader ? head[c] : '') || `series ${series.length + 1}`, values: read.map(v => (v ? v.value : null)) })
  }
  if (!series.length) return { why: 'no column holds only numbers' }
  if (series.length > MAX_SERIES) {
    dropped.push(`${series.length - MAX_SERIES} series past the first ${MAX_SERIES}`)
    series.length = MAX_SERIES
  }
  const labels = kept.map(r => (r[0] ?? '').trim())
  const dates = labels.map(readDate)
  const numbers = labels.map(l => readNumber(l))
  const isTime = dates.every(d => d !== undefined)
  const isNumeric = !isTime && numbers.every(n => n !== undefined && n.unit === '')
  const positions = isTime ? (dates as number[]) : isNumeric ? numbers.map(n => n!.value) : undefined
  const hasOrder = positions !== undefined && new Set(positions).size === positions.length
  return {
    kind: hasOrder && kept.length >= 3 ? 'line' : 'bar',
    title,
    xTitle: isHeader ? (head[0] ?? '') : '',
    yTitle: series.length === 1 && isHeader ? (series[0]?.name ?? '') : '',
    labels,
    positions: hasOrder ? positions : undefined,
    isTime: isTime || undefined,
    series,
    unit,
    dropped,
  }
}

const isYear = (cell: string) => /^(18|19|20|21)\d\d$/.test(cell.trim())

const TIME_WORDS = /\b(year|month|date|day|week|quarter|time|step|epoch|iteration|version|release|period|hour)s?\b/i

/**
 * Whether a Markdown table asks to be a chart: 4 to 40 rows, one to four
 * columns of numbers only, and a first column of dates, numbers in order, or
 * a time-like heading. A table of names with one column of numbers asks too,
 * as bars. Anything else stays a table.
 */
export function tableAsksForChart(lines: readonly string[]): boolean {
  if (lines.length < 6 || lines.length > 42) return false
  const rows = tableRows(lines)
  const head = rows[0] ?? []
  const body = rows.slice(1)
  if (head.length < 2 || head.length > 5 || body.some(r => r.length !== head.length)) return false
  const valueColumns = head.slice(1).map((_, c) => body.map(r => readNumber(r[c + 1] ?? '')))
  if (valueColumns.some(col => col.some(v => v === undefined))) return false
  const firsts = body.map(r => r[0] ?? '')
  const isTimeLike = firsts.every(f => readDate(f) !== undefined) || TIME_WORDS.test(head[0] ?? '')
  const numbers = firsts.map(f => readNumber(f))
  const isOrdered = numbers.every(n => n !== undefined) && numbers.every((n, i) => i === 0 || n!.value > numbers[i - 1]!.value)
  if (isTimeLike || isOrdered) return true
  return valueColumns.length === 1 && body.length <= 24 && firsts.every(f => f.length <= 24 && !readNumber(f))
}

// ── vega-lite ────────────────────────────────────────────────────────────────

type Encoding = { field?: unknown; type?: unknown; title?: unknown; aggregate?: unknown }

const asText = (v: unknown) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '')

export function chartFromVegaLite(text: string): ChartResult {
  let spec: Record<string, unknown>
  try {
    const parsed = JSON.parse(text) as unknown
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return { why: 'a vega-lite spec is a JSON object' }
    spec = parsed as Record<string, unknown>
  } catch {
    return { why: "the vega-lite spec isn't valid JSON" }
  }
  if (spec.layer || spec.concat || spec.hconcat || spec.vconcat || spec.facet || spec.repeat) return { why: 'layered, faceted and repeated vega-lite charts are not drawn here', tool: 'vl-convert' }
  const data = spec.data as { values?: unknown; url?: unknown } | undefined
  if (data?.url) return { why: "data from a URL isn't fetched: only inline values are drawn" }
  if (!Array.isArray(data?.values)) return { why: 'no inline data.values to draw' }
  const values = data.values.filter((v): v is Record<string, unknown> => typeof v === 'object' && v !== null).slice(0, MAX_POINTS * 4)
  const mark = typeof spec.mark === 'string' ? spec.mark : asText((spec.mark as { type?: unknown } | undefined)?.type)
  const enc = (spec.encoding ?? {}) as Record<string, Encoding | undefined>
  const title = asText(spec.title) || asText((spec.title as { text?: unknown } | undefined)?.text)
  if (mark === 'arc') {
    const theta = asText(enc.theta?.field)
    const color = asText(enc.color?.field)
    if (!theta || !color) return { why: 'an arc chart needs theta and color fields' }
    const sums = new Map<string, number>()
    for (const row of values) {
      const v = Number(row[theta])
      if (Number.isFinite(v)) sums.set(asText(row[color]), (sums.get(asText(row[color])) ?? 0) + v)
    }
    return pieChart(title, [...sums].map(([label, value]) => ({ label, value })))
  }
  const kinds: Record<string, Chart['kind']> = { bar: 'bar', line: 'line', point: 'point', circle: 'point', square: 'point', tick: 'point', area: 'area', trail: 'line' }
  const kind = kinds[mark]
  if (!kind) return { why: `vega-lite's ${mark || 'unnamed'} mark is not drawn here`, tool: 'vl-convert' }
  let xe = enc.x
  let ye = enc.y
  // Bars laid sideways are drawn upright: the names go along the bottom.
  if (asText(xe?.type) === 'quantitative' && asText(ye?.type) !== 'quantitative') [xe, ye] = [ye, xe]
  const xf = asText(xe?.field)
  const yf = asText(ye?.field)
  const aggregate = asText(ye?.aggregate)
  if (!xf || (!yf && aggregate !== 'count')) return { why: 'the spec names no x and y fields' }
  const cf = asText(enc.color?.field)
  const groups = new Map<string, Map<string, number[]>>()
  const order: string[] = []
  for (const row of values) {
    const x = asText(row[xf])
    const s = cf ? asText(row[cf]) : yf || 'count'
    const v = aggregate === 'count' ? 1 : Number(row[yf])
    if (!Number.isFinite(v)) continue
    if (!order.includes(x)) order.push(x)
    const bySeries = groups.get(s) ?? new Map<string, number[]>()
    groups.set(s, bySeries)
    bySeries.set(x, [...(bySeries.get(x) ?? []), v])
  }
  const reduce = (list: number[] | undefined): number | null => {
    if (!list?.length) return null
    if (aggregate === 'mean' || aggregate === 'average') return list.reduce((a, b) => a + b, 0) / list.length
    if (aggregate === 'max') return Math.max(...list)
    if (aggregate === 'min') return Math.min(...list)
    if (aggregate === 'sum' || aggregate === 'count' || kind === 'bar') return list.reduce((a, b) => a + b, 0)
    return list.at(-1) ?? null
  }
  const dropped: string[] = []
  let series: Series[] = [...groups].map(([name, byX]) => ({ name, values: order.map(x => reduce(byX.get(x))) }))
  if (series.length > MAX_SERIES) {
    dropped.push(`${series.length - MAX_SERIES} series past the first ${MAX_SERIES}`)
    series = series.slice(0, MAX_SERIES)
  }
  const labels = order.slice(0, MAX_POINTS)
  if (order.length > MAX_POINTS) dropped.push(`${order.length - MAX_POINTS} points past the first ${MAX_POINTS}`)
  const isTime = asText(xe?.type) === 'temporal'
  const isNumeric = asText(xe?.type) === 'quantitative'
  const positions = isTime ? labels.map(l => readDate(l) ?? Date.parse(l)) : isNumeric ? labels.map(Number) : undefined
  const isPlaced = positions?.every(Number.isFinite) && new Set(positions).size === positions.length
  return {
    kind,
    title,
    xTitle: asText(xe?.title) || xf,
    yTitle: asText(ye?.title) || (aggregate === 'count' ? 'count' : yf),
    labels,
    positions: isPlaced ? positions : undefined,
    isTime: isTime || undefined,
    series: series.map(s => ({ ...s, values: s.values.slice(0, MAX_POINTS) })),
    unit: '',
    dropped,
  }
}

// ── mermaid's pie and xychart ────────────────────────────────────────────────

export function pieChart(title: string, slices: { label: string; value: number }[]): ChartResult {
  const positive = slices.filter(s => Number.isFinite(s.value) && s.value > 0)
  if (!positive.length) return { why: 'a pie with no positive values' }
  positive.sort((a, b) => b.value - a.value)
  const dropped: string[] = []
  let kept = positive
  if (positive.length > MAX_SERIES) {
    const rest = positive.slice(MAX_SERIES - 1)
    kept = [...positive.slice(0, MAX_SERIES - 1), { label: `${rest.length} others`, value: rest.reduce((s, r) => s + r.value, 0) }]
  }
  if (slices.length > positive.length) dropped.push(`${slices.length - positive.length} slices of zero or less`)
  return { kind: 'pie', title, xTitle: '', yTitle: '', labels: kept.map(s => s.label), series: [{ name: title || 'share', values: kept.map(s => s.value) }], unit: '', dropped }
}

export function chartFromMermaid(source: string): ChartResult {
  const lines = source.replace(/\r/g, '').split('\n').map(l => l.replace(/%%.*$/, '').trim()).filter(Boolean)
  const header = lines[0] ?? ''
  if (/^pie\b/i.test(header)) {
    let title = /^pie\b(?:\s+showData)?\s+title\s+(.+)$/i.exec(header)?.[1] ?? ''
    const slices: { label: string; value: number }[] = []
    for (const line of lines.slice(1)) {
      const t = /^title\s+(.+)$/i.exec(line)
      if (t) title = t[1] ?? ''
      const s = /^"([^"]*)"\s*:\s*([-+]?\d*\.?\d+)$/.exec(line)
      if (s) slices.push({ label: s[1] ?? '', value: Number(s[2]) })
    }
    return pieChart(title.replace(/^"|"$/g, ''), slices)
  }
  if (/^xychart(-beta)?\b/i.test(header)) {
    let title = ''
    let labels: string[] = []
    let xTitle = ''
    let yTitle = ''
    const series: Series[] = []
    for (const line of lines.slice(1)) {
      const t = /^title\s+"?([^"]*)"?$/i.exec(line)
      if (t) title = t[1] ?? ''
      const x = /^x-axis\s*(?:"([^"]*)"|(\w+))?\s*(?:\[(.*)\])?/i.exec(line)
      if (x) {
        xTitle = x[1] ?? x[2] ?? ''
        if (x[3] !== undefined) labels = x[3].split(',').slice(0, MAX_POINTS).map(s => s.trim().replace(/^"|"$/g, ''))
      }
      const y = /^y-axis\s*"([^"]*)"/i.exec(line)
      if (y) yTitle = y[1] ?? ''
      const s = /^(bar|line)\s*(?:"([^"]*)")?\s*\[(.*)\]$/i.exec(line)
      if (s) {
        // As many points as a chart draws, as many series: what the text holds past that is left out.
        const values = (s[3] ?? '').split(',').slice(0, MAX_POINTS).map(v => Number(v.trim()))
        if (series.length <= MAX_SERIES) series.push({ name: s[2] || `${s[1]?.toLowerCase()} ${series.length + 1}`, values: values.map(v => (Number.isFinite(v) ? v : null)), kind: s[1]?.toLowerCase() === 'bar' ? 'bar' : 'line' })
      }
    }
    if (!series.length) return { why: 'an xychart with no bar or line' }
    const n = series.reduce((most, s) => Math.max(most, s.values.length), 0)
    if (!labels.length) labels = Array.from({ length: n }, (_, i) => String(i + 1))
    return { kind: series.every(s => s.kind === 'line') ? 'line' : 'bar', title, xTitle, yTitle, labels, series: series.slice(0, MAX_SERIES), unit: '', dropped: series.length > MAX_SERIES ? [`${series.length - MAX_SERIES} series`] : [] }
  }
  return { why: "this mermaid diagram isn't a chart" }
}

// ── in words ─────────────────────────────────────────────────────────────────

// A unit that is a scale itself (`k`, `$M`): its numbers get no second one.
const SCALE = /^[$€£¥]?(?:[kKMB]|bn)$/

export function formatNumber(v: number, unit = ''): string {
  const abs = Math.abs(v)
  const short =
    SCALE.test(unit) ? trim(v)
    : abs >= 1e9 ? `${trim(v / 1e9)}B`
    : abs >= 1e6 ? `${trim(v / 1e6)}M`
    : abs >= 1e4 ? `${trim(v / 1e3)}k`
    : trim(v)
  return withUnit(short.replace(/^-/, '−'), unit)
}

// A currency's sign stands before the number, a percent, a degree or a scale close behind it, any other unit after a space.
function withUnit(number: string, unit: string): string {
  const [, sign = '', close = ''] = /^([$€£¥]?)(%|°|[kKMB]|bn|[x×])?$/.exec(unit) ?? []
  if (!sign && !close) return unit ? `${number} ${unit}` : number
  return `${number.replace(/^−?/, minus => minus + sign)}${number === '0' && SCALE.test(unit) ? '' : close}`
}

function trim(v: number): string {
  const r = Math.abs(v) >= 100 ? Math.round(v) : Math.abs(v) >= 10 ? Math.round(v * 10) / 10 : Math.round(v * 100) / 100
  return String(r)
}

// Names and titles as long as a chart has room for: a 10,000-character name is cut, not drawn across.
const short = (text: string, max: number) => cutText(text, max)

function tidy(c: Chart): Chart {
  return {
    ...c,
    title: short(c.title, 100),
    xTitle: short(c.xTitle, 60),
    yTitle: short(c.yTitle, 60),
    labels: c.labels.map(l => short(l, 60)),
    series: c.series.map(s => ({ ...s, name: short(s.name, 40) })),
    regions: c.regions?.map(r => ({ ...r, name: short(r.name, 40) })),
    marks: c.marks?.map(m => ({ ...m, name: short(m.name, 40) })),
  }
}

export function describeChart(whole: Chart): string {
  const c = tidy(whole)
  const kind = c.kind === 'pie' ? 'pie chart' : `${c.kind} chart`
  const named = c.title ? `${kind} of ${c.title}` : kind
  if (c.isFunction) return `plot${c.title ? ` of ${c.title}` : ''}: ${c.series.map(s => s.name).join(', ')}, x from ${c.labels[0]} to ${c.labels.at(-1)}`.replace(/-(?=[\d.])/g, '−')
  if (c.kind === 'pie') {
    const total = (c.series[0]?.values ?? []).reduce<number>((s, v) => s + (v ?? 0), 0)
    const parts = c.labels.map((l, i) => `${l} ${Math.round(((c.series[0]?.values[i] ?? 0) / (total || 1)) * 100)}%`)
    return `${named}: ${parts.join(', ')}`
  }
  const ranges = c.series.map(s => {
    const vs = s.values.filter((v): v is number => v !== null)
    return vs.length ? `${s.name} ${formatNumber(Math.min(...vs), c.unit)} to ${formatNumber(Math.max(...vs), c.unit)}` : `${s.name} empty`
  })
  return `${named}: ${c.labels.length} points from ${c.labels[0] ?? ''} to ${c.labels.at(-1) ?? ''}; ${ranges.join('; ')}`
}

// ── drawing ──────────────────────────────────────────────────────────────────

/** Round steps for an axis: 1, 2 or 5 times a power of ten, about `count` of them. */
export function niceTicks(lo: number, hi: number, count = 5): number[] {
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return [0, 1]
  let [a, b] = lo <= hi ? [lo, hi] : [hi, lo]
  // A range too narrow for its size, or none at all, is one value with room around it:
  // 1e17 + 16 is no range a step can walk, since adding the step changes nothing.
  const size = Math.max(Math.abs(a), Math.abs(b))
  if (!(b - a > size * 1e-9)) {
    const pad = size > 0 ? size / 2 : 1
    a -= pad
    b += pad
  }
  const raw = (b - a) / count
  const power = 10 ** Math.floor(Math.log10(raw))
  if (!Number.isFinite(raw) || !(power > 0) || !Number.isFinite(power)) return [a, b].filter(Number.isFinite).length === 2 ? [a, b] : [0, 1]
  const step = [1, 2, 2.5, 5, 10].map(m => m * power).find(s => raw <= s) ?? 10 * power
  const first = Math.floor(a / step)
  const last = Math.ceil(b / step)
  // Steps are counted, never added up: each loop here ends, whatever the numbers.
  if (!Number.isFinite(first) || !Number.isFinite(last) || last - first > 100 || last <= first) return [a, b]
  const out: number[] = []
  // Rounded to twelve digits: 0.1 + 0.2 is drawn as 0.3.
  for (let k = first; k <= last; k++) out.push(Number((k * step).toPrecision(12)))
  return out
}

/** An axis's numbers in words: as many decimals as the steps need, the same on each, so 0.002 and 0.004 don't both read 0. */
export function tickNames(ticks: readonly number[], unit = ''): string[] {
  const most = ticks.reduce((m, t) => Math.max(m, Math.abs(t)), 0)
  const named = (words: string) => withUnit(words.replace('-', '−'), unit)
  if (most > 0 && (most < 1e-4 || most >= 1e15)) return ticks.map(t => named(t === 0 ? '0' : Number(t.toPrecision(3)).toExponential().replace('e+', 'e')))
  if (most >= 1e4 && !SCALE.test(unit)) {
    // One unit for a whole axis: $0, $5k, $10k, and not $5000 beside $10k.
    const [by, letter] = most >= 1e9 ? [1e9, 'B'] : most >= 1e6 ? [1e6, 'M'] : [1e3, 'k']
    const short = ticks.map(t => String(Number((t / by).toFixed(3))))
    if (new Set(short).size === short.length) return short.map(s => named(s === '0' ? '0' : `${s}${letter}`))
    return ticks.map(t => named(String(t)))
  }
  const decimals = [0, 1, 2, 3, 4, 5, 6, 7].find(d => ticks.every(t => Math.abs(t * 10 ** d - Math.round(t * 10 ** d)) < 1e-6)) ?? 8
  return ticks.map(t => named(t === 0 ? '0' : t.toFixed(decimals)))
}

const SERIES: Paint[] = ['c0', 'c1', 'c2', 'c3', 'c4', 'c5']
const DASHES = [undefined, 'dashed', 'dotted', undefined, 'dashed', 'dotted'] as const

// Sizes of the words, in points: a title, a name, and what stands along an axis.
const TITLE = 10
const NAME = 8
const TICK = 7.5
const EDGE = 10
/** The widest a bar gets: past that, fewer bars make a smaller chart. */
const BAR = 24

/** A chart as a scene; one on axes laid out `width` points wide at most (400 unless a narrow pane asks for less), its words their own size. */
export function chartScene(c: Chart, width = 400): Scene {
  const tidied = tidy(c)
  if (c.kind === 'pie') return pieScene(tidied)
  const most = Math.max(200, Math.min(400, width))
  return liesDown(tidied, most) ? rowsScene(tidied, most) : axesScene(tidied, most)
}

type Key = { name: string; paint: Paint; kind: 'block' | 'line'; opacity?: number; dash?: Dash }

/** The title and the legend, and where the drawing under them starts. */
function heading(c: Chart, W: number, keys: readonly Key[]): { shapes: Shape[]; top: number } {
  const shapes: Shape[] = []
  let top = 8
  if (c.title) {
    const lines = wrap(c.title, TITLE, (W - EDGE * 2) / 1.07, 2)
    shapes.push({ kind: 'text', x: EDGE, y: top, w: W - EDGE, h: lines.length * 13 + 1, lines, size: TITLE, align: 'left', isBold: true })
    top += lines.length * 13 + 6
  }
  let x = EDGE
  for (const k of keys) {
    const swatch = k.kind === 'line' ? 14 : 9
    const w = swatch + 5 + textWidth(k.name, NAME) + 14
    if (x > EDGE && x + w > W - EDGE) {
      x = EDGE
      top += 14
    }
    if (k.kind === 'line') shapes.push({ kind: 'line', pts: [[x, top + 6.5], [x + 14, top + 6.5]], stroke: k.paint, thick: 1.8, dash: k.dash })
    else shapes.push({ kind: 'rect', x, y: top + 2, w: 9, h: 9, r: 2, fill: k.paint, opacity: k.opacity })
    shapes.push({ kind: 'text', x: x + swatch + 5, y: top, w: w - swatch - 5, h: 13, lines: [k.name], size: NAME, align: 'left' })
    x += w
  }
  return { shapes, top: keys.length ? top + 19 : top }
}

function pieScene(c: Chart): Scene {
  const values = (c.series[0]?.values ?? []).map(v => v ?? 0)
  const total = values.reduce((s, v) => s + v, 0) || 1
  const r = 62
  const shares = c.labels.map((label, i) => `${label} · ${share((values[i] ?? 0) / total)}`)
  const lx = EDGE + r * 2 + 18
  const width = Math.max(lx + 14 + Math.max(...shares.map(t => textWidth(t, NAME + 0.5))) + EDGE, Math.min(300, textWidth(c.title, TITLE, true) + EDGE * 2 + 4))
  const { shapes, top } = heading(c, width, [])
  // The list beside it is as tall as the pie or taller: each is centred on the other.
  const listH = shares.length * 16
  const height = Math.max(r * 2, listH)
  const cx = EDGE + r
  const cy = top + height / 2
  let angle = -Math.PI / 2
  values.forEach((v, i) => {
    const sweep = (v / total) * Math.PI * 2
    // A gap of the same width between any two slices, cut from the slices: no line is drawn around them.
    const gap = values.length > 1 ? 0.7 : 0
    const inset = Math.min(gap / Math.max(0.05, Math.sin(Math.min(sweep, Math.PI) / 2)), r / 3)
    const mid = angle + sweep / 2
    const from = angle + Math.min(gap / r, sweep / 3)
    const to = angle + sweep - Math.min(gap / r, sweep / 3)
    const steps = Math.max(2, Math.ceil(sweep / (Math.PI / 48)))
    const pts: Pt[] = values.length > 1 ? [[cx + inset * Math.cos(mid), cy + inset * Math.sin(mid)]] : []
    for (let k = 0; k <= steps; k++) {
      const a = from + ((to - from) * k) / steps
      pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)])
    }
    shapes.push({ kind: 'line', pts, isClosed: true, fill: SERIES[i % SERIES.length] })
    angle += sweep
  })
  // The list says what each slice is and its share, so color isn't alone.
  shares.forEach((text, i) => {
    const y = cy - listH / 2 + i * 16
    shapes.push({ kind: 'rect', x: lx, y: y + 3.5, w: 9, h: 9, r: 2, fill: SERIES[i % SERIES.length] })
    shapes.push({ kind: 'text', x: lx + 14, y, w: textWidth(text, NAME + 0.5) + 6, h: 16, lines: [text], size: NAME + 0.5, align: 'left' })
  })
  return { width, height: top + height + 12, shapes }
}

/** A share in words; one too small to round to a percent is said to be under one. */
const share = (part: number) => (part > 0 && part < 0.01 ? '<1%' : `${Math.round(part * 100)}%`)

const barsOf = (c: Chart) => c.series.map((s, i) => ({ s, i })).filter(({ s }) => (s.kind ?? c.kind) === 'bar')

/** Whether bars lie on their side: names too long to stand under upright ones, and not too many of them. */
function liesDown(c: Chart, W: number): boolean {
  if (c.isTime || c.positions || c.labels.length > 16 || barsOf(c).length !== c.series.length) return false
  const band = (W - 50) / Math.max(1, c.labels.length)
  return c.labels.some(l => textWidth(l, TICK) + 6 > band)
}

/** Bars on their side, a row to a name, each value at its bar's end. */
function rowsScene(c: Chart, W: number): Scene {
  const keys = c.series.length > 1 ? c.series.map((s, i): Key => ({ name: s.name, paint: SERIES[i]!, kind: 'block' })) : []
  const { shapes, top: start } = heading(c, W, keys)
  let top = start
  if (c.yTitle && c.series.length === 1 && c.yTitle !== c.title) {
    shapes.push({ kind: 'text', x: EDGE, y: top - 3, w: W - EDGE, h: 10, lines: [c.yTitle], size: TICK, align: 'left', paint: 'muted' })
    top += 12
  }
  const all = c.series.flatMap(s => s.values.filter((v): v is number => v !== null))
  const names = c.labels.map(l => cut(l, 150, NAME))
  const words = c.series.map(s => s.values.map(v => (v === null ? '' : formatNumber(v, c.unit))))
  const widestValue = Math.max(...words.flat().map(t => textWidth(t, TICK)), 0) + 6
  const left = EDGE + Math.max(...names.map(l => textWidth(l, NAME))) + 8
  const lo = Math.min(0, ...all)
  const hi = Math.max(0, ...all)
  const from = left + (lo < 0 ? widestValue : 0)
  const to = W - EDGE - (hi > 0 ? widestValue : 0)
  const at = (v: number) => from + along(v, lo, hi) * (to - from)
  const thick = c.series.length > 1 ? 9 : 12
  const row = thick * c.series.length + (c.series.length - 1) * 1.2 + 8
  c.labels.forEach((_, j) => {
    const y = top + j * row
    shapes.push({ kind: 'text', x: EDGE, y, w: left - EDGE - 8, h: row - 4, lines: [names[j]!], size: NAME, align: 'right' })
    c.series.forEach((s, i) => {
      const v = s.values[j]
      if (v === null || v === undefined) return
      const y0 = y + 2 + i * (thick + 1.2)
      const w = Math.max(0.6, Math.abs(at(v) - at(0)))
      shapes.push({ kind: 'rect', x: v < 0 ? at(v) : at(0), y: y0, w, h: thick, r: Math.min(2.5, w), round: v < 0 ? 'left' : 'right', fill: SERIES[i]! })
      shapes.push({ kind: 'text', x: v < 0 ? at(v) - widestValue : at(v) + 4, y: y0 - 1, w: v < 0 ? widestValue - 4 : widestValue, h: thick + 2, lines: [words[i]![j]!], size: TICK, align: v < 0 ? 'right' : 'left', paint: 'muted' })
    })
  })
  const bottom = top + c.labels.length * row - 2
  shapes.push({ kind: 'line', pts: [[at(0), top - 1], [at(0), bottom]], stroke: 'muted', thick: 0.7 })
  return { width: W, height: bottom + 10, shapes }
}

// Scaled by halves: the widest range a double holds has no difference of its own.
const along = (v: number, lo: number, hi: number) => (v / 2 - lo / 2) / (hi / 2 - lo / 2 || 1)

const FULL_DATE = /^(\d{4})-(\d{2})(?:-(\d{2}))?$/

/**
 * Dates written in full, as people name them: `Jan 2025`, then `Feb`; `Jan 5, 2025`,
 * then `Jan 12`. The year stands with the first one and wherever it changes, so this
 * is asked for the labels that are shown, in their order. Undefined where a label is no such date.
 */
export function dateNames(labels: readonly string[]): string[] | undefined {
  const dates = labels.map(l => FULL_DATE.exec(l.trim()))
  if (!labels.length || dates.some(d => !d || Number(d[2]) < 1 || Number(d[2]) > 12)) return undefined
  const isMonthly = dates.every(d => d![3] === undefined || d![3] === '01')
  return dates.map((d, i) => {
    const month = MONTHS[Number(d![2]) - 1]!
    const name = month[0]!.toUpperCase() + month.slice(1)
    const day = isMonthly ? '' : ` ${Number(d![3])}`
    const year = dates[i - 1]?.[1] === d![1] ? '' : `${day ? ',' : ''} ${d![1]}`
    return `${name}${day}${year}`
  })
}

function axesScene(c: Chart, most: number): Scene {
  const n = c.labels.length
  const bars = barsOf(c)
  const hasBars = bars.length > 0
  const isPlaced = c.positions !== undefined && !hasBars
  // A few bars make a small chart, not a wide one with bars far apart.
  const W = hasBars && !c.isTime ? Math.min(most, Math.max(200, 44 + n * (bars.length * (BAR + 2) + 22), Math.min(most, textWidth(c.title, TITLE, true) + EDGE * 2 + 4))) : most
  const all = c.series.flatMap(s => s.values.filter((v): v is number => v !== null))
  const lo = c.yRange?.[0] ?? Math.min(...all, hasBars || c.kind === 'area' ? 0 : Infinity)
  const hi = c.yRange?.[1] ?? Math.max(...all, hasBars ? 0 : -Infinity)
  const ticks = niceTicks(lo, hi)
  const yMin = ticks[0]!
  const yMax = ticks.at(-1)!
  const tickText = tickNames(ticks, c.unit)
  // As tall as wide allows: a narrow chart keeps its shape, not its height.
  const plotH = Math.round(Math.max(90, Math.min(150, W * 0.375)))
  // Lines whose ends sit well apart are named there; else a legend names them, and dashes tell them apart too.
  const ends = namedEnds(c, v => along(v, yMin, yMax) * plotH)
  const keys: Key[] = []
  if (c.series.length > 1 && !ends) for (const [i, s] of c.series.entries()) keys.push(isDrawnAs(c, s, 'bar', 'area') ? { name: s.name, paint: SERIES[i]!, kind: 'block' } : { name: s.name, paint: SERIES[i]!, kind: 'line', dash: DASHES[i] })
  const regions = c.positions ? (c.regions ?? []) : []
  // Shades add up where one range lies within another: the legend shows what is seen.
  const covers = (r: { from: number; to: number }) => regions.filter(o => o.from <= r.from && o.to >= r.to).length
  for (const r of regions) keys.push({ name: r.name, paint: 'c0', kind: 'block', opacity: 1 - (1 - SHADE) ** covers(r) })
  const { shapes, top: start } = heading(c, W, keys)
  let top = start
  // The values' name gets a row of its own above the axis, clear of the top tick.
  if (c.yTitle && c.yTitle !== c.title) {
    shapes.push({ kind: 'text', x: EDGE, y: top - 3, w: W - EDGE, h: 10, lines: [c.yTitle], size: TICK, align: 'left', paint: 'muted' })
    top += 13
  } else if (c.title && !keys.length) top += 7
  const left = EDGE + 6 + Math.max(...tickText.map(t => textWidth(t, TICK)))
  const right = W - 12 - (ends ? Math.max(...c.series.map(s => textWidth(s.name, NAME))) + 6 : 0)
  const values = hasBars && c.series.length === 1 && n <= 12 ? c.series[0]!.values.map(v => (v === null ? '' : formatNumber(v, c.unit))) : []
  // Room for the value that stands on the tallest bar.
  if (values.length) top += 6
  const bottom = top + plotH
  const y = (v: number) => bottom - along(v, yMin, yMax) * plotH
  ticks.forEach((t, i) => {
    shapes.push({ kind: 'line', pts: [[left, y(t)], [right, y(t)]], stroke: t === 0 && yMin < 0 ? 'muted' : 'faint', thick: 0.5 })
    shapes.push({ kind: 'text', x: 2, y: y(t) - 6, w: left - 7, h: 12, lines: [tickText[i]!], size: TICK, align: 'right', paint: 'muted' })
  })
  const pMin = isPlaced ? Math.min(...c.positions!) : 0
  const pMax = isPlaced ? Math.max(...c.positions!) : 0
  // Dots need room at both ends; a function runs from edge to edge.
  const pad = c.isFunction ? 0 : 6
  const px = (p: number) => left + pad + along(p, pMin, pMax) * (right - left - pad * 2)
  const band = (right - left) / Math.max(1, n)
  const x = (i: number) => (isPlaced ? px(c.positions![i]!) : left + band * (i + 0.5))
  const below = (at: number, words: string, most: number) => {
    const w = Math.min(textWidth(words, TICK), most) + 6
    shapes.push({ kind: 'line', pts: [[at, bottom], [at, bottom + 3]], stroke: 'muted', thick: 0.5 })
    shapes.push({ kind: 'text', x: at - w / 2, y: bottom + 4, w, h: 11, lines: [cut(words, most)], size: TICK, align: 'center', paint: 'muted' })
  }
  if (isPlaced && !c.isTime) {
    // Numbers along the bottom are an axis of their own: round ones, not the points that happened to be there.
    const steps = c.xTicks ? c.xTicks.map(t => t.at) : niceTicks(pMin, pMax, W < 300 ? 5 : 8).filter(t => t >= pMin - (pMax - pMin) * 1e-9 && t <= pMax + (pMax - pMin) * 1e-9)
    const words = c.xTicks ? c.xTicks.map(t => t.name) : tickNames(steps)
    steps.forEach((t, i) => below(px(t), words[i]!, 70))
  } else {
    // Labels as written, dates as people name them, thinned so none touches the next.
    const widest = Math.max(...(dateNames(c.labels) ?? c.labels).map(l => Math.min(textWidth(l, TICK), 70)))
    const every = Math.max(1, Math.ceil((widest + 8) / ((right - left) / Math.max(1, n))))
    const shown = c.labels.map((_, i) => i).filter(i => i % every === 0 || (i === n - 1 && n - 1 - Math.floor((n - 1) / every) * every >= every / 2))
    const names = dateNames(shown.map(i => c.labels[i]!))
    shown.forEach((i, k) => below(x(i), names?.[k] ?? c.labels[i]!, 70))
  }
  shapes.push({ kind: 'line', pts: [[left, bottom], [right, bottom]], stroke: 'muted', thick: 0.7 })
  let low = bottom + 16
  if (c.xTitle) {
    shapes.push({ kind: 'text', x: left, y: low, w: right - left, h: 11, lines: [c.xTitle], size: TICK, align: 'center', paint: 'muted' })
    low += 13
  }
  const slot = Math.min(BAR + 1.2, (band * 0.78) / Math.max(1, bars.length))
  bars.forEach(({ s, i }, k) => {
    s.values.forEach((v, j) => {
      if (v === null) return
      const w = Math.max(0.8, slot - 1.2)
      const x0 = x(j) - (slot * bars.length) / 2 + slot * k + 0.6
      const y0 = y(Math.max(0, Math.min(v, yMax)))
      const y1 = y(Math.min(0, Math.max(v, yMin)))
      const h = Math.max(0.5, Math.abs(y1 - y0))
      shapes.push({ kind: 'rect', x: x0, y: Math.min(y0, y1), w, h, r: Math.min(2.5, w / 2, h), round: v < 0 ? 'bottom' : 'top', fill: SERIES[i]! })
      const words = values[j]
      if (words && textWidth(words, TICK) <= band) shapes.push({ kind: 'text', x: x(j) - band / 2, y: v < 0 ? y1 + 1.5 : y0 - 11.5, w: band, h: 10, lines: [words], size: TICK, align: 'center' })
    })
  })
  // Zero has to be on the axis for a filled area to mean anything.
  const hasZero = yMin <= 0 && yMax >= 0
  c.series.forEach((s, i) => {
    if (isDrawnAs(c, s, 'bar')) return
    const isPoints = isDrawnAs(c, s, 'point')
    const whole: Pt[][] = [[]]
    s.values.forEach((v, j) => (v === null ? whole.push([]) : whole.at(-1)!.push([x(j), y(v)])))
    const runs = c.yRange ? whole.flatMap(run => within(run, top, bottom)) : whole
    for (const run of runs.filter(r => r.length)) {
      const base = y(hasZero ? 0 : yMin)
      if (i === 0) for (const r of regions) {
        const piece = between(run, px(Math.max(r.from, pMin)), px(Math.min(r.to, pMax)))
        if (piece.length > 1) shapes.push({ kind: 'line', pts: [[piece[0]![0], base], ...piece, [piece.at(-1)![0], base]], isClosed: true, fill: 'c0', opacity: SHADE })
      }
      const isFilled = isDrawnAs(c, s, 'area') || (hasZero && c.series.length === 1 && !isPoints && !regions.length)
      if (isFilled && run.length > 1) shapes.push({ kind: 'line', pts: [[run[0]![0], base], ...run, [run.at(-1)![0], base]], isClosed: true, fill: SERIES[i]!, opacity: isDrawnAs(c, s, 'area') ? 0.22 : 0.12 })
      if (!isPoints && run.length > 1) shapes.push({ kind: 'line', pts: run, stroke: SERIES[i]!, thick: 1.6, dash: ends || c.series.length === 1 ? undefined : DASHES[i] })
      const r = 2.2
      if (isPoints || run.length === 1 || (!c.isFunction && run.length <= 24)) for (const [cx, cy] of run) shapes.push({ kind: 'ellipse', x: cx - r, y: cy - r, w: r * 2, h: r * 2, fill: SERIES[i]! })
    }
    if (ends) shapes.push({ kind: 'text', x: right + 5, y: bottom - ends[i]! - 6, w: W - right - 6, h: 12, lines: [s.name], size: NAME, align: 'left' })
  })
  // A named line across the chart, its name beside its top end, a row lower for each one it would run into.
  let taken: { to: number; row: number }[] = []
  for (const m of c.positions ? (c.marks ?? []) : []) {
    if (m.at < pMin || m.at > pMax) continue
    const at = px(m.at)
    const w = textWidth(m.name, TICK) + 4
    const isLeft = at + 4 + w > right
    const from = isLeft ? at - 4 - w : at + 4
    taken = taken.filter(t => t.to > from)
    const row = [0, 1, 2, 3].find(k => !taken.some(t => t.row === k)) ?? 0
    taken.push({ to: from + w, row })
    shapes.push({ kind: 'line', pts: [[at, top], [at, bottom]], stroke: 'muted', thick: 1, dash: 'dashed' })
    shapes.push({ kind: 'text', x: from, y: top + row * 10, w, h: 10, lines: [m.name], size: TICK, align: isLeft ? 'right' : 'left' })
  }
  return { width: W, height: low + 6, shapes }
}

/** How much of the ground one shaded range hides. */
const SHADE = 0.2

const isDrawnAs = (c: Chart, s: Series, ...kinds: Chart['kind'][]) => kinds.includes(s.kind ?? c.kind)

/** Where each line ends, up from the axis, when every one can carry its name there: two to four lines, ends a word's height apart. */
function namedEnds(c: Chart, up: (v: number) => number): number[] | undefined {
  if (c.series.length < 2 || c.series.length > 4 || !c.series.every(s => isDrawnAs(c, s, 'line', 'area'))) return undefined
  if (c.series.some(s => textWidth(s.name, NAME) > 110)) return undefined
  const ends = c.series.map(s => s.values.at(-1))
  if (ends.some(v => v === null || v === undefined)) return undefined
  const heights = ends.map(v => up(v as number))
  const sorted = [...heights].sort((a, b) => a - b)
  return sorted.every((h, i) => i === 0 || h - sorted[i - 1]! >= 10) ? heights : undefined
}

/** A line's parts between two heights, each cut where it leaves; a leap from above the one to below the other is no line at all. */
function within(run: readonly Pt[], top: number, bottom: number): Pt[][] {
  const out: Pt[][] = [[]]
  const isIn = (p: Pt) => p[1] >= top - 1e-6 && p[1] <= bottom + 1e-6
  const cross = (a: Pt, b: Pt): Pt => {
    const edge = (isIn(a) ? b : a)[1] < top ? top : bottom
    return [a[0] + ((b[0] - a[0]) * (edge - a[1])) / (b[1] - a[1] || 1), edge]
  }
  run.forEach((p, i) => {
    const before = run[i - 1]
    if (before && isIn(before) !== isIn(p)) out.at(-1)!.push(cross(before, p))
    if (isIn(p)) out.at(-1)!.push(p)
    else if (out.at(-1)!.length) out.push([])
  })
  return out
}

/** The part of a line between two places along the bottom, cut where it crosses them. */
function between(run: readonly Pt[], from: number, to: number): Pt[] {
  const out: Pt[] = []
  for (let i = 0; i < run.length; i++) {
    const [x1, y1] = run[i]!
    const before = run[i - 1]
    for (const edge of [from, to]) {
      if (before && before[0] < edge && x1 > edge) out.push([edge, before[1] + ((y1 - before[1]) * (edge - before[0])) / (x1 - before[0])])
    }
    if (x1 >= from && x1 <= to) out.push([x1, y1])
  }
  return out
}

function cut(whole: string, maxPt: number, size = TICK): string {
  const text = headOf(whole, 200)
  if (textWidth(text, size) <= maxPt) return text
  let out = ''
  for (const ch of text) {
    if (textWidth(`${out}${ch}…`, size) > maxPt) break
    out += ch
  }
  return `${out}…`
}
