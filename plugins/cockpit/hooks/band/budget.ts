// What each row of the band shows at a given width, and which rows show at a
// given height. Pure, so every rule here is tested by itself.
//
// Every row is one line at any width from 28 up. As room runs out, parts give
// way in a fixed order; a number is shown whole or not at all, and text is
// cut with an ellipsis. Widths are in cells (cells.ts), so a CJK title counts
// twice. The targets row may take two lines, since it is the one that keeps
// people safe, and a target is never cut so that `prod` leaves its name.
import { elapsed, tokens } from '../model'
import type { BarView } from '../model'
import { cells, cut, cutName, decidingSpan } from './cells'

/** The space a Box with `gap="sm"` leaves between its children. */
export const GAP = 1
/** What a plain Button's hotkey adds before its label: `q: `. */
export const KEY_CELLS = 3
/** The fold and close Buttons, drawn as SPEC.md draws them: `[▾]`, `[✕]`. */
export const BUTTON_CELLS = 3

/**
 * A running time as wide as the widest it will soon be, so a clock turning
 * from 9s to 10s, or 59s to 1:00, moves nothing else on its row: `m:ss`
 * room up to an hour, `h:mm:ss` past it.
 */
export const steadyTime = (ms: number) => {
  const text = elapsed(ms)
  return text.padStart(text.length <= 5 ? 5 : 7)
}

/** A token count with its unit, as wide as the widest of its kind: `  4k tok`. */
export const steadyTokens = (n: number) => `${tokens(n).padStart(4)} tok`

const sum = (widths: readonly number[]) => {
  const shown = widths.filter(w => w > 0)
  return shown.reduce((a, b) => a + b, 0) + GAP * Math.max(0, shown.length - 1)
}

// ── a bar ─────────────────────────────────────────────────────────────────────

/** The hotkeys a bar's Buttons take; none while the band hasn't the keyboard. */
export type BarKeys = { steps?: string; fold?: string; close?: string }

export type BarPlan = {
  title: string
  dots: 'full' | 'count' | 'none'
  /** Cells of fill; 0 draws none. */
  fill: number
  isPercentShown: boolean
  status: string
  time: string
  isFoldShown: boolean
  isCloseShown: boolean
  /** Cells from the row's left edge to the first dot, where a hover card is placed from. */
  dotsAt: number
  width: number
}

const FILL_MAX = 32
const FILL_MIN = 8
const TITLE_MAX = 28
// Below this the running step's words say too little: the short form reads better.
const LABEL_MIN = 12

/** The cells the dots take: stages in capsules `⦗●◉⦘`, a space between stages. */
export const dotsWidth = (view: BarView) =>
  view.groups.reduce((n, g, i) => n + (i ? 1 : 0) + (g.stage ? 2 : 0) + g.dots.length, 0)

/** How many dots a bar draws before it counts them instead. */
export const MAX_DOTS = 24

// A plan with no progress reported has steps, not a count of done ones.
export const countText = (view: BarView) => (view.state === 'unreported' ? `${view.total} steps` : `${view.done}/${view.total}`)

const isAttention = (view: BarView) => view.state === 'waiting' || view.state === 'failed' || view.state === 'unreported'

/** The words after the fill: long while there's room, then short. */
export function statusForms(view: BarView, labelCells = Number.POSITIVE_INFINITY): { long: string; short: string } {
  switch (view.state) {
    case 'done':
      return { long: `done in ${elapsed(view.elapsedMs)}`, short: 'done' }
    case 'waiting':
      return { long: 'needs your input', short: 'needs you' }
    case 'failed':
      return view.failure === 'refusal' ? { long: 'the model refused', short: 'refused' } : { long: 'the turn ended on an API error', short: 'turn failed' }
    case 'unreported':
      return { long: 'no progress reported', short: 'no progress' }
    case 'running': {
      const at = view.current
      if (!at) return { long: `${view.done} of ${view.total} done`, short: '' }
      // A step with no words of its own is named by its place.
      if (!at.label) return { long: `❮ step ${at.index} of ${view.total} ❯`, short: `step ${at.index}` }
      // Short, the place alone: beside `1/3` and `33%`, `2 of 3` reads as a third figure.
      return { long: `❮ ${cut(at.label, labelCells)} · ${at.index} of ${view.total} ❯`, short: `step ${at.index}` }
    }
    case 'idle':
      return { long: `${view.done} of ${view.total} done`, short: '' }
  }
}

