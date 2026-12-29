// What Claude does to files, from its tool calls: the main loop's and each
// subagent's, by name. A file tool's call says which file it means; a command
// may change anything, so what git sees changed after it is put down to it.
// A call that was denied or failed touched nothing.
import type { EngineInterface } from 'claude-code'

import type { FilesActivity } from '../../types'
import { mask, plain } from '../model'
import { PANE, isTabShown, readTab } from '../shared/tabs'
import { TOOL_KIND, coverSeen, foldsForWork, noteEnd, noteStart, parentOf, underRoot } from './model'
import { armAger, commandRan, ensureRoot, forgetCommands, forgetConversation, owe, readSoon, turnBegan } from './refresh'
import { changeActivity, changeFolds, readActivity } from './state'

export const workConfig = { isAutoCollapse: true }

// The calls under way, by tool_use_id: what each was on and what the path held before it.
const calls = new Map<string, { path: string; kind: FilesActivity['kind']; agentId?: string; before?: FilesActivity }>()
const names = new Map<string, string>()

/** Whether the sidebar holds the tab, though it may stand behind another plugin's. */
export async function isTabOpen($: EngineInterface): Promise<boolean> {
  return (await readTab($)) === 'files' && (await $.ui.panes()).some(pane => pane.id === PANE)
}

/** Whose a call is: Claude for the main loop, else the subagent's own name. */
async function whose($: EngineInterface, agentId: string | undefined): Promise<string> {
  if (agentId === undefined) return 'Claude'
  const known = names.get(agentId)
  if (known) return known
  const list = await $.agent.list().catch(() => [])
  const found = list.find(a => a.id === agentId) as { name?: string; description?: string; label?: string; type?: string } | undefined
  // Kept only once found: an agent not listed yet is asked about again at its next call.
  if (!found) return 'a subagent'
  const name = plain(coverSeen(found.name || found.description || found.label || found.type || 'a subagent'), 24)
  names.set(agentId, name)
  return name
}

export type FileCall = { tool: string; id: string; agentId?: string; path: string }

export async function fileCallStarted($: EngineInterface, call: FileCall): Promise<void> {
  const kind = TOOL_KIND[call.tool]
  if (!kind || !call.path) return
  const r = await ensureRoot($)
  const cwd = call.path.startsWith('/') ? r.root : await $.session.cwd()
  const rel = underRoot([r.root, r.real], cwd, call.path)?.normalize('NFC')
  if (!rel) return
  const [by, now, list] = await Promise.all([whose($, call.agentId), $.clock.now(), readActivity($)])
  calls.set(call.id, { path: rel, kind, agentId: call.agentId, before: list.find(a => a.path === rel) })
  await changeActivity($, a => noteStart(a, { path: rel, kind, by, at: now }, call.id))
  // The folders above what Claude works on now open; with folding by itself, the rest close.
  const running = (await readActivity($)).filter(a => a.running.length).map(a => a.path)
  await changeFolds($, f => foldsForWork(f, [...running, rel], workConfig.isAutoCollapse, r.isCaseless))
  if (await isTabShown($, 'files')) readSoon($, {})
  else owe()
}

export async function fileCallEnded($: EngineInterface, id: string, isDone: boolean): Promise<void> {
  const call = calls.get(id)
  if (!call) return
  calls.delete(id)
  const now = await $.clock.now()
  await changeActivity($, a => noteEnd(a, call.path, id, isDone, now, call.before))
  const isShown = await isTabShown($, 'files')
  if (!isShown) owe()
  else if (isDone && call.kind !== 'read') readSoon($, { isStatus: true, folders: [parentOf(call.path)] })
  // A new age stands on the tab: it is drawn again when that one turns a minute old.
  else await armAger($)
}

// When each command under way began, by tool_use_id: what was written before that is not its doing.
const commandStarts = new Map<string, number>()

export async function commandStarted($: EngineInterface, id: string): Promise<void> {
  commandStarts.set(id, await $.clock.now())
  if (commandStarts.size > 200) commandStarts.delete(commandStarts.keys().next().value as string)
}

/** A command ended: git is read again, and what it shows changed is put down to the command. */
export async function commandEnded($: EngineInterface, id: string, agentId: string | undefined, command: string, isRun: boolean): Promise<void> {
  const startedAt = commandStarts.get(id) ?? (await $.clock.now())
  commandStarts.delete(id)
  // One that was denied never ran.
  if (!isRun) return
  commandRan(await whose($, agentId), plain(coverSeen(mask(command)), 60), startedAt)
  if (await isTabShown($, 'files')) readSoon($, { isStatus: true })
  else owe()
}

/**
 * A turn of the main loop starts. What changed since git was last read
 * changed between turns, by the person's hand or another program's: read now,
 * while the tab is open, it is never put down to a command of the turn.
 */
export async function turnStarted($: EngineInterface, agentId: string | undefined): Promise<void> {
  if (agentId !== undefined) return
  turnBegan(await $.clock.now())
  // Behind another tab too, as at the turn's end: that read would else compare with a status a turn old.
  if (await isTabOpen($)) readSoon($, { isStatus: true })
}

/**
 * `/clear` or `/resume`: the conversation is gone and the session goes on,
 * with no `session.start` after it. What Claude read and edited was the
 * conversation's, and goes; the folder, its listings and what the person
 * opened by hand stay. A shown tab reads again.
 */
export async function conversationEnded($: EngineInterface): Promise<void> {
  calls.clear()
  names.clear()
  commandStarts.clear()
  forgetConversation()
  await changeActivity($, () => [])
  await changeFolds($, f => (f.auto.length ? { ...f, auto: [] } : f))
  if (await isTabShown($, 'files')) readSoon($, { isStatus: true, isAll: true })
  else owe()
}

/** A turn ended: its calls run no more, and the tab reads again if it is open. */
export async function turnEnded($: EngineInterface, agentId: string | undefined): Promise<void> {
  const ended = [...calls.entries()].filter(([, c]) => c.agentId === agentId)
  for (const [id] of ended) calls.delete(id)
  if (ended.length) {
    const ids = new Set(ended.map(([id]) => id))
    await changeActivity($, a => a.map(x => (x.running.some(i => ids.has(i)) ? { ...x, running: x.running.filter(i => !ids.has(i)) } : x)))
  }
  if (agentId !== undefined) return
  // Read once at a turn's end even behind another tab, so it is never more than a turn old when shown.
  if (await isTabOpen($)) readSoon($, { isStatus: true, isAll: true })
  else forgetCommands()
}
