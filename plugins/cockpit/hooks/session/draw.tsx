// The Session tab drawn from plain data: no `$` here. Claude's box on the left
// and, joined to it by dots, the checks on its calls, the advisor and its
// agents. Below them the questions, the last turn, the checks and the log.
import type { Elements, RenderElement } from 'claude-code'

import type { SessionCheck, SessionEntry, SessionMeasure, SessionQuestion, SessionRecord, SessionView } from '../../types'
import { shortModel } from '../agents/text'
import { cells, cut } from '../band/cells'
import { percentText, resetText, timeText, usageColor, windowName } from '../cache/model'
import { elapsed, tokens } from '../model'
import { LOOK, glyph } from '../shared/look'
import type { Look } from '../shared/look'
import type { Motion } from '../shared/motion'
import { checkText, costText, countLines, dollars, dots, endText, isNotable, modeText, tallyParts, waitingOf } from './model'

type Kit = Pick<Elements['terminal'], 'Box' | 'Text' | 'Button'>

export type SessionInput = {
  now: number
  columns: number
  /** Drawn small on the desktop, where a press may not reach it. */
  isWidget: boolean
  record: SessionRecord
  measure: SessionMeasure | null
  questions: readonly SessionQuestion[]
  view: SessionView
  motion: Motion
}

export type SessionActions = {
  answer: (q: SessionQuestion) => Promise<unknown>
  tick: (id: string) => Promise<unknown>
  tickOlder: () => Promise<unknown>
  ask: () => Promise<unknown>
  toggleChecks: () => Promise<unknown>
  toggleLog: () => Promise<unknown>
}

// Below this many cells the boxes stand under each other, with no dots.
const SIDE_BY_SIDE = 56
const LEFT = 30
const FLOW = 7
const FEW_CHECKS = 5
const FEW_ENTRIES = 8
const MANY = 60

const ENTRY: Readonly<Record<SessionEntry['kind'], { mark: string; color: string }>> = {
  prompt: { mark: '›', color: 'suggestion' },
  agent: { mark: '+', color: 'claude' },
  advisor: { mark: '✦', color: 'merged' },
  edit: { mark: '✎', color: 'text' },
  error: { mark: LOOK.error.glyph, color: 'error' },
  refused: { mark: '⊘', color: 'warning' },
  question: { mark: '?', color: 'warning' },
  compact: { mark: '≡', color: 'inactive' },
  turn: { mark: '·', color: 'inactive' },
}

