// The Timeline tab's drawing: points newest first, the open one's files and
// diffs, a restore's list before it goes ahead, and what each action did.
// Every line is fit to the tab's width here, so nothing wraps by accident:
// buttons go to a second row, and notes break between words.
import type { EngineInterface, RenderElement, RenderInput, RenderNode } from 'claude-code'

import type { TimelineFile, TimelinePoint } from '../../types'
import { plain } from '../model'
import { LOOK, glyph } from '../shared/look'
import type { Look } from '../shared/look'
import type { Motion } from '../shared/motion'
import {
  DIFF_WINDOW,
  FILE_WINDOW,
  PLAN_WINDOW,
  askRestore,
  back,
  cancelRestore,
  closeAll,
  dismissCutOff,
  forkFrom,
  forkWhy,
  isRestoring,
  moveDiff,
  moveFiles,
  movePlan,
  moveSkips,
  nothingCanBe,
  pickSide,
  showDiff,
  togglePoint,
} from './flow'
import { cells, clockText, countsText, diffWindow, durationText, endingLook, fit, fitMiddle, joinFitting, planCounts, shownPath, wrapWords } from './model'
import type { Drawn } from './state'

type Pane = RenderInput<'Pane'>

const FROM_WORDS: Record<NonNullable<TimelinePoint['from']>, string> = {
  you: 'you',
  task: 'a background task',
  schedule: 'a schedule',
  peer: 'another session',
  plugin: 'a plugin',
  other: 'the engine',
}

const STATUS_LOOK: Record<TimelineFile['status'], { letter: string; color: string }> = {
  A: { letter: 'A', color: 'success' },
  D: { letter: 'D', color: 'error' },
  M: { letter: 'M', color: 'warning' },
  T: { letter: 'T', color: 'claude' },
}

const DOES_LOOK = {
  'put back': { mark: '+', color: 'success' },
  change: { mark: '~', color: 'warning' },
  remove: { mark: '−', color: 'error' },
} as const

/** A button of a row, with a shorter label for when room is short. */
type Act = { key: string; label: string; short?: string; hotkey?: string; isPrimary?: boolean; onPress: () => unknown }

// What a terminal Button takes beyond its label: `[ label ]`. Only a plain Button shows its hotkey (`1: label`).
const buttonCells = (label: string) => cells(label) + 4

/** How many of the files a restore left alone, or could not write, show at once. */
export const SKIP_WINDOW = 12

const STATUS_WORDS: Record<TimelineFile['status'], string> = { A: 'A added', D: 'D deleted', M: 'M changed', T: 'T kind changed' }

