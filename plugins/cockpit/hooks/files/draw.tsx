// The Files tab as drawn: the branch and git's counts, two switches, the tree
// (only the rows in view, the rest held by blank space of the same height),
// and the file chosen, below the tree where there is room, else in its place.
import type { EngineInterface, RenderElement, RenderInput } from 'claude-code'

import type { FilesActivity, FilesGit, FilesPreview, FilesStatus } from '../../types'
import { plain } from '../model'
import { BRANCH, iconsFor } from '../shared/icons'
import type { IconSet } from '../shared/icons'
import { LOOK, glyph } from '../shared/look'
import { readMotion } from '../shared/motion'
import { PANE } from '../shared/tabs'
import { closePreview, pagePreview, pressCopy, pressEdit, pressMention, pressOpen, pressRow, refreshAll, toggleTouched } from './actions'
import type { Row, Seg } from './model'
import {
  ACTIVITY_KEEP,
  activityWords,
  ago,
  buildTree,
  bytes,
  cellWidth,
  countStatus,
  countWords,
  coverSeen,
  cutEnd,
  cutMiddle,
  displayName,
  drawRanges,
  fitImage,
  gitFor,
  gitLook,
  iconOf,
  isUpstreamGone,
  keyOf,
  rowSegments,
  trimSegs,
  wrapCells,
} from './model'
import { readCellPixels, readFiles } from './state'

/** The rows above the tree: the branch, git's counts, the switches. */
const HEAD_ROWS = 3

/** Said under the header of a repository that is not the session's, where the tab switched filters off: its own, and with an extension of git-lfs's the person's too. */
function filtersNote(status: FilesStatus | null, width: number): string[] {
  const off = status?.kind === 'repo' ? (status.filtersOff ?? []) : []
  if (!off.length) return []
  const names = off.slice(0, 3).map(n => displayName(n)).join(', ') + (off.length > 3 ? ` and ${off.length - 3} more` : '')
  return wrapCells(said(`Not the session's repository: filters are off here (${names}). A file one of them rewrites may read as changed.`), width, 5)
}

// What the switches take on a terminal, which draws a hotkey before its label (`t: `).
// What the open, edit, copy and mention buttons take beside the paging at 60 columns and up.
const ACTION_CELLS = 'o: reveal  e: edit  c: copy path  m: mention  '.length
const SWITCH_CELLS = { wide: 'r: ↻ refresh'.length + 3 + 't: ○ touched only'.length, narrow: 'r: ↻'.length + 1 + 't: ○ touched'.length }

type Out = RenderElement

const styled = (s: Seg) => ({
  ...(s.color ? { color: s.color } : {}),
  ...(s.isDim ? { dimColor: true } : {}),
  ...(s.isBold ? { bold: true } : {}),
  ...(s.isStrike ? { strikethrough: true } : {}),
  ...(s.isUnderline ? { underline: true } : {}),
})

/** Words from outside (git, the disk, a program) as they may be drawn: plain, no credential. */
// Covered first and cleaned after: cleaning would split a key that an unseen character is hidden in, and no shape fits a half.
const said = (text: string) => plain(coverSeen(text), 400)

/** Where the lines shown stand in the file, in the most words that fit. */
function whereIn(from: number, to: number, total: number, change: number | undefined, room: number): string {
  const forms = [`lines ${from}–${to} of ${total}${change ? ` · first change ${change}` : ''}`, `lines ${from}–${to} of ${total}`, `${from}–${to} of ${total}`, `${from}–${to}`]
  return forms.find(f => cellWidth(f) <= room) ?? cutEnd(forms[forms.length - 1]!, room)
}

/** How long ago, as words: `just now`, `3m ago`. */
const agoWords = (ms: number) => (ago(ms) === 'now' ? 'just now' : `${ago(ms)} ago`)

const textSeg = (text: string, color?: string, more: Partial<Seg> = {}): Seg => ({ text, ...(color ? { color } : {}), ...more })

/** Segments laid out to a width: those on the left, then those on the right, flush. */
function spread(left: Seg[], right: Seg[], width: number): Seg[] {
  const leftCells = left.reduce((n, s) => n + cellWidth(s.text), 0)
  const rightCells = right.reduce((n, s) => n + cellWidth(s.text), 0)
  // The right side gives way first: it says less than what it would push out.
  if (!right.length || leftCells + 1 + rightCells > width) return trimSegs(left, width)
  return [...left, { text: ' '.repeat(width - leftCells - rightCells) }, ...right]
}

