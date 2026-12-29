// The View tab (SPEC.md, stage 3): in plan mode, the plan typeset beside the
// chat as Claude writes it; `/view` for Claude's last answer; `/view <path>`
// for a picture, a PDF page by page, or a Markdown file. Formulas, diagrams
// and charts in them are drawn as pictures where the terminal can.
// Display only: it reads, typesets and shows; it never changes a file.
import { atom, read, update } from 'claude-code'
import type { EngineInterface, On, PluginOptions } from 'claude-code'

import type { ViewAnswer, ViewFile, ViewMode, ViewPlan, ViewPlanState } from '../../types'
import { elapsed, parsePlan, plain } from '../model'
import { afterDrawing, isCutOff } from '../shared/after'
import type { Glance } from '../shared/glance'
import { readMotion } from '../shared/motion'
import { PANE, TABS, closeSidebar, isTabShown, openTab, readTab } from '../shared/tabs'
import { readDrawn } from '../shared/pictures'
import { registerChat } from './chat'
import type { Drawing, Header, Key } from './draw'
import { drawView, keyRows } from './draw'
import type { InkChoice } from './ink'
import { inkNow } from './ink'
import type { Item, Room } from './layout'
import { layoutDoc, pageItem, picturePath, placed } from './layout'
import { PLAN_STATES, TURN_ENDS, baseName, byteSize, cellAspect, cellHeight, chooseAnswer, clockTime, dirName, normalizePath, parsePathArg, parsePdfInfo, planFileWhy, shouldOpenPlan } from './model'
import type { Doc } from './parts'
import { PICTURE_LIMITS, hashOf, keptText as covered, splitDocument } from './parts'
import { cutText } from './text'
import type { Job } from './typeset'
import { fileKind, isInFlight, kick, pdfInfo, pictureBytes, readPictures } from './typeset'

const mode = atom({ plugin: 'cockpit', key: 'viewMode' } as const, null)
const plan = atom({ plugin: 'cockpit', key: 'viewPlan' } as const, null)
const answer = atom({ plugin: 'cockpit', key: 'viewAnswer' } as const, null)
const file = atom({ plugin: 'cockpit', key: 'viewFile' } as const, null)
const sources = atom({ plugin: 'cockpit', key: 'viewSources' } as const, [])
const allSources = atom({ plugin: 'cockpit', key: 'viewAllSources' } as const, false)
const openedPlan = atom({ plugin: 'cockpit', key: 'viewOpenedPlan' } as const, '')
const closedPlan = atom({ plugin: 'cockpit', key: 'viewClosedPlan' } as const, '')
const fitWidth = atom({ plugin: 'cockpit', key: 'viewFitWidth' } as const, false)
// The engine's own facts: a cell's size in pixels.
const cellPixels = atom({ plugin: 'engine', key: 'cellPixels' } as const, undefined)

/** The bytes of pictures one drawing holds: the engine allows 2 MiB. */
const PICTURE_BYTES = 1_800_000
/** A plan file or a Markdown file larger than this isn't read. */
const MAX_TEXT_BYTES = 2 * 1024 * 1024

// The tab's own settings, and what started over at a reload.
const config = { opensForPlans: true, hasPictures: true, ink: 'auto' as InkChoice }
const turn: { lastRow?: string } = {}
const docs = new Map<string, Doc>()
// When the plan and the file were last looked at again, and each picture file's time and size.
const looked = { plan: 0, file: 0 }
const stamps = new Map<string, { stamp: string; at: number }>()

/** What the tab holds in a few words, for the home page. */
export async function viewGlance($: EngineInterface): Promise<Glance | undefined> {
  const [p, a] = await Promise.all([read($, plan), read($, answer)])
  if (p?.title) return { text: `plan: ${cutText(plain(p.title, 60), 40)}` }
  return a ? { text: a.at === undefined ? 'the last answer' : `the answer from ${clockTime(a.at)}` } : undefined
}

/** Before the sidebar turns to the tab: it shows what it showed last, else the last answer. */
export async function readyView($: EngineInterface): Promise<void> {
  const [current, had] = await Promise.all([read($, mode), read($, answer)])
  if (!had) {
    const last = await answerFromTranscript($).catch(() => undefined)
    if (last) await update($, answer, () => last)
  }
  if (!current) await update($, mode, () => 'answer')
}

/** A text's parts, kept for the few texts drawn lately: drawing again parses nothing. */
function docOf(text: string, isStranger = false): Doc {
  const key = `${isStranger ? 's' : 'c'}${hashOf(text)}`
  const had = docs.get(key)
  if (had) return had
  const doc = splitDocument(text, { isStranger })
  docs.set(key, doc)
  if (docs.size > 8) docs.delete(docs.keys().next().value as string)
  return doc
}

/**
 * A write from work that runs beside the hooks: it can land while a drawing
 * runs, when writes are refused, so it is tried again a little later.
 */
