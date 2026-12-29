// What the Session tab keeps, worked out from plain data: no `$` here. Every
// event becomes an op, and `apply` puts it in the record: the turn's tally, the
// checks on Claude's calls, the advisor's consults and the log.
import type { SessionCheck, SessionEntry, SessionQuestion, SessionRecord, SessionTally, SessionTurn } from '../../types'

export const MOST_CHECKS = 80
export const MOST_ENTRIES = 150
export const MOST_QUESTIONS = 20
/** Questions taken from one message: its last ones. */
export const MOST_ASKED = 5
const MOST_FILES = 200

const NOTHING: SessionTally = { requests: 0, calls: 0, edits: 0, files: [], agents: 0, consults: 0, errors: 0, refused: 0 }

export const EMPTY: SessionRecord = {
  turns: 0,
  checks: [],
  counts: { allowed: 0, asked: 0, refused: 0, byYou: 0, byMode: 0 },
  log: [],
  lastEntry: 0,
  consults: { count: 0, ms: 0, untimed: 0, running: {} },
  calls: {},
  agents: [],
}

export type Outcome = NonNullable<SessionCheck['outcome']>

export type Op = { at: number } & (
  | { kind: 'facts'; model?: string; effort?: string; mode?: string }
  | { kind: 'state'; status: string; waitingFor?: string }
  | { kind: 'prompt'; text: string }
  | { kind: 'turn-start'; turnId: string }
  | { kind: 'turn-end'; turnId: string; durationMs: number; reason: string }
  | { kind: 'turn-cost'; turnId: string; side: 'from' | 'to'; usd: number; isRough?: boolean }
  | { kind: 'request' }
  | { kind: 'consult'; name: string; startedAt: number; endedAt?: number }
  | { kind: 'spawn'; id: string; name: string; isAdvisor: boolean }
  | { kind: 'loop-start'; id: string }
  | { kind: 'loop-end'; id: string }
  | { kind: 'check'; id: string; by: string; what: string; decision: SessionCheck['decision']; why?: string; approver?: SessionCheck['approver'] }
  | { kind: 'person-asked'; what: string }
  | { kind: 'mode-refused'; id: string; why?: string }
  | { kind: 'call-start'; id: string; loop: string }
  | { kind: 'call-end'; id: string; by: string; what: string; outcome: Outcome; file?: string; why?: string }
  | { kind: 'question'; text: string }
  | { kind: 'compact' }
)

/** An agent that is there to advise, by its type's name. */
export const isAdvisor = (type: string) => /\b(advisor|adviser|architect)\b/i.test(type.replace(/[_:-]+/g, ' '))

// ── the log ──

function log(r: SessionRecord, at: number, kind: SessionEntry['kind'], text: string, by = ''): SessionRecord {
  const last = r.log.at(-1)
  // The same thing again, one after the other, is one line with a count.
  if (last && last.kind === kind && last.text === text && last.by === by && kind !== 'prompt' && kind !== 'turn') {
    return { ...r, log: [...r.log.slice(0, -1), { ...last, at, times: last.times + 1 }] }
  }
  const id = r.lastEntry + 1
  return { ...r, lastEntry: id, log: [...r.log, { id, at, kind, text, by, times: 1 }].slice(-MOST_ENTRIES) }
}

/** The running turn's tally with something added. Work between turns is in the log alone. */
function count(r: SessionRecord, add: Partial<Omit<SessionTally, 'files'>>, file?: string): SessionRecord {
  if (!r.turn) return r
  const tally = { ...r.turn.tally }
  for (const key of Object.keys(add) as (keyof typeof add)[]) tally[key] += add[key] ?? 0
  if (file && !tally.files.includes(file) && tally.files.length < MOST_FILES) tally.files = [...tally.files, file]
  return { ...r, turn: { ...r.turn, tally } }
}