function branchLine(s: { status: FilesStatus | null; rootName: string; isReading: boolean; now: number; icons: IconSet }, width: number): Seg[] {
  const { status } = s
  const age: Seg[] = s.isReading ? [textSeg('reading…', 'inactive')] : status ? [textSeg(agoWords(s.now - status.at), 'inactive')] : []
  const name = textSeg(s.rootName, undefined, { isBold: true })
  if (!status) return spread([name, textSeg(' · reading git…', 'inactive')], [], width)
  if (status.kind === 'failed') return spread([textSeg(`${LOOK.error.glyph} `, LOOK.error.color), textSeg(`git gave no answer: ${said(status.why ?? 'unknown')}`, 'error')], age, width)
  if (status.kind === 'none') return spread([name, textSeg(' · not a git repository', 'inactive')], age, width)
  // A branch name may hold a direction mark, which git allows.
  const branch = displayName(status.branch)
  const track: Seg[] = []
  if (!status.commit) track.push(textSeg(' · no commits yet', 'inactive'))
  if (status.ahead) track.push(textSeg(` ↑${status.ahead}`, 'success'))
  if (status.behind) track.push(textSeg(` ↓${status.behind}`, 'warning'))
  if (isUpstreamGone(status)) track.push(textSeg(' · upstream gone', 'warning'))
  const trackCells = track.reduce((n, t) => n + cellWidth(t.text), 0)
  const ageCells = age.reduce((n, t) => n + cellWidth(t.text), 0)
  // A long branch name gives way in its middle: how far ahead and behind says more than its tail does.
  const room = Math.max(8, width - 2 - trackCells - (ageCells ? ageCells + 1 : 0))
  const shownBranch = cutMiddle(branch, room)
  const head: Seg[] = status.branch
    ? [textSeg(`${BRANCH[s.icons]} `, 'suggestion'), textSeg(shownBranch, 'suggestion')]
    : [textSeg(`${BRANCH[s.icons]} `, 'warning'), textSeg(cutMiddle(`detached at ${status.commit || 'nothing'}`, room), 'warning')]
  const left = cellWidth(s.rootName) + 4 + cellWidth(branch) + trackCells < width - 10 ? [name, textSeg('  '), ...head, ...track] : [...head, ...track]
  return spread(left, age, width)
}

function countLine(status: FilesStatus | null, width: number): Seg[] {
  if (!status) return [textSeg('', 'inactive')]
  if (status.kind === 'failed') return [textSeg(cutEnd('Status unknown: no git marks are shown.', width), 'warning')]
  if (status.kind === 'none') return [textSeg(cutEnd('Showing the folder as it is.', width), 'inactive')]
  const n = countStatus(status.files)
  const total = Object.keys(status.files).length + status.dropped
  if (!total) return [textSeg(`${LOOK.done.glyph} `, LOOK.done.color), textSeg('clean', 'success')]
  const more = status.dropped ? [textSeg(` and ${status.dropped.toLocaleString('en-US')} more`, 'inactive')] : []
  for (const size of ['long', 'short', 'tiny'] as const) {
    // The narrowest form counts what was not kept in its one number, so a cut never hides it.
    const words = size === 'tiny' ? countWords(n, size, status.dropped) : countWords(n, size)
    const segs = [...words.map((w, i) => textSeg(`${i ? ' · ' : ''}${w.text}`, w.color)), ...(size === 'tiny' ? [] : more)]
    if (size === 'tiny' || segs.reduce((x, s) => x + cellWidth(s.text), 0) <= width) return trimSegs(segs, width)
  }
  return []
}

