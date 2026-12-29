// The Handoffs tab: the project's handoff notes, each the work that one
// session leaves to another. Any agent writes them, to .agents/handoffs/ in
// the repository, and whoever finishes the work deletes the note. Below them
// stand the repository's plans, with how far each is.
import type { EngineInterface, On, PluginOptions, RenderSurface } from 'claude-code'

import type { Handoff, HandoffPlan } from '../../types'
import { readLastTest } from '../band'
import { whyThrown } from '../shared/engine'
import { iconsFor } from '../shared/icons'
import { TABS, toggleTab } from '../shared/tabs'
import { ASKS, askForNote, beside } from './ask'
import { HAND_OFF, drawCard, drawTab } from './draw'
import { writeHandoff } from './facts'
import { ensureLooking, look, readTab, say, start, stopLooking, toggleOlder, toggleText, turnOn } from './live'
import { noteAt } from './model'
import { placeHere } from './start'

const reasonOf = (error: unknown) => whyThrown(error) || 'no reason given'

/** Asks Claude for a note; why it couldn't be asked stands under the tab's button. The call lasts as long as the turn, so nobody waits for it. */
function handOff($: EngineInterface, what: string, consent: string, isTheirs = true) {
  void askForNote($, what, consent, isTheirs).catch(error => say($, HAND_OFF, `Claude could not be asked: ${reasonOf(error)}`).catch(() => undefined))
}

/** The presses, for a drawing. One that fails changes nothing; it must not reject into the engine. */
function acts($: EngineInterface) {
  return {
    handOff: async () => {
      handOff($, '', "Pressed “Hand off this session's work”")
      await say($, HAND_OFF, '').catch(() => undefined)
    },
    start: (work: Handoff | HandoffPlan, surface: RenderSurface) => start($, work, surface).catch(() => undefined),
    read: (path: string) => toggleText($, path).catch(() => undefined),
    toggleOlder: () => toggleOlder($).catch(() => undefined),
  }
}

export function registerHandoffs(on: On, options: PluginOptions) {
  if (options.handoffsTab === false) return
  turnOn()

  on('session.start', {}, async ($, e, next) => {
    const tab = { name: 'cockpit-handoffs', description: 'Handoffs: work left for another session, as notes', immediate: true } as const
    const note = { name: 'cockpit-handoff', description: 'Handoff: Claude writes a note for another session to go on from', argumentHint: '[what to hand off, or facts]' }
    // The short names are aliases, so a plugin with a /handoff of its own (the devbar has one) keeps it.
    await $.command
      .register({ ...tab, aliases: ['handoffs'] })
      .catch(() => $.command.register(tab))
      .catch(() => undefined)
    await $.command
      .register({ ...note, aliases: ['handoff'] })
      .catch(() => $.command.register(note))
      .catch(() => undefined)
    return next(e)
  })

  on('command.run', { command: 'cockpit-handoffs' }, async $ => ({ text: await toggleTab($, 'handoffs') }))

  on('command.run', { command: 'cockpit-handoff' }, async ($, e) => {
    const what = e.args.trim()
    try {
      // Without Claude: what git, GitHub and this session's last test run say.
      if (what === 'facts') {
        const text = await writeHandoff($, await readLastTest($))
        await look($)
        return { text }
      }
      // Typed at this prompt, it starts a turn of the person's own. Run in any other way, it can only start one after this hook.
      // Another plugin can run it too: its words are not passed on as the person's.
      const isTheirs = ['composer', 'bridge', 'sdk'].includes(e.origin.kind)
      await askForNote($, what, 'Typed /cockpit-handoff', isTheirs).catch(() => $.clock.after(0, () => handOff($, what, 'Ran /cockpit-handoff', isTheirs)))
      return { text: 'Claude writes the note. It then has a button to start a session with it.' }
    } catch (error) {
      return { text: `no handoff note: ${reasonOf(error)}` }
    }
  })

  // "Hand this off", in the person's own words: Claude is told what that is here.
  on('prompt.submit', { text: ASKS, origin: [{ kind: 'composer' }, { kind: 'bridge' }, { kind: 'sdk' }] }, async ($, e, next) => {
    const told = await beside($).catch(() => undefined)
    return next(told === undefined ? e : { ...e, context: [...(e.context ?? []), told] })
  })

  // Where Claude wrote a note, the button to start a session with it stands under the result.
  on('ui.render', { component: 'ToolResult', props: { tool: 'Write' } }, async ($, e, next) => {
    const below = await next(e)
    const { filePath: path, content } = (e.props.output ?? {}) as { filePath?: unknown; content?: unknown }
    const note = !e.props.isErrored && typeof path === 'string' && typeof content === 'string' ? noteAt(path, content) : undefined
    if (!note) return below
    const ui = $.ui.resolve(e)
    try {
      const [{ started, said }, now, icons, place] = await Promise.all([readTab($), $.clock.now(), iconsFor($, e.surface), placeHere($).catch(() => undefined)])
      const width = Math.min(84, Math.max(30, (e.viewport?.columns ?? 80) - 2))
      return (
        <ui.Box flexDirection="column">
          {below}
          {drawCard(ui, { started, said, now, icons, place, width, act: acts($) }, note)}
        </ui.Box>
      )
    } catch {
      return below
    }
  })

  on('session.end', {}, ($, e, next) => {
    stopLooking()
    return next(e)
  })

  on('ui.render', { component: 'Pane', requestId: TABS.handoffs.id }, async ($, e) => {
    const ui = $.ui.resolve(e)
    try {
      ensureLooking($)
      const [tab, now, icons, place] = await Promise.all([readTab($), $.clock.now(), iconsFor($, e.surface), placeHere($).catch(() => undefined)])
      return drawTab(ui, {
        ...tab,
        width: Math.max(20, e.props.bodyColumns),
        now,
        icons,
        place,
        act: acts($),
      })
    } catch (error) {
      return <ui.Text color="error">{`The Handoffs tab could not draw: ${reasonOf(error)}`}</ui.Text>
    }
  })
}
