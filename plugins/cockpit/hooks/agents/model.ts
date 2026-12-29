// The Agents tab's record: what the engine said of each agent, kept small. No
// `$`, so every rule is unit-tested.
//
// Hooks turn events into ops, already cleaned; the tab gathers them and
// applies them a few times a second. $.agent.list() is one more op, read only
// while the tab is shown: it names agents the cockpit didn't see start, and
// says how those it did are doing.
import type {
  AgentsTabAgent,
  AgentsTabHistory,
  AgentsTabOrigin,
  AgentsTabRecord,
  AgentsTabSpan,
  AgentsTabStatus,
  AgentsTabTally,
  AgentsTabTokens,
} from '../../types'

// ── limits ───────────────────────────────────────────────────────────────────

/** Agents the record keeps; past it the oldest finished go first. */
export const MAX_AGENTS = 60
// Loops no spawn or list has named yet. The engine's own forks (compaction,
// memory) are such loops and never get named, so they are let go.
const MAX_UNNAMED = 16
const UNNAMED_MS = 10 * 60_000
/** Spans and runs kept apart; past them the oldest go into a coarse history. */
export const MAX_SPANS = 64
export const MAX_RUNS = 12
// How many go into the history at once, so it isn't redrawn for each new span.
const ROLL = 16
const HISTORY_CELLS = 120
const HISTORY_STEP_MS = 250
const MAX_TOOLS = 8
// Spans of one kind closer than this are one stretch on the timeline.
const MERGE_MS = 400
// A list read this soon after the cockpit last knew where an agent stood
// says when a change came about; a later one says only that it had.
const PRECISE_MS = 2500
// A list that lags behind the events catches up within seconds: one that
// still says a run is over this long after it first did is believed, though
// the tab's own hooks seem to be inside a request or a tool of it.
const LAG_MS = 10_000

// ── ops ──────────────────────────────────────────────────────────────────────

/** A request's or a turn's usage as the API reported it. */
export type Usage = {
  input_tokens?: unknown
  output_tokens?: unknown
  cache_read_input_tokens?: unknown
  cache_creation_input_tokens?: unknown
}

/** One entry of $.agent.list(), cleaned. */
export type Facts = {
  id: string
  name: string
  task: string
  type: string
  model?: string
  effort?: string
  status: string
  origin: AgentsTabOrigin
  isTeammate: boolean
  startTime: number
  label: string
  ledger?: AgentsTabTally
}

export type ReportStatus = 'completed' | 'failed' | 'stopped'

export type Op =
  | { kind: 'spawn'; at: number; id: string; name: string; task: string; type: string; model?: string; origin: AgentsTabOrigin; isTeammate: boolean; isResume: boolean }
  | { kind: 'turn-start'; at: number; id: string; turnId: string }
  | { kind: 'turn-end'; at: number; id: string; turnId: string; reason: string; text: string[]; usage?: Usage }
  | { kind: 'request-start'; at: number; id: string; model?: string; effort?: string }
  | { kind: 'request-end'; at: number; id: string; turnId: string; usage?: Usage | null; text: string[] }
  | { kind: 'tool-start'; at: number; id: string; callId: string; summary: string }
  | { kind: 'tool-end'; at: number; id: string; callId: string }
  | { kind: 'report'; at: number; id: string; status: ReportStatus; text: string[] }
  | { kind: 'said'; at: number; id: string; text: string[] }
  /**
   * What the list answered at `at`. `askedAt` is when it was asked (`at` when
   * left out): it tells nothing newer than that. `prevAt` is when the read
   * before it answered, 0 when none did since the tab loaded.
   */
  | { kind: 'list'; at: number; askedAt?: number; prevAt?: number; agents: readonly Facts[] }
  | { kind: 'list-failed'; at: number; why: string }

// ── statuses ─────────────────────────────────────────────────────────────────

const LIVE: ReadonlySet<AgentsTabStatus> = new Set(['pending', 'running', 'waiting'])
const ENDED: ReadonlySet<AgentsTabStatus> = new Set(['completed', 'failed', 'stopped', 'unknown'])

/** Its loop runs, or is about to, or is held. */
export const isLive = (status: AgentsTabStatus) => LIVE.has(status)
/** Its run is over, however it went. */
export const isEnded = (status: AgentsTabStatus) => ENDED.has(status)

const KNOWN: readonly AgentsTabStatus[] = ['pending', 'running', 'waiting', 'idle', 'completed', 'failed']

