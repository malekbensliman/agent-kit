// The tab's state and its poller. Only this file reads and writes the tab's
// atoms; the drawing reads them through readServices.
//
// One timer ticks every 10 s while the tab is shown. Each tick asks whether
// it still is, and stops the timer when it isn't. A section is read when it
// falls due: a minute after its last read, 10 s while it builds, longer after
// failures in a row. One read of a section at a time, each on its own, so the
// tab never waits for its slowest part. The folder's context (the record,
// gcloud's reading of it, the Firebase alias, the remote) is read again each
// minute: `firebase use` and `gcloud config set` change it with no record.
import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { HealthCheck, ServiceId, ServiceSection, ServicesView } from '../../types'
import { readRecord } from '../band/targets'
import { clockTime } from '../model'
import { afterDrawing } from '../shared/after'
import type { Glance } from '../shared/glance'
import { chime } from '../shared/sound'
import { isTabShown } from '../shared/tabs'
import { POLL, applyRead, changesOf, isBusy, nextReadIn, segmentParts, titleOf } from './model'
import { checkHealth, checkable, dropToken, forgetReads, readSection, readSignal, resolveContext, stopReads } from './read'
import type { Ctx } from './read'

const EMPTY: ServicesView = { header: { isReady: false, folder: '', isRecorded: false }, sections: [] }

// The tag changes when the view's shape does: what an older build kept reads as empty.
const view = atom({ plugin: 'cockpit', key: 'servicesView' } as const, EMPTY, { shape: 'services-1' })
const health = atom({ plugin: 'cockpit', key: 'servicesHealth' } as const, {})
const open = atom({ plugin: 'cockpit', key: 'servicesOpen' } as const, [])
// Read by the band alone: bumped when what the tab last read grows too old
// for the band, so the band is drawn again and the hidden tab is not.
const bandTick = atom({ plugin: 'cockpit', key: 'servicesBandTick' } as const, 0)
// Read by the tab alone: bumped each tick so the ages on screen move, and
// nothing else the cockpit draws is drawn again for it.
const paneTick = atom({ plugin: 'cockpit', key: 'servicesTick' } as const, 0)

/** The tab's own settings, read once as the mod loads. */
export const config = { hasHealthChecks: false, hasSegment: true }

type Timer = ReturnType<EngineInterface['clock']['every']>

// Module state: it starts over at a reload, and the next drawing starts the timer again.
const live: {
  ticker?: Timer
  expiry?: Timer
  isTicking: boolean
  isAskedAgain: boolean
  gen: number
  ctx?: Ctx
  /** The folder's last context that gcloud answered for: it outlasts a hidden tab, not a folder or a conversation. */
  whole?: Ctx
  /** When the context was last read: it is read again each minute. */
  ctxAt: number
  cwd: string
  recordKey: string
  /** The last context's key: a context read again with the same key keeps what was read. */
  key: string
  inFlight: Set<ServiceId>
  due: Map<ServiceId, number>
  failures: Map<ServiceId, number>
  checkedAt: Map<string, number>
} = { isTicking: false, isAskedAgain: false, gen: 0, ctxAt: 0, cwd: '', recordKey: '', key: '', inFlight: new Set(), due: new Map(), failures: new Map(), checkedAt: new Map() }

/** What the band reads: the view, and the tick that redraws it when the view grows old. */
export async function readForBand($: EngineInterface): Promise<ServicesView> {
  const [v] = await Promise.all([read($, view), read($, bandTick)])
  return v
}

/** The services as they were last read, and when, for the home page: nothing polls while the tab is hidden. */
export async function servicesGlance($: EngineInterface): Promise<Glance | undefined> {
  const { sections } = await readForBand($)
  const at = Math.max(...sections.map(s => s.readAt ?? 0))
  if (!(at > 0)) return undefined
  const parts = segmentParts(sections, at)
  const when = ` at ${clockTime(at)}`
  if (!parts.length) return { text: `all well${when}`, look: 'done' }
  // The glyph stands still: what was building then may have ended since.
  return { text: `${parts.map(p => p.text).join(', ')}${when}`, look: parts[0]?.state === 'failed' ? 'error' : 'waiting' }
}

/** What the drawing reads: the view, the health checks, which sections are opened up, and the tick that moves the ages. */
export async function readServices($: EngineInterface): Promise<{ view: ServicesView; health: Record<string, HealthCheck>; open: string[] }> {
  const [v, h, o] = await Promise.all([read($, view), read($, health), read($, open), read($, paneTick)])
  return { view: v, health: h, open: o }
}

/**
 * Starts the poller when it isn't running: drawing the tab does this. The
 * first tick asks whether the tab is shown before it starts the timer, so a
 * drawing made while the tab is hidden starts nothing.
 */
