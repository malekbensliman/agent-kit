// The band's budget: every row one line at any width from 28 up, parts giving
// way in a fixed order, numbers whole or not at all, and the height planned
// from `maxRows`.
import { expect, test } from 'claude-code/testing'

import { agentSummary, countText, dotsWidth, moreText, planAgent, planAgents, planBar, planHeight, planList, planTargets, steadyTime, stepsWindow } from '../hooks/band/budget'
import type { BarPlan, TargetItem } from '../hooks/band/budget'
import { cells } from '../hooks/band/cells'
import { targetItems } from '../hooks/band/draw'
import { parsePlan, reduce, segments, setFailed, setWaiting, viewOf } from '../hooks/model'
import type { BarView } from '../hooks/model'
import type { Bar } from '../types'

const T0 = 1_000_000

function tasks(titles: string[], running = 1): Bar[] {
  let bars: Bar[] = []
  titles.forEach((title, i) => (bars = reduce(bars, { kind: 'create', id: String(i + 1), title, active: `Working on ${title}` }, T0)))
  for (let i = 0; i < running - 1; i++) bars = reduce(bars, { kind: 'update', id: String(i + 1), status: 'completed' }, T0 + 1000)
  return reduce(bars, { kind: 'update', id: String(running), status: 'in_progress' }, T0 + 2000)
}

const PLAN = '# Ship the cockpit band at last\n\n## Build\n- Write the model\n- Draw the band\n\n## Ship\n- Open the PR\n'

const VIEWS: [string, BarView][] = [
  ['running', viewOf(tasks(['Write the spec', 'Build the band and every one of its tests at last', 'Open the PR'], 2)[0]!, T0 + 65_000)],
  ['waiting', viewOf(setWaiting(tasks(['Decide'], 1), true)[0]!, T0 + 5000)],
  ['failed', viewOf(setFailed(tasks(['Retry'], 1), 'error')[0]!, T0 + 5000)],
  ['done', viewOf(reduce(tasks(['Only one'], 1), { kind: 'update', id: '1', status: 'completed' }, T0 + 9000)[0]!, T0 + 20_000)],
  ['unreported', viewOf(reduce([], { kind: 'plan', plan: parsePlan(PLAN) }, T0)[0]!, T0)],
  ['cjk', viewOf(tasks(['仕様を書いてからバンドを描く', 'テスト'], 1).map(b => ({ ...b, title: '仕様とバンドとテストの計画' }))[0]!, T0 + 3000)],
  ['many', viewOf(tasks(Array.from({ length: 30 }, (_, i) => `Step ${i + 1}`), 12)[0]!, T0 + 3_725_000)],
]

const KEYS = { steps: 'q', fold: 'a', close: 'z' }
const shown = (p: BarPlan) => ({ dots: p.dots !== 'none', fill: p.fill > 0, percent: p.isPercentShown, status: p.status !== '', time: p.time !== '', fold: p.isFoldShown, close: p.isCloseShown })

const WIDTHS = [...Array.from({ length: 93 }, (_, i) => 28 + i), 130, 150, 175, 200]

test('a bar is one line at every width from 28 up, with or without its hotkeys', { timeoutMs: 60_000 }, () => {
  for (const [name, view] of VIEWS) {
    for (const keys of [{}, KEYS]) {
      for (const width of WIDTHS) {
        const plan = planBar(view, { width, hasFold: true, keys })
        expect([name, width, plan.width <= width]).toEqual([name, width, true])
        // Glyph, title, percent and close stay longest.
        expect([name, width, plan.title.length > 0, plan.isCloseShown, plan.isPercentShown || view.state === 'unreported']).toEqual([name, width, true, true, true])
      }
    }
  }
})