/** AgentStatus as the record keeps it: a killed loop was stopped. */
export function statusOf(listed: string): AgentsTabStatus {
  if (listed === 'killed') return 'stopped'
  return (KNOWN as readonly string[]).includes(listed) ? (listed as AgentsTabStatus) : 'unknown'
}

// ── the record ───────────────────────────────────────────────────────────────

export const EMPTY: AgentsTabRecord = { agents: [], dropped: 0, since: 0, listWhy: '', listedAt: 0 }

const ZERO: AgentsTabTokens = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, requests: 0, unreported: 0 }

const count = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0)

/** All of a request's input: what it read from the cache, wrote to it, and the rest. */
export const inputOf = (t: AgentsTabTally) => t.input + t.cacheRead + t.cacheWrite

export function addUsage(t: AgentsTabTokens, u: Usage, isRequest: boolean): AgentsTabTokens {
  return {
    input: t.input + count(u.input_tokens),
    cacheRead: t.cacheRead + count(u.cache_read_input_tokens),
    cacheWrite: t.cacheWrite + count(u.cache_creation_input_tokens),
    output: t.output + count(u.output_tokens),
    requests: t.requests + (isRequest ? 1 : 0),
    unreported: t.unreported,
  }
}

/** An agent first heard of by an event of its loop, before anything names it. */
function unnamed(id: string, at: number): AgentsTabAgent {
  return {
    id,
    name: '',
    task: '',
    type: '',
    isTeammate: false,
    status: 'running',
    isConfirmed: false,
    isWhole: false,
    isListed: false,
    startedAt: at,
    seenAt: at,
    runs: [],
    tools: [],
    spans: [],
    tokens: { ...ZERO },
    text: [],
    report: [],
  }
}

// ── history: what was too old to keep apart ──────────────────────────────────

const KIND_DIGIT: Record<AgentsTabSpan['kind'] | 'run', number> = { run: 1, wait: 2, think: 3, tool: 4 }

// Two steps become one, keeping the most that went on in either.
function halve(cells: string): string {
  let out = ''
  for (let i = 0; i < cells.length; i += 2) out += String(Math.max(Number(cells[i] ?? 0), Number(cells[i + 1] ?? 0)))
  return out
}

/** The history with a stretch of `kind` painted in, its steps made longer until all of it fits. */
export function paintHistory(h: AgentsTabHistory | undefined, kind: AgentsTabSpan['kind'] | 'run', start: number, end: number): AgentsTabHistory {
  let { from, step, cells } = h ?? { from: start, step: HISTORY_STEP_MS, cells: '' }
  if (start < from) {
    const steps = Math.ceil((from - start) / step)
    from -= steps * step
    cells = '0'.repeat(steps) + cells
  }
  const last = Math.max(start, end)
  while (Math.floor((last - from) / step) >= HISTORY_CELLS || cells.length > HISTORY_CELLS) {
    cells = halve(cells)
    step *= 2
  }
  const out = [...cells.padEnd(Math.floor((last - from) / step) + 1, '0')]
  const digit = KIND_DIGIT[kind]
  for (let i = Math.floor((start - from) / step); i <= Math.floor((last - from) / step); i++) if (Number(out[i] ?? 0) < digit) out[i] = String(digit)
  return { from, step, cells: out.join('') }
}

function addSpan(a: Pick<AgentsTabAgent, 'spans' | 'history'>, kind: AgentsTabSpan['kind'], start: number, end: number): Pick<AgentsTabAgent, 'spans' | 'history'> {
  if (!(end >= start)) return a
  const spans = a.spans
  const last = spans.at(-1)
  if (last && last.kind === kind && start - last.end <= MERGE_MS && start >= last.start) {
    return { spans: [...spans.slice(0, -1), { kind, start: last.start, end: Math.max(last.end, end) }], history: a.history }
  }
  const all = [...spans, { kind, start, end }]
  if (all.length <= MAX_SPANS) return { spans: all, history: a.history }
  // The oldest go into the history, coarse but whole, rather than out of sight.
  const byStart = [...all].sort((x, y) => x.start - y.start)
  let history = a.history
  for (const s of byStart.slice(0, ROLL)) history = paintHistory(history, s.kind, s.start, s.end)
  return { spans: byStart.slice(ROLL), history }
}

