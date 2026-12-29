// The timeline: a lane per agent on one time axis, so what ran side by side,
// what waited and what took long reads at a glance. Text only, so it draws on
// every surface; no `$`.
import type { AgentsTabAgent } from '../../types'
import { elapsed } from '../model'
import { LOOK, glyph } from '../shared/look'
import type { Motion } from '../shared/motion'
import { lookOf } from './cards'
import { cutLine, fit } from './lines'
import type { Ink, Part, Run } from './lines'
import { isEnded, isLive, lastHeard } from './model'
import { clockAt, cutName, cutTo, widthOf } from './text'

// The least an axis spans, so a lane of a few seconds isn't stretched across
// the pane. It widens the cells; the axis still ends at now, or at the last end.
const MIN_SPAN_MS = 10_000

// What a cell shows, the higher winning where two meet in one cell.
type Kind = 0 | 1 | 2 | 3 | 4 | 5
const NONE = 0
const UNSEEN = 1
const ALIVE = 2
const WAIT = 3
const THINK = 4
const TOOL = 5

const CELL: Record<Kind, { char: string; color?: Ink }> = {
  0: { char: ' ' },
  1: { char: '~', color: 'subtle' },
  2: { char: '·', color: 'subtle' },
  3: { char: '┄', color: 'warning' },
  4: { char: '╌', color: 'claude' },
  5: { char: '━', color: 'claude' },
}

// The history's digits (1 a run, 2 a wait, 3 a request, 4 a tool) as cells.
const FROM_HISTORY: Record<string, Kind> = { '1': ALIVE, '2': WAIT, '3': THINK, '4': TOOL }

export type LaneInput = {
  /** The agents drawn, in the cards' order. */
  agents: readonly AgentsTabAgent[]
  names: ReadonlyMap<string, string>
  now: number
  width: number
  /** The rows the timeline may take: its axis, lanes and legend. */
  rows: number
  motion: Pick<Motion, 'frame' | 'isMoving'>
}

type Lane = { agent?: AgentsTabAgent; members: AgentsTabAgent[]; depth: number; label: string }

/** Agents under their parent: each root by when it started, its children after it. */
export function nested(agents: readonly AgentsTabAgent[]): { agent: AgentsTabAgent; depth: number }[] {
  const ids = new Set(agents.map(a => a.id))
  const parentOf = (a: AgentsTabAgent) => (a.origin?.kind === 'agent' && ids.has(a.origin.id) && a.origin.id !== a.id ? a.origin.id : undefined)
  const children = new Map<string, AgentsTabAgent[]>()
  for (const a of agents) {
    const p = parentOf(a)
    if (p) children.set(p, [...(children.get(p) ?? []), a])
  }
  const byStart = (x: AgentsTabAgent, y: AgentsTabAgent) => x.startedAt - y.startedAt || x.id.localeCompare(y.id)
  const out: { agent: AgentsTabAgent; depth: number }[] = []
  const seen = new Set<string>()
  const walk = (a: AgentsTabAgent, depth: number) => {
    if (seen.has(a.id)) return
    seen.add(a.id)
    out.push({ agent: a, depth })
    for (const c of [...(children.get(a.id) ?? [])].sort(byStart)) walk(c, depth + 1)
  }
  for (const a of agents.filter(a => !parentOf(a)).sort(byStart)) walk(a, 0)
  // A loop of parents names no root: draw what is left at the top.
  for (const a of [...agents].sort(byStart)) walk(a, 0)
  return out
}

