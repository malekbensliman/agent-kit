import { expect, mock, test } from 'claude-code/testing'
import type { Engine, TestBody } from 'claude-code/testing'

import {
  CAP,
  causeWords,
  causesKey,
  clockText,
  countdownOf,
  drawFailure,
  emptyTotals,
  isMissOf,
  isSegment,
  missText,
  nextChange,
  noteRequest,
  noteSubagent,
  noteText,
  noteUnreported,
  percentText,
  recentShare,
  resetText,
  segmentOf,
  shareOf,
  stack,
  thousands,
  timeText,
  turnsOf,
  unreportedText,
  usageColor,
  windowName,
  withCauses,
} from '../hooks/cache/model'
import type { PromptCache, StepUsage } from '../hooks/cache/model'
import type { CacheRecord } from '../types'
import { BAND, SURFACES, sidebar, tab, turnedTo } from './kit'

type On = Parameters<TestBody>[1]

const T0 = Date.parse('2026-12-24T15:00:00Z')
const EMPTY: CacheRecord = { requests: [], totals: null }
const hm = (ms: number) => `${String(new Date(ms).getHours()).padStart(2, '0')}:${String(new Date(ms).getMinutes()).padStart(2, '0')}`

const usage = (read: number, written: number, fresh = 3, output = 400, model = 'claude-opus-4-5'): StepUsage => ({
  input_tokens: fresh,
  output_tokens: output,
  cache_read_input_tokens: read,
  cache_creation_input_tokens: written,
  model,
})

// ── the record ──

test('the first request writes the cache from nothing, and is no miss', () => {
  const { record, request } = noteRequest(EMPTY, { turnId: 't1', index: 0, usage: usage(0, 31_000) }, T0)
  expect(request).toMatchObject({ id: 't1:0', turn: 1, step: 0, isFirst: true, isMiss: false, written: 31_000 })
  expect(record.totals).toMatchObject({ requests: 1, turns: 1, written: 31_000, since: T0, lastTurnId: 't1' })
  expect(missText(request)).toBe('first write')
  // One that read from a cache made before the cockpit listened says so.
  expect(missText(noteRequest(EMPTY, { turnId: 't1', index: 0, usage: usage(80_000, 500) }, T0).request)).toBe('first heard')
})

test('a miss reads well under half of what the request before had cached; a growing tail is not one', () => {
  let r = noteRequest(EMPTY, { turnId: 't1', index: 0, usage: usage(0, 31_000) }, T0).record
  const tail = noteRequest(r, { turnId: 't1', index: 1, usage: usage(30_800, 1_900) }, T0 + 1)
  expect(tail.request.isMiss).toBe(false)
  r = tail.record
  const miss = noteRequest(r, { turnId: 't2', index: 0, usage: usage(1_000, 38_500) }, T0 + 2)
  expect(miss.request).toMatchObject({ isMiss: true, isFirst: false, turn: 2 })
  expect(missText(miss.request)).toBe('no cause reported')
  // Against what was cached before: little written, or little cached, is no miss.
  expect(isMissOf(0, 900, 40_000)).toBe(false)
  expect(isMissOf(0, 5_000, 600)).toBe(false)
  expect(isMissOf(19_000, 5_000, 40_000)).toBe(true)
  expect(isMissOf(21_000, 5_000, 40_000)).toBe(false)
})

test('a request that reads the whole prefix and writes a big new tail is no miss', () => {
  // Early in a session the conversation is small: the first big file read writes more than it reads.
  let r = noteRequest(EMPTY, { turnId: 't1', index: 0, usage: usage(0, 20_000) }, T0).record
  r = noteRequest(r, { turnId: 't1', index: 1, usage: usage(20_000, 800) }, T0 + 1).record
  const big = noteRequest(r, { turnId: 't1', index: 2, usage: usage(20_800, 30_000) }, T0 + 2)
  expect(big.request.isMiss).toBe(false)
  expect(missText(big.request)).toBe('')
})

test('turns are counted as they come, and the record keeps the newest few', () => {
  let r: CacheRecord = EMPTY
  for (let i = 0; i < CAP + 15; i++) r = noteRequest(r, { turnId: `t${Math.floor(i / 3)}`, index: i % 3, usage: usage(10_000, 200) }, T0 + i).record
  expect(r.requests).toHaveLength(CAP)
  expect(r.totals).toMatchObject({ requests: CAP + 15, turns: 25, read: (CAP + 15) * 10_000 })
  expect(r.requests.at(-1)).toMatchObject({ id: 't24:2', turn: 25, step: 2 })
  expect(turnsOf(r.requests).at(-1)?.requests).toHaveLength(3)
})

test('a step asked twice is two requests: both count, each with a row of its own', () => {
  // A hook above the cockpit that calls the stream twice makes two requests under one turn and index.
  let r = noteRequest(EMPTY, { turnId: 't1', index: 0, usage: usage(40_000, 500, 3, 120) }, T0).record
  r = noteRequest(r, { turnId: 't1', index: 0, usage: usage(40_500, 200, 4, 140) }, T0 + 1).record
  r = noteRequest(r, { turnId: 't1', index: 0, usage: usage(40_700, 100, 1, 10) }, T0 + 2).record
  expect(r.requests.map(x => x.id)).toEqual(['t1:0', 't1:0#2', 't1:0#3'])
  expect(r.totals).toMatchObject({ requests: 3, turns: 1, read: 121_200, written: 800, fresh: 8, output: 270 })
  expect(r.requests.map(x => [x.isFirst, x.turn, x.step])).toEqual([[true, 1, 0], [false, 1, 0], [false, 1, 0]])
  expect(turnsOf(r.requests)).toHaveLength(1)
})

test('a request that reported nothing keeps a row and a count, and adds to no sum', () => {
  let r = noteRequest(EMPTY, { turnId: 't1', index: 0, usage: usage(0, 20_000, 10, 400) }, T0).record
  const stopped = noteUnreported(r, { turnId: 't2', index: 0, why: 'stopped' }, T0 + 5)
  expect(stopped.request).toMatchObject({ id: 't2:0', turn: 2, step: 0, note: 'stopped', read: 0, written: 0, fresh: 0, output: 0, isMiss: false, isFirst: false, model: '' })
  r = stopped.record
  expect(r.totals).toMatchObject({ requests: 1, unreported: 1, turns: 2, read: 0, written: 20_000, fresh: 10, output: 400, since: T0, lastTurnId: 't2' })
  // Not a zero: the share is as it was.
  expect(shareOf(r.totals!)).toBe(0)
  r = noteUnreported(r, { turnId: 't2', index: 0, why: 'failed' }, T0 + 6).record
  r = noteUnreported(r, { turnId: 't2', index: 1, why: 'no usage' }, T0 + 7).record
  expect(r.requests.map(x => [x.id, x.note])).toEqual([['t1:0', undefined], ['t2:0', 'stopped'], ['t2:0#2', 'failed'], ['t2:1', 'no usage']])
  expect(r.totals).toMatchObject({ requests: 1, unreported: 3, turns: 2 })
  // The next request is held against the last that had figures, not against a row of zeros.
  const kept = noteRequest(r, { turnId: 't3', index: 0, usage: usage(20_000, 500) }, T0 + 8)
  expect(kept.request).toMatchObject({ isMiss: false, isFirst: false, turn: 3 })
  const miss = noteRequest(r, { turnId: 't3', index: 0, usage: usage(0, 21_000) }, T0 + 8)
  expect(miss.request.isMiss).toBe(true)
  expect(missText(stopped.request)).toBe('')
  // What it says of them.
  expect((['stopped', 'failed', 'no usage', 'unreadable'] as const).map(noteText)).toEqual(['stopped before it answered', 'failed before it answered', 'answered with no usage', "usage that can't be read"])
  expect(unreportedText(r.totals)).toBe('3 more reported no usage: left out')
  expect(unreportedText(kept.record.totals)).toBe('3 more reported no usage: left out')
  expect(unreportedText(EMPTY.totals)).toBe('')
  expect(unreportedText(noteRequest(EMPTY, { turnId: 't1', index: 0, usage: usage(0, 1) }, T0).record.totals)).toBe('')
})

