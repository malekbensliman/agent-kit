// A card per agent, as lines laid out to the pane's width, and the totals
// above them. No `$`: the drawing turns these lines into elements.
import type { AgentsTabAgent, AgentsTabStatus, AgentsTabTally } from '../../types'
import { elapsed } from '../model'
import { LOOK, glyph } from '../shared/look'
import type { Look } from '../shared/look'
import type { Motion } from '../shared/motion'
import { cutLine, fit, flow, widthOfLine } from './lines'
import type { Ink, Line, Part, Run } from './lines'
import { activityOf, figuresOf, hasFigures, inputOf, isEnded, isLive, runsOf, timeOf } from './model'
import type { Activity, Figures, Totals } from './model'
import { clockAt, cutName, cutTo, minuteAt, shortModel, tokenCount, widthOf, wrapWords } from './text'

/** Where a card's lines start, under its name. */
export const INDENT = 4
const MESSAGE_ROWS = 3
const NOTE_ROWS = 2
const COVERS_ROWS = 3

/** A state's look and its word: finished well, failed and stopped are three things. */
export function lookOf(status: AgentsTabStatus): { look: Look; word: string } {
  switch (status) {
    case 'running':
      return { look: 'running', word: 'running' }
    case 'waiting':
      return { look: 'waiting', word: 'waiting' }
    case 'pending':
      return { look: 'idle', word: 'not started' }
    case 'idle':
      return { look: 'idle', word: 'idle' }
    case 'completed':
      return { look: 'done', word: 'done' }
    case 'failed':
      return { look: 'error', word: 'failed' }
    case 'stopped':
      return { look: 'idle', word: 'stopped' }
    case 'unknown':
      return { look: 'idle', word: 'end unseen' }
  }
}

const wordInk = (look: Look): Ink => (look === 'error' ? 'error' : look === 'waiting' ? 'warning' : look === 'done' ? 'success' : 'inactive')

const sub = (text: string): Run => ({ text, color: 'inactive' })

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

// ── times ────────────────────────────────────────────────────────────────────

// The room an elapsed time takes until it gains a place: 9s and 59s take
// three cells, 1:00 to 9:59 four, and so on, so a time that grows moves
// nothing after it until then.
function timeRoom(ms: number): number {
  const s = ms / 1000
  return s < 60 ? 3 : s < 600 ? 4 : s < 3600 ? 5 : s < 36_000 ? 7 : 8
}

/** A time as a part that keeps its room: `word` before it, `mark` (≤, ≥) on it, digits of one width. */
function timePart(ms: number, rank: number, word = '', mark = ''): Part {
  const value = `${mark}${elapsed(ms)}`
  const room = widthOf(mark) + timeRoom(ms)
  const time = (text: string): Run => ({ text, color: 'inactive', isTabular: true })
  return {
    line: [time(word ? `${word} ${value}` : value)],
    ...(word ? { short: [time(value)], shortReserve: room } : {}),
    rank,
    reserve: (word ? widthOf(word) + 1 : 0) + room,
  }
}

// ── tokens ───────────────────────────────────────────────────────────────────

const cachedShare = (t: AgentsTabTally) => (inputOf(t) ? Math.round((t.cacheRead / inputOf(t)) * 100) : 0)

/** In and out, apart: in is what the requests read, most of it from the cache. */
export function tokenParts(t: AgentsTabTally, cachedRank = 2): Part[] {
  const share = cachedShare(t)
  return [
    { line: [sub('in '), { text: tokenCount(inputOf(t)) }], rank: 0 },
    ...(share > 0 ? [{ line: [sub(`${share}% cached`)], rank: cachedRank }] : []),
    { line: [sub('out '), { text: tokenCount(t.output) }], rank: 0 },
  ]
}

// A count's room: four cells hold every count below ten million, so the
// folded form chosen depends on the pane's width, not on the count.
const countRoom = (n: number) => Math.max(4, widthOf(tokenCount(n)))

// From this width a folded card says `in 10k out 250`; below it, `10k/250`.
// One form for the whole pane, whatever the counts or the names beside them.
const WIDE_TOKENS = 56

