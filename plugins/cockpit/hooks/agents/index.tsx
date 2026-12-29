// The Agents tab (SPEC.md, stage 4): a card per subagent, folding to one line,
// and a timeline of the agents that ran side by side. /cockpit-agents opens it.
//
// Display only: every hook passes on what `next` gave, and a fault in the
// tab's own work never reaches the call it watches. Events are gathered here
// and written a few times a second; the agent list is read only while the tab
// is shown.
import { atom, read, update } from 'claude-code'
import type { EngineInterface, On, PluginOptions, TurnStepResult } from 'claude-code'

import { afterDrawing } from '../shared/after'
import type { Glance } from '../shared/glance'
import { readMotion } from '../shared/motion'
import { chime } from '../shared/sound'
import { TABS, isTabShown, toggleTab } from '../shared/tabs'
import { drawPane } from './draw'
import { EMPTY, applyAll, isFoldDue, isFolded, isLive, ledgerOf, ordered } from './model'
import type { Facts, Op, Usage } from './model'
import { cleanLines, cleanText, effortText, reasonOf, toolText } from './text'

const record = atom({ plugin: 'cockpit', key: 'agentsTabRecord' } as const, EMPTY, { shape: 'agents-tab-3' })
const choices = atom({ plugin: 'cockpit', key: 'agentsTabChoices' } as const, {})
const view = atom({ plugin: 'cockpit', key: 'agentsTabView' } as const, 'cards')
const isRunningOnly = atom({ plugin: 'cockpit', key: 'agentsTabIsRunningOnly' } as const, false)
const tick = atom({ plugin: 'cockpit', key: 'agentsTabTick' } as const, 0)
const note = atom({ plugin: 'cockpit', key: 'agentsTabNote' } as const, null)

// Events gathered between writes: thirty agents can raise many a second, and
// the record is written at most four times a second.
const FLUSH_MS = 250
const MOST_PENDING = 4000
// A list read that hasn't answered by then is given up on and said to have
// failed, so one that never answers doesn't stop every read after it.
const LIST_MS = 5000

type Timer = ReturnType<EngineInterface['clock']['every']>

const STILL = { frame: 0, isMoving: false }

/** The agents in a few words, for the home page. */
export async function agentsGlance($: EngineInterface): Promise<Glance> {
  const { agents: all } = await read($, record)
  const running = all.filter(a => isLive(a.status)).length
  if (running) return { text: `${running} running`, look: 'running' }
  const failed = all.filter(a => a.status === 'failed').length
  if (failed) return { text: `${failed} failed`, look: 'error' }
  return all.length ? { text: `${all.length} finished`, look: 'done' } : { text: 'none so far' }
}

// Set by registerAgents, and started over at a reload.
const config = { foldMs: 30_000 }
// `era` counts the conversations: an event gathered, or a list read asked, in
// one that /clear or /resume ended is not written into the next. `reading`
// is the era whose list read is under way, so that a read the ended
// conversation still waits on does not hold back the first of the next.
const live: { pending: Op[]; flusher?: Timer; ticker?: Timer; calls: number; reading?: number; listedAt: number; era: number } = { pending: [], calls: 0, listedAt: 0, era: 0 }

async function stamp($: EngineInterface): Promise<number> {
  return $.clock.now()
}

function push($: EngineInterface, op: Op) {
  live.pending.push(op)
  if (live.pending.length > MOST_PENDING) live.pending.splice(0, live.pending.length - MOST_PENDING)
  if (!live.flusher) live.flusher = $.clock.after(FLUSH_MS, () => void flush($))
}

async function flush($: EngineInterface) {
  live.flusher = undefined
  const era = live.era
  const ops = live.pending.splice(0)
  if (!ops.length) return
  try {
    const now = await $.clock.now()
    // An op stamped 0 happened where nothing could be awaited: it is stamped as it is written.
    const stamped = ops.map(op => (op.at ? op : { ...op, at: now }))
    // The list read each second mostly says what the record holds, and a
    // failing one says the same why again: then it writes nothing, and nothing
    // is drawn again for it.
    if (stamped.every(op => op.kind === 'list' || op.kind === 'list-failed')) {
      const before = await read($, record)
      if (JSON.stringify(applyAll(before, stamped, now)) === JSON.stringify(before)) return
    }
    await update($, record, r => (era === live.era ? applyAll(r, stamped, now) : r))
  } catch {
    // The record stays as it was.
  }
}