test('a request that failed, and nothing else, is not nothing heard: it is counted, and the first with figures is still the first', () => {
  let r = noteUnreported(EMPTY, { turnId: 't1', index: 0, why: 'failed' }, T0).record
  expect(r.totals).toMatchObject({ requests: 0, unreported: 1, turns: 1, since: T0 })
  expect(shareOf(r.totals!)).toBeUndefined()
  expect(unreportedText(r.totals)).toBe('no usage reported yet: 1 request reported none')
  expect(unreportedText(noteUnreported(r, { turnId: 't1', index: 0, why: 'stopped' }, T0).record.totals)).toBe('no usage reported yet: 2 requests reported none')
  // Asked again under the same place, it answers: the answer counts once, the failure adds nothing.
  const again = noteRequest(r, { turnId: 't1', index: 0, usage: usage(45_000, 300, 2, 150) }, T0 + 9)
  expect(again.request).toMatchObject({ id: 't1:0#2', isFirst: true, isMiss: false, turn: 1 })
  r = again.record
  expect(r.totals).toMatchObject({ requests: 1, unreported: 1, turns: 1, read: 45_000, since: T0 })
  // The share over the last turns counts a turn that reported nothing as a turn, with nothing in it.
  let last = noteRequest(EMPTY, { turnId: 'a', index: 0, usage: usage(0, 20_000, 10) }, T0).record
  last = noteRequest(last, { turnId: 'b', index: 0, usage: usage(20_000, 1_500, 4) }, T0).record
  last = noteRequest(last, { turnId: 'c', index: 0, usage: usage(21_500, 900, 2) }, T0).record
  last = noteUnreported(last, { turnId: 'd', index: 0, why: 'stopped' }, T0).record
  expect(recentShare(last.requests, 3)).toEqual({ share: (41_500 / 43_906) * 100, turns: 3 })
})

test('counts that are no counts are not shown as figures and not summed', () => {
  const odd = (over: object) => ({ ...usage(1_000, 0, 1, 10), ...over }) as StepUsage
  let r = EMPTY
  // A negative, a null where NaN was (a result crosses the hooks as JSON), 2^53, a string, a fraction.
  const all = [odd({ input_tokens: -5 }), odd({ output_tokens: null }), odd({ cache_read_input_tokens: 2 ** 53 }), odd({ cache_read_input_tokens: '900' }), odd({ input_tokens: 1.5 }), odd({ cache_creation_input_tokens: undefined })]
  for (const [i, u] of all.entries()) {
    const noted = noteRequest(r, { turnId: 't1', index: i, usage: u }, T0 + i)
    expect([i, noted.request.note, noted.request.read, noted.request.fresh]).toEqual([i, 'unreadable', 0, 0])
    r = noted.record
  }
  r = noteRequest(r, { turnId: 't1', index: 6, usage: usage(30_000, 100, 2, 40) }, T0 + 9).record
  expect(r.totals).toMatchObject({ requests: 1, unreported: 6, read: 30_000, written: 100, fresh: 2, output: 40 })
  expect(r.requests.at(-1)).toMatchObject({ isFirst: true, isMiss: false })
  // Zeros are counts: a request with nothing in it is a request.
  expect(noteRequest(EMPTY, { turnId: 't1', index: 0, usage: usage(0, 0, 0, 0) }, T0).record.totals).toMatchObject({ requests: 1, unreported: 0 })
})

test('why a drawing failed is said in one line of 160 at most, with a credential covered and an escape sequence gone', () => {
  const key = 'ghp' + '_' + 'x'.repeat(36)
  const said = drawFailure(new Error(`the clock is \u001b[31mgone\u001b[0m\n token ${key} ${'and on '.repeat(60)}`))
  expect(said.startsWith('The Cache tab could not draw: the clock is')).toBe(true)
  expect(said).not.toContain('x'.repeat(8))
  expect(said).not.toContain('\u001b')
  expect(said).not.toContain('\n')
  expect(said.length <= 160).toBe(true)
  expect(drawFailure(new Error(''))).toBe('The Cache tab could not draw: no reason given')
  expect(drawFailure(undefined)).toBe('The Cache tab could not draw: undefined')
})

test("a subagent's request is counted apart, never charted", () => {
  const r = noteSubagent(noteSubagent(EMPTY, T0), T0)
  expect(r.requests).toHaveLength(0)
  expect(r.totals?.subagentRequests).toBe(2)
  expect(r.totals?.requests).toBe(0)
})

test("the engine's causes go on a miss only when they are new since the request before", () => {
  let r = noteRequest(EMPTY, { turnId: 't1', index: 0, usage: usage(0, 9_000) }, T0).record
  r = withCauses(r, 't1:0', ['model_changed'])
  expect(r.requests[0]?.causes).toBeUndefined()
  expect(r.causesKey).toBe('model_changed')
  r = noteRequest(r, { turnId: 't2', index: 0, usage: usage(0, 9_000) }, T0).record
  r = withCauses(r, 't2:0', ['tools_changed', 'ttl_expired_5m'])
  expect(missText(r.requests[1]!)).toBe('tools changed, expired after 5 minutes')
  // A second miss whose causes the engine left as they were: they may be the first one's.
  r = noteRequest(r, { turnId: 't3', index: 0, usage: usage(0, 9_000) }, T0).record
  r = withCauses(r, 't3:0', ['tools_changed', 'ttl_expired_5m'])
  expect(r.requests[2]).toMatchObject({ isMiss: true, isCauseOld: true })
  expect(missText(r.requests[2]!)).toBe('no new cause reported')
  expect(causeWords('something_new_here')).toBe('something new here')
  expect(causesKey(undefined)).toBe('')
  // No causes at all: the request is left as it was, and the key is kept.
  const none = withCauses(r, 't3:0', [])
  expect(none.requests).toBe(r.requests)
  expect(none.causesKey).toBe('')
})

test('shares are of all input, and say 99% while anything was missed', () => {
  expect(shareOf({ read: 0, written: 0, fresh: 0 })).toBeUndefined()
  expect(shareOf({ read: 90, written: 5, fresh: 5 })).toBe(90)
  expect(percentText(99.7)).toBe('99%')
  expect(percentText(100)).toBe('100%')
  let r: CacheRecord = EMPTY
  r = noteRequest(r, { turnId: 'a', index: 0, usage: usage(0, 10_000, 0) }, T0).record
  for (const t of ['b', 'c', 'd', 'e', 'f']) r = noteRequest(r, { turnId: t, index: 0, usage: usage(10_000, 0, 0) }, T0).record
  expect(recentShare(r.requests)).toEqual({ share: 100, turns: 5 })
  expect(Math.round((recentShare(r.requests, 6).share ?? 0) * 100) / 100).toBe(83.33)
})

// ── the countdown ──

const PC = (left: number, over: Partial<PromptCache> = {}): PromptCache => ({ isWarm: true, expiresAt: T0 + left, ttl: '5m', recacheTokens: 84_000, ...over })

test('the countdown: nothing cached, warm with time left, ending, expired', () => {
  expect(countdownOf(undefined, T0)).toEqual({ state: 'cold' })
  expect(countdownOf({ isWarm: false, ttl: '5m' }, T0)).toEqual({ state: 'cold' })
  expect(countdownOf(PC(150_000), T0)).toEqual({ state: 'warm', leftMs: 150_000, fraction: 0.5, isEnding: false })
  expect(countdownOf(PC(48_000), T0)).toMatchObject({ state: 'warm', isEnding: true })
  expect(countdownOf(PC(-30_000), T0)).toEqual({ state: 'expired', sinceMs: 30_000, isAtKnown: true })
  // Not warm with time still left: the last request cached nothing, and when it went is unknown.
  expect(countdownOf(PC(60_000, { isWarm: false }), T0)).toEqual({ state: 'expired', sinceMs: 0, isAtKnown: false })
  expect(countdownOf(PC(400_000, { ttl: '1h' }), T0)).toMatchObject({ state: 'warm', isEnding: false })
  expect(countdownOf(PC(290_000, { ttl: '1h' }), T0)).toMatchObject({ state: 'warm', isEnding: true })
})

test('a countdown reads as a clock, rounded up', () => {
  expect(clockText(48_000)).toBe('0:48')
  expect(clockText(47_200)).toBe('0:48')
  expect(clockText(299_001)).toBe('5:00')
  expect(clockText(0)).toBe('0:00')
  expect(clockText(-5)).toBe('0:00')
  expect(clockText(3_600_000)).toBe('1:00:00')
})

