// The band above the prompt (SPEC.md, stage 1): live progress of Claude's
// tasks and plans, what each subagent runs now, and the targets its commands
// actually started with.
// Display only: it never approves, blocks or changes anything. Every hook
// passes on what `next(e)` gave, whatever goes wrong in the band's own part.
import { atom, read, update } from 'claude-code'
import type { EngineInterface, On, PluginOptions } from 'claude-code'

import type { Bar, LastTest, Segment, Targets } from '../../types'
import { expire, fullestOf, keepFour, mask, parsePlan, plain, reduce, setFailed, setWaiting, strips, todosKey, toolSummary, usageText } from '../model'
import type { AgentLike, Status } from '../model'
import { readText } from '../shared/engine'
import { readMotion } from '../shared/motion'
import { settings } from '../shared/settings'
import { chime } from '../shared/sound'
import { drawBand, drawCollapsed } from './draw'
import { testRunOf, testStatus } from './runner'
import { bandOptions, measure, segmentParts } from './segment'
import { computeTargets } from './targets'

// Shapes changed with the security work: a value an older copy kept under
// another tag reads as the initial one.
const bars = atom({ plugin: 'cockpit', key: 'bars' } as const, [], { shape: 'bars-2' })
const agents = atom({ plugin: 'cockpit', key: 'agents' } as const, [])
const agentsWhy = atom({ plugin: 'cockpit', key: 'bandAgentsWhy' } as const, '')
const targets = atom({ plugin: 'cockpit', key: 'targets' } as const, { isRead: false, segments: [] }, { shape: 'targets-2' })
const usage = atom({ plugin: 'cockpit', key: 'usage' } as const, null)
const lastTest = atom({ plugin: 'cockpit', key: 'lastTest' } as const, null, { shape: 'last-test-2' })
const isHidden = atom({ plugin: 'cockpit', key: 'isHidden' } as const, false)
const agentsOpen = atom({ plugin: 'cockpit', key: 'bandAgentsOpen' } as const, null)
const openLists = atom({ plugin: 'cockpit', key: 'bandSteps' } as const, [])
const tick = atom({ plugin: 'cockpit', key: 'bandTick' } as const, 0)
const closed = atom({ plugin: 'cockpit', key: 'bandClosed' } as const, [])

// A reply that ends on a question to the person, closing marks allowed.
const ASKS = /[?？؟][*_`)\]"'»”’」』）]*\s*$/

type Timer = ReturnType<EngineInterface['clock']['every']>

const stageOf = (metadata: unknown) => {
  const stage = (metadata as { stage?: unknown } | undefined)?.stage
  return typeof stage === 'string' ? plain(stage, 40) || undefined : undefined
}

// The band's own settings and module state: set by registerBand, and started
// over at a reload. `isQuiet` is the band as last drawn: hidden or collapsed,
// so nothing of what moves is on screen.
const config = { isOn: false, showAgents: true, keepMs: 30_000 }
const agentTools: Record<string, string> = {}
const live: { poller?: Timer; refreshing?: Promise<void>; isStale: boolean; isQuiet: boolean; waits: number; again?: Timer } = { isStale: false, isQuiet: false, waits: 0 }

// A session's first record comes from another hook of the same start, some
// seconds later: until then none yet is no fault, and the row says it's reading.
const RECORD_EVERY_MS = 1000
const RECORD_WAITS = 10

// Every change to the bars goes through here, so a bar that just finished
// chimes once, however many finish in one change, and four at most are kept.
async function changeBars($: EngineInterface, fn: (b: readonly Bar[]) => Bar[]) {
  try {
    let finished = false
    await update($, bars, before => {
      const after = keepFour(fn(before))
      finished = after.some(b => b.doneAt !== undefined && !before.some(p => p.id === b.id && p.doneAt !== undefined))
      return after
    })
    if (finished) chime($, 'done')
    if ((await read($, bars)).some(b => b.doneAt !== undefined)) startPoller($)
  } catch {
    // The bars stay as they were.
  }
}

// The targets row, recomputed off the hook's dispatch so nothing waits on
// gcloud; a request made while one runs is folded into one more run.
function refreshTargets($: EngineInterface, cwd: string) {
  if (live.refreshing) {
    live.isStale = true
    return
  }
  live.refreshing = loadTargets($, cwd).finally(() => {
    live.refreshing = undefined
  })
}

// The targets of a session that just began: read again until its record is there.
function awaitTargets($: EngineInterface, cwd: string) {
  live.again?.cancel()
  live.again = undefined
  live.waits = RECORD_WAITS
  refreshTargets($, cwd)
}

async function readAgain($: EngineInterface) {
  live.again = undefined
  refreshTargets($, await $.session.cwd())
}

const isUnrecorded = (s: Segment) => s.label === 'env' && s.value === 'unrecorded' && !s.isNote

async function loadTargets($: EngineInterface, cwd: string) {
  do {
    live.isStale = false
    // A reading that threw is no reading: it says so, in red.
    const fresh: Segment[] = await computeTargets($, cwd).catch(error => [
      { label: 'targets', value: 'unknown', isSafe: false, why: `the cockpit couldn't read them: ${said(error)}` },
    ])
    if (live.waits > 0 && fresh.some(isUnrecorded)) {
      if (!live.again) {
        live.waits -= 1
        live.again = $.clock.after(RECORD_EVERY_MS, () => void readAgain($).catch(() => undefined))
      }
      continue
    }
    live.waits = 0
    await update($, targets, (): Targets => ({ isRead: true, segments: fresh })).catch(() => undefined)
  } while (live.isStale)
}

