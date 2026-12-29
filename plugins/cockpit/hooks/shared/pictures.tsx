// Whether this terminal draws pictures. The engine knows only once one is on
// the screen: so as the session starts, one that nobody can see, a single
// see-through pixel, stands above the prompt, and the engine is asked what
// became of it. It goes as soon as that is known.
import { atom, read, update } from 'claude-code'
import type { EngineInterface, On } from 'claude-code'

import type { PicturesDrawn } from '../../types'
import { afterDrawing } from './after'

const drawn = atom({ plugin: 'cockpit', key: 'picturesDrawn' } as const, null)

const PIXEL_KEY = 'pictures-pixel'
const PIXEL = { rgba: 'AAAAAA==', width: 1, height: 1 }

// Started over at a reload; the atom is what lasts.
const live = { isAsking: false }

/** Whether pictures are drawn here, or why not; null until the engine has said. Read while drawing, it draws again once that is known. */
export async function readDrawn($: EngineInterface): Promise<PicturesDrawn | null> {
  return read($, drawn)
}

/** What the engine says of a picture that is on the screen; undefined for one that isn't there yet. */
export function drawnBy(answer: { deny?: string; fix?: string }): PicturesDrawn | undefined {
  if (answer.deny === undefined) return { isDrawn: true }
  if (answer.fix === 'tmux-passthrough') return { isDrawn: false, why: 'tmux holds pictures back: it needs allow-passthrough and focus-events on' }
  return /draws its alt/.test(answer.deny) ? { isDrawn: false, why: 'this terminal draws no pictures' } : undefined
}

async function askTerminal($: EngineInterface, requestId: string) {
  try {
    let said: PicturesDrawn | undefined
    for (let tries = 0; !said && tries < 12; tries++) {
      if (tries) await $.clock.sleep(Math.min(50 * tries, 400))
      said = drawnBy(await $.ui.blit({ requestId, key: PIXEL_KEY, source: PIXEL }))
    }
    await update($, drawn, () => said ?? { isDrawn: false, why: "whether this terminal draws pictures couldn't be asked" })
  } finally {
    live.isAsking = false
  }
}

export function registerPictures(on: On) {
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const below = await next(e)
    if (e.surface !== 'terminal' || (await read($, drawn)) !== null) return below
    const { Box, Image } = $.ui.resolve(e)
    if (!live.isAsking) {
      live.isAsking = true
      const { requestId } = e
      afterDrawing($, () => askTerminal($, requestId))
    }
    return (
      <Box key="pictures-asked" flexDirection="column">
        {below}
        <Box key="pictures-pixel-box" position="absolute" top={0} right={0}>
          <Image key={PIXEL_KEY} source={PIXEL} columns={1} rows={1} alt=" " />
        </Box>
      </Box>
    )
  })
}