const without = <V>(from: Readonly<Record<string, V>>, isOut: (id: string, value: V) => boolean): Record<string, V> =>
  Object.fromEntries(Object.entries(from).filter(([id, value]) => !isOut(id, value)))

const setCheck = (r: SessionRecord, at: number, change: Partial<SessionCheck>): SessionRecord =>
  at < 0 ? r : { ...r, checks: r.checks.map((c, i) => (i === at ? { ...c, ...change } : c)) }

const withCost = (t: SessionTurn | undefined, op: Extract<Op, { kind: 'turn-cost' }>): SessionTurn | undefined =>
  t?.id === op.turnId ? { ...t, [op.side === 'from' ? 'costFrom' : 'costTo']: op.usd, ...(op.isRough ? { isRough: true } : {}) } : t

const ENDS: Readonly<Record<string, string>> = { answer: 'answered', aborted: 'stopped', refusal: 'the model refused', error: 'ended in an error' }
export const endText = (reason: string | undefined) => ENDS[reason ?? ''] ?? 'ended'

export function apply(r: SessionRecord, op: Op): SessionRecord {
  switch (op.kind) {
    case 'facts':
      return { ...r, ...(op.model ? { model: op.model, effort: op.effort } : {}), ...(op.mode ? { mode: op.mode } : {}) }
    case 'state':
      return { ...r, waitingFor: op.status === 'waiting' ? (op.waitingFor ?? 'you') : undefined }
    case 'prompt':
      return log(r, op.at, 'prompt', op.text)
    case 'turn-start':
      return { ...r, turns: r.turns + 1, turn: { id: op.turnId, startedAt: op.at, tally: NOTHING } }
    case 'turn-end': {
      const ended = r.turn?.id === op.turnId ? r.turn : undefined
      const next = log({ ...r, calls: without(r.calls, (_, loop) => loop === '') }, op.at, 'turn', endText(op.reason))
      // One whose start nobody heard has no tally to show.
      return ended ? { ...next, turn: undefined, last: { ...ended, endedAt: op.at, durationMs: op.durationMs, reason: op.reason } } : next
    }
    case 'turn-cost':
      return { ...r, turn: withCost(r.turn, op), last: withCost(r.last, op) }
    case 'request':
      return count(r, { requests: 1 })
    case 'consult': {
      const ms = op.endedAt === undefined ? undefined : Math.max(0, op.endedAt - op.startedAt)
      const c = r.consults
      const consults = { ...c, count: c.count + 1, ms: c.ms + (ms ?? 0), untimed: c.untimed + (ms === undefined ? 1 : 0), lastAt: op.startedAt, lastMs: ms }
      return log(count({ ...r, consults }, { consults: 1 }), op.at, 'advisor', op.name)
    }
    case 'spawn': {
      const next = log(count(r, { agents: 1 }), op.at, 'agent', op.name)
      return op.isAdvisor ? { ...next, consults: { ...next.consults, running: { ...next.consults.running, [op.id]: op.at } } } : next
    }
    case 'loop-start':
      return r.agents.includes(op.id) ? r : { ...r, agents: [...r.agents, op.id] }
    case 'loop-end': {
      const startedAt = r.consults.running[op.id]
      const next = { ...r, agents: r.agents.filter(id => id !== op.id), calls: without(r.calls, (_, loop) => loop === op.id) }
      if (startedAt === undefined) return next
      const running = without(r.consults.running, id => id === op.id)
      return apply({ ...next, consults: { ...r.consults, running } }, { kind: 'consult', at: op.at, name: 'advisor agent', startedAt, endedAt: op.at })
    }
    case 'check': {
      const { kind: _, ...check } = op
      const counts = { ...r.counts }
      const key = { allow: 'allowed', ask: 'asked', deny: 'refused' } as const
      // A call checked twice counts once, by its last verdict.
      const was = r.checks.find(c => c.id === op.id)
      if (was) counts[key[was.decision]] -= 1
      counts[key[op.decision]] += 1
      return { ...r, counts, checks: [...r.checks.filter(c => c.id !== op.id), check].slice(-MOST_CHECKS) }
    }
    case 'person-asked': {
      // Raised where nobody can answer too, as in a run with no terminal: then nobody is named.
      const at = r.checks.findLastIndex(c => c.decision === 'ask' && !c.outcome && !c.who && c.approver && c.what === op.what)
      return setCheck(r, at, { who: r.checks[at]?.approver === 'host' ? 'the app' : 'you' })
    }
    case 'mode-refused':
      return setCheck(r, r.checks.findIndex(c => c.id === op.id), { who: 'auto mode', ...(op.why ? { why: op.why } : {}) })
    case 'call-start':
      return { ...r, calls: { ...r.calls, [op.id]: op.loop } }
    case 'call-end': {
      const at = r.checks.findIndex(c => c.id === op.id)
      const check = r.checks[at]
      // Asked about, never put to the person, and run all the same: in auto mode that was auto mode's word.
      const who = check?.decision === 'ask' && !check.who && r.mode === 'auto' && op.outcome !== 'refused' ? { who: 'auto mode' as const } : {}
      let next = setCheck({ ...r, calls: without(r.calls, id => id === op.id) }, at, { outcome: op.outcome, ...who })
      const settled = next.checks[at]
      if (settled?.decision === 'ask' && settled.who && op.outcome !== 'refused') {
        const by = settled.who === 'auto mode' ? 'byMode' : 'byYou'
        next = { ...next, counts: { ...next.counts, [by]: next.counts[by] + 1 } }
      }
      if (op.outcome === 'refused') {
        // One the check refused was counted there.
        if (check?.decision !== 'deny') next = { ...next, counts: { ...next.counts, refused: next.counts.refused + 1 } }
        return log(count(next, { calls: 1, refused: 1 }), op.at, 'refused', op.what, op.by)
      }
      if (op.outcome === 'failed') return log(count(next, { calls: 1, errors: 1 }), op.at, 'error', op.why ? `${op.what} · ${op.why}` : op.what, op.by)
      if (op.file) return log(count(next, { calls: 1, edits: 1 }, op.file), op.at, 'edit', op.what, op.by)
      return count(next, { calls: 1 })
    }
    case 'question':
      return log(r, op.at, 'question', op.text)
    case 'compact':
      return log(r, op.at, 'compact', 'the conversation was compacted')
  }
}

