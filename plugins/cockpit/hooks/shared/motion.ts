// The one animation clock. Nothing moves unless Claude works and `effects` is
// on (SPEC.md), so every area reads its frame here and none starts a timer of
// its own to draw with.
import { atom, read, update } from 'claude-code'
import type { EngineInterface, On } from 'claude-code'

import { settings } from './settings'

const frame = atom({ plugin: 'cockpit', key: 'frame' } as const, 0)
const isWorking = atom({ plugin: 'cockpit', key: 'isWorking' } as const, false)

// About six frames a second, the pace of text-drawn motion.
const FRAME_MS = 160

const clock: { ticker?: ReturnType<EngineInterface['clock']['every']> } = {}

export type Motion = {
  /** Counts up while things move; stands still otherwise. */
  frame: number
  /** Whether to draw motion at all: Claude works and `effects` is on. */
  isMoving: boolean
  /** Whether the main loop is in a turn. */
  isWorking: boolean
}

/** Read it while drawing: the drawing is made again at each frame, only while things move. */
export async function readMotion($: EngineInterface): Promise<Motion> {
  const [n, working] = await Promise.all([read($, frame), read($, isWorking)])
  return { frame: n, isWorking: working, isMoving: working && settings.hasMotion }
}

function startTicker($: EngineInterface) {
  if (settings.hasMotion && !clock.ticker) clock.ticker = $.clock.every(FRAME_MS, () => void update($, frame, n => (n + 1) % 100_000))
}

function stopTicker() {
  clock.ticker?.cancel()
  clock.ticker = undefined
}

export function registerMotion(on: On) {
  on('turn.start', {}, async ($, e, next) => {
    if (e.agentId === undefined) {
      await update($, isWorking, () => true)
      startTicker($)
    }
    return next(e)
  })

  on('turn.complete', {}, async ($, e, next) => {
    if (e.agentId === undefined) {
      stopTicker()
      await update($, isWorking, () => false)
    }
    return next(e)
  })
}