test('parts give way in order, and come back in order as room grows', { timeoutMs: 60_000 }, () => {
  for (const [name, view] of VIEWS) {
    let before = shown(planBar(view, { width: 28, hasFold: true, keys: KEYS }))
    for (const width of WIDTHS.slice(1)) {
      const now = shown(planBar(view, { width, hasFold: true, keys: KEYS }))
      // Nothing shown at a narrower width is gone at a wider one.
      for (const part of Object.keys(now) as (keyof typeof now)[]) {
        if (before[part] && !now[part] && !(part === 'dots' && name === 'many')) expect([name, width, part, 'went']).toEqual([name, width, part, 'stayed'])
      }
      before = now
    }
  }
  const running = VIEWS[0]![1]
  const at = (width: number) => planBar(running, { width, hasFold: true, keys: KEYS })
  // Wide: everything, the running step in full.
  expect(at(160)).toMatchObject({ dots: 'full', isPercentShown: true, status: '❮ Working on Build the band and every one of its tests at last · 2 of 3 ❯', time: ' 1:05', isFoldShown: true })
  // The fill and the step's words give way before the dots count; short, the step's place alone.
  expect(at(60).status).toBe('step 2')
  expect(at(44)).toMatchObject({ dots: 'count', fill: 0, isPercentShown: true })
  expect(at(28)).toMatchObject({ dots: 'none', fill: 0, status: '', time: '', isPercentShown: true, isCloseShown: true })
})

test('a number is shown whole or not at all', { timeoutMs: 60_000 }, () => {
  for (const [name, view] of VIEWS) {
    for (let width = 28; width <= 120; width++) {
      const plan = planBar(view, { width, hasFold: false, keys: KEYS })
      expect([name, width, plan.time === '' || /^ *\d+(?::\d\d){0,2}s?$/.test(plan.time)]).toEqual([name, width, true])
      expect([name, width, !/\d…|…\d/.test(plan.status)]).toEqual([name, width, true])
    }
  }
})

test('a wide title is measured in cells, not characters', () => {
  const cjk = VIEWS.find(([n]) => n === 'cjk')![1]
  for (let width = 28; width <= 80; width++) expect(cells(planBar(cjk, { width, hasFold: false }).title)).toBeLessThanOrEqual(28)
  expect(cells(planBar(cjk, { width: 28, hasFold: false, keys: KEYS }).title)).toBeLessThanOrEqual(16)
})

test('a plan with no progress reported draws no fill and no percent, and counts its steps', () => {
  const view = VIEWS.find(([n]) => n === 'unreported')![1]
  const wide = planBar(view, { width: 100, hasFold: false })
  expect(wide).toMatchObject({ fill: 0, isPercentShown: false, status: 'no progress reported', dots: 'full' })
  expect(countText(view)).toBe('3 steps')
  expect(dotsWidth(view)).toBe('⦗○○⦘ ⦗○⦘'.length)
  // Its words outlast most of its title.
  expect(planBar(view, { width: 36, hasFold: false, keys: KEYS }).status).toBe('no progress')
})

test('an agent row is one line at every width, its block keeping one indent', { timeoutMs: 60_000 }, () => {
  const agent = { name: 'review the shell scripts in the repository', type: 'shell-script-reviewer', model: 'opus', effort: 'high', tool: 'Bash: shellcheck agent-config/folder-env.sh', elapsedMs: 3_725_000, tokens: 1_250_000 }
  for (let width = 28; width <= 200; width++) {
    const plan = planAgent(agent, width)
    expect([width, plan.width <= width]).toEqual([width, true])
    expect([width, planAgent(agent, width, 2).indent]).toEqual([width, 2])
  }
  expect(planAgent(agent, 200)).toMatchObject({ indent: 4, kind: 'shell-script-reviewer · opus · high', stats: '1:02:05 · 1.3M tok' })
  // The kind goes before what the agent is doing.
  expect(planAgent(agent, 70)).toMatchObject({ kind: '' })
  expect(planAgent(agent, 70).tool).not.toBe('')
})

