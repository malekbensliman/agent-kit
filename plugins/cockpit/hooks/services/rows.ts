// The Services tab as rows: one line each, cut to the pane's width. No `$`:
// draw.tsx turns rows into elements, and tests read them as they are. The
// header's rows stay put; the sections below them scroll.
import type { HealthCheck, ServiceId, ServiceItem, ServiceSection, ServiceStep, ServicesView } from '../../types'
import { elapsed, isSafeName, plain } from '../model'
import { LOOK, glyph } from '../shared/look'
import type { Look } from '../shared/look'
import { FIREBASE_SIDE, ago, byUrgency, isProdSection, needsLook, sectionOrder, titleOf, until } from './model'
import { cols, fit } from './width'

export { cols, fit }

// ── width ────────────────────────────────────────────────────────────────────

/** Words laid in lines of `width` cells, at most `max` of them, the last cut with an ellipsis. */
export function wrapWords(text: string, width: number, max: number): string[] {
  const lines: string[] = []
  let line = ''
  const all = text.split(' ').filter(Boolean)
  for (let i = 0; i < all.length; i++) {
    const word = all[i] as string
    const next = line ? `${line} ${word}` : word
    if (cols(next) <= width) {
      line = next
      continue
    }
    if (line) lines.push(line)
    line = cols(word) <= width ? word : fit(word, width)
    if (lines.length === max) {
      lines[max - 1] = fit(`${lines[max - 1]} ${all.slice(i).join(' ')}`, width)
      return lines
    }
  }
  if (line) lines.push(line)
  if (lines.length > max) lines.splice(max - 1, lines.length, fit(lines.slice(max - 1).join(' '), width))
  return lines
}

// ── rows ─────────────────────────────────────────────────────────────────────

/** A run of text: a theme key, dim or bold; tabular where it holds a time that moves. */
export type Run = { text: string; color?: string; isDim?: boolean; isBold?: boolean; isTabular?: boolean }

/** What a press does, carried out where `$` is. */
export type Action =
  | { kind: 'refresh' }
  | { kind: 'health' }
  | { kind: 'fold'; section: string }
  | { kind: 'ask'; item: ServiceItem }
  | { kind: 'copy'; url: string }

export type RowButton = { key: string; label: string; hotkey?: string; action: Action }

export type Row =
  /** One line; `card`, the lines a pointer over it reveals, where a surface has one. */
  | { kind: 'line'; key: string; runs: Run[]; card?: Run[][] }
  | { kind: 'press'; key: string; runs: Run[]; action: Action }
  | { kind: 'buttons'; key: string; indent: number; link?: { href: string; label: string }; buttons: RowButton[]; runs: Run[] }
  | { kind: 'blank'; key: string }

/** The motion a drawing reads: a frame, and whether things move. */
export type Moving = { frame: number; isMoving: boolean }

const LOOK_OF: Record<ServiceItem['state'], Look> = { building: 'running', failed: 'error', waiting: 'waiting', healthy: 'done', other: 'idle' }

const turning = (motion: Moving, row: number) => glyph('running', motion, row)

function glyphOf(state: ServiceItem['state'], motion: Moving, row: number): Run {
  const look = LOOK[LOOK_OF[state]]
  return { text: state === 'building' ? turning(motion, row) : look.glyph, color: look.color }
}

const STEP: Record<ServiceStep['state'], Run> = {
  done: { text: '●', color: LOOK.done.color },
  running: { text: '◉', color: LOOK.running.color },
  failed: { text: LOOK.error.glyph, color: LOOK.error.color },
  ahead: { text: '○', color: LOOK.idle.color },
  skipped: { text: '–', color: LOOK.idle.color },
}

const width = (runs: readonly Run[]) => runs.reduce((n, r) => n + cols(r.text), 0)

/** Runs cut to `cells`, the run at the edge ending in an ellipsis when anything after it is left out. */
export function cut(runs: readonly Run[], cells: number): Run[] {
  const out: Run[] = []
  let left = cells
  for (let i = 0; i < runs.length; i++) {
    const run = runs[i] as Run
    const w = cols(run.text)
    if (w <= left) {
      out.push(run)
      left -= w
      if (left > 0) continue
      // Filled to the edge with more to come: the last cell says something was cut.
      if (runs.slice(i + 1).some(r => r.text)) {
        const last = out.pop() as Run
        out.push({ ...last, text: fit(`${last.text} `, cols(last.text)) })
      }
      break
    } else {
      if (left > 0) out.push({ ...run, text: fit(run.text, left) })
      break
    }
  }
  return out
}