/**
 * In and out in a few cells, for a folded card. `+` marks figures that are
 * only what the cockpit saw of an agent that began before it; where nothing is
 * known it says so, and 0/0 is drawn only for a true zero.
 */
export function tokensBrief(a: AgentsTabAgent, f: Figures, width = WIDE_TOKENS): Part {
  if (!hasFigures(f)) {
    const isUnknown = f.isPartial || f.unreported > 0
    const word = f.isPartial ? 'tokens not seen' : f.unreported > 0 ? 'no usage reported' : isLive(a.status) || a.status === 'idle' ? 'no tokens yet' : 'no requests'
    return { line: [sub(word)], short: [sub(isUnknown ? '?/?' : '0/0')], rank: 2 }
  }
  const t = f.tally
  const more = f.isPartial ? '+' : ''
  const input = `${tokenCount(inputOf(t))}${more}`
  const output = `${tokenCount(t.output)}${more}`
  const room = countRoom(inputOf(t)) + countRoom(t.output) + 2 * more.length
  const short: Line = [{ text: input }, sub('/'), { text: output }]
  if (width < WIDE_TOKENS) return { line: short, rank: 2 }
  return {
    line: [sub('in '), { text: input }, sub(' out '), { text: output }],
    short,
    rank: 2,
    // The short form reserves nothing: at the narrowest widths a cell saved
    // keeps the tokens on the line.
    reserve: 'in '.length + ' out '.length + room,
  }
}

/** What a card's figures cover: which requests, and from when, when the cockpit came in late. */
export function coversOf(a: AgentsTabAgent, f: Figures, isLiveNow: boolean): string {
  const since = `seen from ${minuteAt(a.seenAt)}`
  if (f.source === 'cost') return `all its requests, as /cost counts them; ${since}`
  if (!hasFigures(f)) {
    const what =
      f.unreported > 0 ? `${plural(f.unreported, 'request')}, no usage reported`
      : isLiveNow ? 'no usage reported yet'
      : f.isPartial ? 'no requests seen'
      : 'no requests made'
    return f.isPartial ? `${what}; ${since}` : what
  }
  const counted = f.source === 'turns' ? 'its turns’ totals' : plural(f.requests, 'request')
  const what = f.unreported > 0 ? `${counted}, ${f.unreported} with no usage` : counted
  return f.isPartial ? `${what} ${since}; earlier ones not seen` : what
}

// ── what it does now ─────────────────────────────────────────────────────────

/** The activity, with its short form: a tool's name alone, a word. */
function activityParts(act: Activity, now: number, isBrief: boolean): Part[] {
  // Folded, the card's one time is its own: a tool's would stand beside it unexplained.
  const since = (at: number | undefined, mark = '') => (at === undefined || isBrief ? [] : [timePart(now - at, 0, '', mark)])
  switch (act.kind) {
    case 'tool': {
      const name = act.text.split(':')[0] ?? act.text
      return [
        { line: [{ text: act.text }], short: [{ text: name }], rank: isBrief ? 3 : 0, isFlexible: !isBrief, min: 10 },
        ...since(act.since),
        ...(act.more > 0 ? [{ line: [sub(`+${act.more} more`)], short: [sub(`+${act.more}`)], rank: 4 }] : []),
      ]
    }
    case 'think':
      return [{ line: [{ text: 'thinking', color: 'claude' }], rank: isBrief ? 3 : 0 }, ...since(act.since)]
    case 'waiting':
      // A wait first seen long after anything was heard began before then.
      return [{ line: [{ text: 'waiting', color: 'warning' }], rank: isBrief ? 3 : 0 }, ...since(act.since, act.isUnseen ? '≥' : '')]
    case 'between':
      return [{ line: [sub('between steps')], short: [sub('between')], rank: isBrief ? 4 : 0 }]
    case 'starting':
      return [{ line: [sub('starting')], rank: isBrief ? 4 : 0 }]
    case 'unseen':
      return [{ line: [sub('nothing seen yet')], short: [sub('unseen')], rank: isBrief ? 4 : 0 }]
    case 'pending':
      return [{ line: [sub('not started')], rank: isBrief ? 4 : 0 }]
    case 'idle':
      return [{ line: [sub('waits for a message')], short: [sub('idle')], rank: isBrief ? 4 : 0 }]
    case 'ended': {
      if (act.at === undefined) return []
      const clock = clockAt(act.at)
      const minute = minuteAt(act.at)
      const [line, short] =
        act.hasLeft ? [`left the agent list ${act.isUnseen ? 'by ' : ''}${clock}`, `left the list ${act.isUnseen ? 'by ' : ''}${minute}`]
        : act.isUnseen ? [`ended unseen, by ${clock}`, `ended unseen by ${minute}`]
        : [`ended ${clock}`, undefined]
      return [{ line: [sub(line)], ...(short ? { short: [sub(short)] } : {}), rank: isBrief ? 4 : 0 }]
    }
  }
}