async function retried($: EngineInterface, write: () => Promise<unknown>) {
  for (let attempt = 0; ; attempt++) {
    try {
      await write()
      return
    } catch (error) {
      if (attempt >= 5) throw error
      await $.clock.sleep(50).catch(() => undefined)
    }
  }
}

const samePath = (a: string, b: string) => normalizePath(a) === normalizePath(b)
const roundOf = (p: { path: string; round: number }) => `${normalizePath(p.path)}#${p.round}`
const isPlanning = (state: ViewPlanState) => state === 'writing' || state === 'reentered' || state === 'waiting' || state === 'sentBack'
const errorText = (error: unknown) => plain(error instanceof Error ? error.message : String(error), 160)

// ── the plan ─────────────────────────────────────────────────────────────────

type PlanRead = { state?: ViewPlanState; round?: number; mayOpen?: boolean; isAgain?: boolean }

/**
 * Reads the plan file the engine named and keeps what it says: only what
 * changed is read, and nothing is written when nothing did. Opens the tab
 * once per round of plan mode, beside the chat, unasked and without the
 * keyboard, unless the person closed it this round or the setting is off.
 */
async function readPlan($: EngineInterface, path: string, ask: PlanRead = {}) {
  try {
    const now = await $.clock.now()
    const before = await read($, plan)
    const isSame = before !== null && samePath(before.path, path)
    // A path that can't be a plan's is neither looked at nor read: the tab says so in the plan's place.
    const root = await $.session.cwd().catch(() => '')
    const refuse = async (closed: string) => {
      const state = ask.state ?? (isSame ? before.state : 'writing')
      const round = ask.round ?? (isSame ? before.round : (before?.round ?? 0) + 1)
      if (!isSame || before.why !== closed || before.text || before.state !== state) await retried($, () => update($, plan, () => ({ path, text: '', title: '', state, stateAt: now, readAt: 0, mtimeMs: 0, round, why: closed })))
    }
    const closed = planFileWhy(path, root)
    if (closed) return await refuse(closed)
    // Where the path lands is judged like its name, and read from there: a link called plan.md can lead to a key.
    const stat = await $.fs.stat(path, { resolve: true }).catch(() => undefined)
    const real = stat?.realPath
    const led = !stat ? undefined : !real ? "where the plan's file leads can't be known, so it isn't read" : planFileWhy(real, root)
    if (led) return await refuse(led)
    const isChanged = !isSame || !stat || stat.mtimeMs !== before.mtimeMs || before.why !== undefined || ask.isAgain === true
    let text = isSame ? before.text : ''
    let cut = isSame ? before.cut : undefined
    let why: string | undefined
    let readAt = isSame ? before.readAt : 0
    if (stat && isChanged) {
      if (stat.size > MAX_TEXT_BYTES) why = `the plan file is ${byteSize(stat.size)}: plans up to 2 MB are shown`
      else {
        try {
          const got = covered(String(await $.fs.read(real ?? path)))
          text = got.text
          cut = got.cut || undefined
          readAt = now
        } catch (error) {
          why = `couldn't read the plan file: ${errorText(error)}`
        }
      }
    }
    const state = ask.state ?? (isSame ? before.state : 'writing')
    const round = ask.round ?? (isSame ? before.round : (before?.round ?? 0) + 1)
    const next: ViewPlan = {
      path,
      text,
      title: text.trim() ? parsePlan(text).title : '',
      state,
      stateAt: isSame && state === before.state ? before.stateAt : now,
      readAt,
      mtimeMs: stat?.mtimeMs ?? 0,
      round,
      ...(why ? { why } : {}),
      ...(cut ? { cut } : {}),
    }
    // Nothing changed: nothing is written, so nothing is drawn again.
    const isNew = !isSame || text !== before.text || state !== before.state || round !== before.round || why !== before.why || next.mtimeMs !== before.mtimeMs
    if (isNew) await retried($, () => update($, plan, () => next))
    if (text.trim() && ask.mayOpen && isPlanning(state)) await showPlan($, next)
  } catch {
    // The plan stays as it was last read.
  }
}

async function showPlan($: EngineInterface, p: ViewPlan) {
  const [opened, closed, current] = await Promise.all([read($, openedPlan), read($, closedPlan), read($, mode)])
  if (!shouldOpenPlan(roundOf(p), opened, closed, config.opensForPlans)) return
  await retried($, () => update($, openedPlan, () => roundOf(p)))
  // A file the person is reading stays in front; the plan waits on the switch.
  const isShown = await isTabShown($, 'view')
  if (!(isShown && current === 'file')) await retried($, () => update($, mode, () => 'plan'))
  if (!isShown) await openTab($, 'view').catch(() => undefined)
}

async function setPlanState($: EngineInterface, state: ViewPlanState) {
  const now = await $.clock.now()
  await retried($, () => update($, plan, p => (p && p.state !== state ? { ...p, state, stateAt: now } : p)))
}

