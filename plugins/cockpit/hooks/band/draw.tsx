// The band's drawing: bars, their lists of steps, the agent rows and the
// targets row, laid out by budget.ts. It reads what index.tsx hands it and
// writes nothing: a press calls back into index.tsx, where the atoms are.
import type { ElementTable, RenderElement, RenderNode } from 'claude-code'

import type { AgentStrip, Bar, Targets, Usage } from '../../types'
import { clockTime, elapsed, fill, usageText, viewOf } from '../model'
import type { BarState, BarView, StepView } from '../model'
import { LOOK, glyph } from '../shared/look'
import type { Look } from '../shared/look'
import { agentSummary, countText, hiddenText, moreText, planAgents, planBar, planHeight, planList, planTargets, SEPARATOR, stateWord, stepsWindow } from './budget'
import type { BarKeys, PlacedItem, TargetItem } from './budget'
import { cells, cut, padCells } from './cells'

type Ui = ElementTable

export type Actions = {
  toggleList: (barId: string) => unknown
  close: (barId: string) => unknown
  setAgentsOpen: (isOpen: boolean) => unknown
}

export type BandInput = {
  width: number
  maxRows: number
  /** Hotkeys are given, and so drawn, only while the band has the keyboard. */
  hasKeys: boolean
  now: number
  /** `isWorking`: a turn runs, so times run; between turns they say when they started. */
  motion: { frame: number; isMoving: boolean; isWorking: boolean }
  bars: readonly Bar[]
  agents: readonly AgentStrip[]
  /** Why the last read of the agents failed, '' when it didn't: the rows are the last read. */
  agentsWhy: string
  /** The person's choice for the agent rows, null for the automatic one. */
  agentsOpen: boolean | null
  openLists: readonly string[]
  targets: Targets
  usage: Usage | null
  keepMs: number
  /** Other areas' parts of the targets row, drawn as they came. */
  extras: readonly { node: RenderElement; width: number }[]
  act: Actions
}

/** Above this many agents their rows fold into one line, until the person opens them. */
export const MAX_AGENT_ROWS = 4

// Each bar's hotkeys by its place in the band, a keyboard column a bar: the
// top row opens its steps, the home row folds, the bottom row closes. `g` is
// the agents' line. Unique across the band, as a later one would win.
const KEYS = { steps: ['q', 'w', 'e', 'r'], fold: ['a', 's', 'd', 'f'], close: ['z', 'x', 'c', 'v'] } as const
export const AGENTS_KEY = 'g'

const LOOK_OF: Record<BarState, Look> = { running: 'running', waiting: 'waiting', done: 'done', failed: 'error', unreported: 'idle', idle: 'idle' }
const STEP_LOOK = { done: 'done', running: 'running', pending: 'idle' } as const
const STEP_WORD = { done: 'done', running: 'running', pending: 'ahead' } as const
const DOT = { done: { mark: '●', color: 'success' }, current: { mark: '◉', color: 'claude' }, ahead: { mark: '○', color: 'inactive' } } as const

// A finished bar dims for its last stretch, then leaves.
const FADE_MS = 5_000

/** How many agents run and wait, and the one started last. */
export function agentCounts(agents: readonly AgentStrip[]) {
  const latest = [...agents].sort((a, b) => b.startTime - a.startTime)[0]
  return {
    count: agents.length,
    running: agents.filter(a => a.status === 'running').length,
    waiting: agents.filter(a => a.status === 'waiting').length,
    latest: latest ? { name: latest.name, tool: latest.tool } : undefined,
  }
}

/** Whether the agent rows are open: the person's choice, else open up to four. */
export const isAgentsOpen = (count: number, choice: boolean | null) => choice ?? count <= MAX_AGENT_ROWS

