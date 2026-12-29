// The strip on top of the sidebar: every tab's name, the one shown marked by
// a line under it, so that all of them stay in sight and a click away. No `$`.
import type { ElementTable, RenderElement } from 'claude-code'

import { cells } from '../band/cells'
import type { IconSet } from '../shared/icons'
import { TABS } from '../shared/tabs'
import type { Tab } from '../shared/tabs'
import { PAGES } from './pages'

export type StripInput = {
  width: number
  tabs: readonly Tab[]
  current: Tab
  icons: IconSet
  /** The line under the names that marks the one shown. */
  hasRule: boolean
  turn: (tab: Tab) => Promise<unknown>
}

const HOME_ICON: Readonly<Record<IconSet, string>> = { nerd: '\u{f015}', unicode: '⌂' }
const iconOf = (tab: Tab, icons: IconSet) => (tab === 'home' ? HOME_ICON[icons] : (PAGES.find(p => p.tab === tab)?.icon[icons] ?? ''))

/** What each tab is called at a width: its name, or, where they don't all fit, its icon and the name of the one shown. */
export function labels(tabs: readonly Tab[], current: Tab, width: number, icons: IconSet): { names: string[]; gap: number } {
  const full = tabs.map(tab => TABS[tab].title)
  const wide = (names: readonly string[], gap: number) => names.reduce((n, name) => n + cells(name), 0) + gap * Math.max(0, names.length - 1)
  for (const gap of [2, 1]) if (wide(full, gap) <= width) return { names: full, gap }
  const short = tabs.map(tab => (tab === current ? `${iconOf(tab, icons)} ${TABS[tab].title}` : iconOf(tab, icons)))
  for (const gap of [2, 1]) if (wide(short, gap) <= width) return { names: short, gap }
  return { names: tabs.map(tab => iconOf(tab, icons)), gap: 1 }
}

export function drawStrip(ui: ElementTable, input: StripInput): RenderElement {
  const { Box, Button, Text } = ui
  const { names, gap } = labels(input.tabs, input.current, input.width, input.icons)
  const at = input.tabs.indexOf(input.current)
  const before = names.slice(0, Math.max(0, at)).reduce((n, name) => n + cells(name) + gap, 0)
  const mark = cells(names[at] ?? '')
  return (
    <Box key="strip" flexDirection="column">
      <Box columnGap={gap}>
        {input.tabs.map((tab, i) => (
          <Box key={`strip-${tab}`} hover={{ backgroundColor: 'userMessageBackground' }}>
            <Button key={`tab-${tab}`} plain onPress={() => input.turn(tab)}>
              <Text {...(tab === input.current ? { bold: true } : { color: 'inactive' })}>{names[i]}</Text>
            </Button>
          </Box>
        ))}
      </Box>
      {input.hasRule ? (
        <Box>
          <Text color="promptBorder">{'─'.repeat(before)}</Text>
          <Text color="claude">{'━'.repeat(mark)}</Text>
          <Text color="promptBorder">{'─'.repeat(Math.max(0, input.width - before - mark))}</Text>
        </Box>
      ) : null}
    </Box>
  )
}
