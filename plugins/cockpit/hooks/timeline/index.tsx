// The Timeline tab (SPEC.md, stage 7): a point for each prompt, with snapshots
// of the files before Claude's turn and after it, kept in a git store of the
// cockpit's own under ~/.local/state. Each point restores files to it, or
// forks the conversation from it. flow.ts says what happens; draw.tsx what
// is drawn. Only the restore writes the person's files, and only when asked.
import type { On, PluginOptions } from 'claude-code'

import { afterDrawing } from '../shared/after'
import { readMotion } from '../shared/motion'
import { PANE, TABS, isTabShown, toggleTab, visits } from '../shared/tabs'
import { drawGlance, drawTab } from './draw'
import { RESTORING, backgroundSeen, backgroundSent, compacted, config, forgetFolder, holdForSwap, isWritingNow, lookAgain, promptRowKept, promptSubmitted, sessionBegan, someoneCame, startUp, swapSoon, turnEnded, turnStarted, waitForStart } from './flow'
import { readDrawn } from './state'

const DAY = 86_400_000
const MB = 1024 * 1024
const between = (n: unknown, low: number, high: number, fallback: number) => {
  const value = Number(n)
  return Number.isFinite(value) && value > 0 ? Math.min(high, Math.max(low, value)) : fallback
}

// The count of visits at the last drawing; started over at a reload.
const seen: { visit?: number } = {}

export function registerTimeline(on: On, options: PluginOptions) {
  if (options.timelineTab === false) return
  config.keepMs = between(options.timelineKeepDays, 1, 90, 7) * DAY
  config.maxBytes = Math.round(between(options.timelineMaxFileMB, 0.1, 100, 5) * MB)
  // How long a turn's first tool waits for the snapshot made as the turn began. A prompt never waits.
  // Eight at most: a hook has ten seconds of its own time, and must say what it decided before they end.
  config.waitMs = between(options.timelineWaitSeconds, 1, 8, 8) * 1000

  on('session.start', {}, async ($, e, next) => {
    // The short name is an alias: another plugin that wants it later gets it, and one that has it keeps it.
    await $.command
      .register({ name: 'cockpit-timeline', aliases: ['timeline'], description: 'Timeline: restore files to a prompt, or fork the conversation from one', immediate: true })
      .catch(() => $.command.register({ name: 'cockpit-timeline', description: 'Timeline: restore files to a prompt, or fork the conversation from one', immediate: true }))
      .catch(() => undefined)
    // A `-p` run or the SDK draws nowhere: nobody can open the tab, so it
    // costs nothing there, no store, no snapshot and no tool held.
    sessionBegan(e.isInteractive || e.surface !== null)
    void startUp($).catch(() => undefined)
    return next(e)
  })

  // A client joined a session that began with nobody at it: from here on it has a timeline.
  on('session.attach', {}, async ($, e, next) => {
    const result = await next(e)
    if (someoneCame()) void startUp($).catch(() => undefined)
    return result
  })

  on('command.run', { command: 'cockpit-timeline' }, async $ => {
    // Whoever runs the command is at the session, whatever its start said.
    if (someoneCame()) void startUp($).catch(() => undefined)
    return { text: await toggleTab($, 'timeline') }
  })

  // A tab used after a while reads again what can change outside it.
  on('ui.focus', { component: 'Pane', requestId: PANE }, async ($, e, next) => {
    const result = await next(e)
    if (await isTabShown($, 'timeline').catch(() => false)) void lookAgain($).catch(() => undefined)
    return result
  })

  on('ui.scroll', { component: 'Pane', requestId: PANE }, async ($, e, next) => {
    const result = await next(e)
    if (await isTabShown($, 'timeline').catch(() => false)) void lookAgain($).catch(() => undefined)
    return result
  })

  // A display hook must never break what it watches: each catches its own
  // errors and hands on exactly what the chain gave it.
  on('prompt.submit', {}, async ($, e, next) => {
    await promptSubmitted($, e).catch(() => undefined)
    return next(e)
  })

  // The prompt's row id places its point in the conversation, for a fork.
  on('session.append', { door: 'prompt' }, async ($, e, next) => {
    const stored = await next(e)
    if (e.agentId === undefined) void promptRowKept($, e.uuid).catch(() => undefined)
    return stored
  })

  on('turn.start', {}, async ($, e, next) => {
    if (e.agentId === undefined) await turnStarted($, e.text).catch(() => undefined)
    return next(e)
  })

  // The prompt itself never waits. No tool runs, in the main loop or an
  // agent's, before the turn's first snapshot is made or its time is up.
  on('tool.call', {}, async ($, e, next) => {
    const input = e as { tool?: unknown; command?: unknown; description?: unknown; run_in_background?: unknown }
    const refusal = await waitForStart($, next.budget?.remainingMs).catch(() => undefined)
    // A restore still writing when the hook can wait no longer: the tool is told, and runs another time.
    if (refusal) return { deny: refusal }
    backgroundSent(typeof input.tool === 'string' ? input.tool : '', input)
    return next(e)
    // Should this hook fail while a restore writes, the tool still doesn't run into it.
  }).catch(($, e, next) => (next.called || !isWritingNow() ? next(e) : { deny: RESTORING }))

  on('turn.complete', {}, async ($, e, next) => {
    if (e.agentId === undefined) await turnEnded($, e.reason, e.durationMs).catch(() => undefined)
    return next(e)
  })

  // What still runs in the background as a turn ends: it can write files too.
  on('classic.Stop', {}, async ($, e, next) => {
    const result = await next(e)
    await backgroundSeen($, e.background_tasks).catch(() => undefined)
    return result
  })

  on('session.compact', {}, async ($, e, next) => {
    const result = await next(e)
    // A subagent folds its own conversation: the main one's points stay forkable.
    // So does a precompute: it installs nothing.
    if (e.agentId === undefined && e.trigger !== 'precompute' && !('skip' in result && result.skip !== undefined)) await compacted($).catch(() => undefined)
    return result
  })

  // A resume, a clear, a branch or a fork: the new conversation's points
  // come now, from its journal, and a /clear's start with none. A rewind
  // keeps the conversation, and so its points.
  on('session.load', {}, async ($, e, next) => {
    await holdForSwap($, await $.session.id()).catch(() => undefined)
    const result = await next(e)
    if (result.id !== undefined) {
      forgetFolder()
      swapSoon($)
    }
    return result
  })

  // A /clear and a resume end this conversation, and no session.start follows.
  on('session.end', {}, async ($, e, next) => {
    const isSwap = e.reason === 'clear' || e.reason === 'resume'
    if (isSwap) await holdForSwap($, e.sessionId).catch(() => undefined)
    const result = await next(e)
    if (isSwap) swapSoon($)
    return result
  })

  on('classic.CwdChanged', {}, ($, e, next) => (forgetFolder(), next(e)))

  on('ui.render', { component: 'Pane', requestId: TABS.timeline.id }, async ($, e) => {
    const { Text } = $.ui.resolve(e)
    try {
      const [drawn, motion, now] = await Promise.all([readDrawn($), readMotion($), $.clock.now()])
      // Come into view since it was last drawn: what can change outside it is read again.
      if (seen.visit !== visits()) {
        seen.visit = visits()
        afterDrawing($, () => lookAgain($, true))
      }
      return e.props.placement === 'widget' ? drawGlance($, e, drawn, now) : drawTab($, e, drawn, motion, now)
    } catch (error) {
      return <Text color="error">{`✕ The timeline could not draw: ${String(error instanceof Error ? error.message : error).slice(0, 160)}`}</Text>
    }
  })
}
