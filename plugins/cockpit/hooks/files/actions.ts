// What each press does. Every change is made from the value as it stands
// when the press lands, never from what was drawn, so two quick presses both
// count.
import type { EngineInterface, RenderSurface } from 'claude-code'

import type { FilesNote } from '../../types'
import type { Row } from './model'
import { canAutoOpen, entryIn, foldersAbove, keyOf, nameOf, toggleFold } from './model'
import { copyPath, editInTerminal, mention, openOutside } from './open'
import type { OpenHow } from './open'
import { failedPreview, loadPreview } from './preview'
import { ensureRoot, readNow } from './refresh'
import { changeFolds, changePreview, changeView, readPreview, readStatus, readView, setNote } from './state'

/** A folder opens or closes, and stays so whatever Claude's work does; a file is shown, or put away. */
export async function pressRow($: EngineInterface, row: Row): Promise<void> {
  const r = await ensureRoot($)
  if (row.kind === 'dir') {
    const key = keyOf(row.path, r.isCaseless)
    const home = new Set([...foldersAbove(r.home), r.home].filter(Boolean).map(f => keyOf(f, r.isCaseless)))
    const canAuto = canAutoOpen({ name: nameOf(row.path), isIgnored: row.isIgnored, repo: row.repo })
    await changeFolds($, f => toggleFold(f, key, entryIn(f.hand, key) ?? (home.has(key) || (f.auto.includes(key) && canAuto))))
    await readNow($, {})
    return
  }
  if (row.kind !== 'file' && row.kind !== 'link' && row.kind !== 'gone') return
  if ((await readView($)).chosen === row.path) return closePreview($)
  await choose($, row.path)
}

/** Shows a file: the tab says it is reading until the preview lands. */
export async function choose($: EngineInterface, path: string): Promise<void> {
  await changeView($, v => ({ ...v, chosen: path }))
  await setNote($, null)
  await changePreview($, () => null)
  const r = await ensureRoot($)
  const status = await readStatus($)
  const git = status?.kind === 'repo' ? Object.entries(status.files).find(([p]) => keyOf(p, r.isCaseless) === keyOf(path, r.isCaseless))?.[1] : undefined
  const now = await $.clock.now()
  const shown = await loadPreview($, r, path, { git, now }).catch((error: unknown) => failedPreview(path, now, error))
  if ((await readView($)).chosen === path) await changePreview($, () => shown)
}

export async function closePreview($: EngineInterface): Promise<void> {
  await changeView($, v => ({ isTouchedOnly: v.isTouchedOnly, ...(v.focus ? { focus: v.focus } : {}) }))
  await changePreview($, () => null)
  await setNote($, null)
}

/** Moves the lines shown by `step`; past the window held, reads the file again around them. */
export async function pagePreview($: EngineInterface, step: number, rows: number): Promise<void> {
  const shown = await readPreview($)
  if (!shown || shown.kind !== 'text' || !shown.lines || shown.startLine === undefined) return
  const total = shown.totalLines ?? shown.lines.length
  const target = Math.max(1, Math.min((shown.from ?? 1) + step, Math.max(1, total - rows + 1)))
  const last = Math.min(total, target + rows - 1)
  const isHeld = target >= shown.startLine && last <= shown.startLine + shown.lines.length - 1
  if (isHeld) {
    await changePreview($, p => (p && p.path === shown.path ? { ...p, from: target } : p))
    return
  }
  const r = await ensureRoot($)
  const status = await readStatus($)
  const now = await $.clock.now()
  const fresh = await loadPreview($, r, shown.path, { git: status?.kind === 'repo' ? entryIn(status.files, shown.path) : undefined, from: target, now }).catch(() => undefined)
  if (fresh && (await readView($)).chosen === shown.path) await changePreview($, () => fresh)
}

export async function toggleTouched($: EngineInterface): Promise<void> {
  await changeView($, v => ({ ...v, isTouchedOnly: !v.isTouchedOnly }))
}

export async function refreshAll($: EngineInterface): Promise<void> {
  await readNow($, { isStatus: true, isAll: true })
}

async function said($: EngineInterface, note: FilesNote) {
  await setNote($, note)
}

export async function pressOpen($: EngineInterface, path: string, how: OpenHow): Promise<void> {
  await said($, await openOutside($, await ensureRoot($), path, how))
}

export async function pressEdit($: EngineInterface, path: string, surface: RenderSurface): Promise<void> {
  const note = await editInTerminal($, await ensureRoot($), path, surface)
  await said($, note)
  await readNow($, { isStatus: true, folders: [path.slice(0, Math.max(0, path.lastIndexOf('/')))] })
}

export async function pressCopy($: EngineInterface, path: string, surface: RenderSurface): Promise<void> {
  await said($, await copyPath($, await ensureRoot($), path, surface))
}

export async function pressMention($: EngineInterface, path: string): Promise<void> {
  await said($, await mention($, await ensureRoot($), path))
}