const noteOf = (act: Activity) => (act.kind === 'ended' || act.kind === 'idle' ? act.note : undefined)
const noteInk = (act: Activity): Ink => ((act.kind === 'ended' || act.kind === 'idle') && act.isNoteError ? 'error' : 'inactive')

// ── a card ───────────────────────────────────────────────────────────────────

export type CardInput = {
  agent: AgentsTabAgent
  name: string
  /** Display names by id, for who started it. */
  names: ReadonlyMap<string, string>
  now: number
  width: number
  isFolded: boolean
  isInView: boolean
  motion: Pick<Motion, 'frame' | 'isMoving'>
  /** Its place in the list, so neighbouring spinners turn a step apart. */
  row: number
}

export type Card = {
  id: string
  /** The line its fold button holds. */
  head: Run[]
  /** The open card's lines, each already within the width. */
  body: Run[][]
  /** Which press its last line offers: its transcript, or back to the main one. */
  action?: 'view' | 'back'
}

function originText(a: AgentsTabAgent, names: ReadonlyMap<string, string>): string | undefined {
  const o = a.origin
  if (!o) return undefined
  if (o.kind === 'main') return 'by main'
  if (o.kind === 'plugin') return `by plugin ${o.name}`
  return `by ${names.get(o.id) ?? 'an agent'}`
}

// How long it ran: so far while it runs, `took` once over (at most that when
// its end went unseen), `ran` for a teammate between turns; nothing where no
// run was seen to measure.
function timeParts(a: AgentsTabAgent, now: number): Part[] {
  const t = timeOf(a, now)
  const runs = runsOf(a) > 1 ? [{ line: [sub(`${runsOf(a)} runs`)], rank: 4 }] : []
  if (t.ms === undefined) return runs
  return [timePart(t.ms, TIME_RANK, t.kind === 'live' ? '' : t.kind, t.isAtMost ? '≤' : ''), ...runs]
}

// A card's own time gives way after what it does and its tokens; where the
// state's glyph is shared, its word gives way after the time (SHARED_RANK).
const TIME_RANK = 1
const SHARED_RANK = 0.5

