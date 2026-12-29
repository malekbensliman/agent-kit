// The Services tab and its band segment as elements. Rows come laid out from
// rows.ts, one line each; this file only picks the element for each. No `$`:
// what a press does arrives as `act`.
import type { ElementTable, RenderElement, RenderNode, RenderSurface } from 'claude-code'

import { LOOK, glyph } from '../shared/look'
import type { SegmentPart } from './model'
import type { Action, Moving, Row, Run } from './rows'

function runs(Text: ElementTable['Text'], list: readonly Run[]) {
  return list.map(r => (
    <Text color={r.color} dimColor={r.isDim || undefined} bold={r.isBold || undefined} tabular={r.isTabular || undefined}>
      {r.text}
    </Text>
  ))
}

function rowOf(els: ElementTable, row: Row, act: (action: Action, surface: RenderSurface) => Promise<unknown>) {
  const { Box, Button, Link, Text } = els
  if (row.kind === 'blank') return <Text> </Text>
  if (row.kind === 'line' && row.card?.length) {
    // The line keeps its one row; the card is placed over the rows below it,
    // shown only while the pointer is on the line.
    return (
      <Box key={row.key}>
        <Text wrap="truncate">{runs(Text, row.runs)}</Text>
        <Box position="absolute" top={1} left={2} display="none" hover={{ display: 'flex' }} flexDirection="column" borderStyle="round" borderDimColor paddingX={1}>
          {row.card.map(line => (
            <Text>{runs(Text, line)}</Text>
          ))}
        </Box>
      </Box>
    )
  }
  if (row.kind === 'line') return <Text wrap="truncate">{runs(Text, row.runs)}</Text>
  if (row.kind === 'press') {
    return (
      <Button key={row.key} plain onPress={press => act(row.action, press.surface)}>
        {runs(Text, row.runs)}
      </Button>
    )
  }
  return (
    <Box key={row.key} gap="sm">
      {row.indent ? <Text>{' '.repeat(row.indent - 1)}</Text> : null}
      {row.link ? (
        <Text wrap="truncate">
          <Link href={row.link.href}>{row.link.label}</Link>
        </Text>
      ) : null}
      {row.buttons.map(b =>
        b.hotkey ? (
          <Button key={b.key} label={b.label} hotkey={b.hotkey} plain onPress={press => act(b.action, press.surface)} />
        ) : (
          <Button key={b.key} label={b.label} onPress={press => act(b.action, press.surface)} />
        ),
      )}
      {row.runs.length ? <Text wrap="truncate">{runs(Text, row.runs)}</Text> : null}
    </Box>
  )
}

/**
 * The tab: the header stays put and the sections scroll beneath it, by the
 * engine's own scrolling, which keeps a focused Button in view and counts
 * what lies past the window. No row is swapped for a mark, so the
 * keyboard's focus never leaves the tree.
 */
export function drawTab(els: ElementTable, head: readonly Row[], body: readonly Row[], act: (action: Action, surface: RenderSurface) => Promise<unknown>): RenderElement {
  const { Box } = els
  return (
    <Box flexDirection="column">
      {head.map(row => rowOf(els, row, act))}
      <Box key="sections" overflowY="scroll" flexDirection="column">
        {body.map(row => rowOf(els, row, act))}
      </Box>
    </Box>
  )
}

/** The band's part: each thing that builds or fails, glyph and words, then what the areas inside said. */
export function drawSegment(els: ElementTable, parts: readonly SegmentPart[], motion: Moving, below: RenderNode | null) {
  const { Box, Text } = els
  return (
    <Box key="segment-services" gap="sm">
      {parts.map((p, i) => {
        const sep = i ? <Text dimColor>· </Text> : null
        // Cut, never wrapped: the parts were fitted to the band's width before.
        if (p.state === 'more') return <Text wrap="truncate">{sep}<Text dimColor>{p.text}</Text></Text>
        const state = p.state === 'failed' ? 'error' : 'running'
        return (
          <Text wrap="truncate">
            {sep}
            <Text color={LOOK[state].color} tabular>{`${glyph(state, motion, i)} ${p.text}`}</Text>
          </Text>
        )
      })}
      {below}
    </Box>
  )
}
