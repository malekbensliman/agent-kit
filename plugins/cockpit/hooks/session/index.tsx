// The Session tab: the questions Claude left with the person, what the session
// runs on and has cost, what was allowed, asked and refused, the advisor, the
// last turn and a log. /cockpit-session opens it.
//
// Display only: every hook passes on what `next` gave, and a fault in the
// tab's own work never reaches what it watches. Events are gathered here and
// written a few times a second at most. Nothing is sent to Claude, but for the
// button that asks which questions are still open, and only at its press.
import { atom, read, update } from 'claude-code'
import type { EngineInterface, On, PluginOptions, SessionMeasureInput, SessionUsage, TurnStepResult } from 'claude-code'

import type { SessionMeasure, SessionQuestion } from '../../types'
import { cleanText, effortText, toolText } from '../agents/text'
import { reasonText } from '../cache/model'
import type { Glance } from '../shared/glance'
import { readMotion } from '../shared/motion'
import { TABS, toggleTab } from '../shared/tabs'
import { drawSession } from './draw'
import { EMPTY, addQuestions, applyAll, isAdvisor, markOlder, outcomeOf, questionsIn, replyTo, settleDialog, unanswered, waitingOf } from './model'
import type { Op } from './model'

const record = atom({ plugin: 'cockpit', key: 'sessionRecord' } as const, EMPTY, { shape: 'session-record-1' })
const measure = atom({ plugin: 'cockpit', key: 'sessionMeasure' } as const, null, { shape: 'session-measure-1' })
const questions = atom({ plugin: 'cockpit', key: 'sessionQuestions' } as const, [], { shape: 'session-questions-1' })
const view = atom({ plugin: 'cockpit', key: 'sessionView' } as const, { showsAllChecks: false, showsAllLog: false, note: '' }, { shape: 'session-view-1' })

// Thirty agents can raise many events a second: they are written together.
const FLUSH_MS = 250
const MOST_PENDING = 4000
// Read of an answer: its end, where the questions are.
const MOST_READ = 40_000
const EDITS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])
// The person's own words, wherever they typed them; the rest are notices and other sessions.
const THEIRS = new Set(['composer', 'bridge', 'sdk'])

type Timer = ReturnType<EngineInterface['clock']['after']>

// Started over at a reload. `era` counts the conversations: what was gathered in
// one that /clear or /resume ended is not written into the next. `names` are the
// agents' tasks, by id.
const live: { pending: Op[]; flusher?: Timer; era: number; calls: number; names: Map<string, string> } = { pending: [], era: 0, calls: 0, names: new Map() }

/** What waits on the person, in a few words for the home page. */
export async function sessionGlance($: EngineInterface): Promise<Glance> {
  const [list, r] = await Promise.all([read($, questions), read($, record)])
  const open = waitingOf(list).length
  if (open) return { text: `${open} ${open === 1 ? 'question' : 'questions'} for you`, look: 'waiting' }
  if (list.length) return { text: `${list.length} earlier ${list.length === 1 ? 'question' : 'questions'}` }
  if (r.turn) return { text: 'working', look: 'running' }
  return { text: r.turns ? 'no open question' : 'nothing yet' }
}

function push($: EngineInterface, op: Op) {
  live.pending.push(op)
  if (live.pending.length > MOST_PENDING) live.pending.splice(0, live.pending.length - MOST_PENDING)
  if (!live.flusher) live.flusher = $.clock.after(FLUSH_MS, () => void flush($))
}

async function flush($: EngineInterface) {
  live.flusher = undefined
  const { era } = live
  const ops = live.pending.splice(0)
  if (!ops.length) return
  try {
    await update($, record, r => (era === live.era ? applyAll(r, ops) : r))
  } catch {
    // The record stays as it was.
  }
}

/** Notes something that happened, off the way of what it watches. Never throws. */
async function note($: EngineInterface, op: (now: number) => Op) {
  const { era } = live
  try {
    const now = await $.clock.now()
    if (era === live.era) push($, op(now))
  } catch {
    // It goes on unrecorded.
  }
}

