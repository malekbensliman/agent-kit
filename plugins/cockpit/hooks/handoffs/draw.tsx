// The Handoffs tab as elements. No `$`: what a press does arrives as `act`.
import type { ElementTable, RenderElement, RenderSurface } from 'claude-code'

import type { Handoff, HandoffPlan } from '../../types'
import { cells, cut } from '../band/cells'
import { PAGES } from '../home/pages'
import { fill } from '../model'
import { BRANCH } from '../shared/icons'
import type { IconSet } from '../shared/icons'
import { LOOK } from '../shared/look'
import type { Tab } from './live'
import { REPO_NOTES, groupsOf, when } from './model'
import type { Place } from './start'

/** What a session can be started for. */
type Work = Handoff | HandoffPlan

export type TabInput = Tab & {
  width: number
  now: number
  icons: IconSet
  /** Where a new tab can be opened; undefined where the command can only be copied. */
  place: Place | undefined
  act: {
    handOff: () => Promise<unknown>
    start: (work: Work, surface: RenderSurface) => Promise<unknown>
    read: (path: string) => Promise<unknown>
    toggleOlder: () => Promise<unknown>
  }
}

/** Plans that are done get a line each, up to this many. */
const MOST_DONE = 5

/** What the button on top says it with, where a note has its path. */
export const HAND_OFF = 'hand-off'

type StartInput = Pick<TabInput, 'place' | 'started' | 'now'> & { act: Pick<TabInput['act'], 'start'> }

const isPlan = (work: Work): work is HandoffPlan => 'total' in work

function startLabel(work: Work, place: Place | undefined, isAgain: boolean): string {
  if (!place) return 'Copy the command'
  if (isAgain) return isPlan(work) ? 'Carry on again' : 'Start it again'
  return `${isPlan(work) ? 'Carry on' : 'Start'} in a new ${place === 'tmux' ? 'window' : 'tab'}`
}

function startButton({ Button }: ElementTable, { place, started, act }: StartInput, work: Work) {
  const isAgain = started[work.path] !== undefined
  return <Button key={`start-${work.path}`} label={startLabel(work, place, isAgain)} {...(isAgain ? {} : { variant: 'primary' as const })} onPress={press => act.start(work, press.surface)} />
}

/** What came of the last press on a row's buttons. */
const saidLine = ({ Text }: ElementTable, said: Tab['said'], path: string) =>
  said?.path === path ? (
    <Text key="said" color="warning" wrap="wrap">
      {said.text}
    </Text>
  ) : null

const titleLine = ({ Box, Text }: ElementTable, title: string, right: string, width: number) => (
  <Box key="title" justifyContent="space-between" width={width}>
    <Text bold>{cut(title, Math.max(8, width - cells(right) - 2))}</Text>
    <Text color="inactive">{right}</Text>
  </Box>
)

/** A note or a plan: `lines` say what it is, and its buttons stand below them. */
function row(ui: ElementTable, input: TabInput, work: Work, lines: RenderElement[], isApart: boolean) {
  const { Box, Button, Markdown } = ui
  const shown = input.text?.path === work.path ? input.text.text : undefined
  return (
    <Box key={`work-${work.path}`} flexDirection="column" {...(isApart ? { marginTop: 1 } : {})}>
      {lines}
      <Box key="deeds" flexWrap="wrap" columnGap={1}>
        {startButton(ui, input, work)}
        <Button key={`read-${work.path}`} label={`${shown === undefined ? 'Read' : 'Hide'} the ${isPlan(work) ? 'plan' : 'note'}`} onPress={() => input.act.read(work.path)} />
      </Box>
      {saidLine(ui, input.said, work.path)}
      {shown === undefined ? null : (
        <Box key="text" flexDirection="column" borderStyle="round" borderColor="inactive" paddingX={1}>
          <Markdown key="note-text" text={shown || 'It is empty.'} />
        </Box>
      )}
    </Box>
  )
}

function noteRow(ui: ElementTable, input: TabInput, note: Handoff, isApart: boolean) {
  const { Text } = ui
  const begun = input.started[note.path]
  const time = begun === undefined ? when(note.writtenAt, input.now) : `started ${when(begun, input.now)}`
  const where = `${note.branch ? `${BRANCH[input.icons]} ${note.branch} · ` : ''}${note.where}`
  return row(ui, input, note, [titleLine(ui, note.title, time, input.width), <Text key="where" color="inactive">{cut(where, input.width)}</Text>], isApart)
}