test("the band's segment: the last minute of five, then expired for one more lifetime", () => {
  expect(segmentOf(undefined, T0, 20_000)).toBeUndefined()
  expect(segmentOf(PC(120_000), T0, 20_000)).toBeUndefined()
  expect(segmentOf(PC(48_000), T0, 20_000)).toEqual({ text: 'cache expires in 0:48', color: 'warning', isCounting: true })
  expect(segmentOf(PC(-30_000), T0, 20_000)).toEqual({ text: 'cache expired · 84k to cache again', color: 'warning', isCounting: false })
  expect(segmentOf(PC(-120_000), T0, 20_000)).toMatchObject({ color: 'inactive' })
  expect(segmentOf(PC(-300_000), T0, 20_000)).toBeUndefined()
  // A cache too small to be worth keeping says nothing; one of unknown size still does.
  expect(segmentOf(PC(48_000, { recacheTokens: 8_000 }), T0, 20_000)).toBeUndefined()
  expect(segmentOf(PC(-10_000, { recacheTokens: undefined }), T0, 20_000)?.text).toBe('cache expired')
})

test("an hour's cache counts down its last five minutes, and stays expired an hour", () => {
  const hour = (left: number) => PC(left, { ttl: '1h' })
  expect(segmentOf(hour(301_000), T0, 0)).toBeUndefined()
  expect(segmentOf(hour(299_000), T0, 0)?.text).toBe('cache expires in 4:59')
  expect(segmentOf(hour(-200_000), T0, 0)?.color).toBe('warning')
  expect(segmentOf(hour(-400_000), T0, 0)?.color).toBe('inactive')
  expect(segmentOf(hour(-3_600_000), T0, 0)).toBeUndefined()
})

test("the segment's timer: once at each edge, every second only while it counts", () => {
  expect(nextChange(undefined, T0, 0)).toEqual({ isTicking: false })
  expect(nextChange(PC(200_000), T0, 0)).toEqual({ isTicking: false, inMs: 140_000 })
  expect(nextChange(PC(40_000), T0, 0)).toEqual({ isTicking: true, inMs: 40_000 })
  expect(nextChange(PC(-10_000), T0, 0)).toEqual({ isTicking: false, inMs: 50_000 })
  expect(nextChange(PC(-100_000), T0, 0)).toEqual({ isTicking: false, inMs: 200_000 })
  expect(nextChange(PC(-400_000), T0, 0)).toEqual({ isTicking: false })
  expect(nextChange(PC(40_000, { recacheTokens: 10 }), T0, 20_000)).toEqual({ isTicking: false })
})

// ── drawing helpers ──

