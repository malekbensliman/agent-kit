// Work that a drawing starts: a read gone stale, a picture to make, a pane to open.
//
// Until a drawing is answered the engine refuses every write made with its
// `$`, since drawing is pure, and when a newer drawing takes its place, what it
// had under way is cut off. A timer of no length doesn't get past that: on a
// busy machine it fires before the drawing is answered.
import { atom, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

// Written back unchanged, to ask whether writing is allowed yet. Nothing reads it.
const probe = atom({ plugin: 'cockpit', key: 'probe' } as const, 0)

// Some 14 seconds in all: the engine gives a hook 10 of its own time.
const TRIES = 60
const LONGEST_MS = 250

/** Runs `work` once the drawing that `$` came with is over. Asked from anywhere else, it runs just after. */
export function afterDrawing($: EngineInterface, work: () => unknown) {
  attempt($, work, 0)
}

function attempt($: EngineInterface, work: () => unknown, tries: number) {
  $.clock.after(Math.min(10 * tries, LONGEST_MS), () => {
    void update($, probe, n => n)
      .then(
        () => true,
        () => false,
      )
      .then(isOver => {
        if (isOver) return work()
        if (tries < TRIES) attempt($, work, tries + 1)
        return undefined
      })
      // What fails says so where it is shown.
      .catch(() => undefined)
  })
}

/** Whether a call failed only because a newer drawing took the place of the one that made it: it says nothing about what was asked. */
export function isCutOff(error: unknown): boolean {
  return /\bsuperseded\b/.test(error instanceof Error ? error.message : String(error))
}