function measureOf(u: Pick<SessionMeasureInput, 'context' | 'rateLimits' | 'cost'>, now: number): SessionMeasure {
  return {
    at: now,
    percent: u.context.percent,
    window: u.context.window,
    limits: u.rateLimits.map(l => ({ kind: l.kind, percentUsed: l.percentUsed, resetsAt: l.resetsAt })),
    usd: u.cost?.usd,
    isRough: u.cost?.hasUnknownPrice,
  }
}

async function readUsage($: EngineInterface): Promise<SessionUsage | undefined> {
  try {
    const u = await $.session.usage()
    const now = await $.clock.now()
    await update($, measure, () => measureOf(u, now))
    return u
  } catch {
    // What was measured last stands, with its time.
    return undefined
  }
}

// What the session had cost as a turn started, and once it ended: the difference is the turn's.
async function noteCost($: EngineInterface, turnId: string, side: 'from' | 'to') {
  const u = await readUsage($)
  const cost = u?.cost
  if (cost) await note($, at => ({ kind: 'turn-cost', at, turnId, side, usd: cost.usd, isRough: cost.hasUnknownPrice }))
}

async function noteQuestions($: EngineInterface, texts: readonly string[], from: SessionQuestion['from']) {
  const { era } = live
  // Said by Claude, so in the chat already; a credential in it is covered all the same.
  const said = texts.map(text => cleanText(text, 300)).filter(Boolean)
  if (!said.length) return
  try {
    const now = await $.clock.now()
    await update($, questions, list => (era === live.era ? addQuestions(list, said, now, from) : list))
    for (const text of said) await note($, at => ({ kind: 'question', at, text: cleanText(text, 120) }))
  } catch {
    // The list stays as it was.
  }
}

/** A dialog that closed leaves only what it got no answer to. */
async function closeDialog($: EngineInterface, asked: readonly string[], open: readonly string[]) {
  const [all, left] = [asked, open].map(texts => texts.map(text => cleanText(text, 300)))
  await update($, questions, list => settleDialog(list, all!, left!)).catch(() => undefined)
}

function noteMode($: EngineInterface, mode: unknown) {
  if (typeof mode === 'string' && mode) void note($, at => ({ kind: 'facts', at, mode: cleanText(mode, 24) }))
}

const nameOf = (agentId: string | undefined) => (agentId === undefined ? '' : (live.names.get(agentId) ?? 'an agent'))
const inputOf = (input: unknown) => (typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : {})

/**
 * The log of verdicts: outermost on `tool.check`, above the gate, so that it
 * reads what the call is really held to. It does nothing before the answer has
 * come, and hands on the same answer.
 */
export function registerVerdicts(on: On, options: PluginOptions) {
  if (options.sessionTab === false) return
  on('tool.check', {}, async ($, e, next) => {
    const verdict = await next(e)
    try {
      // With no id it is a question about a call, not one: a plugin asking what is allowed.
      const id = e.tool_use_id
      if (id && e.tool !== 'AskUserQuestion') {
        const why = verdict.rule ? `rule ${reasonText(verdict.rule, 80)}` : reasonText(verdict.reason ?? '', 120)
        void note($, at => ({ kind: 'check', at, id, by: nameOf(e.agentId), what: toolText(String(e.tool), inputOf(e.input)), decision: verdict.decision, approver: e.approver, ...(why ? { why } : {}) }))
      }
    } catch {
      // The verdict stands, unlogged.
    }
    return verdict
  })
}

