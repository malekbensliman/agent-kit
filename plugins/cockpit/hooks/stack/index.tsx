// The Stack tab (SPEC.md, stage 8): what is live in this session (plugins,
// MCP servers, skills, agents, commands, hooks, memory, output style and
// settings) by scope and precedence, marked active, shadowed or off. Plus
// /cockpit-stack.
//
// It reads again when it's shown, when the engine says something changed
// (settings, plugins, servers, rules, the mode, instruction files), and on
// refresh. It never polls, and changes nothing.
import { atom, read, update } from 'claude-code'
import type { EngineInterface, On, PluginOptions } from 'claude-code'

import type { StackKind, StackView } from '../../types'
import { SPINNER } from '../model'
import { afterDrawing } from '../shared/after'
import type { Glance } from '../shared/glance'
import { readMotion } from '../shared/motion'
import { TABS, isTabShown, toggleTab, visits } from '../shared/tabs'
import { drawStack } from './draw'
import { buildStack, drawFailure, pluginOf, problemCount, safe, withPlugin } from './model'
import { readStack } from './read'

const snapshot = atom({ plugin: 'cockpit', key: 'stackSnapshot' } as const, null, { shape: 'stack-snapshot-2' })
const view = atom({ plugin: 'cockpit', key: 'stackView' } as const, { filter: 'all', open: null, folded: [], expanded: [] }, { shape: 'stack-view-1' })
const plugins = atom({ plugin: 'cockpit', key: 'stackPlugins' } as const, [], { shape: 'stack-plugins-1' })
const isReading = atom({ plugin: 'cockpit', key: 'stackIsReading' } as const, false)
// A read that failed as a whole: said in the head, the last snapshot kept below it.
const fault = atom({ plugin: 'cockpit', key: 'stackFault' } as const, null)

// A snapshot older than this is read again when the tab is next drawn.
const STALE_MS = 10 * 60_000

// Started over at a reload, so the first drawing after one reads afresh.
// `triedAt`: when the last read ended, failed or not. A drawing reads again
// only once the tab has gone stale since then, so a read that keeps failing is
// not started over by the drawing of its own failure.
const live: { reading?: Promise<void>; isAsked: boolean; isAgain: boolean; isStale: boolean; visit?: number; triedAt?: number } = { isAsked: false, isAgain: false, isStale: true }

// One read at a time; a change heard while one runs is folded into one more.
function load($: EngineInterface) {
  if (live.reading) {
    live.isAgain = true
    return
  }
  live.reading = readAll($).finally(() => {
    live.reading = undefined
  })
}

/** A read that a drawing asks for: one, however many drawings ask before it starts. */
function loadSoon($: EngineInterface) {
  if (live.isAsked || live.reading) return
  live.isAsked = true
  afterDrawing($, () => {
    live.isAsked = false
    load($)
  })
}

async function readAll($: EngineInterface) {
  try {
    await update($, isReading, () => true)
    do {
      live.isAgain = false
      live.isStale = false
      const raw = await readStack($)
      const regs = await read($, plugins)
      const now = await $.clock.now()
      live.triedAt = now
      await update($, snapshot, () => buildStack(raw, regs, now))
      await update($, fault, () => null)
    } while (live.isAgain)
  } catch (error) {
    // The last snapshot stays, with the time it was read; the failure is said above it.
    const now = await $.clock.now().catch(() => 0)
    live.triedAt = now
    // A read fails as a whole only on an answer it can't take apart: said in words, not as the script's.
    const why = error instanceof TypeError ? "an answer came in a shape the tab can't read" : safe((error instanceof Error ? error.message : String(error)).split('\n')[0] ?? '', 120) || 'no answer'
    await update($, fault, () => ({ at: now, why })).catch(() => undefined)
  } finally {
    await update($, isReading, () => false).catch(() => undefined)
  }
}

/** What is live here in a few words, for the home page, which has it read once. */
export async function stackGlance($: EngineInterface): Promise<Glance | undefined> {
  const s = await read($, snapshot)
  if (!s) {
    if (live.triedAt === undefined) loadSoon($)
    return undefined
  }
  const problems = problemCount(s)
  if (problems) return { text: `${problems} ${problems === 1 ? 'needs' : 'need'} a look`, look: 'waiting' }
  const on = s.items.filter(i => i.kind === 'plugins' && i.state === 'active').length
  return { text: `${on} plugin${on === 1 ? '' : 's'}, nothing wrong`, look: 'done' }
}

// Something the tab shows changed: read now if it is shown, else when it is next drawn.
async function markStale($: EngineInterface) {
  live.isStale = true
  // The home page says how many things need a look: read for it too, while it shows.
  if ((await isTabShown($, 'stack').catch(() => false)) || (await isTabShown($, 'home').catch(() => false))) load($)
}