/** The whole tab, for one draw. */
export function drawTab($: EngineInterface, e: Pane, d: Drawn, motion: Motion, now: number): RenderElement {
  const { Box, Button, Code, Text } = $.ui.resolve(e)
  const width = Math.max(10, e.props.bodyColumns)
  const isNarrow = width < 44
  const surface = e.surface
  const { points, view, files, diff, plan, note, cutOff, store } = d
  // Keys show while they work: in the sidebar, only while it has the keyboard.
  const hasKeys = surface !== 'terminal' || e.props.isFocused

  // One entry per row of the tree, with its height, so the rows far from the
  // window can be drawn as blank space of the same height.
  const rows: { node: RenderNode; height: number }[] = []
  const line = (node: RenderNode, height = 1) => rows.push({ node, height })
  const say = (text: string, color?: string, indent = 0) =>
    line(
      <Text color={color} wrap="truncate">
        {fit(`${' '.repeat(indent)}${text}`, width)}
      </Text>,
    )
  const dim = (text: string, indent = 0) =>
    line(
      <Text dimColor wrap="truncate">
        {fit(`${' '.repeat(indent)}${text}`, width)}
      </Text>,
    )
  /** A note broken between words: a glyph on its first line, the rest under the words. */
  const wrapped = (text: string, color: string | undefined, indent = 0, lead = '') => {
    const lines = wrapWords(text, width - indent - cells(lead))
    lines.forEach((l, i) =>
      line(
        <Text color={color} dimColor={color === undefined} wrap="truncate">
          {fit(`${' '.repeat(indent)}${i === 0 ? lead : ' '.repeat(cells(lead))}${l}`, width)}
        </Text>,
      ),
    )
  }
  /** Buttons in as few rows as fit: full labels when they all fit, short ones otherwise. */
  const buttons = (acts: readonly Act[], indent = 0) => {
    const room = width - indent
    const total = (useShort: boolean) => acts.reduce((n, a) => n + buttonCells(useShort ? (a.short ?? a.label) : a.label) + 1, -1)
    const useShort = total(false) > room
    const rowsOf: Act[][] = [[]]
    let used = 0
    for (const a of acts) {
      const w = buttonCells(useShort ? (a.short ?? a.label) : a.label)
      const last = rowsOf.at(-1) as Act[]
      if (last.length && used + 1 + w > room) {
        rowsOf.push([a])
        used = w
      } else {
        last.push(a)
        used += (last.length > 1 ? 1 : 0) + w
      }
    }
    for (const row of rowsOf) {
      line(
        <Box gap="sm" paddingLeft={indent}>
          {row.map(a => (
            <Button
              key={a.key}
              label={fit(useShort ? (a.short ?? a.label) : a.label, Math.max(4, room - 4))}
              {...(a.hotkey ? { hotkey: a.hotkey } : {})}
              {...(a.isPrimary ? { variant: 'primary' as const } : {})}
              onPress={() => a.onPress()}
            />
          ))}
        </Box>,
      )
    }
  }
  const look = (state: Look, i = 0) => ({ g: glyph(state, motion, i), color: LOOK[state].color })
  /** Short parts (keys, a legend) joined by ` · ` on as many dim lines as they need: none is cut or dropped. */
  const partsRows = (parts: readonly string[], indent = 0) => {
    let row = ''
    for (const part of parts) {
      const next = row ? `${row} · ${part}` : part
      if (row && cells(next) > width - indent) {
        wrapped(row, undefined, indent)
        row = part
      } else row = next
    }
    // A part longer than the line breaks between its words.
    if (row) wrapped(row, undefined, indent)
  }
  /** A row that pages a list: a plain Button, which shows its key (`<: label`), its indent outside it. */
  const pager = (key: string, hotkey: string, label: string, indent: number, onPress: () => unknown) =>
    line(
      <Box paddingLeft={indent}>
        <Button key={key} plain hotkey={hotkey} label={fit(label, Math.max(4, width - indent - 3))} onPress={() => onPress()} />
      </Box>,
    )
  /**
   * Files a restore could not write or left alone, each reason said whole on
   * lines of its own with its files under it, a window of files at a time.
   */
  const reasonRows = (failed: readonly { path: string; why: string }[], skipped: readonly { path: string; why: string }[], leftWords: string, indent: number, k: string) => {
    const total = failed.length + skipped.length
    if (!total) return
    // Files that share a reason stand together, in the order the reasons first came.
    const grouped = (list: readonly { path: string; why: string }[], isFailed: boolean) => {
      const order = new Map<string, number>()
      for (const x of list) if (!order.has(x.why)) order.set(x.why, order.size)
      return [...list].sort((a, b) => (order.get(a.why) ?? 0) - (order.get(b.why) ?? 0)).map(x => ({ ...x, isFailed }))
    }
    const all = [...grouped(failed, true), ...grouped(skipped, false)]
    const from = Math.min(view.skipFrom ?? 0, Math.max(0, total - 1))
    const shown = all.slice(from, from + SKIP_WINDOW)
    if (from > 0) pager(`${k}-earlier`, ',', `↑ ${from} more files`, indent, () => moveSkips($, -SKIP_WINDOW, total))
    shown.forEach((x, i) => {
      const before = shown[i - 1]
      if (!x.isFailed && (!before || before.isFailed)) dim(leftWords, indent)
      if (!before || before.isFailed !== x.isFailed || before.why !== x.why) wrapped(`${plain(x.why, 300)}:`, x.isFailed ? 'error' : undefined, indent + 2, x.isFailed ? `${LOOK.error.glyph} ` : '')
      say(fitMiddle(shownPath(x.path), Math.max(4, width - indent - 4)), x.isFailed ? 'error' : undefined, indent + 4)
    })
    const after = total - from - shown.length
    if (after > 0) pager(`${k}-later`, '.', `↓ ${after} more files`, indent, () => moveSkips($, SKIP_WINDOW, total))
  }

  // ── the head ──
  const count = `${points.length} ${points.length === 1 ? 'point' : 'points'}`
  // A long name gives way, never the count.
  const tail = ` · ${count}`
  const size = store.state === 'ready' && store.sizeKB !== undefined ? ` · store ${sizeText(store.sizeKB)}` : ''
  const named = store.state === 'ready' ? (cells(store.name + tail + size) <= width ? store.name + tail + size : fit(store.name, Math.max(6, width - cells(tail))) + tail) : ''
  const head =
    store.state === 'ready'
      ? named
      : store.state === 'loading'
        ? 'Getting the store ready…'
        : joinFitting([count, 'no snapshots'], width)
  line(
    <Text bold wrap="truncate">
      {fit(head, width)}
    </Text>,
  )
  // The reason is the store's own: not in a repository, or in one with no work tree.
  if (store.state === 'none') wrapped(`No snapshots: ${plain(store.why, 200) || 'there is no repository here'}. Points still list each prompt and fork works, but restoring files needs snapshots.`, undefined)
  if (store.state === 'error') wrapped(`Snapshots are off: ${plain(store.why, 200)}`, 'error', 0, `${LOOK.error.glyph} `)

  // ── notices: a restore cut off, and what the last action did ──
  if (cutOff?.isLive) {
    wrapped(`Another session is restoring files in this folder (it began at ${clockText(cutOff.at, now)}). A restore here waits for it, and Claude's tools here are held until it ends.`, 'warning', 0, `${LOOK.waiting.glyph} `)
  } else if (cutOff && cutOff.elsewhere !== undefined) {
    // Another work tree's files: said, and never restored from here.
    if (cutOff.elsewhere) {
      wrapped(`A restore was cut off at ${clockText(cutOff.at, now)} in another work tree of this repository: ${plain(cutOff.elsewhere, 200)}. Files there may be part-way. The way back is in the Timeline of a session in that folder. Nothing in this folder was touched.`, 'warning', 0, `${LOOK.waiting.glyph} `)
    } else {
      wrapped(`A restore was cut off at ${clockText(cutOff.at, now)}, and its record does not say in which work tree of this repository. Files there may be part-way. The way back can't be offered here.`, 'warning', 0, `${LOOK.waiting.glyph} `)
      buttons([{ key: 'cutoff-dismiss', label: 'Set this aside', short: 'Set aside', onPress: () => dismissCutOff($, cutOff.sid) }])
    }
  } else if (cutOff) {
    wrapped(`A restore was cut off at ${clockText(cutOff.at, now)} ("${cutOff.words}"). Some files may be part-way. The point it saved first holds what was there: restore it to go back.`, 'warning', 0, `${LOOK.waiting.glyph} `)
    const point = points.find(p => p.kind === 'restore' && p.start.commit === cutOff.before)
    buttons([
      ...(point ? [{ key: 'cutoff-show', label: 'Show that point', short: 'Show it', onPress: () => togglePoint($, point.id) }] : []),
      { key: 'cutoff-dismiss', label: 'Set this aside', short: 'Set aside', onPress: () => dismissCutOff($, cutOff.sid) },
    ])
  }
  if (note) {
    const tone = note.tone === 'done' ? look('done') : note.tone === 'error' ? look('error') : look('waiting')
    wrapped(plain(note.text, 400), tone.color, 0, `${tone.g} `)
    // Each file the restore could not write or left alone, with its own reason: they differ from file to file.
    const nLeft = note.skipped?.length ?? 0
    const nListed = (note.failed?.length ?? 0) + nLeft
    reasonRows(note.failed ?? [], note.skipped ?? [], `${nLeft} left as ${nLeft === 1 ? 'it was' : 'they were'}:`, 2, 'note-left')
    const undo = note.undo ? points.find(p => p.id === note.undo) : undefined
    const forkPoint = note.forkFrom ? points.find(p => p.id === note.forkFrom) : undefined
    // The second of the two steps, offered only where it can be taken now.
    const canFork = forkPoint ? forkWhy(forkPoint, surface, motion.isWorking, d.compactedAt) === '' : false
    buttons([
      ...(undo ? [{ key: 'note-undo', label: 'Undo the restore', short: 'Undo', hotkey: 'u', onPress: () => askRestore($, undo.id, 'start') }] : []),
      ...(forkPoint && canFork ? [{ key: 'note-fork', label: 'Fork the conversation there too', short: 'Fork too', onPress: () => forkFrom($, forkPoint.id, surface) }] : []),
      { key: 'note-dismiss', label: 'Dismiss', hotkey: 'x', onPress: () => cancelRestore($) },
    ])
    // Bracketed buttons show no key of their own: said here, under them.
    partsRows([...(undo ? ['u undoes the restore'] : []), 'x dismisses this', ...(nListed > SKIP_WINDOW ? [', . more of the files'] : [])])
  }

  // ── the points ──
  if (!points.length) wrapped(store.state === 'ready' ? 'No points yet. Each prompt from here on makes one: the files before Claude works on it, and after.' : 'No points yet.', undefined)
  // The list's keys, said once where the list begins, while they work.
  else if (hasKeys) partsRows(['1–9 open or close a point', 'Tab moves', 'Enter presses'])
  if (points.length && surface === 'terminal' && e.props.scroll.bodyRows >= 18) line(<Box height={1} />)
  points.forEach((p, i) => {
    const isOpen = view.point === p.id
    const hotkey = hasKeys && i < 9 ? String(i + 1) : undefined
    const time = clockText(p.at, now)
    const state = stateOf(p)
    const g = glyph(state, motion, i)
    const mark = `${isOpen ? '▾' : '▸'} ${g} `
    const words =
      p.kind === 'restore'
        ? `restore to ${p.restoredTo ? clockText(p.restoredTo.at, now) : 'a point'}: "${plain(p.words, 200)}"`
        : plain(p.words, 200) || '(no prompt: a turn the engine began)'
    // The first nine show their key (`1: `); the rest stand three cells in, so every mark and time is in one column.
    const keyCells = hasKeys ? 3 : 0
    const room = Math.max(1, width - cells(mark) - cells(time) - 2 - keyCells)
    line(
      <Button key={`pt-${p.id}`} plain label={`${time} ${fit(words, room)}`} {...(hotkey ? { hotkey } : {})} onPress={() => togglePoint($, p.id)}>
        {hotkey || !hasKeys ? null : <Text>{'   '}</Text>}
        <Text color={LOOK[state].color}>{mark}</Text>
        <Text bold>{`${time}  `}</Text>
        <Text>{fit(words, room)}</Text>
      </Button>,
    )
    // No snapshot and no reason yet: it is being made, which is no fault.
    const hasProblem = p.kind === 'prompt' && p.start.commit === undefined && p.start.why !== undefined
    line(
      <Text dimColor={!hasProblem} color={hasProblem ? 'warning' : undefined} wrap="truncate" tabular>
        {fit(`${' '.repeat(keyCells + cells(mark))}${summaryOf(p, now, width - keyCells - cells(mark), motion.isMoving)}`, width)}
      </Text>,
    )
    if (isOpen) openRows(p, i)
  })

  function openRows(p: TimelinePoint, index: number) {
    const ind = 4
    if (p.kind === 'prompt') {
      // A turn whose end the cockpit did not see has no length to say.
      const ended = p.ending === 'running' ? 'still running' : p.ending === undefined ? 'its end was not seen' : `took ${durationText(p, now)}, ${endingLook(p.ending).word}`
      partsRows([`sent by ${FROM_WORDS[p.from ?? 'other']} at ${clockText(p.at, now)}`, ended, ...(p.extraPrompts ? [`+${p.extraPrompts} typed while it ran`] : [])], ind)
    } else {
      const to = p.restoredTo ? `${p.restoredTo.side === 'end' ? 'as Claude left them after' : 'as they were before'} the prompt of ${clockText(p.restoredTo.at, now)}` : 'to a point'
      wrapped(`Files restored ${to}. This point's snapshot is what was there before: restoring it undoes the restore. Empty folders are in no snapshot, so one the restore removed stays gone.`, undefined, ind)
    }
    if (p.movedTo) wrapped(`The session moved to ${plain(p.movedTo, 200)} during this turn. What Claude changed there is not in this point: its snapshots are of ${plain(p.root ?? 'the folder it began in', 200)} alone.`, 'warning', ind, `${LOOK.waiting.glyph} `)
    if (!p.start.commit && p.start.why === undefined) wrapped('The snapshot of the files as it began is being made…', 'claude', ind, `${glyph('running', motion)} `)
    else if (!p.start.commit) wrapped(`No snapshot when it began: ${plain(p.start.why ?? 'none was made', 160)}.`, 'warning', ind, `${LOOK.waiting.glyph} `)
    // While a restore is listed, written or awaits its second press, its list stands in for the actions.
    if (plan && plan.pointId === p.id) {
      planRows(p, ind)
      return backRow(ind)
    }
    actionRows(p, ind)
    backRow(ind)
    // With no snapshot to start from there is nothing to list: the line above says why.
    if (!p.start.commit) return
    if (p.kind === 'prompt') sideRows(p, ind)
    fileRows(ind)
    if ((view.side ?? 'claude') === 'between' && points[index + 1]?.hadBackground) wrapped('Subagents or commands still ran after the turn before, so some of these changes may be theirs.', undefined, ind)
  }

  /** The way out of what is open, in the open point's own rows: its key shows on it. */
  function backRow(ind: number) {
    line(
      <Box paddingLeft={ind}>
        <Button key="back" plain hotkey="b" label={view.file !== undefined ? 'Back to the files' : 'Back to the list'} onPress={() => (view.file !== undefined ? back($) : closeAll($))} />
      </Box>,
    )
  }

  function actionRows(p: TimelinePoint, ind: number) {
    const canEnd = p.kind === 'prompt' && p.end?.commit !== undefined && p.end.commit !== p.start.commit
    const block = p.kind === 'prompt' ? forkWhy(p, surface, motion.isWorking, d.compactedAt, e.props.isPromptCovered === true) : ''
    const acts: Act[] = []
    if (p.start.commit) {
      acts.push(
        p.kind === 'restore'
          ? { key: 'act-restore', label: 'Undo this restore', short: 'Undo', hotkey: 'r', onPress: () => askRestore($, p.id, 'start') }
          : { key: 'act-restore', label: 'Restore files to here', short: 'Restore', hotkey: 'r', onPress: () => askRestore($, p.id, 'start') },
      )
    }
    if (canEnd) acts.push({ key: 'act-restore-end', label: 'Restore as Claude left them', short: 'As Claude left', hotkey: 'e', onPress: () => askRestore($, p.id, 'end') })
    if (p.kind === 'prompt') acts.push({ key: 'act-fork', label: block ? `Fork: ${block}` : 'Fork the conversation from here', short: block ? `Fork: ${block}` : 'Fork', hotkey: 'f', onPress: () => forkFrom($, p.id, surface) })
    if (acts.length) buttons(acts, ind)
    // Bracketed buttons show no key of their own: said here, under them.
    partsRows(
      [
        ...(p.start.commit ? [p.kind === 'restore' ? 'r undoes this restore' : 'r restores'] : []),
        ...(canEnd ? ['e restores as Claude left them'] : []),
        ...(p.kind === 'prompt' ? ['f forks'] : []),
      ],
      ind,
    )
    const waits = motion.isWorking ? "Claude's turn" : d.shells.length ? `${d.shells.length} background ${d.shells.length === 1 ? 'command' : 'commands'}` : ''
    if (waits && p.start.commit) wrapped(`Restoring waits for ${waits} to end.`, undefined, ind)
  }

  function sideRows(p: TimelinePoint, ind: number) {
    const side = view.side ?? 'claude'
    const room = width - ind
    // As room runs out the name shortens, then the lines go: the count of files stays.
    const pick = (which: 'claude' | 'between', words: string, short: string, counts: TimelinePoint['claude']) => {
      const mark = side === which ? '●' : '○'
      const few = counts ? `${counts.files} ${counts.files === 1 ? 'file' : 'files'}` : ''
      const forms = counts ? [`${mark} ${words}: ${countsText(counts)}`, `${mark} ${short}: ${countsText(counts)}`, `${mark} ${short}: ${few}`] : [`${mark} ${words}`]
      return forms.find(f => cells(f) <= room - 3) ?? (forms.at(-1) as string)
    }
    const turn = pick('claude', "Claude's turn", 'Claude', p.claude)
    const before = pick('between', 'Before it', 'Before', p.between)
    const both = cells(turn) + cells(before) + 8
    const Side = (props: { k: string; hotkey: string; label: string; which: 'claude' | 'between' }) => (
      <Button key={props.k} plain hotkey={props.hotkey} label={fit(props.label, room - 3)} onPress={() => pickSide($, props.which)} />
    )
    if (both > width - ind) {
      line(<Box paddingLeft={ind}>{Side({ k: 'side-claude', hotkey: 'c', label: turn, which: 'claude' })}</Box>)
      line(<Box paddingLeft={ind}>{Side({ k: 'side-between', hotkey: 'w', label: before, which: 'between' })}</Box>)
    } else {
      line(
        <Box gap="md" paddingLeft={ind}>
          {Side({ k: 'side-claude', hotkey: 'c', label: turn, which: 'claude' })}
          {Side({ k: 'side-between', hotkey: 'w', label: before, which: 'between' })}
        </Box>,
      )
    }
  }

  function fileRows(ind: number) {
    if (!files) return
    if (files.state === 'loading') return say(`${glyph('running', motion)} Listing files…`, 'claude', ind)
    // No list yet or none to make is no fault; a list that failed is one.
    if (files.state === 'error') return files.isNone ? wrapped(`No list: ${plain(files.why, 200)}.`, 'inactive', ind, `${LOOK.idle.glyph} `) : wrapped(`The list could not be read: ${plain(files.why, 200)}.`, 'error', ind, `${LOOK.error.glyph} `)
    const total = files.changes.length
    if (!total) dim('No file changed.', ind)
    const from = Math.min(view.fileFrom ?? 0, Math.max(0, total - 1))
    const shown = files.changes.slice(from, from + FILE_WINDOW)
    if (from > 0) pager('files-earlier', '<', `↑ ${from} more files`, ind, () => moveFiles($, -FILE_WINDOW))
    for (const f of shown) {
      const lk = STATUS_LOOK[f.status]
      const tail = f.isBinary ? ' binary' : ` +${f.added} −${f.removed}`
      const isShown = view.file === f.path
      const room = Math.max(4, width - ind - 2 - cells(tail))
      const name = fitMiddle(shownPath(f.path), room)
      line(
        <Button key={`file-${f.path}`} plain label={`${lk.letter} ${name}${tail}`} onPress={() => showDiff($, f.path)}>
          <Text>{' '.repeat(ind)}</Text>
          <Text color={lk.color}>{`${isShown ? '▾' : lk.letter} `}</Text>
          <Text>{name}</Text>
          <Text dimColor>{tail}</Text>
        </Button>,
      )
      if (isShown) diffRows(ind + 2)
    }
    const after = total - from - shown.length
    if (after > 0) pager('files-later', '>', `↓ ${after} more files`, ind, () => moveFiles($, FILE_WINDOW))
    // What the letters mean, for those in this list.
    if (total) partsRows((['A', 'D', 'M', 'T'] as const).filter(s => files.changes.some(f => f.status === s)).map(s => STATUS_WORDS[s]), ind)
    if (files.leftOut.length) {
      const first = files.leftOut.slice(0, 3).map(([path, why]) => `${shownPath(path)} (${why})`)
      wrapped(`Not in its snapshot, and never restored: ${first.join(', ')}${files.leftOut.length > 3 ? `, and ${files.leftOut.length - 3} more` : ''}.`, undefined, ind)
    }
    if (files.nested.length) wrapped(`Left alone, as repositories of their own: ${files.nested.slice(0, 3).map(shownPath).join(', ')}${files.nested.length > 3 ? `, and ${files.nested.length - 3} more` : ''}.`, undefined, ind)
  }

  function diffRows(ind: number) {
    if (!diff) return
    if (diff.state === 'loading') return say(`${glyph('running', motion)} Reading the diff…`, 'claude', ind)
    if (diff.state === 'error') return wrapped(`No diff: ${plain(diff.why, 200)}.`, 'error', ind, `${LOOK.error.glyph} `)
    if (diff.isBinary) return dim('A binary file: no lines to show.', ind)
    if (!diff.lines.length) return dim('No line changed: only its mode or its kind.', ind)
    const total = diff.lines.length
    const from = Math.min(view.diffFrom ?? 0, Math.max(0, total - 1))
    const to = Math.min(total, from + DIFF_WINDOW)
    const source = diffWindow(diff.lines, from, DIFF_WINDOW)
    if (total > DIFF_WINDOW || diff.isCut) dim(`lines ${from + 1}–${to} of ${total}${diff.isCut ? ', cut: too long to keep whole' : ''}`, ind)
    line(
      <Box paddingLeft={ind}>
        <Code source={source} format="diff" wrap="truncate-end" />
      </Box>,
      source.split('\n').length,
    )
    buttons(
      [
        ...(from > 0 ? [{ key: 'diff-earlier', label: 'Earlier lines', short: 'Earlier', hotkey: '[', onPress: () => moveDiff($, -DIFF_WINDOW) }] : []),
        ...(to < total ? [{ key: 'diff-later', label: 'Later lines', short: 'Later', hotkey: ']', onPress: () => moveDiff($, DIFF_WINDOW) }] : []),
      ],
      ind,
    )
    if (total > DIFF_WINDOW) partsRows(['[ ] earlier or later lines'], ind)
  }

  function planRows(p: TimelinePoint, ind: number) {
    if (!plan) return
    // Shown as under way, but no job of this copy of the cockpit runs it: a reload cut it off.
    if (plan.state !== 'ready' && !isRestoring()) {
      wrapped('The cockpit reloaded while this restore was under way. Close this to see what became of it.', 'warning', ind, `${LOOK.waiting.glyph} `)
      return buttons([{ key: 'plan-cancel', label: 'Close', hotkey: 'n', onPress: () => cancelRestore($) }], ind)
    }
    if (plan.state === 'making') return say(`${glyph('running', motion)} Listing what a restore would change…`, 'claude', ind)
    if (plan.state === 'writing') {
      const pct = plan.total ? Math.round((plan.done / plan.total) * 100) : 0
      return line(
        <Text color="claude" wrap="truncate" tabular>
          {fit(`${' '.repeat(ind)}${glyph('running', motion)} Restoring: ${plan.done} of ${plan.total} written (${pct}%)…`, width)}
        </Text>,
      )
    }
    const c = planCounts(plan.items)
    const to = p.kind === 'restore' ? 'as they were before this restore' : plan.side === 'end' ? 'as Claude left them' : 'as they were before this prompt'
    wrapped(`Restore files ${to}?`, 'warning', ind)
    if (plan.isRemade) wrapped('The files changed after the first list, so this one was made again.', 'warning', ind, `${LOOK.waiting.glyph} `)
    const parts = [...(c.putBack ? [`put back ${c.putBack}`] : []), ...(c.change ? [`change ${c.change}`] : []), ...(c.remove ? [`remove ${c.remove}`] : [])]
    // Where the counts don't fit one line, or the list below shows marks alone: a line each,
    // what would be removed first, each with its mark. No count is ever the part cut away.
    const marked = [...(c.remove ? [`${DOES_LOOK.remove.mark} remove ${c.remove}`] : []), ...(c.change ? [`${DOES_LOOK.change.mark} change ${c.change}`] : []), ...(c.putBack ? [`${DOES_LOOK['put back'].mark} put back ${c.putBack}`] : [])]
    if (plan.items.length && !isNarrow && cells(parts.join(' · ')) <= width - ind) dim(parts.join(' · '), ind)
    else if (plan.items.length) for (const m of marked) dim(m, ind)
    // Files that differ and are all left alone are not "as the snapshot has them".
    else wrapped(plan.skipped.length ? nothingCanBe(plan.skipped.length) : 'Nothing would change: the files are as that snapshot has them.', undefined, ind)
    // Every line can be reached before the second press, what would be removed first.
    const order = { remove: 0, change: 1, 'put back': 2 } as const
    const listed = [...plan.items].sort((a, b) => order[a.does] - order[b.does])
    const first = Math.min(view.planFrom ?? 0, Math.max(0, listed.length - 1))
    const shown = listed.slice(first, first + PLAN_WINDOW)
    if (first > 0) pager('plan-earlier', '<', `↑ ${first} more of the list`, ind, () => movePlan($, -PLAN_WINDOW))
    for (const item of shown) {
      const lk = DOES_LOOK[item.does]
      const word = isNarrow ? '' : `  ${item.does}`
      line(
        <Text wrap="truncate">
          <Text>{' '.repeat(ind)}</Text>
          <Text color={lk.color}>{`${lk.mark} `}</Text>
          <Text>{fitMiddle(shownPath(item.path), Math.max(4, width - ind - 2 - cells(word)))}</Text>
          <Text dimColor>{word}</Text>
        </Text>,
      )
    }
    const later = listed.length - first - shown.length
    if (later > 0) pager('plan-later', '>', `↓ ${later} more of the list`, ind, () => movePlan($, PLAN_WINDOW))
    reasonRows([], plan.skipped, `${plan.skipped.length} left as ${plan.skipped.length === 1 ? 'it is' : 'they are'}:`, ind, 'plan-left')
    if (plan.items.length) wrapped("What's there now is saved first, as a point of its own. The conversation stays as it is, and Claude is told which files changed.", undefined, ind)
    // git holds files, not folders: said before the press, where a folder may go.
    if (plan.items.some(i => i.does !== 'change')) wrapped('A folder left empty is removed with its files, and empty folders are in no snapshot: none is kept or put back.', undefined, ind)
    buttons(
      [
        ...(plan.items.length
          ? [{ key: 'plan-go', label: `Restore ${plan.items.length} ${plan.items.length === 1 ? 'file' : 'files'}`, hotkey: 'r', isPrimary: true, onPress: () => askRestore($, p.id, plan.side) }]
          : []),
        { key: 'plan-cancel', label: 'Cancel', hotkey: 'n', onPress: () => cancelRestore($) },
      ],
      ind,
    )
    partsRows(planKeys(plan), ind)
  }

  // Draw what is in view: rows far from the window are blank space of the
  // same height, so the tree keeps its size and its place when scrolled.
  const { offset, bodyRows } = e.props.scroll
  const isNear = (top: number, h: number) => top + h >= offset - bodyRows && top <= offset + bodyRows * 2
  const drawn: RenderNode[] = []
  let y = 0
  let blank = 0
  for (const r of rows) {
    if (isNear(y, r.height)) {
      if (blank) drawn.push(<Box height={blank} />)
      blank = 0
      drawn.push(r.node)
    } else blank += r.height
    y += r.height
  }
  if (blank) drawn.push(<Box height={blank} />)
  // `mono`: the desktop draws in a proportional face otherwise, where an
  // indent made of spaces and a width counted in cells are not what is drawn.
  return (
    <Box flexDirection="column" mono>
      {drawn}
    </Box>
  )
}

