// The Cache tab's pure logic: no `$`, so every rule here is unit-tested.
// Requests of the main conversation become a capped record with running
// totals; the engine's prompt cache becomes a countdown and, near its end, a
// segment of the band.

import type { CacheMeasure, CacheRecord, CacheRequest, CacheTotals } from '../../types'
import { mask, pad, plain, tokens } from '../model'
import { coverTokens } from '../shared/secrets'

/** The most requests the record keeps; the totals go on counting past it. */
export const CAP = 60

/** The turns the recent share is taken over. */
export const RECENT_TURNS = 5

// Fewer tokens than this are no cache worth the name: the API caches no less.
const MISS_FLOOR = 1024

/**
 * Why something failed, from an error's own words: they come from outside,
 * so credentials are covered first and the text cleaned after, to one line.
 */
export const reasonText = (error: unknown, max = 120) => plain(coverTokens(mask(error instanceof Error ? error.message : String(error))), max)

/** What the pane says when its drawing fails, on one line of 160 at most. */
export const drawFailure = (error: unknown) => plain(`The Cache tab could not draw: ${reasonText(error, 160) || 'no reason given'}`, 160)

/** What one request reported, as `turn.step`'s result carries it. */
export type StepUsage = {
  input_tokens: number
  output_tokens: number
  cache_read_input_tokens: number
  cache_creation_input_tokens: number
  model: string
}

// A token count is a whole number from 0 up that is safe to add.
const isCount = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0

/**
 * Whether a usage's four counts are counts. One that isn't (a null where NaN
 * was, a string, a fraction, a number past what adds exactly) makes the
 * request one that reported nothing readable: a guess at it would stay in
 * every sum for the rest of the session.
 */
export const isReadable = (u: StepUsage) => isCount(u.input_tokens) && isCount(u.output_tokens) && isCount(u.cache_read_input_tokens) && isCount(u.cache_creation_input_tokens)

/**
 * A request lost the cache when it read well under half of what the request
 * before it had cached (read and written), and wrote it again. A request that
 * reads the whole prefix and writes a long new tail (a big file read) is no miss.
 */
export const isMissOf = (read: number, written: number, prefix: number) => prefix >= MISS_FLOOR && written >= MISS_FLOOR && read < prefix / 2

export const emptyTotals = (now: number): CacheTotals => ({
  requests: 0,
  turns: 0,
  read: 0,
  written: 0,
  fresh: 0,
  output: 0,
  since: now,
  lastTurnId: '',
  subagentRequests: 0,
  unreported: 0,
})

/** Why a request has no figures. */
export type Unreported = NonNullable<CacheRequest['note']>

// A row's id: the turn and the step's place in it. A hook above the cockpit
// may ask one step twice, and each asking is a request the API answered or
// didn't: the later ones are told apart by a number.
function idOf(record: CacheRecord, turnId: string, index: number): string {
  const place = `${plain(turnId, 80)}:${index}`
  const taken = new Set(record.requests.map(r => r.id))
  if (!taken.has(place)) return place
  let n = 2
  while (taken.has(`${place}#${n}`)) n += 1
  return `${place}#${n}`
}

// The totals as a request of `turnId` finds them: its turn's number, and the first heard marks when.
function placed(record: CacheRecord, turnId: string, now: number): { was: CacheTotals; turn: number } {
  const was = record.totals ?? emptyTotals(now)
  return { was: was.requests === 0 && was.unreported === 0 ? { ...was, since: now } : was, turn: was.turns + (turnId !== was.lastTurnId ? 1 : 0) }
}

/**
 * The record with one more request of the main conversation that reported
 * nothing: the caller left before it answered, it failed beneath, its
 * response carried no usage, or its counts were no counts. It keeps a row,
 * so that what was left out is said, and adds to no sum: a zero would lower
 * the share.
 */
export function noteUnreported(record: CacheRecord, step: { turnId: string; index: number; why: Unreported }, now: number): { record: CacheRecord; request: CacheRequest } {
  const { was, turn } = placed(record, step.turnId, now)
  const request: CacheRequest = {
    id: idOf(record, step.turnId, step.index),
    turn,
    step: Math.max(0, Math.floor(Number(step.index) || 0)),
    at: now,
    model: '',
    read: 0,
    written: 0,
    fresh: 0,
    output: 0,
    isMiss: false,
    isFirst: false,
    note: step.why,
  }
  const totals: CacheTotals = { ...was, turns: Math.max(was.turns, turn), unreported: was.unreported + 1, lastTurnId: step.turnId }
  return { record: { ...record, requests: [...record.requests, request].slice(-CAP), totals }, request }
}