// Hidden now: what changed meanwhile is read when it is next drawn.
async function markIfHidden($: EngineInterface) {
  if (!(await isTabShown($, 'stack').catch(() => true))) live.isStale = true
}

const toggle = <T,>(list: readonly T[], x: T) => (list.includes(x) ? list.filter(y => y !== x) : [...list, x])

export function registerStack(on: On, options: PluginOptions) {
  if (options.stackTab === false) return

  on('session.start', {}, async ($, e, next) => {
    // The short name is an alias: another plugin that wants it later gets it, and one that has it keeps it.
    await $.command
      .register({ name: 'cockpit-stack', aliases: ['stack'], description: 'Stack: the plugins, skills, servers and rules that are live here', immediate: true })
      .catch(() => $.command.register({ name: 'cockpit-stack', description: 'Stack: the plugins, skills, servers and rules that are live here', immediate: true }))
      .catch(() => undefined)
    void markStale($)
    return next(e)
  })

  on('command.run', { command: 'cockpit-stack' }, async $ => {
    return { text: await toggleTab($, 'stack') }
  })

  // The engine's own word that something on the stack changed.
  on('state.set', { plugin: 'engine', key: 'plugins' }, async ($, e, next) => {
    void markStale($)
    return next(e)
  })

  on('state.set', { plugin: 'engine', key: 'servers' }, async ($, e, next) => {
    void markStale($)
    return next(e)
  })

  on('state.set', { plugin: 'engine', key: 'rules' }, async ($, e, next) => {
    void markStale($)
    return next(e)
  })

  on('state.set', { plugin: 'engine', key: 'mode' }, async ($, e, next) => {
    void markStale($)
    return next(e)
  })

  on('classic.ConfigChange', {}, async ($, e, next) => {
    void markStale($)
    return next(e)
  })

  on('classic.InstructionsLoaded', {}, async ($, e, next) => {
    void markStale($)
    return next(e)
  })

  // No event says that another plugin's pane was brought in front of the
  // sidebar and the sidebar back again, so note it hidden when a turn ends:
  // the next drawing, once it is shown, reads afresh.
  on('turn.complete', {}, async ($, e, next) => {
    if (e.agentId === undefined) void markIfHidden($)
    return next(e)
  })

  // What a plugin brings, as the engine read it off the plugin's folder. Only
  // heard: the answer is the one beneath, unchanged.
  on('plugin.register', {}, async ($, e, next) => {
    const verdict = await next(e)
    try {
      if (verdict.allow) {
        const p = pluginOf(e)
        await update($, plugins, list => withPlugin(list, p))
        void markStale($)
      }
    } catch {
      // Not kept; the plugin's row says its parts weren't heard.
    }
    return verdict
  })

  on('ui.render', { component: 'Pane', requestId: TABS.stack.id }, async ($, e) => {
    try {
      const [s, v, reading, f] = await Promise.all([read($, snapshot), read($, view), read($, isReading), read($, fault)])
      const now = await $.clock.now()
      // Drawn means shown: read what's stale now. Nothing read yet, or the last
      // reading too old, starts one only if none was tried since: a failure
      // stands until an event, a refresh, an opening or ten minutes more.
      const last = Math.max(s?.at ?? -Infinity, live.triedAt ?? -Infinity)
      // Come into view since it was last drawn: read afresh.
      if (live.visit !== visits()) {
        live.visit = visits()
        live.isStale = true
      }
      if (!reading && (live.isStale || now - last > STALE_MS)) loadSoon($)
      // The reading glyph turns only while Claude works; idle, it stands still.
      const motion = reading ? await readMotion($) : undefined
      const spinner = motion?.isMoving ? (SPINNER[motion.frame % SPINNER.length] ?? SPINNER[0]) : SPINNER[0]
      // A press that fails changes nothing; it must not reject into the engine.
      const set = (fn: (was: StackView) => StackView) => update($, view, fn).catch(() => undefined)
      return drawStack(
        $.ui.resolve(e),
        { now, columns: e.props.bodyColumns, isWidget: e.props.placement === 'widget', snapshot: s, fault: f, isReading: reading || (!s && live.isStale), view: v, spinner },
        {
          filter: f => set(was => ({ ...was, filter: f, open: null })),
          fold: (kind: StackKind) => set(was => ({ ...was, folded: toggle(was.folded, kind) })),
          expand: (kind: StackKind) => set(was => ({ ...was, expanded: toggle(was.expanded, kind) })),
          open: (id: string) => set(was => ({ ...was, open: was.open === id ? null : id })),
          refresh: () => load($),
        },
      )
    } catch (error) {
      // Said in words, never a blank pane.
      const { Text } = $.ui.resolve(e)
      return <Text color="error">{drawFailure(error)}</Text>
    }
  })
}