// A card that appears over the rows above its anchor while the pointer is on
// it, and moves nothing. Its lines are padded so it paints over what's there.
function card(ui: Ui, lines: readonly { text: string; color?: string; isBold?: boolean }[], at: number, width: number) {
  const { Box, Text } = ui
  const inner = Math.max(4, Math.min(width - 4, Math.max(...lines.map(l => cells(l.text)))))
  const outer = inner + 4
  const left = Math.max(0, Math.min(at, width - outer)) - at
  return (
    <Box position="absolute" top={-(lines.length + 2)} left={left} display="none" hover={{ display: 'flex' }} flexDirection="column" borderStyle="round" borderColor="inactive" paddingX={1} width={outer}>
      {lines.map(l => (
        <Text {...(l.color ? { color: l.color } : {})} {...(l.isBold ? { bold: true } : {})}>{padCells(cut(l.text, inner), inner)}</Text>
      ))}
    </Box>
  )
}

/** A step's time: how long it ran, or, for one running between turns, when it started. */
function stepTime(s: StepView, isWorking: boolean): string {
  if (s.state === 'running' && !isWorking && s.startedAt !== undefined) return `since ${clockTime(s.startedAt)}`
  return s.ms !== undefined ? elapsed(s.ms) : ''
}

function stepFacts(s: StepView, isWorking: boolean): string {
  return [STEP_WORD[s.state], s.stage, stepTime(s, isWorking)].filter(Boolean).join(' · ')
}

function dots(ui: Ui, view: BarView, at: number, width: number, motion: BandInput['motion']) {
  const { Box, Text } = ui
  let x = at
  const out: RenderNode[] = []
  view.groups.forEach((g, gi) => {
    if (gi) {
      out.push(<Text> </Text>)
      x += 1
    }
    if (g.stage) {
      out.push(<Text color="subtle">⦗</Text>)
      x += 1
    }
    g.steps.forEach((s, si) => {
      const dot = DOT[g.dots[si] ?? 'ahead']
      const look = STEP_LOOK[s.state]
      out.push(
        <Box key={`step-${view.id}-${s.id}`}>
          <Text color={dot.color}>{dot.mark}</Text>
          {card(ui, [{ text: `${glyph(look, motion)} ${s.title}`, isBold: true }, { text: stepFacts(s, motion.isWorking), color: 'inactive' }], x, width)}
        </Box>,
      )
      x += 1
    })
    if (g.stage) {
      out.push(<Text color="subtle">⦘</Text>)
      x += 1
    }
  })
  return <Box key={`dots-${view.id}`}>{out}</Box>
}

function barRow(ui: Ui, bar: Bar, view: BarView, o: { input: BandInput; index: number; hasFold: boolean; isFolded: boolean }) {
  const { Box, Button, Text } = ui
  const { input } = o
  const keys: BarKeys = input.hasKeys ? { steps: KEYS.steps[o.index], fold: KEYS.fold[o.index], close: KEYS.close[o.index] } : {}
  // Between turns an open bar says when it started, which doesn't age on screen.
  const since = !input.motion.isWorking && view.state !== 'done' ? clockTime(bar.startedAt) : undefined
  const plan = planBar(view, { width: input.width, hasFold: o.hasFold, keys, ...(since ? { since } : {}) })
  const look = LOOK[LOOK_OF[view.state]]
  const isDim = view.state === 'done' && bar.doneAt !== undefined && input.now - bar.doneAt >= input.keepMs - Math.min(FADE_MS, input.keepMs / 3)
  const dim = isDim ? { dimColor: true } : {}
  const isSheen = input.motion.isMoving && view.state === 'running'
  const fillColor = view.state === 'done' ? 'success' : look.color
  const f = fill(plan.fill, view.percent, isSheen ? input.motion.frame : undefined)
  const hotkey = (key: string | undefined) => (key ? { hotkey: key } : {})
  return (
    <Box key={`bar-${view.id}`} gap="sm">
      <Text color={look.color} {...dim}>{glyph(LOOK_OF[view.state], input.motion)}</Text>
      <Button key={`steps-${view.id}`} plain {...hotkey(keys.steps)} onPress={() => input.act.toggleList(view.id)}>
        <Text bold {...dim}>{plan.title}</Text>
      </Button>
      {plan.dots === 'full' ? dots(ui, view, plan.dotsAt, input.width, input.motion) : plan.dots === 'count' ? <Text color="inactive" {...dim}>{countText(view)}</Text> : null}
      {plan.fill ? (
        <Text {...dim}>
          <Text color={fillColor}>{f.done}</Text>
          <Text color="text">{f.sheen}</Text>
          <Text color={fillColor}>{f.rest}</Text>
          <Text color="subtle">{f.empty}</Text>
        </Text>
      ) : null}
      {plan.isPercentShown ? <Text color={look.color} tabular {...dim}>{`${view.percent}%`.padStart(4)}</Text> : null}
      {plan.status ? <Text color={view.state === 'waiting' || view.state === 'failed' || view.state === 'done' ? look.color : 'inactive'} {...dim}>{plan.status}</Text> : null}
      {plan.time ? <Text color="inactive" tabular {...dim}>{plan.time}</Text> : null}
      {plan.isFoldShown ? <Button key={`fold-${view.id}`} plain {...hotkey(keys.fold)} label={o.isFolded ? '[▸]' : '[▾]'} onPress={() => input.act.setAgentsOpen(o.isFolded)} /> : null}
      {plan.isCloseShown ? <Button key={`close-${view.id}`} plain dimColor {...hotkey(keys.close)} label="[✕]" onPress={() => input.act.close(view.id)} /> : null}
    </Box>
  )
}