// One item's line. Parts give way in this order as room runs out: where it
// serves, how long, its health (asked for, so kept longer), its version, when;
// a CI run's branch tells its lines apart, so it outlasts the duration and the
// commit. The
// name is cut last, and a word too long for the line gives way before it.
function itemRuns(item: ServiceItem, cells: number, now: number, motion: Moving, row: number, health: HealthCheck | undefined, indent: number): Run[] {
  const look = LOOK[LOOK_OF[item.state]]
  const head: Run[] = [{ text: ' '.repeat(indent) }, glyphOf(item.state, motion, row), { text: ' ' }]
  const prod: Run[] = item.isProd ? [{ text: ' prod', color: LOOK.error.color }] : []
  const nameFloor = Math.min(cols(item.name), 8)
  const wordRoom = Math.max(4, cells - width(head) - width(prod) - nameFloor - 1)
  const word: Run = { text: ` ${fit(item.word, wordRoom)}`, color: item.state === 'other' ? 'inactive' : look.color }
  const when = item.at !== undefined ? ago(now - item.at) : ''
  const took = item.durationMs !== undefined ? (item.isRunning ? `${elapsed(item.durationMs)} so far` : elapsed(item.durationMs)) : ''
  const healthText = health ? (health.status !== undefined ? `health ${health.status} in ${health.ms ?? 0}ms` : 'health: no answer') : ''
  const optional: { run: Run; drop: number }[] = [
    { run: { text: item.version ? ` ${item.version}` : '', isDim: true }, drop: 3 },
    { run: { text: when ? ` ${when}` : '', isDim: true, isTabular: true }, drop: 4 },
    { run: { text: took ? ` · ${took}` : '', isDim: true, isTabular: true }, drop: 1 },
    { run: { text: item.where ? `  ${item.where}` : '', isDim: true }, drop: item.branch ? 3.5 : 0 },
    {
      run: { text: healthText ? ` ${healthText}` : '', color: health?.status !== undefined && health.status < 400 ? LOOK.done.color : LOOK.error.color },
      drop: 2,
    },
  ].filter(p => p.run.text)
  let kept = optional
  const fixed = width(head) + cols(word.text) + width(prod)
  // Drop the least needed part until the line fits with the name at its floor.
  while (kept.length && fixed + nameFloor + width(kept.map(p => p.run)) > cells) {
    const least = kept.reduce((a, b) => (b.drop < a.drop ? b : a))
    kept = kept.filter(p => p !== least)
  }
  const room = cells - fixed - width(kept.map(p => p.run))
  const name: Run = { text: fit(item.name, Math.max(1, room)), isBold: item.state !== 'healthy' }
  return cut([...head, name, word, ...prod, ...kept.map(p => p.run)], cells)
}

function stepRuns(steps: readonly ServiceStep[], cells: number, indent: number, isNamed: boolean): Run[] {
  const runs: Run[] = [{ text: ' '.repeat(indent) }]
  // Many steps (a CI job) are dots with the current one named; a few are named each.
  if (steps.length > 4) {
    const at = steps.findIndex(s => s.state === 'running' || s.state === 'failed')
    runs.push(...steps.map(s => STEP[s.state]))
    const current = steps[at]
    if (current) runs.push({ text: ` ${at + 1}/${steps.length}${isNamed ? ` ${current.name}` : ''}`, color: current.state === 'failed' ? LOOK.error.color : undefined })
  } else {
    steps.forEach((s, i) => runs.push(...(i ? [{ text: '  ' }] : []), STEP[s.state], { text: ` ${s.name}`, isDim: s.state === 'ahead' || s.state === 'skipped' }))
  }
  return cut(runs, cells)
}

/** What doesn't fit the line, said below it: a trigger and its next run, a branch, a split, an expiry. */
export function detailOf(item: ServiceItem, now: number): string {
  const next = item.nextAt !== undefined ? (item.nextAt > now ? `next ${until(item.nextAt - now)}` : 'next run due') : ''
  const expires = item.expiresAt !== undefined ? `expires ${until(item.expiresAt - now)}` : ''
  return [item.detail, next, expires].filter(Boolean).join(' · ')
}