async function onPlanNote($: EngineInterface, type: string, path: string) {
  const current = await read($, plan)
  const isSame = current !== null && samePath(current.path, path)
  // A round ends with a yes or with plan mode left; the next note begins another, which may open the tab again.
  const isOver = !isSame || current.state === 'ended' || current.state === 'approved'
  const round = isOver ? (current?.round ?? 0) + 1 : current.round
  if (type === 'plan_mode_exit') {
    const state = isSame && current.state === 'approved' ? 'approved' : 'ended'
    await readPlan($, path, { state, round: isSame ? current.round : round })
    return
  }
  // While the person is asked, and after they sent it back, the reminder changes nothing.
  const isKept = !isOver && (current.state === 'waiting' || current.state === 'sentBack' || current.state === 'reentered')
  const state = type === 'plan_mode_reentry' ? 'reentered' : isKept ? current.state : 'writing'
  await readPlan($, path, { state, round, mayOpen: true })
}

// ── the answer ───────────────────────────────────────────────────────────────

async function recordAnswer($: EngineInterface, e: { answer: string; durationMs: number; reason: string }) {
  try {
    const now = await $.clock.now()
    let texts: string[] = []
    if (turn.lastRow) {
      const rows = await $.session.messages({ after: turn.lastRow })
      if (!('deny' in rows)) texts = rows.filter(r => r.role === 'assistant' && r.text.trim()).map(r => r.text)
    }
    if (!texts.length && e.answer.trim()) texts = [e.answer]
    const kept = texts.slice(-20).map(covered)
    // A turn with no text (Esc at once, an error) replaces nothing: it is said above the answer before it.
    if (!kept.length) {
      await retried($, () => update($, answer, a => (a ? { ...a, after: { reason: e.reason, at: now } } : a)))
      return
    }
    const chosen = chooseAnswer(kept.map(k => k.text))
    const next: ViewAnswer = { texts: kept.map(k => k.text), cuts: kept.map(k => k.cut), chosen, shown: chosen, at: now, durationMs: e.durationMs, reason: e.reason }
    await retried($, () => update($, answer, () => next))
  } catch {
    // The last answer stays the last one recorded.
  }
}

// After a reload no turn was watched: the transcript's last reply stands in, with no time, since nobody saw it end.
async function answerFromTranscript($: EngineInterface): Promise<ViewAnswer | null> {
  const rows = await $.session.messages({ last: 40 }).catch(() => [])
  if ('deny' in rows) return null
  const texts: string[] = []
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i]!
    if (r.role === 'user' && !r.toolResults?.length && r.text.trim()) break
    if (r.role === 'assistant' && r.text.trim()) texts.unshift(r.text)
  }
  if (!texts.length) return null
  const kept = texts.map(covered)
  const chosen = chooseAnswer(kept.map(k => k.text))
  return { texts: kept.map(k => k.text), cuts: kept.map(k => k.cut), chosen, shown: chosen, reason: 'answer', isFromTranscript: true }
}

// What happened to the turn after the answer, in words: `was interrupted before any text`.
const AFTER_WORDS: Record<string, string> = { aborted: 'was interrupted before any text', refusal: 'was refused with no text', error: 'ended on an error with no text' }
const afterWords = (reason: string) => AFTER_WORDS[reason] ?? 'ended with no text'

// ── files ────────────────────────────────────────────────────────────────────

const KINDS_SHOWN = 'pictures (PNG, JPEG, GIF, WebP, SVG), PDFs and Markdown files'

/** The file at `path` as the tab shows it, or why it can't be. */
async function openFile($: EngineInterface, path: string, root: string, page = 1): Promise<ViewFile | { why: string }> {
  const found = await fileKind($, path, root)
  const name = plain(baseName(path), 80)
  if ('why' in found) return found
  const now = await $.clock.now()
  const base = { path, real: found.real, size: found.size, mtimeMs: found.mtimeMs, page: 1, at: now }
  if (found.kind.kind === 'other') return { why: `${name} is ${found.kind.what}: /view shows ${KINDS_SHOWN}` }
  if (found.kind.kind === 'image') return { ...base, kind: 'image', format: found.kind.format }
  if (found.kind.kind === 'markdown') {
    if (found.size > MAX_TEXT_BYTES) return { why: `${name} is ${byteSize(found.size)}: Markdown files up to 2 MB are shown` }
    try {
      // Read from where it landed when checked, not from its spelling again.
      const got = covered(String(await $.fs.read(found.real)))
      return { ...base, kind: 'markdown', text: got.text, ...(got.cut ? { cut: got.cut } : {}) }
    } catch (error) {
      return { ...base, kind: 'markdown', why: `couldn't read ${name}: ${errorText(error)}` }
    }
  }
  const info = await pdfInfo($, found.real)
  // A PDF of no pages makes pdfinfo fail: said as what it is.
  const isEmpty = info.isOk ? /^Pages:\s+0\s*$/m.test(info.stdout) : /page count 0/i.test(info.why)
  if (isEmpty) return { ...base, kind: 'pdf', why: 'it has no pages' }
  if (!info.isOk) return { ...base, kind: 'pdf', why: 'tool' in info && info.tool ? `${info.why}: install ${info.tool} to see its pages` : `pdfinfo: ${info.why}` }
  const parsed = parsePdfInfo(info.stdout)
  if (!parsed) return { ...base, kind: 'pdf', why: "pdfinfo didn't say how many pages it has" }
  return { ...base, kind: 'pdf', page: Math.max(1, Math.min(parsed.pages, page)), pages: parsed.pages, pageWidth: parsed.width, pageHeight: parsed.height }
}