// Its runs, the oldest closed ones gone into the history once there are too many.
function withRun(a: AgentsTabAgent, start: number): Pick<AgentsTabAgent, 'runs' | 'earlier' | 'history'> {
  const runs = [...a.runs, { start }]
  if (runs.length <= MAX_RUNS) return { runs, earlier: a.earlier, history: a.history }
  const old = runs.slice(0, runs.length - MAX_RUNS + 4).filter(r => r.end !== undefined)
  let history = a.history
  let ms = a.earlier?.ms ?? 0
  for (const r of old) {
    history = paintHistory(history, 'run', r.start, r.end ?? r.start)
    ms += (r.end ?? r.start) - r.start
  }
  return { runs: runs.slice(old.length), earlier: { runs: (a.earlier?.runs ?? 0) + old.length, ms }, history }
}

// ── changes ──────────────────────────────────────────────────────────────────

const isRunOpen = (a: AgentsTabAgent) => a.runs.length > 0 && a.runs[a.runs.length - 1]?.end === undefined

function closeRun(a: AgentsTabAgent, at: number): AgentsTabAgent['runs'] {
  if (!isRunOpen(a)) return a.runs
  return a.runs.map((r, i) => (i === a.runs.length - 1 ? { ...r, end: Math.max(r.start, at) } : r))
}

// A run's end: no tool runs and no request is under way any more; what was
// under way becomes a span.
function stopWork(a: AgentsTabAgent, at: number): Pick<AgentsTabAgent, 'tools' | 'requestSince' | 'spans' | 'history' | 'waitSince' | 'isWaitUnseen'> {
  let kept: Pick<AgentsTabAgent, 'spans' | 'history'> = a
  for (const t of a.tools) kept = addSpan(kept, 'tool', t.since, at)
  if (a.requestSince !== undefined) kept = addSpan(kept, 'think', a.requestSince, at)
  if (a.waitSince !== undefined) kept = addSpan(kept, 'wait', a.waitSince, at)
  return { tools: [], requestSince: undefined, spans: kept.spans, history: kept.history, waitSince: undefined, isWaitUnseen: undefined }
}

function ended(a: AgentsTabAgent, status: AgentsTabStatus, at: number, note?: string, isNoteError = false): AgentsTabAgent {
  return { ...a, ...stopWork(a, at), status, note, isNoteError: note ? isNoteError : undefined, runs: closeRun(a, at), endedAt: a.endedAt ?? at, listEndAsked: undefined, listEndSaid: undefined }
}

// Ended by a list read asked at `askedAt`, which a later word can take back.
const listEnded = (a: AgentsTabAgent, status: AgentsTabStatus, at: number, askedAt: number, note?: string) => ({ ...ended(a, status, at, note), listEndAsked: askedAt })

// Live again, with nothing of how it last ended.
const UNENDED = { endedAt: undefined, isEndUnseen: undefined, aliveUntil: undefined, note: undefined, isNoteError: undefined, listEndAsked: undefined, listEndSaid: undefined }

// How a turn's end reads: a teammate rests between turns, and says how its
// last turn went when that went badly; a subagent's run is over, and its
// report may yet say more precisely how.
function endOfTurn(a: AgentsTabAgent, reason: string, at: number): AgentsTabAgent {
  if (a.isTeammate) {
    const note =
      reason === 'aborted' ? 'its last turn was stopped'
      : reason === 'refusal' ? 'its last turn was refused by the model'
      : reason === 'error' ? 'its last turn ended on an API error'
      : undefined
    return { ...a, ...stopWork(a, at), ...UNENDED, status: 'idle', runs: closeRun(a, at), note, isNoteError: note && reason !== 'aborted' ? true : undefined }
  }
  if (reason === 'aborted') return ended(a, 'stopped', at)
  if (reason === 'refusal') return ended(a, 'failed', at, 'refused by the model', true)
  if (reason === 'error') return ended(a, 'failed', at, 'on an API error', true)
  return ended(a, 'completed', at)
}

// An event of its loop says it runs, whatever was last said: a list that
// lagged, or one it left, is undone. A run the list closed opens again.
// A wait may hold a tool (an Agent call), so a waiting one stays waiting.
function revived(a: AgentsTabAgent, at: number): AgentsTabAgent {
  if (a.status === 'running' || a.status === 'waiting') return heard(a, at)
  const runs = a.listEndAsked !== undefined && a.runs.length ? { runs: reopened(a) } : isRunOpen(a) ? {} : withRun(a, at)
  return { ...a, ...UNENDED, ...runs, status: 'running', statusAt: Math.max(a.statusAt ?? at, at) }
}

