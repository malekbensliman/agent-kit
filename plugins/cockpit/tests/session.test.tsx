import { expect, mock, test } from 'claude-code/testing'
import type { Engine, TestBody } from 'claude-code/testing'

import { cells } from '../hooks/band/cells'
import { SURFACES, sidebar, tab, turnedTo } from './kit'

type On = Parameters<TestBody>[1]
type Clock = ReturnType<typeof mock.clock>

// The other areas off: what the tab shows is its own.
const ALONE = { band: false, agents: false, filesTab: false, viewTab: false, agentsTab: false, handoffsTab: false, humanGate: false, secretRedactor: false, servicesTab: false, timelineTab: false, stackTab: false, cacheTab: false, opensAtStart: false }
const T0 = Date.parse('2026-12-28T15:00:00Z')
const TAB = 'cockpit-session'

type World = {
  usd: number
  /** What each check answers, by the command. */
  verdicts: Record<string, object>
  results: Record<string, object>
  consults: object[]
  filled: string[]
  submitted: string[]
  registered: string[]
  takes: boolean
  /** Nothing can be read of the usage. */
  isDown: boolean
}

function engine(on: On, over: Partial<World> = {}) {
  const w: World = { usd: 1, verdicts: {}, results: {}, consults: [], filled: [], submitted: [], registered: [], takes: true, isDown: false, ...over }
  const clock = mock.clock(on, { now: T0 })
  mock.env(on, { HOME: '/home/me' })
  on('session.start', () => ({ cwd: '/work/repo' }))
  on('session.end', () => ({ sessionId: 's1' }))
  on('session.usage', () => (w.isDown ? { deny: 'no answer' } : { value: { startedAt: T0, context: { tokens: 68_000, window: 200_000, percent: 34 }, rateLimits: [{ kind: 'seven_day', percentUsed: 61 }], cost: { usd: w.usd } } }) as never)
  on('command.register', ($, e) => (w.registered.push(e.name), { value: { command: e.name } }))
  on('ui.render', () => ({ type: 'Text', props: {}, children: ['engine'] }))
  on('ui.panes', () => ({ value: [sidebar()] }))
  turnedTo(on, 'session')
  on('turn.start', ($, e) => ({ turnId: e.turnId }))
  on('turn.complete', ($, e) => ({ text: e.answer }) as never)
  on('agent.spawn', () => ({ model: 'claude-opus-4-5-20251101', agentId: 'a1' }))
  on('prompt.submit', ($, e) => (w.submitted.push(e.text), { text: e.text }) as never)
  on('prompt.fill', ($, e) => (w.filled.push(e.text), { isFilled: w.takes, ...(w.takes ? {} : { refusal: 'dialog' }) }) as never)
  on('classic.UserPromptSubmit', () => ({}) as never)
  on('tool.check', ($, e) => (w.verdicts[String((e.input as { command?: string }).command)] ?? { decision: 'allow' }) as never)
  on('tool.call', ($, e) => (w.results[String((e as { command?: string }).command ?? e.tool)] ?? { result: {}, text: 'ok' }) as never)
  on('turn.step', async function* ($, e) {
    yield { kind: 'text', index: 0, text: 'Hi', ref: 1 } as never
    return { turnId: e.turnId, index: e.index, answer: 'Hi', toolUses: [], serverToolUses: w.consults, stopReason: 'end_turn', usage: null } as never
  })
  return { w, clock }
}

async function start($: Engine, clock: Clock) {
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work/repo' })
  await clock.settle()
}

async function step($: Engine, turnId = 't1', agentId?: string) {
  const chunks: unknown[] = []
  const s = $.turn.step({ turnId, index: 0, model: 'claude-opus-4-5-20251101', effort: 'high', messageCount: 1, ...(agentId ? { agentId } : {}) }) as unknown as AsyncGenerator<unknown, unknown>
  let r = await s.next()
  while (!r.done) {
    chunks.push(r.value)
    r = await s.next()
  }
  return { chunks, result: r.value as { serverToolUses: unknown } }
}

