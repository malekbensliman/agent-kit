// The sidebar and its home page. One pane holds every tab: a strip of their
// names on top, and under it the one it is turned to, drawn by its own area.
// Home lists them, each with a line on where it stands, to open with a click
// or a letter, so that no command has to be known. The sidebar opens there by
// itself where the terminal can seat one beside the chat; /cockpit shows and
// hides it, or opens a tab by name, and while it is closed the band offers it.
import { atom, read, update } from 'claude-code'
import type { EngineInterface, On, PluginOptions } from 'claude-code'

import { agentsGlance } from '../agents'
import { bandCommand } from '../band'
import { isSegment } from '../band/segment'
import { cacheGlance } from '../cache'
import { filesGlance, freshenFiles, readProject } from '../files/glance'
import { freshenHandoffs, handoffsGlance } from '../handoffs/live'
import { plain } from '../model'
import { servicesGlance } from '../services/live'
import { sessionGlance } from '../session'
import { afterDrawing } from '../shared/after'
import type { Glance } from '../shared/glance'
import { iconsFor } from '../shared/icons'
import { readMotion } from '../shared/motion'
import { PANE, TABS, backTo, closeSidebar, isSidebarShown, isTabShown, noteSidebar, openTab, readSidebar, readTab, turnTo } from '../shared/tabs'
import type { Tab } from '../shared/tabs'
import { stackGlance } from '../stack'
import { timelineGlance } from '../timeline/state'
import { readyView, viewGlance } from '../view'
import { askFor } from '../view/chat'
import { drawHome } from './draw'
import { framed } from './frame'
import { PAGES, tabOf } from './pages'
import type { Page, PageTab } from './pages'
import { drawStrip } from './strip'

// Whether the sidebar opened by itself in this session: a reload doesn't open it again.
const hasOpened = atom({ plugin: 'cockpit', key: 'homeHasOpened' } as const, false)

// Set by registerHome.
const config: { opensAtStart: boolean; pages: readonly Page[]; tabs: readonly Tab[] } = { opensAtStart: true, pages: PAGES, tabs: ['home'] }
// Started over at a reload; the atom above is what lasts. `ringAt`: the tab the focus ring was last put in.
const live: { isOpened: boolean; ringAt?: Tab } = { isOpened: false }

/** A tab that needs something read before it shows gets it. */
async function readyTab($: EngineInterface, tab: Tab) {
  if (tab === 'view') await readyView($).catch(() => undefined)
}

/** Turns the open sidebar to a tab. */
async function turn($: EngineInterface, tab: Tab) {
  await readyTab($, tab)
  await turnTo($, tab)
}

/** Opens the sidebar at a tab, without an answer in the chat. */
async function show($: EngineInterface, tab: Tab, focus = false): Promise<boolean> {
  await readyTab($, tab)
  return openTab($, tab, focus)
}

// Once a session, whatever the person does with it afterwards.
async function openByItself($: EngineInterface) {
  if (await read($, hasOpened)) return
  await update($, hasOpened, () => true)
  if (!(await isSidebarShown($))) await openTab($, 'home')
}

function glanceOf($: EngineInterface, tab: PageTab): Promise<Glance | undefined> {
  switch (tab) {
    case 'session':
      return sessionGlance($)
    case 'files':
      return filesGlance($)
    case 'view':
      return viewGlance($)
    case 'agents':
      return agentsGlance($)
    case 'handoffs':
      return handoffsGlance($)
    case 'services':
      return servicesGlance($)
    case 'timeline':
      return timelineGlance($)
    case 'stack':
      return stackGlance($)
    case 'cache':
      return cacheGlance($)
  }
}

const reasonOf = (error: unknown) => plain(error instanceof Error ? error.message : String(error), 160)

