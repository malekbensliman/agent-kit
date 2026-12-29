// What the gate draws: a few lines above the engine's own dialogs, naming the
// target, the account and what will change. Production, or a target it can't
// name, is boxed in `error`; a test target is one `warning` line. The engine's
// prompt below stays the engine's: its answer is what lets the call run.
//
// Two places: the permission prompt (`Ask`, the terminal's), and the question
// of the production step (`AskUserQuestion`, every surface).
import type { On } from 'claude-code'

import type { GateAsk, GateLine } from '../../types'
import { plain } from '../model'
import { LOOK } from '../shared/look'
import { readAsk, readPending } from './state'
import { bothEnds } from './target'

const MAX_LINES = 3

const lookOf = (safety: GateLine['safety']) => (safety === 'safe' ? LOOK.waiting : LOOK.error)

/** The box's title: what makes this ask a hard one. */
export function titleOf(ask: GateAsk): string {
  if (ask.lines.some(l => l.safety === 'production')) return 'Production'
  if (ask.lines.some(l => l.safety === 'unknown')) return 'Target not known'
  return 'Asks you first'
}

/** The dim line under a call: what else changes, where its target came from. The sentence names the account. */
export function factsOf(line: GateLine): string {
  // Said once: a forced push is `forced` by its flags and by where it lands.
  return [...new Set([line.change, line.detail].filter(Boolean))].join(' · ')
}

/** The line under the box: that the step before this one was the person's. */
export function footerOf(ask: GateAsk): string {
  return `${ask.isPassed ? 'You chose to go on' : 'The cockpit asked first'}. Allow only if you mean it.`
}

export function registerDialogs(on: On) {
  // The engine's permission prompt, on the terminal.
  on('ui.render', { plugin: '*', component: 'Ask' }, async ($, e, next) => {
    const below = await next(e)
    try {
      const ask = await readAsk($, e.props.tool_use_id)
      if (!ask) return below
      const { Box, Text } = $.ui.resolve(e)
      const width = Math.max(24, (e.viewport?.columns ?? 80) - (ask.isHard ? 4 : 0))
      const shownLines = ask.lines.slice(0, MAX_LINES)
      const rows = shownLines.flatMap(line => {
        const look = lookOf(line.safety)
        const facts = factsOf(line)
        return [
          <Box gap={1}>
            <Box flexShrink={0}>
              <Text color={look.color}>{look.glyph}</Text>
            </Box>
            <Text color={line.safety === 'safe' ? 'text' : look.color} bold={line.safety !== 'safe'}>
              {plain(line.text, 400)}
            </Text>
          </Box>,
          ...(facts ? [<Text dimColor wrap="truncate-end">{`  ${plain(facts, width)}`}</Text>] : []),
          ...(width >= 36 ? [<Text dimColor wrap="truncate-end">{`  $ ${plain(line.command, width)}`}</Text>] : []),
        ]
      })
      const more = ask.lines.length > MAX_LINES ? [<Text dimColor>{`  … ${ask.lines.length - MAX_LINES} more`}</Text>] : []
      if (!ask.isHard) {
        return (
          <Box flexDirection="column">
            {rows}
            {more}
            {below}
          </Box>
        )
      }
      return (
        <Box flexDirection="column">
          <Box flexDirection="column" borderStyle="round" borderColor="error" paddingX={1}>
            <Text color="error" bold>{`${LOOK.error.glyph} ${titleOf(ask)}`}</Text>
            {rows}
            {more}
            <Text dimColor>{footerOf(ask)}</Text>
          </Box>
          {below}
        </Box>
      )
    } catch {
      return below
    }
  })

  // The production step's question, on every surface: what it's for.
  on('ui.render', { plugin: '*', component: 'AskUserQuestion' }, async ($, e, next) => {
    const below = await next(e)
    try {
      const question = (e.props.questions[0] as { question?: unknown } | undefined)?.question
      const pending = await readPending($, question)
      if (!pending) return below
      const { Box, Text } = $.ui.resolve(e)
      const line = pending.line
      const facts = factsOf(line)
      // The site takes 12 rows, counted at 40 columns: the title wraps to four
      // at most, and the facts take one.
      return (
        <Box flexDirection="column">
          <Box flexDirection="column" borderStyle="round" borderColor="error" paddingX={1}>
            <Text color="error" bold>{`${LOOK.error.glyph} ${pending.title}: ${bothEnds(line.target, 60)}${line.account ? ` as ${plain(line.account, 40)}` : ''}`}</Text>
            {facts ? <Text dimColor wrap="truncate-end">{plain(facts, 160)}</Text> : null}
          </Box>
          {below}
        </Box>
      )
    } catch {
      return below
    }
  })
}