const begin = ($: Engine, turnId = 't1') => $.turn.start({ text: 'go', turnId })
const finish = ($: Engine, answer: string, turnId = 't1', reason = 'answer') => $.turn.complete({ answer, durationMs: 192_000, isAborted: reason === 'aborted', turnId, reason } as never)
// The engine checks a call as it is made, and nobody can be asked about one here.
const bash = ($: Engine, command: string, id: string) => $.tool.call({ tool: 'Bash', command, tool_use_id: id } as never)

type Mounted = { findAll: (query: { type: 'Text' }) => Promise<{ text: string }[]> }
const said = async (ui: Mounted) => (await ui.findAll({ type: 'Text' })).map(t => t.text).join('\n')

for (const surface of SURFACES) {
  test(`before anything has happened the tab says so, and guesses nothing (${surface})`, { options: ALONE }, async ($, on) => {
    engine(on, { isDown: true })
    const ui = await $.ui.mount({ ...tab(TAB, { columns: 70 }), surface })
    const text = await said(ui)
    for (const words of ['none waiting', 'model not heard yet', 'mode not heard yet', 'context not known yet', 'cost not known yet', 'no call checked yet', 'none in this session']) expect([words, text.includes(words)]).toEqual([words, true])
    await ui.unmount()
  })

  test(`the card, the checks, the advisor and the last turn, as the events told them (${surface})`, { options: ALONE }, async ($, on) => {
    const { w, clock } = engine(on, {
      verdicts: { 'git push': { decision: 'ask', reason: 'pushes to a remote' }, 'rm -r x': { decision: 'deny', rule: 'Bash(rm:*)' } },
      results: { 'rm -r x': { isError: true, result: '', text: 'Permission to use Bash with command rm -r x has been denied.' }, 'npm test': { isError: true, result: '', text: 'Exit code 1\n3 failed' } },
      consults: [{ id: 'srv_1', name: 'advisor', input: {}, startedAt: T0, endedAt: T0 + 12_000 }],
    })
    await start($, clock)
    await $.classic.UserPromptSubmit({ prompt: 'go', permission_mode: 'auto' } as never)
    await begin($)
    await clock.settle()
    const { chunks, result } = await step($)
    // What passes is what came.
    expect(chunks).toHaveLength(1)
    expect(result.serverToolUses).toEqual(w.consults)
    expect(await bash($, 'ls', 'c1')).toMatchObject({ text: 'ok' })
    await bash($, 'git push', 'c2')
    await bash($, 'rm -r x', 'c3')
    await bash($, 'npm test', 'c4')
    await $.tool.call({ tool: 'Edit', file_path: '/work/repo/a.ts', old_string: 'a', new_string: 'b', tool_use_id: 'c5' } as never)
    w.usd = 1.42
    await finish($, 'Done.')
    await clock.advance(400)
    await clock.settle()
    const ui = await $.ui.mount({ ...tab(TAB, { columns: 76 }), surface })
    const text = await said(ui)
    for (const words of [
      'opus 4.5 · high', 'auto mode', 'context 34% of 200k', '$1.42 so far', '7-day 61%',
      '3 allowed · 1 asked', '2 refused', '1 consult', '12s',
      'answered in 3:12', '1 request · 5 tool calls · 1 edit in 1 file · 1 consult · 1 error · 2 refused · $0.42 added',
      'asked, refused', 'pushes to a remote', 'rule Bash(rm:*)', 'Bash: npm test · Exit code 1',
    ]) expect([words, text.includes(words)]).toEqual([words, true])
    // One that was simply allowed waits behind the button.
    expect(text).not.toContain('Bash: ls')
    await ui.press({ key: 'toggle-checks' })
    expect(await said(ui)).toContain('Bash: ls')
    await ui.unmount()
  })

  test(`a question waits until it is ticked off, and says when the person has written since (${surface})`, { options: ALONE }, async ($, on) => {
    const { w, clock } = engine(on)
    await start($, clock)
    await begin($)
    await finish($, 'Built it.\n\nWant me to merge PR #3 by squash, as @.env says?')
    await clock.settle()
    const ui = await $.ui.mount({ ...tab(TAB, { columns: 70 }), surface })
    expect(await said(ui)).toContain('1 waiting')
    const row = (await ui.findAll({ type: 'Button' })).find(b => String(b.key).startsWith('answer-'))!
    await ui.press({ key: String(row.key) })
    expect(w.filled).toEqual(['About "Want me to merge PR #3 by squash, as .env says?": '])
    expect(await said(ui)).toContain('Named in the prompt')
    w.takes = false
    await ui.press({ key: String(row.key) })
    expect(await said(ui)).toContain('did not take it')
    // A command, or another session's words, answer nothing.
    await $.prompt.submit({ text: '/cockpit', command: { name: 'cockpit' }, origin: { kind: 'composer' }, wait: false } as never)
    await $.prompt.submit({ text: 'done', origin: { kind: 'task-notification' }, wait: false } as never)
    expect(await said(ui)).toContain('1 waiting')
    await $.prompt.submit({ text: 'something else first', origin: { kind: 'composer' }, wait: false } as never)
    await clock.settle()
    const later = await said(ui)
    expect(later).toContain('none since you last wrote')
    expect(later).toContain('you wrote since')
    // Nothing is sent but by the press.
    const before = w.submitted.length
    await ui.press({ key: 'ask-open' })
    await clock.settle()
    expect(w.submitted.length).toBe(before + 1)
    await ui.press({ key: String(row.key).replace('answer-', 'tick-') })
    expect(await said(ui)).toContain('none waiting')
    await ui.unmount()
  })
}