export function drawSession(ui: Kit, input: SessionInput, act: SessionActions): RenderElement {
  const { Box, Text, Button } = ui
  const { record: r, measure: m, motion, now } = input
  const width = Math.max(24, Math.floor(input.columns))
  const isWide = width >= SIDE_BY_SIDE
  const running = Object.values(r.calls).length
  const advising = Object.values(r.consults.running)

  type Line = { text: string; color?: string; isBold?: boolean }

  /** A box with its title, its state at the right, and its lines. */
  function boxOf(key: string, title: string, state: { look?: Look; text: string; color?: string }, lines: readonly Line[], size: number, isLit: boolean, color: string) {
    const inner = size - 4
    const mark = state.look ? `${glyph(state.look, motion)} ` : ''
    const said = cut(`${mark}${state.text}`, Math.max(0, inner - cells(title) - 1))
    return (
      <Box key={key} flexDirection="column" borderStyle="round" borderColor={isLit ? color : 'promptBorder'} paddingX={1} width={size}>
        <Box justifyContent="space-between">
          <Text bold color={isLit ? color : 'text'}>{title}</Text>
          <Text color={state.color ?? (state.look ? LOOK[state.look].color : 'inactive')}>{said}</Text>
        </Box>
        {lines.map((line, i) => (
          <Text key={`${key}-${i}`} color={line.color ?? 'inactive'} {...(line.isBold ? { bold: true } : {})}>{cut(line.text, inner) || ' '}</Text>
        ))}
      </Box>
    )
  }

  function claudeLines(): Line[] {
    const lines: Line[] = [
      r.model ? { text: `${shortModel(r.model)}${r.effort ? ` · ${r.effort}` : ''}`, color: 'text' } : { text: 'model not heard yet' },
      { text: modeText(r.mode), color: r.mode ? 'text' : undefined },
      m?.percent !== undefined ? { text: `context ${percentText(m.percent)} of ${tokens(m.window)}`, color: usageColor(m.percent) === 'claude' ? 'text' : usageColor(m.percent) } : { text: 'context not known yet' },
      m?.usd !== undefined ? { text: `${dollars(m.usd)} so far${m.isRough ? ', roughly' : ''}`, color: 'text' } : { text: 'cost not known yet' },
    ]
    const limits = (m?.limits ?? []).filter(l => !(l.resetsAt !== undefined && Date.parse(l.resetsAt) <= now)).slice(0, 3)
    for (const l of limits) {
      const reset = resetText(l.resetsAt, now)
      lines.push({ text: `${windowName(l.kind)} ${percentText(l.percentUsed)}${reset ? `, to ${reset}` : ' used'}`, color: usageColor(l.percentUsed) === 'claude' ? 'inactive' : usageColor(l.percentUsed) })
    }
    return lines
  }

  function claudeState(): { look?: Look; text: string } {
    if (r.waitingFor) return { look: 'waiting', text: 'waits for you' }
    if (r.turn) return { look: 'running', text: 'working' }
    return { look: 'idle', text: 'idle' }
  }

  function checksLines(): Line[] {
    if (!r.checks.length) return [{ text: 'no call checked yet' }]
    const [through, refused] = countLines(r.counts)
    return [{ text: through }, { text: refused, color: r.counts.refused ? 'warning' : 'inactive' }]
  }

  function advisorLine(): Line {
    const c = r.consults
    if (!c.count) return { text: advising.length ? 'its first consult' : 'none in this session' }
    const last = c.lastAt === undefined ? '' : ` · last ${timeText(c.lastAt, now)}${c.lastMs === undefined ? '' : `, ${elapsed(c.lastMs)}`}`
    return { text: `${c.count} ${c.count === 1 ? 'consult' : 'consults'}${last}` }
  }

  function boxes() {
    const right = isWide ? width - LEFT - FLOW : width
    const since = advising.length ? Math.min(...advising) : 0
    // Time that moves is drawn only while things move; else the moment it began.
    const advisingText = motion.isMoving ? `advising ${elapsed(now - since)}` : `advising since ${timeText(since, now)}`
    const parts = [
      { key: 'checks', isLit: running > 0, color: 'claude', box: boxOf('box-checks', 'Checks', running ? { look: 'running', text: `${running} running` } : { text: '' }, checksLines(), right, running > 0, 'claude') },
      { key: 'advisor', isLit: advising.length > 0, color: 'merged', box: boxOf('box-advisor', 'Advisor', advising.length ? { look: 'running', text: advisingText, color: 'merged' } : { text: '' }, [advisorLine()], right, advising.length > 0, 'merged') },
      { key: 'agents', isLit: r.agents.length > 0, color: 'claude', box: boxOf('box-agents', 'Agents', r.agents.length ? { look: 'running', text: `${r.agents.length} working` } : { text: '' }, [{ text: r.agents.length ? 'more in the Agents tab' : 'none at work' }], right, r.agents.length > 0, 'claude') },
    ]
    const claude = boxOf('box-claude', 'Claude', claudeState(), claudeLines(), isWide ? LEFT : width, r.turn !== undefined, 'claude')
    if (!isWide) return <Box key="boxes" flexDirection="column">{[claude, ...parts.map(p => p.box)]}</Box>
    return (
      <Box key="boxes">
        {claude}
        <Box key="joined" flexDirection="column">
          {parts.map(p => {
            const d = dots(FLOW - 2, p.isLit, motion)
            return (
              <Box key={`join-${p.key}`} alignItems="center">
                <Text color="subtle">{` ${d.before}`}</Text>
                {d.lit ? <Text color={p.color}>{d.lit}</Text> : null}
                <Text color="subtle">{`${d.after} `}</Text>
                {p.box}
              </Box>
            )
          })}
        </Box>
      </Box>
    )
  }

  const heading = (key: string, title: string, after = '') => (
    <Box key={key} columnGap={2} marginTop={1}>
      <Text bold>{title}</Text>
      {after ? <Text color="inactive">{cut(after, Math.max(0, width - cells(title) - 2))}</Text> : null}
    </Box>
  )

  function questionRows() {
    const waiting = waitingOf(input.questions)
    const older = input.questions.filter(q => q.isOlder)
    const state = waiting.length ? `${waiting.length} waiting` : older.length ? 'none since you last wrote' : 'none waiting'
    // The newest first: the one just asked is the one looked for.
    const row = (q: SessionQuestion) => {
      const look = q.isOlder ? LOOK.idle : LOOK.waiting
      const text = (
        <Box width={width}>
          <Text color={look.color}>{`${look.glyph} `}</Text>
          <Box width={width - 2}>
            <Text color={q.isOlder ? 'inactive' : 'text'} wrap="wrap" maxLines={3}>{q.text}</Text>
          </Box>
        </Box>
      )
      const about = `${timeText(q.at, now)}${q.from === 'dialog' ? ' · asked in a dialog' : ''}${q.isOlder ? ' · you wrote since' : ''}`
      return (
        <Box key={`question-${q.id}`} flexDirection="column">
          {input.isWidget ? text : <Button key={`answer-${q.id}`} plain onPress={() => act.answer(q)}>{text}</Button>}
          <Box paddingLeft={2} columnGap={2}>
            <Text color="inactive">{cut(about, Math.max(0, width - 12))}</Text>
            {input.isWidget ? null : <Button key={`tick-${q.id}`} label="done" onPress={() => act.tick(q.id)} />}
          </Box>
        </Box>
      )
    }
    return (
      <Box key="questions" flexDirection="column">
        {heading('questions-title', 'Questions for you', state)}
        {[...waiting].reverse().map(row)}
        {[...older].reverse().map(row)}
        {input.questions.length && !input.isWidget ? (
          <Box key="questions-foot" flexDirection="column">
            <Text color="inactive">{cut(input.view.note || 'Press a question to answer it in the prompt', width)}</Text>
            <Box columnGap={2}>
              {older.length ? <Button key="tick-older" label="clear the earlier ones" onPress={() => act.tickOlder()} /> : null}
              {older.length ? <Button key="ask-open" label="ask Claude what is still open" onPress={() => act.ask()} /> : null}
            </Box>
          </Box>
        ) : null}
      </Box>
    )
  }

  function turnRows() {
    const t = r.turn ?? r.last
    if (!t) return <Box key="turn" flexDirection="column">{[heading('turn-title', 'Last turn', 'none yet')]}</Box>
    const isRunning = t === r.turn
    const look: Look = isRunning ? 'running' : t.reason === 'answer' ? 'done' : t.reason === 'aborted' ? 'idle' : 'error'
    const head = isRunning
      ? motion.isMoving ? `working for ${elapsed(now - t.startedAt)}` : `working since ${timeText(t.startedAt, now)}`
      : `${endText(t.reason)} in ${elapsed(t.durationMs ?? 0)} · ${timeText(t.endedAt ?? t.startedAt, now)}`
    const parts = tallyParts(t.tally)
    return (
      <Box key="turn" flexDirection="column">
        {heading('turn-title', isRunning ? 'This turn' : 'Last turn')}
        <Text color={LOOK[look].color}>{cut(`${glyph(look, motion)} ${head}`, width)}</Text>
        <Text color="text" wrap="wrap" maxLines={3}>{[...parts, ...(isRunning ? [] : [costText(t)])].join(' · ')}</Text>
      </Box>
    )
  }

  function checkRow(c: SessionCheck) {
    const isBad = c.decision === 'deny' || c.outcome === 'refused'
    const look: Look = isBad ? 'error' : c.decision === 'ask' && !c.outcome ? 'waiting' : c.decision === 'ask' ? 'done' : 'idle'
    const said = checkText(c)
    // Why it was asked about matters while it waits and once it is refused; let through, it is only the engine's form words.
    const isThrough = !isBad && (c.decision === 'allow' || c.outcome !== undefined)
    const time = `${timeText(c.at, now)} `
    const room = Math.max(8, width - cells(time) - cells(said) - 4)
    return (
      <Box key={`check-${c.id}`} flexDirection="column">
        <Box justifyContent="space-between">
          <Box>
            <Text color="inactive">{time}</Text>
            <Text color={LOOK[look].color}>{`${glyph(look, motion)} `}</Text>
            <Text color="text">{cut(`${c.by ? `${c.by}: ` : ''}${c.what}`, room)}</Text>
          </Box>
          <Text color={LOOK[look].color}>{said}</Text>
        </Box>
        {c.why && !isThrough ? <Text color="inactive">{`${' '.repeat(cells(time) + 2)}${cut(c.why, Math.max(8, width - cells(time) - 2))}`}</Text> : null}
      </Box>
    )
  }

  function checkRows() {
    const isAll = input.view.showsAllChecks
    const listed = (isAll ? [...r.checks] : r.checks.filter(isNotable)).reverse()
    const shown = listed.slice(0, isAll ? MANY : FEW_CHECKS)
    return (
      <Box key="checks" flexDirection="column">
        {heading('checks-title', 'Permissions', isAll ? 'every check, the newest first' : 'asked and refused, the newest first')}
        {shown.length ? shown.map(checkRow) : <Text color="inactive">{r.checks.length ? 'nothing asked, nothing refused' : 'no call checked yet'}</Text>}
        {r.checks.length && !input.isWidget ? (
          <Box key="checks-foot">
            <Button key="toggle-checks" label={isAll ? 'only asked and refused' : 'show every check'} onPress={() => act.toggleChecks()} />
          </Box>
        ) : null}
      </Box>
    )
  }

  function logRows() {
    const isAll = input.view.showsAllLog
    const shown = r.log.slice(isAll ? -MANY : -FEW_ENTRIES).reverse()
    return (
      <Box key="log" flexDirection="column">
        {heading('log-title', 'Log', r.log.length ? 'the newest first' : 'nothing yet')}
        {shown.map(entry => {
          const { mark, color } = ENTRY[entry.kind]
          const time = `${timeText(entry.at, now)} `
          const times = entry.times > 1 ? ` ×${entry.times}` : ''
          return (
            <Box key={`log-${entry.id}`}>
              <Text color="inactive">{time}</Text>
              <Text color={color}>{`${mark} `}</Text>
              <Text color={entry.kind === 'turn' || entry.kind === 'compact' ? 'inactive' : 'text'}>{`${cut(`${entry.by ? `${entry.by}: ` : ''}${entry.text}`, Math.max(8, width - cells(time) - 2 - cells(times)))}${times}`}</Text>
            </Box>
          )
        })}
        {r.log.length > FEW_ENTRIES && !input.isWidget ? (
          <Box key="log-foot">
            <Button key="toggle-log" label={isAll ? 'only the latest' : 'show more'} onPress={() => act.toggleLog()} />
          </Box>
        ) : null}
      </Box>
    )
  }

  if (input.isWidget) return <Box flexDirection="column">{[boxes(), questionRows()]}</Box>
  return <Box flexDirection="column">{[boxes(), questionRows(), turnRows(), checkRows(), logRows()]}</Box>
}