/** The keys of a restore's list, said under its buttons: only those whose button is drawn. */
function planKeys(plan: NonNullable<Drawn['plan']>): string[] {
  // Under way: nothing to press until it is done. Cut off by a reload: one button closes it.
  if (plan.state !== 'ready') return isRestoring() ? [] : ['n closes']
  return [...(plan.items.length ? ['r goes ahead'] : []), 'n cancels', ...(plan.skipped.length > SKIP_WINDOW ? [', . more of the files left'] : [])]
}

function stateOf(p: TimelinePoint): Look {
  if (p.kind === 'prompt') return endingLook(p.ending).state
  if (p.restoreState === 'cut-off') return 'waiting'
  if (p.restoreState === 'partial') return 'error'
  return p.ending === 'running' ? 'running' : 'done'
}

/** The point's second line: how long, how it ended, what changed, as much as fits. */
function summaryOf(p: TimelinePoint, now: number, room: number, isMoving: boolean): string {
  if (p.kind === 'restore') {
    const state = p.restoreState === 'cut-off' ? 'cut off before it finished' : p.restoreState === 'partial' ? 'some files failed' : p.ending === 'running' ? 'restoring' : 'restored'
    const few = p.claude ? `${p.claude.files} ${p.claude.files === 1 ? 'file' : 'files'}` : ''
    return [...(p.claude ? [`${state} · ${countsText(p.claude)}`, `${state} · ${few}`] : []), state].find(t => cells(t) <= room) ?? fit(state, room)
  }
  // A running count is shown only while something redraws it (the motion clock, with `effects` on):
  // a number nothing keeps true would stand still and be wrong. The row above says when it began.
  const word = p.ending === undefined ? 'end not seen' : endingLook(p.ending).word
  const time = p.ending === 'running' ? (isMoving ? `${durationText(p, now)} working` : 'working') : p.ending === undefined ? word : `${durationText(p, now)} ${word}`
  // A missing snapshot is said first, with its reason where there is room.
  const missing = !p.start.commit ? (p.start.why ? 'no snapshot' : 'snapshot being made') : p.ending !== 'running' && p.end?.why && !p.claude ? 'no end snapshot' : ''
  const why = !p.start.commit ? p.start.why : p.end?.why
  const said = missing && why && cells(`${time} · ${missing}: ${why}`) <= room ? `${missing}: ${why}` : missing
  // Where the two don't fit, the missing snapshot is the one said: its color alone would say nothing.
  const lead = said && cells(`${time} · ${said}`) > room ? [said] : [time, ...(said ? [said] : [])]
  if (!p.claude?.files) return joinFitting([...lead, ...(p.claude ? ['no file changed'] : []), ...(p.between?.files ? [`before it ${countsText(p.between)}`] : [])], room)
  // As room runs out: first "before it" goes, then the word "Claude", then the
  // turn's length, and only then the lines. What changed outlasts how long it took.
  const c = p.claude
  const full = countsText(c)
  const few = `${c.files} ${c.files === 1 ? 'file' : 'files'}`
  const first = said ? [said] : []
  const tries = [
    [...lead, `Claude ${full}`, ...(p.between?.files ? [`before it ${countsText(p.between)}`] : [])],
    [...lead, `Claude ${full}`],
    [...lead, full],
    [...first, full, word],
    [...lead, few],
    [...first, few, word],
    [...first, full],
  ]
  return tries.map(t => t.join(' · ')).find(t => cells(t) <= room) ?? joinFitting([...first, few], room)
}

const sizeText = (kb: number) => (kb >= 1024 * 1024 ? `${(kb / 1024 / 1024).toFixed(1)} GB` : kb >= 1024 ? `${Math.round(kb / 1024)} MB` : `${kb} KB`)

/** A glance for the desktop app's small widget: how many points, and the newest. */
export function drawGlance($: EngineInterface, e: Pane, d: Drawn, now: number): RenderElement {
  const { Box, Text } = $.ui.resolve(e)
  const newest = d.points[0]
  const width = Math.max(10, e.props.bodyColumns)
  return (
    <Box flexDirection="column">
      <Text bold wrap="truncate">
        {fit(`Timeline · ${d.points.length} ${d.points.length === 1 ? 'point' : 'points'}`, width)}
      </Text>
      <Text dimColor wrap="truncate">
        {fit(newest ? `${clockText(newest.at, now)} ${plain(newest.words, 80)}` : 'No points yet.', width)}
      </Text>
    </Box>
  )
}