export function cardOf(input: CardInput): Card {
  const { agent: a, now, width, motion } = input
  const { look, word } = lookOf(a.status)
  const mark: Line = [sub(input.isFolded ? '▸ ' : '▾ '), { text: glyph(look, motion, input.row), color: LOOK[look].color }, { text: ' ' }]
  // A name cut short keeps its number, so two of one name still read apart.
  const name: Part = {
    line: [{ text: input.name, isBold: true }],
    rank: 0,
    isFlexible: true,
    min: input.isFolded ? 8 : 12,
    isGlued: true,
    cut: width => [{ text: cutName(input.name, width), isBold: true }],
  }
  // Its word: where the glyph is shared (○ is not started, idle, stopped and
  // end unseen alike) the word stays longest, the time going before it.
  const wordPart: Part = { line: [{ text: word, color: wordInk(look) }], rank: look === 'idle' ? SHARED_RANK : 3 }
  const act = activityOf(a)
  const figures = figuresOf(a)
  const note = noteOf(act)

  if (input.isFolded) {
    const doing = isEnded(a.status) || a.status === 'idle'
      ? [wordPart, ...(note ? [{ line: [{ text: note, color: noteInk(act) }], rank: 4 }] : [])]
      : activityParts(act, now, true)
    const head = fit([{ line: mark, rank: 0 }, name, ...doing, ...timeParts(a, now), tokensBrief(a, figures, width)], width)
    return { id: a.id, head, body: [] }
  }

  const head = fit([{ line: mark, rank: 0 }, name, wordPart, ...timeParts(a, now)], width)
  const room = Math.max(4, width - INDENT)
  const indent = (line: Run[]): Run[] => [{ text: ' '.repeat(INDENT) }, ...line]
  const body: Run[][] = []

  if (a.task && a.task !== input.name && !input.name.startsWith(`${a.task} #`)) body.push(indent(cutLine([sub(a.task)], room)))

  const model = shortModel(a.model)
  const by = originText(a, input.names)
  const meta: Part[] = [
    ...(a.type ? [{ line: [sub(a.type)], rank: 1 }] : []),
    ...(model ? [{ line: [sub(model)], rank: 2 }] : []),
    ...(a.effort ? [{ line: [sub(a.effort)], rank: 4 }] : []),
    ...(by ? [{ line: [sub(by)], rank: 3 }] : []),
  ]
  if (meta.length) body.push(indent(fit(meta, room, [sub(' · ')])))

  const doing = activityParts(act, now, false)
  if (doing.length) body.push(indent(fit(doing, room)))
  // Why it ended, or how a teammate's last turn went, on lines of its own, so
  // no width leaves it out.
  if (note) for (const row of wrapWords([note], room, NOTE_ROWS)) body.push(indent([{ text: row, color: noteInk(act) }]))

  const covers = coversOf(a, figures, isLive(a.status))
  if (hasFigures(figures)) {
    const numbers = fit(tokenParts(figures.tally), room, [sub(' · ')])
    const together: Run[] = [...numbers, sub(' · '), sub(covers)]
    if (widthOfLine(together) <= room) body.push(indent(together))
    else {
      body.push(indent(numbers))
      for (const row of wrapWords([covers], room, COVERS_ROWS)) body.push(indent([sub(row)]))
    }
  } else for (const row of wrapWords([covers], room, COVERS_ROWS)) body.push(indent([sub(row)]))

  // Its words: the report's opening once it reported, else what it last said.
  const words = a.report.length ? a.report : a.text.length ? a.text : a.label ? [a.label] : []
  for (const row of wrapWords(words, Math.max(4, room - 2), MESSAGE_ROWS)) body.push(indent([sub('│ '), { text: row }]))

  return { id: a.id, head, body, action: input.isInView ? 'back' : 'view' }
}

// ── above the cards ──────────────────────────────────────────────────────────

/**
 * How many are in each state, and their tokens together. Every state with an
 * agent in it is counted, on as many lines as that takes: the counts add up to
 * the cards. Running, waiting and not started are told apart.
 */