test('the agents sum up in one line: how many run, how many wait, what the latest does', () => {
  const o = { count: 6, running: 5, waiting: 1, latest: { name: 'map the API', tool: 'Bash: npm test' } }
  expect(agentSummary(o, 100, true)).toBe('6 agents · 5 running · 1 waiting · latest map the API: Bash: npm test')
  expect(agentSummary(o, 40, true)).toBe('6 agents · 5 running · 1 waiting')
  expect(agentSummary(o, 26, true)).toBe('6 agents · 1 waiting')
  expect(agentSummary({ ...o, waiting: 0 }, 26, true)).toBe('6 agents · 5 running')
  for (let width = 10; width <= 120; width++) expect(cells(agentSummary(o, width, true)) + 5).toBeLessThanOrEqual(Math.max(width, 13))
})

test("a list's columns line up, and give way stage first", () => {
  const steps = [
    { title: 'Write the model', stage: 'Build', state: 'done' as const, ms: 30_000 },
    { title: 'Draw the band', stage: 'Build', state: 'running' as const, ms: 5000 },
    { title: 'Open the PR', stage: 'Ship', state: 'pending' as const },
  ]
  expect(planList(steps, 80)).toEqual({ titleCells: 15, stageCells: 5, wordCells: 7, timeCells: 3, width: 39 })
  expect(planList(steps, 30)).toMatchObject({ stageCells: 0, wordCells: 0, timeCells: 3 })
  for (let width = 28; width <= 80; width++) expect(planList(steps, width).width).toBeLessThanOrEqual(width)
  expect(stepsWindow(3, 1, 5)).toEqual({ from: 0, to: 3, above: 0, below: 0 })
  expect(stepsWindow(10, 6, 4)).toEqual({ from: 5, to: 8, above: 5, below: 2 })
  expect(stepsWindow(10, 0, 4)).toEqual({ from: 0, to: 3, above: 0, below: 7 })
  expect(stepsWindow(10, 9, 4)).toEqual({ from: 7, to: 10, above: 7, below: 0 })
})

const item = (key: string, label: string, value: string, o: Partial<TargetItem> = {}): TargetItem => ({ key, label, value, tone: 'safe', rank: 3, canDrop: true, isName: true, ...o })
const lineText = (plan: ReturnType<typeof planTargets>) =>
  plan.lines.map(line => line.map(p => (p.kind === 'item' ? [p.item.label, p.value].filter(Boolean).join(' ') + p.tail : p.kind === 'more' ? moreText(p.count, p.what) : `[${p.extra.key}]`)).join(' · '))

test('the targets row takes two lines when it must, and never loses prod or an alarm', { timeoutMs: 60_000 }, () => {
  const items = [
    item('gcp', 'GCP', 'kiosk-staging', { tail: ' as me@kiosk.io' }),
    item('aws', '✕ AWS', 'acme-company-production-eu-west1', { tone: 'unsafe', rank: 1, canDrop: false }),
    item('db', '✕ DB', 'ep-cool-pooler.neon.tech', { tone: 'unsafe', rank: 1, canDrop: false }),
    item('usage', 'usage', '63% · resets 17:00', { tone: 'warn', rank: 4, isName: false, short: '63%' }),
  ]
  expect(lineText(planTargets(items, [], 140, 2))).toEqual(['GCP kiosk-staging as me@kiosk.io · ✕ AWS acme-company-production-eu-west1 · ✕ DB ep-cool-pooler.neon.tech · usage 63% · resets 17:00'])
  expect(lineText(planTargets(items, [], 60, 2))).toEqual(['GCP kiosk-staging · ✕ AWS acme-company-production-eu-west1', '✕ DB ep-cool-pooler.neon.tech · usage 63% · resets 17:00'])
  for (let width = 28; width <= 140; width++) {
    const plan = planTargets(items, [{ key: 'extra-0', width: 12, rank: 3.5 }], width, 2)
    const text = lineText(plan)
    expect([width, text.every(line => cells(line) <= width)]).toEqual([width, true])
    expect([width, text.join(' ').includes('production'), text.join(' ').includes('✕ DB')]).toEqual([width, true, true])
    // What left the row is counted.
    const placed = plan.lines.flat().filter(p => p.kind !== 'more').length
    expect([width, placed + plan.hidden]).toEqual([width, 5])
  }
})