export const applyAll = (r: SessionRecord, ops: readonly Op[]): SessionRecord => ops.reduce(apply, r)

// ── how a call ended ──

// What the model is told of a call that did not run: the person said no, a rule
// or auto mode refused it. Anything else that errs did run.
const REFUSED = /^\s*(?:<[^>]+>)?\s*(?:Error: )?(?:The user (?:doesn't|does not) want to|Permission (?:for|to) .{0,200}?denied|User rejected|.{0,120}?denied by (?:the |your )?(?:Claude Code )?(?:auto mode|permission|hook))/is

export function outcomeOf(result: { deny?: unknown; isError?: unknown; text?: unknown; result?: unknown } | undefined): Outcome {
  if (typeof result?.deny === 'string') return 'refused'
  if (result?.isError !== true) return 'ran'
  const said = typeof result.text === 'string' ? result.text : typeof result.result === 'string' ? result.result : ''
  return REFUSED.test(said.slice(0, 600)) ? 'refused' : 'failed'
}

// ── questions ──

const MARK = '[?？؟]'
const CLOSING = '[*_`)\\]"\'»”’」』）]*'
const ENDS_ASKING = new RegExp(`${MARK}${CLOSING}$`)
// A sentence ends at its mark, before a space and anything but a small letter:
// `e.g. this` and `a.b?c=d` go on. The full-width marks need no space.
const SENTENCES = new RegExp(`(?<=[.!?؟…:]${CLOSING})\\s+(?=[^\\sa-z])|(?<=[。！？])`, 'u')

/** Markdown as its reader sees it: marks gone, a link by its words. Bounded, or a text of brackets alone would take a second. */
const unmarked = (text: string) =>
  text
    .replace(/!?\[([^\][]{0,300})\]\([^)]{0,500}\)/g, '$1')
    .replace(/(\*\*|__|`)/g, '')
    .replace(/(^|\s)[*_](\S[^*_]*)[*_](?=\W|$)/g, '$1$2')
    .trim()

/** The paragraphs and list items of a message, without its code, quotes, tables, rules and headings. */
function blocksOf(markdown: string): string[] {
  const blocks: string[] = []
  let open = ''
  let fence = ''
  const close = () => {
    if (open.trim()) blocks.push(open.trim())
    open = ''
  }
  for (const line of markdown.split(/\r?\n/)) {
    const mark = /^\s*(`{3,}|~{3,})/.exec(line)?.[1]
    if (fence) {
      if (mark && mark[0] === fence[0] && mark.length >= fence.length) fence = ''
      continue
    }
    if (mark) {
      close()
      fence = mark
      continue
    }
    if (!line.trim() || /^\s*(?:>|\||#{1,6}\s|[-*_─━=]{3,}\s*$)/.test(line)) {
      close()
      continue
    }
    const item = /^\s*(?:[-*+•]|\d{1,3}[.)])\s+(.*)$/.exec(line)
    if (item) close()
    open += `${open ? ' ' : ''}${(item ? item[1]! : line).trim()}`
  }
  close()
  return blocks
}