test('stacked bars share one scale and never run past their width', () => {
  expect(stack(20, 100, [50, 25, 25])).toEqual([10, 5, 5])
  expect(stack(20, 200, [50, 25, 25])).toEqual([5, 3, 2])
  expect(stack(10, 3, [1, 1, 1])).toEqual([3, 4, 3])
  expect(stack(10, 1_000_000, [3, 999_990, 7])).toEqual([0, 10, 0])
  expect(stack(0, 10, [1, 2])).toEqual([0, 0])
  expect(stack(8, 0, [1, 2])).toEqual([0, 0])
  for (const parts of [[1, 2, 3], [9, 0, 1], [33, 33, 34]]) expect(stack(7, 100, parts).reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(7)
})

test('numbers, windows, times and colors read plainly', () => {
  expect(thousands(85_214)).toBe('85,214')
  expect(thousands(999)).toBe('999')
  expect(windowName('five_hour')).toBe('5-hour')
  expect(windowName('seven_day')).toBe('7-day')
  expect(windowName('some_new_window')).toBe('some new window')
  // Its escape character is gone, or the whole sequence once the Band's plain() is merged: then no name is left.
  expect(windowName('\x1b[2J')).toMatch(/^(\[2J|limit)$/)
  expect(usageColor(20)).toBe('claude')
  expect(usageColor(50)).toBe('warning')
  expect(usageColor(80)).toBe('error')
  const later = new Date(T0 + 2 * 3_600_000)
  const sameDay = later.getDate() === new Date(T0).getDate()
  expect(resetText(later.toISOString(), T0)).toBe(sameDay ? hm(later.getTime()) : expect.stringMatching(/^\w{3} \d\d:\d\d$/))
  expect(resetText(new Date(T0 + 3 * 86_400_000).toISOString(), T0)).toMatch(/^(Sun|Mon|Tue|Wed|Thu|Fri|Sat) \d\d:\d\d$/)
  expect(resetText('not a date', T0)).toBe('')
  expect(resetText(undefined, T0)).toBe('')
  // A past moment is a clock time, never an age that goes stale.
  expect(timeText(T0, T0 + 60_000)).toBe(hm(T0))
  expect(timeText(T0, T0 + 3 * 86_400_000)).toMatch(/^(Sun|Mon|Tue|Wed|Thu|Fri|Sat) \d\d:\d\d$/)
})

test('a segment is a node keyed segment-…; the engine node is not', () => {
  expect(isSegment({ type: 'Box', props: { key: 'segment-services' } })).toBe(true)
  expect(isSegment({ type: 'engine', props: {} })).toBe(false)
  expect(isSegment(null)).toBe(false)
  expect(isSegment('text')).toBe(false)
})

// ── mounted ──

type Stage = {
  pc?: PromptCache | null
  panes?: () => boolean
  usageCalls?: { n: number }
  below?: 'segment'
  breakdown?: boolean
  limits?: { kind: string; percentUsed: number; resetsAt?: string }[]
  // How the session's usage answers: after a wait, with no cost, or not at all.
  usageDelay?: number
  hasCost?: boolean
  isUsageDown?: () => boolean
  // What a usage read that is refused says.
  downWhy?: string
  // A step that fails beneath after its first chunk.
  isStepDown?: () => boolean
  // The mod's own writes refused, as a full disk would.
  isWriteDown?: () => boolean
}

// Hooks that stand for the engine: steps answer with the usage given, the
// session's usage with the cache given (read anew at each call, so a test can
// change it), and the tab is shown unless told.
function engine(on: On, s: Stage = {}) {
  const clock = mock.clock(on, { now: T0 })
  let next: StepUsage | null = null
  const calls = s.usageCalls ?? { n: 0 }
  const limits = () => s.limits ?? [{ kind: 'five_hour', percentUsed: 62, resetsAt: new Date(T0 + 3_600_000).toISOString() }]
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('command.register', ($, e) => ({ value: { command: e.name } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.close', () => ({ value: undefined }) as never)
  on('ui.panes', () => ({ value: (s.panes ?? (() => true))() ? [sidebar()] : [] }))
  turnedTo(on, 'cache')
  on('ui.render', ($, ev) => {
    if (s.below !== 'segment') return { type: 'Text', props: {}, children: ['engine'] }
    const { Box, Text } = $.ui.resolve(ev)
    return (
      <Box key="segment-other">
        <Text>inner</Text>
      </Box>
    )
  })
  on('session.measure', ($, e) => ({ changed: e.changed }) as never)
  on('turn.start', ($, e) => ({ turnId: e.turnId }))
  on('turn.complete', ($, e) => ({ text: e.answer }) as never)
  on('session.end', ($, e) => ({ sessionId: e.sessionId }))
  on('session.usage', async ($, e) => {
    calls.n += 1
    if (s.usageDelay) await clock.sleep(s.usageDelay)
    if (s.isUsageDown?.()) return { deny: s.downWhy ?? 'no session is bound' } as never
    const pc = s.pc === null ? undefined : (s.pc ?? undefined)
    const breakdown = s.breakdown === false ? undefined : { isAutoCompactEnabled: true, autoCompactThreshold: 160_000 }
    return {
      value: {
        startedAt: T0,
        context: { tokens: 142_000, window: 200_000, percent: 71, breakdown: e.breakdown ? breakdown : undefined },
        rateLimits: limits(),
        cost: s.hasCost === false ? undefined : { usd: 3.214 },
        promptCache: pc,
      },
    } as never
  })
  on('state.set', { plugin: 'cockpit' }, (($: unknown, e: unknown, next: (e: unknown) => unknown) => (s.isWriteDown?.() ? { deny: 'disk full' } : next(e))) as never)
  on('turn.step', async function* (_, e) {
    yield { kind: 'text', index: 0, text: 'he' } as never
    if (s.isStepDown?.()) throw new Error('overloaded')
    yield { kind: 'text', index: 0, text: 'llo' } as never
    return { turnId: e.turnId, index: e.index, answer: 'hello', toolUses: [], stopReason: 'end_turn', usage: next } as never
  })
  return {
    clock,
    calls,
    step: async ($: Engine, turnId: string, index: number, u: StepUsage | null, agentId?: string) => {
      next = u
      const stream = $.turn.step({ turnId, index, model: 'opus', messageCount: 3, ...(agentId ? { agentId } : {}) })
      const chunks: unknown[] = []
      let r = await stream.next()
      while (!r.done) {
        chunks.push(r.value)
        r = await stream.next()
      }
      await clock.settle()
      return { chunks, result: r.value }
    },
    measure: async ($: Engine, pc: PromptCache | undefined) => {
      await $.session.measure({ context: { tokens: 142_000, window: 200_000, percent: 71 }, rateLimits: limits(), cost: { usd: 3.214 }, promptCache: pc, changed: ['promptCache'] } as never)
      await clock.settle()
    },
    turn: async ($: Engine, turnId: string, phase: 'start' | 'complete') => {
      if (phase === 'start') await $.turn.start({ turnId, text: 'go' } as never)
      else await $.turn.complete({ turnId, reason: 'answer', answer: 'ok' } as never)
      await clock.settle()
    },
  }
}

const start = async ($: Engine, clock: ReturnType<typeof mock.clock>) => {
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work/repo' })
  await clock.settle()
}

const texts = async (ui: { findAll: (q: { type: string }) => Promise<{ text: string }[]> }) => (await ui.findAll({ type: 'Text' })).map(t => t.text)
const requestRows = async (ui: { findAll: (q: { type: string }) => Promise<{ key?: string }[]> }) => (await ui.findAll({ type: 'Button' })).filter(b => b.key?.startsWith('req-'))

test('every chunk of a step passes as it came, and its result is returned unchanged', async ($, on) => {
  const e = engine(on)
  await start($, e.clock)
  const { chunks, result } = await e.step($, 't1', 0, usage(0, 31_000))
  expect(chunks).toEqual([{ kind: 'text', index: 0, text: 'he' }, { kind: 'text', index: 0, text: 'llo' }])
  expect(result).toEqual({ turnId: 't1', index: 0, answer: 'hello', toolUses: [], stopReason: 'end_turn', usage: usage(0, 31_000) })
})

test('an error from beneath reaches the caller, and the request is kept as one that failed', async ($, on) => {
  const clock = mock.clock(on, { now: T0 })
  on('ui.panes', () => ({ value: [] }))
  on('turn.step', async function* () {
    yield { kind: 'text', index: 0, text: 'he' } as never
    throw new Error('overloaded')
  })
  const stream = $.turn.step({ turnId: 't1', index: 0, model: 'opus', messageCount: 1 })
  const seen: unknown[] = []
  let error: unknown
  try {
    for await (const c of stream) seen.push(c)
  } catch (err) {
    error = err
  }
  expect(error).toBeDefined()
  expect(seen).toEqual([{ kind: 'text', index: 0, text: 'he' }])
  await clock.settle()
  const ui = await $.ui.mount({ ...tab('cockpit-cache'), surface: 'terminal' })
  // A request was made and reported nothing: that is not nothing heard.
  expect(await ui.find({ type: 'Text', text: /^no request reported yet$/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: 'no usage reported yet: 1 request reported none' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^✕ failed before it answered$/ })).toMatchObject({ props: { color: 'error' } })
  await ui.unmount()
})

test('a caller that leaves early ends the stream cleanly, and the request is kept as one that was stopped', async ($, on) => {
  const e = engine(on)
  await start($, e.clock)
  const stream = $.turn.step({ turnId: 't1', index: 0, model: 'opus', messageCount: 1 })
  const first = await stream.next()
  expect(first.value).toEqual({ kind: 'text', index: 0, text: 'he' })
  const left = await stream.return(undefined as never)
  expect(left.done).toBe(true)
  await e.clock.settle()
  const ui = await $.ui.mount({ ...tab('cockpit-cache'), surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /^no request reported yet$/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: 'no usage reported yet: 1 request reported none' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^○ stopped before it answered$/ })).toMatchObject({ props: { color: 'inactive' } })
  await ui.unmount()
})

test('a step whose result says no response arrived (Esc before a message, a request that failed) is never said to have answered', async ($, on) => {
  const clock = mock.clock(on, { now: T0 })
  on('ui.panes', () => ({ value: [] }))
  // The reference: `stopReason` and `usage` are null "when no response arrived (the request failed or was interrupted before a message …)".
  let stop: string | null = null
  on('turn.step', async function* (_, e) {
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: stop, usage: null } as never
  })
  for (const [index, reason] of [[0, null], [1, 'end_turn']] as const) {
    stop = reason
    for await (const _ of $.turn.step({ turnId: 't1', index, model: 'opus', messageCount: 1 })) {
      // No chunks.
    }
  }
  await clock.settle()
  const ui = await $.ui.mount({ ...tab('cockpit-cache'), surface: 'terminal' })
  const shown = await texts(ui)
  // The first never answered; the second answered, and its response carried no usage.
  expect(shown.filter(t => /^○ .*answered/.test(t))).toEqual(['○ stopped before it answered', '○ answered with no usage'])
  await ui.unmount()
})

for (const surface of SURFACES) {
  test(`before the first request, every part says nothing was reported (${surface})`, async ($, on) => {
    const e = engine(on, { pc: null, usageDelay: 1_000 })
    const ui = await $.ui.mount({ ...tab('cockpit-cache'), surface })
    const shown = await texts(ui)
    expect(shown).toContain('○ nothing cached yet')
    expect(shown).toContain('no request reported yet')
    expect(shown.some(t => /^Nothing reported yet/.test(t))).toBe(true)
    // Not read yet: the tab reads it as it is shown.
    expect(shown).toContain('no usage reported yet')
    await e.clock.advance(1_000)
    const after = await texts(ui)
    expect(after).not.toContain('no usage reported yet')
    expect(after).toContain(`Usage · as of ${hm(T0 + 1_000)}`)
    expect(after).toContain('no request reported yet')
    await ui.unmount()
  })

  test(`requests are charted by turn, newest last, a miss marked and its cause said (${surface})`, async ($, on) => {
    const stage: Stage = { pc: PC(192_000) }
    const e = engine(on, stage)
    await start($, e.clock)
    await e.step($, 't1', 0, usage(0, 31_000))
    await e.step($, 't1', 1, usage(30_800, 1_900))
    await e.clock.advance(40_000)
    // The engine examines the miss: its causes change as the request answers.
    stage.pc = PC(232_000, { lastMissCauses: ['tools_changed'] })
    await e.step($, 't2', 0, usage(1_000, 38_500))
    await e.measure($, PC(232_000, { lastMissCauses: ['tools_changed'] }))
    const ui = await $.ui.mount({ ...tab('cockpit-cache', { columns: 70 }), surface })
    const shown = await texts(ui)
    expect(shown).toContain('✓ warm · 3:12 left')
    expect(shown).toContain('84k tokens to cache again if it runs out')
    expect(shown).toContain(`Turn 1 · 2 requests · ${hm(T0)}`)
    expect(shown).toContain(`Turn 2 · ${hm(T0 + 40_000)}`)
    expect(await ui.find({ type: 'Text', text: /^ ✕ miss$/ })).toMatchObject({ props: { color: 'error' } })
    expect(await ui.find({ type: 'Text', text: /^: tools changed$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^ ○ first$/ })).toBeDefined()
    // The legend says what each glyph means, each in its color.
    expect(await ui.find({ type: 'Text', text: /^█$/ })).toMatchObject({ props: { color: 'success' } })
    expect(await ui.find({ type: 'Text', text: /^▓$/ })).toMatchObject({ props: { color: 'warning' } })
    // The countdown's bar says its scale.
    expect(shown.some(t => /━+─* of 5m$/.test(t))).toBe(true)

    // Every bar has the same cells, so all are on one scale.
    const rows = (await ui.findAll({ type: 'Button' })).filter(b => b.key?.startsWith('req-'))
    expect(new Set(rows.map(b => b.text.replace(/ (○ first|✕ miss.*)$/, '').length)).size).toBe(1)
    // 30 cells at 70 columns; each bar is its total over the largest's.
    expect(rows.map(b => (b.text.match(/[█▓░]/g) ?? []).length)).toEqual([24, 25, 30])
    // A press opens a request's numbers; a second closes them.
    await ui.press({ key: 'req-t2:0' })
    expect(await ui.find({ type: 'Text', text: 'read 1,000 · written 38,500' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: '✕ miss: tools changed' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: 'claude-opus-4-5' })).toBeDefined()
    await ui.press({ key: 'req-t2:0' })
    expect(await ui.find({ type: 'Text', text: 'read 1,000 · written 38,500' })).toBeUndefined()
    await ui.unmount()
  })

  test(`usage: each window with its reset, the context with where compaction starts, the cost as an estimate (${surface})`, async ($, on) => {
    const e = engine(on, { pc: PC(192_000) })
    await start($, e.clock)
    await e.measure($, PC(192_000))
    const ui = await $.ui.mount({ ...tab('cockpit-cache', { columns: 60 }), surface })
    await e.clock.settle()
    const shown = await texts(ui)
    expect(shown.some(t => /^5-hour\s+62% ━+─+ → \d\d:\d\d$/.test(t))).toBe(true)
    expect(shown.some(t => /^context\s+71% of 200k$/.test(t))).toBe(true)
    expect(shown.some(t => /^\s+compacts at 160k$/.test(t))).toBe(true)
    expect(shown.some(t => t.includes('┊'))).toBe(true)
    expect(shown).toContain('cost    $3.21 (estimate)')
    await ui.unmount()
  })

  test(`subagents' requests are left out and counted (${surface})`, async ($, on) => {
    const e = engine(on, { pc: PC(192_000) })
    await start($, e.clock)
    await e.step($, 't1', 0, usage(0, 31_000))
    await e.step($, 'a-t1', 0, usage(0, 12_000), 'agent-1')
    const ui = await $.ui.mount({ ...tab('cockpit-cache'), surface })
    const shown = await texts(ui)
    expect(shown).toContain('1 subagent request left out: each subagent keeps a cache of its own.')
    expect(await requestRows(ui)).toHaveLength(1)
    await ui.unmount()
  })

  test(`its tables are drawn on the monospaced cell, the countdown in digits of one width (${surface})`, async ($, on) => {
    const e = engine(on, { pc: PC(192_000) })
    await start($, e.clock)
    await e.step($, 't1', 0, usage(0, 31_000))
    const ui = await $.ui.mount({ ...tab('cockpit-cache'), surface })
    const tree = JSON.stringify(await ui.drawn())
    expect(tree).toContain('"mono":true')
    expect(await ui.find({ type: 'Text', text: /^✓ warm · \d:\d\d left$/ })).toMatchObject({ props: { tabular: true } })
    await ui.unmount()
  })
}

test('a false miss is not drawn with the causes of an earlier, real one', async ($, on) => {
  const stage: Stage = { pc: PC(192_000) }
  const e = engine(on, stage)
  await start($, e.clock)
  await e.step($, 't1', 0, usage(0, 20_000))
  stage.pc = PC(192_000, { lastMissCauses: ['tools_changed'] })
  await e.step($, 't2', 0, usage(500, 21_000))
  await e.step($, 't3', 0, usage(21_500, 400))
  // Reads all 21.9k it had cached, and writes a big file's worth.
  await e.step($, 't3', 1, usage(21_900, 30_000))
  const ui = await $.ui.mount({ ...tab('cockpit-cache', { columns: 80 }), surface: 'terminal' })
  expect((await ui.findAll({ type: 'Text', text: /^ ✕ miss$/ })).length).toBe(1)
  await ui.press({ key: 'req-t3:1' })
  expect(await ui.find({ type: 'Text', text: /miss/ })).toMatchObject({ text: ' ✕ miss' })
  await ui.press({ key: 'req-t2:0' })
  expect(await ui.find({ type: 'Text', text: '✕ miss: tools changed' })).toBeDefined()
  await ui.unmount()
})

test('a first request heard that read from the cache says so, not that it wrote from nothing', async ($, on) => {
  const e = engine(on, { pc: PC(192_000) })
  await start($, e.clock)
  await e.step($, 't1', 0, usage(80_000, 500))
  const ui = await $.ui.mount({ ...tab('cockpit-cache'), surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /^ ○ first$/ })).toBeDefined()
  await ui.press({ key: 'req-t1:0' })
  expect(await ui.find({ type: 'Text', text: 'the first request heard: it read a cache made before the cockpit was listening' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /written from nothing/ })).toBeUndefined()
  await ui.unmount()
})

test("a second miss under the engine's unchanged causes says no new cause, and what they were", async ($, on) => {
  const stage: Stage = { pc: PC(192_000) }
  const e = engine(on, stage)
  await start($, e.clock)
  await e.step($, 't1', 0, usage(0, 30_000))
  stage.pc = PC(192_000, { lastMissCauses: ['ttl_expired_5m'] })
  await e.step($, 't2', 0, usage(0, 30_000))
  await e.step($, 't3', 0, usage(0, 30_000))
  const ui = await $.ui.mount({ ...tab('cockpit-cache', { columns: 80 }), surface: 'terminal' })
  await ui.press({ key: 'req-t3:0' })
  expect(await ui.find({ type: 'Text', text: '✕ miss: no new cause reported' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: "The engine's last causes, unchanged since an earlier miss: expired after 5 minutes" })).toBeDefined()
  await ui.unmount()
})

test('past two dozen requests the chart shows the newest turns, and says how many earlier', async ($, on) => {
  const e = engine(on, { pc: PC(192_000) })
  await start($, e.clock)
  for (let i = 0; i < 30; i++) await e.step($, `t${Math.floor(i / 2)}`, i % 2, usage(20_000 + i, 300))
  const ui = await $.ui.mount({ ...tab('cockpit-cache'), surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: '… 6 earlier' })).toBeDefined()
  expect(await requestRows(ui)).toHaveLength(24)
  await ui.press({ key: 'show-all' })
  expect(await requestRows(ui)).toHaveLength(30)
  await ui.press({ key: 'show-fewer' })
  expect(await requestRows(ui)).toHaveLength(24)
  await ui.unmount()
})

test('one long turn is cut too: its newest two dozen, of how many it had', async ($, on) => {
  const e = engine(on, { pc: PC(192_000) })
  await start($, e.clock)
  await e.step($, 't0', 0, usage(0, 20_000))
  for (let i = 0; i < 40; i++) await e.step($, 't1', i, usage(20_000 + i * 100, 100))
  const ui = await $.ui.mount({ ...tab('cockpit-cache', { columns: 48 }), surface: 'terminal' })
  expect(await requestRows(ui)).toHaveLength(24)
  expect(await ui.find({ type: 'Text', text: '… 17 earlier' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: new RegExp(`^Turn 2 · newest 24 of 40 requests · ${hm(T0)}$`) })).toBeDefined()
  await ui.unmount()
})

test('once the record is full, the chart counts every request heard, and says which are no longer kept', async ($, on) => {
  const e = engine(on, { pc: PC(192_000) })
  await start($, e.clock)
  // The first reported no usage: it is one of those no longer kept, and was never in the share.
  for (let i = 0; i < 70; i++) await e.step($, `t${Math.floor(i / 7)}`, i % 7, i === 0 ? null : usage(20_000 + i * 900, 300))
  const ui = await $.ui.mount({ ...tab('cockpit-cache', { columns: 48 }), surface: 'terminal' })
  // 70 heard, 24 drawn: 46 came before them, not 36.
  expect(await ui.find({ type: 'Text', text: '… 46 earlier' })).toBeDefined()
  await ui.press({ key: 'show-all' })
  expect(await requestRows(ui)).toHaveLength(CAP)
  expect(await ui.find({ type: 'Text', text: '… 10 earlier, counted above but no longer kept' })).toBeDefined()
  // The oldest turn kept lost its first requests to the cap: it says how many it had.
  expect(await ui.find({ type: 'Text', text: /^Turn 2 · newest 4 of 7 requests/ })).toBeDefined()
  await ui.unmount()
})

test('the share over the last few turns is drawn once there are more turns than that', async ($, on) => {
  const e = engine(on, { pc: PC(192_000) })
  await start($, e.clock)
  await e.step($, 'a', 0, usage(0, 10_000, 0))
  for (const t of ['b', 'c', 'd', 'e', 'f']) await e.step($, t, 0, usage(10_000, 0, 0))
  const ui = await $.ui.mount({ ...tab('cockpit-cache'), surface: 'terminal' })
  expect((await texts(ui)).some(t => /^last 5 turns\s+100%$/.test(t))).toBe(true)
  await ui.unmount()
})

test('the countdown ticks once a second while the tab is shown, and stops when it is hidden', async ($, on) => {
  let isShown = true
  const e = engine(on, { pc: PC(192_000), panes: () => isShown })
  await start($, e.clock)
  await e.measure($, PC(192_000))
  const ui = await $.ui.mount({ ...tab('cockpit-cache'), surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: '✓ warm · 3:12 left' })).toBeDefined()
  await e.clock.advance(1100)
  expect(await ui.find({ type: 'Text', text: '✓ warm · 3:11 left' })).toBeDefined()
  isShown = false
  await e.clock.advance(3000)
  // Hidden: no tick, so nothing is drawn again.
  expect(await ui.find({ type: 'Text', text: /^✓ warm · 3:1\d left$/ })).toBeDefined()
  await ui.unmount()
})