test("other areas' parts stand at the end of the targets row, and leave before unsafe targets", () => {
  const items = [item('gcp', 'GCP', 'kiosk-staging'), item('db', 'DB', 'localhost')]
  const extras = [
    { key: 'extra-0', width: 12, rank: 3.5 },
    { key: 'extra-1', width: 13, rank: 3.5 },
  ]
  expect(lineText(planTargets(items, extras, 64, 2))).toEqual(['GCP kiosk-staging · DB localhost · [extra-0] · [extra-1]'])
  expect(lineText(planTargets(items, extras, 44, 2))).toEqual(['GCP kiosk-staging · DB localhost', '[extra-0] · [extra-1]'])
  const alarms = [item('a', '✕ GCP', 'unknown', { tone: 'unsafe', rank: 0, canDrop: false, isName: false }), item('b', '✕ Firebase', 'unknown', { tone: 'unsafe', rank: 0, canDrop: false, isName: false })]
  const plan = planTargets([...alarms, item('c', '✕ AWS', 'devops-prod', { tone: 'unsafe', rank: 1, canDrop: false })], extras, 28, 2)
  expect(lineText(plan)).toEqual(['✕ GCP unknown', '✕ Firebase unknown', '✕ AWS devops-prod · +2 more'])
})

test('the height: targets always, then running bars, their lists, agents, finished bars', () => {
  const bars = [
    { id: 'done', isOpen: false, steps: 3, isListOpen: false },
    { id: 'a', isOpen: true, steps: 4, isListOpen: true },
    { id: 'b', isOpen: true, steps: 2, isListOpen: false },
  ]
  const agents = { count: 3, isOpen: true, hasHeader: false }
  expect(planHeight({ maxRows: 20, targetsLines: 1, bars, agents })).toEqual({ bars: ['done', 'a', 'b'], lists: { a: 4 }, agentRows: 3, isAgentsHeaderShown: false, hidden: 0, hiddenBars: 0, hiddenAgents: 0 })
  // Short of room, finished bars go first, then agents, then lists shrink; each counted by its kind.
  expect(planHeight({ maxRows: 9, targetsLines: 1, bars, agents })).toEqual({ bars: ['a', 'b'], lists: { a: 4 }, agentRows: 2, isAgentsHeaderShown: false, hidden: 2, hiddenBars: 1, hiddenAgents: 1 })
  expect(planHeight({ maxRows: 4, targetsLines: 2, bars, agents })).toEqual({ bars: ['a', 'b'], lists: {}, agentRows: 0, isAgentsHeaderShown: false, hidden: 4, hiddenBars: 1, hiddenAgents: 3 })
  // The targets row is never given up, even with no room at all.
  expect(planHeight({ maxRows: 1, targetsLines: 2, bars, agents }).bars).toEqual([])
  // Folded agents take one line.
  expect(planHeight({ maxRows: 6, targetsLines: 1, bars: [], agents: { count: 9, isOpen: false, hasHeader: true } })).toMatchObject({ agentRows: -1, hidden: 0 })
  expect(planHeight({ maxRows: 6, targetsLines: 1, bars: [], agents: { count: 9, isOpen: true, hasHeader: true } })).toMatchObject({ agentRows: 4, isAgentsHeaderShown: true, hidden: 5 })
})

// ── the findings on febcbf1's drawing, each first seen failing ──

test('unsafe targets never leave the row, at 28 and 40 columns as at any', () => {
  const four = [
    item('gcp', '✕ GCP', 'acme-billing-prod', { tone: 'unsafe', rank: 1, canDrop: false }),
    item('fb', '✕ Firebase', 'acme-web-production', { tone: 'unsafe', rank: 1, canDrop: false }),
    item('aws', '✕ AWS', 'acme-live-eu', { tone: 'unsafe', rank: 1, canDrop: false }),
    item('db', '✕ DB', 'prod-db.acme.internal', { tone: 'unsafe', rank: 1, canDrop: false }),
  ]
  for (const width of [28, 33, 40, 48]) {
    const plan = planTargets(four, [], width, 2, 6)
    expect([width, plan.hidden, plan.lines.flat().filter(p => p.kind === 'item').length]).toEqual([width, 0, 4])
    expect([width, lineText(plan).every(line => cells(line) <= width)]).toEqual([width, true])
  }
})

