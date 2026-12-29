// What the sidebar holds, as the home page lists it: each tab's letter, icon
// and one line of what it is for. No `$`.
import type { ThemeKey } from 'claude-code'

import type { IconSet } from '../shared/icons'
import type { Tab } from '../shared/tabs'

export type PageTab = Exclude<Tab, 'home'>

export type Page = {
  tab: PageTab
  /** The setting that turns it off. */
  setting: string
  /** Opens it while the page has the keyboard. */
  letter: string
  icon: Record<IconSet, string>
  color: ThemeKey
  what: string
}

export const PAGES: readonly Page[] = [
  { tab: 'session', setting: 'sessionTab', letter: 'e', icon: { nerd: '\u{f0e4}', unicode: '◎' }, color: 'claude', what: 'Questions waiting for you, what was allowed, the last turn' },
  { tab: 'files', setting: 'filesTab', letter: 'f', icon: { nerd: '\u{f07c}', unicode: '▤' }, color: 'suggestion', what: 'The folder as a tree, live while Claude works in it' },
  { tab: 'view', setting: 'viewTab', letter: 'v', icon: { nerd: '\u{f06e}', unicode: '◫' }, color: 'planMode', what: 'Plans and answers, with formulas and diagrams drawn' },
  { tab: 'agents', setting: 'agentsTab', letter: 'a', icon: { nerd: '\u{f0c0}', unicode: '☷' }, color: 'claude', what: 'Who works on what, for how long, and what they said' },
  { tab: 'handoffs', setting: 'handoffsTab', letter: 'h', icon: { nerd: '\u{f064}', unicode: '⇢' }, color: 'autoAccept', what: 'Work to go on from in another session: notes, and plans' },
  { tab: 'services', setting: 'servicesTab', letter: 's', icon: { nerd: '\u{f0c2}', unicode: '◌' }, color: 'success', what: 'Rollouts, cloud services, deployments and CI runs' },
  { tab: 'timeline', setting: 'timelineTab', letter: 't', icon: { nerd: '\u{f1da}', unicode: '↺' }, color: 'warning', what: 'The files as they were at each prompt, to go back to' },
  { tab: 'stack', setting: 'stackTab', letter: 'k', icon: { nerd: '\u{f1b3}', unicode: '≣' }, color: 'merged', what: 'Plugins, skills, servers and rules that are live here' },
  { tab: 'cache', setting: 'cacheTab', letter: 'c', icon: { nerd: '\u{f0e7}', unicode: '◔' }, color: 'permission', what: 'What requests cost, and how much of your plan is used' },
]

/** What `/cockpit <word>` takes besides a tab's own name. */
const OTHER_WORDS: Readonly<Record<string, Tab>> = { questions: 'session', log: 'session', subagents: 'agents', answer: 'view', plan: 'view', usage: 'cache', git: 'files' }

/** The tab a word names, if it names one. */
export function tabOf(word: string): Tab | undefined {
  if (word === 'home') return 'home'
  return PAGES.find(p => p.tab === word)?.tab ?? OTHER_WORDS[word]
}