function listRows(ui: Ui, view: BarView, rows: number, input: BandInput): RenderNode[] {
  const { Box, Text } = ui
  const steps = view.groups.flatMap(g => g.steps)
  if (!steps.length) {
    return [
      <Box key={`list-${view.id}-none`}>
        <Text color="inactive">{'    no steps yet'}</Text>
      </Box>,
    ]
  }
  const current = steps.findIndex(s => s.state === 'running')
  // One line has room for one step only: the current one, and how many more.
  const isOne = rows === 1 && steps.length > 1
  const w = isOne ? { from: Math.max(0, current), to: Math.max(0, current) + 1, above: 0, below: 0 } : stepsWindow(steps.length, current, rows)
  const lines = steps.slice(w.from, w.to)
  const rest = isOne ? `+${steps.length - 1} more` : ''
  const plan = planList(lines.map(s => ({ ...s, time: stepTime(s, input.motion.isWorking) })), input.width - (rest ? cells(rest) + 1 : 0))
  const column = (text: string, width: number, isLast: boolean) => (isLast ? cut(text, width) : padCells(cut(text, width), width))
  const out = lines.map(s => {
    const look = LOOK[STEP_LOOK[s.state]]
    const time = stepTime(s, input.motion.isWorking)
    const hasStage = plan.stageCells > 0
    const hasWord = plan.wordCells > 0
    const hasTime = plan.timeCells > 0
    return (
      <Box key={`list-${view.id}-${s.id}`} gap="sm">
        <Text>{'   '}</Text>
        <Text color={look.color}>{glyph(STEP_LOOK[s.state], input.motion)}</Text>
        <Text {...(s.state === 'pending' ? { color: 'inactive' } : {})}>{column(s.title, plan.titleCells, !hasStage && !hasWord && !hasTime && !rest)}</Text>
        {hasStage ? <Text color="inactive">{column(s.stage, plan.stageCells, !hasWord && !hasTime && !rest)}</Text> : null}
        {hasWord ? <Text color={s.state === 'running' ? look.color : 'inactive'}>{column(stateWord(s.state), plan.wordCells, !hasTime && !rest)}</Text> : null}
        {hasTime ? <Text color="inactive" tabular>{column(time, plan.timeCells, !rest)}</Text> : null}
        {rest ? <Text color="inactive">{rest}</Text> : null}
      </Box>
    )
  })
  if (w.above || w.below) {
    const said = [w.above ? `${w.above} above` : '', w.below ? `${w.below} below` : ''].filter(Boolean).join(' · ')
    out.push(
      <Box key={`list-${view.id}-more`}>
        <Text color="inactive">{cut(`    … ${said}`, input.width)}</Text>
      </Box>,
    )
  }
  return out
}

