// The View tab as drawn: the switch, the header, the body of text and
// pictures, and the keys. It only draws: what it shows is worked out before,
// and what a press does is handed in.
import type { Color, Elements } from 'claude-code'

import type { ViewMode } from '../../types'
import { LOOK, glyph } from '../shared/look'
import type { Look } from '../shared/look'
import type { Motion } from '../shared/motion'
import type { Item } from './layout'
import { shownSource } from './layout'

export type Els = Pick<Elements['terminal'], 'Box' | 'Text' | 'Button' | 'Image' | 'Markdown' | 'Code'>

export type Header = {
  look: Look
  /** What the view is (`Plan`), and its own name (the plan's title, a file's name). */
  kind: string
  title: string
  /** Its state in words, colored by its look; then details, dim. */
  words: string
  detail: string
}

/** A key, its words when there is room and when there isn't; dim at an end of what it steps through. */
export type Key = { key: string; hotkey: string; label: string; short: string; isDim?: boolean; onPress: () => unknown }

export type Body =
  | { kind: 'items'; items: Item[]; bytes: ReadonlyMap<string, string>; crowded: ReadonlySet<string> }
  | { kind: 'message'; look: Look; text: string; detail?: string }

export type Drawing = {
  cols: number
  view: ViewMode | undefined
  available: Record<ViewMode, boolean>
  header: Header | undefined
  notes: string[]
  body: Body
  keys: Key[]
  motion: Pick<Motion, 'frame' | 'isMoving'>
  isWidget: boolean
}

export type Actions = {
  switchTo: (mode: ViewMode) => unknown
  toggleSource: (id: string) => unknown
}

const VIEWS: { mode: ViewMode; name: string; hotkey: string }[] = [
  { mode: 'plan', name: 'Plan', hotkey: 'p' },
  { mode: 'answer', name: 'Answer', hotkey: 'a' },
  { mode: 'file', name: 'File', hotkey: 'f' },
]

const WORKING_WORDS: Record<string, string> = { math: 'typesetting', diagram: 'drawing', chart: 'drawing', image: 'loading' }

/** Below this many columns the keys use their short words. */
export const NARROW = 44

/**
 * The rows the keys take at a width: each is drawn `k: label`, two columns
 * apart, and a row that runs out wraps with no blank row between.
 */
export function keyRows(keys: readonly Key[], cols: number): number {
  if (!keys.length) return 0
  const gap = cols < NARROW ? 1 : 2
  let rows = 1
  let used = 0
  for (const k of keys) {
    const width = k.hotkey.length + 2 + [...(cols < NARROW ? k.short : k.label)].length
    if (used && used + gap + width > cols) {
      rows++
      used = width
    } else used += (used ? gap : 0) + width
  }
  return rows
}

export function drawView(els: Els, d: Drawing, act: Actions) {
  const { Box, Text, Button } = els
  const isNarrow = d.cols < NARROW

  // The switch: the view shown, the others that exist with their key, and those that don't, dim.
  const switchRow = (
    <Box key="switch" columnGap={isNarrow ? 1 : 2} flexWrap="wrap">
      {VIEWS.map(v =>
        v.mode === d.view ? (
          <Text key={`view-${v.mode}`} bold color="claude">{`● ${v.name}`}</Text>
        ) : d.available[v.mode] ? (
          <Button key={`view-${v.mode}`} plain hotkey={v.hotkey} label={v.name} onPress={() => act.switchTo(v.mode)} />
        ) : (
          <Text key={`view-${v.mode}`} color="inactive">{`○ ${v.name}`}</Text>
        ),
      )}
    </Box>
  )

  const header = d.header
  const headerRows = header
    ? [
        // The switch names the view; the header names what is in it. The state's glyph never gives way to a long title.
        <Box key="title" gap={1}>
          <Box flexShrink={0}>
            <Text color={LOOK[header.look].color}>{glyph(header.look, d.motion)}</Text>
          </Box>
          <Text bold wrap="truncate-end">{header.title || header.kind}</Text>
        </Box>,
        // One line: the state first, so as room runs out the details are cut, not the state.
        <Text key="state" wrap="truncate-end">
          <Text color={wordsColor(header.look)}>{header.words}</Text>
          <Text color="inactive">{header.words && header.detail ? ` · ${header.detail}` : header.detail}</Text>
        </Text>,
      ]
    : []

  // The notes say why something isn't shown: few, so each wraps whole rather than lose its point.
  const notes = d.notes.map((n, i) => (
    <Text key={`note-${i}`} color="inactive" wrap="wrap">
      {n}
    </Text>
  ))

  if (d.isWidget) {
    return (
      <Box flexDirection="column">
        {switchRow}
        {headerRows}
        {d.view === undefined ? <Text color="inactive">nothing to view yet</Text> : null}
      </Box>
    )
  }

  const body = d.body.kind === 'message' ? messageBody(els, d.body) : itemsBody(els, d, d.body, act)
  const padding = d.cols >= 60 ? 2 : 0

  // Across only: rows that wrap sit right under each other, as `keyRows` counts them.
  const keys = d.keys.length ? (
    <Box key="keys" columnGap={isNarrow ? 1 : 2} flexWrap="wrap">
      {d.keys.map(k => (
        <Button key={k.key} plain dimColor={k.isDim === true} hotkey={k.hotkey} label={isNarrow ? k.short : k.label} onPress={k.onPress} />
      ))}
    </Box>
  ) : null

  return (
    <Box flexDirection="column">
      {switchRow}
      {headerRows}
      {notes}
      <Box key="body" flexDirection="column" overflowY="scroll" paddingRight={padding} marginTop={1}>
        {body}
      </Box>
      {keys}
    </Box>
  )
}