// The file looked at again, read again if it changed: a person coming back to the tab sees it as it is.
async function refreshFile($: EngineInterface, f: ViewFile, root: string) {
  const stat = await $.fs.stat(f.real ?? f.path).catch(() => undefined)
  if (stat && stat.mtimeMs === f.mtimeMs && stat.size === f.size && !f.why) return
  const again = await openFile($, f.path, root, f.page)
  await retried($, () => update($, file, x => (x && samePath(x.path, f.path) ? ('kind' in again ? again : { ...x, why: again.why }) : x)))
}

/** A picture file's time and size, as last seen: looked at again after a few seconds. */
async function stampOf($: EngineInterface, path: string, now: number): Promise<string> {
  const had = stamps.get(path)
  if (had && now - had.at < 3000) return had.stamp
  const stat = await $.fs.stat(path).catch((error: unknown) => (isCutOff(error) ? null : undefined))
  // Not looked at after all, and the drawing that asked is gone: nothing to keep.
  if (stat === null) return had?.stamp ?? 'none'
  const stamp = stat ? `${Math.round(stat.mtimeMs)}-${stat.size}` : 'none'
  stamps.set(path, { stamp, at: now })
  if (stamps.size > 200) stamps.delete(stamps.keys().next().value as string)
  return stamp
}

// ── drawing ──────────────────────────────────────────────────────────────────

const HELD_WORDS: Record<string, [string, string]> = { math: ['formula', 'formulas'], diagram: ['diagram', 'diagrams'], chart: ['chart', 'charts'], image: ['picture', 'pictures'] }

function notesFor(doc: Doc | undefined, before: number): string[] {
  if (!doc) return []
  const out = Object.entries(doc.held).map(([type, n]) => `${n} more ${HELD_WORDS[type]?.[n === 1 ? 0 : 1] ?? 'pictures'} shown as source: one view draws ${PICTURE_LIMITS[type as keyof typeof PICTURE_LIMITS]}`)
  // Counted from the whole text: what was left out before it was split, and after.
  const cut = doc.cut + before
  if (cut) out.push(`${cut.toLocaleString('en-US')} more characters not shown: one view draws 90,000`)
  return out
}

// An answer's first line of words, for its header: not a fence, a rule or a table's border.
function firstLine(text: string): string {
  const line = text.split('\n').find(l => l.trim() && !/^\s*(`{3,}|~{3,}|[-*_]{3,}\s*$|\|?\s*:?-{3,})/.test(l)) ?? ''
  return plain(line.replace(/^\s*(#+|[-*+]|\d+[.)]|>)\s+/, '').replace(/[*_`|]/g, ' '), 120)
}

// A picture's state as a header's look: a file's header says what became of its picture.
function pictureLook(item: Item | undefined): Header['look'] {
  if (item?.kind !== 'picture' || item.state === 'ready') return 'done'
  if (item.state === 'pending') return 'running'
  return item.tool || item.why?.endsWith('would draw it') ? 'waiting' : 'error'
}

const STILL = { frame: 0, isMoving: false }

