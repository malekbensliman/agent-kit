// Finding the notes: in every checkout of this session's repository, since the
// work of one is often in a worktree of its own, and among those that
// /cockpit-handoff wrote to the home folder.
import type { EngineInterface } from 'claude-code'

import type { Handoff, HandoffsBoard } from '../../types'
import { ask, whyThrown } from '../shared/engine'
import { HOME_NOTES, REPO_NOTES, aboutOf, baseName, checkoutOf, isNote, readCheckouts, titleOf, words, writtenAt } from './model'
import type { Checkout } from './model'

const MOST_CHECKOUTS = 40
const MOST_NOTES = 60
/** A longer note is listed by its name, and not shown. */
const MOST_BYTES = 256 * 1024
/** Checkouts come and go seldom: git is asked for them this often at most. */
const CHECKOUTS_MS = 30_000

const known: { root: string; at: number; checkouts: Checkout[] } = { root: '', at: 0, checkouts: [] }
// Titles by the file's own time and size: a note is read again only once it changed.
const titles = new Map<string, { stamp: string; title: string }>()

async function checkoutsOf($: EngineInterface, root: string): Promise<Checkout[]> {
  const now = await $.clock.now()
  if (known.root !== root || now - known.at > CHECKOUTS_MS || now < known.at) {
    const listed = await ask($, root, ['git', 'worktree', 'list', '--porcelain'])
    Object.assign(known, { root, at: now, checkouts: listed.isOk ? readCheckouts(listed.stdout).slice(0, MOST_CHECKOUTS) : [] })
  }
  return known.checkouts
}

type File = { path: string; name: string; size: number; mtimeMs: number }

/** The notes in a folder. One that isn't there has none; one that can't be read says why. */
async function notesIn($: EngineInterface, folder: string, whys: string[]): Promise<File[]> {
  try {
    const entries = await $.fs.list(folder)
    return entries.filter(e => e.kind === 'file' && !e.isLink && isNote(e.name)).map(e => ({ path: `${folder}/${e.name}`, name: e.name, size: e.size, mtimeMs: e.mtimeMs }))
  } catch (error) {
    if (await $.fs.exists(folder).catch(() => true)) whys.push(`${words(folder, 200)} could not be read: ${whyThrown(error) || 'no reason given'}`)
    return []
  }
}

async function readTitle($: EngineInterface, file: File): Promise<string> {
  const stamp = `${file.mtimeMs}-${file.size}`
  const had = titles.get(file.path)
  if (had?.stamp === stamp) return had.title
  const title = titleOf(file.name, file.size > MOST_BYTES ? '' : String(await $.fs.read(file.path).catch(() => '')))
  titles.set(file.path, { stamp, title })
  return title
}

/** This project's notes, newest first. */
export async function readNotes($: EngineInterface): Promise<Omit<HandoffsBoard, 'plans'>> {
  const root = await $.session.root()
  const checkouts = await checkoutsOf($, root)
  const here = checkoutOf(root, checkouts)
  const all = [here, ...checkouts.filter(c => c.folder !== here.folder)]
  const home = await $.env.get('HOME').catch(() => undefined)
  const whys: string[] = []

  const found: (File & Omit<Handoff, 'path' | 'title' | 'writtenAt'>)[] = []
  const names = new Set<string>()
  const inRepo = await Promise.all(all.map(c => notesIn($, `${c.folder}/${REPO_NOTES}`, whys)))
  all.forEach((c, i) => {
    for (const file of inRepo[i] ?? []) {
      // Branches share their notes: one that stands in several checkouts is one handoff.
      if (names.has(file.name)) continue
      names.add(file.name)
      found.push({ ...file, folder: c.folder, isInRepo: true, ...(c.branch ? { branch: c.branch } : {}), where: file.name })
    }
  })
  for (const file of home ? await notesIn($, `${home}/${HOME_NOTES}`, whys) : []) {
    const about = all.find(c => baseName(c.folder) === aboutOf(file.name))
    if (about) found.push({ ...file, folder: about.folder, isInRepo: false, where: `~/${HOME_NOTES}/${file.name}` })
  }

  const dated = found.map(f => ({ ...f, writtenAt: writtenAt(f.name, f.mtimeMs) })).sort((a, b) => b.writtenAt - a.writtenAt)
  const list = await Promise.all(
    dated.slice(0, MOST_NOTES).map(async ({ name: _, size: __, mtimeMs: ___, ...f }, i): Promise<Handoff> => ({ ...f, where: words(f.where, 300), title: await readTitle($, dated[i]!) })),
  )
  // The main checkout's folder names the project, wherever this session stands.
  return { project: words(baseName((checkouts[0] ?? here).folder), 60), list, more: Math.max(0, dated.length - MOST_NOTES), ...(whys.length ? { why: whys[0]! } : {}) }
}

/** A note's text, or why it can't be shown. */
export async function readText($: EngineInterface, path: string): Promise<{ text: string } | { why: string }> {
  try {
    if ((await $.fs.stat(path)).size > MOST_BYTES) return { why: 'It is too long to show here.' }
    return { text: String(await $.fs.read(path)) }
  } catch (error) {
    return { why: `It could not be read: ${whyThrown(error) || 'no reason given'}` }
  }
}