// The run a list read closed, open again.
const reopened = (a: AgentsTabAgent) => a.runs.map((r, i) => (i === a.runs.length - 1 ? { start: r.start } : r))

// What an event of its loop says of where it stands at `at`: a list read asked
// before then says older news.
const heard = (a: AgentsTabAgent, at: number): AgentsTabAgent => (at > (a.statusAt ?? -Infinity) ? { ...a, statusAt: at } : a)

function change(a: AgentsTabAgent, op: Exclude<Op, { kind: 'list' | 'list-failed' }>): AgentsTabAgent {
  switch (op.kind) {
    case 'spawn': {
      const named = {
        ...a,
        name: op.name || a.name,
        task: op.task || a.task,
        type: op.type || a.type,
        model: op.model || a.model,
        origin: op.origin,
        isTeammate: op.isTeammate || a.isTeammate,
        isConfirmed: true,
      }
      // A new agent was seen from its start; a resumed one starts a new run,
      // which its turn's start opens.
      if (!op.isResume) return { ...named, isWhole: true, startedAt: Math.min(a.startedAt, op.at), seenAt: Math.min(a.seenAt, op.at), statusAt: op.at }
      if (isEnded(a.status)) return { ...named, ...UNENDED, status: 'running', statusAt: op.at, report: [] }
      return named
    }
    case 'turn-start': {
      const wasOver = isEnded(a.status) || a.status === 'idle'
      return {
        ...a,
        ...UNENDED,
        ...(isRunOpen(a) ? {} : withRun(a, op.at)),
        status: 'running',
        statusAt: op.at,
        report: wasOver ? [] : a.report,
        turn: { id: op.turnId, steps: 0 },
      }
    }
    case 'request-start':
      return { ...revived(a, op.at), requestSince: op.at, model: op.model || a.model, effort: op.effort ?? a.effort }
    case 'request-end': {
      const steps = a.turn?.id === op.turnId ? a.turn.steps : 0
      return {
        ...heard(a, op.at),
        ...addSpan(a, 'think', a.requestSince ?? op.at, op.at),
        requestSince: undefined,
        // One that ended with no usage (it failed, was stopped mid-stream, or
        // a hook answered it) was still a request: it is counted apart.
        tokens: op.usage ? addUsage(a.tokens, op.usage, true) : { ...a.tokens, unreported: a.tokens.unreported + 1 },
        turn: { id: op.turnId, steps: steps + (op.usage ? 1 : 0) },
        text: op.text.length ? op.text : a.text,
      }
    }
    case 'tool-start': {
      const b = revived(a, op.at)
      return { ...b, tools: [...b.tools.filter(t => t.id !== op.callId), { id: op.callId, summary: op.summary, since: op.at }].slice(-MAX_TOOLS) }
    }
    case 'tool-end': {
      const tool = a.tools.find(t => t.id === op.callId)
      if (!tool) return a
      return { ...heard(a, op.at), ...addSpan(a, 'tool', tool.since, op.at), tools: a.tools.filter(t => t.id !== op.callId) }
    }
    case 'turn-end': {
      // A turn whose requests no step reported still says what it cost.
      const isUncounted = a.turn?.id !== op.turnId || a.turn.steps === 0
      const after = endOfTurn(a, op.reason, op.at)
      return {
        ...after,
        statusAt: op.at,
        tokens: isUncounted && op.usage ? addUsage(after.tokens, op.usage, false) : after.tokens,
        text: op.text.length ? op.text : a.text,
        turn: undefined,
      }
    }
    case 'report': {
      const after = ended(a, op.status, op.at, op.status === 'failed' ? a.note : undefined, a.isNoteError)
      return { ...after, status: op.status, statusAt: op.at, isEndUnseen: undefined, aliveUntil: undefined, report: op.text.length ? op.text : a.report }
    }
    case 'said':
      return op.text.length ? { ...heard(a, op.at), text: op.text } : a
  }
}