function agentRows(ui: Ui, agents: readonly AgentStrip[], rows: number, input: BandInput): RenderNode[] {
  const { Box, Text } = ui
  const shown = agents.slice(0, Math.max(0, rows))
  const lineOf = (a: AgentStrip) => ({
    name: a.name,
    type: a.type,
    ...(a.model ? { model: a.model } : {}),
    ...(a.effort ? { effort: a.effort } : {}),
    ...(a.tool ? { tool: a.tool } : {}),
    elapsedMs: input.now - a.startTime,
    tokens: a.tokens,
  })
  // The rows of a block are planned as one: one indent, and the same parts on every row.
  const plans = planAgents(shown.map(lineOf), input.width)
  return shown.map((a, i) => {
    const plan = plans[i]!
    const isLast = i === shown.length - 1 && shown.length === agents.length
    const look: Look = a.status === 'running' ? 'running' : a.status === 'waiting' ? 'waiting' : 'idle'
    return (
      <Box key={`agent-${a.id}`} gap="sm">
        <Text color="subtle">{`${' '.repeat(plan.indent - 1)}${isLast ? '└' : '├'}`}</Text>
        <Text color={LOOK[look].color}>{glyph(look, input.motion, i)}</Text>
        <Text bold>{plan.name}</Text>
        {plan.kind ? <Text color="inactive">{plan.kind}</Text> : null}
        {plan.tool ? <Text>{plan.tool}</Text> : null}
        {plan.stats ? <Text color="inactive" tabular>{plan.stats}</Text> : null}
      </Box>
    )
  })
}

function agentsLine(ui: Ui, agents: readonly AgentStrip[], isOpen: boolean, input: BandInput) {
  const { Box, Button, Text } = ui
  const counts = agentCounts(agents)
  const look: Look = counts.waiting ? 'waiting' : counts.running ? 'running' : 'idle'
  const text = agentSummary(isOpen ? { ...counts, latest: undefined } : counts, input.width - 2, input.hasKeys)
  // The last read failed: the rows are the last read, and the line says so first.
  if (input.agentsWhy) {
    return (
      <Box key="agents-line" gap="sm">
        <Text color={LOOK.waiting.color}>{LOOK.waiting.glyph}</Text>
        <Button key="agents" plain {...(input.hasKeys ? { hotkey: AGENTS_KEY } : {})} onPress={() => input.act.setAgentsOpen(!isOpen)}>
          <Text color="warning">{cut(agents.length ? `${input.agentsWhy} · ${counts.count} as last read` : input.agentsWhy, input.width - 2 - (input.hasKeys ? 3 : 0))}</Text>
        </Button>
      </Box>
    )
  }
  return (
    <Box key="agents-line" gap="sm">
      <Text color={LOOK[look].color}>{glyph(look, input.motion)}</Text>
      <Button key="agents" plain {...(input.hasKeys ? { hotkey: AGENTS_KEY } : {})} onPress={() => input.act.setAgentsOpen(!isOpen)}>
        <Text color="inactive">{isOpen ? '▾' : '▸'}</Text> {text}
      </Button>
    </Box>
  )
}

const TONE_COLOR = { safe: 'success', unsafe: 'error', warn: 'warning', note: 'inactive' } as const

/** The targets row's parts, in the order they stand: alarms first, then targets, usage and notes. */
export function targetItems(targets: Targets, usage: Usage | null, now?: number): TargetItem[] {
  if (!targets.isRead) return [{ key: 'reading', label: '', value: 'reading targets…', tone: 'note', rank: 0, canDrop: false, isName: false }]
  const items: TargetItem[] = targets.segments.map((s, i) => {
    const isAlarm = !s.isNote && s.value === 'unknown'
    const tone = s.isNote ? 'note' : s.isSafe ? 'safe' : 'unsafe'
    return {
      key: `target-${i}-${s.label}`,
      // Color never says it alone: an unsafe target carries the error glyph.
      label: tone === 'unsafe' ? `${LOOK.error.glyph} ${s.label}` : s.label,
      value: s.value,
      ...(s.detail ? { tail: ` as ${s.detail}` } : {}),
      tone,
      rank: isAlarm || (tone === 'unsafe' && !['GCP', 'Firebase', 'AWS', 'DB'].includes(s.label)) ? 0 : tone === 'unsafe' ? 1 : s.isNote ? 5 : 3,
      canDrop: tone !== 'unsafe',
      isName: !s.isNote && !isAlarm,
      ...(s.why ? { why: s.why } : {}),
    }
  })
  const used = usageText(usage, now)
  if (used) items.push({ key: 'usage', label: used.label, value: used.text.slice(used.label.length + 1), short: used.short.slice(used.label.length + 1), tone: used.isHigh ? 'unsafe' : 'warn', rank: 4, canDrop: true, isName: false })
  return items
}