/** The parts of a bar's row that fit in `width` cells, in the order they give way. */
export function planBar(view: BarView, o: { width: number; hasFold: boolean; keys?: BarKeys; since?: string }): BarPlan {
  const keys = o.keys ?? {}
  const label = view.current?.label ?? ''
  const c = {
    titleMax: TITLE_MAX,
    labelCells: Math.max(LABEL_MIN, cells(label)),
    status: 'long' as 'long' | 'short' | 'none',
    dots: (dotsWidth(view) > MAX_DOTS || dotsWidth(view) === 0 ? (view.total ? 'count' : 'none') : 'full') as BarPlan['dots'],
    // A plan with no progress reported has nothing to fill.
    canFill: view.state !== 'unreported',
    isTimeShown: view.state !== 'done',
    isFoldShown: o.hasFold,
    isPercentShown: view.state !== 'unreported',
    isCloseShown: true,
  }
  // Each cut is made once: the plan asks for the same widths many times.
  const memo = new Map<string, string>()
  const once = (key: string, make: () => string) => memo.get(key) ?? (memo.set(key, make()), memo.get(key)!)
  const title = () => once(`t${c.titleMax}`, () => cut(view.title, c.titleMax))
  const titleCells = () => cells(title()) + (keys.steps ? KEY_CELLS : 0)
  const statusText = () => (c.status === 'none' ? '' : once(`s${c.status}${c.labelCells}`, () => (c.status === 'short' ? statusForms(view).short : statusForms(view, c.labelCells).long)))
  // While Claude works the time runs; between turns it is the clock time the
  // bar started, which doesn't age while nothing draws it again.
  const time = () => (!c.isTimeShown ? '' : o.since ? `since ${o.since}` : steadyTime(view.elapsedMs))
  const dotsCells = () => (c.dots === 'full' ? dotsWidth(view) : c.dots === 'count' ? cells(countText(view)) : 0)
  const fixed = () =>
    sum([
      1,
      titleCells(),
      dotsCells(),
      c.isPercentShown ? 4 : 0,
      cells(statusText()),
      cells(time()),
      c.isFoldShown ? BUTTON_CELLS + (keys.fold ? KEY_CELLS : 0) : 0,
      c.isCloseShown ? BUTTON_CELLS + (keys.close ? KEY_CELLS : 0) : 0,
    ])
  const room = () => o.width - fixed() - GAP
  const fits = () => (c.canFill ? room() >= FILL_MIN : fixed() <= o.width)
  // A cell at a time, so a wide character that won't fit gives way whole.
  const shrinkTitle = (least: number) => {
    while (fixed() > o.width && c.titleMax > least) c.titleMax -= 1
  }
  const steps: (() => void)[] = [
    // The running step's words shrink first.
    () => {
      const over = FILL_MIN - room()
      if (over > 0 && view.state === 'running' && view.current) c.labelCells = Math.max(LABEL_MIN, Math.min(c.labelCells, cells(label)) - over)
    },
    () => void (c.status = c.status === 'long' ? 'short' : c.status),
    () => void (c.dots = c.dots === 'full' ? 'count' : c.dots),
    () => void (c.canFill = false),
    () => void (c.isTimeShown = false),
    () => void (c.titleMax = Math.min(c.titleMax, 16)),
    () => void (c.status = isAttention(view) ? c.status : 'none'),
    () => void (c.dots = 'none'),
    () => void (c.isFoldShown = false),
    // What a bar waiting on the person says outlasts most of its title.
    () => void (isAttention(view) && shrinkTitle(8)),
    () => void (c.status = 'none'),
    () => shrinkTitle(3),
    () => void (c.isPercentShown = false),
    () => void (c.isCloseShown = false),
    () => shrinkTitle(1),
  ]
  for (const step of steps) {
    if (fits()) break
    step()
  }
  const fill = c.canFill && room() >= FILL_MIN ? Math.min(FILL_MAX, room()) : 0
  return {
    title: title(),
    dots: c.dots,
    fill,
    isPercentShown: c.isPercentShown,
    status: statusText(),
    time: time(),
    isFoldShown: c.isFoldShown,
    isCloseShown: c.isCloseShown,
    dotsAt: 1 + GAP + titleCells() + GAP,
    width: fixed() + (fill ? GAP + fill : 0),
  }
}

