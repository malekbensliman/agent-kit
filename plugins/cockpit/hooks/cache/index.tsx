// The Cache and usage tab (SPEC.md, stage 9): what each request of the main
// conversation read from the prompt cache, wrote to it and sent new, the
// countdown to the cache's expiry, and the session's usage. Near the end of a
// cache worth keeping, a segment in the band says so. Plus /cockpit-cache.
// Display only: it reads what the engine reports and changes nothing.
import { atom, read, update } from 'claude-code'
import type { EngineInterface, On, PluginOptions, SessionMeasureInput, SessionUsage, TurnUsage } from 'claude-code'

import type { CacheMeasure } from '../../types'
import { fullestOf } from '../model'
import { afterDrawing } from '../shared/after'
import type { Glance } from '../shared/glance'
import { readMotion } from '../shared/motion'
import { TABS, isTabShown, toggleTab, visits } from '../shared/tabs'
import { drawCache } from './draw'
import { countdownOf, drawFailure, isSegment, nextChange, noteRequest, noteSubagent, noteUnreported, percentText, reasonText, segmentOf, toNextSecond, windowName, withCauses } from './model'
import type { Unreported } from './model'

const record = atom({ plugin: 'cockpit', key: 'cacheRecord' } as const, { requests: [], totals: null }, { shape: 'cache-record-3' })
const measure = atom({ plugin: 'cockpit', key: 'cacheMeasure' } as const, null, { shape: 'cache-measure-1' })
const compaction = atom({ plugin: 'cockpit', key: 'cacheCompaction' } as const, null, { shape: 'cache-compaction-2' })
// The last read of the usage that failed: shown while it is newer than the measure.
const fault = atom({ plugin: 'cockpit', key: 'cacheFault' } as const, null)
const openRow = atom({ plugin: 'cockpit', key: 'cacheOpen' } as const, null)
const showsAll = atom({ plugin: 'cockpit', key: 'cacheShowsAll' } as const, false)
// Written once a second while the shown tab counts down, and at each change of
// the band's segment: the drawings that read them are drawn again then, only.
const tick = atom({ plugin: 'cockpit', key: 'cacheTick' } as const, 0)
const bandTick = atom({ plugin: 'cockpit', key: 'cacheBandTick' } as const, 0)

type Timer = ReturnType<EngineInterface['clock']['after']>

// Set by registerCache, and started over at a reload with the timers.
const config = { hasBand: true, worthTokens: 20_000 }
const timers: { tab?: Timer; wake?: Timer; reset?: Timer } = {}
// A timer fires this far past a second's edge, so the clock it draws has moved on.
const EDGE_MS = 20
// `visit`: the count of visits at the last drawing. One that finds the tab come
// into view since reads what no event brings, the usage and where compaction starts.
// `triedExpiry`: the expiry a read was already made for, worked or not, and
// `triedCompaction`: the measure a drawing last read compaction for. A drawing
// tries each once, so a failure isn't read again by the drawing it causes.
const live: { isReadingCompaction: boolean; isReadingExpiry: boolean; visit?: number; triedExpiry?: number; triedCompaction?: number } = { isReadingCompaction: false, isReadingExpiry: false }

/** The engine's measure, kept as the tab draws it. */
function measureOf(u: Pick<SessionMeasureInput, 'context' | 'rateLimits' | 'cost' | 'promptCache'>, now: number): CacheMeasure {
  const pc = u.promptCache
  return {
    at: now,
    context: { tokens: u.context.tokens, window: u.context.window, percent: u.context.percent },
    rateLimits: u.rateLimits.map(r => ({ kind: r.kind, percentUsed: r.percentUsed, resetsAt: r.resetsAt })),
    cost: u.cost ? { usd: u.cost.usd, hasUnknownPrice: u.cost.hasUnknownPrice } : undefined,
    promptCache: pc ? { isWarm: pc.isWarm, expiresAt: pc.expiresAt, ttl: pc.ttl, lastMissCauses: pc.lastMissCauses ? [...pc.lastMissCauses] : undefined, recacheTokens: pc.recacheTokens } : undefined,
  }
}