// Whether a section reads a project other than the one the header names first: then it says which.
const isNamedProject = (s: ServiceSection, view: ServicesView) => {
  const h = view.header
  const isTwo = Boolean(h.gcp && h.firebase && h.gcp !== h.firebase)
  return Boolean(s.project && (isTwo || (h.isFirebaseUnknown && FIREBASE_SIDE.includes(s.id))))
}

function sectionTitle(s: ServiceSection, view: ServicesView): Run[] {
  const isProd = isProdSection(s)
  return [
    { text: s.title, isBold: true },
    ...(isNamedProject(s, view) ? [{ text: ' in ', isBold: true }, { text: plain(s.project, 40), isBold: true, color: isProd ? LOOK.error.color : LOOK.done.color }] : []),
    ...(isProd ? [{ text: ' prod', color: LOOK.error.color }] : []),
  ]
}

function sectionStatus(s: ServiceSection, now: number, motion: Moving): Run[] {
  const dot: Run = { text: ' · ', isDim: true }
  if (s.isReading) return [dot, { text: `${turning(motion, 0)} reading…`, color: LOOK.running.color }]
  if (s.failure) return [dot, { text: `${LOOK.error.glyph} read failed ${ago(now - s.failure.at)}`, color: LOOK.error.color, isTabular: true }]
  if (s.readAt !== undefined) return [dot, { text: `read ${ago(now - s.readAt)}`, isDim: true, isTabular: true }]
  return [dot, { text: 'not read yet', isDim: true }]
}

export type TabInput = {
  view: ServicesView
  health: Readonly<Record<string, HealthCheck>>
  open: readonly string[]
  now: number
  cells: number
  motion: Moving
  isFocused: boolean
}

const ATTENTION_CAP = 12
const HEALTHY_CAP = 30
const REASON_LINES = 8

// ── the header ───────────────────────────────────────────────────────────────

// A project as the band names one: its label, then the id, green where its name says it isn't production.
function project(label: string, id: string): Run[] {
  const isSafe = isSafeName(id)
  return [{ text: `${label} `, isDim: true }, { text: plain(id, 40), color: isSafe ? LOOK.done.color : LOOK.error.color }, ...(isSafe ? [] : [{ text: ' prod', color: LOOK.error.color }])]
}

// The cells a row of buttons takes as the terminal draws it: `r: Refresh` for
// a plain one with a hotkey, `[ Ask ]` for the others, a cell between each.
export function buttonCells(buttons: readonly RowButton[]): number {
  return buttons.reduce((n, b, i) => n + (b.hotkey ? cols(b.label) + 3 : cols(b.label) + 4) + (i ? 1 : 0), 0)
}

