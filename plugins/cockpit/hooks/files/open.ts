// Handing a file to the person's own programs, on their press only. The
// system's default action can run a file (a `.command`, an `.app`, a script),
// so text opens in the text editor (`open -t`), anything else is shown in
// Finder (`open -R`), and nothing is ever opened by its default action.
import type { EngineInterface, RenderSurface } from 'claude-code'

import type { FilesNote, FilesRoot } from '../../types'
import { plain } from '../model'
import { ask } from '../shared/engine'
import { guardOf, judge, whereOf } from './guard'
import { coverSeen, editorArgv, mentionOf, mentionPath, underRoot } from './model'

export type OpenHow = 'text' | 'reveal'

/** Why nothing can open on the person's screen from here, or undefined when it can. */
async function cannotOpen($: EngineInterface): Promise<string | undefined> {
  const info = await $.session.info().catch(() => undefined)
  if (info?.isWorkspaceRemote) return 'the files are on another machine, so nothing opens on this one'
  if (info?.isHosted) return 'this session runs on a server, so nothing opens on your screen'
  if ((await $.env.get('SSH_CONNECTION')) || (await $.env.get('SSH_TTY'))) return 'over ssh it would open on the other machine, not on your screen'
  return undefined
}

const note = (text: string, isError: boolean, at: number): FilesNote => ({ text: plain(coverSeen(text), 160), isError, at })

const OUT = 'it leads outside the folder'

/**
 * The place a program is given to show a file's text: the one the guard
 * judged, every link followed, so that a link turned elsewhere a moment later
 * opens nothing that was not looked at. Or why there is none.
 */
async function judgedPlace($: EngineInterface, r: FilesRoot, rel: string): Promise<{ abs: string } | { why: string; isGuard?: boolean }> {
  const verdict = await judge($, r, rel)
  // The fence first: what leaves the folder is not opened, whatever else is true of it.
  if (verdict.where?.is === 'outside') return { why: OUT }
  if (verdict.where?.is === 'missing') return { why: 'it is not there any more' }
  if (verdict.why) return { why: verdict.why, isGuard: true }
  return verdict.where?.is === 'inside' ? { abs: verdict.where.real } : { why: "where it really is can't be looked at" }
}

export async function openOutside($: EngineInterface, r: FilesRoot, rel: string, how: OpenHow): Promise<FilesNote> {
  const now = await $.clock.now()
  const why = await cannotOpen($)
  if (why) return note(`Can't open it: ${why}. Copy the path instead.`, true, now)
  const info = await $.session.info().catch(() => undefined)
  if (info?.platform && info.platform !== 'macos') return note(`Opening is for macOS for now; on ${info.platform}, copy the path instead.`, true, now)
  let abs: string
  if (how === 'text') {
    // An editor shows what is in a file, so it gets the place the guard judged, or nothing.
    const place = await judgedPlace($, r, rel)
    if ('why' in place) return note(place.isGuard ? `Not opened: ${place.why}. It can be shown in Finder.` : `Can't open it: ${place.why}.`, true, now)
    abs = place.abs
  } else {
    // Finder shows the row's own entry and nothing of what is in it: a guarded file too, but nothing that leaves the folder.
    const where = await whereOf($, r, `${r.root}/${rel}`)
    if (where.is !== 'inside') return note(`Can't show it: ${where.is === 'outside' ? OUT : where.is === 'missing' ? 'it is not there any more' : "where it really is can't be looked at"}.`, true, now)
    abs = `${r.root}/${rel}`
  }
  // `open` takes `--` before its paths, like any getopt program.
  const argv = how === 'text' ? ['open', '-t', '--', abs] : ['open', '-R', '--', abs]
  const answer = await ask($, r.root, argv, 10_000)
  if (!answer.isOk) return note(`open failed: ${answer.why}`, true, now)
  return note(how === 'text' ? 'Opened in your text editor.' : 'Shown in Finder.', false, now)
}