/**
 * The questions a message leaves with its reader. In its last paragraph every
 * one counts. Before that only those a paragraph or a list item ends on: a
 * question with its answer behind it ("Why? Because…") asks nobody.
 */
export function questionsIn(markdown: string): string[] {
  const blocks = blocksOf(markdown)
  const asked: string[] = []
  blocks.forEach((block, i) => {
    const sentences = unmarked(block).split(SENTENCES).map(s => s?.trim() ?? '').filter(Boolean)
    const isLast = i === blocks.length - 1
    const from = sentences.findLastIndex(s => !ENDS_ASKING.test(s)) + 1
    asked.push(...(isLast ? sentences.filter(s => ENDS_ASKING.test(s)) : sentences.slice(from)))
  })
  return [...new Set(asked)].slice(-MOST_ASKED)
}

/** The questions of a dialog that have no answer: all of them when it was dismissed. */
export function unanswered(input: unknown, outcome: Outcome, result: unknown): string[] {
  const questions = (input as { questions?: unknown } | undefined)?.questions
  if (!Array.isArray(questions)) return []
  const texts = questions.map(q => (q as { question?: unknown } | undefined)?.question).filter((q): q is string => typeof q === 'string' && q !== '')
  if (outcome !== 'ran') return texts
  const { answers, response } = (result ?? {}) as { answers?: unknown; response?: unknown }
  // Words of the person's own answer them all, and an answer nobody can read is no lack of one.
  if ((typeof response === 'string' && response) || typeof answers !== 'object' || answers === null) return []
  return texts.filter(text => !(answers as Record<string, unknown>)[text])
}

/** New questions join the list; one asked again moves to its end. */
export function addQuestions(list: readonly SessionQuestion[], texts: readonly string[], at: number, from: SessionQuestion['from']): SessionQuestion[] {
  if (!texts.length) return [...list]
  const added = texts.map((text, i) => ({ id: `q${at}-${i}`, at, text, from, isOlder: false }))
  return [...list.filter(q => !texts.includes(q.text)), ...added].slice(-MOST_QUESTIONS)
}

/**
 * What a press puts in the prompt. Claude Code attaches a file named with `@`
 * once the prompt is sent, and a question's words are Claude's, or a file's it
 * read: an `@` stays only inside a word, as in an address.
 */
