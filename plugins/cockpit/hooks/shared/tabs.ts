// The sidebar: one pane, with the cockpit's tabs drawn in it one at a time
// under a strip of their names (hooks/home/). An area draws its tab under an
// address of its own, TABS[tab].id, as if it had a pane to itself.
import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { Tab } from '../../types'
import { whyThrown } from './engine'

export type { Tab }

/** The pane that holds the tabs: what opens, closes, scrolls and has the keyboard. */
export const PANE = 'cockpit'
const PANE_TITLE = 'Cockpit'

/** The tabs, in the strip's order: the address each is drawn under, and its name. */
export const TABS: Readonly<Record<Tab, { id: string; title: string }>> = {
  home: { id: 'cockpit-home', title: 'Home' },
  session: { id: 'cockpit-session', title: 'Session' },
  files: { id: 'cockpit-files', title: 'Files' },
  view: { id: 'cockpit-view', title: 'View' },
  agents: { id: 'cockpit-agents', title: 'Agents' },
  handoffs: { id: 'cockpit-handoffs', title: 'Handoffs' },
  services: { id: 'cockpit-services', title: 'Services' },
  timeline: { id: 'cockpit-timeline', title: 'Timeline' },
  stack: { id: 'cockpit-stack', title: 'Stack' },
  cache: { id: 'cockpit-cache', title: 'Cache' },
}

// The width the sidebar asks for: room for every tab's name in one row. The
// engine gives it 45% of the terminal at most, and a width the person dragged wins.
const COLUMNS = 72

// The tab the sidebar holds, open or not. Written only here.
const current = atom({ plugin: 'cockpit', key: 'sidebarTab' } as const, 'home')
// Whether the sidebar can be seen, kept so that a drawing elsewhere follows it.
const shown = atom({ plugin: 'cockpit', key: 'isSidebarShown' } as const, false)
// Started over at a reload, like what the areas keep of it.
const live = { visits: 0 }

/**
 * How many times a tab came into view: a drawing that finds it changed reads
 * afresh. A hook can't tell it: the engine skips a plugin's own hooks for
 * what the plugin itself opens, closes, scrolls or writes.
 */
export function visits(): number {
  return live.visits
}

/** The tab the sidebar holds. Read in a drawing, the drawing is made again when it changes. */
export async function readTab($: EngineInterface): Promise<Tab> {
  return read($, current)
}

/** Whether the person can see the sidebar now. */
export async function isSidebarShown($: EngineInterface): Promise<boolean> {
  return (await $.ui.panes()).some(pane => pane.id === PANE && pane.isShown && pane.isPlaced)
}

/** Whether the person can see the tab now. Nothing polls for one that is hidden. */
export async function isTabShown($: EngineInterface, tab: Tab): Promise<boolean> {
  return (await read($, current)) === tab && (await isSidebarShown($))
}

/** Turns the sidebar to a tab, without opening it: what the strip, the arrows and the home page do. */
export async function turnTo($: EngineInterface, tab: Tab): Promise<void> {
  if ((await read($, current)) === tab) return
  // Before the write: the drawing it asks for looks at the count.
  live.visits += 1
  await update($, current, () => tab)
  // Another tab starts at its top, wherever the last one was scrolled to.
  await $.ui.scroll({ in: PANE, to: 'start' }).catch(() => undefined)
}

/** Opens the sidebar at a tab; with `focus` it takes the keyboard. False while no surface has room to draw it. */
export async function openTab($: EngineInterface, tab: Tab, focus = false): Promise<boolean> {
  await turnTo($, tab)
  if (!(await isSidebarShown($))) live.visits += 1
  const open = () => $.ui.open({ id: PANE, title: PANE_TITLE, columns: COLUMNS, ...(focus ? { focus } : {}) })
  const wasOpen = (await $.ui.panes()).some(pane => pane.id === PANE)
  let { isPlaced } = await open()
  if (wasOpen && isPlaced && !(await isSidebarShown($))) {
    // The engine only renames a pane that is open: behind another plugin's, it comes forward anew.
    await $.ui.close({ id: PANE })
    isPlaced = (await open()).isPlaced
  }
  await noteSidebar($)
  return isPlaced
}

/** Another conversation took the last one's place: `$.state` started over and the pane stayed, so the pane gets its tab back. */
export async function backTo($: EngineInterface, tab: Tab): Promise<void> {
  await turnTo($, tab)
  await noteSidebar($)
}

export async function closeSidebar($: EngineInterface): Promise<void> {
  await $.ui.close({ id: PANE })
  await noteSidebar($)
}

/** Whether the sidebar shows, asked while drawing: the drawing is made again when it comes or goes. */
export async function readSidebar($: EngineInterface): Promise<boolean> {
  // The kept value only says when to draw again; a window made narrower hides the sidebar with no event.
  await read($, shown)
  return isSidebarShown($)
}

/** The sidebar came or went: what `readSidebar` answered is drawn again. Never throws. */
export async function noteSidebar($: EngineInterface): Promise<void> {
  try {
    const isShown = await isSidebarShown($)
    if ((await read($, shown)) !== isShown) await update($, shown, () => isShown)
  } catch {
    // The next drawing asks for itself.
  }
}

/**
 * What a tab's command does: open the sidebar at the tab, or hide it when the
 * tab is the one shown. Returns what to answer; the engine puts the plugin's
 * name in front of it. Another plugin can refuse the pane, and that is said
 * too: a command whose hook fails is answered as one that nobody knows.
 */
export async function toggleTab($: EngineInterface, tab: Tab): Promise<string> {
  const { title } = TABS[tab]
  try {
    if (await isTabShown($, tab)) {
      await closeSidebar($)
      return 'sidebar hidden; /cockpit shows it again'
    }
    return (await openTab($, tab)) ? `${title} tab open` : `${title} tab open, and drawn once there's room for it`
  } catch (error) {
    return `${title} tab: the panel did not follow: ${whyThrown(error) || 'no reason given'}`
  }
}