export function headerRows(input: TabInput): Row[] {
  const { view, now, cells, motion, isFocused } = input
  const h = view.header
  const rows: Row[] = []
  const error = (text: string): Run => ({ text: `${LOOK.error.glyph} ${text}`, color: LOOK.error.color })
  if (!h.isReady) rows.push({ kind: 'line', key: 'head-targets', runs: cut([{ text: `${turning(motion, 0)} reading the session record…`, color: LOOK.running.color }], cells) })
  else if (!h.isRecorded) rows.push({ kind: 'line', key: 'head-targets', runs: cut([error('env unrecorded'), { text: ' · Google not asked', isDim: true }], cells) })
  else if (h.why) {
    // gcloud's own words, whole, on as many lines as they take, up to three.
    wrapWords(`gcloud gave no answer: ${h.why}`, Math.max(8, cells - 2), 3).forEach((line, i) =>
      rows.push({ kind: 'line', key: i ? `head-why-${i}` : 'head-targets', runs: [{ text: i ? '  ' : `${LOOK.error.glyph} `, color: LOOK.error.color }, { text: line }] }),
    )
  } else {
    let targets: Run[]
    if (h.gcp && h.firebase && h.gcp !== h.firebase) targets = [...project('GCP', h.gcp), { text: ' · ', isDim: true }, ...project('Firebase', h.firebase)]
    else if (h.gcp && h.firebase) targets = project('GCP and Firebase', h.gcp)
    else if (h.gcp) targets = [...project('GCP', h.gcp), ...(h.isFirebaseUnknown ? [{ text: ' · Firebase project unknown', isDim: true }] : [])]
    else if (h.firebase) targets = project('Firebase', h.firebase)
    else targets = [{ text: 'no Google project here', isDim: true }]
    rows.push({ kind: 'line', key: 'head-targets', runs: cut(targets, cells) })
    // gcloud stopped answering: what is below was read under the project it
    // last named. How old that is stands first, on a line of its own, where no
    // length of gcloud's reason can push it out of sight.
    if (h.stale) {
      rows.push({ kind: 'line', key: 'head-stale-0', runs: [{ text: `${LOOK.error.glyph} `, color: LOOK.error.color }, { text: fit(`project as read ${ago(now - h.stale.at)}`, Math.max(8, cells - 2)), isTabular: true }] })
      wrapWords(`gcloud gave no answer: ${h.stale.why}`, Math.max(8, cells - 2), 2).forEach((line, i) =>
        rows.push({ kind: 'line', key: `head-stale-${i + 1}`, runs: [{ text: '  ', color: LOOK.error.color }, { text: line }] }),
      )
    }
  }

  const who: Run[] = [
    ...(h.isRecorded && h.account ? [{ text: `as ${plain(h.account, 64)}`, isDim: true }, { text: ' · ', isDim: true }] : []),
    ...(h.impersonating ? [{ text: `impersonating ${plain(h.impersonating, 64)}`, color: LOOK.waiting.color }, { text: ' · ', isDim: true }] : []),
    ...(h.folder ? [{ text: `in ${plain(h.folder, 48)}`, isDim: true }] : []),
    ...(h.recordedIn ? [{ text: ` · recorded in ${plain(h.recordedIn, 40)}`, isDim: true }] : []),
  ]
  // Until the folder is known there is nothing true to say here.
  if (who.length && who.at(-1)?.text === ' · ') who.pop()
  if (who.length) rows.push({ kind: 'line', key: 'head-who', runs: cut(who, cells) })

  const reading = view.sections.filter(s => s.isReading).length
  const read = view.sections.map(s => s.readAt).filter((t): t is number => t !== undefined)
  const hasHealth = view.sections.some(s => s.items.some(i => i.healthUrl))
  // The buttons take what they take; the status and the keys fit in what is left.
  const buttonsOf = (isShort: boolean): RowButton[] => [
    { key: 'refresh', label: 'Refresh', hotkey: 'r', action: { kind: 'refresh' } },
    ...(hasHealth ? [{ key: 'health', label: isShort ? 'Check' : 'Check health', hotkey: 'h', action: { kind: 'health' } } as RowButton] : []),
  ]
  const isShort = buttonCells(buttonsOf(false)) + 1 + 12 > cells
  const buttons = buttonsOf(isShort)
  const left = cells - buttonCells(buttons) - 1
  // Where `read 12s ago` doesn't fit, `12s ago` may.
  const age = read.length ? ago(now - Math.min(...read)) : ''
  const statusText = reading ? `reading ${reading} of ${view.sections.length}…` : age && cols(`read ${age}`) > left ? age : age ? `read ${age}` : ''
  const status: Run[] = statusText && left > 0 ? [{ text: fit(statusText, left), isTabular: true, ...(reading ? { color: LOOK.running.color } : { isDim: true }) }] : []
  // The keys, once, where they're needed: while the tab has the keyboard, and where they fit whole.
  const sep = status.length ? ' · ' : ''
  const hint = [`${sep}Tab moves, Enter presses`, `${sep}Tab, Enter`].find(t => isFocused && cols(t) <= left - width(status))
  rows.push({ kind: 'buttons', key: 'head-buttons', indent: 0, buttons, runs: [...status, ...(hint ? [{ text: hint, isDim: true }] : [])] })
  return rows
}

// ── a section ────────────────────────────────────────────────────────────────

// The warning before Ask on a thing whose log can be a stranger's, longest first: the one that fits is said whole.
const warnings = (item: ServiceItem) => {
  const what = item.outsideEvent ?? 'something from outside'
  const lead = item.ask?.kind === 'actions' ? `run for ${what}` : what
  return [`${lead}: its log may hold anyone's words`, `${lead}: its log may be anyone's`, "its log may be anyone's", "log may be anyone's"]
}