// ── an agent ──────────────────────────────────────────────────────────────────

export type AgentLine = { name: string; type: string; model?: string; effort?: string; tool?: string; elapsedMs: number; tokens: number }

/** `level`: how many of the steps that give way were taken; a block of rows takes its most. */
export type AgentPlan = { indent: number; name: string; kind: string; tool: string; stats: string; width: number; level: number }

/**
 * The parts of an agent's row that fit: its tree branch, glyph, name, kind,
 * current tool, time and tokens. `least` is the level the row's block came
 * to, so every row gives up the same parts and the block reads as one.
 */
export function planAgent(a: AgentLine, width: number, indent = 4, least = 0): AgentPlan {
  const kindFull = [a.type, a.model, a.effort].filter(Boolean).join(' · ')
  const toolFull = a.tool ?? ''
  const c = { indent, nameMax: 32, kindMax: Number.POSITIVE_INFINITY, toolMax: Number.POSITIVE_INFINITY, isTokens: true, isTime: true }
  const name = () => cut(a.name, c.nameMax)
  const kind = () => (c.kindMax > 0 ? cut(kindFull, c.kindMax) : '')
  const tool = () => (c.toolMax > 0 ? cut(toolFull, c.toolMax) : '')
  // The time keeps a steady width, as the tokens follow it; the tokens end
  // the row, so they are planned at the widest they will soon be and drawn as they are.
  const stats = () => [c.isTime ? steadyTime(a.elapsedMs) : '', c.isTokens ? `${tokens(a.tokens)} tok` : ''].filter(Boolean).join(' · ')
  const statsCells = () => cells(stats()) + (c.isTokens ? cells(steadyTokens(a.tokens)) - cells(`${tokens(a.tokens)} tok`) : 0)
  const width_ = () => sum([c.indent, 1, cells(name()), cells(kind()), cells(tool()), statsCells()])
  const over = () => width_() - width
  const steps: (() => void)[] = [
    () => void (c.toolMax = Math.max(16, cells(toolFull) - over())),
    () => void (c.kindMax = Math.max(12, cells(kindFull) - over())),
    () => void (c.kindMax = 0),
    () => void (c.isTokens = false),
    () => void (c.indent = Math.min(c.indent, 2)),
    () => void (c.toolMax = Math.max(10, Math.min(c.toolMax, cells(toolFull)) - over())),
    () => void (c.isTime = false),
    () => void (c.toolMax = 0),
    () => void (c.nameMax = Math.max(4, cells(name()) - over())),
    () => void (c.nameMax = Math.max(1, cells(name()) - over())),
  ]
  let level = 0
  for (const step of steps) {
    if (over() <= 0 && level >= least) break
    step()
    level += 1
  }
  return { indent: c.indent, name: name(), kind: kind(), tool: tool(), stats: stats(), width: width_(), level }
}

/** A block of agent rows planned together: one indent, and the same parts given up on every row. */
export function planAgents(rows: readonly AgentLine[], width: number): AgentPlan[] {
  const indent = Math.min(4, ...rows.map(a => planAgent(a, width).indent))
  const least = Math.max(0, ...rows.map(a => planAgent(a, width, indent).level))
  return rows.map(a => planAgent(a, width, indent, least))
}