/** How much of the plan is used, or of the context off a plan, in a few words for the home page. */
export async function cacheGlance($: EngineInterface): Promise<Glance | undefined> {
  const m = await read($, measure)
  if (!m) return undefined
  const now = await $.clock.now()
  const fullest = fullestOf(m.rateLimits, now)
  if (fullest) return { text: `${windowName(fullest.kind)} ${percentText(fullest.percentUsed)} used`, ...(fullest.percentUsed >= 80 ? { look: 'error' } : fullest.percentUsed >= 50 ? { look: 'waiting' } : {}) }
  return Number.isFinite(m.context.percent) ? { text: `context ${percentText(m.context.percent as number)} full` } : undefined
}

// A measure that came in: the engine answers, so an earlier failure is over.
async function keepUsage($: EngineInterface, u: SessionUsage) {
  const now = await $.clock.now()
  await update($, measure, () => measureOf(u, now))
  await update($, fault, () => null)
}

// The engine says whose call failed (`cockpit: $.session.usage: …`); the tab says what failed.
// Its words come from outside: covered and cleaned before they are kept.
const why = (error: unknown) => reasonText((error instanceof Error ? error.message : String(error)).split('\n')[0]?.replace(/^[\w-]+: \$\.[\w.]+: /, '') ?? '', 120) || 'no answer'

async function keepFault($: EngineInterface, error: unknown) {
  const now = await $.clock.now()
  await update($, fault, () => ({ at: now, why: why(error) }))
}

/**
 * The session's usage read now: kept as the measure, or the failure kept, so
 * a read that fails after one that worked shows. Never throws.
 */
async function readUsage($: EngineInterface): Promise<SessionUsage | undefined> {
  try {
    const u = await $.session.usage()
    await keepUsage($, u)
    return u
  } catch (error) {
    await keepFault($, error).catch(() => undefined)
    return undefined
  }
}

// A request that reported nothing: the caller left before it answered, it
// failed beneath, or its response carried no usage. The main conversation's
// keeps a row that says so; a subagent's is counted with the rest left out.
// It never throws: the step it follows has already gone on.
async function noteNothing($: EngineInterface, agentId: string | undefined, turnId: string, index: number, why: Unreported) {
  try {
    const now = await $.clock.now()
    await update($, record, r => (agentId !== undefined ? noteSubagent(r, now) : noteUnreported(r, { turnId, index, why }, now).record))
  } catch {
    // The record stays as it was.
  }
}

// A request of the main conversation joins the record; a subagent's is only
// counted. Then the engine is read, as its docs say to for a figure per
// request: the cache's new expiry, and its latest miss causes, which go on
// this request only if it is a miss and they changed since the last reading.
// With no usage, a null stop reason means no response arrived (interrupted
// before a message, or failed): it stopped, it never answered.
// It never throws: the step it follows has already gone on.
async function noteStep($: EngineInterface, agentId: string | undefined, turnId: string, index: number, usage: TurnUsage | null, stopReason: unknown) {
  try {
    if (!usage) return await noteNothing($, agentId, turnId, index, stopReason == null ? 'stopped' : 'no usage')
    const now = await $.clock.now()
    if (agentId !== undefined) {
      await update($, record, r => noteSubagent(r, now))
      return
    }
    let id = ''
    await update($, record, r => {
      const noted = noteRequest(r, { turnId, index, usage }, now)
      id = noted.request.id
      return noted.record
    })
    const u = await readUsage($)
    if (u) await update($, record, r => withCauses(r, id, u.promptCache?.lastMissCauses))
  } catch {
    // The record stays as it was.
  }
}

// Where auto-compaction starts: the breakdown counted locally, no request sent.
async function readCompaction($: EngineInterface) {
  if (live.isReadingCompaction) return
  live.isReadingCompaction = true
  try {
    const b = (await $.session.usage({ breakdown: 'summary' })).context.breakdown
    const now = await $.clock.now()
    await update($, compaction, () => ({ at: now, isEnabled: b?.isAutoCompactEnabled, threshold: b?.autoCompactThreshold }))
  } catch {
    // Left as it was; the tab says it isn't read yet.
  } finally {
    live.isReadingCompaction = false
  }
}

function stopBand() {
  timers.wake?.cancel()
  timers.wake = undefined
}

// The band's one timer: at each second's edge while the segment counts down,
// else once at its next change. Nothing is set while Claude works, when it
// never shows.
async function armBand($: EngineInterface) {
  try {
    stopBand()
    if (!config.hasBand || (await readMotion($)).isWorking) return
    const pc = (await read($, measure))?.promptCache
    const now = await $.clock.now()
    const plan = nextChange(pc, now, config.worthTokens)
    await update($, bandTick, n => (n + 1) % 1_000_000)
    if (plan.inMs === undefined) return
    const wait = plan.isTicking ? Math.min(plan.inMs, toNextSecond(pc, now)) : plan.inMs
    timers.wake = $.clock.after(wait + EDGE_MS, () => void wakeBand($))
  } catch {
    stopBand()
  }
}