const stamp = (ms: number) => `${new Date(ms).toISOString().slice(0, 16).replace('T', ' ')} UTC`

// What a pointer over an item reveals: all of it, uncut, beside the line that had to cut it.
function cardOf(item: ServiceItem, now: number, check: HealthCheck | undefined): Run[][] {
  const look = LOOK[LOOK_OF[item.state]]
  const when = item.at !== undefined ? `${stamp(item.at)}, ${ago(now - item.at)}` : ''
  const deployed = item.deployedAt !== undefined ? `deployed ${stamp(item.deployedAt)}` : ''
  const took = item.durationMs !== undefined ? `${item.isRunning ? 'so far ' : 'took '}${elapsed(item.durationMs)}` : ''
  const where = item.healthUrl ?? item.where
  const lines: Run[][] = [
    [{ text: item.name, isBold: true }, { text: ` ${item.word}`, color: item.state === 'other' ? 'inactive' : look.color }, ...(item.isProd ? [{ text: ' prod', color: LOOK.error.color }] : [])],
    ...[item.version, when, deployed, took, where && plain(where, 200), detailOf(item, now), item.uncheckedWhy].filter(Boolean).map(text => [{ text: text as string, isDim: true }]),
    ...(check ? [[{ text: check.status !== undefined ? `health: answered ${check.status} in ${check.ms ?? 0}ms, ${ago(now - check.at)}` : `health: no answer, ${check.why ?? 'none'}`, isDim: true }]] : []),
    ...(item.reason ? [[{ text: item.reason, color: item.state === 'failed' ? LOOK.error.color : undefined }]] : []),
  ]
  return lines
}

function itemRows(item: ServiceItem, input: TabInput, rowAt: number, isOpenedUp: boolean): Row[] {
  const { cells, now, motion, health } = input
  const check = item.healthUrl ? health[item.healthUrl] : undefined
  const detail = detailOf(item, now)
  // A detail line that starts with where it serves says it already.
  const shown = item.where && detail.startsWith(item.where) ? { ...item, where: undefined } : item
  const rows: Row[] = [{ kind: 'line', key: `item-${item.id}`, runs: itemRuns(shown, cells, now, motion, rowAt, check, 0), card: cardOf(item, now, check) }]
  // What the line had no room for is said below it, whether or not it is opened up: hover is never the only way.
  if (detail) rows.push({ kind: 'line', key: `detail-${item.id}`, runs: cut([{ text: `  ${detail}`, isDim: true }], cells) })
  if (!isOpenedUp) return rows
  if (item.steps?.length) rows.push({ kind: 'line', key: `steps-${item.id}`, runs: stepRuns(item.steps, cells, 2, !item.reason) })
  if (item.reason) {
    wrapWords(item.reason, Math.max(8, cells - 2), REASON_LINES).forEach((line, i) =>
      rows.push({ kind: 'line', key: `reason-${item.id}-${i}`, runs: [{ text: '  ' }, { text: line, color: item.state === 'failed' ? LOOK.error.color : undefined }] }),
    )
  }
  const isWide = cells >= 40
  const buttons: RowButton[] = [
    ...(item.ask && item.state === 'failed' ? [{ key: `ask-${item.id}`, label: isWide ? 'Ask Claude' : 'Ask', action: { kind: 'ask', item } } as RowButton] : []),
    ...(item.page ? [{ key: `copy-${item.id}`, label: isWide ? 'Copy link' : 'Copy', action: { kind: 'copy', url: item.page } } as RowButton] : []),
  ]
  // Before pressing: a log that isn't known to be the project's own can hold a stranger's words, and Claude will read it.
  if (!item.isInside && buttons.some(b => b.action.kind === 'ask')) {
    const all = warnings(item)
    const says = all.find(w => cols(w) <= cells - 4) ?? (all.at(-1) as string)
    rows.push({ kind: 'line', key: `warn-${item.id}`, runs: cut([{ text: `  ${LOOK.waiting.glyph} `, color: LOOK.waiting.color }, { text: says }], cells) })
  }
  if (item.page || buttons.length) {
    rows.push({ kind: 'buttons', key: `do-${item.id}`, indent: 2, link: item.page ? { href: item.page, label: 'page ↗' } : undefined, buttons, runs: [] })
  }
  return rows
}

