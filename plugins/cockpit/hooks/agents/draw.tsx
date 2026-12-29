// The Agents tab as elements: lines laid out by cards.ts and lanes.ts become
// Texts, and each press goes to a handler the hooks made. Nothing here reads or
// writes state.
import type { Elements } from 'claude-code'

import type { AgentsTabNote } from '../../types'
import type { Motion } from '../shared/motion'
import { INDENT, cardOf, emptyLines, headNotes, totalsLines } from './cards'
import { timeline } from './lanes'
import { cutLine, widthOfLine } from './lines'
import type { Run } from './lines'
import { isFolded, isLive, namesOf, totalsOf } from './model'
import { wrapWords } from './text'
import type { AgentsTabAgent, AgentsTabRecord } from '../../types'

export type Kit = Pick<Elements['terminal'], 'Box' | 'Text' | 'Button'>

export type PaneState = {
  record: AgentsTabRecord
  /** The agents with a card, in order. */
  agents: readonly AgentsTabAgent[]
  choices: Readonly<Record<string, boolean>>
  view: 'cards' | 'timeline'
  isRunningOnly: boolean
  note: AgentsTabNote | null
  now: number
  width: number
  rows: number
  /** The agent whose transcript the main view shows, if any. */
  inView?: string
  /** The pane has the keyboard: say once what the keys do. */
  isFocused: boolean
  /** Drawn as a desktop widget: a glance, with no keys. */
  isGlance: boolean
  foldMs: number
  motion: Pick<Motion, 'frame' | 'isMoving'>
}

export type Handlers = {
  fold: (id: string) => void
  view: (id: string) => void
  back: () => void
  toggleView: () => void
  toggleRunningOnly: () => void
  foldAll: () => void
  openAll: () => void
}

// A line holding a time that ticks keeps room after it in blanks, which line
// up only in a face of one width: off the terminal such a line, and every
// card's head, is drawn in the monospaced face, its times in digits of one width.
const isMonoLine = (line: readonly Run[]) => line.some(r => r.isTabular)

/** The runs of a line, each a Text of its color. */
function runs(kit: Kit, line: readonly Run[], isMono = isMonoLine(line)) {
  const { Text } = kit
  return line.map(r => (
    <Text color={r.color ?? 'text'} {...(r.isBold ? { bold: true } : {})} {...(isMono ? { mono: true } : {})} {...(r.isTabular ? { tabular: true } : {})}>
      {r.text}
    </Text>
  ))
}

/** One line as a Text of colored runs: it never wraps, since every line is laid out to the width already. */
function textLine(kit: Kit, line: readonly Run[], isMono = isMonoLine(line)) {
  const { Text } = kit
  return <Text wrap="truncate">{runs(kit, line, isMono)}</Text>
}

/** How many rows the keys take: one row when they fit, two when they don't. */
export const keyRows = (width: number, view: PaneState['view']) => (view === 'timeline' || width >= 54 ? 1 : 2)

function keys(kit: Kit, s: PaneState, on: Handlers) {
  const { Box, Button } = kit
  const viewKey = <Button key="agents-view" plain hotkey="t" label={s.view === 'cards' ? 'timeline' : 'cards'} onPress={on.toggleView} />
  const onlyKey = <Button key="agents-running" plain hotkey="r" label={s.isRunningOnly ? 'show all' : 'running only'} onPress={on.toggleRunningOnly} />
  if (s.view === 'timeline') {
    return [
      <Box key="agents-keys" flexDirection="row" columnGap={2}>
        {viewKey}
        {onlyKey}
      </Box>,
    ]
  }
  const foldKey = <Button key="agents-fold-all" plain hotkey="f" label="fold all" onPress={on.foldAll} />
  const openKey = <Button key="agents-open-all" plain hotkey="o" label="open all" onPress={on.openAll} />
  if (keyRows(s.width, s.view) === 1) {
    return [
      <Box key="agents-keys" flexDirection="row" columnGap={2}>
        {viewKey}
        {onlyKey}
        {foldKey}
        {openKey}
      </Box>,
    ]
  }
  return [
    <Box key="agents-keys" flexDirection="row" columnGap={2}>
      {viewKey}
      {onlyKey}
    </Box>,
    <Box key="agents-keys-2" flexDirection="row" columnGap={2}>
      {foldKey}
      {openKey}
    </Box>,
  ]
}