/** Only the four counts: a usage object carries more than the record keeps. */
function usageOf(u: unknown): Usage | undefined {
  if (!u || typeof u !== 'object') return undefined
  const { input_tokens, output_tokens, cache_read_input_tokens, cache_creation_input_tokens } = u as Usage
  return { input_tokens, output_tokens, cache_read_input_tokens, cache_creation_input_tokens }
}

// One entry of $.agent.list(), cleaned before the record keeps it.
function factsOf(info: Record<string, unknown>): Facts | undefined {
  if (typeof info.id !== 'string' || !info.id) return undefined
  const parentId = typeof info.parentId === 'string' ? info.parentId : undefined
  const plugin = typeof info.spawnedBy === 'string' ? cleanText(info.spawnedBy, 40) : ''
  return {
    id: info.id,
    name: cleanText(info.name, 48),
    task: cleanText(info.description, 120),
    type: cleanText(info.type, 48),
    model: cleanText(info.model, 64) || undefined,
    effort: effortText(info.effort),
    status: typeof info.status === 'string' ? info.status : '',
    origin: parentId ? { kind: 'agent', id: parentId } : plugin ? { kind: 'plugin', name: plugin } : { kind: 'main' },
    isTeammate: info.kind === 'in_process_teammate',
    startTime: typeof info.startTime === 'number' ? info.startTime : 0,
    label: cleanText(info.label, 240),
    ledger: ledgerOf(info.usage),
  }
}

// The list, read now and written at once: what the tab shows when it opens.
// One read at a time in a conversation: a list slow to answer is not asked
// again meanwhile, and one that takes longer than LIST_MS is given up on, its
// answer left unread.
async function readList($: EngineInterface) {
  const era = live.era
  if (live.reading === era) return
  live.reading = era
  let deadline: Timer | undefined
  try {
    const askedAt = await stamp($)
    const late = new Promise<'late'>(done => (deadline = $.clock.after(LIST_MS, () => done('late'))))
    const listed = await Promise.race([$.agent.list() as unknown as Promise<Record<string, unknown>[]>, late])
    // Asked in a conversation that has ended since: its answer is that one's.
    if (era !== live.era) return
    if (listed === 'late') push($, { kind: 'list-failed', at: 0, why: `no answer in ${LIST_MS / 1000}s` })
    else {
      const at = await stamp($)
      // When it was asked says how new its news is; when the read before it
      // answered says how precisely a change it shows can be placed.
      push($, { kind: 'list', at, askedAt, prevAt: live.listedAt, agents: listed.map(factsOf).filter(f => f !== undefined) })
      live.listedAt = at
    }
  } catch (error) {
    if (era === live.era) push($, { kind: 'list-failed', at: 0, why: reasonOf(error) })
  } finally {
    deadline?.cancel()
    // A read of an ended conversation leaves the mark of the next one's alone.
    if (live.reading === era) live.reading = undefined
  }
  if (era !== live.era) return
  live.flusher?.cancel()
  live.flusher = undefined
  await flush($)
}

// Once a second while the tab is shown and something runs, or a finished card
// is still due to fold: the list is read and the times move. It stops as soon
// as the tab is hidden; drawing the tab starts it again.
function startTicker($: EngineInterface) {
  if (live.ticker) return
  live.ticker = $.clock.every(1000, () => void tickOnce($))
  // Shown again: what the list says now, without waiting for the first second.
  void (async () => {
    if (await isTabShown($, 'agents').catch(() => false)) await readList($)
  })()
}

function stopTicker() {
  live.ticker?.cancel()
  live.ticker = undefined
}

async function tickOnce($: EngineInterface) {
  try {
    if (!(await isTabShown($, 'agents'))) return stopTicker()
    await readList($)
    const [r, c, now] = await Promise.all([read($, record), read($, choices), $.clock.now()])
    const isMoving = r.agents.some(a => a.isConfirmed && isLive(a.status)) || isFoldDue(r.agents, c, now, config.foldMs)
    if (!isMoving) return stopTicker()
    await update($, tick, n => (n + 1) % 1_000_000_000)
  } catch {
    stopTicker()
  }
}

function textOfBlocks(content: unknown): string {
  if (!Array.isArray(content)) return ''
  return content
    .filter((b): b is { type: 'text'; text: string } => typeof b === 'object' && b !== null && (b as { type?: unknown }).type === 'text')
    .map(b => (typeof b.text === 'string' ? b.text : ''))
    .join('\n')
}

