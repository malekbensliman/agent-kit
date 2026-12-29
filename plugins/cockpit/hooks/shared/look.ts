// The visual language (SPEC.md): one glyph and one theme color for each state,
// so a state reads the same in every area.
import { SPINNER } from '../model'
import type { Motion } from './motion'

export const LOOK = {
  running: { glyph: '◐', color: 'claude' },
  waiting: { glyph: '◆', color: 'warning' },
  error: { glyph: '✕', color: 'error' },
  done: { glyph: '✓', color: 'success' },
  idle: { glyph: '○', color: 'inactive' },
} as const

export type Look = keyof typeof LOOK

/** A state's glyph. A running one turns while things move, each row a step on from the last. */
export const glyph = (state: Look, motion: Pick<Motion, 'frame' | 'isMoving'>, row = 0): string =>
  state === 'running' && motion.isMoving ? (SPINNER[(motion.frame + row) % SPINNER.length] ?? LOOK.running.glyph) : LOOK[state].glyph