test('a dialog dismissed leaves its questions; a turn cut short leaves none', { options: ALONE }, async ($, on) => {
  const { clock } = engine(on, { results: { AskUserQuestion: { isError: true, result: '', text: "The user doesn't want to proceed with this tool use." } } })
  await start($, clock)
  await begin($)
  await $.tool.call({ tool: 'AskUserQuestion', questions: [{ question: 'Which region?', header: 'Region', options: [], multiSelect: false }], tool_use_id: 'q1' } as never)
  await finish($, 'Shall I go on?', 't1', 'aborted')
  await clock.advance(400)
  await clock.settle()
  const ui = await $.ui.mount({ ...tab(TAB, { columns: 70 }), surface: 'terminal' })
  const text = await said(ui)
  expect(text).toContain('Which region?')
  expect(text).toContain('asked in a dialog')
  expect(text).not.toContain('Shall I go on?')
  await ui.unmount()
})

test('credentials are covered in the checks, the log and the questions', { options: ALONE }, async ($, on) => {
  const key = 'ghp' + '_' + 'x'.repeat(36)
  const { clock } = engine(on, { verdicts: { [`curl -H "token ${key}" localhost`]: { decision: 'ask', reason: `sends ${key}` } } })
  await start($, clock)
  await $.prompt.submit({ text: `use ${key}`, origin: { kind: 'composer' }, wait: false } as never)
  await begin($)
  await bash($, `curl -H "token ${key}" localhost`, 'c1')
  await finish($, `Shall I store ${key} for you?`)
  await clock.advance(400)
  await clock.settle()
  const ui = await $.ui.mount({ ...tab(TAB, { columns: 100 }), surface: 'terminal' })
  const text = await said(ui)
  expect(text).toContain('curl')
  expect(text).toContain('Shall I store')
  expect(text).not.toContain('x'.repeat(8))
  await ui.unmount()
})