test('at expiry the cache is read again, since no event marks it', async ($, on) => {
  const calls = { n: 0 }
  const stage: Stage = { pc: PC(30_000), usageCalls: calls }
  const e = engine(on, stage)
  await start($, e.clock)
  await e.measure($, PC(30_000))
  const before = calls.n
  stage.pc = PC(0, { isWarm: false })
  await e.clock.advance(31_000)
  expect(calls.n).toBeGreaterThan(before)
  const ui = await $.ui.mount({ ...tab('cockpit-cache'), surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: `○ expired at ${hm(T0)}` })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '84k tokens to cache again on the next request' })).toBeDefined()
  await ui.unmount()
})

test("with the band's segment off, the shown tab reads the cache again at expiry itself, and says when it went", { options: { band: false, cacheBand: false } }, async ($, on) => {
  const calls = { n: 0 }
  const stage: Stage = { pc: PC(30_000), usageCalls: calls }
  const e = engine(on, stage)
  await start($, e.clock)
  await e.measure($, PC(30_000))
  const ui = await $.ui.mount({ ...tab('cockpit-cache'), surface: 'terminal' })
  // Come into view, it reads once.
  await e.clock.settle()
  const before = calls.n
  stage.pc = PC(30_000, { isWarm: false })
  await e.clock.advance(31_000)
  expect(calls.n).toBe(before + 1)
  // A time, so it stays true however long nothing draws it again.
  await e.clock.advance(180_000)
  expect(await ui.find({ type: 'Text', text: `○ expired at ${hm(T0 + 30_000)}` })).toBeDefined()
  expect(calls.n).toBe(before + 1)
  await ui.unmount()
})

