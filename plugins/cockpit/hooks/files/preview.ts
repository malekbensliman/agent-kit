// A chosen file, shown in the tab: a window of its lines, a picture, or why
// neither. A secret is never read at all, and nothing outside the root is
// shown, whatever a link or a `..` says.
import type { EngineInterface } from 'claude-code'

import type { FilesGit, FilesPreview, FilesRoot } from '../../types'
import { plain } from '../model'
import { firstChangeOf } from './git'
import { judge } from './guard'
import { coverSeen, coverText, isBinary, linesWindow, pngSize, previewStart, typeOf, whyInWords } from './model'

/** Lines held in state at once: a window to page in, never the whole file. */
export const PREVIEW_HOLD = 400
/** Past this a file is not read: one read of `$.fs` holds 4 MiB at most. */
export const PREVIEW_MAX = 4 * 1024 * 1024
/** A picture drawn from bytes holds 2 MiB at most. */
export const IMAGE_MAX = 2 * 1024 * 1024

const decode = (base64: string) => Uint8Array.from(atob(base64), c => c.charCodeAt(0))

/** A file whose read failed: it says why in a person's words, and is never left as "reading". */
export function failedPreview(path: string, now: number, error: unknown): FilesPreview {
  return { path, at: now, kind: 'failed', why: plain(coverSeen(whyInWords(error instanceof Error ? error.message : String(error))), 120) }
}

export type PreviewOptions = { git?: FilesGit; from?: number; now: number }

export async function loadPreview($: EngineInterface, r: FilesRoot, rel: string, o: PreviewOptions): Promise<FilesPreview> {
  const base = { path: rel, at: o.now }
  // Asked before anything is read or diffed: the name, where it leads, the rules.
  const verdict = await judge($, r, rel)
  const where = verdict.where
  // A link that leaves the folder for an ordinary file says where it goes; one to a secret gets the lock's words.
  if (where?.is === 'outside' && !verdict.isSecret) return { ...base, kind: 'outside', why: plain(coverSeen(where.real), 200) }
  // A link with no landing place: its target is gone, or the look was refused. The engine answers both alike.
  if (where?.is === 'unknown' && where.isLink) return { ...base, kind: 'outside', why: 'nowhere' }
  if (verdict.why) return { ...base, kind: 'guarded', why: verdict.why }
  if (where?.is !== 'inside') {
    const isDeleted = Boolean(o.git && (o.git.xy[0] === 'D' || o.git.xy[1] === 'D'))
    return { ...base, kind: isDeleted ? 'deleted' : 'gone' }
  }

  // What is read is the place that was judged, and only while it is still that place:
  // a link moved since the guard looked would otherwise be read unjudged.
  const abs = where.real
  let stat: Awaited<ReturnType<EngineInterface['fs']['stat']>>
  try {
    stat = await $.fs.stat(abs, { resolve: true })
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error)
    return /ENOENT/.test(why) ? { ...base, kind: 'gone' } : { ...base, kind: 'failed', why: plain(coverSeen(why), 120) }
  }
  if (stat.realPath !== abs) return { ...base, kind: 'guarded', why: 'where it leads changed as it was read' }
  const inside = where.inside
  const facts = { size: stat.size, mtimeMs: stat.mtimeMs }
  if (stat.kind === 'dir') return { ...base, ...facts, kind: 'folder', why: inside || '.' }
  if (stat.kind === 'other') return { ...base, ...facts, kind: 'binary', type: 'not a regular file' }
  if (stat.size === 0) return { ...base, ...facts, kind: 'empty' }

  const type = typeOf(rel)
  if (type === 'PNG image') {
    if (stat.size > IMAGE_MAX) return { ...base, ...facts, kind: 'binary', type, why: 'too large to draw here' }
    const { base64 } = await $.fs.read(abs, { as: 'bytes' })
    const size = pngSize(decode(base64.slice(0, 44)))
    if (size) return { ...base, ...facts, kind: 'image', type, png: base64, ...size }
    return { ...base, ...facts, kind: 'binary', why: 'its name says PNG, its bytes do not' }
  }
  if (stat.size > PREVIEW_MAX) return { ...base, ...facts, kind: 'huge', ...(type ? { type } : {}) }
  const head = await $.fs.read(abs, { as: 'bytes', length: 8000 })
  if (isBinary(decode(head.base64))) return { ...base, ...facts, kind: 'binary', ...(type ? { type } : {}) }

  // Covered whole before a window is cut, so a key that starts above the window is still covered.
  const text = coverText(await $.fs.read(abs))
  const firstChange = o.git && o.git.xy !== '??' ? await firstChangeOf($, r, rel) : undefined
  const from = o.from ?? previewStart(firstChange)
  const held = linesWindow(text, Math.max(1, from - 50), PREVIEW_HOLD)
  return {
    ...base,
    ...facts,
    kind: 'text',
    lines: held.lines,
    startLine: held.startLine,
    totalLines: held.totalLines,
    from: Math.max(1, Math.min(from, held.totalLines)),
    ...(firstChange ? { firstChange } : {}),
  }
}
