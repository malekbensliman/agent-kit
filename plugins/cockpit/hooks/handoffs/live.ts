// The tab's state, and what keeps it true. The notes are files that other
// sessions write, so they are found by looking: every few seconds while the
// tab is shown, once for the home page's line, and never while hidden.
import { atom, read, update } from 'claude-code'
import type { EngineInterface, RenderSurface } from 'claude-code'

import type { Handoff, HandoffPlan, HandoffsBoard } from '../../types'
import { afterDrawing } from '../shared/after'
import { whyThrown } from '../shared/engine'
import type { Glance } from '../shared/glance'
import { isTabShown } from '../shared/tabs'
import { breakFileAddresses, keptText } from '../view/parts'
import { groupsOf } from './model'
import { readNotes, readText } from './notes'
import { readPlans } from './plans'
import { startSession } from './start'

const board = atom({ plugin: 'cockpit', key: 'handoffsBoard' } as const, null, { shape: 'handoffs-board-2' })
const text = atom({ plugin: 'cockpit', key: 'handoffsText' } as const, null)
const started = atom({ plugin: 'cockpit', key: 'handoffsStarted' } as const, {})
const said = atom({ plugin: 'cockpit', key: 'handoffsSaid' } as const, null)
const isOlderShown = atom({ plugin: 'cockpit', key: 'handoffsShowsOlder' } as const, false)

const PACE_MS = 4000
// For the home page's line, which only counts them.
const HOME_PACE_MS = 20_000

type Timer = ReturnType<EngineInterface['clock']['every']>
// Started over at a reload.
const live: { ticker?: Timer | undefined; pace?: number; looking?: Promise<void> | undefined; isOn: boolean; starting: Set<string> } = { isOn: false, starting: new Set() }

/** Set by registerHandoffs: switched off, nothing is read for the home page either. */
export function turnOn() {
  live.isOn = true
}

export type Tab = {
  board: HandoffsBoard | null
  text: { path: string; text: string } | null
  started: Readonly<Record<string, number>>
  said: { path: string; text: string } | null
  isOlderShown: boolean
}

/** Everything the tab draws from: read while drawing, each change draws it again. */
export async function readTab($: EngineInterface): Promise<Tab> {
  const [b, t, when, what, o] = await Promise.all([read($, board), read($, text), read($, started), read($, said), read($, isOlderShown)])
  return { board: b, text: t, started: when, said: what, isOlderShown: o }
}

export async function toggleOlder($: EngineInterface): Promise<void> {
  await update($, isOlderShown, is => !is)
}

/** Shows a note's text under its row, or hides it. */
export async function toggleText($: EngineInterface, path: string): Promise<void> {
  if ((await read($, text))?.path === path) return void (await update($, text, () => null))
  const got = await readText($, path)
  await update($, text, () => ({ path, text: 'why' in got ? got.why : breakFileAddresses(keptText(got.text).text) }))
}

/** What came of a press, under the row it was on; '' takes it away. */
export async function say($: EngineInterface, path: string, what: string): Promise<void> {
  await update($, said, () => (what ? { path, text: what } : null))
}

/** Starts a session for a note or a plan. A second press while its tab still opens does nothing. */
export async function start($: EngineInterface, work: Handoff | HandoffPlan, surface: RenderSurface): Promise<void> {
  if (live.starting.has(work.path)) return
  live.starting.add(work.path)
  try {
    const now = await $.clock.now()
    const came = await startSession($, work, surface).catch(error => ({ isStarted: false, text: `No session started: ${whyThrown(error) || 'no reason given'}` }))
    if (came.isStarted) await update($, started, all => ({ ...all, [work.path]: now }))
    await say($, work.path, came.text)
  } finally {
    live.starting.delete(work.path)
  }
}

/** Looks at the files now; one look at a time. */
export function look($: EngineInterface): Promise<void> {
  live.looking ??= lookOnce($).finally(() => {
    live.looking = undefined
  })
  return live.looking
}

async function lookOnce($: EngineInterface) {
  const [notes, plans] = await Promise.all([readNotes($), readPlans($)])
  const why = notes.why ?? plans.why
  const next: HandoffsBoard = { ...notes, plans: plans.list, ...(why ? { why } : {}) }
  // Written only when something changed, so a tab at rest is not drawn again.
  if (JSON.stringify(await read($, board)) !== JSON.stringify(next)) await update($, board, () => next)
}

/** Drawing the tab or the home page starts the looking; the first look after both are hidden ends it. */
export function ensureLooking($: EngineInterface, pace = PACE_MS) {
  if (!live.ticker || live.pace !== pace) afterDrawing($, () => tick($))
}

async function tick($: EngineInterface) {
  const isShown = (tab: 'handoffs' | 'home') => isTabShown($, tab).catch(() => false)
  const pace = (await isShown('handoffs')) ? PACE_MS : (await isShown('home')) ? HOME_PACE_MS : undefined
  if (pace !== live.pace) stopLooking()
  if (pace === undefined) return
  live.pace = pace
  live.ticker ??= $.clock.every(pace, () => void tick($))
  // A look that fails leaves what stood; the next one tries again.
  await look($).catch(() => undefined)
}

export function stopLooking() {
  live.ticker?.cancel()
  live.ticker = undefined
  live.pace = undefined
}

/** For the home page, after a turn: Claude may have written a note. */
export function freshenHandoffs($: EngineInterface) {
  if (live.isOn) afterDrawing($, () => look($))
}

/** The handoffs in a few words, for the home page. Another session may finish one at any time, so they are looked at again while the page is shown. */
export async function handoffsGlance($: EngineInterface): Promise<Glance | undefined> {
  if (!live.isOn) return undefined
  const b = await read($, board)
  ensureLooking($, HOME_PACE_MS)
  const open = b ? groupsOf(b.list, await $.clock.now()).open.length : 0
  return open ? { text: `${open} open`, look: 'idle' } : undefined
}
