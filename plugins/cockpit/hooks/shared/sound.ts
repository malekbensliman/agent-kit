// The three chimes, on a change of state and only when `sounds` is on.
import type { EngineInterface } from 'claude-code'

import { settings } from './settings'

/** decision: Claude needs the person. error: something failed. done: work finished. */
export type Chime = 'decision' | 'error' | 'done'

export function chime($: EngineInterface, clip: Chime) {
  if (settings.hasSounds) void $.audio.play({ asset: `sounds/${clip}.wav` }).catch(() => undefined)
}