/** What stands under a preview's title. The status and the activity are the file's own, whether or not its row is drawn. */
function previewFacts(p: FilesPreview | null, git: FilesGit | undefined, activity: FilesActivity | undefined, now: number): string[] {
  const facts: string[] = []
  if (p?.size !== undefined && p.kind !== 'gone' && p.kind !== 'deleted' && p.kind !== 'folder') facts.push(bytes(p.size))
  if (p?.mtimeMs) facts.push(`changed ${agoWords(now - p.mtimeMs)}`)
  if (git) facts.push(gitLook(git, git.from ? displayName(git.from) : '').word)
  if (activity) facts.push(`${activityWords(activity, now, 'long')}${activity.command ? `: ${activity.command}` : ''}`)
  return facts
}

/** Where a file that is not on disk still is, from git's letters: the last commit has it only if it was ever committed. */
function stillIn(git: FilesGit | undefined): string {
  const x = git?.xy[0]
  if (x === 'A') return 'It was added and never committed: only the index has it.'
  if (x === 'R' || x === 'C') return `It was ${x === 'R' ? 'renamed' : 'copied'}${git?.from ? ` from ${displayName(git.from)}` : ''} and never committed under this name: only the index has it.`
  return 'The last commit still has it.'
}

/** Lines for a preview that is no text: why, in words. */
function previewWords(p: FilesPreview, icons: IconSet, git?: FilesGit): { text: string; color: string }[] {
  const said = (text: string, color = 'inactive') => ({ text, color })
  switch (p.kind) {
    case 'guarded':
      return [said(`${iconOf({ key: '', path: '', depth: 0, kind: 'file', label: '', guard: 'x' }, icons)} Not shown: ${p.why ?? 'it is guarded'}.`, 'warning'), said('It is never previewed here, nor offered for a mention.')]
    case 'binary':
      return [said(`${p.type ? p.type[0]!.toUpperCase() + p.type.slice(1) : 'Binary file'}${p.size !== undefined ? `, ${bytes(p.size)}` : ''}: not text${p.why ? `, ${p.why}` : ''}.`)]
    case 'huge':
      return [said(`Too large to preview here: ${bytes(p.size ?? 0)}, past the 4 MB a read can hold.`, 'warning')]
    case 'empty':
      return [said('Empty: 0 bytes.')]
    case 'gone':
      return [said(`${LOOK.error.glyph} Gone: it was removed after the tree was read.`, 'error')]
    case 'deleted':
      return [said(`Deleted: not on disk. ${stillIn(git)}`, 'error')]
    case 'outside':
      // A link whose target is not there leads nowhere, inside the folder or out of it: it is not said to lead outside.
      if (p.why === 'nowhere') return [said("Not shown: it is a link, and what it leads to isn't there or can't be looked at.", 'warning')]
      return [said(`Not shown: it leads outside the folder, to ${p.why ?? 'somewhere else'}.`, 'warning')]
    case 'folder':
      return [said(`A link to the folder ${p.why ?? ''}: links are not followed.`)]
    case 'failed':
      return [said(`${LOOK.error.glyph} Could not read it: ${p.why ?? 'no reason given'}.`, 'error')]
    default:
      return []
  }
}