function isExpiryUnread(m: CacheMeasure | null, now: number): boolean {
  const at = m?.promptCache?.expiresAt
  return m !== null && at !== undefined && at <= now && m.at < at && !live.isReadingExpiry && live.triedExpiry !== at
}

// No event marks the expiry: once it has come, read the cache again, once,
// whichever timer finds it (the band's or the shown tab's) or a drawing. Once
// for each expiry, whether the read works or not: after a failure the next
// try is a refresh, an opening of the tab or a request's.
async function readAfterExpiry($: EngineInterface, m: CacheMeasure | null, now: number) {
  if (!isExpiryUnread(m, now)) return
  live.isReadingExpiry = true
  live.triedExpiry = m?.promptCache?.expiresAt
  try {
    // What was measured last stands, with its expiry passed, if this fails.
    await readUsage($)
  } finally {
    live.isReadingExpiry = false
  }
}

async function wakeBand($: EngineInterface) {
  try {
    await readAfterExpiry($, await read($, measure), await $.clock.now())
  } catch {
    // The segment goes by what was measured last.
  }
  await armBand($)
}

// The tab's countdown, at each second's edge while it is shown and something
// counts down: one timer, started by a drawing and stopped once either ends.
function startTabTicker($: EngineInterface, pc: CacheMeasure['promptCache'], now: number) {
  if (!timers.tab) timers.tab = $.clock.after(toNextSecond(pc, now) + EDGE_MS, () => afterDrawing($, () => tabTick($)))
}

async function tabTick($: EngineInterface) {
  timers.tab = undefined
  try {
    if (!(await isTabShown($, 'cache'))) return
    // The drawing this tick causes starts the next one, or reads the expiry that has come.
    await update($, tick, n => (n + 1) % 1_000_000)
  } catch {
    // Stopped; the next drawing starts it again.
  }
}

// A rate-limit window's reset, while the tab is shown: drawn again once then,
// so the time it shows never reads as still to come. One timer, at the next.
function startResetTimer($: EngineInterface, m: CacheMeasure | null, now: number) {
  if (timers.reset || !m) return
  const next = Math.min(...m.rateLimits.map(w => (w.resetsAt ? Date.parse(w.resetsAt) : NaN)).filter(at => at > now))
  if (!Number.isFinite(next)) return
  timers.reset = $.clock.after(next - now + EDGE_MS, () => afterDrawing($, () => resetTick($)))
}

async function resetTick($: EngineInterface) {
  timers.reset = undefined
  try {
    if (await isTabShown($, 'cache')) await update($, tick, n => (n + 1) % 1_000_000)
  } catch {
    // The next drawing sets it again.
  }
}