function targetsRows(ui: Ui, input: BandInput, maxLines: number, hidden: { bars: number; agents: number }): { rows: RenderNode[]; lines: number } {
  const { Box, Text } = ui
  const items = targetItems(input.targets, input.usage, input.now)
  // What didn't fit the height is named, so it never reads as more targets.
  if (hidden.bars) items.push({ key: 'hidden-bars', label: '', value: hiddenText(hidden.bars, 'bar'), tone: 'note', rank: 6, canDrop: false, isName: false })
  if (hidden.agents) items.push({ key: 'hidden-agents', label: '', value: hiddenText(hidden.agents, 'agent'), tone: 'note', rank: 6, canDrop: false, isName: false })
  // Another area's part leaves before a target does: the targets are what the row is for.
  const extras = input.extras.map((x, i) => ({ key: `extra-${i}`, width: x.width, rank: 3.5 }))
  const plan = planTargets(items, extras, input.width, Math.min(maxLines, input.maxRows), input.maxRows)
  const rows = plan.lines.map((line, li) => {
    let x = 0
    const parts: RenderNode[] = []
    line.forEach((p: PlacedItem, i) => {
      if (i) {
        parts.push(<Text dimColor>{SEPARATOR}</Text>)
        x += cells(SEPARATOR)
      }
      if (p.kind === 'extra') {
        const node = input.extras[Number(p.extra.key.slice('extra-'.length))]!.node
        // Wider than the line: cut at its edge, on a line of its own.
        parts.push(
          p.extra.isClipped ? (
            <Box key={`clip-${p.extra.key}`} width={p.extra.width} height={1} overflow="hidden">
              {node}
            </Box>
          ) : (
            node
          ),
        )
        x += p.extra.width
      } else if (p.kind === 'more') {
        parts.push(<Text color="inactive">{moreText(p.count, p.what)}</Text>)
        x += cells(moreText(p.count, p.what))
      } else {
        const text = [p.item.label, p.value].filter(Boolean).join(' ')
        const color = TONE_COLOR[p.item.tone]
        parts.push(
          <Box key={p.item.key}>
            <Text {...(p.item.tone === 'note' ? { dimColor: true } : { color })}>{text}</Text>
            {p.tail ? <Text dimColor>{p.tail}</Text> : null}
            {p.item.why ? card(ui, wrapWords(p.item.why, Math.min(60, input.width - 4), 3).map(t => ({ text: t })), x, input.width) : null}
          </Box>,
        )
        x += cells(text) + cells(p.tail)
      }
    })
    return <Box key={`targets-${li}`}>{parts}</Box>
  })
  return { rows, lines: plan.lines.length }
}

// Words into at most `lines` lines of `width` cells, the last cut with `…`.
export function wrapWords(text: string, width: number, lines: number): string[] {
  const out: string[] = []
  let line = ''
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const next = line ? `${line} ${word}` : word
    if (cells(next) <= width || !line) line = next
    else {
      out.push(line)
      line = word
    }
  }
  if (line) out.push(line)
  if (out.length <= lines) return out.map(l => cut(l, width))
  return [...out.slice(0, lines - 1), cut(out.slice(lines - 1).join(' '), width)]
}