for (const cacheBand of [true, false]) {
  test(`an expiry whose read fails is tried once, not at every drawing (band segment ${cacheBand ? 'on' : 'off'})`, { options: { band: false, cacheBand } }, async ($, on) => {
    let isDown = false
    const calls = { n: 0 }
    const stage: Stage = { pc: PC(30_000), usageCalls: calls, isUsageDown: () => isDown }
    const e = engine(on, stage)
    await start($, e.clock)
    await e.measure($, PC(30_000))
    const ui = await $.ui.mount({ ...tab('cockpit-cache'), surface: 'terminal' })
    await e.clock.settle()
    isDown = true
    const before = calls.n
    await e.clock.advance(31_000)
    await e.clock.settle()
    // One try at the expiry; its failure is drawn, and that drawing reads nothing.
    expect(calls.n).toBe(before + 1)
    expect((await texts(ui)).some(t => t.startsWith("✕ couldn't read the usage"))).toBe(true)
    await e.clock.advance(5_000)
    await e.clock.advance(600_000)
    expect(calls.n).toBe(before + 1)
    // Refresh tries again, and once it works the expiry is known.
    isDown = false
    stage.pc = PC(30_000, { isWarm: false })
    await ui.press({ key: 'refresh' })
    await e.clock.settle()
    expect((await texts(ui)).some(t => t.startsWith('✕ couldn'))).toBe(false)
    await ui.unmount()
  })
}

test("where compaction starts, when it can't be read, is tried once for each measure and not at every tick", async ($, on) => {
  const calls = { n: 0 }
  const e = engine(on, { pc: PC(192_000), usageCalls: calls, isUsageDown: () => true })
  await start($, e.clock)
  await e.measure($, PC(192_000))
  const ui = await $.ui.mount({ ...tab('cockpit-cache'), surface: 'terminal' })
  await e.clock.settle()
  const before = calls.n
  // Ten seconds of countdown: ten drawings, and no read among them.
  await e.clock.advance(10_000)
  expect(calls.n).toBe(before)
  await ui.unmount()
})

test("usage that can't be read says so, after a read that worked too, with what was measured before and its time", async ($, on) => {
  let isDown = true
  // No cache reported, so nothing counts down: the two minutes below pass without a drawing.
  const e = engine(on, { pc: null, isUsageDown: () => isDown })
  await start($, e.clock)
  const ui = await $.ui.mount({ ...tab('cockpit-cache'), surface: 'terminal' })
  await e.clock.settle()
  const first = await texts(ui)
  expect(first).toContain(`✕ couldn't read the usage at ${hm(T0)}: no session is bound`)
  expect(first).not.toContain('no usage reported yet')
  isDown = false
  await ui.press({ key: 'refresh' })
  const read = await texts(ui)
  expect(read.some(t => t.startsWith('✕ couldn'))).toBe(false)
  expect(read).toContain(`Usage · as of ${hm(T0)}`)
  // A failure after a success shows, and the old measure stays with its time.
  await e.clock.advance(120_000)
  isDown = true
  await ui.press({ key: 'refresh' })
  const shown = await texts(ui)
  expect(shown).toContain(`✕ couldn't read the usage at ${hm(T0 + 120_000)}: no session is bound`)
  expect(shown).toContain(`Usage · as of ${hm(T0)}`)
  expect(shown.some(t => /^5-hour/.test(t))).toBe(true)
  await ui.unmount()
})

test('why a read of the usage failed is covered and cleaned before it is drawn', async ($, on) => {
  const key = 'ghp' + '_' + 'x'.repeat(36)
  const e = engine(on, { pc: null, isUsageDown: () => true, downWhy: `refused for ${key} at \u001b[31mnoon\u001b[0m` })
  await start($, e.clock)
  const ui = await $.ui.mount({ ...tab('cockpit-cache'), surface: 'terminal' })
  await e.clock.settle()
  const line = (await texts(ui)).find(t => t.startsWith("✕ couldn't read the usage"))
  expect(line).toContain('refused for')
  expect(line).not.toContain('x'.repeat(8))
  expect(line).not.toContain('\u001b')
  await ui.unmount()
})

// The command reads nothing itself: the drawing does, once the tab is in view.
for (const how of ['opened before it is placed', 'closed and opened again'] as const) {
  test(`${how}, the tab's next drawing reads the usage and where compaction starts`, async ($, on) => {
    const calls = { n: 0 }
    let isShown = true
    const e = engine(on, { pc: PC(192_000), usageCalls: calls, panes: () => isShown })
    await start($, e.clock)
    let ui = await $.ui.mount({ ...tab('cockpit-cache'), surface: 'terminal' })
    await e.clock.settle()
    await ui.unmount()
    // Drawn again with nothing opened: nothing more is read.
    const before = calls.n
    ui = await $.ui.mount({ ...tab('cockpit-cache'), surface: 'terminal' })
    await e.clock.settle()
    await ui.unmount()
    expect(calls.n).toBe(before)
    const run = () => $.command.run({ command: 'cockpit-cache', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 120 } })
    if (how === 'closed and opened again') await run()
    isShown = false
    await run()
    await e.clock.settle()
    expect(calls.n).toBe(before)
    isShown = true
    ui = await $.ui.mount({ ...tab('cockpit-cache'), surface: 'terminal' })
    await e.clock.settle()
    expect(calls.n).toBe(before + 2)
    await ui.unmount()
  })
}

test('refresh reads the usage again; the command opens the sidebar at the tab, and hides it', async ($, on) => {
  let isShown = false
  const calls = { n: 0 }
  const e = engine(on, { pc: PC(192_000), panes: () => isShown, usageCalls: calls })
  await start($, e.clock)
  const opened = await $.command.run({ command: 'cockpit-cache', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 120 } })
  expect(opened.text).toBe('Cache tab open')
  isShown = true
  const closed = await $.command.run({ command: 'cockpit-cache', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 120 } })
  expect(closed.text).toBe('sidebar hidden; /cockpit shows it again')
  const ui = await $.ui.mount({ ...tab('cockpit-cache'), surface: 'desktop' })
  const before = calls.n
  await ui.press({ key: 'refresh' })
  expect(calls.n).toBeGreaterThanOrEqual(before + 2)
  await ui.unmount()
})

for (const reason of ['clear', 'resume'] as const) {
  test(`a ${reason} starts the record over, and drops the old conversation's cache and open row`, async ($, on) => {
    const e = engine(on, { pc: PC(192_000) })
    await start($, e.clock)
    await e.step($, 't1', 0, usage(0, 31_000))
    await e.measure($, PC(192_000))
    let ui = await $.ui.mount({ ...tab('cockpit-cache'), surface: 'terminal' })
    await e.clock.settle()
    await ui.press({ key: 'req-t1:0' })
    await ui.unmount()
    await $.session.end({ reason, sessionId: 's1', resume: {} } as never)
    await e.clock.settle()
    ui = await $.ui.mount({ ...tab('cockpit-cache'), surface: 'terminal' })
    const shown = await texts(ui)
    expect(shown).toContain('no request reported yet')
    expect(shown).toContain('○ nothing cached yet')
    expect(shown.some(t => /^context\s+not measured yet · 200k window$/.test(t))).toBe(true)
    // A request of the new conversation is no longer the open one.
    await e.step($, 't1', 0, usage(0, 9_000))
    expect(await ui.find({ type: 'Text', text: /^read 0 · written/ })).toBeUndefined()
    await ui.unmount()
  })
}

