// Handoff notes and plans, the pure part: which files are one, what one says
// of itself, and where the project's checkouts are. No `$`.
import type { Handoff, HandoffPlan } from '../../types'
import { clockTime, plain } from '../model'
import { coverTokens } from '../shared/secrets'

/** Where a repository keeps its notes, below the top of a checkout, for any agent to write and read. */
export const REPO_NOTES = '.agents/handoffs'
/** Where /cockpit-handoff writes them, below the home folder, as `<checkout>-<day>-<time>.md`. */
export const HOME_NOTES = '.claude/handoffs'

/** Words from outside, on one line: covered first, then cut. */
export const words = (value: unknown, max = 80): string => plain(typeof value === 'string' ? coverTokens(value.slice(0, 4000)) : '', max)

export const baseName = (path: string) => path.slice(path.lastIndexOf('/') + 1)

export const isNote = (name: string) => /^[^.].*\.md$/i.test(name) && !/^readme\.md$/i.test(name)

/** The checkout a note in the home folder is about, as its name begins with it. */
export const aboutOf = (name: string): string | undefined => /^(.+)-20\d{6}-\d{4}(?:-\d+)?\.md$/.exec(name)?.[1]

export type Checkout = { folder: string; branch: string }

/** The checkouts of a repository, as `git worktree list --porcelain` prints them: the main one first. */
export function readCheckouts(text: string): Checkout[] {
  return text.split('\n\n').flatMap(block => {
    const folder = /^worktree (\/.*)$/m.exec(block)?.[1]
    return folder && !/^(?:bare|prunable)/m.test(block) ? [{ folder, branch: words(/^branch refs\/heads\/(.+)$/m.exec(block)?.[1], 120) }] : []
  })
}

/** The checkout a folder is in: the deepest, as worktrees can stand inside the main one. */
export function checkoutOf(folder: string, checkouts: readonly Checkout[]): Checkout {
  const holds = checkouts.filter(c => folder === c.folder || folder.startsWith(`${c.folder}/`))
  return holds.sort((a, b) => b.folder.length - a.folder.length)[0] ?? { folder, branch: '' }
}

/** When a note was written: as its name says, since a checkout gives the file a time of its own; else by that time. */
export function writtenAt(name: string, mtimeMs: number): number {
  const m = /(?:^|\D)(20\d\d)-?([01]\d)-?([0-3]\d)(?:[-_T]([0-2]\d)([0-5]\d))?(?!\d)/.exec(name)
  if (!m) return mtimeMs
  const at = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4] ?? 0), Number(m[5] ?? 0))
  if (at.getMonth() !== Number(m[2]) - 1) return mtimeMs
  return m[4] === undefined && at.toDateString() === new Date(mtimeMs).toDateString() ? mtimeMs : at.getTime()
}