// What the list says of one agent, against what events said: identity fills
// in, a status that moved is taken, and a report already heard stands.
function fromFacts(a: AgentsTabAgent, f: Facts, op: Extract<Op, { kind: 'list' }>, isNew: boolean): AgentsTabAgent {
  const { at } = op
  const askedAt = op.askedAt ?? at
  const prevAt = op.prevAt ?? 0
  const listed = statusOf(f.status)
  // The last moment the cockpit knew where it stood: an event, or the read
  // before this one, which listed it too or would have.
  const knownAt = isNew ? prevAt : Math.max(lastHeard(a), a.isListed ? prevAt : 0)
  const isPrecise = at - knownAt <= PRECISE_MS
  let next: AgentsTabAgent = {
    ...a,
    name: f.name || a.name,
    task: f.task || a.task,
    type: f.type || a.type,
    model: f.model || a.model,
    effort: f.effort ?? a.effort,
    origin: f.origin,
    isTeammate: f.isTeammate || a.isTeammate,
    isConfirmed: true,
    isListed: true,
    startedAt: f.startTime > 0 ? Math.min(a.startedAt, f.startTime) : a.startedAt,
    label: f.label && f.label !== (f.task || a.task) ? f.label : undefined,
    ledger: f.ledger,
  }
  // Events come as things happen and the list is read once a second, so a
  // list that lags behind them does not undo what they said: nothing an event
  // said after the list was asked, no run they saw start as pending again,
  // and no run they saw end as running again. A wait after a run's end is
  // real: it waits on agents of its own.
  // An end a list read gave, and no event, a later read that says it runs may
  // take back; another end it says changes nothing.
  const isOver = isEnded(a.status) && a.status !== 'unknown'
  const wasEnded = isOver && a.listEndAsked === undefined
  const isNewer = a.statusAt !== undefined && a.statusAt >= askedAt
  // A request or a tool the tab's own hooks are inside of is under way, while
  // the list catches up: past LAG_MS of its saying otherwise, the list holds.
  const isWorking = (a.requestSince !== undefined || a.tools.length > 0) && !(a.listEndSaid !== undefined && askedAt - a.listEndSaid >= LAG_MS)
  const isTaken =
    isNewer ? false
    : listed === 'waiting' ? !(wasEnded && a.report.length > 0)
    : listed === 'running' || listed === 'idle' ? !wasEnded
    : listed === 'pending' ? !wasEnded && a.runs.length === 0
    : !isOver && !isWorking
  if (isTaken && isEnded(listed)) {
    next = listEnded(next, listed, at, askedAt)
    // Over by now, but when wasn't seen: the card says so, and the timeline
    // draws the time between as unknown.
    if (!isPrecise) next = { ...next, isEndUnseen: true, aliveUntil: isNew ? next.startedAt : knownAt }
  } else if (isTaken) {
    // Going on again after it seemed over: how it ended no longer holds. A
    // teammate's note on its last turn does.
    next = isEnded(a.status) ? { ...next, ...UNENDED, status: listed, ...(a.listEndAsked !== undefined && isLive(listed) ? { runs: reopened(a) } : {}) } : { ...next, status: listed }
    // Seen only by the list: its run is the one it is in.
    if (next.runs.length === 0 && (listed === 'running' || listed === 'waiting')) next.runs = [{ start: next.startedAt }]
  }
  // When the list began to say a run is over that the hooks are still inside of.
  if (isEnded(listed) && !isTaken && !isNewer && !isOver && isWorking) next = { ...next, listEndSaid: a.listEndSaid ?? askedAt }
  else if (!isEnded(listed) && next.listEndSaid !== undefined) next = { ...next, listEndSaid: undefined }
  if (next.status === 'waiting' && next.waitSince === undefined) next = { ...next, waitSince: at, isWaitUnseen: isPrecise ? undefined : true }
  if (next.status !== 'waiting' && next.waitSince !== undefined) {
    // A wait that ended between reads far apart is drawn only as far as the
    // last read that saw it: when it ended after that wasn't seen.
    const end = isPrecise ? at : Math.max(next.waitSince, prevAt)
    next = { ...next, ...addSpan(next, 'wait', next.waitSince, end), waitSince: undefined, isWaitUnseen: undefined }
  }
  return next
}

