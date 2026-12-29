// The human gate and the secret redactor (SPEC.md, stage 5): two settings of
// their own, `humanGate` and `secretRedactor`, each working with the other off.
//
// The gate asks before a deploy, a migration, a push to main or a publish, and
// never answers "allow" for anyone. The redactor masks credentials in what
// tools hand back before the model reads it. Both fail closed: a gate that
// breaks denies, a redactor that breaks hides the whole output.
import type { On, PluginOptions } from 'claude-code'

import { decide } from './check'
import { registerDialogs } from './draw'
import { noteCommand, toldBy } from './printers'
import { failedRow, hitsInWords, isScreened, redactMessage, whereOf } from './redact'
import { judge } from './rules'
import { countHidden, forgetConversation } from './state'

const FAILED = "The cockpit's gate failed while judging this call, so it refused it and nothing ran"

export function registerGate(on: On, options: PluginOptions) {
  if (options.humanGate !== false) {
    // Outermost on tool.check (register.tsx puts the gate first). A call no rule
    // matches gets exactly what the chain beneath answered.
    on('tool.check', {}, async ($, e, next) => {
      // With the tasks whose bodies are read before a call that names nothing passes.
      const findings = judge(e.tool, e.input)
      if (!findings.length) return next(e)
      const beneath = await next(e)
      return decide($, e, next.origin, beneath, findings)
    }).catch(() => ({ decision: 'deny', reason: FAILED }))
    registerDialogs(on)
  }

  if (options.secretRedactor !== false) {
    // `op read …` prints a secret that only the command tells of, and a result's row has the call's id alone.
    on('tool.call', { tool: /^(Bash|PowerShell)$/ }, ($, e, next) => {
      noteCommand(e)
      return next(e)
    })
    // A row with nothing to mask goes on as the very same object, unmarked.
    on('session.append', {}, async ($, e, next) => {
      if (!isScreened(e)) return next(e)
      const { message, hits } = redactMessage(e.message, toldBy)
      if (!hits.length) return next(e)
      const stored = await next({ ...e, message })
      try {
        const total = await countHidden($, hits.map(h => h.kind))
        $.ui.log(`Hidden from Claude ${whereOf(e)}: ${hitsInWords(hits)}. ${total} this session.`)
      } catch {
        // The row is already stored masked; only the line about it is lost.
      }
      return stored
    }).catch(($, e, next) => next(failedRow(e)))
  }

  if (options.humanGate !== false || options.secretRedactor !== false) {
    // `/clear` and `/resume` end the conversation with no session.start after:
    // its asks and its count of what was hidden go with it.
    on('session.end', {}, async ($, e, next) => {
      if (e.reason === 'clear' || e.reason === 'resume') await forgetConversation($).catch(() => undefined)
      return next(e)
    })
  }
}