// What an agent row says changes each second with its tokens; while nothing
// of the band is on screen only who runs and who waits is kept up.
const shownFacts = (list: readonly { id: string; status: string }[]) => list.map(a => `${a.id}:${a.status}`).join(' ')

async function refreshAgents($: EngineInterface): Promise<boolean> {
  let list: AgentLike[]
  try {
    list = (await $.agent.list()) as unknown as AgentLike[]
  } catch (error) {
    // Could not be read is not nothing there: the last rows stay, marked, and
    // the person's choice with them.
    const why = `agents not read now: ${said(error)}`
    if ((await read($, agentsWhy)) !== why) await update($, agentsWhy, () => why)
    return (await read($, agents)).length > 0
  }
  if (await read($, agentsWhy)) await update($, agentsWhy, () => '')
  const now = config.showAgents ? strips(list, agentTools) : []
  const before = await read($, agents)
  const isChanged = live.isQuiet ? shownFacts(before) !== shownFacts(now) : JSON.stringify(before) !== JSON.stringify(now)
  if (isChanged) await update($, agents, () => now)
  // A choice the person made holds until the agents are gone.
  if (!now.length && (await read($, agentsOpen)) !== null) await update($, agentsOpen, () => null)
  return now.length > 0
}

// Agents, times and fading bars, once a second, only while there is any.
function startPoller($: EngineInterface) {
  if (!live.poller) live.poller = $.clock.every(1000, () => void pollOnce($).catch(() => undefined))
}

function stopPoller() {
  live.poller?.cancel()
  live.poller = undefined
}

async function pollOnce($: EngineInterface) {
  const now = await $.clock.now()
  // Hidden by /cockpit, nothing on screen shows an agent, so none is read;
  // collapsed, the glance counts them. A finished bar still fades.
  const hasAgents = (await read($, isHidden)) ? false : await refreshAgents($)
  const current = await read($, bars)
  if (current.some(b => b.doneAt !== undefined && now - b.doneAt >= config.keepMs)) {
    const kept = expire(current, now, config.keepMs)
    await update($, bars, b => expire(b, now, config.keepMs))
    await update($, openLists, ids => ids.filter(id => kept.some(b => b.id === id)))
  }
  const after = await read($, bars)
  const isFading = after.some(b => b.doneAt !== undefined)
  const { isWorking } = await readMotion($)
  // An open bar between turns shows the clock time it started, which doesn't
  // age, so at rest nothing is read, written or drawn.
  if (!hasAgents && !isWorking && !isFading) {
    stopPoller()
    return
  }
  // Times move once a second, with motion on or off; nothing moves that isn't on screen.
  if (!live.isQuiet) await update($, tick, n => (n + 1) % 100_000)
}

// What went wrong, in words fit to show: masked first, then cut.
const said = (error: unknown) => plain(mask(error instanceof Error ? error.message : String(error)), 160) || 'no reason given'

