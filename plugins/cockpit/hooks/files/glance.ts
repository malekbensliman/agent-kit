// The Files tab in a few words, for the home page, and the project's name.
import type { EngineInterface } from 'claude-code'

import { afterDrawing } from '../shared/after'
import type { Glance } from '../shared/glance'
import { countStatus, countWords, displayName } from './model'
import { ensureRoot, isStale, readSoon } from './refresh'
import { readRoot, readStatus } from './state'

/** The folder's own name and its branch, as far as git was asked. */
export async function readProject($: EngineInterface): Promise<{ name: string; branch: string }> {
  const [root, status] = await Promise.all([readRoot($), readStatus($)])
  const name = root ? displayName(root.root.slice(root.root.lastIndexOf('/') + 1)) : ''
  return { name, branch: status?.kind === 'repo' ? displayName(status.branch || status.commit.slice(0, 7)) : '' }
}

/** Git's status read again, soon. A drawing may ask. */
export function freshenFiles($: EngineInterface) {
  afterDrawing($, async () => {
    await ensureRoot($)
    readSoon($, { isStatus: true })
  })
}

export async function filesGlance($: EngineInterface): Promise<Glance | undefined> {
  const status = await readStatus($)
  if (await isStale($)) freshenFiles($)
  if (!status) return undefined
  if (status.kind === 'none') return { text: 'not a git repository' }
  if (status.kind === 'failed') return { text: "git didn't answer", look: 'error' }
  const counts = countStatus(status.files)
  if (!counts.changed && !counts.conflicts && !status.dropped) return { text: 'clean', look: 'done' }
  return { text: countWords(counts, 'tiny', status.dropped).map(w => w.text).join(', '), look: counts.conflicts ? 'error' : 'waiting' }
}
