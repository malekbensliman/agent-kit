// The ink pictures are drawn in: light on a dark theme, dark on a light one,
// and dark on a card of paper where the theme doesn't say what it is.
import type { EngineInterface } from 'claude-code'

import type { Ink } from './math'

export type InkChoice = 'auto' | Ink

// The theme as /config last said it: asked again after a few seconds, so a change shows.
const live: { theme?: { name: string; at: number } } = {}
const FRESH_MS = 5000

export const inkOf = (theme: string): Ink => (theme.startsWith('dark') ? 'dark' : theme.startsWith('light') ? 'light' : 'any')

export async function inkNow($: EngineInterface, choice: InkChoice): Promise<Ink> {
  if (choice !== 'auto') return choice
  const now = await $.clock.now()
  if (!live.theme || now - live.theme.at > FRESH_MS || now < live.theme.at) {
    const rows = await $.config.list().catch(() => [])
    const value = rows.find(r => r.key === 'theme')?.value
    live.theme = { name: typeof value === 'string' ? value : '', at: now }
  }
  return inkOf(live.theme.name)
}

/** A setting changed: the theme is asked for again. */
export function forgetTheme() {
  live.theme = undefined
}