/** The targets in words, with why each is what it is: `/cockpit targets`. */
function targetsText(t: Targets): string {
  if (!t.isRead) return 'targets: still reading them'
  if (!t.segments.length) return 'targets: none recorded'
  return t.segments.map(s => `${s.label} ${s.value}${s.detail ? ` as ${s.detail}` : ''}${s.isNote ? '' : s.isSafe ? ' (safe)' : ' (not safe)'}${s.why ? `: ${s.why}` : ''}`).join('; ')
}

/** `/cockpit targets` says what each target rests on; `/cockpit progress` hides the bars and shows them again. */
export async function bandCommand($: EngineInterface, word: 'targets' | 'progress'): Promise<string> {
  if (!config.isOn) return 'the band is switched off in /config'
  try {
    if (word === 'targets') return targetsText(await read($, targets))
    let wasHidden = false
    await update($, isHidden, hidden => ((wasHidden = hidden), !hidden))
    // Shown again: who runs is read at once, and the poller decides whether to go on.
    if (wasHidden) {
      await refreshAgents($).catch(() => false)
      startPoller($)
    }
    return wasHidden ? 'progress shown' : 'progress hidden; /cockpit progress shows it again'
  } catch (error) {
    return `nothing changed: ${said(error)}`
  }
}

/** The last test run, for a handoff note: null where none was seen. */
export async function readLastTest($: EngineInterface): Promise<LastTest | null> {
  return read($, lastTest)
}