export function registerHome(on: On, options: PluginOptions) {
  config.opensAtStart = options.opensAtStart !== false
  config.pages = PAGES.filter(p => options[p.setting] !== false)
  config.tabs = ['home', ...config.pages.map(p => p.tab)]

  on('session.start', {}, async ($, e, next) => {
    await $.command
      .register({ name: 'cockpit', description: 'Show or hide the cockpit: everything it has, in a sidebar', argumentHint: '[files, view, agents, …]', immediate: true })
      .catch(() => undefined)
    return next(e)
  })

  // A /clear, a resume or a branch. The write waits until the event has resolved: what comes before it goes with the old conversation.
  on('session.load', {}, async ($, e, next) => {
    const tab = await readTab($).catch(() => 'home' as const)
    const result = await next(e)
    if (result.id !== undefined) $.clock.after(0, () => void backTo($, tab).catch(() => undefined))
    return result
  })

  on('command.run', { command: 'cockpit' }, async ($, e) => {
    try {
      const word = plain(e.args, 40).trim().toLowerCase()
      if (word === 'targets' || word === 'progress') return { text: await bandCommand($, word) }
      if (!word) {
        // From another tab it goes home; from home it closes.
        if (await isTabShown($, 'home')) {
          await closeSidebar($)
          return { text: 'sidebar hidden; /cockpit shows it again' }
        }
        return { text: (await show($, 'home', true)) ? 'sidebar open: press a letter, or click a line' : "sidebar open, and drawn once there's room for it" }
      }
      const tab = tabOf(word)
      if (tab === undefined) {
        return { text: `/cockpit doesn't know "${plain(e.args, 24)}". It takes ${config.pages.map(p => p.tab).join(', ')}, progress or targets` }
      }
      if (!config.tabs.includes(tab)) return { text: `the ${TABS[tab].title} tab is switched off in /config` }
      return { text: (await show($, tab, true)) ? `${TABS[tab].title} tab open` : `${TABS[tab].title} tab open, and drawn once there's room for it` }
    } catch (error) {
      return { text: `the sidebar did not open: ${reasonOf(error)}` }
    }
  })

  // The keyboard in the sidebar: the arrows turn to the next tab wherever it
  // is, and on the home page each line's letter opens its tab. Anything else
  // is the tab's own. The key is taken at once: its answer may not wait.
  on('ui.key', { component: 'Pane', requestId: PANE, key: ['left', 'right'] }, ($, e, next) => {
    if (e.ctrl || e.meta || e.shift) return next(e)
    void stepTab($, e.key === 'left' ? -1 : 1).catch(() => undefined)
    return {}
  })

  on('ui.key', { component: 'Pane', requestId: PANE, key: PAGES.map(p => p.letter) }, async ($, e, next) => {
    const page = config.pages.find(p => p.letter === e.key)
    if (!page || e.ctrl || e.meta || (await shownTab($)) !== 'home') return next(e)
    void turn($, page.tab).catch(() => undefined)
    return {}
  })

  // What the turn changed: git is asked once more, and the notes are looked at, only while the page is there to say it.
  on('turn.complete', {}, async ($, e, next) => {
    const result = await next(e)
    if (e.agentId === undefined && (await isTabShown($, 'home').catch(() => false))) {
      freshenFiles($)
      freshenHandoffs($)
    }
    return result
  })

  // The band offers the sidebar while it is closed: when the person closes it, or another plugin's pane comes or goes, that stays true.
  on('ui.open', {}, async ($, e, next) => {
    const opened = await next(e)
    await noteSidebar($)
    return opened
  })

  on('ui.close', {}, async ($, e, next) => {
    const closed = await next(e)
    await noteSidebar($)
    return closed
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const below = await next(e)
    try {
      // Only beside the chat: above the prompt, unasked, it would be in the way.
      if (config.opensAtStart && !live.isOpened && e.surface === 'terminal' && e.viewport?.isFullscreen === true) {
        live.isOpened = true
        afterDrawing($, () => openByItself($))
      }
      if (e.props.hasSurvey || (await readSidebar($))) return below
      const { Box, Button, Text } = $.ui.resolve(e)
      return (
        <Box key="segment-home">
          <Button key="open-sidebar" plain onPress={() => openTab($, 'home', true).then(() => undefined, () => undefined)}>
            <Text color="claude">☰</Text>
            {' /cockpit'}
          </Button>
          {isSegment(below) ? below : null}
        </Box>
      )
    } catch {
      return below
    }
  })

  // The sidebar: the strip, and under it the tab it is turned to, asked for
  // under the address its area draws at, in the room that is left.
  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e, next) => {
    const ui = $.ui.resolve(e)
    const { Box, Text } = ui
    const isTerminal = e.surface === 'terminal'
    const tab = await shownTab($)
    // An app draws a margin of its own; on a terminal the rows' marks stand in this one.
    const edge = isTerminal ? 1 : 0
    const width = Math.max(20, e.props.bodyColumns - 2 * edge)
    // The small panel a narrow window gets, above the prompt, keeps its rows for the tab.
    const hasRule = isTerminal && e.props.scroll.bodyRows >= 10
    const hasGap = isTerminal && e.props.scroll.bodyRows >= 18
    const above = 1 + (hasRule ? 1 : 0) + (hasGap ? 1 : 0)
    const props = { ...e.props, bodyColumns: width, scroll: { ...e.props.scroll, bodyRows: Math.max(1, e.props.scroll.bodyRows - above) } }
    // One area's fault is said in its place, and the strip still leads elsewhere.
    const drawn = await next({ ...e, requestId: TABS[tab].id, props }).catch((error: unknown) => <Text color="error">{`The ${TABS[tab].title} tab could not draw: ${reasonOf(error)}`}</Text>)
    const { body, start } = isTerminal ? framed(ui, drawn, e.props.isFocused) : { body: drawn }
    // Turned to another tab with the keyboard here: the ring goes along, into the tab.
    if (e.props.isFocused && live.ringAt !== undefined && live.ringAt !== tab && start) afterDrawing($, () => $.ui.focus({ requestId: PANE, key: start }))
    live.ringAt = tab
    const icons = await iconsFor($, e.surface)
    return (
      <Box flexDirection="column" paddingLeft={edge} paddingRight={edge}>
        {drawStrip(ui, { width, tabs: config.tabs, current: tab, icons, hasRule, turn: to => turn($, to) })}
        {hasGap ? <Box key="strip-gap" height={1} /> : null}
        {body}
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: TABS.home.id }, async ($, e) => {
    const ui = $.ui.resolve(e)
    try {
      const [icons, project, asks, glances] = await Promise.all([
        iconsFor($, e.surface),
        readProject($).catch(() => ({ name: '', branch: '' })),
        e.surface === 'terminal' ? askFor($).catch(() => '') : '',
        // One area's fault leaves its line without a state, never the page without a line.
        Promise.all(config.pages.map(p => glanceOf($, p.tab).catch(() => undefined))),
      ])
      // The frame is read only while something runs, so a still page is not drawn six times a second.
      const motion = glances.some(g => g?.look === 'running') ? await readMotion($) : { frame: 0, isMoving: false }
      return drawHome(ui, {
        width: Math.max(20, e.props.bodyColumns),
        rows: e.props.scroll.bodyRows,
        isFocused: e.props.isFocused,
        isTerminal: e.surface === 'terminal',
        icons,
        motion,
        project: project.name,
        branch: project.branch,
        asks,
        pages: config.pages.map((page, i) => ({ page, title: TABS[page.tab].title, ...(glances[i] ? { glance: glances[i] } : {}) })),
        turn: tab => turn($, tab),
      })
    } catch (error) {
      return <ui.Text color="error">{`The home page could not draw: ${reasonOf(error)}`}</ui.Text>
    }
  })
}

/** The tab to draw: the one the sidebar holds, or home where that one is switched off. */
async function shownTab($: EngineInterface): Promise<Tab> {
  const tab = await readTab($)
  return config.tabs.includes(tab) ? tab : 'home'
}

async function stepTab($: EngineInterface, by: -1 | 1) {
  const { tabs } = config
  const at = tabs.indexOf(await shownTab($))
  await turn($, tabs[(at + by + tabs.length) % tabs.length] ?? 'home')
}