export function sectionRows(s: ServiceSection, input: TabInput): Row[] {
  const { cells, now, motion, open, view } = input
  const rows: Row[] = [{ kind: 'line', key: `title-${s.id}`, runs: cut([...sectionTitle(s, view), ...sectionStatus(s, now, motion)], cells) }]
  if (s.account) rows.push({ kind: 'line', key: `account-${s.id}`, runs: cut([{ text: `as ${s.account}`, isDim: true }], cells) })
  if (s.failure) {
    const lines = wrapWords(s.failure.why, Math.max(8, cells - 2), 3)
    lines.forEach((line, i) => rows.push({ kind: 'line', key: `failure-${s.id}-${i}`, runs: [{ text: i ? '  ' : `${LOOK.error.glyph} `, color: LOOK.error.color }, { text: line }] }))
    // The last good answer stays, with its age: things, or that there were none.
    if (s.readAt !== undefined && s.items.length) rows.push({ kind: 'line', key: `stale-${s.id}`, runs: cut([{ text: `  below: what was read ${ago(now - s.readAt)}`, isDim: true }], cells) })
    else if (s.readAt !== undefined && s.unused) rows.push({ kind: 'line', key: `stale-${s.id}`, runs: cut([{ text: `  read ${ago(now - s.readAt)}: ${s.unused}`, isDim: true }], cells) })
  }
  for (const note of s.notes) rows.push({ kind: 'line', key: `note-${s.id}-${note.length}-${note.slice(0, 12)}`, runs: cut([{ text: note, isDim: true }], cells) })
  if (!s.items.length && !s.failure && s.readAt !== undefined && !s.notes.length && !s.unused) rows.push({ kind: 'line', key: `none-${s.id}`, runs: [{ text: 'nothing listed', isDim: true }] })

  const items = [...s.items].sort(byUrgency)
  const look = items.filter(needsLook)
  const healthy = items.filter(i => !needsLook(i))
  look.slice(0, ATTENTION_CAP).forEach((item, i) => rows.push(...itemRows(item, input, rows.length + i, item.state === 'failed' || item.state === 'building' || item.state === 'waiting')))
  if (look.length > ATTENTION_CAP) rows.push({ kind: 'line', key: `more-look-${s.id}`, runs: [{ text: `… ${look.length - ATTENTION_CAP} more not shown`, isDim: true }] })

  if (healthy.length === 1) rows.push(...itemRows(healthy[0] as ServiceItem, input, rows.length, false))
  else if (healthy.length > 1) {
    const isOpen = open.includes(s.id)
    const kinds = [...new Set(healthy.map(i => i.word))]
    const words = kinds.length === 1 ? (kinds[0] as string) : 'healthy'
    // A name many share (CI on every branch) is named once, with how many.
    const counts = new Map<string, number>()
    healthy.forEach(i => counts.set(i.name, (counts.get(i.name) ?? 0) + 1))
    const names = [...counts].map(([name, n]) => (n > 1 ? `${name} ×${n}` : name)).join(', ')
    const isProd = healthy.some(i => i.isProd)
    const head: Run[] = [
      { text: isOpen ? '▾ ' : '▸ ', isDim: true },
      { text: LOOK.done.glyph, color: LOOK.done.color },
      { text: ` ${healthy.length} ${words}` },
      ...(isProd ? [{ text: ' prod', color: LOOK.error.color }] : []),
      ...(isOpen ? [] : [{ text: `: ${names}`, isDim: true }]),
    ]
    rows.push({ kind: 'press', key: `fold-${s.id}`, runs: cut(head, cells), action: { kind: 'fold', section: s.id } })
    if (isOpen) {
      healthy.slice(0, HEALTHY_CAP).forEach(item => rows.push(...itemRows(item, input, rows.length, false)))
      if (healthy.length > HEALTHY_CAP) rows.push({ kind: 'line', key: `more-ok-${s.id}`, runs: [{ text: `… ${healthy.length - HEALTHY_CAP} more`, isDim: true }] })
    }
  }
  return rows
}

// ── the whole tab ────────────────────────────────────────────────────────────

/** Why Google was not asked about what the folder shows signs of, in a few words. */
const unaskedWhy = (view: ServicesView) => (!view.header.isRecorded ? 'env unrecorded' : view.header.why ? 'gcloud gave no answer' : 'no Google project for it')