export function reconcile(record: AgentsTabRecord, op: Extract<Op, { kind: 'list' }>): AgentsTabRecord {
  const { at } = op
  const byId = new Map(op.agents.map(f => [f.id, f]))
  const agents = record.agents.map(a => {
    const f = byId.get(a.id)
    if (f) return fromFacts(a, f, op, false)
    if (!a.isListed) return a
    // It left the list while it seemed to run: how it ended wasn't seen. It
    // left at or before this read, and when is known only if a read just
    // before still listed it.
    const gone = { ...a, isListed: false }
    if (!isLive(a.status)) return gone
    const knownAt = Math.max(lastHeard(a), op.prevAt ?? 0)
    const left = listEnded(gone, 'unknown', at, op.askedAt ?? at, 'how it ended was not seen')
    return at - knownAt <= PRECISE_MS ? left : { ...left, isEndUnseen: true, aliveUntil: knownAt }
  })
  const known = new Set(agents.map(a => a.id))
  for (const f of op.agents) if (!known.has(f.id)) agents.push(fromFacts(unnamed(f.id, at), f, op, true))
  // Only the first answer is kept: one that changes nothing else then changes
  // nothing at all, and is not written.
  return { ...record, agents, listWhy: '', listedAt: record.listedAt || at }
}

export function apply(record: AgentsTabRecord, op: Op): AgentsTabRecord {
  if (op.kind === 'list') return reconcile(record, op)
  if (op.kind === 'list-failed') return record.listWhy === op.why ? record : { ...record, listWhy: op.why }
  const at = record.agents.findIndex(a => a.id === op.id)
  const found = at >= 0 ? (record.agents[at] as AgentsTabAgent) : unnamed(op.id, op.at)
  // Heard of after the list read that ended its run was asked: it ran on,
  // until then at least, and an end its events give is the one that holds.
  const isLate = found.listEndAsked !== undefined && op.at > found.listEndAsked && op.kind !== 'spawn'
  const before = isLate ? revived(found, op.at) : found
  const after = change(before, op)
  if (after === found && at >= 0) return record
  const agents = [...record.agents]
  if (at >= 0) agents[at] = after
  else agents.push(after)
  return { ...record, agents }
}

/** The last moment anything was heard of it. */
export function lastHeard(a: AgentsTabAgent): number {
  let t = Math.max(a.startedAt, a.seenAt, a.isEndUnseen ? (a.aliveUntil ?? 0) : (a.endedAt ?? 0), a.requestSince ?? 0, a.waitSince ?? 0)
  for (const r of a.runs) t = Math.max(t, a.isEndUnseen ? r.start : (r.end ?? r.start))
  for (const s of a.spans) t = Math.max(t, s.end)
  for (const tool of a.tools) t = Math.max(t, tool.since)
  return t
}

/** The record kept small: loops nothing named are let go after a while, and past the cap the oldest finished agents. */
export function settle(record: AgentsTabRecord, now: number): AgentsTabRecord {
  const unnamedKept = record.agents
    .filter(a => !a.isConfirmed && now - lastHeard(a) < UNNAMED_MS)
    .sort((a, b) => lastHeard(b) - lastHeard(a))
    .slice(0, MAX_UNNAMED)
  const named = record.agents.filter(a => a.isConfirmed)
  let dropped = record.dropped
  let kept = named
  if (named.length > MAX_AGENTS) {
    const over = named.length - MAX_AGENTS
    const finished = named.filter(a => isEnded(a.status)).sort((a, b) => (a.endedAt ?? 0) - (b.endedAt ?? 0))
    const letGo = new Set(finished.slice(0, over).map(a => a.id))
    // Should more than the cap run at once, the oldest running go too.
    const rest = named.filter(a => !letGo.has(a.id))
    kept = rest.length > MAX_AGENTS ? rest.sort((a, b) => a.startedAt - b.startedAt).slice(rest.length - MAX_AGENTS) : rest
    dropped += named.length - kept.length
  }
  const keep = new Set([...kept, ...unnamedKept].map(a => a.id))
  const agents = record.agents.filter(a => keep.has(a.id))
  return agents.length === record.agents.length && dropped === record.dropped ? record : { ...record, agents, dropped }
}

export function applyAll(record: AgentsTabRecord, ops: readonly Op[], now: number): AgentsTabRecord {
  return settle(ops.reduce(apply, record), now)
}

// ── what the tab reads ───────────────────────────────────────────────────────

const RANK: Record<AgentsTabStatus, number> = { running: 0, waiting: 0, pending: 0, idle: 1, unknown: 2, failed: 2, stopped: 2, completed: 2 }