/** The one line that sums the agents up: how many run, how many wait, what the latest does. */
export function agentSummary(
  o: { count: number; running: number; waiting: number; latest?: { name: string; tool?: string } },
  width: number,
  hasKey: boolean,
): string {
  const room = width - 2 - (hasKey ? KEY_CELLS : 0) // the fold mark and its space
  const counts = [`${o.count} agent${o.count === 1 ? '' : 's'}`, o.running ? `${o.running} running` : '', o.waiting ? `${o.waiting} waiting` : ''].filter(Boolean)
  const head = counts.join(' · ')
  const latest = o.latest
  if (latest && cells(head) + 10 + 8 <= room) {
    const doing = latest.tool ? `${latest.name}: ${latest.tool}` : latest.name
    return `${head} · latest ${cut(doing, room - cells(head) - 10)}`
  }
  // Fewer words as room runs out; who waits on the person stays longest.
  const forms = [head, [counts[0], o.waiting ? `${o.waiting} waiting` : counts[1]].filter(Boolean).join(' · '), counts[0]!, `${o.count}`]
  return forms.find(form => cells(form) <= room) ?? cut(forms.at(-1)!, room)
}

// ── a step in a bar's list ────────────────────────────────────────────────────

/** `time`: the step's time as drawn, where it isn't its duration (`since 14:05`). */
export type StepLine = { title: string; stage: string; state: 'done' | 'running' | 'pending'; ms?: number; time?: string }

/** The columns of a bar's list of steps, the same for every line so they stand in line. */
export type ListPlan = { titleCells: number; stageCells: number; wordCells: number; timeCells: number; width: number }

const STATE_WORD = { done: 'done', running: 'running', pending: 'ahead' } as const

export const stateWord = (state: StepLine['state']) => STATE_WORD[state]

/** A list's columns: glyph, title, stage, state in words and time; stage and words give way first, then time. */
export function planList(steps: readonly StepLine[], width: number): ListPlan {
  const indent = 3
  const most = (f: (s: StepLine) => number) => Math.max(0, ...steps.map(f))
  // Each column as wide as its widest entry; they give way only when the row is short of room.
  const c = {
    title: most(s => cells(s.title)),
    stage: most(s => cells(s.stage)),
    word: most(s => cells(STATE_WORD[s.state])),
    time: most(s => cells(s.time ?? (s.ms !== undefined ? elapsed(s.ms) : ''))),
  }
  const w = () => sum([indent, 1, c.title, c.stage, c.word, c.time])
  const steps_: (() => void)[] = [
    () => void (c.stage = Math.max(Math.min(c.stage, 10), c.stage - (w() - width))),
    () => void (c.word = 0),
    () => void (c.stage = 0),
    () => void (c.title = Math.max(8, c.title - (w() - width))),
    () => void (c.time = 0),
    () => void (c.title = Math.max(1, c.title - (w() - width))),
  ]
  for (const step of steps_) {
    if (w() <= width) break
    step()
  }
  return { titleCells: c.title, stageCells: c.stage, wordCells: c.word, timeCells: c.time, width: w() }
}

/** Which of a list's steps show in `rows` lines: a window around the current step, and the count left out on each side. */
export function stepsWindow(count: number, current: number, rows: number): { from: number; to: number; above: number; below: number } {
  if (count <= rows) return { from: 0, to: count, above: 0, below: 0 }
  // One line says what is left out.
  const room = Math.max(0, rows - 1)
  const at = current >= 0 ? current : 0
  const from = Math.max(0, Math.min(count - room, at - Math.floor((room - 1) / 2)))
  return { from, to: from + room, above: from, below: count - from - room }
}

// ── the targets row ───────────────────────────────────────────────────────────

export type TargetTone = 'safe' | 'unsafe' | 'note' | 'warn'

