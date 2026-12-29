// The gate's answer at `tool.check`, for a call a rule matched. It never says
// "allow": a deny from beneath stays a deny, and anything else becomes an ask,
// which is a person's to settle (no classifier's allow settles it). Production,
// or a target it can't name, is asked twice: first the person says Yes to a
// question that names the target, then the engine's own dialog asks as usual. Only that
// second answer lets the call run.
import type { EngineInterface, NextOrigin, ToolCheckInput, ToolCheckResult } from 'claude-code'

import type { GateAsk, GateLine } from '../../types'
import { plain } from '../model'
import { chime } from '../shared/sound'
import { resolveAll } from './resolve'
import { shown } from './rules'
import type { Finding } from './rules'
import { foremost, isHard, keyOf, questionOf, reasonOf, sentence } from './target'
import type { Judged } from './target'
import { closePending, keepAsk, openPending } from './state'

export const YES = 'Yes'
export const NO = 'No'
export const CHAT = 'Chat about it'

/** Who raised the check, which says whether an ask can reach a person. */
export type Asker = 'model' | 'query' | 'unasked'

export function askerOf(e: Pick<ToolCheckInput, 'tool_use_id'>, origin: Pick<NextOrigin, 'plugin'> | undefined): Asker {
  const plugin = origin?.plugin ?? 'engine'
  // The model's own call, in the main loop or an agent's: an ask goes to a person.
  if (e.tool_use_id !== undefined && plugin === 'engine') return 'model'
  // Another plugin asking what the verdict would be: nothing runs.
  if (e.tool_use_id === undefined && plugin !== 'engine' && !plugin.startsWith('hook:')) return 'query'
  // A plugin's own call, a settings hook's, a watch: an ask would let it run unasked.
  return 'unasked'
}

function lineOf(j: Judged): GateLine {
  return {
    safety: j.target.safety,
    text: sentence(j),
    target: j.target.label,
    account: j.target.account,
    change: j.finding.change,
    // The sentence already says why a target isn't known.
    detail: j.target.detail,
    command: shown(j.finding),
  }
}

/** The answer for a matched call. `beneath` is what the rest of the chain decided. */
export async function decide($: EngineInterface, e: ToolCheckInput, origin: NextOrigin | undefined, beneath: ToolCheckResult, findings: readonly Finding[]): Promise<ToolCheckResult> {
  if (beneath.decision === 'deny') return beneath
  const asker = askerOf(e, origin)
  const judged = await resolveAll($, findings, e.agentId)
  // A push that turned out not to touch main: nothing to say.
  if (!judged.length) return beneath
  const reason = reasonOf(judged)
  if (asker === 'query') return { decision: 'ask', reason }
  if (asker === 'unasked') {
    const who = origin?.plugin && origin.plugin !== 'engine' ? ` (${plain(origin.plugin, 40)})` : ''
    return { decision: 'deny', reason: `${reason}. Nobody can be asked about a call made this way${who}, so the cockpit refused it` }
  }

  const hard = judged.filter(isHard)
  // The refusals come first, before anything is kept or sounded: nobody is asked.
  // Where nobody can answer (a background agent's loop, a script's call), the
  // engine would deny the ask anyway, and a run that turns every ask into an
  // allow would let it through: say why now, for a test target too.
  if (!e.approver) {
    const why = hard.length ? 'It looks like production and nobody here can confirm it' : 'Nobody here can be asked about it'
    return { decision: 'deny', reason: `${reason}. ${why}, so the cockpit refused it` }
  }
  // One step per target, each showing the call it is for. Targets are counted
  // by their whole names, never cut ones: four long-named projects are
  // four. More than three at once is refused: each would be let on in a row, by habit.
  const targets = [...new Map(hard.map(j => [keyOf(j), j])).values()]
  if (targets.length > 3) return { decision: 'deny', reason: `${reason}. It touches ${targets.length} targets that look like production at once: run them one at a time` }

  // The dialog shows the first few lines: the ones the reason names, then the rest.
  const first = foremost(judged)
  const ask: GateAsk = { id: e.tool_use_id ?? '', isHard: hard.length > 0, lines: [...first, ...judged.filter(j => !first.includes(j))].map(lineOf) }
  await keepAsk($, ask).catch(() => undefined)
  chime($, 'decision')
  if (!hard.length) return { decision: 'ask', reason }

  for (const j of targets) {
    const question = questionOf(j)
    const title = j.target.safety === 'unknown' ? 'Target not known' : 'Production'
    await openPending($, { question, title, line: lineOf(j) }).catch(() => undefined)
    let answer: string
    try {
      // Yes stands first, where the dialog opens: it is the usual answer. A stray Enter still meets the engine's own dialog.
      // The header is a chip of a dozen letters: what makes the step hard.
      answer = await $.ui.ask(question, { options: [YES, NO, CHAT], header: j.target.safety === 'unknown' ? 'Not known' : 'Production' })
    } catch {
      return { decision: 'deny', reason: `${reason}. The cockpit's check was dismissed or couldn't be shown, so nothing ran` }
    } finally {
      await closePending($, question).catch(() => undefined)
    }
    if (answer === NO) return { decision: 'deny', reason: `${reason}. The person stopped it at the cockpit's check, so nothing ran` }
    if (answer === CHAT) return { decision: 'deny', reason: `${reason}. The person wants to talk about it first, so nothing ran: say what this would change, and where, and wait for their answer before trying again` }
    // Typed under Other it counts too, in any case.
    if (answer.trim().toLowerCase() !== 'yes') return { decision: 'deny', reason: `${reason}. The person answered "${plain(answer, 300)}" at the cockpit's check, so nothing ran` }
  }
  await keepAsk($, { ...ask, isPassed: true }).catch(() => undefined)
  return { decision: 'ask', reason: `${reason}. The person chose to go on at the cockpit's check` }
}
