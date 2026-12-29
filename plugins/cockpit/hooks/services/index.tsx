// The Services tab (SPEC.md, stage 6): the folder's project only, read-only,
// with the account from the session record. Each section reads one provider;
// the band says when something builds or fails. Hooks and wiring only: the
// reads are in read.ts, the poller in live.ts, the rows in rows.ts.
import type { On, PluginOptions, RenderSurface } from 'claude-code'

import { readMotion } from '../shared/motion'
import { TABS, toggleTab } from '../shared/tabs'
import { drawSegment, drawTab } from './draw'
import { afterConversation, changeFolder, checkAll, config, ensurePolling, readForBand, readServices, refreshAll, startSession, stopPolling, toggleOpen } from './live'
import { askText, drawFailure, isSegment, segmentParts } from './model'
import { glanceRows, tabParts } from './rows'
import type { Action } from './rows'

export function registerServices(on: On, options: PluginOptions) {
  if (options.servicesTab === false) return
  config.hasHealthChecks = options.servicesHealthChecks === true
  config.hasSegment = options.servicesBand !== false

  on('session.start', {}, async ($, e, next) => {
    await startSession($).catch(() => undefined)
    // The short name is an alias: another plugin that wants it later gets it, and one that has it keeps it.
    await $.command
      .register({ name: 'cockpit-services', aliases: ['services'], description: "Services: the project's rollouts, cloud services, deployments and CI runs", immediate: true })
      .catch(() => $.command.register({ name: 'cockpit-services', description: "Services: the project's rollouts, cloud services, deployments and CI runs", immediate: true }))
      .catch(() => undefined)
    return next(e)
  })

  on('command.run', { command: 'cockpit-services' }, async $ => ({ text: await toggleTab($, 'services') }))

  // Another folder is another project: what was read goes, and so does the token.
  on('classic.CwdChanged', {}, async ($, e, next) => {
    await changeFolder($).catch(() => undefined)
    return next(e)
  })

  on('session.end', {}, async ($, e, next) => {
    await stopPolling($).catch(() => undefined)
    const result = await next(e)
    // A /clear or a resume goes on in this process with no session.start: the tab, if shown, reads again.
    if (e.reason === 'clear' || e.reason === 'resume') void afterConversation($).catch(() => undefined)
    return result
  })

  on('ui.render', { component: 'Pane', requestId: TABS.services.id }, async ($, e) => {
    try {
      // Drawing the tab is what starts the poller; its first tick after the tab hides stops it.
      ensurePolling($)
      const [{ view, health, open }, motion, now] = await Promise.all([readServices($), readMotion($), $.clock.now()])
      const cells = Math.max(20, e.props.bodyColumns)
      const input = { view, health, open, now, cells, motion, isFocused: e.props.isFocused }

      // A press that fails changes nothing; it must not reject into the engine.
      const act = async (action: Action, surface: RenderSurface) => {
        try {
          if (action.kind === 'refresh') return await refreshAll($)
          if (action.kind === 'health') return await checkAll($)
          if (action.kind === 'fold') return await toggleOpen($, action.section)
          if (action.kind === 'copy') return await $.ui.copy({ text: action.url, surface })
          // The prompt names the thing by its id alone, in the mod's own words; it waits for Claude to be idle.
          const text = action.item.ask ? askText(action.item.ask) : undefined
          if (text) void $.prompt.submit({ text }).catch(() => undefined)
        } catch {
          // Nothing to say here: the next drawing shows what stands.
        }
        return undefined
      }
      // The desktop app's small form of a pane reads at a glance; a press may not reach it.
      if (e.props.placement === 'widget') return drawTab($.ui.resolve(e), glanceRows(input), [], act)
      const { head, body } = tabParts(input)
      return drawTab($.ui.resolve(e), head, body, act)
    } catch (error) {
      // Said in words, never a blank pane. An error's words come from outside: covered, cleaned, one line.
      const { Text } = $.ui.resolve(e)
      return <Text color="error">{drawFailure(error)}</Text>
    }
  })

  // The band's part: a few words while something builds or fails, fitted to its width.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const below = await next(e)
    try {
      if (e.props.hasSurvey || !config.hasSegment) return below
      const [view, motion, now] = await Promise.all([readForBand($), readMotion($), $.clock.now()])
      const parts = segmentParts(view.sections, now, Math.max(8, e.props.bodyColumns ?? 80))
      if (!parts.length) return below
      return drawSegment($.ui.resolve(e), parts, motion, isSegment(below) ? below : null)
    } catch {
      return below
    }
  })
}