test('every unsafe name long: the row takes a line more at a time, names cut around prod', () => {
  const long = [
    item('gcp', '✕ GCP', 'acme-billing-production-1234', { tone: 'unsafe', rank: 1, canDrop: false }),
    item('fb', '✕ Firebase', 'acme-web-prod-live', { tone: 'unsafe', rank: 1, canDrop: false }),
    item('aws', '✕ AWS', 'company-production-eu-west1', { tone: 'unsafe', rank: 1, canDrop: false }),
    item('db', '✕ DB', 'prod-db-primary.cluster-abc.us-east-1.rds.amazonaws.com', { tone: 'unsafe', rank: 1, canDrop: false }),
  ]
  for (const width of [28, 36, 48]) {
    const plan = planTargets(long, [], width, 2, 3)
    const text = lineText(plan)
    // Three lines with cut names, not one a name: four would push a bar out.
    expect([width, text.length <= 3 || width < 36]).toEqual([width, true])
    expect([width, text.join(' ').match(/prod/g)?.length ?? 0]).toEqual([width, 4])
  }
})

test("another area's part wider than any line stands alone, cut to it, and pushes out nothing that fits", () => {
  const items = [item('gcp', 'GCP', 'kiosk-staging'), item('db', 'DB', 'localhost')]
  const wide = [{ key: 'extra-0', width: 52, rank: 3.5 }]
  for (const width of [28, 36, 48]) {
    const plan = planTargets(items, wide, width, 2)
    expect([width, plan.hidden]).toEqual([width, 0])
    const extra = plan.lines.flat().find(p => p.kind === 'extra')
    expect([width, extra?.kind === 'extra' && extra.extra.width === width && extra.extra.isClipped === true]).toEqual([width, true])
  }
})

test('a running time keeps its width as its digits grow, so nothing else on the row moves', () => {
  expect([steadyTime(9_000), steadyTime(10_000), steadyTime(59_000), steadyTime(60_000), steadyTime(599_000)]).toEqual(['   9s', '  10s', '  59s', ' 1:00', ' 9:59'])
  expect(steadyTime(3_600_000)).toBe('1:00:00')
  const at = (ms: number, width: number) => {
    const bars = tasks(['Write the spec', 'Build the band', 'Open the PR'], 2)
    const { time, ...rest } = planBar(viewOf(bars[0]!, T0 + 2000 + ms), { width, hasFold: true, keys: KEYS })
    return { ...rest, time: time.length }
  }
  for (let width = 28; width <= 120; width++) {
    // The bar is 2 s older than its step: 9s to 10s, 59s to 1:00, 9:59 to 10:00.
    for (const [a, b] of [[7_000, 8_000], [57_000, 58_000], [597_000, 598_000]]) {
      const { dotsAt: _a, ...one } = at(a!, width)
      const { dotsAt: _b, ...two } = at(b!, width)
      expect([width, a, b, one]).toEqual([width, a, b, two])
    }
  }
})

test("an agents block gives up the same parts on every row, and says its tokens' unit", () => {
  const a = { name: 'review the shell', type: 'Explore', model: 'opus', tool: 'Read: index.tsx', elapsedMs: 100_000, tokens: 0 }
  const b = { name: 'map the API', type: 'Explore', model: 'opus', tool: 'Bash: npm test -- --watch=false --reporter=dot', elapsedMs: 99_000, tokens: 4200 }
  for (let width = 28; width <= 120; width++) {
    const [one, two] = planAgents([a, b], width)
    expect([width, one!.indent === two!.indent, one!.kind === '' ? two!.kind === '' : two!.kind !== '', (one!.stats.includes('tok')) === (two!.stats.includes('tok'))]).toEqual([width, true, true, true])
    expect([width, one!.width <= width && two!.width <= width]).toEqual([width, true])
  }
  expect(planAgents([a, b], 120)[0]!.stats).toBe(' 1:40 · 0 tok')
})