export function ensurePolling($: EngineInterface) {
  if (live.ticker || live.isTicking) return
  afterDrawing($, () => tick($))
}

/**
 * Stops everything: the timer, the reads under way (their answers are thrown
 * away), the token. The band's segment then fades once what it knows is two
 * minutes old, so one timer asks for that redraw.
 */
export async function stopPolling($: EngineInterface) {
  const wasRunning = Boolean(live.ticker) || live.inFlight.size > 0
  live.ticker?.cancel()
  live.ticker = undefined
  // Stopping what is stopped writes nothing: a write would draw the tab again.
  if (!wasRunning) return
  live.gen += 1
  // Read again when shown: the record may have changed meanwhile, and reads
  // under way belong to the old generation.
  live.ctx = undefined
  live.inFlight.clear()
  stopReads()
  dropToken()
  const { sections } = await read($, view)
  if (sections.some(s => s.isReading)) await update($, view, v => ({ ...v, sections: v.sections.map(s => (s.isReading ? { ...s, isReading: false } : s)) })).catch(() => undefined)
  // The band's note fades once the newest read is two minutes old.
  const newest = Math.max(0, ...sections.map(s => s.readAt ?? 0))
  const now = await $.clock.now()
  live.expiry?.cancel()
  live.expiry = $.clock.after(Math.max(0, newest + POLL.freshMs + 1000 - now), () => {
    live.expiry = undefined
    void update($, bandTick, n => n + 1).catch(() => undefined)
  })
}

/**
 * A `/clear` or a resume: the conversation is another, under another session
 * id, so its record is another, and nothing read under the old one's token
 * carries over. The folder is the same and the pane stays up: if it is shown,
 * the poller starts again, since no `session.start` follows.
 */
export async function afterConversation($: EngineInterface) {
  live.ctx = undefined
  live.whole = undefined
  live.recordKey = ''
  if (live.isTicking) live.isAskedAgain = true
  else await tick($)
}

/**
 * A new session: whatever the module remembers is another session's, its
 * timer included. The tab's state is the session's own and starts empty.
 */
export async function startSession($: EngineInterface) {
  live.ticker?.cancel()
  live.expiry?.cancel()
  live.ticker = undefined
  live.expiry = undefined
  live.isTicking = false
  live.isAskedAgain = false
  live.gen += 1
  live.ctx = undefined
  live.whole = undefined
  live.ctxAt = 0
  live.cwd = ''
  live.recordKey = ''
  live.key = ''
  live.inFlight.clear()
  live.due.clear()
  live.failures.clear()
  live.checkedAt.clear()
  forgetReads()
  await Promise.all([update($, view, () => EMPTY), update($, health, () => ({})), update($, open, () => [])]).catch(() => undefined)
}

/** The folder changed: what was read belongs to the other one. */
export async function forgetFolder($: EngineInterface) {
  live.gen += 1
  live.ctx = undefined
  live.whole = undefined
  live.key = ''
  live.cwd = ''
  live.inFlight.clear()
  live.due.clear()
  live.failures.clear()
  forgetReads()
  await update($, view, () => EMPTY).catch(() => undefined)
}

/** The session moved to another folder: forget this one, and read the new one now if the tab shows. */
export async function changeFolder($: EngineInterface) {
  const wasPolling = Boolean(live.ticker)
  await forgetFolder($)
  // Without this the tab would say it reads the record for up to a tick while nothing is read.
  if (wasPolling) {
    if (live.isTicking) live.isAskedAgain = true
    else await tick($)
  }
}

/** Refresh: every section falls due now, and the record is read again. */
export async function refreshAll($: EngineInterface) {
  live.ctxAt = 0
  live.due.clear()
  live.failures.clear()
  if (live.isTicking) live.isAskedAgain = true
  else await tick($)
}

export async function toggleOpen($: EngineInterface, id: string) {
  await update($, open, ids => (ids.includes(id) ? ids.filter(i => i !== id) : [...ids, id]))
}

/** Checks each public address once, at most once a minute each. */
export async function checkAll($: EngineInterface) {
  const now = await $.clock.now()
  const { sections } = await read($, view)
  // A Cloud Run service may be a function until the project's functions are read.
  const unknown = new Set(sections.filter(s => s.id === 'functions' && s.readAt === undefined).map(s => s.project))
  const items = checkable(sections.filter(s => !(s.id === 'run' && unknown.has(s.project))))
  const urls = [...new Set(items.map(i => i.healthUrl as string))]
  const gen = live.gen
  const signal = readSignal()
  await Promise.all(
    urls
      .filter(url => now - (live.checkedAt.get(url) ?? -Infinity) >= POLL.healthMs)
      .map(async url => {
        live.checkedAt.set(url, now)
        const got = await checkHealth($, url, signal)
        if (gen !== live.gen) return
        await update($, health, h => ({ ...h, [url]: { ...got, at: now } }))
      }),
  )
}

