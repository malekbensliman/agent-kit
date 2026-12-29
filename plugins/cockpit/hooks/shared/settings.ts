// The settings every area shares, read once as the mod loads. An area's own
// settings stay in its own folder.
import type { PluginOptions } from 'claude-code'

export const settings = {
  /** `effects`: anything may move, while Claude works. */
  hasMotion: true,
  /** `sounds`: chimes play. */
  hasSounds: false,
}

export function readSettings(options: PluginOptions) {
  settings.hasMotion = options.effects !== false
  settings.hasSounds = options.sounds === true
}