/**
 * The record and the totals with one more request of the main conversation.
 * The first request the cockpit hears with figures is no miss: there is
 * nothing before it to have lost. Any later one is a miss by `isMissOf`,
 * against the last request before it that had figures. A step asked twice
 * (a hook above that tries again) is two requests, and both count. A usage
 * whose counts are no counts is kept as a request that reported nothing.
 */
export function noteRequest(record: CacheRecord, step: { turnId: string; index: number; usage: StepUsage }, now: number): { record: CacheRecord; request: CacheRequest } {
  if (!isReadable(step.usage)) return noteUnreported(record, { turnId: step.turnId, index: step.index, why: 'unreadable' }, now)
  const { was, turn } = placed(record, step.turnId, now)
  const read = step.usage.cache_read_input_tokens
  const written = step.usage.cache_creation_input_tokens
  const fresh = step.usage.input_tokens
  const output = step.usage.output_tokens
  const isFirst = was.requests === 0
  // What the request before this one had cached: read and written.
  const before = record.requests.findLast(r => !r.note)
  const prefix = before ? before.read + before.written : 0
  const request: CacheRequest = {
    id: idOf(record, step.turnId, step.index),
    turn,
    step: Math.max(0, Math.floor(step.index)),
    at: now,
    model: plain(step.usage.model, 60),
    read,
    written,
    fresh,
    output,
    isMiss: !isFirst && isMissOf(read, written, prefix),
    isFirst,
  }
  const totals: CacheTotals = {
    ...was,
    requests: was.requests + 1,
    turns: Math.max(was.turns, turn),
    read: was.read + read,
    written: was.written + written,
    fresh: was.fresh + fresh,
    output: was.output + output,
    lastTurnId: step.turnId,
  }
  return { record: { ...record, requests: [...record.requests, request].slice(-CAP), totals }, request }
}

/** The record with one more request of a subagent's, counted and left out. */
export function noteSubagent(record: CacheRecord, now: number): CacheRecord {
  const totals = record.totals ?? emptyTotals(now)
  return { ...record, totals: { ...totals, subagentRequests: totals.subagentRequests + 1 } }
}

/** The engine's latest miss causes as one key, to tell a new word from the last one. */
export const causesKey = (causes: readonly string[] | undefined) => (causes ?? []).join(',')

/**
 * The record once the engine was read after a request: its latest miss causes
 * go on that request if it is a miss, as new when they changed since the
 * reading after the request before, else as an earlier miss's. Either way they
 * are kept as the last word heard.
 */
export function withCauses(record: CacheRecord, id: string, causes: readonly string[] | undefined): CacheRecord {
  const key = causesKey(causes)
  const isNew = key !== (record.causesKey ?? '')
  const words = (causes ?? []).map(c => plain(c, 40)).filter(Boolean).slice(0, 6)
  const requests = words.length ? record.requests.map(r => (r.id === id && r.isMiss ? { ...r, causes: words, isCauseOld: !isNew } : r)) : record.requests
  return { ...record, requests, causesKey: key }
}

const CAUSES: Record<string, string> = {
  system_prompt_changed: 'system prompt changed',
  tools_changed: 'tools changed',
  model_changed: 'model changed',
  fast_mode_changed: 'fast mode changed',
  cache_scope_or_ttl_changed: 'cache lifetime changed',
  betas_changed: 'API betas changed',
  effort_changed: 'effort changed',
  thinking_mode_changed: 'thinking changed',
  thinking_display_changed: 'thinking display changed',
  auto_mode_changed: 'auto mode changed',
  overage_changed: 'overage changed',
  extra_body_changed: 'request options changed',
  defer_loading_changed: 'deferred tools changed',
  messages_rewritten: 'conversation rewritten',
  ttl_expired_5m: 'expired after 5 minutes',
  ttl_expired_1h: 'expired after an hour',
  likely_server_side: "likely the server's side",
  unknown: 'cause unknown',
}

/** A cause in plain words; one this build doesn't know reads as the engine spelt it. */
export const causeWords = (cause: string) => CAUSES[cause] ?? plain(cause.replace(/_/g, ' '), 40)

/**
 * Why a miss happened, in one line: the engine's causes when it gave new ones
 * after this request, else what can be said. Causes unchanged since an earlier
 * miss may be that miss's, so they aren't given as this one's.
 */
export function missText(r: CacheRequest): string {
  if (r.note) return ''
  if (r.isFirst) return r.read ? 'first heard' : 'first write'
  if (!r.isMiss) return ''
  if (!r.causes?.length) return 'no cause reported'
  return r.isCauseOld ? 'no new cause reported' : r.causes.map(causeWords).join(', ')
}