/** The agents a card is drawn for, running ones first in the order they started, then the last to finish. */
export function ordered(record: AgentsTabRecord): AgentsTabAgent[] {
  return record.agents
    .filter(a => a.isConfirmed)
    .sort((x, y) => {
      const rank = RANK[x.status] - RANK[y.status]
      if (rank) return rank
      if (RANK[x.status] === 2) return (y.endedAt ?? 0) - (x.endedAt ?? 0) || x.id.localeCompare(y.id)
      return x.startedAt - y.startedAt || x.id.localeCompare(y.id)
    })
}

/** What each agent is called on screen: two of one name are told apart by the order they started in. */
export function namesOf(agents: readonly AgentsTabAgent[]): Map<string, string> {
  const base = (a: AgentsTabAgent) => a.name || a.task || a.type || 'agent'
  const groups = new Map<string, AgentsTabAgent[]>()
  for (const a of agents) groups.set(base(a), [...(groups.get(base(a)) ?? []), a])
  const out = new Map<string, string>()
  for (const [name, group] of groups) {
    const byStart = [...group].sort((a, b) => a.startedAt - b.startedAt || a.id.localeCompare(b.id))
    byStart.forEach((a, i) => out.set(a.id, group.length > 1 ? `${name} #${i + 1}` : name))
  }
  return out
}

/** Whether its card is folded: the person's choice holds; a finished one folds by itself after `foldMs`. */
export function isFolded(a: AgentsTabAgent, choice: boolean | undefined, now: number, foldMs: number): boolean {
  if (choice !== undefined) return choice
  return isEnded(a.status) && a.endedAt !== undefined && now - a.endedAt >= foldMs
}

/** Whether a finished card is still due to fold by itself, so time must keep moving for it. */
export function isFoldDue(agents: readonly AgentsTabAgent[], choices: Readonly<Record<string, boolean>>, now: number, foldMs: number): boolean {
  return agents.some(a => a.isConfirmed && choices[a.id] === undefined && isEnded(a.status) && a.endedAt !== undefined && now - a.endedAt < foldMs)
}

/**
 * How long it has run, and how to say it: the current run so far (`live`);
 * all its runs once it is over (`took`), at most that when its end wasn't
 * seen; and a resting teammate's turns together (`ran`). No `ms` where no run
 * was seen to measure.
 */
export type TimeSpent = { ms?: number; kind: 'live' | 'took' | 'ran'; isAtMost: boolean }

export function timeOf(a: AgentsTabAgent, now: number): TimeSpent {
  if (isLive(a.status)) {
    const open = isRunOpen(a) ? a.runs[a.runs.length - 1] : undefined
    return { ms: now - (open?.start ?? a.startedAt), kind: 'live', isAtMost: false }
  }
  const hasRuns = a.runs.length > 0 || a.earlier !== undefined
  const total = (a.earlier?.ms ?? 0) + a.runs.reduce((sum, r) => sum + ((r.end ?? a.endedAt ?? now) - r.start), 0)
  if (a.status === 'idle') return { ms: hasRuns ? total : undefined, kind: 'ran', isAtMost: false }
  const ms = hasRuns ? total : a.endedAt !== undefined ? a.endedAt - a.startedAt : undefined
  return { ms, kind: 'took', isAtMost: a.isEndUnseen === true || a.status === 'unknown' }
}

/** How many runs it has had, those let go included. */
export const runsOf = (a: AgentsTabAgent) => (a.earlier?.runs ?? 0) + a.runs.length

export type Activity =
  | { kind: 'tool'; text: string; since: number; more: number }
  | { kind: 'think'; since: number }
  | { kind: 'between' }
  | { kind: 'starting' }
  | { kind: 'unseen' }
  | { kind: 'pending' }
  | { kind: 'waiting'; since?: number; isUnseen: boolean }
  | { kind: 'idle'; note?: string; isNoteError: boolean }
  | { kind: 'ended'; at?: number; isUnseen: boolean; hasLeft: boolean; note?: string; isNoteError: boolean }

