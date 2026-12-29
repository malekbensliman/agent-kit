// Which icons the tabs draw. Ghostty carries a copy of the Nerd Font symbols,
// so there they need no set-up; elsewhere nobody can say, and plain marks that
// every font has are drawn unless the person asks for the others.
import type { EngineInterface, PluginOptions, RenderSurface } from 'claude-code'

export type IconSet = 'unicode' | 'nerd'

/** The mark before a branch's name. */
export const BRANCH: Readonly<Record<IconSet, string>> = { nerd: '\u{e0a0}', unicode: '⎇' }

const chosen: { setting: 'auto' | IconSet; found?: IconSet } = { setting: 'auto' }

export function readIcons(options: PluginOptions) {
  chosen.setting = options.icons === 'nerd' || options.icons === 'unicode' ? options.icons : 'auto'
}

/** The icons for a surface: the person's choice, or those its terminal is known to have. */
export async function iconsFor($: EngineInterface, surface: RenderSurface): Promise<IconSet> {
  if (chosen.setting !== 'auto') return chosen.setting
  if (surface !== 'terminal') return 'unicode'
  if (!chosen.found) {
    try {
      // Inside tmux the program is tmux; the folder Ghostty names outlives it.
      const [program, resources] = await Promise.all([$.env.get('TERM_PROGRAM'), $.env.get('GHOSTTY_RESOURCES_DIR')])
      chosen.found = program === 'ghostty' || resources ? 'nerd' : 'unicode'
    } catch {
      // A drawing cut off by a newer one learned nothing: the next one asks again.
      return 'unicode'
    }
  }
  return chosen.found
}
