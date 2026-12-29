// The one thing the tab does outside this session, and only on a person's
// press: a new tab in the terminal they are in, with the command for a session
// typed into their own shell there. Ghostty is asked through its scripting,
// tmux through its own command. Anywhere else the command is copied.
import { atom, read } from 'claude-code'
import type { EngineInterface, RenderSurface } from 'claude-code'

import type { Handoff, HandoffPlan } from '../../types'
import { whyThrown } from '../shared/engine'
import { startCommand } from './model'

export type Place = 'ghostty' | 'tmux'

/** The terminal this session stands in, where the cockpit knows how to open a tab in it. */
export async function placeHere($: EngineInterface): Promise<Place | undefined> {
  const [tmux, program, resources] = await Promise.all([$.env.get('TMUX'), $.env.get('TERM_PROGRAM'), $.env.get('GHOSTTY_RESOURCES_DIR')])
  // Inside tmux a tab is one of its windows, whatever terminal stands around it.
  if (tmux) return 'tmux'
  // Ghostty is scripted on the Mac alone.
  return (program === 'ghostty' || resources) && (await $.session.info()).platform === 'macos' ? 'ghostty' : undefined
}

// The command comes in as an argument: it is never part of the script.
const OPEN_TAB = `on run argv
	tell application "Ghostty"
		set cfg to new surface configuration
		set initial input of cfg to (item 1 of argv) & linefeed
		if (count of windows) is 0 then
			new window with configuration cfg
		else
			new tab in front window with configuration cfg
		end if
	end tell
end run
`

/** Opens a tab and types the command there. Undefined once it is done, else why it is not. */
async function openTab($: EngineInterface, place: Place, command: string): Promise<string | undefined> {
  const run = async (argv: string[], stdin?: string) => {
    const r = await $.process.run(argv, { timeoutMs: 20_000, ...(stdin === undefined ? {} : { stdin }) })
    if (r.exitCode !== 0) throw new Error(r.stderr.trim() || `${argv[0]} gave no reason`)
    return r.stdout.trim()
  }
  try {
    if (place === 'ghostty') await run(['osascript', '-', command], OPEN_TAB)
    else {
      const pane = await run(['tmux', 'new-window', '-P', '-F', '#{pane_id}'])
      // Typed as it is, no word of it read as the name of a key; then Enter.
      await run(['tmux', 'send-keys', '-t', pane, '-l', '--', command])
      await run(['tmux', 'send-keys', '-t', pane, 'Enter'])
    }
    return undefined
  } catch (error) {
    const why = whyThrown(error)
    // macOS asks once whether one program may steer another, and keeps to a no.
    if (/-1743|not authori[sz]ed/i.test(why)) return 'macOS does not let it steer Ghostty (System Settings, Privacy & Security, Automation)'
    return why || 'it gave no reason'
  }
}

// The engine's own list of the plugins this session loaded.
const plugins = atom({ plugin: 'engine', key: 'plugins' } as const, undefined)

/** What makes the new session like this one: the cockpit, where the command line gave it, and the plugins switched there. */
async function likeThis($: EngineInterface) {
  const [loaded, flags] = await Promise.all([read($, plugins).catch(() => undefined), $.settings.read({ source: 'flag' }).catch(() => undefined)])
  const isGiven = loaded?.some(p => p.name === $.plugin.name && p.scope === 'session') === true
  return { ...(isGiven ? { pluginDir: $.plugin.root } : {}), plugins: (flags as { enabledPlugins?: Record<string, boolean> } | undefined)?.enabledPlugins ?? {} }
}

export type Started = { isStarted: boolean; text: string }

/** Starts a session for a note or a plan in a new tab; where none can be opened, the command is copied, and the answer says so. */
export async function startSession($: EngineInterface, work: Handoff | HandoffPlan, surface: RenderSurface): Promise<Started> {
  const command = startCommand({ path: work.path, folder: work.folder, isPlan: 'total' in work, ...(await likeThis($)) })
  if (!command) return { isStarted: false, text: "Its path holds a sign that a shell reads for itself, so there's no command for it." }
  const place = await placeHere($)
  const why = place ? await openTab($, place, command) : undefined
  if (place && why === undefined) return { isStarted: true, text: '' }
  const { isCopied } = await $.ui.copy({ text: command, surface }).catch(() => ({ isCopied: false }))
  return { isStarted: false, text: `${why ? `No tab opened: ${why}. ` : ''}${isCopied ? 'The command is copied: paste it in a new terminal tab.' : 'The command could not be copied.'}` }
}