/** What it does now, as the events said: a tool, a request under way, or nothing between them. */
export function activityOf(a: AgentsTabAgent): Activity {
  if (isEnded(a.status)) return { kind: 'ended', at: a.endedAt, isUnseen: a.isEndUnseen === true, hasLeft: a.status === 'unknown', note: a.note, isNoteError: a.isNoteError === true }
  if (a.status === 'idle') return { kind: 'idle', note: a.note, isNoteError: a.isNoteError === true }
  if (a.status === 'pending') return { kind: 'pending' }
  const tool = a.tools.at(-1)
  if (tool) return { kind: 'tool', text: tool.summary, since: tool.since, more: a.tools.length - 1 }
  if (a.requestSince !== undefined) return { kind: 'think', since: a.requestSince }
  if (a.status === 'waiting') return { kind: 'waiting', since: a.waitSince, isUnseen: a.isWaitUnseen === true }
  // A turn that has made no request yet is starting; one that has, is between them.
  const run = a.runs.at(-1)
  const hasWorkThisRun = run !== undefined && a.spans.some(s => s.end >= run.start)
  if (hasWorkThisRun || (a.turn?.steps ?? 0) > 0) return { kind: 'between' }
  if (a.turn !== undefined) return { kind: 'starting' }
  return a.spans.length > 0 || a.tokens.requests > 0 || a.tokens.unreported > 0 ? { kind: 'between' } : { kind: 'unseen' }
}

/**
 * The figures a card shows, and where they come from: the requests the cockpit
 * saw (`seen`), its turns' totals where no request was seen (`turns`), or, for
 * an agent that began before the cockpit saw it, `/cost`'s own count of all its
 * requests (`cost`) when that is the larger. `unreported` counts the requests
 * seen that reported no usage; with `/cost`'s figures, none are counted apart.
 */
export type Figures = { tally: AgentsTabTally; requests: number; unreported: number; source: 'seen' | 'turns' | 'cost'; isPartial: boolean }

const sumOf = (t: AgentsTabTally) => inputOf(t) + t.output

export function figuresOf(a: AgentsTabAgent): Figures {
  const { requests, unreported } = a.tokens
  if (!a.isWhole && a.ledger && sumOf(a.ledger) > 0 && sumOf(a.ledger) >= sumOf(a.tokens)) return { tally: a.ledger, requests: 0, unreported: 0, source: 'cost', isPartial: false }
  return { tally: a.tokens, requests, unreported, source: requests || !sumOf(a.tokens) ? 'seen' : 'turns', isPartial: !a.isWhole }
}

export const hasFigures = (f: Figures) => f.requests > 0 || sumOf(f.tally) > 0

export type Totals = {
  running: number
  waiting: number
  pending: number
  idle: number
  done: number
  failed: number
  stopped: number
  unknown: number
  tally: AgentsTabTally
  /** The requests the cockpit counted, and those that reported no usage, where the figures are its own. */
  requests: number
  unreported: number
  /** How many agents' figures are `/cost`'s, their turns' totals, or seen only in part. */
  byCost: number
  byTurns: number
  inPart: number
}

export function totalsOf(agents: readonly AgentsTabAgent[]): Totals {
  const t: Totals = {
    running: 0,
    waiting: 0,
    pending: 0,
    idle: 0,
    done: 0,
    failed: 0,
    stopped: 0,
    unknown: 0,
    tally: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 },
    requests: 0,
    unreported: 0,
    byCost: 0,
    byTurns: 0,
    inPart: 0,
  }
  const key: Record<AgentsTabStatus, Exclude<keyof Totals, 'tally'>> = {
    running: 'running',
    waiting: 'waiting',
    pending: 'pending',
    idle: 'idle',
    completed: 'done',
    failed: 'failed',
    stopped: 'stopped',
    unknown: 'unknown',
  }
  for (const a of agents) {
    t[key[a.status]] += 1
    const f = figuresOf(a)
    t.tally = {
      input: t.tally.input + f.tally.input,
      cacheRead: t.tally.cacheRead + f.tally.cacheRead,
      cacheWrite: t.tally.cacheWrite + f.tally.cacheWrite,
      output: t.tally.output + f.tally.output,
    }
    t.requests += f.requests
    t.unreported += f.unreported
    if (f.source === 'cost') t.byCost += 1
    else if (f.source === 'turns') t.byTurns += 1
    if (f.source !== 'cost' && f.isPartial) t.inPart += 1
  }
  return t
}

/** The sum of `/cost`'s per-model counts in an AgentInfo's `usage`, or undefined when it has none. */
export function ledgerOf(usage: unknown): AgentsTabTally | undefined {
  if (!Array.isArray(usage) || usage.length === 0) return undefined
  const sum = usage.reduce((t: AgentsTabTokens, u) => addUsage(t, (u ?? {}) as Usage, false), { ...ZERO })
  return { input: sum.input, cacheRead: sum.cacheRead, cacheWrite: sum.cacheWrite, output: sum.output }
}