/** The plans: how far each is that has steps left, and by one line those that are done. */
function drawPlans(ui: ElementTable, input: TabInput, plans: readonly HandoffPlan[]) {
  const { Box, Text } = ui
  const { width, now } = input
  const open = plans.filter(plan => plan.done < plan.total)
  const done = plans.filter(plan => plan.done === plan.total)
  const count = (plan: HandoffPlan) => `${plan.done} of ${plan.total}`
  return (
    <Box key="plans" flexDirection="column" marginTop={1}>
      <Text key="head" bold>
        Plans
      </Text>
      {open.map(plan => {
        const bar = fill(width, (plan.done / plan.total) * 100)
        const begun = input.started[plan.path]
        const lines = [
          titleLine(ui, plan.title, count(plan), width),
          <Text key="bar" mono>
            <Text color="claude">{bar.done}</Text>
            <Text color="inactive">{bar.empty}</Text>
          </Text>,
          <Text key="next">{cut(plan.next ? `next: ${plan.next}` : '', width)}</Text>,
          <Text key="where" color="inactive">{cut(`${begun === undefined ? `changed ${when(plan.changedAt, now)}` : `started ${when(begun, now)}`} · ${plan.where}`, width)}</Text>,
        ]
        return row(ui, input, plan, lines, true)
      })}
      {done.length ? (
        <Box key="done" flexDirection="column" marginTop={1}>
          {done.slice(0, MOST_DONE).map(plan => (
            <Text key={plan.path} color="inactive">
              <Text color={LOOK.done.color}>{`${LOOK.done.glyph} `}</Text>
              {cut(`${plan.title} · ${count(plan)}`, width - 2)}
            </Text>
          ))}
          {done.length > MOST_DONE ? <Text key="more" color="inactive">{`and ${done.length - MOST_DONE} more that are done`}</Text> : null}
        </Box>
      ) : null}
    </Box>
  )
}

/** A note's card in the chat, under the result of the call that wrote it. */
export function drawCard(ui: ElementTable, input: StartInput & Pick<TabInput, 'said' | 'width' | 'icons'>, note: Handoff): RenderElement {
  const { Box, Text } = ui
  const begun = input.started[note.path]
  const right = begun === undefined ? '' : `started ${when(begun, input.now)}`
  const icon = PAGES.find(p => p.tab === 'handoffs')!
  return (
    <Box key="handoff-card" flexDirection="column" borderStyle="round" borderColor="inactive" paddingX={1} marginTop={1} width={input.width}>
      <Box justifyContent="space-between">
        <Text>
          <Text color={icon.color}>{`${icon.icon[input.icons]} `}</Text>
          <Text bold>{cut(note.title, Math.max(8, input.width - cells(right) - 8))}</Text>
        </Text>
        {right ? <Text color="inactive">{right}</Text> : null}
      </Box>
      <Box>{startButton(ui, input, note)}</Box>
      {saidLine(ui, input.said, note.path)}
    </Box>
  )
}

export function drawTab(ui: ElementTable, input: TabInput): RenderElement {
  const { Box, Button, Text } = ui
  const { board, width, act } = input
  if (!board) return <Text color="inactive">looking for handoff notes…</Text>
  const { open, older } = groupsOf(board.list, input.now)
  return (
    <Box flexDirection="column">
      <Text key="head" wrap="truncate">
        <Text bold>{board.project}</Text>
        <Text color="inactive">{open.length ? ` · ${open.length} handed off` : ' · nothing handed off'}</Text>
      </Text>
      <Box key="hand">
        <Button key={HAND_OFF} label="Hand off this session's work" onPress={() => act.handOff()} />
      </Box>
      {saidLine(ui, input.said, HAND_OFF)}
      <Box key="rows" flexDirection="column" overflowY="scroll" marginTop={1}>
        {board.why ? (
          <Text key="why" color="error" wrap="wrap">
            {board.why}
          </Text>
        ) : null}
        {open.length ? null : (
          <Text key="none" color="inactive" wrap="wrap">
            {`A handoff is a note with all that another session needs to go on with some work. Ask Claude to “hand this off”: a note in ${REPO_NOTES}/ shows here until it is deleted. So does a plan with boxes to tick, with how far it is.`}
          </Text>
        )}
        {open.map((note, i) => noteRow(ui, input, note, i > 0))}
        {older.length || board.more ? (
          <Box key="older" flexDirection="column" marginTop={1}>
            <Button key="toggle-older" plain onPress={() => act.toggleOlder()}>
              <Text color="inactive">{`${input.isOlderShown ? '▾' : '▸'} ${older.length + board.more} older than a week`}</Text>
            </Button>
            {input.isOlderShown ? older.map(note => noteRow(ui, input, note, true)) : null}
            {input.isOlderShown && board.more ? <Text color="inactive">{`and ${board.more} more that are not read`}</Text> : null}
          </Box>
        ) : null}
        {board.plans.length ? drawPlans(ui, input, board.plans) : null}
      </Box>
    </Box>
  )
}
