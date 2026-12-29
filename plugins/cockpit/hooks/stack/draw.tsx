// The Stack tab, drawn from plain data: no `$` here. A section for each kind,
// with counts; in each, a row for each thing, those that need a look first.
// A press on a row says where it's defined and what it shadows.
import type { BoxProps, ButtonProps, ElementConstructor, RenderElement, TextProps } from 'claude-code'

import type { StackFault, StackFilter, StackItem, StackKind, StackSnapshot, StackState, StackView } from '../../types'
import { LOOK } from '../shared/look'
import type { Look } from '../shared/look'
import { timeText } from '../cache/model'
import { cellsOf, fit, fitPath, problemCount, problemWords, sectionsOf, tokensText, whereOf } from './model'
import type { Section } from './model'

export type Elements = {
  Box: ElementConstructor<BoxProps>
  Text: ElementConstructor<TextProps>
  Button: ElementConstructor<ButtonProps>
}

export type StackData = {
  now: number
  columns: number
  isWidget: boolean
  snapshot: StackSnapshot | null
  /** The last read that failed as a whole, if any. */
  fault?: StackFault | null
  isReading: boolean
  view: StackView
  /** The reading glyph, turning only while Claude works. */
  spinner: string
}

export type StackActions = {
  filter: (f: StackFilter) => unknown
  fold: (kind: StackKind) => unknown
  expand: (kind: StackKind) => unknown
  open: (id: string) => unknown
  refresh: () => unknown
}

// The visual language's states, as a thing on the stack stands.
const LOOK_OF: Record<StackState, Look> = {
  active: 'done',
  shadowed: 'waiting',
  auth: 'waiting',
  unknown: 'waiting',
  failed: 'error',
  pending: 'running',
  off: 'idle',
}

// Rows a section shows before "more".
const SHOWN = 8

const FILTERS: readonly { filter: StackFilter; label: string; hotkey: string }[] = [
  { filter: 'all', label: 'all', hotkey: '1' },
  { filter: 'active', label: 'active only', hotkey: '2' },
  { filter: 'problems', label: 'problems', hotkey: '3' },
]