test('/clear starts the tab over, the mode kept', { options: ALONE }, async ($, on) => {
  const { clock } = engine(on)
  await start($, clock)
  await $.classic.UserPromptSubmit({ prompt: 'go', permission_mode: 'plan' } as never)
  await begin($)
  await bash($, 'ls', 'c1')
  await finish($, 'Go on?')
  await clock.advance(400)
  // Gathered, and not yet written as the conversation ends.
  await bash($, 'late', 'c2')
  await $.session.end({ reason: 'clear', sessionId: 's1' } as never)
  await clock.advance(400)
  await clock.settle()
  const ui = await $.ui.mount({ ...tab(TAB, { columns: 70 }), surface: 'terminal' })
  const text = await said(ui)
  for (const words of ['none waiting', 'plan mode', 'no call checked yet', 'none yet']) expect([words, text.includes(words)]).toEqual([words, true])
  await ui.unmount()
})

test("the gate's own ask is in the log, and a query with no call is not", { options: { ...ALONE, humanGate: true } }, async ($, on) => {
  const { clock } = engine(on)
  await start($, clock)
  await begin($)
  await $.tool.check({ tool: 'Bash', input: { command: 'git push origin main' }, tool_use_id: 'c1', approver: 'person' } as never)
  await $.tool.check({ tool: 'Bash', input: { command: 'cat asked-about.txt' } } as never)
  // The verdict goes on as it came.
  expect(await $.tool.check({ tool: 'Bash', input: { command: 'ls' }, tool_use_id: 'c2' } as never)).toEqual({ decision: 'allow' })
  await clock.advance(400)
  await clock.settle()
  const ui = await $.ui.mount({ ...tab(TAB, { columns: 90 }), surface: 'terminal' })
  await ui.press({ key: 'toggle-checks' })
  const text = await said(ui)
  expect(text).toContain('git push origin main')
  expect(text).toMatch(/pushes? |main/)
  expect(text).toMatch(/1 asked|1 refused/)
  expect(text).not.toContain('asked-about')
  await ui.unmount()
})

test('an advisor agent shows as advising while it runs, and as a consult once done', { options: ALONE }, async ($, on) => {
  const { clock } = engine(on)
  await start($, clock)
  await begin($)
  await $.agent.spawn({ prompt: 'go', description: 'review the plan', subagentType: 'advisor' } as never)
  await $.turn.start({ text: 'go', turnId: 's1', agentId: 'a1' })
  await clock.advance(400)
  const ui = await $.ui.mount({ ...tab(TAB, { columns: 70 }), surface: 'terminal' })
  expect(await said(ui)).toMatch(/advising/)
  expect(await said(ui)).toContain('1 working')
  await $.turn.complete({ answer: 'Good?', durationMs: 5, isAborted: false, turnId: 's1', agentId: 'a1', reason: 'answer' } as never)
  await clock.advance(400)
  const text = await said(ui)
  expect(text).toContain('1 consult')
  expect(text).not.toMatch(/advising/)
  // An agent's question is for Claude, not for the person.
  expect(text).toContain('none waiting')
  await ui.unmount()
})

test('no line is wider than the tab, at any width', { options: ALONE, timeoutMs: 60_000 }, async ($, on) => {
  const { clock } = engine(on, { verdicts: { ['x '.repeat(80)]: { decision: 'ask', reason: 'why '.repeat(40) } } })
  await start($, clock)
  await begin($)
  await step($)
  await bash($, 'x '.repeat(80), 'c1')
  await finish($, `${'漢字 and more words '.repeat(12)}?`)
  await clock.advance(400)
  await clock.settle()
  for (const surface of SURFACES)
    for (const columns of [24, 40, 55, 56, 72, 110]) {
      const ui = await $.ui.mount({ ...tab(TAB, { columns }), surface })
      // The question and the turn's sum wrap; every other text is cut to fit.
      const wide = (await ui.findAll({ type: 'Text' })).filter(t => !t.text.startsWith('漢字') && !t.text.includes(' request') && cells(t.text) > columns)
      expect([surface, columns, wide.map(t => t.text)]).toEqual([surface, columns, []])
      await ui.unmount()
    }
})

test('with the tab turned off, nothing of it registers', { options: { ...ALONE, sessionTab: false } }, async ($, on) => {
  const { w, clock } = engine(on)
  await start($, clock)
  expect(w.registered).not.toContain('cockpit-session')
})