export function registerView(on: On, options: PluginOptions) {
  // The chat's own pictures don't need the tab.
  registerChat(on, options)
  if (options.viewTab === false) return
  config.opensForPlans = options.viewPlanOpens !== false
  config.hasPictures = options.viewPictures !== false
  config.ink = options.viewInk === 'any' || options.viewInk === 'dark' || options.viewInk === 'light' ? options.viewInk : 'auto'

  // Nothing is made at a session's start: the folder for pictures waits for the first picture.
  on('session.start', {}, async ($, e, next) => {
    // The short name is an alias: another plugin that wants it later gets it, and one that has it keeps it.
    await $.command
      .register({ name: 'cockpit-view', aliases: ['view'], description: 'View: the last answer typeset, or a picture, PDF or Markdown file', argumentHint: '[path]', immediate: true })
      .catch(() => $.command.register({ name: 'cockpit-view', description: 'View: the last answer typeset, or a picture, PDF or Markdown file', argumentHint: '[path]', immediate: true }))
      .catch(() => undefined)
    return next(e)
  })

  // `/clear` and `/resume` end the conversation, not the panes: its plan and answer go, a file shown stays.
  on('session.end', {}, async ($, e, next) => {
    try {
      if (e.reason === 'clear' || e.reason === 'resume') {
        turn.lastRow = undefined
        docs.clear()
        const hasFile = (await read($, file)) !== null
        await update($, plan, () => null)
        await update($, answer, () => null)
        await update($, openedPlan, () => '')
        await update($, closedPlan, () => '')
        await update($, sources, () => [])
        await update($, allSources, () => false)
        await update($, mode, () => (hasFile ? 'file' : null))
      }
    } catch {
      // What was kept stays; the next turn writes over it.
    }
    return next(e)
  })

  // The engine's notes on plan mode name the plan's file.
  on('prompt.attachment', {}, async ($, e, next) => {
    try {
      const type = e.type as string
      if (e.agentId === undefined && (type === 'plan_mode' || type === 'plan_mode_reentry' || type === 'plan_mode_exit')) {
        const detail = e.detail as { planFilePath?: unknown } | undefined
        const path = typeof detail?.planFilePath === 'string' ? detail.planFilePath : ''
        if (path) void onPlanNote($, type, path).catch(() => undefined)
      }
    } catch {
      // A note the tab can't read changes nothing.
    }
    return next(e)
  })

  // Asking the person: the plan waits on their yes, and what they said decides.
  on('tool.call', { tool: 'ExitPlanMode' }, async ($, e, next) => {
    if (e.agentId !== undefined) return next(e)
    await setPlanState($, 'waiting').catch(() => undefined)
    const ran = await next(e)
    try {
      const isYes = ran.deny === undefined && !ran.isError
      const named = (ran.result as { filePath?: unknown } | undefined)?.filePath
      const current = await read($, plan)
      if (!current && typeof named === 'string') void readPlan($, named, { state: isYes ? 'approved' : 'sentBack', round: 1 })
      else await setPlanState($, isYes ? 'approved' : 'sentBack')
    } catch {
      // The plan's state stays as it was.
    }
    return ran
  })

  // Claude writing the plan: the tab follows each write.
  on('tool.call', {}, async ($, e, next) => {
    const ran = await next(e)
    const tool = String(e.tool)
    if (e.agentId !== undefined || (tool !== 'Write' && tool !== 'Edit' && tool !== 'MultiEdit')) return ran
    try {
      const path = (e as unknown as { file_path?: unknown }).file_path
      const current = await read($, plan)
      if (current && typeof path === 'string' && samePath(path, current.path)) void readPlan($, current.path, { state: current.state === 'sentBack' ? 'writing' : undefined, mayOpen: true })
    } catch {
      // A write the tab can't follow changes nothing.
    }
    return ran
  })

  on('turn.start', {}, async ($, e, next) => {
    if (e.agentId === undefined) {
      // Where the turn starts in the transcript, to read its texts when it ends.
      const rows = await $.session.messages({ last: 1 }).catch(() => [])
      turn.lastRow = 'deny' in rows ? undefined : rows.at(-1)?.uuid
    }
    return next(e)
  })

  on('turn.complete', {}, async ($, e, next) => {
    const result = await next(e)
    if (e.agentId === undefined) {
      void recordAnswer($, e)
      // A look at the plan as the turn ends: a change made any other way shows too.
      void read($, plan)
        .then(p => (p ? readPlan($, p.path, { mayOpen: true }) : undefined))
        .catch(() => undefined)
    }
    return result
  })

  // The person closing the sidebar at the plan is respected: it doesn't come back by itself this round.
  on('ui.close', { id: PANE }, async ($, e, next) => {
    try {
      if (e.origin.kind === 'person' && (await readTab($)) === 'view') {
        const p = await read($, plan)
        if (p) await update($, closedPlan, () => roundOf(p))
      }
    } catch {
      // Nothing to remember.
    }
    return next(e)
  })

  on('command.run', { command: 'cockpit-view' }, async ($, e) => {
    try {
      const home = (await $.env.get('HOME')) ?? '/'
      const cwd = await $.session.cwd()
      const path = parsePathArg(e.args, home, cwd)
      if (path === undefined) {
        const [current, had] = await Promise.all([read($, mode), read($, answer)])
        if ((await isTabShown($, 'view')) && current === 'answer') {
          await closeSidebar($)
          return { text: 'sidebar hidden; /cockpit shows it again' }
        }
        const last = had ?? (await answerFromTranscript($))
        if (!had && last) await update($, answer, () => last)
        await update($, mode, () => 'answer')
        const isPlaced = await openTab($, 'view')
        const what = !last ? 'no answer yet' : last.at === undefined ? 'the last answer in the transcript' : `the answer from ${clockTime(last.at)}`
        const after = last?.after ? `; the turn after it ${afterWords(last.after.reason)}` : ''
        return { text: isPlaced ? `View tab: ${what}${after}` : `View tab: ${what}${after}, drawn once there's room for it` }
      }
      if (typeof path === 'object') return { text: path.why }
      const opened = await openFile($, path, cwd)
      if ('why' in opened && !('kind' in opened)) return { text: plain(opened.why, 300) }
      const f = opened as ViewFile
      stamps.delete(f.real ?? f.path)
      await update($, file, () => f)
      await update($, mode, () => 'file')
      const isPlaced = await openTab($, 'view')
      const name = plain(baseName(f.path), 80)
      const what = f.why ? `${name}, ${plain(f.why, 200)}` : `${name}${f.pages ? `, page ${f.page} of ${f.pages}` : ''}`
      return { text: isPlaced ? `View tab: ${what}` : `View tab: ${what}, drawn once there's room for it` }
    } catch (error) {
      // An answer in words, never a command that seems to do nothing.
      return { text: `/view couldn't finish: ${plain(error instanceof Error ? error.message : String(error), 200)}` }
    }
  })

  on('ui.render', { component: 'Pane', requestId: TABS.view.id }, async ($, e) => {
    const els = $.ui.resolve(e)
    try {
      const [chosen, p, a, f, pictures, open, isAll, isFit, cell] = await Promise.all([
        read($, mode),
        read($, plan),
        read($, answer),
        read($, file),
        readPictures($),
        read($, sources),
        read($, allSources),
        read($, fitWidth),
        read($, cellPixels),
      ])
      const available: Record<ViewMode, boolean> = { plan: p !== null, answer: a !== null, file: f !== null }
      const view: ViewMode | undefined = chosen && available[chosen] ? chosen : (['plan', 'answer', 'file'] as const).find(m => available[m])
      const cols = Math.max(20, e.props.bodyColumns)
      const [home, cwd, now, ink, drawn] = await Promise.all([$.env.get('HOME').then(h => h ?? '/'), $.session.cwd(), $.clock.now(), inkNow($, config.ink), readDrawn($)])
      // A terminal that draws no picture shows each one's source, not its words in its place.
      const cannot = e.surface === 'terminal' && drawn?.isDrawn === false ? drawn.why : undefined
      const hasPictures = config.hasPictures && !cannot

      // A tab shown again reads again: a plan or a file looked at more than a few seconds ago is looked at now, in the background.
      if (view === 'plan' && p && now - looked.plan > 5000) {
        looked.plan = now
        afterDrawing($, () => readPlan($, p.path))
      }
      if (view === 'file' && f && now - looked.file > 5000) {
        looked.file = now
        afterDrawing($, () => refreshFile($, f, cwd))
      }

      // What the view is made of: a text to split, or a file shown whole.
      let doc: Doc | undefined
      let before = 0
      let base = cwd
      let header: Header | undefined
      let message: Extract<Drawing['body'], { kind: 'message' }> | undefined
      const notes: string[] = []
      if (view === 'plan' && p) {
        // A file never read, with the reason why: no state is claimed for a plan nobody has seen.
        const s = p.why && !p.text.trim() && !p.readAt ? { look: 'error' as const, words: 'not read' } : PLAN_STATES[p.state]
        header = { look: s.look, kind: 'Plan', title: p.title, words: s.words, detail: [p.readAt ? `read ${clockTime(p.readAt)}` : '', plain(baseName(p.path), 60)].filter(Boolean).join(' · ') }
        if (p.text.trim()) {
          doc = docOf(p.text)
          before = p.cut ?? 0
          if (p.why) notes.push(`${p.why}; shown as read at ${clockTime(p.readAt)}`)
        } else if (p.why) message = { kind: 'message', look: 'error', text: p.why }
        else message = { kind: 'message', look: 'idle', text: 'No plan written yet.', detail: `Claude writes it to ${plain(baseName(p.path), 60)}; it shows here as it does.` }
        // A plan's pictures are the session's: found from its folder, not from where the engine keeps plans.
        base = cwd
      } else if (view === 'answer' && a) {
        const text = a.texts[a.shown] ?? ''
        const ending = TURN_ENDS[a.reason] ?? a.reason
        const which = a.texts.length > 1 ? `${a.shown === a.chosen && a.shown !== a.texts.length - 1 ? 'the longest, ' : ''}text ${a.shown + 1} of ${a.texts.length}` : ''
        const isRead = a.at === undefined
        header = {
          look: isRead ? 'idle' : a.reason === 'answer' ? 'done' : a.reason === 'aborted' ? 'idle' : 'error',
          kind: 'Answer',
          title: firstLine(text),
          // Short enough for 28 columns: the state line is cut at its end, and what must not go is that the time isn't known.
          words: isRead ? 'read back' : ending,
          detail: (isRead ? ['time unknown', which] : [which, clockTime(a.at as number), a.durationMs ? `took ${elapsed(a.durationMs)}` : '']).filter(Boolean).join(' · '),
        }
        if (a.after) notes.push(`the turn after it ${afterWords(a.after.reason)} at ${clockTime(a.after.at)}`)
        if (isRead) notes.push('read back from the transcript: other texts of that turn may be missing')
        if (text.trim()) {
          doc = docOf(text)
          before = a.cuts?.[a.shown] ?? 0
        } else message = { kind: 'message', look: 'idle', text: 'The last turn ended with no text to show.' }
      } else if (view === 'file' && f) {
        const name = plain(baseName(f.path), 80)
        const what = f.kind === 'pdf' ? (f.pages ? `PDF · page ${f.page} of ${f.pages}` : 'PDF') : f.kind === 'image' ? `${(f.format ?? 'image').toUpperCase()} picture` : 'Markdown'
        header = { look: f.why ? 'error' : 'done', kind: 'File', title: name, words: what, detail: `${byteSize(f.size)} · read ${clockTime(f.at)}` }
        base = dirName(f.real ?? f.path)
        if (f.why) message = { kind: 'message', look: 'error', text: plain(f.why, 300) }
        else if (f.kind === 'markdown') {
          // Anyone may have written a file: its links to files are text, never links.
          doc = docOf(f.text ?? '', true)
          before = f.cut ?? 0
        }
      } else {
        message = {
          kind: 'message',
          look: 'idle',
          text: 'Nothing to view yet.',
          detail: 'In plan mode the plan shows here as Claude writes it. /view shows Claude’s last answer, and /view <path> a picture, a PDF or a Markdown file.',
        }
      }

      notes.unshift(...notesFor(doc, before))
      if (!hasPictures && doc?.parts.some(x => x.kind === 'picture')) notes.push(`${config.hasPictures ? cannot : 'pictures are off in /config'}: their sources are shown`)
      const padding = cols >= 60 ? 2 : 0
      const roomFor = (rows: number): Room => ({ cols: Math.max(8, cols - padding - 1), rows, aspect: cellAspect(cell), cellHeight: cellHeight(cell), ink, base, home, root: cwd })

      // Each picture file's time and size, so one made again is a new picture.
      const found = new Map<string, string>()
      const probe = roomFor(30)
      for (const x of doc?.parts ?? []) if (x.kind === 'picture' && x.type === 'image' && x.path && !x.why && !x.isHeld) found.set(picturePath(x, probe), '')
      await Promise.all([...found.keys()].map(async path => found.set(path, await stampOf($, path, now))))

      const openSet = new Set(open)
      // The items at a height.
      const layout = (rows: number): { items: Item[]; jobs: Job[] } => {
        const room = roomFor(rows)
        const options = { hasPictures, allSources: isAll, sources: openSet, isInFlight, stamps: found }
        if (doc) return layoutDoc(doc, pictures, room, options)
        if (view === 'file' && f && !f.why && f.kind === 'pdf') {
          const page = pageItem({ ...f, path: f.real ?? f.path }, pictures, room, isInFlight)
          return { items: [page.item], jobs: page.jobs }
        }
        if (view === 'file' && f && !f.why && f.kind === 'image') {
          const path = f.real ?? f.path
          const one: Doc = { parts: [{ kind: 'picture', id: hashOf(path), type: 'image', lang: 'image', source: f.path, alt: plain(baseName(f.path), 80), path }], held: {}, cut: 0 }
          return layoutDoc(one, pictures, room, { ...options, hasPictures: true, allSources: false, sources: new Set(), stamps: new Map([[path, `${Math.round(f.mtimeMs)}-${f.size}`]]) })
        }
        return { items: [], jobs: [] }
      }

      // The view's height: the body's rows less the switch, the header, the notes, a blank row and the keys' rows.
      const noteRows = notes.reduce((n, text) => n + Math.max(1, Math.ceil([...text].length / cols)), 0)
      const heightWith = (keyLines: number) => Math.max(3, e.props.scroll.bodyRows - (3 + noteRows + 1 + keyLines))
      const keys = keysFor($, { view, p, a, f, isAll, isFit, layout, rows: heightWith(1), root: cwd })
      const viewRows = heightWith(keyRows(keys, cols))
      const { items, jobs } = layout(isFit && view === 'file' ? 255 : viewRows)

      // Pictures nearest the view get the bytes first; a file gone is made again.
      const bytes = new Map<string, string>()
      const crowded = new Set<string>()
      let used = 0
      const ready = new Map(items.filter((i): i is Extract<Item, { kind: 'picture' }> => i.kind === 'picture' && i.state === 'ready').map(i => [i.key, i]))
      for (const { key, distance } of placed(items, e.props.scroll.offset, e.props.scroll.bodyRows)) {
        const item = ready.get(key)
        if (!item?.file) continue
        const got = await pictureBytes($, item.file)
        if (got === undefined) {
          if (item.job) jobs.push(item.job)
          continue
        }
        if (used + got.length * 0.75 > PICTURE_BYTES) {
          // In view and still left out: the pictures around it already fill what one drawing holds.
          if (distance === 0) crowded.add(key)
          continue
        }
        used += got.length * 0.75
        bytes.set(key, got)
      }
      if (jobs.length && (config.hasPictures || view === 'file')) kick($, jobs)

      // A file's header says what became of its picture.
      if (header && view === 'file' && f && !f.why && f.kind !== 'markdown') header = { ...header, look: pictureLook(items[0]) }
      // Moving only while something on it moves: a header at work, or a picture being made.
      const isAlive = header?.look === 'running' || items.some(i => i.kind === 'picture' && i.state === 'pending')
      const motion = isAlive ? await readMotion($) : STILL

      const drawing: Drawing = {
        cols,
        view,
        available,
        header,
        notes,
        body: message ?? { kind: 'items', items, bytes, crowded },
        keys,
        motion,
        isWidget: e.props.placement === 'widget',
      }
      return drawView(els, drawing, {
        switchTo: m => update($, mode, () => m),
        toggleSource: id => update($, sources, list => (list.includes(id) ? list.filter(x => x !== id) : [...list, id])),
      })
    } catch (error) {
      const { Text } = els
      return <Text color="error">{`✕ The View tab couldn't draw: ${plain(error instanceof Error ? error.message : String(error), 200)}`}</Text>
    }
  })
}