/** One part of the targets row: `GCP kiosk-staging`, then a dim tail (` as me@x.io`). */
export type TargetItem = {
  key: string
  label: string
  value: string
  tail?: string
  tone: TargetTone
  /** 0 says the most: alarms, then unsafe targets, safe targets, other areas' parts (3.5), usage, notes. */
  rank: number
  /** Unsafe targets and alarms never leave the row. */
  canDrop: boolean
  /** The value is a target's name, cut around a production part. */
  isName: boolean
  /** The value's short form, where it has one (usage without its reset time). */
  short?: string
  why?: string
}

/** Another area's part of the row, drawn as it came: only its width is known. `isClipped`: cut to the line it stands on alone. */
export type TargetExtra = { key: string; width: number; rank: number; isClipped?: boolean }

/** `more` counts what left the row: targets by their name, since a count of them must not read as anything less. */
export type PlacedItem = { kind: 'item'; item: TargetItem; value: string; tail: string } | { kind: 'extra'; extra: TargetExtra } | { kind: 'more'; count: number; what: 'more' | 'target' }

/** `hidden` is everything that left the row, `hiddenTargets` the targets among it. */
export type TargetsPlan = { lines: PlacedItem[][]; hidden: number; hiddenTargets: number }

/** Between two parts on one line. */
export const SEPARATOR = ' · '

const placedWidth = (p: PlacedItem) =>
  p.kind === 'item' ? cells(p.item.label) + (p.item.label && p.value ? 1 : 0) + cells(p.value) + cells(p.tail)
  : p.kind === 'extra' ? p.extra.width
  : cells(moreText(p.count, p.what))

export const moreText = (count: number, what: 'more' | 'target' = 'more') => (what === 'target' ? `+${count} target${count === 1 ? '' : 's'}` : `+${count} more`)

/** What didn't fit the band's height, by name: `+2 bars`, `+1 agent`. */
export const hiddenText = (count: number, what: 'bar' | 'agent') => `+${count} ${what}${count === 1 ? '' : 's'}`

/** Parts in order, a line at a time; a part never splits across lines. */
function pack(parts: readonly PlacedItem[], width: number): PlacedItem[][] {
  const lines: PlacedItem[][] = []
  let line: PlacedItem[] = []
  let used = 0
  for (const part of parts) {
    const w = placedWidth(part)
    if (line.length && used + cells(SEPARATOR) + w > width) {
      lines.push(line)
      line = []
      used = 0
    }
    used += (line.length ? cells(SEPARATOR) : 0) + w
    line.push(part)
  }
  if (line.length) lines.push(line)
  return lines
}

const minValue = (item: TargetItem) => {
  const key = item.isName ? decidingSpan(item.value) : undefined
  return Math.min(cells(item.value), Math.max(8, key ? key.end - key.start + 2 : 0))
}

/**
 * The targets row in `maxLines` lines of `width` cells where it can. Tails go
 * first, then short forms. Then the row takes one line more, if the band may
 * (`mostLines` is all it may take). Only then do usage and notes leave, long
 * names are cut (around the part that decides their color, so `prod` stays),
 * and the other parts leave: other areas' before any target, each counted,
 * targets as `+N targets` and the rest as `+N more`. Unsafe targets and
 * alarms never leave: they take every line they need, past `mostLines` too,
 * on as few lines as cut names allow.
 */