/** `$EDITOR` takes the terminal until it exits; the session draws again after. */
export async function editInTerminal($: EngineInterface, r: FilesRoot, rel: string, surface: RenderSurface): Promise<FilesNote> {
  const now = await $.clock.now()
  if (surface !== 'terminal') return note('Only the terminal can hand its screen to $EDITOR. Use open instead.', true, now)
  const info = await $.session.info().catch(() => undefined)
  if (info?.isWorkspaceRemote) return note("Can't edit here: the files are on another machine.", true, now)
  const editor = editorArgv((await $.env.get('VISUAL')) || (await $.env.get('EDITOR')))
  if ('why' in editor) return note(`Can't edit here: ${editor.why}.`, true, now)
  const place = await judgedPlace($, r, rel)
  if ('why' in place) return note(place.isGuard ? `Not opened: ${place.why}.` : `Can't edit it: ${place.why}.`, true, now)
  const abs = place.abs
  const name = plain(editor.argv[0]?.slice(editor.argv[0].lastIndexOf('/') + 1), 24)
  try {
    // An absolute path starts with `/`, so no editor takes it for an option.
    const ran = await $.process.run([...editor.argv, abs], { cwd: r.root, terminal: true })
    return note(ran.exitCode === 0 ? `Back from ${name}.` : `${name} exited with ${ran.exitCode}.`, ran.exitCode !== 0, await $.clock.now())
  } catch (error) {
    return note(`Can't hand the screen to ${name}: ${error instanceof Error ? error.message : String(error)}`, true, now)
  }
}

const NOT_COPIED: Record<string, string> = {
  'no-surface': 'nothing draws here to copy on',
  'no-clipboard': 'no clipboard was reached',
  unanswered: 'the app did not answer, so it may have copied',
  refused: 'something refused it',
}

export async function copyPath($: EngineInterface, r: FilesRoot, rel: string, surface: RenderSurface): Promise<FilesNote> {
  const now = await $.clock.now()
  // A path is pasted into shells: one that holds a line break or an escape would run or draw as more than a path.
  if (/[\p{Cc}\p{Zl}\p{Zp}]/u.test(`${r.root}/${rel}`)) return note('Not copied: the name holds a line break or a control character, which a paste would act on.', true, now)
  const copied = await $.ui.copy({ text: `${r.root}/${rel}`, surface }).catch(() => ({ isCopied: false as const, reason: 'refused' as const }))
  if (copied.isCopied) return note('Path copied.', false, now)
  return note(`Not copied: ${NOT_COPIED[copied.reason] ?? 'the surface did not take it'}.`, true, now)
}

/**
 * The file named in the prompt, where the caret is, for the person to send or
 * not. Never a guarded file, which would hand Claude what its rules keep from
 * it, nor a name that could put words of its own in the prompt.
 */
export async function mention($: EngineInterface, r: FilesRoot, rel: string): Promise<FilesNote> {
  const now = await $.clock.now()
  // Named from the session's folder, as Claude Code will read it, so the prompt means the file the guard judged.
  const cwd = await Promise.resolve()
    .then(() => $.session.cwd())
    .catch(() => undefined)
  // Where the session's folder can't be asked, it is where it was when the root was found.
  const home = cwd === undefined ? r.home : underRoot([r.root, r.real], cwd, cwd)
  const named = mentionOf(mentionPath(r.root, home, rel))
  if ('why' in named) return note(`Not named: ${named.why}. Copy the path instead.`, true, now)
  const guard = await guardOf($, r, rel)
  if (guard) return note(`Not named: ${guard}.`, true, now)
  const filled = await $.prompt.fill({ text: named.text, mode: 'insert' }).catch(() => ({ isFilled: false as const, refusal: undefined }))
  if (filled.isFilled) return note('Named in the prompt.', false, now)
  const why = filled.refusal === 'dialog' ? 'a dialog has the keys' : filled.refusal === 'no_composer' ? 'there is no prompt box here' : 'the prompt did not take it'
  return note(`Not named: ${why}.`, true, now)
}