export function registerSession(on: On, options: PluginOptions) {
  if (options.sessionTab === false) return

  on('session.start', {}, async ($, e, next) => {
    await $.command
      .register({ name: 'cockpit-session', aliases: ['questions'], description: 'Session: questions waiting for you, what was allowed, the last turn', immediate: true })
      .catch(() => $.command.register({ name: 'cockpit-session', description: 'Session: questions waiting for you, what was allowed, the last turn', immediate: true }))
      .catch(() => undefined)
    void readUsage($)
    return next(e)
  })

  on('command.run', { command: 'cockpit-session' }, async $ => ({ text: await toggleTab($, 'session') }))

  // /clear and /resume put another conversation in this one's place.
  on('session.end', {}, async ($, e, next) => {
    const result = await next(e)
    if (e.reason === 'clear' || e.reason === 'resume') {
      live.era += 1
      live.pending = []
      live.flusher?.cancel()
      live.flusher = undefined
      live.names.clear()
      try {
        // The mode is the session's, and stays.
        await update($, record, r => ({ ...EMPTY, mode: r.mode }))
        await update($, questions, () => [])
        await update($, view, () => ({ showsAllChecks: false, showsAllLog: false, note: '' }))
        await update($, measure, m => (m ? { at: m.at, window: m.window, limits: m.limits } : m))
      } catch {
        // Each part that was written stays written.
      }
    }
    return result
  })

  on('session.measure', {}, async ($, e, next) => {
    try {
      const now = await $.clock.now()
      await update($, measure, () => measureOf(e, now))
    } catch {
      // The measure stays as it was.
    }
    return next(e)
  })

  on('session.state', {}, ($, e, next) => {
    void note($, at => ({ kind: 'state', at, status: e.status, waitingFor: e.waitingFor }))
    return next(e)
  })

  on('session.compact', {}, async ($, e, next) => {
    const result = await next(e)
    if (e.agentId === undefined) void note($, at => ({ kind: 'compact', at }))
    return result
  })

  on('prompt.submit', {}, async ($, e, next) => {
    const result = await next(e)
    try {
      const isTheirs = !e.origin || THEIRS.has(e.origin.kind)
      if (isTheirs && !e.command && !e.isMeta && result.drop === undefined) {
        await update($, questions, markOlder)
        void note($, at => ({ kind: 'prompt', at, text: cleanText(e.text, 160) || 'a prompt without words' }))
      }
    } catch {
      // The prompt goes on unrecorded.
    }
    return result
  })

  on('turn.start', {}, async ($, e, next) => {
    const id = e.agentId
    if (id !== undefined) void note($, at => ({ kind: 'loop-start', at, id }))
    else {
      await note($, at => ({ kind: 'turn-start', at, turnId: e.turnId }))
      void noteCost($, e.turnId, 'from')
    }
    return next(e)
  })

  on('turn.complete', {}, async ($, e, next) => {
    const result = await next(e)
    const id = e.agentId
    if (id !== undefined) void note($, at => ({ kind: 'loop-end', at, id }))
    else {
      await note($, at => ({ kind: 'turn-end', at, turnId: e.turnId, durationMs: e.durationMs, reason: e.reason }))
      void noteCost($, e.turnId, 'to')
      if (e.reason === 'answer') await noteQuestions($, questionsIn(e.answer.slice(-MOST_READ)), 'answer')
    }
    return result
  })

  // Every chunk passes as it came, and the result is returned unchanged.
  on('turn.step', {}, async function* ($, e, next) {
    if (e.agentId === undefined) void note($, at => ({ kind: 'facts', at, model: cleanText(e.model, 64), effort: effortText(e.effort) }))
    const result: TurnStepResult = yield* next(e)
    void note($, at => ({ kind: 'request', at }))
    // No event brings the cost and the context while a turn goes on.
    if (e.agentId === undefined) void readUsage($)
    // What the API ran itself inside the request is told here, once it has ended.
    for (const use of result.serverToolUses ?? []) {
      if (isAdvisor(use.name)) void note($, at => ({ kind: 'consult', at, name: 'advisor', startedAt: use.startedAt, endedAt: use.endedAt }))
    }
    return result
  })

  on('agent.spawn', {}, async ($, e, next) => {
    const started = await next(e)
    try {
      const id = started.agentId
      if (id && e.resume === undefined) {
        const type = cleanText(e.subagentType, 48)
        const name = cleanText(e.name, 48) || cleanText(e.description, 48) || type || 'an agent'
        live.names.set(id, name)
        void note($, at => ({ kind: 'spawn', at, id, name: type && type !== name ? `${name} (${type})` : name, isAdvisor: isAdvisor(type) }))
      }
    } catch {
      // The agent runs, unlogged.
    }
    return started
  })

  on('tool.call', {}, async ($, e, next) => {
    live.calls += 1
    const id = typeof e.tool_use_id === 'string' && e.tool_use_id ? e.tool_use_id : `call-${live.calls}`
    const input = e as unknown as Record<string, unknown>
    void note($, at => ({ kind: 'call-start', at, id, loop: e.agentId ?? '' }))
    // Its questions wait from the moment the dialog opens.
    const asked = e.tool === 'AskUserQuestion' && e.agentId === undefined ? unanswered(input, 'refused', undefined) : []
    if (asked.length) await noteQuestions($, asked, 'dialog')
    let result: Awaited<ReturnType<typeof next>> | undefined
    try {
      result = await next(e)
      return result
    } finally {
      try {
        const tool = String(e.tool)
        const outcome = result === undefined ? 'failed' : outcomeOf(result)
        const isDialog = tool === 'AskUserQuestion'
        const file = EDITS.has(tool) && outcome === 'ran' ? cleanText(input.file_path ?? input.notebook_path, 400) : ''
        const why = outcome === 'failed' ? reasonText(String(result?.text ?? '').slice(0, 2000), 100) : ''
        // A dialog dismissed is no refusal: its questions stay open.
        void note($, at => ({ kind: 'call-end', at, id, by: nameOf(e.agentId), what: toolText(tool, input), outcome: isDialog ? 'ran' : outcome, ...(file ? { file } : {}), ...(why ? { why } : {}) }))
        if (asked.length) await closeDialog($, asked, unanswered(input, outcome, result?.result))
      } catch {
        // The turn's end clears the call.
      }
    }
  })

  // ── the permission mode, and who was asked: told by these events alone ──

  on('classic.UserPromptSubmit', {}, ($, e, next) => {
    noteMode($, e.permission_mode)
    return next(e)
  })
  on('classic.PostToolUse', {}, ($, e, next) => {
    if (e.agent_id === undefined) noteMode($, e.permission_mode)
    return next(e)
  })
  on('classic.Stop', {}, ($, e, next) => {
    noteMode($, e.permission_mode)
    return next(e)
  })
  on('classic.PermissionRequest', {}, ($, e, next) => {
    void note($, at => ({ kind: 'person-asked', at, what: toolText(String(e.tool_name), inputOf(e.tool_input)) }))
    return next(e)
  })
  on('classic.PermissionDenied', {}, ($, e, next) => {
    void note($, at => ({ kind: 'mode-refused', at, id: e.tool_use_id, why: reasonText(e.reason, 120) }))
    return next(e)
  })

  // ── the tab ──

  on('ui.render', { component: 'Pane', requestId: TABS.session.id }, async ($, e) => {
    try {
      const [r, m, list, v, motion, now] = await Promise.all([read($, record), read($, measure), read($, questions), read($, view), readMotion($), $.clock.now()])
      const say = (text: string) => update($, view, was => ({ ...was, note: text })).catch(() => undefined)
      return drawSession(
        $.ui.resolve(e),
        { now, columns: e.props.bodyColumns, isWidget: e.props.placement === 'widget', record: r, measure: m, questions: list, view: v, motion },
        {
          // A press that fails says so, and never rejects into the engine.
          answer: async (q: SessionQuestion) => {
            const filled = await $.prompt.fill({ text: replyTo(q.text), mode: 'append' }).catch(() => ({ isFilled: false as const }))
            return say(filled.isFilled ? 'Named in the prompt: type your answer.' : 'The prompt did not take it: a dialog may have the keys.')
          },
          tick: (id: string) => update($, questions, was => was.filter(q => q.id !== id)).catch(() => undefined),
          tickOlder: () => update($, questions, was => waitingOf(was)).catch(() => undefined),
          ask: async () => {
            void $.prompt.submit({ text: 'Which questions that you asked me in this session are still open? List them, shortest first, one line each, with what you suggest. Leave out those I have answered.' }).catch(() => undefined)
          },
          toggleChecks: () => update($, view, was => ({ ...was, showsAllChecks: !was.showsAllChecks })).catch(() => undefined),
          toggleLog: () => update($, view, was => ({ ...was, showsAllLog: !was.showsAllLog })).catch(() => undefined),
        },
      )
    } catch (error) {
      // Said in words, never a blank pane.
      const { Text } = $.ui.resolve(e)
      return <Text color="error">{`The Session tab could not draw: ${reasonText(error, 120) || 'no reason given'}`}</Text>
    }
  })
}