const wordsColor = (look: Look): Color => (look === 'idle' ? 'inactive' : LOOK[look].color)

function messageBody(els: Els, m: Extract<Body, { kind: 'message' }>) {
  const { Box, Text } = els
  return (
    <Box key="message" flexDirection="column" gap={1}>
      <Text color={m.look === 'error' || m.look === 'waiting' ? LOOK[m.look].color : m.look === 'idle' ? 'inactive' : 'text'}>
        {m.look === 'idle' ? m.text : `${LOOK[m.look].glyph} ${m.text}`}
      </Text>
      {m.detail ? <Text color="inactive">{m.detail}</Text> : null}
    </Box>
  )
}

function itemsBody(els: Els, d: Drawing, b: Extract<Body, { kind: 'items' }>, act: Actions) {
  const { Box, Text, Button, Image, Markdown, Code } = els
  const parts = b.items.map((item, i) => {
    // The engine opens a text's links, as in the chat; a file's links to files were taken out when it was split.
    if (item.kind === 'text') return <Markdown key={`md-${i}`} text={item.text} />
    const { part } = item
    const alt = part.alt || ' '
    // What a drawn diagram leaves out, under it: it wraps whole, and `skippedRows` keeps its rows.
    const skipped = part.skipped ? <Text key={`skip-${i}`} color="inactive" wrap="wrap">{part.skipped}</Text> : null
    if (item.state === 'ready') {
      const bytes = b.bytes.get(item.key)
      if (bytes === undefined) {
        // Out of the bytes one drawing may hold: drawn once it scrolls nearer, or said why not where it is in view.
        const isCrowded = b.crowded.has(item.key)
        return (
          <Box key={`far-${i}`} height={item.rows} flexDirection="column">
            <Text color="inactive" wrap="truncate-end">{`${LOOK.idle.glyph} ${alt}`}</Text>
            {item.cells.rows > 1 ? (
              <Text color="inactive" wrap={item.cells.rows > 3 ? 'wrap' : 'truncate-end'}>
                {isCrowded ? 'not drawn: the pictures in view fill what one drawing holds' : 'drawn when it scrolls into view'}
              </Text>
            ) : null}
          </Box>
        )
      }
      return (
        <Box key={`ready-${i}`} flexDirection="column">
          <Button key={`pic-${i}`} plain label={alt} onPress={() => act.toggleSource(part.id)}>
            <Image source={{ png: bytes }} columns={item.cells.cols} rows={item.cells.rows} alt={alt} />
          </Button>
          {skipped}
        </Box>
      )
    }
    if (item.state === 'pending') {
      return (
        <Box key={`wait-${i}`} height={item.rows} flexDirection="column">
          <Text color="inactive" wrap="truncate-end">{`${glyph('running', d.motion, i)} ${WORKING_WORDS[part.type] ?? 'drawing'}…`}</Text>
          {item.cells.rows > 1 ? <Text color="inactive" wrap="truncate-end">{alt}</Text> : null}
        </Box>
      )
    }
    // As source: why, then the source, then the way back to the picture where there is one.
    const reason = sourceReason(item)
    const canPicture = item.why === 'asked'
    const shown = shownSource(part.source)
    return (
      <Box key={`src-${i}`} flexDirection="column">
        {reason ? (
          <Text color={reason.look === 'error' ? 'error' : reason.look === 'waiting' ? 'warning' : 'inactive'} wrap="wrap">
            {`${LOOK[reason.look].glyph} ${reason.text}`}
          </Text>
        ) : null}
        {part.lang === 'markdown' ? <Text color="inactive">drawn from the table above</Text> : <Code source={shown.text || ' '} language={part.lang === 'image' ? undefined : part.lang} />}
        {shown.more ? <Text color="inactive">{`… ${shown.more.toLocaleString('en-US')} more characters of its source not shown`}</Text> : null}
        {canPicture ? <Button key={`back-${i}`} plain dimColor label="▴ picture" onPress={() => act.toggleSource(part.id)} /> : null}
      </Box>
    )
  })
  // A blank row between parts, as between the paragraphs of a reply.
  return parts.map((part, i) => (
    <Box key={`part-${i}`} flexDirection="column" marginBottom={i < parts.length - 1 ? 1 : 0}>
      {part}
    </Box>
  ))
}

function sourceReason(item: Extract<Item, { kind: 'picture' }>): { look: Look; text: string } | undefined {
  if (item.why === 'asked' || item.why === undefined) return undefined
  if (item.why === 'held') return { look: 'idle', text: `not drawn: past the limit for one view` }
  if (item.tool) return { look: 'waiting', text: `${item.why}: install ${item.tool} to see it drawn` }
  if (item.why.endsWith('would draw it')) return { look: 'waiting', text: item.why }
  return { look: item.state === 'failed' ? 'error' : 'idle', text: item.why }
}