test("auto-compaction that the engine gave no breakdown for is said to be not reported, not off", async ($, on) => {
  const e = engine(on, { pc: PC(192_000), breakdown: false })
  await start($, e.clock)
  await e.measure($, PC(192_000))
  const ui = await $.ui.mount({ ...tab('cockpit-cache'), surface: 'terminal' })
  await e.clock.settle()
  const shown = await texts(ui)
  expect(shown.some(t => /^\s+compaction point not reported$/.test(t))).toBe(true)
  expect(shown.some(t => t.includes('auto-compact is off'))).toBe(false)
  await ui.unmount()
})

test('rate-limit names of any length keep the table in line, with a space before the percentage', async ($, on) => {
  const resetsAt = new Date(T0 + 3_600_000).toISOString()
  const e = engine(on, { pc: PC(192_000), limits: [{ kind: 'five_hour', percentUsed: 50, resetsAt }, { kind: 'seven_day', percentUsed: 50, resetsAt: new Date(T0 + 4 * 86_400_000).toISOString() }, { kind: 'spend_limit', percentUsed: 104.5 }] })
  await start($, e.clock)
  await e.measure($, PC(192_000))
  for (const columns of [44, 60]) {
    const ui = await $.ui.mount({ ...tab('cockpit-cache', { columns }), surface: 'terminal' })
    const rows = (await texts(ui)).filter(t => /^(5-hour|7-day|spend limit) .*%/.test(t))
    expect(rows).toHaveLength(3)
    expect(rows.find(t => t.startsWith('spend limit'))).toMatch(/^spend limit 105% ━/)
    // Every percentage stands in one column, and every bar is one width.
    expect(new Set(rows.map(t => t.search(/\d+%/) + (t.match(/\d+%/)?.[0].length ?? 0))).size).toBe(1)
    expect(new Set(rows.map(t => (t.match(/[━─]+/)?.[0] ?? '').length)).size).toBe(1)
    await ui.unmount()
  }
})

test("a window's reset that has come is said to have come, drawn again then while the tab is shown", async ($, on) => {
  const resetsAt = new Date(T0 + 60_000).toISOString()
  const e = engine(on, { pc: null, limits: [{ kind: 'five_hour', percentUsed: 62, resetsAt }] })
  await start($, e.clock)
  const ui = await $.ui.mount({ ...tab('cockpit-cache', { columns: 60 }), surface: 'terminal' })
  await e.clock.settle()
  const row = async () => (await texts(ui)).find(t => t.startsWith('5-hour'))
  expect(await row()).toMatch(new RegExp(` → ${hm(T0 + 60_000)}$`))
  await e.clock.advance(61_000)
  expect(await row()).toMatch(new RegExp(` · reset at ${hm(T0 + 60_000)}$`))
  await ui.unmount()
})

test('with no cost reported, the usage says so', async ($, on) => {
  const e = engine(on, { pc: PC(192_000), hasCost: false })
  await start($, e.clock)
  await $.session.measure({ context: { tokens: 142_000, window: 200_000, percent: 71 }, rateLimits: [], promptCache: PC(192_000), changed: ['promptCache'] } as never)
  await e.clock.settle()
  const ui = await $.ui.mount({ ...tab('cockpit-cache'), surface: 'terminal' })
  expect((await texts(ui)).some(t => /^cost\s+not reported$/.test(t))).toBe(true)
  await ui.unmount()
})

// ── the band's segment ──
// The band itself is left out here, so the cache's segment is what is drawn.

const NO_BAND = { options: { band: false } }

for (const surface of SURFACES) {
  test(`the band counts down a cache's last minute, only while Claude is idle (${surface})`, NO_BAND, async ($, on) => {
    const e = engine(on, { pc: PC(100_000) })
    await start($, e.clock)
    await e.measure($, PC(100_000))
    const ui = await $.ui.mount({ ...BAND, surface })
    expect(await ui.find({ type: 'Text', text: 'engine' })).toBeDefined()
    await e.clock.advance(52_100)
    expect(await ui.find({ type: 'Text', text: 'cache expires in 0:48' })).toMatchObject({ props: { color: 'warning' } })
    await e.clock.advance(1_000)
    expect(await ui.find({ type: 'Text', text: 'cache expires in 0:47' })).toBeDefined()
    await ui.unmount()

    const working = await $.ui.mount({ ...BAND, props: { ...BAND.props, isWorking: true }, surface })
    expect(await working.find({ type: 'Text', text: /^cache/ })).toBeUndefined()
    await working.unmount()
    const survey = await $.ui.mount({ ...BAND, props: { ...BAND.props, hasSurvey: true }, surface })
    expect(await survey.find({ type: 'Text', text: /^cache/ })).toBeUndefined()
    await survey.unmount()
  })
}

test('in a real session the band is armed when a turn ends, from a measure taken while Claude worked', NO_BAND, async ($, on) => {
  // No cache at the start: nothing is cached before the first response.
  const stage: Stage = { pc: null }
  const e = engine(on, stage)
  await start($, e.clock)
  await e.turn($, 't1', 'start')
  stage.pc = PC(100_000)
  await e.step($, 't1', 0, usage(0, 84_000))
  await e.measure($, PC(100_000))
  await e.turn($, 't1', 'complete')
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /^cache/ })).toBeUndefined()
  await e.clock.advance(49_100)
  expect(await ui.find({ type: 'Text', text: 'cache expires in 0:51' })).toBeDefined()
  stage.pc = PC(100_000, { isWarm: false })
  await e.clock.advance(51_000)
  expect(await ui.find({ type: 'Text', text: 'cache expired · 84k to cache again' })).toBeDefined()
  await ui.unmount()
})

test('a measure arms the band, and one that moves the expiry moves its edges', NO_BAND, async ($, on) => {
  // Nothing cached at the start: only the measure can arm the band.
  const e = engine(on, { pc: null })
  await start($, e.clock)
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  await e.measure($, PC(100_000))
  expect(await ui.find({ type: 'Text', text: /^cache/ })).toBeUndefined()
  await e.clock.advance(52_100)
  expect(await ui.find({ type: 'Text', text: 'cache expires in 0:48' })).toBeDefined()
  // A request read the cache: it lives on, and the countdown goes until its new last minute.
  await e.measure($, PC(200_000))
  expect(await ui.find({ type: 'Text', text: /^cache/ })).toBeUndefined()
  await e.clock.advance(100_000)
  expect(await ui.find({ type: 'Text', text: 'cache expires in 0:48' })).toBeDefined()
  await ui.unmount()
})

// Motion off: its frame clock would tick through every minute the test skips.
test("nothing of the band's is armed while Claude works: no reading at an expiry inside a turn", { options: { band: false, effects: false } }, async ($, on) => {
  const calls = { n: 0 }
  const stage: Stage = { pc: PC(30_000), usageCalls: calls }
  const e = engine(on, stage)
  await start($, e.clock)
  // Armed while idle, counting down; a turn starts and stops it.
  await e.measure($, PC(30_000))
  await e.turn($, 't1', 'start')
  const before = calls.n
  await e.clock.advance(60_000)
  expect(calls.n).toBe(before)
  // A measure while working names a cache that runs out within the turn: still nothing.
  await e.measure($, PC(150_000))
  await e.clock.advance(120_000)
  expect(calls.n).toBe(before)
  // The turn ends: the band is armed, and reads the expiry that passed.
  await e.turn($, 't1', 'complete')
  expect(calls.n).toBeGreaterThan(before)
})

test('a session that starts with a cache near its end counts it down, with no turn and no measure', NO_BAND, async ($, on) => {
  const e = engine(on, { pc: PC(30_000) })
  await start($, e.clock)
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: 'cache expires in 0:30' })).toBeDefined()
  await e.clock.advance(1_100)
  expect(await ui.find({ type: 'Text', text: 'cache expires in 0:29' })).toBeDefined()
  await ui.unmount()
})