type KeysOf = {
  view: ViewMode | undefined
  p: ViewPlan | null
  a: ViewAnswer | null
  f: ViewFile | null
  isAll: boolean
  isFit: boolean
  layout: (rows: number) => { items: Item[]; jobs: Job[] }
  /** The view's height with one row of keys. */
  rows: number
  /** The session's folder. */
  root: string
}

// Only the keys that do something in this view; those at an end of what they step through are dim.
function keysFor($: EngineInterface, { view, p, a, f, isAll, isFit, layout, rows, root }: KeysOf): Key[] {
  const keys: Key[] = []
  if (view === 'answer' && a && a.texts.length > 1) {
    keys.push({ key: 'prev-text', hotkey: '[', label: 'previous text', short: 'previous', isDim: a.shown === 0, onPress: () => update($, answer, x => (x ? { ...x, shown: Math.max(0, x.shown - 1) } : x)) })
    keys.push({ key: 'next-text', hotkey: ']', label: 'next text', short: 'next', isDim: a.shown === a.texts.length - 1, onPress: () => update($, answer, x => (x ? { ...x, shown: Math.min(x.texts.length - 1, x.shown + 1) } : x)) })
  }
  if (view === 'file' && f?.kind === 'pdf' && f.pages && f.pages > 1) {
    keys.push({ key: 'prev-page', hotkey: '[', label: 'previous page', short: 'previous', isDim: f.page <= 1, onPress: () => update($, file, x => (x ? { ...x, page: Math.max(1, x.page - 1) } : x)) })
    keys.push({ key: 'next-page', hotkey: ']', label: 'next page', short: 'next', isDim: f.page >= f.pages, onPress: () => update($, file, x => (x ? { ...x, page: Math.min(x.pages ?? 1, x.page + 1) } : x)) })
  }
  // z only where it changes the picture: fitted to the width it would come out another size.
  if (view === 'file' && f && !f.why && f.kind !== 'markdown') {
    const shown = layout(isFit ? 255 : rows).items[0]
    const other = layout(isFit ? rows : 255).items[0]
    const isDrawn = shown?.kind === 'picture' && (shown.state === 'ready' || shown.state === 'pending')
    const isOther = shown?.kind === 'picture' && other?.kind === 'picture' && (shown.cells.rows !== other.cells.rows || shown.cells.cols !== other.cells.cols)
    if (isDrawn && (isFit || isOther)) keys.push({ key: 'fit', hotkey: 'z', label: isFit ? 'fit the view' : 'fit the width', short: isFit ? 'fit view' : 'fit width', onPress: () => update($, fitWidth, x => !x) })
  }
  // s only where a part can be a picture: one refused, held or failed has none to go back to.
  const canPicture = view !== 'file' || f?.kind === 'markdown' ? layout(rows).items.some(i => i.kind === 'picture' && (i.state === 'ready' || i.state === 'pending' || i.why === 'asked')) : false
  if (canPicture && config.hasPictures) keys.push({ key: 'sources', hotkey: 's', label: isAll ? 'pictures' : 'sources', short: isAll ? 'pictures' : 'sources', onPress: () => update($, allSources, x => !x) })
  if (view === 'plan' && p) keys.push({ key: 'reread', hotkey: 'r', label: 're-read', short: 're-read', onPress: () => readPlan($, p.path, { isAgain: true }) })
  if (view === 'file' && f) {
    keys.push({
      key: 'reread',
      hotkey: 'r',
      label: 're-read',
      short: 're-read',
      onPress: async () => {
        stamps.clear()
        const again = await openFile($, f.path, root, f.page)
        await update($, file, x => ('kind' in again ? again : x ? { ...x, why: again.why } : x))
      },
    })
  }
  return keys
}