// Too many lanes for the rows: running ones stay, then the latest to finish;
// the rest share one lane that says how many it holds.
function thin(tree: { agent: AgentsTabAgent; depth: number }[], most: number, names: ReadonlyMap<string, string>): Lane[] {
  const lane = (agent: AgentsTabAgent, depth: number): Lane => ({ agent, members: [agent], depth, label: names.get(agent.id) ?? agent.id })
  if (tree.length <= most) return tree.map(t => lane(t.agent, t.depth))
  const room = Math.max(0, most - 1)
  const rank = (a: AgentsTabAgent) => (isLive(a.status) ? 0 : a.status === 'idle' ? 1 : 2)
  const keep = new Set(
    [...tree]
      .sort((x, y) => rank(x.agent) - rank(y.agent) || (y.agent.endedAt ?? y.agent.startedAt) - (x.agent.endedAt ?? x.agent.startedAt))
      .slice(0, room)
      .map(t => t.agent.id),
  )
  const kept = tree.filter(t => keep.has(t.agent.id))
  const rest = tree.filter(t => !keep.has(t.agent.id)).map(t => t.agent)
  // Depth counts only the ancestors still drawn.
  const byId = new Map(tree.map(t => [t.agent.id, t.agent]))
  const depthOf = (a: AgentsTabAgent) => {
    let depth = 0
    let at = a.origin?.kind === 'agent' ? byId.get(a.origin.id) : undefined
    for (let hops = 0; at && hops < 8; hops++) {
      if (keep.has(at.id)) depth += 1
      at = at.origin?.kind === 'agent' ? byId.get(at.origin.id) : undefined
    }
    return depth
  }
  // With room for one lane alone, it holds them all.
  const label = kept.length ? `+${rest.length} more` : `all ${rest.length}`
  return [...kept.map(t => lane(t.agent, depthOf(t.agent))), { members: rest, depth: 0, label }]
}

/**
 * The words every lane's name starts with, which can be left out so the lanes
 * can be told apart in a narrow label column: "shard 5 of the suite", "shard 7
 * of the suite" read as "5 of the suite", "7 of the suite".
 */
export function sharedLead(names: readonly string[]): string {
  if (names.length < 2) return ''
  const split = names.map(n => n.split(' '))
  const first = split[0] ?? []
  let words = 0
  while (words < first.length - 1 && split.every(w => w.length > words + 1 && w[words] === first[words])) words += 1
  return words ? `${first.slice(0, words).join(' ')} ` : ''
}

/**
 * Whether to leave the shared lead out: only when some name doesn't fit its
 * column whole, and never when all that would be left of one is its number
 * (`scout #2` would read as `#2`).
 */
