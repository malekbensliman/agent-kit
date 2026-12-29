// What the gate keeps for the session: the asks it made, for the dialogs to
// draw, the production step on screen, and how much the redactor hid. The atoms
// live here, and other files read and write them through these functions.
import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { GateAsk, GateHidden, GatePending } from '../../types'

const asks = atom({ plugin: 'cockpit', key: 'gateAsks' } as const, [])
const pending = atom({ plugin: 'cockpit', key: 'gatePending' } as const, [])
const hidden = atom({ plugin: 'cockpit', key: 'gateHidden' } as const, { total: 0, kinds: {} })

// The last asks are enough: a dialog is drawn while its call waits.
const KEEP = 12

export async function keepAsk($: EngineInterface, ask: GateAsk) {
  await update($, asks, list => [...list.filter(a => a.id !== ask.id), ask].slice(-KEEP))
}

export async function readAsk($: EngineInterface, id: string | undefined): Promise<GateAsk | undefined> {
  if (!id) return undefined
  return (await read($, asks)).find(a => a.id === id)
}

// Several production steps can be open at once (two calls of one turn, the
// main loop and an agent): each is kept by its own question, and answering one
// takes only that one away.
const listed = (value: unknown): GatePending[] => (Array.isArray(value) ? (value as GatePending[]) : [])

export async function openPending($: EngineInterface, step: GatePending) {
  await update($, pending, list => [...listed(list), step].slice(-KEEP))
}

export async function closePending($: EngineInterface, question: string) {
  await update($, pending, list => {
    const open = listed(list)
    const at = open.findIndex(p => p.question === question)
    return at < 0 ? open : [...open.slice(0, at), ...open.slice(at + 1)]
  })
}

/** The open step a question belongs to, if it is one of the gate's. */
export async function readPending($: EngineInterface, question: unknown): Promise<GatePending | undefined> {
  return typeof question === 'string' ? listed(await read($, pending)).find(p => p.question === question) : undefined
}

/** Counts what was hidden; answers the session's total so far. */
export async function countHidden($: EngineInterface, kinds: readonly string[]): Promise<number> {
  let total = 0
  await update($, hidden, h => {
    const next = { ...h.kinds }
    for (const kind of kinds) next[kind] = (next[kind] ?? 0) + 1
    total = h.total + kinds.length
    return { total, kinds: next }
  })
  return total
}

export async function readHidden($: EngineInterface): Promise<GateHidden> {
  return read($, hidden)
}

/** A `/clear` or a resume: the asks and the count were the old conversation's. */
export async function forgetConversation($: EngineInterface) {
  await update($, asks, () => [])
  await update($, pending, () => [])
  await update($, hidden, () => ({ total: 0, kinds: {} }))
}