export async function drawFiles($: EngineInterface, e: RenderInput<'Pane'>): Promise<Out> {
  const { Box, Text, Button, Code, Image } = $.ui.resolve(e)
  const s = await readFiles($)
  const [now, icons] = await Promise.all([$.clock.now(), iconsFor($, e.surface)])
  const width = Math.max(16, e.props.bodyColumns)
  const height = Math.max(6, e.props.scroll.bodyRows)
  const isRunning = s.activity.some(a => a.running.length)
  // The frame is read only while something runs, so a still tab is not drawn six times a second.
  const motion = isRunning ? await readMotion($) : { frame: 0, isMoving: false, isWorking: false }

  // A Text takes no key: the engine finds it by its words.
  const line = (segs: Seg[], _key?: string) => (
    <Text wrap="truncate-end">
      {segs.map(seg => (
        <Text {...styled(seg)}>{seg.text}</Text>
      ))}
    </Text>
  )

  if (!s.root) {
    return (
      <Box flexDirection="column">
        {line([textSeg(cutEnd('Reading the folder…', width), 'inactive')])}
      </Box>
    )
  }
  const r = s.root
  const rootName = displayName(r.root.slice(r.root.lastIndexOf('/') + 1) || r.root)
  const tree = buildTree({
    listings: s.listings,
    status: s.status,
    folds: s.folds,
    home: r.home,
    activity: s.activity,
    isTouchedOnly: s.view.isTouchedOnly,
    isCaseless: r.isCaseless,
    reading: s.load.folders,
    now,
  })
  const isReading = s.load.isStatus || s.load.folders.length > 0
  const header = [branchLine({ status: s.status, rootName, isReading, now, icons }, width), countLine(s.status, width)]

  // A minimized pane on the desktop: what reads at a glance.
  if (e.props.placement === 'widget') {
    const working = s.activity.find(a => a.running.length)
    return (
      <Box flexDirection="column" mono>
        {header.map((h, i) => line(h, `head-${i}`))}
        {working ? line(trimSegs([textSeg(`${glyph('running', motion)} `, 'claude'), textSeg(`${activityWords(working, now, 'long', displayName(working.path))}`, 'claude')], width)) : null}
      </Box>
    )
  }

  const isNarrow = width < 40
  const switches = (
    <Box key="switches" gap={isNarrow ? 'sm' : 'md'}>
      <Button key="touched" hotkey="t" plain onPress={() => toggleTouched($)}>
        <Text color={s.view.isTouchedOnly ? 'claude' : 'inactive'}>{s.view.isTouchedOnly ? '◉' : '○'}</Text>
        {isNarrow ? ' touched' : ' touched only'}
      </Button>
      <Button key="refresh" hotkey="r" plain onPress={() => refreshAll($)}>
        {isNarrow ? '↻' : '↻ refresh'}
      </Button>
      {s.view.isTouchedOnly ? <Text color="inactive">{cutEnd(`${tree.hidden.toLocaleString('en-US')} hidden`, Math.max(0, width - SWITCH_CELLS[isNarrow ? 'narrow' : 'wide'] - 1))}</Text> : null}
    </Box>
  )

  // Where the file chosen goes. With room, beside the tree: below it in a
  // terminal, whose tree scrolls in a box of its own, and above it elsewhere,
  // where the whole pane scrolls and a long tree would push it out of reach.
  // Without room, in the tree's place.
  const chosenKey = s.view.chosen ? keyOf(s.view.chosen, r.isCaseless) : undefined
  // Looked up by the path, not on a drawn row: folded away, the file is still modified and was still read.
  const files = s.status?.kind === 'repo' ? s.status.files : undefined
  const chosenGit = files && s.view.chosen ? gitFor(files, r.isCaseless, s.view.chosen) : undefined
  const chosenActivity = chosenKey ? s.activity.find(a => keyOf(a.path, r.isCaseless) === chosenKey) : undefined
  const hasPreview = Boolean(s.view.chosen)
  const isBeside = hasPreview && height >= 26
  const isAbove = isBeside && e.surface !== 'terminal'
  const filtersOff = filtersNote(s.status, width)
  // A blank row before the tree, where there is height for one.
  const gapRows = e.surface === 'terminal' && height >= 18 ? 1 : 0
  const headRows = HEAD_ROWS + filtersOff.length + gapRows
  const previewRows = !hasPreview ? 0 : isBeside ? Math.max(10, Math.min(Math.floor(height * 0.5), height - headRows - 6)) : height - headRows
  const treeRows = Math.max(1, height - headRows - previewRows)

  // `isStart`: where the focus ring starts when the tab gets the keyboard.
  function rowView(row: Row, index: number, isStart: boolean) {
    const isChosen = chosenKey !== undefined && row.kind !== 'dir' && keyOf(row.path, r.isCaseless) === chosenKey
    const segs = rowSegments(row, {
      width,
      icons,
      now,
      frame: motion.isMoving ? motion.frame : undefined,
      spinner: glyph('running', motion, index),
      isChosen,
    })
    if (row.kind === 'note' || row.kind === 'more') return line(segs, row.key)
    return (
      <Button key={row.key} {...(isStart ? { autoFocus: true as const } : {})} plain onPress={() => pressRow($, row).then(() => (isFile(row) ? showPreview() : undefined))}>
        {segs.map(seg => (
          <Text {...styled(seg)}>{seg.text}</Text>
        ))}
      </Button>
    )
  }

  // Off the terminal the whole pane scrolls, and the preview stands above the
  // tree: chosen from far down a long tree it would open out of view, so the
  // pane is asked to show its start. A surface that moves no window says no, and nothing is lost.
  const isFile = (row: Row) => row.kind === 'file' || row.kind === 'link' || row.kind === 'gone'
  const showPreview = () =>
    e.surface === 'terminal' ? undefined : $.ui.scroll({ to: 'start', in: PANE }).then(
      () => undefined,
      () => undefined,
    )

  function treeView() {
    const rows = tree.rows
    if (!rows.length) {
      const empty = s.view.isTouchedOnly ? 'Nothing read, edited or changed yet.' : s.listings[keyOf('', r.isCaseless)] ? 'This folder is empty.' : 'reading…'
      return [line([textSeg(cutEnd(empty, width), 'inactive')], 'empty')]
    }
    // The pane's window over the tree: in a terminal it counts the rows of the
    // box that scrolls; elsewhere the whole pane's, what stands above included.
    const offset = e.surface === 'terminal' ? e.props.scroll.offset : Math.max(0, e.props.scroll.offset - headRows - (isAbove ? previewRows : 0))
    const focusKey = s.view.focus ? `row:${s.view.focus}` : undefined
    const focus = focusKey ? rows.findIndex(row => row.key === focusKey) : -1
    const out: Out[] = []
    let at = 0
    for (const [from, to] of drawRanges(rows.length, offset, treeRows, focus >= 0 ? focus : undefined)) {
      if (from > at) out.push(<Box key={`gap-${at}`} height={from - at} />)
      for (let i = from; i < to; i++) out.push(rowView(rows[i]!, i, i === Math.max(0, focus)))
      at = to
    }
    if (rows.length > at) out.push(<Box key={`gap-${at}`} height={rows.length - at} />)
    return out
  }

  const cell = s.preview?.kind === 'image' ? await readCellPixels($) : undefined

  function previewView() {
    const p = s.preview
    const path = s.view.chosen ?? ''
    const close = 'x: close'
    const titleRoom = Math.max(4, width - cellWidth(close) - 4)
    const title = (
      <Box key="preview-title" justifyContent="space-between">
        <Text bold wrap="truncate-end">
          {cutMiddle(displayName(path), titleRoom)}
        </Text>
        <Button key="close" hotkey="x" plain onPress={() => closePreview($)}>
          close
        </Button>
      </Box>
    )
    const facts = previewFacts(p, chosenGit, chosenActivity, now)
    const factLine = line([textSeg(cutEnd(facts.join(' · ') || ' ', width), 'inactive')], 'preview-facts')
    // Why something was not done is a sentence: on up to five lines, so that a narrow pane still says it whole.
    const noteText = s.note && now - s.note.at < 120_000 ? wrapCells(said(s.note.text), width, 5) : []
    const noteLine = noteText.map(text => line([textSeg(text, s.note?.isError ? 'error' : 'success')], 'preview-note'))
    // Paging takes a row of its own unless there is room for all of it beside the actions.
    const isTextShown = p?.kind === 'text' && p.lines !== undefined
    const pagingRows = isTextShown && width < 104 ? 1 : 0
    // A line above it, where there is height for one and the tree stands above.
    const ruleRows = gapRows && isBeside ? 1 : 0
    const bodyRows = Math.max(1, previewRows - 3 - ruleRows - pagingRows - noteLine.length)

    let body: Out[]
    let paging: Out[] = []
    if (!p) body = [line([textSeg('reading…', 'inactive')], 'preview-reading')]
    else if (p.kind === 'text' && p.lines && p.startLine !== undefined) {
      const from = Math.max(p.startLine, p.from ?? p.startLine)
      const shown = p.lines.slice(from - p.startLine, from - p.startLine + bodyRows)
      const total = p.totalLines ?? shown.length
      const to = from + shown.length - 1
      body = [<Code key="preview-code" source={shown.join('\n')} path={p.path} startLine={from} wrap="truncate-end" />]
      const page = Math.max(1, bodyRows - 2)
      if (total > shown.length) {
        paging = [
          <Button key="earlier" hotkey="[" plain onPress={() => pagePreview($, -page, bodyRows)}>
            {isNarrow ? '↑' : '↑ earlier'}
          </Button>,
          <Button key="later" hotkey="]" plain onPress={() => pagePreview($, page, bodyRows)}>
            {isNarrow ? '↓' : '↓ later'}
          </Button>,
          <Text color="inactive">{whereIn(from, to, total, p.firstChange, Math.max(0, width - (isNarrow ? 'x: ↑ x: ↓ '.length : 'x: ↑ earlier x: ↓ later '.length) - (pagingRows ? 0 : ACTION_CELLS)))}</Text>,
        ]
      }
    } else if (p.kind === 'image' && p.png && p.width && p.height) {
      const fit = fitImage({ width: p.width, height: p.height }, { columns: Math.min(width, 120), rows: bodyRows }, cell ?? undefined)
      body = [<Image key="preview-image" source={{ png: p.png }} columns={fit.columns} rows={fit.rows} alt={`PNG image, ${p.width} × ${p.height} px, ${bytes(p.size ?? 0)}`} />]
    } else
      body = previewWords(p, icons, chosenGit).map(w => (
        <Text color={w.color} wrap="wrap">
          {said(w.text)}
        </Text>
      ))

    const isText = p?.kind === 'text' || p?.kind === 'empty'
    const canMention = p !== null && p.kind !== 'guarded' && p.kind !== 'gone' && p.kind !== 'deleted' && p.kind !== 'outside'
    const canOpen = p !== null && p.kind !== 'gone' && p.kind !== 'deleted' && p.kind !== 'outside'
    const actions = (
      <Box key="preview-actions" gap={isNarrow ? 'sm' : 'md'}>
        {canOpen ? (
          <Button key="open" hotkey="o" plain onPress={() => pressOpen($, path, isText ? 'text' : 'reveal')}>
            {isText ? 'open' : 'reveal'}
          </Button>
        ) : null}
        {canOpen && isText && e.surface === 'terminal' ? (
          <Button key="edit" hotkey="e" plain onPress={press => pressEdit($, path, press.surface)}>
            edit
          </Button>
        ) : null}
        <Button key="copy" hotkey="c" plain onPress={press => pressCopy($, path, press.surface)}>
          {isNarrow ? 'copy' : 'copy path'}
        </Button>
        {canMention ? (
          <Button key="mention" hotkey="m" plain onPress={() => pressMention($, path)}>
            {isNarrow ? '@' : 'mention'}
          </Button>
        ) : null}
        {pagingRows ? null : paging}
      </Box>
    )
    return (
      <Box key="preview" flexDirection="column">
        {ruleRows ? <Text key="preview-rule" color="promptBorder">{'─'.repeat(width)}</Text> : null}
        {title}
        {factLine}
        {/* As tall as what it shows: a short file leaves the rest to the tree. */}
        <Box key="preview-body" flexDirection="column">
          {body}
        </Box>
        {actions}
        {pagingRows && paging.length ? (
          <Box key="preview-paging" gap="sm">
            {paging}
          </Box>
        ) : null}
        {noteLine}
      </Box>
    )
  }

  const treeBox = e.surface === 'terminal' ? (
    <Box key="tree" overflowY="scroll" flexDirection="column">
      {treeView()}
    </Box>
  ) : (
    <Box key="tree" flexDirection="column">
      {treeView()}
    </Box>
  )
  // Said where it matters: the list of Claude's work is kept to a length, and what fell off it is not "touched" any more.
  const isActivityFull = s.view.isTouchedOnly && s.activity.length >= ACTIVITY_KEEP
  const fullNote = isActivityFull ? line([textSeg(cutEnd(`Work older than the last ${ACTIVITY_KEEP.toLocaleString('en-US')} files is not kept.`, width), 'inactive')]) : null

  // Rows and the header line up in spaces, git's letters flush right: off the
  // terminal that needs the monospaced cell, or the columns drift apart.
  return (
    <Box flexDirection="column" mono>
      {header.map((h, i) => line(h, `head-${i}`))}
      {filtersOff.map((text, i) => line([textSeg(text, 'warning')], `filters-${i}`))}
      {switches}
      {fullNote}
      {gapRows ? <Box key="gap" height={gapRows} /> : null}
      {isAbove ? previewView() : null}
      {hasPreview && !isBeside ? null : treeBox}
      {hasPreview && !isAbove ? previewView() : null}
    </Box>
  )
}