export function totalsLines(t: Totals, width: number): Run[][] {
  const count = (n: number, word: string, color: Ink, short?: string): Part => ({
    line: [{ text: `${n} ${word}`, color }],
    ...(short ? { short: [{ text: `${n} ${short}`, color }] } : {}),
    rank: 0,
  })
  const counts: Part[] = [
    count(t.running, 'running', t.running ? 'claude' : 'inactive', LOOK.running.glyph),
    ...(t.waiting ? [count(t.waiting, 'waiting', 'warning', LOOK.waiting.glyph)] : []),
    ...(t.pending ? [count(t.pending, 'not started', 'inactive')] : []),
    ...(t.idle ? [count(t.idle, 'idle', 'inactive')] : []),
    count(t.done, 'done', t.done ? 'success' : 'inactive', LOOK.done.glyph),
    ...(t.failed ? [count(t.failed, 'failed', 'error', LOOK.error.glyph)] : []),
    ...(t.stopped ? [count(t.stopped, 'stopped', 'inactive')] : []),
    ...(t.unknown ? [count(t.unknown, 'end unseen', 'inactive', 'unseen')] : []),
  ]
  const sep: Line = [sub(' · ')]
  const countLines = flow(counts, width, sep)
  const hasTokens = inputOf(t.tally) > 0 || t.tally.output > 0
  if (!hasTokens && !t.requests && !t.unreported) return countLines
  // What the total covers: the requests counted here, and the agents whose
  // figures come another way.
  // Requests and agents are counted apart, and each says which it counts:
  // "12 requests, 1 with no usage; 1 agent by /cost, 3 seen in part".
  const requests = [
    ...(t.requests ? [plural(t.requests, 'request')] : []),
    ...(t.unreported ? [t.requests ? `${t.unreported} with no usage` : `${plural(t.unreported, 'request')} with no usage`] : []),
  ].join(', ')
  const agents = ([[t.byTurns, 'by turn totals'], [t.byCost, 'by /cost'], [t.inPart, 'seen in part']] as const)
    .filter(([n]) => n > 0)
    .map(([n, how], i) => `${i === 0 ? plural(n, 'agent') : n} ${how}`)
    .join(', ')
  const covers = [requests, agents].filter(Boolean).join('; ')
  // One line when it all fits; else the figures under the counts, and what
  // they cover beside them or, too long for that, on lines of its own: a
  // total never stands without what it covers.
  const numbers = hasTokens ? fit(tokenParts(t.tally, 3), width, sep) : [sub('no usage reported')]
  const wide = hasTokens ? fit(tokenParts(t.tally, 3), Number.MAX_SAFE_INTEGER, sep) : numbers
  const single = countLines.length === 1 ? countLines[0] : undefined
  const tail = covers ? [...sep, sub(covers)] : []
  if (single && widthOfLine([...single, ...sep, ...wide, ...tail]) <= width) return [[...single, ...sep, ...wide, ...tail]]
  if (widthOfLine([...wide, ...tail]) <= width) return [...countLines, [...wide, ...tail]]
  if (widthOfLine([...numbers, ...tail]) <= width) return [...countLines, [...numbers, ...tail]]
  return [...countLines, numbers, ...(covers ? wrapWords([covers], width, 2).map(row => [sub(row)]) : [])]
}

/** What an empty tab says, so empty never looks like broken, and a list that failed never looks like none. */
export function emptyLines(kind: 'reading' | 'none' | 'unlisted' | 'none-running', hidden: number, since: number, width: number): Run[][] {
  const from = since ? ` since ${clockAt(since)}` : ''
  const lines =
    kind === 'reading' ? [[sub('Reading the agent list…')]]
    : kind === 'none' ? [[{ text: `No subagents seen${from}.` }], [sub('Each agent Claude starts gets a card here: its tool, time, tokens and last words.')]]
    : kind === 'unlisted' ? [[{ text: `No subagents seen${from}.` }], [sub('The agent list could not be read, so any that began before may be missing.')]]
    : [[{ text: 'None running now.' }], [sub(`${plural(hidden, 'agent')} not running ${hidden === 1 ? 'is' : 'are'} hidden: r shows ${hidden === 1 ? 'it' : 'them'}.`)]]
  const out: Run[][] = []
  for (const line of lines) for (const row of wrapWords([line.map(r => r.text).join('')], width, 3)) out.push([{ ...line[0], text: row }])
  if (kind === 'reading' && since) out.push(cutLine([sub(`Watching since ${clockAt(since)}.`)], width))
  return out
}

/** Notes for the header: the list's failure, or how many old agents were let go, each wrapped so no width leaves out why. */
export function headNotes(listWhy: string, dropped: number, width: number): Run[][] {
  const out: Run[][] = []
  if (listWhy) {
    const lead = 'agent list: '
    wrapWords([`${lead}${cutTo(listWhy, 200)}`], width, 3).forEach((row, i) =>
      out.push(i === 0 && row.startsWith(lead) ? [{ text: lead, color: 'error' }, { text: row.slice(lead.length), color: 'error' }] : [{ text: row, color: 'error' }]),
    )
  }
  if (dropped) for (const row of wrapWords([`${dropped} older finished ${dropped === 1 ? 'agent' : 'agents'} let go to keep the record small`], width, 2)) out.push([sub(row)])
  return out
}