test('a running step with no words of its own is named by its place', () => {
  const bars = reduce(reduce(reduce([], { kind: 'create', id: '1', title: '' }, T0), { kind: 'create', id: '2', title: 'Two' }, T0), { kind: 'update', id: '1', status: 'in_progress' }, T0)
  expect(planBar(viewOf(bars[0]!, T0 + 1000), { width: 120, hasFold: false }).status).toBe('❮ step 1 of 2 ❯')
})

test("a list's columns are as wide as their words while there's room", () => {
  const steps = [
    { title: 'Open the PR', stage: 'Ship it to the world eventually', state: 'pending' as const },
    { title: 'Write it', stage: 'Build', state: 'done' as const, ms: 30_000 },
  ]
  expect(planList(steps, 120)).toMatchObject({ titleCells: 11, stageCells: 31 })
  expect(planList(steps, 40).stageCells).toBeLessThan(31)
  for (let width = 28; width <= 120; width++) expect([width, planList(steps, width).width <= width]).toEqual([width, true])
})

// ── the recheck of 51b1b9b ──

// Four production targets as a session records them, through the band's own
// reading of them: the line that decides they may not leave is targetItems'.
const PRODUCTION = () =>
  targetItems({ isRead: true, segments: segments({ recorded: true, gcpProject: 'acme-billing-prod', awsProfile: 'acme-live-eu', dbHost: 'prod-db.acme.internal', miseOk: true }, 'acme-web-production', '/r') }, null, 0)

test('a production target read from a record never leaves the row: targetItems says so, at 28 and 40 columns', () => {
  const items = PRODUCTION()
  expect(items.map(item => [item.label, item.tone, item.canDrop])).toEqual([
    ['✕ GCP', 'unsafe', false],
    ['✕ Firebase', 'unsafe', false],
    ['✕ AWS', 'unsafe', false],
    ['✕ DB', 'unsafe', false],
  ])
  for (const width of [28, 40]) {
    for (const maxRows of [1, 2, 4, 8]) {
      const plan = planTargets(items, [], width, Math.min(2, maxRows), maxRows)
      const text = lineText(plan).join(' | ')
      expect([width, maxRows, plan.hidden, plan.lines.flat().some(p => p.kind === 'more')]).toEqual([width, maxRows, 0, false])
      expect([width, maxRows, ['-prod', 'production', 'live', 'prod-db'].every(part => text.includes(part))]).toEqual([width, maxRows, true])
    }
  }
  // The scene can tell: were they allowed to leave, three would hide behind a count.
  const loose = planTargets(items.map(item => ({ ...item, canDrop: true })), [], 28, 2, 2)
  expect(loose.hidden).toBeGreaterThan(0)
  // A safe target may leave, and what is unknown may not.
  const mixed = targetItems({ isRead: true, segments: segments({ recorded: true, gcpProject: 'kiosk-staging', dbHost: 'localhost', miseOk: true, gcpWhy: '' }, undefined, '/r') }, null, 0)
  expect(mixed.map(item => item.canDrop)).toEqual([true, true])
  expect(targetItems({ isRead: true, segments: segments(undefined, undefined, '/r') }, null, 0).map(item => item.canDrop)).toEqual([false])
})

