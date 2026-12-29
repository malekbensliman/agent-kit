// The Files tab (SPEC.md, stage 2a): the session's folder as a tree, git's
// status beside each file, what Claude is reading and editing as it happens,
// "touched only", folders that fold again once Claude moves on, and a preview
// of the file chosen. It only shows: it never moves Claude's working folder,
// and it opens a file only on the person's press.
import type { On, PluginOptions } from 'claude-code'

import { plain } from '../model'
import { PANE, TABS, isTabShown, toggleTab } from '../shared/tabs'
import { commandEnded, commandStarted, conversationEnded, fileCallEnded, fileCallStarted, isTabOpen, turnEnded, turnStarted, workConfig } from './activity'
import { drawFiles } from './draw'
import { coverSeen } from './model'
import { ensureRoot, isStale, readNow, readSoon, tabDrawn } from './refresh'
import { changeView } from './state'

// The file tools, each naming its file; MultiEdit is matched by name, as older builds have it.
const FILE_TOOLS = /^(Read|Edit|MultiEdit|Write|NotebookEdit)$/
const COMMAND_TOOLS = /^(Bash|PowerShell)$/

export function registerFiles(on: On, options: PluginOptions) {
  if (options.filesTab === false) return
  workConfig.isAutoCollapse = options.filesAutoCollapse !== false

  on('session.start', {}, async ($, e, next) => {
    // The short name is an alias: another plugin that wants it later gets it, and one that has it keeps it.
    await $.command
      .register({ name: 'cockpit-files', aliases: ['files'], description: 'Files: the folder as a tree, with git status and what Claude touches', immediate: true })
      .catch(() => $.command.register({ name: 'cockpit-files', description: 'Files: the folder as a tree, with git status and what Claude touches', immediate: true }))
      .catch(() => undefined)
    // Known before the first tool call, so the call is not kept waiting for git.
    void ensureRoot($).catch(() => undefined)
    return next(e)
  })

  // `/clear` and `/resume` end the conversation and no `session.start` follows: the panes stay up.
  on('session.end', {}, async ($, e, next) => {
    const result = await next(e)
    if (e.reason === 'clear' || e.reason === 'resume') await conversationEnded($).catch(() => undefined)
    return result
  })

  on('turn.start', {}, async ($, e, next) => {
    await turnStarted($, e.agentId).catch(() => undefined)
    return next(e)
  })

  on('classic.CwdChanged', {}, async ($, e, next) => {
    const result = await next(e)
    if (await isTabOpen($).catch(() => false)) readSoon($, { isRoot: true, isAll: true })
    else void ensureRoot($, true).catch(() => undefined)
    return result
  })

  on('command.run', { command: 'cockpit-files' }, async $ => {
    try {
      const text = await toggleTab($, 'files')
      if (await isTabShown($, 'files')) await readNow($, { isStatus: true, isAll: true }).catch(() => undefined)
      return { text }
    } catch (error) {
      // Said in words: another plugin may hold the pane, or no surface draws one.
      return { text: `Files tab not opened: ${plain(coverSeen(error instanceof Error ? error.message : String(error)), 160)}` }
    }
  })

  // What Claude reads and edits, as it happens. A display must never break
  // the call it watches: every fault is caught, and the call's own result
  // goes back as it came.
  on('tool.call', { tool: FILE_TOOLS }, async ($, e, next) => {
    const input = e as unknown as { file_path?: unknown; notebook_path?: unknown }
    const path = String(input.file_path ?? input.notebook_path ?? '')
    const id = e.tool_use_id
    await fileCallStarted($, { tool: String(e.tool), id, agentId: e.agentId, path }).catch(() => undefined)
    const ran = await next(e)
    await fileCallEnded($, id, !ran.isError && ran.deny === undefined).catch(() => undefined)
    return ran
  })

  // A command may change anything: git says what changed once it ends. One
  // that was denied never ran.
  on('tool.call', { tool: COMMAND_TOOLS }, async ($, e, next) => {
    const id = e.tool_use_id
    await commandStarted($, id).catch(() => undefined)
    const ran = await next(e)
    const command = String((e as unknown as { command?: unknown }).command ?? '')
    await commandEnded($, id, e.agentId, command, ran.deny === undefined).catch(() => undefined)
    return ran
  })

  on('turn.complete', {}, async ($, e, next) => {
    const result = await next(e)
    await turnEnded($, e.agentId).catch(() => undefined)
    return result
  })

  // The focus ring's row, so the rows drawn stay around it; and a tab used
  // after a while reads again.
  on('ui.focus', { component: 'Pane', requestId: PANE }, async ($, e, next) => {
    const result = await next(e)
    try {
      if (!(await isTabShown($, 'files'))) return result
      const element = e.element
      if (element?.startsWith('row:')) await changeView($, v => ({ ...v, focus: element.slice(4) }))
      if (await isStale($)) readSoon($, { isStatus: true, isAll: true })
    } catch {
      // The ring moves all the same.
    }
    return result
  })

  on('ui.scroll', { component: 'Pane', requestId: PANE }, async ($, e, next) => {
    const result = await next(e)
    if ((await isTabShown($, 'files').catch(() => false)) && (await isStale($).catch(() => false))) readSoon($, { isStatus: true, isAll: true })
    return result
  })

  on('ui.render', { component: 'Pane', requestId: TABS.files.id }, async ($, e) => {
    try {
      // Drawn means shown: a tab that comes back reads again, and its ages move again.
      tabDrawn($, await $.clock.now())
      return await drawFiles($, e)
    } catch (error) {
      // Said in words, never a blank pane.
      const { Text } = $.ui.resolve(e)
      return <Text color="error">{`The Files tab could not draw: ${error instanceof Error ? error.message : String(error)}`.slice(0, 200)}</Text>
    }
  })
}