export const replyTo = (question: string) => `About "${question.replace(/(?<![A-Za-z0-9])@+|@+(?![A-Za-z0-9])/g, '')}": `

/** A dialog closed: what it got an answer to is off the list. */
export const settleDialog = (list: readonly SessionQuestion[], asked: readonly string[], open: readonly string[]): SessionQuestion[] =>
  list.filter(q => q.from !== 'dialog' || !asked.includes(q.text) || open.includes(q.text))

/** The person wrote: whether that answered anything, nobody can say, so each is only marked. */
export const markOlder = (list: readonly SessionQuestion[]): SessionQuestion[] => list.map(q => (q.isOlder ? q : { ...q, isOlder: true }))

export const waitingOf = (list: readonly SessionQuestion[]) => list.filter(q => !q.isOlder)

// ── words ──

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** What a turn did, in parts; what it didn't do is left out. */
export function tallyParts(t: SessionTally): string[] {
  return [
    plural(t.requests, 'request'),
    plural(t.calls, 'tool call'),
    t.edits ? `${plural(t.edits, 'edit')} in ${plural(t.files.length, 'file')}` : '',
    t.agents ? plural(t.agents, 'agent') : '',
    t.consults ? plural(t.consults, 'consult') : '',
    t.errors ? plural(t.errors, 'error') : '',
    t.refused ? `${t.refused} refused` : '',
  ].filter(Boolean)
}

export const dollars = (usd: number) => (usd > 0 && usd < 0.01 ? 'under $0.01' : `$${usd.toFixed(2)}`)

/** What a turn added to the session's cost, or that it isn't known. */
export function costText(t: SessionTurn): string {
  if (t.costFrom === undefined || t.costTo === undefined) return 'cost not known'
  return `${dollars(Math.max(0, t.costTo - t.costFrom))} added${t.isRough ? ', one price not known' : ''}`
}

const MODES: Readonly<Record<string, string>> = {
  default: 'asks before it acts',
  acceptEdits: 'accepts edits',
  bypassPermissions: 'bypasses permissions',
  plan: 'plan mode',
  dontAsk: "refuses what isn't allowed",
  auto: 'auto mode',
}
export const modeText = (mode: string | undefined) => (mode === undefined ? 'mode not heard yet' : (MODES[mode] ?? mode))

/** How a check went, in words. */
export function checkText(c: SessionCheck): string {
  const { who } = c
  if (c.decision === 'deny') return 'refused'
  if (c.decision === 'allow') return c.outcome === 'refused' ? 'allowed, then refused' : 'allowed'
  if (!c.outcome) return who ? `asked ${who}` : 'asked'
  if (c.outcome === 'refused') return who ? `refused by ${who}` : 'asked, refused'
  return who ? `allowed by ${who}` : 'asked, then ran'
}

/** What was let through and by whom, and what was refused: two lines for the box. */
export function countLines({ allowed, asked, refused, byYou, byMode }: SessionRecord['counts']): [string, string] {
  return [`${allowed} allowed · ${byMode ? `${byMode} by auto mode` : `${asked} asked`}`, `${byYou ? `${byYou} by you · ` : ''}${refused || 'none'} refused`]
}

/** Worth a line without asking for all: anything that wasn't simply allowed. */
export const isNotable = (c: SessionCheck) => c.decision !== 'allow' || c.outcome === 'refused'

/** The dots between two boxes: one lit, moving toward the far end while work goes that way. */
export function dots(width: number, isActive: boolean, motion: { frame: number; isMoving: boolean }): { before: string; lit: string; after: string } {
  const n = Math.max(1, width)
  if (!isActive) return { before: '·'.repeat(n), lit: '', after: '' }
  const at = motion.isMoving ? motion.frame % n : n - 1
  return { before: '·'.repeat(at), lit: '●', after: '·'.repeat(n - at - 1) }
}