function cards(kit: Kit, s: PaneState, on: Handlers) {
  const { Box, Button } = kit
  const names = namesOf(s.record.agents.filter(a => a.isConfirmed))
  const out = []
  let row = 0
  for (const a of s.agents) {
    const isCardFolded = isFolded(a, s.choices[a.id], s.now, s.foldMs)
    const card = cardOf({
      agent: a,
      name: names.get(a.id) ?? a.id,
      names,
      now: s.now,
      width: s.width,
      isFolded: isCardFolded,
      isInView: s.inView === a.id,
      motion: s.motion,
      row,
    })
    row += 1
    const note = s.note?.id === a.id ? s.note.text : undefined
    out.push(
      <Box key={`agent-${a.id}`} flexDirection="column" marginBottom={isCardFolded ? 0 : 1}>
        <Button key={`fold-${a.id}`} plain onPress={() => on.fold(a.id)}>
          {runs(kit, card.head, true)}
        </Button>
        {card.body.map(line => textLine(kit, line))}
        {card.action === 'view' && (a.isListed || isLive(a.status)) ? (
          <Box paddingLeft={INDENT}>
            <Button key={`view-${a.id}`} label="transcript" onPress={() => on.view(a.id)} />
          </Box>
        ) : null}
        {card.action === 'back' ? (
          <Box paddingLeft={INDENT} columnGap={2}>
            {textLine(kit, [{ text: 'in view', color: 'claude' }])}
            <Button key={`back-${a.id}`} label="back to main" onPress={on.back} />
          </Box>
        ) : null}
        {note ? wrapWords([`not shown: ${note}`], Math.max(4, s.width - INDENT), 3).map(row => textLine(kit, [{ text: ' '.repeat(INDENT) }, { text: row, color: 'error' }])) : null}
      </Box>,
    )
  }
  return out
}

// A widget at a glance: the totals, the list's failure, and a line for each
// agent that runs; before the list answers, or with none, what the tab says.
const GLANCE_ROWS = 5

/** What the tab says with no agent: reading the list, none, or none while the list fails. */
const emptyKind = (s: PaneState) => (s.record.listWhy ? 'unlisted' : s.record.listedAt ? 'none' : 'reading')

function glance(kit: Kit, s: PaneState, width: number) {
  const { Box } = kit
  const confirmed = s.record.agents.filter(a => a.isConfirmed)
  const notes = headNotes(s.record.listWhy, 0, width)
  if (!confirmed.length) {
    return <Box flexDirection="column">{[...notes, ...emptyLines(emptyKind(s), 0, s.record.since, width)].map(line => textLine(kit, line))}</Box>
  }
  const names = namesOf(confirmed)
  const running = s.agents.filter(a => isLive(a.status))
  const rows = running.slice(0, GLANCE_ROWS).map((a, row) =>
    cardOf({ agent: a, name: names.get(a.id) ?? a.id, names, now: s.now, width, isFolded: true, isInView: false, motion: s.motion, row }).head.slice(1),
  )
  const more = running.length - rows.length
  return (
    <Box flexDirection="column">
      {[...totalsLines(totalsOf(confirmed), width), ...notes].map(line => textLine(kit, line))}
      {rows.map(line => textLine(kit, line, true))}
      {more > 0 ? textLine(kit, [{ text: `+${more} more running`, color: 'inactive' }]) : null}
    </Box>
  )
}

// What the keys do, said once while the pane has the keyboard, in the longest
// words that fit.
const HINTS = ['Tab moves; Enter folds a card or opens its transcript', 'Tab moves; Enter folds or opens', 'Tab moves · Enter presses']

function hintLine(width: number): Run[] {
  const text = HINTS.find(h => widthOfLine([{ text: h }]) <= width) ?? HINTS[HINTS.length - 1] ?? ''
  return cutLine([{ text, color: 'inactive' }], width)
}

/** The whole tab: totals and keys that stay put, and below them the cards or the timeline, which scroll. */
export function drawPane(kit: Kit, s: PaneState, on: Handlers) {
  const { Box } = kit
  const width = Math.max(12, s.width)
  if (s.isGlance) return glance(kit, s, width)
  const confirmed = s.record.agents.filter(a => a.isConfirmed)
  const notes = headNotes(s.record.listWhy, s.record.dropped, width)
  // With no agent yet, totals and keys would say nothing: the words below do.
  if (!confirmed.length) {
    return <Box flexDirection="column">{[...notes, ...emptyLines(emptyKind(s), 0, s.record.since, width)].map(line => textLine(kit, line))}</Box>
  }
  const head = [...totalsLines(totalsOf(confirmed), width), ...notes]
  const hint = s.isFocused && s.view === 'cards' && s.agents.length ? [hintLine(width)] : []
  // A blank row before the list, where there is height for one.
  const gap = s.rows >= 18 ? 1 : 0
  const top = [...head.map(line => textLine(kit, line)), ...keys(kit, { ...s, width }, on), ...hint.map(line => textLine(kit, line)), ...(gap ? [<Box key="agents-gap" height={gap} />] : [])]

  let body
  if (!s.agents.length) body = emptyLines('none-running', confirmed.filter(a => !isLive(a.status)).length, 0, width).map(line => textLine(kit, line))
  else if (s.view === 'timeline') {
    const names = namesOf(confirmed)
    // The rows under what stays put: the timeline is laid out to fit them.
    const rows = Math.max(1, s.rows - head.length - keyRows(width, s.view) - gap)
    body = [
      <Box key="agents-timeline" flexDirection="column" mono>
        {timeline({ agents: s.agents, names, now: s.now, width, rows, motion: s.motion }).map(line => textLine(kit, line))}
      </Box>,
    ]
  } else body = cards(kit, { ...s, width }, on)

  return (
    <Box flexDirection="column">
      {top}
      <Box key="agents-body" flexDirection="column" overflowY="scroll">
        {body}
      </Box>
    </Box>
  )
}