export function planTargets(items: readonly TargetItem[], extras: readonly TargetExtra[], width: number, maxLines: number, mostLines = maxLines): TargetsPlan {
  type Part = { item?: TargetItem; extra?: TargetExtra; value: string; tail: string; rank: number; canDrop: boolean }
  // A part wider than any line stands on a line of its own, cut to it: it
  // never pushes out parts that fit.
  const fitted = extras.map(extra => (extra.width > width ? { ...extra, width, isClipped: true } : extra))
  let parts: Part[] = [
    ...items.map(item => ({ item, value: item.value, tail: item.tail ?? '', rank: item.rank, canDrop: item.canDrop })),
    ...fitted.map(extra => ({ extra, value: '', tail: '', rank: extra.rank, canDrop: true })),
  ]
  let limit = maxLines
  let hidden = 0
  let hiddenTargets = 0
  const placed = (): PlacedItem[] => [
    ...parts.map((p): PlacedItem => (p.item ? { kind: 'item', item: p.item, value: p.value, tail: p.tail } : { kind: 'extra', extra: p.extra! })),
    ...(hiddenTargets ? [{ kind: 'more', count: hiddenTargets, what: 'target' } as const] : []),
    ...(hidden > hiddenTargets ? [{ kind: 'more', count: hidden - hiddenTargets, what: 'more' } as const] : []),
  ]
  const lineWidth = (line: readonly PlacedItem[]) => line.reduce((n, p, i) => n + (i ? cells(SEPARATOR) : 0) + placedWidth(p), 0)
  const fits = () => {
    const lines = pack(placed(), width)
    return lines.length <= limit && lines.every(line => lineWidth(line) <= width)
  }
  const valueAt = (p: Part, w: number) => {
    const item = p.item!
    const value = item.short && cells(item.short) <= w && cells(item.value) > w ? item.short : item.value
    return item.isName ? cutName(value, w) : cut(value, w)
  }
  const names = () => parts.filter(p => p.item && cells(p.value) > minValue(p.item)).sort((a, b) => cells(b.value) - cells(a.value))
  // The one cut of one name, as small as can be, that makes the row fit; none when no one cut does.
  const cutOne = () => {
    for (const p of names()) {
      const was = p.value
      for (let w = cells(was) - 1; w >= minValue(p.item!); w--) {
        p.value = valueAt(p, w)
        if (fits()) return true
      }
      p.value = was
    }
    return false
  }
  // Every name gives up cells together, the longest first, down to the part
  // that decides its color; as it was when even that doesn't make the row fit.
  const cutAll = () => {
    const was = parts.map(p => p.value)
    for (let round = 0; round < 200 && !fits(); round++) {
      const longest = names()[0]
      if (!longest) break
      longest.value = valueAt(longest, Math.max(minValue(longest.item!), cells(longest.value) - 2))
    }
    if (!fits()) {
      parts.forEach((p, i) => (p.value = was[i]!))
      return false
    }
    // A name gets back what its own line can hold: only the line that was
    // short of room keeps the cut.
    parts.forEach((p, i) => {
      if (!p.item || p.value === was[i]) return
      const cutTo = p.value
      for (let w = cells(was[i]!); w > cells(cutTo); w--) {
        p.value = w === cells(was[i]!) ? was[i]! : valueAt(p, w)
        if (fits()) return
      }
      p.value = cutTo
    })
    return true
  }
  const dropOne = (fromRank: number) => {
    const drop = parts.reduce<Part | undefined>((worst, p) => (p.canDrop && p.rank >= fromRank && (!worst || p.rank >= worst.rank) ? p : worst), undefined)
    if (!drop) return false
    parts = parts.filter(p => p !== drop)
    hidden += 1
    if (drop.item?.isName) hiddenTargets += 1
    return true
  }

  if (!fits()) parts.forEach(p => (p.tail = ''))
  if (!fits()) parts.forEach(p => p.item?.short && (p.value = p.item.short))
  // Any part wider than a line is cut to the line.
  if (!fits()) for (const p of parts) if (p.item && placedWidth({ kind: 'item', item: p.item, value: p.value, tail: p.tail }) > width) p.value = valueAt(p, Math.max(1, width - cells(p.item.label) - 1))
  // A line more, where the band has one, before anything leaves: one, so the
  // row never crowds the bars out for the sake of what may leave.
  const most = Math.max(maxLines, mostLines)
  if (!fits() && limit < most) limit += 1
  while (!fits() && dropOne(4)) {
    // usage and notes leave before any name is cut
  }
  if (!fits()) cutOne()
  // Every name cut keeps every part: better than a part gone.
  if (!fits()) cutAll()
  // Then the other parts that may leave, least important first, each time
  // seeing whether cuts would now do instead.
  while (!fits() && dropOne(0)) if (!fits() && !cutOne()) cutAll()
  if (!fits()) {
    // Only unsafe targets, alarms and what the height left out remain, and
    // they don't fit even with every name cut: a line more is taken, one at
    // a time, cutting again on each. None of them ever leaves, and none
    // loses the part that decides its color: they go before the rows the
    // band may take, on as few lines as they can.
    const kept = parts.map(p => p.value)
    // A line for each part always holds them.
    for (limit = Math.min(limit, most); !cutAll() && limit <= parts.length + 2; limit++) {
      // one line more
    }
    // Past the lines it may take, cut names stay only where they save a line.
    if (limit > most) {
      const cutLines = pack(placed(), width).length
      const cutValues = parts.map(p => p.value)
      parts.forEach((p, i) => (p.value = kept[i]!))
      if (pack(placed(), width).length > cutLines) parts.forEach((p, i) => (p.value = cutValues[i]!))
    }
  }
  return { lines: pack(placed(), width), hidden, hiddenTargets }
}