export function registerAgents(on: On, options: PluginOptions) {
  if (options.agentsTab === false) return
  const seconds = Number(options.agentsTabFoldSeconds)
  config.foldMs = Math.min(3600, Math.max(0, Number.isFinite(seconds) ? seconds : 30)) * 1000

  on('session.start', {}, async ($, e, next) => {
    // The short name is an alias: another plugin that wants it later gets it, and one that has it keeps it.
    await $.command
      .register({ name: 'cockpit-agents', aliases: ['subagents'], description: 'Agents: a card for each subagent, and a timeline', immediate: true })
      .catch(() => $.command.register({ name: 'cockpit-agents', description: 'Agents: a card for each subagent, and a timeline', immediate: true }))
      .catch(() => undefined)
    try {
      const now = await $.clock.now()
      await update($, record, r => (r.since ? r : { ...r, since: now }))
      void readList($)
    } catch {
      // The tab starts empty and says so.
    }
    return next(e)
  })

  // /clear and /resume end the conversation and go on in this process, with no
  // session.start: its agents, their figures and what the person chose of their
  // cards go with it. How the tab is set out stays, and a shown tab reads the
  // list again at once.
  on('session.end', {}, async ($, e, next) => {
    const result = await next(e)
    if (e.reason === 'clear' || e.reason === 'resume') {
      live.era += 1
      live.pending = []
      live.flusher?.cancel()
      live.flusher = undefined
      live.listedAt = 0
      try {
        const now = await $.clock.now()
        await Promise.all([update($, record, () => ({ ...EMPTY, since: now })), update($, choices, () => ({})), update($, note, () => null)])
        // A read still under way was asked in the conversation that ended, and
        // holds nothing back: this one's is asked now.
        if (await isTabShown($, 'agents').catch(() => false)) {
          startTicker($)
          void readList($)
        }
      } catch {
        // The next draw starts the ticker again.
      }
    }
    return result
  })

  on('command.run', { command: 'cockpit-agents' }, async $ => {
    const text = await toggleTab($, 'agents')
    startTicker($)
    return { text }
  })

  // ── what each agent's loop does ──

  on('agent.spawn', {}, async ($, e, next) => {
    const at = await stamp($).catch(() => 0)
    const started = await next(e)
    try {
      if (started.agentId) {
        const plugin = next.origin.plugin
        push($, {
          kind: 'spawn',
          at: at || (await stamp($)),
          id: started.agentId,
          name: cleanText(e.name, 48),
          task: cleanText(e.description, 120),
          type: cleanText(e.subagentType, 48),
          model: cleanText(started.model, 64) || undefined,
          origin: e.parentAgentId ? { kind: 'agent', id: e.parentAgentId } : plugin && plugin !== 'engine' ? { kind: 'plugin', name: cleanText(plugin, 40) } : { kind: 'main' },
          isTeammate: e.isTeammate === true,
          isResume: e.resume !== undefined,
        })
      }
    } catch {
      // The spawn goes on; the list will name the agent.
    }
    return started
  })

  on('turn.start', {}, async ($, e, next) => {
    if (e.agentId !== undefined) {
      try {
        push($, { kind: 'turn-start', at: await stamp($), id: e.agentId, turnId: e.turnId })
      } catch {
        // Its run goes on unrecorded.
      }
    }
    return next(e)
  })

  // A request of an agent's loop: under way while the reply streams, and its
  // usage and visible text once whole. Every chunk passes as it came, and the
  // result is returned unchanged; an error from beneath goes on up.
  on('turn.step', {}, async function* ($, e, next) {
    if (e.agentId === undefined) return yield* next(e)
    const id = e.agentId
    try {
      push($, { kind: 'request-start', at: await stamp($), id, model: cleanText(e.model, 64) || undefined, effort: effortText(e.effort) })
    } catch {
      // Not marked as under way.
    }
    let isEnded = false
    try {
      const result: TurnStepResult = yield* next(e)
      try {
        push($, { kind: 'request-end', at: await stamp($), id, turnId: e.turnId, usage: usageOf(result.usage), text: cleanLines(result.answer) })
      } catch {
        // The request stays marked until its turn ends.
      }
      isEnded = true
      return result
    } finally {
      // An error from beneath, or a caller that left early: the request is
      // over all the same. Nothing is awaited here, so the leaving waits on
      // nothing of the tab's; the write stamps it.
      if (!isEnded) push($, { kind: 'request-end', at: 0, id, turnId: e.turnId, usage: undefined, text: [] })
    }
  })

  on('tool.call', {}, async ($, e, next) => {
    if (e.agentId === undefined) return next(e)
    const id = e.agentId
    live.calls += 1
    const callId = typeof e.tool_use_id === 'string' && e.tool_use_id ? e.tool_use_id : `call-${live.calls}`
    try {
      push($, { kind: 'tool-start', at: await stamp($), id, callId, summary: toolText(String(e.tool), e as unknown as Record<string, unknown>) })
    } catch {
      // The call goes on unrecorded.
    }
    try {
      return await next(e)
    } finally {
      try {
        push($, { kind: 'tool-end', at: await stamp($), id, callId })
      } catch {
        // Its turn's end clears it.
      }
    }
  })

  on('turn.complete', {}, async ($, e, next) => {
    const result = await next(e)
    if (e.agentId !== undefined) {
      try {
        push($, { kind: 'turn-end', at: await stamp($), id: e.agentId, turnId: e.turnId, reason: e.reason, text: cleanLines(e.answer), usage: usageOf(e.usage) })
      } catch {
        // The list will say how it ended.
      }
    }
    return result
  })

  on('agent.report', {}, async ($, e, next) => {
    const result = await next(e)
    try {
      push($, { kind: 'report', at: await stamp($), id: e.agentId, status: e.status, text: cleanLines(e.text) })
      // A run that failed is worth a sound; thirty that finish well are not.
      if (e.status === 'failed') chime($, 'error')
    } catch {
      // The report goes on; its turn's end said how the run went.
    }
    return result
  })

  // An agent's response as it is kept: its text when no step was seen.
  on('session.append', { door: 'response' }, async ($, e, next) => {
    const stored = await next(e)
    if (e.agentId !== undefined) {
      try {
        const text = cleanLines(textOfBlocks(e.message.content))
        if (text.length) push($, { kind: 'said', at: await stamp($), id: e.agentId, text })
      } catch {
        // The row is kept all the same.
      }
    }
    return stored
  })

  // ── the tab ──

  on('ui.render', { component: 'Pane', requestId: TABS.agents.id }, async ($, e, next) => {
    try {
      // Shown, so time moves for it again.
      if (!live.ticker) afterDrawing($, () => startTicker($))
      const [r, c, mode, isOnly, shownNote] = await Promise.all([read($, record), read($, choices), read($, view), read($, isRunningOnly), read($, note)])
      // Read to be drawn again each second while time moves for the tab.
      await read($, tick)
      const all = ordered(r)
      // Spinners turn only while an agent runs: with none, the drawing needn't follow the frame.
      const motion = all.some(a => isLive(a.status)) ? await readMotion($) : STILL
      const now = await $.clock.now()
      const agents = isOnly ? all.filter(a => isLive(a.status)) : all

      const fold = (id: string) =>
        void (async () => {
          const [latest, at] = await Promise.all([read($, record), $.clock.now()])
          const agent = latest.agents.find(a => a.id === id)
          if (agent) await update($, choices, current => ({ ...current, [id]: !isFolded(agent, current[id], at, config.foldMs) }))
        })()
      const setAll = (isFoldedNow: boolean) =>
        void (async () => {
          const ids = ordered(await read($, record)).map(a => a.id)
          await update($, choices, () => Object.fromEntries(ids.map(id => [id, isFoldedNow])))
        })()
      const show = (id: string) =>
        void (async () => {
          const shown = await $.ui.view({ agentId: id }).catch((error: unknown) => ({ deny: reasonOf(error) }))
          await update($, note, () => (shown.deny ? { id, text: reasonOf(shown.deny) } : null))
        })()

      return drawPane(
        $.ui.resolve(e),
        {
          record: r,
          agents,
          choices: c,
          view: mode,
          isRunningOnly: isOnly,
          note: shownNote,
          now,
          width: e.props.bodyColumns,
          rows: e.props.scroll.bodyRows,
          inView: e.props.view.agentId,
          isFocused: e.props.isFocused,
          isGlance: e.props.placement === 'widget',
          foldMs: config.foldMs,
          motion,
        },
        {
          fold,
          view: show,
          back: () => void $.ui.view({}).catch(() => undefined),
          toggleView: () => void update($, view, v => (v === 'cards' ? 'timeline' : 'cards')),
          toggleRunningOnly: () => void update($, isRunningOnly, b => !b),
          foldAll: () => setAll(true),
          openAll: () => setAll(false),
        },
      )
    } catch {
      return next(e)
    }
  })
}