/** The whole band: what fits in `maxRows` rows of `width` cells. */
export function drawBand(ui: Ui, input: BandInput): RenderElement {
  const { Box } = ui
  const views = input.bars.map(bar => ({ bar, view: viewOf(bar, input.now) }))
  const agents = input.agents
  const isOpen = isAgentsOpen(agents.length, input.agentsOpen)
  // With no bar to carry the fold, or more than four, or a read that failed, a line heads the agents.
  const hasHeader = agents.length > MAX_AGENT_ROWS || views.length === 0 || input.agentsWhy !== ''
  const targetsLines = (hidden: { bars: number; agents: number }) => targetsRows(ui, input, 2, hidden).lines
  let lines = targetsLines({ bars: 0, agents: 0 })
  // A failed read with no rows to stand under still takes its line.
  const rowsLeft = input.maxRows - (input.agentsWhy && !agents.length ? 1 : 0)
  let height = planHeight({
    maxRows: rowsLeft,
    targetsLines: lines,
    bars: views.map(({ bar, view }) => ({ id: bar.id, isOpen: view.state !== 'done', steps: bar.steps.length, isListOpen: input.openLists.includes(bar.id) })),
    agents: { count: agents.length, isOpen, hasHeader },
  })
  // Saying what didn't fit can take a line of its own: plan once more with it.
  if (height.hidden && targetsLines({ bars: height.hiddenBars, agents: height.hiddenAgents }) > lines) {
    lines = targetsLines({ bars: height.hiddenBars, agents: height.hiddenAgents })
    height = planHeight({
      maxRows: rowsLeft,
      targetsLines: lines,
      bars: views.map(({ bar, view }) => ({ id: bar.id, isOpen: view.state !== 'done', steps: bar.steps.length, isListOpen: input.openLists.includes(bar.id) })),
      agents: { count: agents.length, isOpen, hasHeader },
    })
  }
  const shown = views.filter(({ bar }) => height.bars.includes(bar.id))
  const carrier = shown.at(-1)?.bar.id
  const rows: RenderNode[] = []
  const agentBlock = () => {
    if (!agents.length) {
      // Not read, and none read before: the line says so, and no rows follow.
      if (input.agentsWhy) rows.push(agentsLine(ui, agents, true, input))
      return
    }
    if (height.agentRows === -1) rows.push(agentsLine(ui, agents, false, input))
    else {
      if (height.isAgentsHeaderShown) rows.push(agentsLine(ui, agents, true, input))
      rows.push(...agentRows(ui, agents, height.agentRows, input))
    }
  }
  shown.forEach(({ bar, view }) => {
    const index = input.bars.indexOf(bar)
    const carriesAgents = bar.id === carrier && agents.length > 0 && !hasHeader
    rows.push(barRow(ui, bar, view, { input, index, hasFold: carriesAgents, isFolded: !isOpen }))
    const listRowsFor = height.lists[bar.id]
    if (listRowsFor) rows.push(...listRows(ui, view, listRowsFor, input))
    if (bar.id === carrier) agentBlock()
  })
  if (!carrier) agentBlock()
  rows.push(...targetsRows(ui, input, 2, { bars: height.hiddenBars, agents: height.hiddenAgents }).rows)
  // Every width here is in cells: on the desktop the band takes the
  // monospaced face, so its columns of spaces stand in line there too.
  return (
    <Box flexDirection="column" mono>
      {rows}
    </Box>
  )
}

/** A one-line glance for a collapsed band, where nothing of it shows: no plans, no cards. */
export function drawCollapsed(ui: Ui, input: Pick<BandInput, 'bars' | 'agents' | 'targets'>): RenderElement {
  const { Text } = ui
  const unsafe = input.targets.segments.filter(s => !s.isSafe && !s.isNote).map(s => `${s.label} ${s.value}`)
  const count = (n: number, word: string) => (n ? `${n} ${word}${n === 1 ? '' : 's'}` : '')
  const said = [count(input.bars.length, 'bar'), count(input.agents.length, 'agent'), ...unsafe].filter(Boolean)
  return <Text color="inactive">{said.join(' · ') || 'cockpit'}</Text>
}