async function tick($: EngineInterface) {
  if (live.isTicking) return
  live.isTicking = true
  try {
    if (!(await isTabShown($, 'services'))) {
      await stopPolling($)
      return
    }
    if (!live.ticker) {
      live.ticker = $.clock.every(POLL.tickMs, () => void tick($))
      live.expiry?.cancel()
      live.expiry = undefined
    }
    const cwd = await $.session.cwd()
    const record = await readRecord($).catch(() => undefined)
    const recordKey = JSON.stringify(record ?? null)
    const now = await $.clock.now()
    if (live.cwd && cwd !== live.cwd) await forgetFolder($)
    if (!live.ctx || recordKey !== live.recordKey || now - live.ctxAt >= POLL.contextMs) await resolve($, cwd, recordKey, now)
    const ctx = live.ctx
    if (!ctx) return
    for (const { id } of ctx.services) {
      // A second's slack, so a read due on this tick isn't put off to the next.
      if (!live.inFlight.has(id) && now >= (live.due.get(id) ?? 0) - 1000) void readOne($, ctx, id, now)
    }
    if (config.hasHealthChecks) void checkAll($)
    // Ages on screen ("read 12s ago") move with the tick.
    await update($, paneTick, n => (n + 1) % 1_000_000)
  } catch {
    // The next tick tries again.
  } finally {
    live.isTicking = false
    // A Refresh pressed while this tick ran gets a tick of its own.
    if (live.isAskedAgain) {
      live.isAskedAgain = false
      void tick($)
    }
  }
}

async function resolve($: EngineInterface, cwd: string, recordKey: string, now: number) {
  const gen = live.gen
  // The first reading says so; reading again each minute keeps what is shown.
  if (!live.ctx) await update($, view, v => ({ ...v, header: { ...v.header, isReady: false } }))
  const ctx = await resolveContext($, cwd, gen, live.ctx ?? live.whole)
  if (gen !== live.gen) return
  if (!ctx.header.why && !ctx.header.stale) live.whole = ctx
  const isNew = ctx.key !== live.key
  if (isNew) {
    // Another account, project, alias or repository: nothing read under the old one carries over.
    live.gen += 1
    ctx.gen = live.gen
    live.inFlight.clear()
    live.due.clear()
    live.failures.clear()
    stopReads()
    dropToken()
  }
  // Each context carries the signal of its generation: stopping it stops what it sent.
  ctx.signal = isNew || !live.ctx?.signal ? readSignal() : live.ctx.signal
  if (!isNew && live.ctx) ctx.gen = live.ctx.gen
  live.ctx = ctx
  live.ctxAt = now
  live.key = ctx.key
  live.cwd = cwd
  live.recordKey = recordKey
  await update($, view, v => {
    const kept = new Map(v.sections.map(s => [s.id, s]))
    const sections: ServiceSection[] = ctx.services.map(({ id, project }) => {
      const was = kept.get(id)
      return was && !isNew ? { ...was, project } : { id, title: titleOf(id), project, isReading: false, items: [], notes: [] }
    })
    return { header: ctx.header, sections }
  })
}

async function readOne($: EngineInterface, ctx: Ctx, id: ServiceId, startedAt: number) {
  const gen = ctx.gen
  const isLive = () => gen === live.gen
  live.inFlight.add(id)
  try {
    await update($, view, v => ({ ...v, sections: v.sections.map(s => (s.id === id ? { ...s, isReading: true } : s)) }))
    const result = await readSection($, ctx, id, isLive)
    if (!isLive()) return
    const now = await $.clock.now()
    const before = (await read($, view)).sections.find(s => s.id === id)
    await update($, view, v => ({ ...v, sections: v.sections.map(s => (s.id === id ? applyRead(s, result, now) : s)) }))
    const after = (await read($, view)).sections.find(s => s.id === id)
    const failures = result.isOk ? 0 : (live.failures.get(id) ?? 0) + 1
    live.failures.set(id, failures)
    live.due.set(id, startedAt + nextReadIn(Boolean(after && isBusy(after)), failures))
    if (before?.readAt !== undefined && after) {
      const change = changesOf(before.items, after.items)
      if (change.hasFailed) chime($, 'error')
      else if (change.hasFinished) chime($, 'done')
    }
  } catch {
    // Read again at the idle pace.
    live.due.set(id, startedAt + POLL.idleMs)
  } finally {
    if (isLive()) live.inFlight.delete(id)
  }
}
