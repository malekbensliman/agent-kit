// The home page drawn: the project on top, then a line for each part with
// where it stands, and how to get around at the foot. No `$`.
import type { ElementTable, RenderElement } from 'claude-code'

import { cells, cut } from '../band/cells'
import type { Glance } from '../shared/glance'
import { BRANCH } from '../shared/icons'
import type { IconSet } from '../shared/icons'
import { LOOK, glyph } from '../shared/look'
import type { Motion } from '../shared/motion'
import type { Page, PageTab } from './pages'

export type HomeInput = {
  width: number
  rows: number
  /** Whether the page has the keyboard, so its letters work. */
  isFocused: boolean
  /** Off the terminal there is no keyboard to hand over, and no Esc. */
  isTerminal: boolean
  icons: IconSet
  motion: Pick<Motion, 'frame' | 'isMoving'>
  /** The project's folder and its branch, as far as they are known. */
  project: string
  branch: string
  /** What Claude's answers show as pictures here, in words; '' for nothing. */
  asks: string
  pages: readonly { page: Page; title: string; glance?: Glance }[]
  turn: (tab: PageTab) => Promise<unknown>
}

/** A page's state in as many cells as it may take: its glyph, then its words. */
function stateOf(glance: Glance | undefined, room: number, motion: HomeInput['motion']): { text: string; color: string } | undefined {
  if (!glance || room < 6) return undefined
  const mark = glance.look ? `${glyph(glance.look, motion)} ` : ''
  return { text: cut(`${mark}${glance.text}`, room), color: glance.look ? LOOK[glance.look].color : 'inactive' }
}

export function drawHome(ui: ElementTable, input: HomeInput): RenderElement {
  const { Box, Button, Text } = ui
  const { pages, icons, motion } = input
  const inner = Math.max(16, input.width)
  const foot = [
    ...(input.asks ? [`Ask for ${input.asks}: you get a picture`] : []),
    ...(input.isTerminal
      ? [input.isFocused ? 'Press a letter, or click a line. Esc: back to the prompt' : 'Click a line, or ctrl+x tab and its letter', 'In any tab, ← and → turn to the next one', '/cockpit hides this sidebar and shows it again']
      : ['Click a line to open it', '/cockpit hides this sidebar and shows it again']),
  ]
  // A blank between the lines reads best; a short window drops it, then what each part is for.
  const isAiry = input.rows >= pages.length * 3 + foot.length + 3
  const isTall = isAiry || input.rows >= pages.length * 2 + foot.length + 3
  const hasHead = input.rows > pages.length
  const name = cut(input.project || 'Cockpit', Math.max(8, inner - 12))
  const branch = input.branch ? cut(`${BRANCH[icons]} ${input.branch}`, Math.max(0, inner - cells(name) - 2)) : ''
  return (
    <Box flexDirection="column">
      {hasHead ? (
        <Box key="head" columnGap={2} marginBottom={isAiry ? 1 : 0}>
          <Text bold>{name}</Text>
          {branch ? <Text color="suggestion">{branch}</Text> : null}
        </Box>
      ) : null}
      {pages.map(({ page, title, glance }, i) => {
        const letter = `${page.letter}  `
        const icon = `${page.icon[icons]}  `
        const state = stateOf(glance, inner - cells(letter + icon + title) - 2, motion)
        return (
          <Box key={`line-${page.tab}`} flexDirection="column" {...(isAiry && i ? { marginTop: 1 } : {})}>
            <Button key={page.tab} plain onPress={() => input.turn(page.tab)}>
              <Box flexDirection="column" width={inner}>
                <Box justifyContent="space-between">
                  <Box>
                    {input.isFocused ? (
                      <Text bold color="suggestion">
                        {letter}
                      </Text>
                    ) : (
                      <Text color="inactive" dimColor>
                        {letter}
                      </Text>
                    )}
                    <Text color={page.color}>{icon}</Text>
                    <Text bold>{title}</Text>
                  </Box>
                  {state ? <Text color={state.color}>{state.text}</Text> : null}
                </Box>
                {isTall ? (
                  <Box paddingLeft={cells(letter + icon)}>
                    <Text color="inactive">{cut(page.what, inner - cells(letter + icon))}</Text>
                  </Box>
                ) : null}
              </Box>
            </Button>
          </Box>
        )
      })}
      <Box key="foot" flexDirection="column" marginTop={1}>
        {foot.map((words, i) => (
          <Text key={`foot-${i}`} color="inactive">
            {cut(words, inner)}
          </Text>
        ))}
      </Box>
    </Box>
  )
}