test("two parts from other areas take a third line before a target leaves, and leave before one does", () => {
  const items = targetItems({ isRead: true, segments: segments({ recorded: true, gcpProject: 'kiosk-staging', gcpAccount: 'me@kiosk.io', dbHost: 'localhost', miseOk: true }, undefined, '/r') }, null, 0)
  const extras = [{ key: 'extra-0', width: 52, rank: 3.5 }, { key: 'extra-1', width: 14, rank: 3.5 }]
  const names = (plan: ReturnType<typeof planTargets>) => plan.lines.flat().flatMap(p => (p.kind === 'item' ? [p.item.label] : []))
  for (const width of [28, 36, 48]) {
    // Room for a third line: nothing leaves.
    const roomy = planTargets(items, extras, width, 2, 8)
    expect([width, names(roomy), roomy.hidden, roomy.lines.length]).toEqual([width, ['GCP', 'DB'], 0, 3])
    expect([width, lineText(roomy).every(line => cells(line.replace(/\[extra-\d\]/g, '')) <= width)]).toEqual([width, true])
    // Two lines and no more: the other areas' parts leave first, and are counted as such.
    const tight = planTargets(items, extras, width, 2, 2)
    expect([width, names(tight)]).toEqual([width, ['GCP', 'DB']])
    expect([width, tight.hiddenTargets, tight.hidden > 0]).toEqual([width, 0, true])
  }
  // Twelve and thirteen cells, with what the height left out in the row too.
  const counts = [item('hidden-agents', '', '+3 agents', { tone: 'note', rank: 6, canDrop: false, isName: false })]
  const small = [{ key: 'extra-0', width: 12, rank: 3.5 }, { key: 'extra-1', width: 13, rank: 3.5 }]
  for (const width of [28, 36]) expect([width, names(planTargets([...items, ...counts], small, width, 2, 8))]).toEqual([width, ['GCP', 'DB', '']])
})

test('targets that do leave are counted as targets, apart from the rest', () => {
  const many = ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta'].map((name, i) => item(`t${i}`, 'GCP', `${name}-staging-project`))
  const plan = planTargets(many, [{ key: 'extra-0', width: 14, rank: 3.5 }], 28, 2, 2)
  expect(plan.hiddenTargets).toBeGreaterThan(0)
  expect(plan.hidden).toBe(plan.hiddenTargets + 1)
  const text = lineText(plan).join(' | ')
  expect(text).toContain(`+${plan.hiddenTargets} target${plan.hiddenTargets === 1 ? '' : 's'}`)
  expect(text).toContain('+1 more')
  expect(lineText(plan).every(line => cells(line) <= 28)).toBe(true)
  expect([moreText(1, 'target'), moreText(3, 'target'), moreText(2, 'more'), moreText(2)]).toEqual(['+1 target', '+3 targets', '+2 more', '+2 more'])
})

test('unsafe targets go before the rows the band may take, and then take as few lines as cut names allow', () => {
  // Four targets at 40 columns need three lines whole and two cut: with one row allowed they take two.
  for (const maxRows of [1, 2]) {
    const plan = planTargets(PRODUCTION(), [], 40, Math.min(2, maxRows), maxRows)
    const text = lineText(plan)
    expect([maxRows, text.length, plan.hidden]).toEqual([maxRows, 2, 0])
    expect([maxRows, text.every(line => cells(line) <= 40)]).toEqual([maxRows, true])
    expect([maxRows, ['-prod', 'production', 'live', 'prod-db'].every(part => text.join(' | ').includes(part))]).toEqual([maxRows, true])
  }
  // Where a cut saves no line the names stay whole, and what the height left out is still said.
  const counts = [
    item('hidden-bars', '', '+1 bar', { tone: 'note', rank: 6, canDrop: false, isName: false }),
    item('hidden-agents', '', '+6 agents', { tone: 'note', rank: 6, canDrop: false, isName: false }),
  ]
  const three = PRODUCTION().filter(item => item.label !== '✕ Firebase')
  const plan = planTargets([...three, ...counts], [{ key: 'extra-0', width: 12, rank: 3.5 }, { key: 'extra-1', width: 13, rank: 3.5 }], 28, 1, 1)
  expect(lineText(plan)).toEqual(['✕ GCP acme-billing-prod', '✕ AWS acme-live-eu', '✕ DB prod-db.acme.internal', '+1 bar · +6 agents · +2 more'])
  // A name is cut only where its line needs the room: one count beside the last target cuts that target alone.
  const one = planTargets([...PRODUCTION(), counts[0]!], [], 28, 1, 1)
  expect(lineText(one)).toEqual(['✕ GCP acme-billing-prod', '✕ Firebase …e-web-production', '✕ AWS acme-live-eu', '✕ DB prod-db.acme.… · +1 bar'])
})