export function drawStack(ui: Elements, d: StackData, act: StackActions): RenderElement {
  const { Box, Text, Button } = ui
  const width = Math.max(20, Math.floor(d.columns))
  const where = d.snapshot ? whereOf(d.snapshot) : undefined

  function headRows(): RenderElement[] {
    const s = d.snapshot
    const problems = s ? problemCount(s) : 0
    // Where the long words and the time don't fit together, words go and the time stays.
    const time = s ? timeText(s.at, d.now) : ''
    const long = problems ? `${LOOK.waiting.glyph} ${problems} ${problems === 1 ? 'thing needs' : 'things need'} a look` : `${LOOK.done.glyph} nothing needs a look`
    const short = problems ? `${LOOK.waiting.glyph} ${problems} ${problems === 1 ? 'needs' : 'need'} a look` : `${LOOK.done.glyph} no problems`
    const status = d.isReading
      ? <Text key="status" color={LOOK.running.color} wrap="truncate">{`${d.spinner} reading what's live…`}</Text>
      : !s
        ? <Text key="status" color="inactive" wrap="truncate">not read yet</Text>
        : (
            <Text key="status" wrap="truncate">
              <Text color={problems ? LOOK.waiting.color : LOOK.done.color}>{cellsOf(`${long} · read at ${time}`) <= width ? long : short}</Text>
              <Text color="inactive">{cellsOf(`${short} · read at ${time}`) <= width ? ` · read at ${time}` : ` · ${time}`}</Text>
            </Text>
          )
    const f = d.fault
    const faultRow = f && !d.isReading ? (
      <Text key="fault" color={LOOK.error.color} wrap="wrap" maxLines={3}>{`${LOOK.error.glyph} couldn't read at ${timeText(f.at, d.now)}: ${f.why}${s ? '. What was read before is below.' : ''}`}</Text>
    ) : null
    return [
      <Box key="title" gap="sm" justifyContent="space-between">
        <Box flexShrink={1}>
          <Text wrap="truncate">
            <Text bold>Stack</Text>
            <Text color="inactive"> · what's live here</Text>
          </Text>
        </Box>
        <Box flexShrink={0}>
          <Button key="refresh" plain hotkey="r" label="refresh" onPress={() => act.refresh()} />
        </Box>
      </Box>,
      status,
      ...(faultRow ? [faultRow] : []),
      <Box key="filters" columnGap={2} rowGap={0} flexWrap="wrap">
        {FILTERS.map(f => (
          <Button key={`filter-${f.filter}`} plain hotkey={f.hotkey} label={`${d.view.filter === f.filter ? '●' : '○'} ${f.label}`} onPress={() => act.filter(f.filter)} />
        ))}
      </Box>,
    ]
  }

  function sectionHead(s: Section, isFolded: boolean): RenderElement {
    const count = d.view.filter === 'all' || s.items.length === s.total ? `${s.total}` : `${s.items.length} of ${s.total}`
    const cost = tokensText(s.tokens)
    const words = problemWords(s.all)
    const left = `${isFolded ? '▸' : '▾'} ${s.title} `
    const right = cost ? ` ${cost}` : ''
    const room = width - cellsOf(left) - cellsOf(count) - cellsOf(right)
    const problems = words && room > 6 ? fit(` · ${words}`, room) : ''
    // What needs a look goes first where both don't fit.
    const ours = s.all.filter(i => where?.(i).isRepo).length
    const mine = ours && cellsOf(` · ${ours} from this repo`) <= room - cellsOf(problems) ? ` · ${ours} from this repo` : ''
    return (
      <Button key={`fold-${s.kind}`} plain onPress={() => act.fold(s.kind)}>
        <Text bold>{left}</Text>
        <Text color="inactive">{count}</Text>
        <Text>{mine}</Text>
        <Text color={LOOK.waiting.color}>{problems}</Text>
        <Text>{' '.repeat(Math.max(0, room - cellsOf(mine) - cellsOf(problems)))}</Text>
        <Text color="inactive">{right}</Text>
      </Button>
    )
  }

  function itemRows(i: StackItem): RenderElement[] {
    const look = LOOK[LOOK_OF[i.state]]
    const isOpen = d.view.open === i.id
    const from = where?.(i) ?? { text: i.scope, isRepo: false }
    const cost = i.tokens ? ` ${tokensText(i.tokens)}` : ''
    const right = `${from.text}${cost}`
    const nameRoom = Math.max(6, width - 4 - cellsOf(right) - 1)
    // A memory file is told apart by its name, at the end of its path.
    const name = i.kind === 'memory' ? fitPath(i.name, nameRoom) : fit(i.name, nameRoom)
    const gap = Math.max(1, width - 4 - cellsOf(name) - cellsOf(right))
    const state = i.stateText ?? ''
    const second = [state, i.detail].filter(Boolean).join(' · ')
    const rows: RenderElement[] = [
      <Button key={`row-${i.id}`} plain onPress={() => act.open(i.id)}>
        <Text color="inactive">{isOpen ? '▾ ' : '  '}</Text>
        <Text color={look.color}>{`${look.glyph} `}</Text>
        <Text bold={i.state === 'active'} dimColor={i.state === 'off'}>{name}</Text>
        <Text>{' '.repeat(gap)}</Text>
        {from.isRepo ? <Text>{from.text}</Text> : <Text color="inactive">{from.text}</Text>}
        <Text color="inactive">{cost}</Text>
      </Button>,
    ]
    if (second) {
      const text = fit(second, width - 4)
      const stateCut = state ? text.slice(0, Math.min(text.length, state.length)) : ''
      rows.push(
        <Text key={`detail-${i.id}`} wrap="truncate">
          <Text>{'    '}</Text>
          {stateCut ? <Text color={look.color}>{stateCut}</Text> : ''}
          <Text color="inactive">{text.slice(stateCut.length)}</Text>
        </Text>,
      )
    }
    if (isOpen) {
      rows.push(
        <Box key={`more-${i.id}`} flexDirection="column" paddingLeft={4}>
          {i.more.length ? i.more.map((line, n) => <Text key={`m${n}`} color="inactive" wrap="wrap" maxLines={4}>{line}</Text>) : <Text color="inactive">nothing more is known</Text>}
        </Box>,
      )
    }
    return rows
  }

  function sectionRows(s: Section): RenderElement[] {
    const isFolded = d.view.folded.includes(s.kind)
    const rows: RenderElement[] = [sectionHead(s, isFolded)]
    if (isFolded) return rows
    for (const [n, note] of s.notes.entries()) {
      rows.push(
        <Box key={`note-${s.kind}-${n}`} paddingLeft={2} gap="sm">
          <Box flexShrink={0}>
            <Text color={note.isProblem ? LOOK.waiting.color : 'inactive'}>{note.isProblem ? LOOK.waiting.glyph : '·'}</Text>
          </Box>
          <Text color={note.isProblem ? LOOK.waiting.color : 'inactive'} wrap="wrap" maxLines={4}>
            {note.text}
          </Text>
        </Box>,
      )
    }
    if (!s.items.length) {
      const none = d.view.filter === 'problems' ? 'no problems' : d.view.filter === 'active' ? 'none active' : 'none here'
      if (!s.notes.length) rows.push(<Text key={`none-${s.kind}`} color="inactive">{`  ${none}`}</Text>)
      return rows
    }
    // The engine's own rows stand first and are never put behind "more".
    const isExpanded = d.view.expanded.includes(s.kind)
    const pinned = s.items.filter(i => i.pin !== undefined)
    const rest = s.items.filter(i => i.pin === undefined)
    const shown = [...pinned, ...(isExpanded ? rest : rest.slice(0, SHOWN))]
    for (const i of shown) rows.push(...itemRows(i))
    if (rest.length > SHOWN) {
      rows.push(
        <Box key={`more-${s.kind}`} paddingLeft={2}>
          <Button key={`expand-${s.kind}`} plain dimColor label={isExpanded ? 'show fewer' : `… ${rest.length - SHOWN} more`} onPress={() => act.expand(s.kind)} />
        </Box>,
      )
    }
    return rows
  }

  if (d.isWidget) {
    const s = d.snapshot
    const problems = s ? problemCount(s) : 0
    return (
      <Box flexDirection="column">
        <Text bold>Stack</Text>
        <Text color={problems ? LOOK.waiting.color : LOOK.done.color} wrap="truncate">
          {!s ? 'not read yet' : problems ? `${LOOK.waiting.glyph} ${problems} ${problems === 1 ? 'needs' : 'need'} a look` : `${LOOK.done.glyph} nothing needs a look`}
        </Text>
      </Box>
    )
  }

  const body: RenderElement[] = []
  if (d.snapshot) {
    const sections = sectionsOf(d.snapshot, d.view.filter)
    const shown = d.view.filter === 'problems' ? sections.filter(s => s.items.length || s.notes.length) : sections
    for (const s of shown) body.push(<Box key={`section-${s.kind}`} flexDirection="column">{sectionRows(s)}</Box>)
    if (!shown.length) body.push(<Text key="clear" color={LOOK.done.color}>{`${LOOK.done.glyph} Nothing needs a look.`}</Text>)
  } else if (!d.isReading && !d.fault) {
    body.push(<Text key="unread" color="inactive" wrap="wrap" maxLines={2}>Nothing read yet. Press r to read what's live.</Text>)
  }

  // Rows line up in spaces, scope flush right: on the monospaced cell, so
  // they line up on the desktop as in a terminal.
  return (
    <Box flexDirection="column" gap="md" mono>
      <Box key="head" flexDirection="column">
        {headRows()}
      </Box>
      {body}
      {d.snapshot ? <Text key="keys" color="inactive" wrap="wrap" maxLines={3}>Press a row for where it's defined. Press a title to fold it.</Text> : ''}
    </Box>
  )
}