export function registerBand(on: On, options: PluginOptions) {
  if (options.band === false) return
  Object.assign(config, bandOptions(options), { isOn: true })

  on('session.start', {}, async ($, e, next) => {
    try {
      awaitTargets($, e.cwd)
    } catch {
      // The session starts all the same.
    }
    return next(e)
  })

  // /clear and /resume end the conversation, and no session.start follows:
  // what was the conversation's goes, what is the folder's stays, and the
  // targets are read again, as the record is the new session's.
  on('session.end', {}, async ($, e, next) => {
    if (e.reason === 'clear' || e.reason === 'resume') {
      try {
        stopPoller()
        for (const id of Object.keys(agentTools)) delete agentTools[id]
        await Promise.all([
          update($, bars, () => []),
          update($, closed, () => []),
          update($, openLists, () => []),
          update($, lastTest, () => null),
          update($, agents, () => []),
          update($, agentsOpen, () => null),
          update($, agentsWhy, () => ''),
          update($, targets, t => ({ ...t, isRead: false })),
        ])
        awaitTargets($, await $.session.cwd())
      } catch {
        // The next turn's readings put the band right.
      }
    }
    return next(e)
  })

  on('classic.CwdChanged', {}, async ($, e, next) => {
    try {
      refreshTargets($, e.new_cwd)
    } catch {
      // The row keeps its last reading.
    }
    return next(e)
  })

  on('turn.start', {}, async ($, e, next) => {
    if (e.agentId === undefined) {
      try {
        startPoller($)
      } catch {
        // Times stand still; the turn goes on.
      }
    }
    return next(e)
  })

  on('turn.complete', {}, async ($, e, next) => {
    const result = await next(e)
    if (e.agentId !== undefined) return result
    try {
      refreshTargets($, await $.session.cwd())
      void refreshAgents($).catch(() => undefined)
      // A turn that died on an API error or a refusal marks the open bar.
      if (e.reason === 'error' || e.reason === 'refusal') {
        const failure = e.reason
        let isNew = false
        await update($, bars, b => {
          const after = setFailed(b, failure)
          isNew = after.some((x, i) => x.failure === failure && b[i]?.failure !== failure)
          return after
        })
        if (isNew) chime($, 'error')
      }
    } catch {
      // The band shows what it still knows.
    }
    return result
  })

  on('session.measure', {}, async ($, e, next) => {
    try {
      // The window nearest its limit: some plans report the 5-hour one, some
      // only the week's, and a session off a subscription none.
      const w = fullestOf(e.rateLimits, await $.clock.now())
      await update($, usage, () => (w ? { percent: w.percentUsed, kind: w.kind, ...(w.resetsAt ? { resetsAt: w.resetsAt } : {}) } : null))
    } catch {
      // Usage keeps its last reading.
    }
    return next(e)
  })

  // What each subagent runs now: every tool call names the agent it runs in.
  on('tool.call', {}, async ($, e, next) => {
    if (e.agentId !== undefined) {
      try {
        agentTools[e.agentId] = toolSummary(String(e.tool), e as unknown as Record<string, unknown>)
        startPoller($)
      } catch {
        // The strip keeps its last tool.
      }
    }
    return next(e)
  })

  // The main loop's task list, as Claude keeps it. A subagent's own tasks
  // stay its own.
  on('tool.call', { tool: 'TaskCreate' }, async ($, e, next) => {
    const ran = await next(e)
    if (e.agentId !== undefined || ran.isError || ran.deny !== undefined) return ran
    try {
      const now = await $.clock.now()
      const id = /#(\d+)/.exec(ran.text ?? '')?.[1] ?? `n${now.toString(36)}`
      const active = plain(e.activeForm, 60)
      await changeBars($, b => reduce(b, { kind: 'create', id, title: plain(e.subject), active: active || undefined, stage: stageOf(e.metadata) }, now))
    } catch {
      // The bar misses this task; the call's result stands.
    }
    return ran
  })

  on('tool.call', { tool: 'TaskUpdate' }, async ($, e, next) => {
    const ran = await next(e)
    if (e.agentId !== undefined || ran.isError || ran.deny !== undefined) return ran
    try {
      if ((await read($, closed)).includes(String(e.taskId))) return ran
      const now = await $.clock.now()
      const event = {
        kind: 'update' as const,
        id: String(e.taskId),
        title: e.subject ? plain(e.subject) : undefined,
        active: e.activeForm ? plain(e.activeForm, 60) : undefined,
        status: e.status as Status | undefined,
        stage: stageOf(e.metadata),
      }
      await changeBars($, b => reduce(b, event, now))
    } catch {
      // As above.
    }
    return ran
  })

  on('tool.call', { tool: 'TodoWrite' }, async ($, e, next) => {
    const ran = await next(e)
    if (e.agentId !== undefined || ran.isError || ran.deny !== undefined) return ran
    try {
      const now = await $.clock.now()
      const todos = e.todos.map(t => ({ title: plain(t.content), active: plain(t.activeForm, 60) || undefined, status: t.status }))
      // A list the person closed stays closed while Claude resends it; a different one is new work.
      const key = todosKey(todos.map(t => t.title))
      if ((await read($, closed)).includes(key)) return ran
      await changeBars($, b => reduce(b, { kind: 'todos', todos }, now))
    } catch {
      // As above.
    }
    return ran
  })

  // The last test run, for the handoff note: its runner and exit status, never the
  // command, and the status only where the runner is what set it. The main
  // conversation's alone: a subagent's runs are its own.
  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const run = (() => {
      try {
        return e.agentId === undefined ? testRunOf(String(e.command ?? '')) : undefined
      } catch {
        return undefined
      }
    })()
    const ran = await next(e)
    if (!run) return ran
    try {
      // Sent to the background, it answers at once: its status comes later, unseen.
      const isBackground = (e as { run_in_background?: unknown }).run_in_background === true && ran.deny === undefined && !ran.isError
      const code = ran.isError ? /Exit code (\d+)/.exec(ran.text ?? '')?.[1] : '0'
      const said = isBackground
        ? { status: 'sent to the background: its exit status was not seen', isFailed: false }
        : testStatus(run, code === undefined ? undefined : Number(code), ran.deny !== undefined)
      let wasFailed = false
      await update($, lastTest, before => {
        wasFailed = before?.isFailed === true
        return { runner: run.runner, ...said }
      })
      // One chime when the tests start failing, not one for every run that fails again.
      if (said.isFailed && !wasFailed) chime($, 'error')
    } catch {
      // The note keeps the run before.
    }
    return ran
  })

  // A plan approved in plan mode becomes a bar: the engine's note that plan
  // mode has ended names the file the plan is in.
  on('prompt.attachment', {}, async ($, e, next) => {
    try {
      if (e.type === 'plan_mode_exit') {
        const detail = e.detail as { hasPlan?: boolean; planFilePath?: string } | undefined
        // The engine names a Markdown file of its own; another plugin can
        // raise this event too, and no other kind of file is ever read.
        if (detail?.hasPlan && typeof detail.planFilePath === 'string' && /^[^\u0000-\u001f]+\.md$/i.test(detail.planFilePath)) {
          const text = await readText($, detail.planFilePath)
          if (text) {
            const now = await $.clock.now()
            await changeBars($, b => reduce(b, { kind: 'plan', plan: parsePlan(text) }, now))
          }
        }
      }
    } catch {
      // No bar for this plan.
    }
    return next(e)
  })

  // A turn that ends on a question waits on the person until their next prompt.
  // It chimes once for each question, a bar open or none.
  on('classic.Stop', {}, async ($, e, next) => {
    const result = await next(e)
    try {
      if (ASKS.test(String(e.last_assistant_message ?? ''))) {
        let isNew = false
        let hasOpen = false
        await update($, bars, before => {
          const after = setWaiting(before, true)
          hasOpen = after.some(b => b.isWaiting)
          isNew = after.some((b, i) => b.isWaiting && !before[i]?.isWaiting)
          return after
        })
        if (isNew || !hasOpen) chime($, 'decision')
      }
    } catch {
      // The bar doesn't say it waits.
    }
    return result
  })

  on('prompt.submit', {}, async ($, e, next) => {
    try {
      await update($, bars, b => setFailed(setWaiting(b, false), undefined))
    } catch {
      // The marks stay until the next change.
    }
    return next(e)
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)
    const ui = $.ui.resolve(e)
    // Collapsed, nothing of the band is on screen: a glance, no layout.
    if (e.props.isCollapsed) {
      live.isQuiet = true
      try {
        const [all, running, t] = await Promise.all([read($, bars), read($, agents), read($, targets)])
        return drawCollapsed(ui, { bars: all, agents: running, targets: t })
      } catch {
        return next(e)
      }
    }
    const below = await next(e)
    // A fault here draws the engine's band, never a blank one.
    try {
      const [all, running, why, t, u, hidden, choice, lists, motion] = await Promise.all([
        read($, bars),
        read($, agents),
        read($, agentsWhy),
        read($, targets),
        read($, usage),
        read($, isHidden),
        read($, agentsOpen),
        read($, openLists),
        readMotion($),
        // Read only so the band is drawn again each second while anything is live.
        read($, tick),
      ])
      live.isQuiet = hidden
      const now = await $.clock.now()
      const extras = segmentParts(below).map(node => ({ node, width: measure(node) }))
      const shownBars = hidden ? [] : all
      const shownAgents = hidden || !config.showAgents ? [] : running
      const shownWhy = hidden || !config.showAgents ? '' : why
      // Quiet unless it matters: nothing to say draws what the engine would.
      if (!shownBars.length && !shownAgents.length && !shownWhy && t.isRead && !t.segments.length && !usageText(u, now) && !extras.length) return below
      return drawBand(ui, {
        width: Math.max(20, e.props.bodyColumns ?? 100),
        maxRows: Math.max(1, e.props.maxRows ?? 8),
        // Keys only while the band has the keyboard: where the surface doesn't
        // say, it isn't known to, and the labels would promise what may not work.
        hasKeys: e.props.isFocused === true,
        now,
        // The clock's frame, turning while this turn runs and `effects` is on;
        // after the turn it stands where it stopped.
        motion: { frame: motion.frame, isMoving: settings.hasMotion && e.props.isWorking, isWorking: e.props.isWorking },
        bars: shownBars,
        agents: shownAgents,
        agentsWhy: shownWhy,
        agentsOpen: choice,
        openLists: lists,
        targets: t,
        usage: u,
        keepMs: config.keepMs,
        extras,
        act: {
          toggleList: (id: string) => update($, openLists, ids => (ids.includes(id) ? ids.filter(i => i !== id) : [...ids, id])),
          close: async (id: string) => {
            let ids: string[] = []
            await update($, bars, b => {
              const bar = b.find(x => x.id === id)
              // A task list's bar is held closed by its tasks, a todo list's by its titles.
              ids = bar?.source === 'tasks' ? bar.steps.map(s => s.id) : bar?.source === 'todos' ? [todosKey(bar.steps.map(s => s.title))] : []
              return b.filter(x => x.id !== id)
            })
            if (ids.length) await update($, closed, was => [...was, ...ids].slice(-200))
            await update($, openLists, ids => ids.filter(i => i !== id))
          },
          setAgentsOpen: (isOpen: boolean) => update($, agentsOpen, () => isOpen),
        },
      })
    } catch {
      return below
    }
  })
}