/** The tab as two lists: the header, which stays put, and the sections, which scroll. */
export function tabParts(input: TabInput): { head: Row[]; body: Row[] } {
  const { view, cells } = input
  const head = headerRows(input)
  const body: Row[] = []
  // A section is quiet only when its last read found nothing of it here; a read that failed since is shown whole.
  const isQuiet = (s: ServiceSection) => Boolean(s.unused && !s.items.length && !s.failure)
  const shown = sectionOrder(view.sections.filter(s => !isQuiet(s)))
  const quiet = view.sections.filter(isQuiet)
  const unasked = view.header.isReady ? (view.header.unasked ?? []) : []
  if (view.header.isReady && !view.sections.length && !unasked.length) {
    body.push({ kind: 'blank', key: 'gap-none' })
    const text = `Nothing to watch in ${plain(view.header.folder, 48) || 'this folder'}: no firebase.json, apphosting.yaml, .vercel or workflow.`
    wrapWords(text, cells, 5).forEach((line, i) => body.push({ kind: 'line', key: `none-${i}`, runs: [{ text: line, isDim: true }] }))
  }
  for (const s of shown) {
    body.push({ kind: 'blank', key: `gap-${s.id}` })
    body.push(...sectionRows(s, input))
  }
  if (unasked.length) {
    body.push({ kind: 'blank', key: 'gap-unasked' })
    const text = `not asked, ${unaskedWhy(view)}: ${unasked.map((id: ServiceId) => titleOf(id)).join(', ')}`
    wrapWords(text, cells, 3).forEach((line, i) => body.push({ kind: 'line', key: `unasked-${i}`, runs: [{ text: line, isDim: true }] }))
  }
  if (quiet.length) {
    body.push({ kind: 'blank', key: 'gap-unused' })
    // Each says it in the provider's terms: "no runs yet" is not "not used here".
    const byWords = new Map<string, string[]>()
    for (const s of quiet) byWords.set(s.unused as string, [...(byWords.get(s.unused as string) ?? []), sectionTitle(s, view).map(r => r.text).join('')])
    const text = [...byWords].map(([words, titles]) => `${words}: ${titles.join(', ')}`).join(' · ')
    wrapWords(text, cells, 3).forEach((line, i) => body.push({ kind: 'line', key: i ? `unused-${i}` : 'unused', runs: [{ text: line, isDim: true }] }))
  }
  return { head, body }
}

/** Every row, the header's first. */
export function tabRows(input: TabInput): Row[] {
  const { head, body } = tabParts(input)
  return [...head, ...body]
}

// ── the glance ───────────────────────────────────────────────────────────────

const COUNTED: readonly ServiceItem['state'][] = ['failed', 'building', 'waiting', 'healthy', 'other']

/**
 * The tab as a glance, for the desktop app's small form of a pane, where a
 * press may not reach: the project, then one line a section, its things
 * counted by state.
 */
export function glanceRows(input: TabInput): Row[] {
  const { view, cells, now, motion } = input
  const rows: Row[] = [headerRows(input)[0] as Row]
  for (const s of sectionOrder(view.sections.filter(x => !x.unused || x.items.length || x.failure))) {
    const counts = COUNTED.map(state => ({ state, n: s.items.filter(i => i.state === state).length })).filter(c => c.n)
    const status: Run[] = s.isReading && !s.items.length
      ? [{ text: `${turning(motion, 0)} reading…`, color: LOOK.running.color }]
      : s.failure && !s.items.length
        ? [{ text: `${LOOK.error.glyph} read failed`, color: LOOK.error.color }]
        : counts.length
          ? counts.flatMap((c, i) => [...(i ? [{ text: ' ' }] : []), { text: `${glyphOf(c.state, motion, 0).text} ${c.n}`, color: glyphOf(c.state, motion, 0).color }])
          : [{ text: 'nothing listed', isDim: true }]
    const age = s.readAt !== undefined && now - s.readAt > 2 * 60_000 ? [{ text: ` · ${ago(now - s.readAt)}`, isDim: true }] : []
    // The counts first: they are what a glance is for, and a long title is cut after them.
    rows.push({ kind: 'line', key: `glance-${s.id}`, runs: cut([...status, { text: ' ' }, ...sectionTitle(s, view), ...age], cells) })
  }
  return rows
}