/** Markdown read as words: without the marks for code and stress, and a link by its text. */
const bare = (text: string | undefined) => words(words(text, 400).replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[`*]|~~/g, ''))

/** What a note is called: its first heading, without the word for what it is. */
export function titleOf(name: string, text: string): string {
  const heading = bare(/^#{1,2}\s+(.+)$/m.exec(text)?.[1]).replace(/^handoff(?: note)?\s*(?:[:–—-]\s*|$)/i, '')
  // The note that git's facts make has no title of its own; its first fence says `<project> @ <branch>`.
  return heading || words(/^\S+ @ \S.*$/m.exec(text)?.[0]) || words(name.replace(/\.md$/i, ''))
}

/** The note that a file is by its path, or undefined for any other file. */
export function noteAt(path: string, text: string): Handoff | undefined {
  const name = baseName(path)
  const folder = path.slice(0, -name.length - REPO_NOTES.length - 2)
  return folder && isNote(name) && path === `${folder}/${REPO_NOTES}/${name}` ? { path, where: name, title: titleOf(name, text), writtenAt: 0, folder, isInRepo: true } : undefined
}

/** A note in the home folder nobody touched for this long is folded away. In a repository a note stays until its work is done. */
const OLD_MS = 7 * 86_400_000

export function groupsOf(list: readonly Handoff[], now: number): { open: Handoff[]; older: Handoff[] } {
  const isOld = (note: Handoff) => !note.isInRepo && now - note.writtenAt > OLD_MS
  return { open: list.filter(note => !isOld(note)), older: list.filter(isOld) }
}

/** A plan is called one, or is in a folder of them: `docs/plans/x.md`, `TODO.md`, never `explanation.md`. */
export const isPlan = (path: string) => /(?:^|[/._ -])(?:plans?|todos?|roadmaps?)(?=[/._ -])/i.test(path)

/** What a plan says of itself: its title, its boxes, and the first step that isn't ticked. */
export function readPlan(name: string, text: string): Pick<HandoffPlan, 'title' | 'done' | 'total' | 'next'> {
  let [title, next, fence] = ['', '', '']
  let [done, total] = [0, 0]
  for (const line of text.split(/\r?\n/)) {
    // Boxes in a block of code are an example.
    const mark = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1] ?? ''
    if (fence || mark) {
      if (!fence) fence = mark
      else if (mark.startsWith(fence) && /^\s*[`~]+\s*$/.test(line)) fence = ''
      continue
    }
    title ||= bare(/^#\s+(.+)$/.exec(line)?.[1])
    const box = /^\s*(?:[-*+]|\d{1,4}[.)])\s+\[([ xX])\]\s+(\S.*)$/.exec(line)
    if (!box) continue
    total += 1
    if (box[1] !== ' ') done += 1
    else next ||= bare(box[2])
  }
  return { title: title || words(baseName(name)), done, total, ...(next ? { next } : {}) }
}

/** A word that sh, bash, zsh and fish all read as it stands. Undefined where one of them would not. */
// eslint-disable-next-line no-control-regex
const shellWord = (text: string) => (/[\u0000-\u001f\u007f'\\!]/.test(text) ? undefined : `'${text}'`)

const ASKED = {
  note: 'Take over the work in this handoff note and finish it. Delete the note with the change that finishes it:',
  plan: 'Carry on with this plan. Begin at the first step that is not ticked, and tick each step in the file once it is done:',
}

export type StartWith = {
  /** The note's or the plan's file. */
  path: string
  folder: string
  isPlan?: boolean
  /** The cockpit's own folder, where this session was given it on the command line. */
  pluginDir?: string
  /** The plugins switched on or off there. */
  plugins?: Readonly<Record<string, boolean>>
}

/** The command that starts a session on a note or a plan, to be typed or pasted. Undefined where a path can't be typed safely. */
export function startCommand({ path, folder, isPlan = false, pluginDir, plugins }: StartWith): string | undefined {
  const switched = Object.entries(plugins ?? {}).filter(([name, isOn]) => /^[\w.-]+@[\w.-]+$/.test(name) && typeof isOn === 'boolean')
  const parts = ['cd', shellWord(folder), '&&', 'claude']
  if (pluginDir) parts.push('--plugin-dir', shellWord(pluginDir))
  if (switched.length) parts.push('--settings', shellWord(JSON.stringify({ enabledPlugins: Object.fromEntries(switched) })))
  // The path attaches the file itself to the prompt.
  const at = path.includes('"') ? undefined : /\s/.test(path) ? `"${path}"` : path
  parts.push(at && shellWord(`${ASKED[isPlan ? 'plan' : 'note']} @${at}`))
  return parts.every(part => part) ? parts.join(' ') : undefined
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** A moment in words that don't age on screen: `14:05` today, `Dec 4` on another day. */
export function when(at: number, now: number): string {
  const [d, n] = [new Date(at), new Date(now)]
  if (d.toDateString() === n.toDateString()) return clockTime(at)
  return `${MONTHS[d.getMonth()]} ${d.getDate()}${d.getFullYear() === n.getFullYear() ? '' : ` ${d.getFullYear()}`}`
}