test("a turn that starts stops the band's timer: an expiry a moment later is not read", { options: { band: false, effects: false } }, async ($, on) => {
  const calls = { n: 0 }
  const e = engine(on, { pc: PC(500), usageCalls: calls })
  await start($, e.clock)
  // Armed to wake at the expiry, half a second on.
  await e.measure($, PC(500))
  await e.turn($, 't1', 'start')
  const before = calls.n
  await e.clock.advance(2_000)
  expect(calls.n).toBe(before)
})

test('after a /clear the band drops the old countdown, and keeps nothing counting', NO_BAND, async ($, on) => {
  const e = engine(on, { pc: PC(100_000) })
  await start($, e.clock)
  await e.step($, 't1', 0, usage(0, 84_000))
  await e.measure($, PC(100_000))
  await e.clock.advance(52_100)
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: 'cache expires in 0:48' })).toBeDefined()
  await $.session.end({ reason: 'clear', sessionId: 's1', resume: {} } as never)
  await e.clock.settle()
  expect(await ui.find({ type: 'Text', text: /^cache/ })).toBeUndefined()
  await e.clock.advance(70_000)
  expect(await ui.find({ type: 'Text', text: /^cache/ })).toBeUndefined()
  await ui.unmount()
})

test('once it runs out, the band says what it costs to cache again, then goes', NO_BAND, async ($, on) => {
  const e = engine(on, { pc: PC(-10_000, { isWarm: false }) })
  await start($, e.clock)
  await e.measure($, PC(-10_000, { isWarm: false }))
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: 'cache expired · 84k to cache again' })).toMatchObject({ props: { color: 'warning' } })
  await e.clock.advance(60_000)
  expect(await ui.find({ type: 'Text', text: 'cache expired · 84k to cache again' })).toMatchObject({ props: { color: 'inactive' } })
  await e.clock.advance(240_000)
  expect(await ui.find({ type: 'Text', text: /^cache/ })).toBeUndefined()
  await ui.unmount()
})

test('a segment from further in is kept inside the cache segment', NO_BAND, async ($, on) => {
  const e = engine(on, { pc: PC(40_000), below: 'segment' })
  await start($, e.clock)
  await e.measure($, PC(40_000))
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await ui.find({ key: 'segment-cache' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'inner' })).toBeDefined()
  await ui.unmount()
})

test('a small cache, or the setting off, keeps the band quiet', { options: { band: false, cacheWorthTokens: 100_000 } }, async ($, on) => {
  const e = engine(on, { pc: PC(40_000) })
  await start($, e.clock)
  await e.measure($, PC(40_000))
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /^cache/ })).toBeUndefined()
  await ui.unmount()
})

test('with the band segment turned off, it never shows', { options: { band: false, cacheBand: false } }, async ($, on) => {
  const e = engine(on, { pc: PC(40_000) })
  await start($, e.clock)
  await e.measure($, PC(40_000))
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /^cache/ })).toBeUndefined()
  await ui.unmount()
})

test('with the tab turned off, nothing of the cache registers', { options: { cacheTab: false, band: false } }, async ($, on) => {
  const e = engine(on, { pc: PC(40_000) })
  await start($, e.clock)
  await e.measure($, PC(40_000))
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: 'engine' })).toBeDefined()
  await ui.unmount()
  void emptyTotals
})

test('as a widget, the tab is a glance: the countdown and the share', async ($, on) => {
  const e = engine(on, { pc: PC(192_000) })
  await start($, e.clock)
  await e.step($, 't1', 0, usage(0, 30_000))
  await e.step($, 't1', 1, usage(30_000, 0, 0))
  await e.measure($, PC(192_000))
  const seat = tab('cockpit-cache', { columns: 30 })
  const ui = await $.ui.mount({ ...seat, props: { ...seat.props, placement: 'widget' }, surface: 'desktop' })
  expect(await texts(ui)).toEqual(['✓ warm · 3:12 left', '50% read from the cache'])
  await ui.unmount()
})

// ── requests that reported nothing, and a drawing that fails ──

// The engine's stand-in with a clock that can be refused: an event takes one hook, so this wraps the mock's.
function refusable(on: On, refusal: { why: string }): On {
  const raw = on as unknown as (...all: unknown[]) => unknown
  return ((event: string, ...rest: unknown[]) => {
    if (event !== 'clock.now') return raw(event, ...rest)
    const answer = rest[rest.length - 1] as (...all: unknown[]) => unknown
    return raw('clock.now', (...all: unknown[]) => (refusal.why ? { deny: refusal.why } : answer(...all)))
  }) as unknown as On
}

for (const surface of SURFACES) {
  test(`requests that stopped, failed or carried no usage each keep a line, and the share says how many it leaves out (${surface})`, async ($, on) => {
    const stage: Stage = { pc: PC(192_000) }
    let isDown = false
    stage.isStepDown = () => isDown
    const e = engine(on, stage)
    await start($, e.clock)
    await e.step($, 't1', 0, usage(0, 31_000))
    await e.step($, 't1', 1, null)
    isDown = true
    await e.step($, 't2', 0, usage(1, 1)).catch(() => undefined)
    await e.clock.settle()
    isDown = false
    const stream = $.turn.step({ turnId: 't2', index: 0, model: 'opus', messageCount: 1 })
    await stream.next()
    await stream.return(undefined as never)
    await e.clock.settle()
    await e.step($, 't2', 0, usage(31_000, 900))
    const ui = await $.ui.mount({ ...tab('cockpit-cache', { columns: 70 }), surface })
    const shown = await texts(ui)
    expect(shown).toContain('○ answered with no usage')
    expect(shown).toContain('✕ failed before it answered')
    expect(shown).toContain('○ stopped before it answered')
    expect(shown).toContain('3 more reported no usage: left out')
    // Two requests with figures: the share is theirs alone, 31,000 read of 62,906.
    expect(shown.some(t => /^49%$/.test(t))).toBe(true)
    expect(shown.some(t => / in 2 requests$/.test(t))).toBe(true)
    // Only a request with figures opens: the others are lines, with nothing behind them.
    expect((await requestRows(ui)).map(b => b.key)).toEqual(['req-t1:0', 'req-t2:0#3'])
    expect(await ui.find({ type: 'Text', text: /^ ✕ miss$/ })).toBeUndefined()
    await ui.unmount()
  })

  test(`a drawing that fails says so in the pane, the reason covered and on one line; a press that fails rejects nothing (${surface})`, async ($, on) => {
    const refusal = { why: '' }
    let isWriteDown = false
    const e = engine(refusable(on, refusal), { pc: PC(192_000), isWriteDown: () => isWriteDown })
    await start($, e.clock)
    await e.step($, 't1', 0, usage(0, 31_000))
    const ui = await $.ui.mount({ ...tab('cockpit-cache'), surface })
    expect((await texts(ui)).join('\n')).not.toContain('could not draw')
    // Presses whose writes and reads are refused: nothing rejects into the engine.
    isWriteDown = true
    await ui.press({ key: 'req-t1:0' })
    refusal.why = 'no clock'
    await ui.press({ key: 'refresh' })
    await e.clock.settle()
    await ui.unmount()
    const key = 'ghp' + '_' + 'x'.repeat(36)
    refusal.why = `the clock is \u001b[31mgone\u001b[0m\n token ${key} ${'and on '.repeat(60)}`
    const failed = await $.ui.mount({ ...tab('cockpit-cache'), surface })
    const lines = await failed.findAll({ type: 'Text' })
    expect(lines).toHaveLength(1)
    expect(lines[0]!.props.color).toBe('error')
    const said = lines[0]!.text
    expect(said.startsWith('The Cache tab could not draw: ')).toBe(true)
    expect(said).toContain('the clock is')
    expect(said).not.toContain('x'.repeat(8))
    expect(said).not.toContain('\u001b')
    expect(said).not.toContain('\n')
    expect(said.length <= 160).toBe(true)
    await failed.unmount()
    // Once the clock answers again, so does the tab.
    refusal.why = ''
    isWriteDown = false
    const again = await $.ui.mount({ ...tab('cockpit-cache'), surface })
    expect((await texts(again)).join('\n')).not.toContain('could not draw')
    await again.unmount()
  })
}

test('requests that carried nothing in have no share, and are not said to be nothing heard', async ($, on) => {
  const e = engine(on, { pc: null })
  await start($, e.clock)
  await e.step($, 't1', 0, usage(0, 0, 0, 12))
  const ui = await $.ui.mount({ ...tab('cockpit-cache'), surface: 'terminal' })
  const shown = await texts(ui)
  expect(shown).toContain('no share: the request reported no input')
  expect(shown).not.toContain('no request reported yet')
  expect(shown.some(t => /%$/.test(t) && /^\d/.test(t))).toBe(false)
  await ui.unmount()
})
