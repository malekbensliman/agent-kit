// cockpit: what a Claude Code session is really doing (SPEC.md). This file only
// puts the areas together; each one lives in hooks/<area>/.
//
// The order counts: the first area registered stands outermost on every event
// it hooks. The gate stands first, so it judges a call before any other area
// hears of it. The sidebar (home) stands before the areas whose tabs it asks for.
import type { Register } from 'claude-code'

import { registerAgents } from './agents'
import { registerBand } from './band'
import { registerCache } from './cache'
import { registerFiles } from './files'
import { registerGate } from './gate'
import { registerHandoffs } from './handoffs'
import { registerHome } from './home'
import { registerServices } from './services'
import { readIcons } from './shared/icons'
import { registerMotion } from './shared/motion'
import { registerPictures } from './shared/pictures'
import { readSettings } from './shared/settings'
import { registerStack } from './stack'
import { registerTimeline } from './timeline'
import { registerView } from './view'

export const register: Register = (on, options) => {
  readSettings(options)
  readIcons(options)
  registerGate(on, options)
  registerMotion(on)
  registerPictures(on)
  registerBand(on, options)
  registerHome(on, options)
  registerFiles(on, options)
  registerView(on, options)
  registerAgents(on, options)
  registerHandoffs(on, options)
  registerServices(on, options)
  registerTimeline(on, options)
  registerStack(on, options)
  registerCache(on, options)
}