export function isLeadDropped(names: readonly string[], lead: string, room: number): boolean {
  if (!lead || names.every(n => widthOf(n) <= room)) return false
  return !names.some(n => /^#\d+$/.test(n.slice(lead.length)))
}

type Interval = { kind: Kind; start: number; end: number }

function intervalsOf(a: AgentsTabAgent, now: number): Interval[] {
  const isOn = isLive(a.status)
  // Where what is known of it ends: now while it runs, its end once over; with
  // an end unseen, the last moment it was known to run.
  const last = isOn ? now : a.isEndUnseen ? (a.aliveUntil ?? a.startedAt) : (a.endedAt ?? lastHeard(a))
  const out: Interval[] = []
  // Before the cockpit saw it, and between its last known moment and an end
  // seen only later: not known, drawn so.
  if (!a.isWhole && a.seenAt > a.startedAt) out.push({ kind: UNSEEN, start: a.startedAt, end: a.seenAt })
  if (a.isEndUnseen && a.endedAt !== undefined) out.push({ kind: UNSEEN, start: last, end: a.endedAt })
  const seenFrom = a.isWhole ? -Infinity : a.seenAt
  const alive = (start: number, end: number) => {
    const from = Math.max(start, seenFrom)
    if (end >= from) out.push({ kind: ALIVE, start: from, end })
  }
  // With no run seen, one that ran and ended is drawn alive from its start; an
  // idle one, resting since before it was seen, is not.
  if (a.runs.length === 0 && !a.history && a.status !== 'idle') alive(a.startedAt, last)
  for (const r of a.runs) alive(r.start, Math.min(r.end ?? last, last))
  const lastRun = a.runs.at(-1)
  if (isOn && lastRun?.end !== undefined) alive(lastRun.end, now)
  if (a.history) {
    const { from, step, cells } = a.history
    for (let i = 0; i < cells.length; i++) {
      const kind = FROM_HISTORY[cells[i] ?? '0']
      if (kind) out.push({ kind, start: from + i * step, end: from + (i + 1) * step - 1 })
    }
  }
  for (const s of a.spans) out.push({ kind: s.kind === 'tool' ? TOOL : s.kind === 'think' ? THINK : WAIT, start: s.start, end: s.end })
  for (const t of a.tools) out.push({ kind: TOOL, start: t.since, end: now })
  if (a.requestSince !== undefined) out.push({ kind: THINK, start: a.requestSince, end: now })
  if (a.waitSince !== undefined) out.push({ kind: WAIT, start: a.waitSince, end: now })
  return out
}

function cellsOf(intervals: readonly Interval[], t0: number, step: number, count: number): Kind[] {
  const cells: Kind[] = new Array(count).fill(NONE)
  for (const iv of intervals) {
    if (iv.end < t0) continue
    const from = Math.max(0, Math.floor((iv.start - t0) / step))
    const to = Math.min(count - 1, Math.floor((Math.max(iv.end, iv.start) - t0) / step))
    for (let i = from; i <= to; i++) if ((cells[i] ?? NONE) < iv.kind) cells[i] = iv.kind
  }
  return cells
}

// Runs of one color, so a lane is a few Texts, not one a cell.
function runsOf(chars: readonly { char: string; color?: Ink }[]): Run[] {
  const out: Run[] = []
  for (const c of chars) {
    const last = out.at(-1)
    if (last && last.color === c.color) out[out.length - 1] = { ...last, text: last.text + c.char }
    else out.push({ text: c.char, color: c.color })
  }
  return out
}

const padTo = (text: string, width: number) => text + ' '.repeat(Math.max(0, width - widthOf(text)))

/** The label column's width: what's left goes to time. */
export function labelWidth(width: number): number {
  if (width < 36) return Math.max(6, Math.min(9, width - 12))
  if (width < 56) return 12
  if (width < 80) return 15
  return 19
}

// A span in its largest unit alone, for a label column too narrow for 3:00:03.
function coarse(ms: number): string {
  const s = Math.floor(ms / 1000)
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m` : `${Math.floor(s / 3600)}h`
}

/**
 * The timeline as lines, never more than `rows`: the axis, a lane each, and a
 * legend. Short of room, the legend goes first, then the axis rule, then lanes
 * share one. Empty with no agents.
 */
export function timeline(input: LaneInput): Run[][] {
  const { agents, now, width, motion } = input
  if (!agents.length) return []
  const rows = Math.max(1, input.rows)
  const label = labelWidth(width)
  const count = Math.max(4, width - label)
  const hasLegend = rows >= 5
  const hasRule = rows >= 4
  const laneRows = rows === 1 ? 1 : Math.max(1, rows - 1 - (hasRule ? 1 : 0) - (hasLegend ? 1 : 0))
  const lanes = thin(nested(agents), laneRows, input.names)

  // While anything runs the axis ends at now; once nothing does, where the
  // last one ended. A short span reaches back further, never forward.
  const isAnyLive = agents.some(a => isLive(a.status))
  const t1 = isAnyLive ? now : Math.max(...agents.map(a => a.endedAt ?? lastHeard(a)))
  const t0 = Math.min(Math.min(...agents.map(a => a.startedAt)), t1 - MIN_SPAN_MS)
  const step = (t1 - t0) / count

  // The axis: real times at its ends, and its middle when there is room.
  const hasMiddle = count >= 34
  const right = isAnyLive ? 'now' : clockAt(t1)
  const left = clockAt(t0)
  const mid = Math.floor(count / 2)
  const top = new Array<string>(count).fill(' ')
  const put = (text: string, at: number) => [...text].forEach((ch, i) => (top[at + i] = ch))
  put(left, 0)
  if (count >= left.length + right.length + 2) put(right, count - right.length)
  if (hasMiddle) {
    const midText = clockAt(t0 + (t1 - t0) / 2)
    put(midText, mid - Math.floor(midText.length / 2))
  }
  const rule = [...'─'.repeat(count)]
  rule[0] = '├'
  rule[count - 1] = '┤'
  if (hasMiddle) rule[mid] = '┼'
  // What the axis covers, in the label column: the last so long, up to now,
  // or over so long. The word stays; the span gives up its smaller units.
  const word = isAnyLive ? 'last' : 'over'
  const said = [`${word} ${elapsed(t1 - t0)}`, `${word} ${coarse(t1 - t0)}`].find(s => widthOf(s) <= label - 1) ?? cutTo(coarse(t1 - t0), label - 1)
  const axis: Run[][] = [[{ text: padTo(said, label), color: 'subtle' }, { text: top.join(''), color: 'subtle' }]]
  if (hasRule) axis.push([{ text: ' '.repeat(label) }, { text: rule.join(''), color: 'subtle' }])

  const named = lanes.filter(l => l.agent).map(l => l.label)
  const lead = sharedLead(named)
  const isLead = isLeadDropped(named, lead, label - 1)
  const drawn = new Set<Kind>()
  const laneLines = lanes.map((lane, row) => {
    const cells = lane.members.reduce<Kind[]>(
      (acc, a) => cellsOf(intervalsOf(a, now), t0, step, count).map((k, i) => Math.max(acc[i] ?? NONE, k) as Kind),
      new Array(count).fill(NONE),
    )
    for (const k of cells) drawn.add(k)
    const chars = cells.map(k => CELL[k])
    const a = lane.agent
    // Its end, or where it stands now, in its state's glyph; a shared lane
    // marks now while any of its agents runs. An end seen only later is
    // marked where it was known, after the stretch drawn as not seen.
    const { look } = a ? lookOf(a.status) : { look: lane.members.some(m => isLive(m.status)) ? ('running' as const) : undefined }
    const at = !a ? (look ? now : undefined) : isLive(a.status) ? now : isEnded(a.status) ? a.endedAt : (a.runs.at(-1)?.end ?? now)
    if (look && at !== undefined && at >= t0) {
      const i = Math.max(0, Math.min(count - 1, Math.floor((at - t0) / step)))
      chars[i] = { char: glyph(look, motion, row), color: LOOK[look].color }
    }
    const prefix = lane.depth > 0 ? `${'  '.repeat(Math.min(3, lane.depth) - 1)}└ ` : ''
    const shown = a && isLead && lane.label.startsWith(lead) ? lane.label.slice(lead.length) : lane.label
    const name = cutName(shown, Math.max(1, label - 1 - widthOf(prefix)))
    return [
      ...(prefix ? [{ text: prefix, color: 'inactive' as const }] : []),
      { text: padTo(name, label - widthOf(prefix)), color: a ? undefined : ('inactive' as const) },
      ...runsOf(chars),
    ]
  })

  // One row alone: the lane, which says how many it holds.
  if (rows === 1) return laneLines.slice(0, 1).map(l => cutLine(l, width))
  const lines = [...axis, ...laneLines]
  if (!hasLegend) return lines
  // Short of room, the signs no lane holds just now give way before the ones on screen.
  const rank = (kind: Kind, among: number) => (drawn.has(kind) ? among : among + 10)
  const legend: Part[] = [
    { line: [{ text: '━', color: 'claude' }, { text: ' tool', color: 'inactive' }], rank: 0 },
    { line: [{ text: '╌', color: 'claude' }, { text: ' thinking', color: 'inactive' }], rank: rank(THINK, 1) },
    { line: [{ text: '┄', color: 'warning' }, { text: ' waiting', color: 'inactive' }], rank: rank(WAIT, 2) },
    { line: [{ text: '·', color: 'inactive' }, { text: ' between', color: 'inactive' }], rank: rank(ALIVE, 3) },
    ...(drawn.has(UNSEEN) ? [{ line: [{ text: '~', color: 'inactive' as const }, { text: ' not seen', color: 'inactive' as const }], rank: 1 }] : []),
  ]
  lines.push(fit(legend, width))
  return lines
}