export function registerCache(on: On, options: PluginOptions) {
  if (options.cacheTab === false) return
  config.hasBand = options.cacheBand !== false
  config.worthTokens = Math.max(0, Number(options.cacheWorthTokens ?? 20_000) || 0)

  on('session.start', {}, async ($, e, next) => {
    // The short name is an alias: another plugin that wants it later gets it, and one that has it keeps it.
    await $.command
      .register({ name: 'cockpit-cache', aliases: ['cache'], description: 'Cache: what requests cost, when the cache expires, and your usage', immediate: true })
      .catch(() => $.command.register({ name: 'cockpit-cache', description: 'Cache: what requests cost, when the cache expires, and your usage', immediate: true }))
      .catch(() => undefined)
    live.triedExpiry = live.triedCompaction = undefined
    void readUsage($).then(() => armBand($))
    return next(e)
  })

  on('command.run', { command: 'cockpit-cache' }, async $ => ({ text: await toggleTab($, 'cache') }))

  // Each request as it answers. Every chunk passes as it came, and the result
  // is returned unchanged; the note is taken after, off the step's way. An
  // error from beneath goes on up as it came, and a caller that leaves early
  // ends the stream: each was a request all the same, with no usage to show.
  // Nothing is awaited on the way out, so the leaving waits on nothing of the tab's.
  on('turn.step', {}, async function* ($, e, next) {
    let how: 'answered' | 'failed' | 'stopped' = 'stopped'
    try {
      const result = yield* next(e)
      how = 'answered'
      void noteStep($, e.agentId, e.turnId, e.index, result.usage, result.stopReason)
      return result
    } catch (error) {
      how = 'failed'
      throw error
    } finally {
      if (how !== 'answered') void noteNothing($, e.agentId, e.turnId, e.index, how)
    }
  })

  on('session.measure', {}, async ($, e, next) => {
    try {
      const now = await $.clock.now()
      await update($, measure, () => measureOf(e, now))
      await update($, fault, () => null)
      if (e.changed.includes('promptCache')) void armBand($)
    } catch {
      // The measure stays as it was.
    }
    return next(e)
  })

  on('turn.start', {}, async ($, e, next) => {
    if (e.agentId === undefined) stopBand()
    return next(e)
  })

  on('turn.complete', {}, async ($, e, next) => {
    if (e.agentId === undefined) {
      void armBand($)
      if (await isTabShown($, 'cache').catch(() => false)) void readCompaction($)
    }
    return next(e)
  })

  // A /clear starts the conversation over, and a resume puts another in its
  // place: the requests, their totals and the old cache's countdown and size
  // were that conversation's. The next measure tells the new one's.
  on('session.end', {}, async ($, e, next) => {
    if (e.reason === 'clear' || e.reason === 'resume') {
      try {
        await update($, record, () => ({ requests: [], totals: null }))
        await update($, openRow, () => null)
        await update($, showsAll, () => false)
        await update($, measure, m => (m ? { ...m, promptCache: undefined, context: { window: m.context.window }, cost: undefined } : m))
        await armBand($)
      } catch {
        // Each part that was written stays written.
      }
    }
    return next(e)
  })

  on('ui.render', { component: 'Pane', requestId: TABS.cache.id }, async ($, e) => {
    try {
      const [rec, m, c, open, isAll, f] = await Promise.all([read($, record), read($, measure), read($, compaction), read($, openRow), read($, showsAll), read($, fault), read($, tick)])
      const now = await $.clock.now()
      // Drawn means shown: count down while there is something to count.
      if (countdownOf(m?.promptCache, now).state === 'warm') startTabTicker($, m?.promptCache, now)
      startResetTimer($, m, now)
      if (live.visit !== visits()) {
        // Come into view since it was last drawn: read afresh.
        live.visit = visits()
        afterDrawing($, () => Promise.all([readCompaction($), readUsage($)]))
      } else if (!c && m && live.triedCompaction !== m.at) {
        // Not read yet: tried once for each measure, not at every drawing.
        live.triedCompaction = m.at
        afterDrawing($, () => readCompaction($))
      }
      // Drawn after an expiry nothing has read yet: read it now.
      if (isExpiryUnread(m, now)) afterDrawing($, () => readAfterExpiry($, m, now))
      return drawCache(
        $.ui.resolve(e),
        {
          now,
          columns: e.props.bodyColumns,
          isWidget: e.props.placement === 'widget',
          list: rec.requests,
          totals: rec.totals,
          measure: m,
          compaction: c,
          fault: f,
          open,
          showsAll: isAll,
        },
        {
          // A press that fails changes nothing; it must not reject into the engine.
          open: (id: string) => update($, openRow, was => (was === id ? null : id)).catch(() => undefined),
          showAll: () => update($, showsAll, was => !was).catch(() => undefined),
          refresh: () => readUsage($).then(() => readCompaction($)).catch(() => undefined),
        },
      )
    } catch (error) {
      // Said in words, never a blank pane.
      const { Text } = $.ui.resolve(e)
      return <Text color="error">{drawFailure(error)}</Text>
    }
  })

  // The band's segment: only while the session is idle and a cache worth
  // keeping is about to run out, or just has. The band places it.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const below = await next(e)
    try {
      if (!config.hasBand || e.props.hasSurvey || e.props.isWorking) return below
      const [m] = await Promise.all([read($, measure), read($, bandTick)])
      const seg = segmentOf(m?.promptCache, await $.clock.now(), config.worthTokens)
      if (!seg) return below
      const { Box, Text } = $.ui.resolve(e)
      return (
        <Box key="segment-cache" gap="sm">
          <Text color={seg.color}>{seg.text}</Text>
          {isSegment(below) ? below : null}
        </Box>
      )
    } catch {
      return below
    }
  })
}