// ── the band's height ─────────────────────────────────────────────────────────

export type HeightInput = {
  maxRows: number
  targetsLines: number
  /** In the order they are drawn, oldest first. */
  bars: readonly { id: string; isOpen: boolean; steps: number; isListOpen: boolean }[]
  /** The agent rows' block: how many agents, and whether their rows are open. */
  agents: { count: number; isOpen: boolean; hasHeader: boolean }
}

export type HeightPlan = {
  bars: string[]
  /** Lines each open list of steps may take. */
  lists: Record<string, number>
  /** Agent rows shown under their header, if any; -1 when the summary line stands for them, 0 for none. */
  agentRows: number
  isAgentsHeaderShown: boolean
  /** Bars and agents with no room, said in the targets row. */
  hidden: number
  hiddenBars: number
  hiddenAgents: number
}

/**
 * Which rows show in `maxRows`: the targets row always; then running bars,
 * newest first; their open lists of steps; the agents; finished bars; and
 * their lists. What doesn't fit is counted.
 */
export function planHeight(h: HeightInput): HeightPlan {
  let rows = Math.max(0, h.maxRows - h.targetsLines)
  const take = (n: number) => {
    const got = Math.max(0, Math.min(rows, n))
    rows -= got
    return got
  }
  const shown = new Set<string>()
  const lists: Record<string, number> = {}
  const newest = [...h.bars].reverse()
  for (const bar of newest) if (bar.isOpen && take(1)) shown.add(bar.id)
  const list = (bar: HeightInput['bars'][number]) => {
    const rows = shown.has(bar.id) && bar.isListOpen ? take(Math.max(1, bar.steps)) : 0
    if (rows) lists[bar.id] = rows
  }
  for (const bar of newest) if (bar.isOpen) list(bar)
  let agentRows = 0
  let isAgentsHeaderShown = false
  let hiddenAgents = 0
  const count = h.agents.count
  if (count > 0 && !h.agents.isOpen) {
    // Folded: one line stands for them all.
    agentRows = take(1) ? -1 : 0
    hiddenAgents = agentRows === -1 ? 0 : count
  } else if (count > 0) {
    isAgentsHeaderShown = h.agents.hasHeader && take(1) > 0
    agentRows = h.agents.hasHeader && !isAgentsHeaderShown ? 0 : take(count)
    hiddenAgents = count - agentRows
  }
  for (const bar of newest) if (!bar.isOpen && take(1)) shown.add(bar.id)
  for (const bar of newest) if (!bar.isOpen) list(bar)
  const bars = h.bars.filter(b => shown.has(b.id)).map(b => b.id)
  const hiddenBars = h.bars.length - bars.length
  return { bars, lists, agentRows, isAgentsHeaderShown, hidden: hiddenBars + hiddenAgents, hiddenBars, hiddenAgents }
}