const NOTES: Record<Unreported, string> = {
  stopped: 'stopped before it answered',
  failed: 'failed before it answered',
  'no usage': 'answered with no usage',
  unreadable: "usage that can't be read",
}

/** Why a request has no figures, in words. */
export const noteText = (note: Unreported) => NOTES[note] ?? 'no usage reported'

/** How many requests reported nothing, as the share's section says it: `2 more reported no usage`. */
export function unreportedText(totals: Pick<CacheTotals, 'requests' | 'unreported'> | null): string {
  const n = totals?.unreported ?? 0
  if (!n) return ''
  if (!totals?.requests) return `no usage reported yet: ${n} ${n === 1 ? 'request' : 'requests'} reported none`
  return `${n} more reported no usage: left out`
}

export type TurnGroup = { turn: number; requests: CacheRequest[] }

/** The record grouped by turn, oldest first, newest last. */
export function turnsOf(list: readonly CacheRequest[]): TurnGroup[] {
  const out: TurnGroup[] = []
  for (const r of list) {
    const last = out.at(-1)
    if (last && last.turn === r.turn) last.requests.push(r)
    else out.push({ turn: r.turn, requests: [r] })
  }
  return out
}

/** Input tokens read from the cache, as a share of all input; undefined while there is none. */
export function shareOf(parts: { read: number; written: number; fresh: number }): number | undefined {
  const input = parts.read + parts.written + parts.fresh
  return input > 0 ? (parts.read / input) * 100 : undefined
}

/** The share over the last few turns of the record. */
export function recentShare(list: readonly CacheRequest[], turns = RECENT_TURNS): { share?: number; turns: number } {
  const groups = turnsOf(list).slice(-turns)
  const sum = groups.flatMap(g => g.requests).reduce((s, r) => ({ read: s.read + r.read, written: s.written + r.written, fresh: s.fresh + r.fresh }), { read: 0, written: 0, fresh: 0 })
  return { share: shareOf(sum), turns: groups.length }
}

/** A share as a whole percentage, never 100 while anything was missed. */
export const percentText = (share: number) => `${share >= 99.5 && share < 100 ? 99 : Math.round(share)}%`

// ── the countdown ────────────────────────────────────────────────────────────

export type PromptCache = NonNullable<CacheMeasure['promptCache']>

export const ttlMs = (ttl: PromptCache['ttl']) => (ttl === '1h' ? 3_600_000 : 300_000)

// When the band starts counting down: the last minute of five, the last five of an hour.
export const leadMs = (ttl: PromptCache['ttl']) => (ttl === '1h' ? 300_000 : 60_000)

export type Countdown =
  | { state: 'cold' }
  | { state: 'warm'; leftMs: number; fraction: number; isEnding: boolean }
  | { state: 'expired'; sinceMs: number; isAtKnown: boolean }

/** Where the cache stands at `now`: nothing cached, warm with time left, or expired. */
export function countdownOf(pc: PromptCache | undefined, now: number): Countdown {
  if (!pc || pc.expiresAt === undefined) return { state: 'cold' }
  const leftMs = pc.expiresAt - now
  // Not warm with time still left: the last request cached nothing, so when it went is unknown.
  if (leftMs <= 0 || !pc.isWarm) return { state: 'expired', sinceMs: Math.max(0, -leftMs), isAtKnown: leftMs <= 0 }
  const fraction = Math.max(0, Math.min(1, leftMs / ttlMs(pc.ttl)))
  return { state: 'warm', leftMs, fraction, isEnding: leftMs <= leadMs(pc.ttl) }
}

/** A countdown as a clock: `0:48`, `4:59`, `1:00:00`; seconds rounded up so it reads 0:00 only at the end. */
export function clockText(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000))
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}:${pad(s % 60)}`
  return `${Math.floor(m / 60)}:${pad(m % 60)}:${pad(s % 60)}`
}

/** How long until a countdown's clock shows the next second: its leftover part of one. */
export function toNextSecond(pc: PromptCache | undefined, now: number): number {
  const c = countdownOf(pc, now)
  if (c.state !== 'warm') return 1000
  return c.leftMs % 1000 || 1000
}

/** What the band says of the cache, or nothing. */
export type CacheSegment = { text: string; color: 'warning' | 'inactive'; isCounting: boolean }

/**
 * The band's segment, only for a cache worth keeping: in its last minute
 * (of five) or last five (of an hour), and once it has run out, for one more
 * lifetime: amber for as long as the countdown ran, dim after.
 */
export function segmentOf(pc: PromptCache | undefined, now: number, worthTokens: number): CacheSegment | undefined {
  if (!pc) return undefined
  if (pc.recacheTokens !== undefined && pc.recacheTokens < worthTokens) return undefined
  const c = countdownOf(pc, now)
  if (c.state === 'warm') return c.isEnding ? { text: `cache expires in ${clockText(c.leftMs)}`, color: 'warning', isCounting: true } : undefined
  if (c.state !== 'expired' || pc.expiresAt === undefined) return undefined
  if (c.sinceMs >= ttlMs(pc.ttl)) return undefined
  const again = pc.recacheTokens !== undefined ? ` · ${tokens(pc.recacheTokens)} to cache again` : ''
  return { text: `cache expired${again}`, color: c.sinceMs < leadMs(pc.ttl) ? 'warning' : 'inactive', isCounting: false }
}

/**
 * When the band's segment next changes: every second while it counts down,
 * else once, at the next edge (the countdown starts, it turns dim, it goes).
 */
export function nextChange(pc: PromptCache | undefined, now: number, worthTokens: number): { isTicking: boolean; inMs?: number } {
  if (!pc || pc.expiresAt === undefined) return { isTicking: false }
  if (pc.recacheTokens !== undefined && pc.recacheTokens < worthTokens) return { isTicking: false }
  const at = pc.expiresAt
  const edges = [at - leadMs(pc.ttl), at, at + leadMs(pc.ttl), at + ttlMs(pc.ttl)]
  const c = countdownOf(pc, now)
  if (c.state === 'warm' && c.isEnding) return { isTicking: true, inMs: at - now }
  const next = edges.find(edge => edge > now)
  return next === undefined ? { isTicking: false } : { isTicking: false, inMs: next - now }
}

// ── drawing helpers ──────────────────────────────────────────────────────────

/**
 * A stacked bar on one scale: how many of `width` cells each part takes, the
 * whole bar `total / scale` of the width. Rounded on the running sum, so the
 * parts never come to more than the bar.
 */
export function stack(width: number, scale: number, parts: readonly number[]): number[] {
  const cells = Math.max(0, Math.floor(width))
  if (scale <= 0 || cells === 0) return parts.map(() => 0)
  let sum = 0
  let used = 0
  return parts.map(part => {
    sum += Math.max(0, part)
    const edge = Math.min(cells, Math.round((sum / scale) * cells))
    const n = Math.max(0, edge - used)
    used += n
    return n
  })
}

/** A count with thousands marked: `85,214`. */
export const thousands = (n: number) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',')

const WINDOWS: Record<string, string> = { five_hour: '5-hour', seven_day: '7-day', seven_day_opus: '7-day Opus', seven_day_sonnet: '7-day Sonnet', spend_limit: 'spend limit' }

/** A rate-limit window by its name: `5-hour`, `7-day`. */
export const windowName = (kind: string) => WINDOWS[kind] ?? (plain(kind.replace(/_/g, ' '), 20) || 'limit')

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

/** When a window resets, as the clock reads: `18:00` today, `Fri 09:00` later; '' when unknown. */
export function resetText(iso: string | undefined, now: number): string {
  if (!iso) return ''
  const at = new Date(iso)
  if (isNaN(at.getTime())) return ''
  const today = new Date(now)
  const time = `${pad(at.getHours())}:${pad(at.getMinutes())}`
  const isToday = at.getFullYear() === today.getFullYear() && at.getMonth() === today.getMonth() && at.getDate() === today.getDate()
  return isToday ? time : `${DAYS[at.getDay()]} ${time}`
}

/**
 * A past moment as the clock read: `14:02` today, `Thu 14:02` another day.
 * A time never goes stale on screen, as `40s ago` would with nothing to draw
 * it again.
 */
export function timeText(at: number, now = at): string {
  const d = new Date(at)
  const today = new Date(now)
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`
  const isToday = d.getFullYear() === today.getFullYear() && d.getMonth() === today.getMonth() && d.getDate() === today.getDate()
  return isToday ? time : `${DAYS[d.getDay()]} ${time}`
}

/** Usage colors as the band has them: amber from 50%, red from 80%. */
export const usageColor = (percent: number) => (percent >= 80 ? 'error' : percent >= 50 ? 'warning' : 'claude')

/** A node the band draws at the end of its targets row: a Box keyed `segment-…`. */
export function isSegment(node: unknown): boolean {
  const key = (node as { props?: { key?: unknown } } | null)?.props?.key
  return typeof key === 'string' && key.startsWith('segment-')
}
