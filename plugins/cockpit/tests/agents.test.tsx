// The Agents tab mounted on the terminal and the desktop: what it draws from
// the events of agents' loops, each press, and the tab's own command.
import { expect, mock, test } from 'claude-code/testing'
import type { Engine, TestBody } from 'claude-code/testing'

import { SURFACES, sidebar, tab, turnedTo } from './kit'

type On = Parameters<TestBody>[1]
type Clock = ReturnType<typeof mock.clock>

const TAB = 'cockpit-agents'
// The other areas off, for a test that counts list reads, writes or sounds:
// once all are merged, another area's own read of the list would count too.
const ALONE = { band: false, filesTab: false, viewTab: false, humanGate: false, secretRedactor: false, servicesTab: false, timelineTab: false, sessionTab: false, stackTab: false, cacheTab: false }
// Made up as the test runs, so no file holds a credential's shape.
const TOKEN = 'ghp' + '_' + 'x'.repeat(36)

type World = {
  listed: object[]
  /** Why $.agent.list() fails, when it does. */
  listFails?: string
  /** $.agent.list() never answers. */
  isListStuck?: boolean
  /** Only the next read of $.agent.list() never answers. */
  isNextListStuck?: boolean
  /** A read answers what the list held when it was asked, once this opens. */
  listGate?: Promise<void>
  /** What a step's stream throws after its first chunk, when it does. */
  stepFails?: string
  /** A Bash call holds until this is called. */
  release?: () => void
  isHoldingBash?: boolean
  registered: string[]
  isShown: boolean
  listCalls: number
  views: { agentId?: string }[]
  viewDeny?: string
  opened: string[]
  closed: string[]
  recordWrites: number
  plays: string[]
  /** What the stand-ins beneath answered, to compare with what reached the caller. */
  steps: object[]
  toolResults: object[]
  completes: object[]
  reports: object[]
  appends: object[]
}

// Hooks that stand for the engine: a session at /work/repo, a pane the
// surface shows or hides, an agent list, and agents' loops that answer as a
// session's do.
function engine(on: On, world: Partial<World> = {}) {
  const w: World = { listed: [], registered: [], isShown: true, listCalls: 0, views: [], opened: [], closed: [], recordWrites: 0, plays: [], steps: [], toolResults: [], completes: [], reports: [], appends: [], ...world }
  const clock = mock.clock(on, { now: 1_000_000 })
  mock.env(on, { HOME: '/home/me' })
  on('session.start', () => ({ cwd: '/work/repo' }))
  on('session.end', () => ({ sessionId: 's1' }))
  on('session.id', () => ({ value: 's1' }))
  on('session.cwd', () => ({ value: '/work/repo' }))
  on('command.register', ($, e) => (w.registered.push(e.name), { value: { command: e.name } }))
  on('ui.render', () => ({ type: 'Text', props: {}, children: ['engine'] }))
  on('ui.panes', () => ({ value: [sidebar(w.isShown)] }))
  turnedTo(on, 'agents')
  on('ui.open', ($, e) => (w.opened.push(e.id), (w.isShown = true), { value: { isPlaced: true } }))
  on('ui.close', ($, e) => (w.closed.push(e.id), (w.isShown = false), { value: undefined as never }))
  on('ui.view', ($, e) => (w.views.push(e), w.viewDeny ? { deny: w.viewDeny } : { value: {} }))
  on('agent.list', () => {
    w.listCalls += 1
    if (w.isListStuck) return new Promise(() => undefined)
    if (w.isNextListStuck) {
      w.isNextListStuck = false
      return new Promise(() => undefined)
    }
    if (w.listFails) throw new Error(w.listFails)
    if (w.listGate) {
      const asked = JSON.parse(JSON.stringify(w.listed))
      return w.listGate.then(() => ({ value: asked as never }))
    }
    return { value: w.listed as never }
  })
  on('fs.read', () => ({ deny: 'ENOENT' }))
  on('audio.play', ($, e) => (w.plays.push(JSON.stringify(e.clip)), { value: undefined }))
  on('process.run', () => ({ value: { exitCode: 1, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
  on('state.set', { plugin: 'cockpit', key: 'agentsTabRecord' }, ($, e, next) => ((w.recordWrites += 1), next(e)))
  let made = 0
  on('agent.spawn', ($, e) => ({ model: e.model ?? 'claude-opus-4-5-20251101', agentId: e.resume?.agentId ?? `a${++made}` }))
  on('turn.start', ($, e) => ({ turnId: e.turnId }))
  // Each answers something a hook could get wrong in passing it on: more than
  // the tab reads, and nothing a hook would make up.
  on('turn.complete', ($, e) => {
    const done = { text: `${e.answer} (as kept)`, usage: { input_tokens: 1, cache_read_input_tokens: 2, cache_creation_input_tokens: 3, output_tokens: 4, model: 'claude-opus-4-5-20251101' } }
    w.completes.push(done)
    return done
  })
  on('agent.report', ($, e) => {
    const reported = { text: `${e.text} (delivered)` }
    w.reports.push(reported)
    return reported
  })
  // The engine keeps the row itself: what it answered is noted on the way up.
  on('session.append', async ($, e, next) => {
    const stored = await next(e)
    w.appends.push(stored)
    return stored
  })
  on('tool.call', ($, e) => {
    const answer = { result: { lines: 3, tool: e.tool }, text: 'three lines' }
    w.toolResults.push(answer)
    return e.tool === 'Bash' && w.isHoldingBash ? new Promise(done => (w.release = () => done(answer))) : answer
  })
  on('turn.step', async function* ($, e) {
    yield { kind: 'thinking', index: 0, text: 'Which file?', ref: 1 } as never
    yield { kind: 'text', index: 1, text: 'Looking ', ref: 2 } as never
    if (w.stepFails) throw new Error(w.stepFails)
    yield { kind: 'text', index: 1, text: 'closer.', ref: 3 } as never
    yield { kind: 'tool', index: 2, id: 'toolu_1', name: 'Read', ref: 4 } as never
    yield { kind: 'input', index: 2, json: '{"file_path":"/work/repo/a.ts"}', ref: 5 } as never
    yield { kind: 'stop', stopReason: 'tool_use', usage: null, ref: 6 } as never
    const result = {
      turnId: e.turnId,
      index: e.index,
      answer: 'Looking closer.',
      toolUses: [{ name: 'Read', input: { file_path: '/work/repo/a.ts' } }],
      serverToolUses: [{ id: 'srv_1', name: 'advisor', input: { q: 'x' }, startedAt: 1, endedAt: 2 }],
      stopReason: 'tool_use' as const,
      usage: { input_tokens: 400, cache_read_input_tokens: 9600, cache_creation_input_tokens: 0, output_tokens: 250, model: 'claude-opus-4-5-20251101' },
    }
    w.steps.push(result)
    return result
  })
  return { w, clock }
}

async function start($: Engine, clock: Clock) {
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work/repo' })
  await clock.settle()
}

async function drain(s: AsyncGenerator<unknown, unknown>) {
  const chunks: unknown[] = []
  let r = await s.next()
  while (!r.done) {
    chunks.push(r.value)
    r = await s.next()
  }
  return { chunks, result: r.value }
}

// What the stand-in step streams, every kind a hook may see but the engine's own.
const CHUNKS = [
  { kind: 'thinking', index: 0, text: 'Which file?', ref: 1 },
  { kind: 'text', index: 1, text: 'Looking ', ref: 2 },
  { kind: 'text', index: 1, text: 'closer.', ref: 3 },
  { kind: 'tool', index: 2, id: 'toolu_1', name: 'Read', ref: 4 },
  { kind: 'input', index: 2, json: '{"file_path":"/work/repo/a.ts"}', ref: 5 },
  { kind: 'stop', stopReason: 'tool_use', usage: null, ref: 6 },
]

const spawn = ($: Engine, name: string, description: string, extra: object = {}) =>
  $.agent.spawn({ prompt: 'go', name, description, subagentType: 'Explore', ...extra } as never)

// An agent that has made one request and runs a Bash command now.
async function busyAgent($: Engine, clock: Clock) {
  const { agentId = '' } = await spawn($, 'scout', 'map the API routes')
  await $.turn.start({ text: 'go', turnId: 't1', agentId })
  await drain($.turn.step({ turnId: 't1', index: 0, model: 'claude-opus-4-5-20251101', effort: 'high', messageCount: 2, agentId }) as never)
  await clock.advance(300)
  return agentId
}

test('with no agents yet the tab says so, on every surface', async ($, on) => {
  const { clock } = engine(on)
  await start($, clock)
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...tab(TAB), surface })
    expect(await ui.find({ type: 'Text', text: /^No subagents seen since \d\d:\d\d:\d\d\.$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /could not be read/ })).toBeUndefined()
    await ui.unmount()
  }
})

test('a card says who, its state, the tool it runs with its input masked, its tokens and its last words', async ($, on) => {
  const { w, clock } = engine(on, { isHoldingBash: true })
  await start($, clock)
  const id = await busyAgent($, clock)
  await clock.advance(2000)
  // The tool runs, and is under way while the card is drawn: 5s of its own,
  // in a run of 7s.
  const running = $.tool.call({ tool: 'Bash', command: `API_KEY=s3cret curl -H "token ${TOKEN}" localhost`, agentId: id })
  await clock.advance(5300)
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...tab(TAB, { columns: 100 }), surface })
    expect(await ui.find({ type: 'Text', text: /^scout$/ })).toMatchObject({ props: { bold: true } })
    expect(await ui.find({ type: 'Text', text: /^running$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^Explore$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^opus 4\.5$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^high$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^by main$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^Bash: API_KEY=… curl -H "token …" localhost$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^7s$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^5s$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /s3cret|ghp_/ })).toBeUndefined()
    // In and out apart, most of in from the cache, and what the figures cover.
    expect(await ui.find({ type: 'Text', text: /^10k$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^96% cached$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^250$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^1 request$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^Looking closer\.$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^1 running$/ })).toMatchObject({ props: { color: 'claude' } })
    await ui.unmount()
  }
  w.release?.()
  await running
})

test('a turn.step passes every chunk on, of every kind, and returns the whole result as it came', async ($, on) => {
  const { w, clock } = engine(on)
  await start($, clock)
  const { agentId } = await spawn($, 'scout', 'x')
  const { chunks, result } = await drain($.turn.step({ turnId: 't1', index: 0, model: 'opus', messageCount: 1, agentId }) as never)
  expect(chunks).toEqual(CHUNKS)
  // Its tool calls, the server's own and why it stopped, all of it: a copy
  // crosses to the caller, so it is compared whole.
  expect(result).toEqual(w.steps[0])
  // The main loop's steps are passed by untouched too.
  const main = await drain($.turn.step({ turnId: 'm1', index: 0, model: 'opus', messageCount: 1 }) as never)
  expect(main).toEqual({ chunks: CHUNKS, result: w.steps[1] })
})

test("what a subagent's tool, turn, report and kept row answer reaches the caller as it came", async ($, on) => {
  const { w, clock } = engine(on)
  await start($, clock)
  const { agentId = '' } = await spawn($, 'scout', 'x')
  await $.turn.start({ text: 'go', turnId: 't1', agentId })
  expect(await $.tool.call({ tool: 'Read', file_path: '/work/repo/a.ts', agentId })).toEqual(w.toolResults[0])
  expect(await $.turn.complete({ answer: 'Found it.', durationMs: 5, isAborted: false, turnId: 't1', agentId, reason: 'answer' } as never)).toEqual(w.completes[0])
  expect(await $.agent.report({ agentId, subagentType: 'Explore', provider: { plugin: 'engine', tier: 'core' }, status: 'completed', text: 'All routes mapped.' } as never)).toEqual(w.reports[0])
  const row = { message: { type: 'assistant', role: 'assistant', content: [{ type: 'text', text: 'Found it.' }] }, door: 'response', origin: { kind: 'model', model: 'claude-opus-4-5' }, uuid: 'u1', agentId }
  expect(await $.session.append(row as never)).toEqual(w.appends[0])
  await clock.advance(300)
  const ui = await $.ui.mount({ ...tab(TAB, { columns: 80 }), surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /^All routes mapped\.$/ })).toBeDefined()
  await ui.unmount()
})

test('an error from beneath a step goes on up, and the request is not left under way', async ($, on) => {
  const { clock } = engine(on, { stepFails: 'overloaded' })
  await start($, clock)
  const { agentId = '' } = await spawn($, 'scout', 'x')
  await $.turn.start({ text: 'go', turnId: 't1', agentId })
  const seen: unknown[] = []
  let caught = ''
  try {
    for await (const chunk of $.turn.step({ turnId: 't1', index: 0, model: 'opus', messageCount: 1, agentId }) as AsyncIterable<unknown>) seen.push(chunk)
  } catch (error) {
    caught = String(error)
  }
  expect(seen).toEqual(CHUNKS.slice(0, 2))
  expect(caught).not.toBe('')
  await clock.advance(300)
  const ui = await $.ui.mount({ ...tab(TAB, { columns: 80 }), surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /^thinking$/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /^between steps$/ })).toBeDefined()
  await ui.unmount()
})

test('a caller that leaves a step early ends the request there', async ($, on) => {
  const { clock } = engine(on)
  await start($, clock)
  const { agentId = '' } = await spawn($, 'scout', 'x')
  await $.turn.start({ text: 'go', turnId: 't1', agentId })
  const stream = $.turn.step({ turnId: 't1', index: 0, model: 'opus', messageCount: 1, agentId })
  expect((await stream.next()).value).toEqual(CHUNKS[0])
  await clock.advance(300)
  const ui = await $.ui.mount({ ...tab(TAB, { columns: 80 }), surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /^thinking$/ })).toBeDefined()
  await stream.return(undefined as never)
  await clock.advance(300)
  expect(await ui.find({ type: 'Text', text: /^thinking$/ })).toBeUndefined()
  await ui.unmount()
})

test('done, failed and stopped read differently, and a finished card folds by itself', { options: { agentsTabFoldSeconds: 10 } }, async ($, on) => {
  const { clock } = engine(on)
  await start($, clock)
  for (const [name, reason] of [['ok', 'answer'], ['bad', 'error'], ['halt', 'aborted']] as const) {
    const { agentId } = await spawn($, name, `task ${name}`)
    await $.turn.start({ text: 'go', turnId: `t-${name}`, agentId })
    await $.turn.complete({ answer: `the ${name} report opening`, durationMs: 5, isAborted: reason === 'aborted', turnId: `t-${name}`, agentId, reason } as never)
  }
  await clock.advance(300)
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...tab(TAB, { columns: 80 }), surface })
    expect(await ui.find({ type: 'Text', text: /^done$/ })).toMatchObject({ props: { color: 'success' } })
    expect(await ui.find({ type: 'Text', text: /^failed$/ })).toMatchObject({ props: { color: 'error' } })
    expect(await ui.find({ type: 'Text', text: /^on an API error$/ })).toMatchObject({ props: { color: 'error' } })
    expect(await ui.find({ type: 'Text', text: /^stopped$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^the ok report opening$/ })).toBeDefined()
    expect(await ui.find({ type: 'Button', key: 'fold-a1' })).toMatchObject({ text: expect.stringContaining('▾') })
    await ui.unmount()
  }
  await clock.advance(10_000)
  const ui = await $.ui.mount({ ...tab(TAB, { columns: 80 }), surface: 'terminal' })
  expect(await ui.find({ type: 'Button', key: 'fold-a1' })).toMatchObject({ text: expect.stringContaining('▸') })
  expect(await ui.find({ type: 'Text', text: /^the ok report opening$/ })).toBeUndefined()
  await ui.unmount()
})

test('a press folds a card and another opens it; fold all and open all hold over the wait', { options: { agentsTabFoldSeconds: 0 } }, async ($, on) => {
  const { clock } = engine(on)
  await start($, clock)
  const id = await busyAgent($, clock)
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...tab(TAB, { columns: 80 }), surface })
    expect(await ui.find({ type: 'Text', text: /^Looking closer\.$/ })).toBeDefined()
    await ui.press({ key: `fold-${id}` })
    expect(await ui.find({ type: 'Text', text: /^Looking closer\.$/ })).toBeUndefined()
    expect(await ui.find({ type: 'Button', key: `fold-${id}` })).toMatchObject({ text: expect.stringMatching(/^▸ ◐ scout/) })
    await ui.press({ key: `fold-${id}` })
    expect(await ui.find({ type: 'Text', text: /^Looking closer\.$/ })).toBeDefined()
    await ui.press({ key: 'agents-fold-all' })
    expect(await ui.find({ type: 'Text', text: /^Looking closer\.$/ })).toBeUndefined()
    await ui.press({ key: 'agents-open-all' })
    expect(await ui.find({ type: 'Text', text: /^Looking closer\.$/ })).toBeDefined()
    expect(await ui.find({ type: 'Button', key: 'agents-fold-all' })).toMatchObject({ props: { hotkey: 'f' } })
    expect(await ui.find({ type: 'Button', key: 'agents-open-all' })).toMatchObject({ props: { hotkey: 'o' } })
    await ui.unmount()
  }
  // Open by choice, a finished card stays open past its wait.
  await $.agent.report({ agentId: id, subagentType: 'Explore', provider: { plugin: 'engine', tier: 'core' }, status: 'completed', text: 'All routes mapped.' } as never)
  await clock.advance(60_300)
  const ui = await $.ui.mount({ ...tab(TAB, { columns: 80 }), surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /^All routes mapped\.$/ })).toBeDefined()
  await ui.unmount()
})

test('running only hides the finished ones and says how many', async ($, on) => {
  const { clock } = engine(on)
  await start($, clock)
  const { agentId } = await spawn($, 'done-one', 'x')
  await $.agent.report({ agentId, subagentType: 'Explore', provider: { plugin: 'engine', tier: 'core' }, status: 'completed', text: 'ok' } as never)
  await clock.advance(300)
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...tab(TAB, { columns: 60 }), surface })
    expect(await ui.find({ type: 'Button', key: 'agents-running' })).toMatchObject({ props: { hotkey: 'r', label: 'running only' } })
    await ui.press({ key: 'agents-running' })
    expect(await ui.find({ type: 'Text', text: /^None running now\.$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^1 agent not running is hidden: r shows it\.$/ })).toBeDefined()
    expect(await ui.find({ type: 'Button', key: `fold-${agentId}` })).toBeUndefined()
    await ui.press({ key: 'agents-running' })
    expect(await ui.find({ type: 'Button', key: `fold-${agentId}` })).toBeDefined()
    await ui.unmount()
  }
})

test('the timeline draws a lane per agent, nested under its parent, on one axis that ends at now', async ($, on) => {
  const { clock } = engine(on)
  await start($, clock)
  const parent = await busyAgent($, clock)
  const { agentId: child } = await spawn($, 'helper', 'x', { parentAgentId: parent })
  await $.turn.start({ text: 'go', turnId: 't2', agentId: child })
  await clock.advance(20_300)
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...tab(TAB, { columns: 60 }), surface })
    await ui.press({ key: 'agents-view' })
    expect(await ui.find({ type: 'Button', key: 'agents-view' })).toMatchObject({ props: { hotkey: 't', label: 'cards' } })
    expect(await ui.find({ type: 'Text', text: /now$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^└ $/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^helper +$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^ tool$/ })).toBeDefined()
    await ui.press({ key: 'agents-view' })
    await ui.unmount()
  }
})

test("a card's transcript opens in the main view from a press; a refusal is said on the card", async ($, on) => {
  const { w, clock } = engine(on)
  await start($, clock)
  const id = await busyAgent($, clock)
  const ui = await $.ui.mount({ ...tab(TAB, { columns: 80 }), surface: 'terminal' })
  await ui.press({ key: `view-${id}` })
  expect(w.views).toEqual([{ agentId: id }])
  w.viewDeny = 'the tasks list shows none for it'
  await ui.press({ key: `view-${id}` })
  expect(await ui.find({ type: 'Text', text: /^not shown: the tasks list shows none for it$/ })).toMatchObject({ props: { color: 'error' } })
  await ui.unmount()
  // In view, the card offers the way back.
  const inView = await $.ui.mount({ ...tab(TAB, { columns: 80 }), props: { ...tab(TAB, { columns: 80 }).props, view: { agentId: id } }, surface: 'terminal' })
  expect(await inView.find({ type: 'Text', text: /^in view$/ })).toBeDefined()
  await inView.press({ key: `back-${id}` })
  expect(w.views.at(-1)).toEqual({})
  await inView.unmount()
})

test('the command opens the sidebar at the tab, and hides it when the tab is the one shown', async ($, on) => {
  const { w, clock } = engine(on, { isShown: false })
  await start($, clock)
  const opened = await $.command.run({ command: 'cockpit-agents', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 120 } })
  expect(opened).toMatchObject({ text: 'Agents tab open' })
  expect(w.opened).toEqual(['cockpit'])
  const closed = await $.command.run({ command: 'cockpit-agents', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 120 } })
  expect(closed).toMatchObject({ text: 'sidebar hidden; /cockpit shows it again' })
  expect(w.closed).toEqual(['cockpit'])
})

test('the list is read only while the tab is shown; hidden, the tab keeps its record and reads nothing', { options: ALONE }, async ($, on) => {
  const { w, clock } = engine(on)
  await start($, clock)
  const id = await busyAgent($, clock)
  const ui = await $.ui.mount({ ...tab(TAB), surface: 'terminal' })
  // Drawn, it reads at once, and from there each second.
  await clock.settle()
  const before = w.listCalls
  await clock.advance(3000)
  expect(w.listCalls - before).toBe(3)
  w.isShown = false
  await clock.advance(1000)
  const hidden = w.listCalls
  await clock.advance(10_000)
  expect(w.listCalls).toBe(hidden)
  // Its record goes on all the same.
  await $.tool.call({ tool: 'Read', file_path: '/work/repo/expiry.ts', agentId: id })
  await clock.advance(300)
  expect(w.listCalls).toBe(hidden)
  await ui.unmount()
})

test('many events at once are written a few times a second, not once each', { options: ALONE }, async ($, on) => {
  const { w, clock } = engine(on)
  await start($, clock)
  const id = await busyAgent($, clock)
  const before = w.recordWrites
  for (let i = 0; i < 60; i++) await $.tool.call({ tool: 'Read', file_path: `/work/repo/f${i}.ts`, agentId: id })
  await clock.advance(300)
  expect(w.recordWrites - before).toBeLessThanOrEqual(2)
  const ui = await $.ui.mount({ ...tab(TAB, { columns: 80 }), surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /^between steps$/ })).toBeDefined()
  await ui.unmount()
})

test('an agent that began before the cockpit saw it says so, and takes /cost’s count for its figures', async ($, on) => {
  const listed = [
    {
      id: 'old',
      description: 'index the docs folder',
      type: 'general-purpose',
      status: 'running',
      kind: 'local_agent',
      taskStatus: 'running',
      label: 'Indexed 40 of 112 files',
      startTime: 1_000_000 - 180_000,
      cwd: '/work/repo',
      model: 'claude-haiku-4-5',
      tokenCount: 1000,
      tokenSamples: [],
      hasRow: true,
      usage: [{ input_tokens: 5000, cache_read_input_tokens: 400_000, cache_creation_input_tokens: 20_000, output_tokens: 9000, model: 'claude-haiku-4-5' }],
    },
  ]
  const { clock } = engine(on, { listed })
  await start($, clock)
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...tab(TAB, { columns: 100 }), surface })
    expect(await ui.find({ type: 'Text', text: /^index the docs folder$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^3:00$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^nothing seen yet$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^425k$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^all its requests, as \/cost counts them; seen from \d\d:\d\d$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^Indexed 40 of 112 files$/ })).toBeDefined()
    await ui.unmount()
  }
})

test('before the list has answered the tab says it is reading it, not that there are none', async ($, on) => {
  const { clock } = engine(on, { isListStuck: true })
  await start($, clock)
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...tab(TAB), surface })
    expect(await ui.find({ type: 'Text', text: /^Reading the agent list…$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^No subagents yet/ })).toBeUndefined()
    await ui.unmount()
  }
})

test('a run that fails chimes when sounds are on; one that finishes well does not', { options: { ...ALONE, sounds: true } }, async ($, on) => {
  const { w, clock } = engine(on)
  await start($, clock)
  const { agentId: good } = await spawn($, 'good', 'x')
  const { agentId: bad } = await spawn($, 'bad', 'y')
  await $.agent.report({ agentId: good, subagentType: 'Explore', provider: { plugin: 'engine', tier: 'core' }, status: 'completed', text: 'ok' } as never)
  expect(w.plays).toEqual([])
  await $.agent.report({ agentId: bad, subagentType: 'Explore', provider: { plugin: 'engine', tier: 'core' }, status: 'failed', text: 'broke' } as never)
  expect(w.plays).toHaveLength(1)
  expect(w.plays[0]).toMatch(/error\.wav/)
})

test("an agent's response as it is kept gives its last words when no step said them", async ($, on) => {
  const { clock } = engine(on)
  await start($, clock)
  const { agentId } = await spawn($, 'scout', 'x')
  await $.session.append({
    message: { type: 'assistant', role: 'assistant', content: [{ type: 'text', text: `Found the routes in api/; the key ${TOKEN} was in .env.example` }] },
    door: 'response',
    origin: { kind: 'model', model: 'claude-opus-4-5' },
    uuid: 'u1',
    agentId,
  } as never)
  await clock.advance(300)
  const ui = await $.ui.mount({ ...tab(TAB, { columns: 100 }), surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /^Found the routes in api\/; the key … was in \.env\.example$/ })).toBeDefined()
  await ui.unmount()
})

test('with the keyboard the tab says what the keys do; as a widget it is a glance with no keys', async ($, on) => {
  const { clock } = engine(on)
  await start($, clock)
  await busyAgent($, clock)
  const focused = await $.ui.mount({ ...tab(TAB, { columns: 60, isFocused: true }), surface: 'terminal' })
  expect(await focused.find({ type: 'Text', text: /^Tab moves; Enter folds a card or opens its transcript$/ })).toBeDefined()
  await focused.unmount()
  const base = tab(TAB, { columns: 40 })
  const widget = await $.ui.mount({ ...base, props: { ...base.props, placement: 'widget' }, surface: 'desktop' })
  expect(await widget.find({ type: 'Text', text: /^1 running$/ })).toBeDefined()
  expect(await widget.find({ type: 'Text', text: /^scout$/ })).toBeDefined()
  expect(await widget.find({ type: 'Button' })).toBeUndefined()
  await widget.unmount()
})

test('two agents with one name are told apart', async ($, on) => {
  const { clock } = engine(on)
  await start($, clock)
  await spawn($, 'scout', 'routes')
  await spawn($, 'scout', 'tables')
  await clock.advance(300)
  const ui = await $.ui.mount({ ...tab(TAB, { columns: 60 }), surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /^scout #1$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^scout #2$/ })).toBeDefined()
  await ui.unmount()
})

test('a failing agent list is said in the header, not drawn as no agents', async ($, on) => {
  const { clock } = engine(on, { listFails: 'the session is not bound yet' })
  await start($, clock)
  const ui = await $.ui.mount({ ...tab(TAB, { columns: 80 }), surface: 'terminal' })
  await clock.advance(1000)
  expect(await ui.find({ type: 'Text', text: /^agent list: $/ })).toMatchObject({ props: { color: 'error' } })
  await ui.unmount()
})

test('with the tab off, nothing registers and the pane is the engine’s', { options: { agentsTab: false } }, async ($, on) => {
  const { w, clock } = engine(on)
  await start($, clock)
  expect(w.registered).not.toContain('subagents')
  const ui = await $.ui.mount({ ...tab(TAB), surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /^engine$/ })).toBeDefined()
  await ui.unmount()
})

// ── what a hunt for faults found ──

const OLD = { id: 'old', description: 'index the docs folder', type: 'general-purpose', kind: 'local_agent', taskStatus: 'running', label: '', startTime: 1_000_000 - 60_000, cwd: '/work/repo', tokenCount: 0, tokenSamples: [], hasRow: true }

// An open tab with nothing moving: after the first reads, no read and no write
// for a minute, whatever the list says, or fails to.
async function isStill($: Engine, on: On, world: Partial<World>) {
  const { w, clock } = engine(on, world)
  await start($, clock)
  const ui = await $.ui.mount({ ...tab(TAB), surface: 'terminal' })
  // Past the wait a finished card has before it folds, when time still moves for it.
  await clock.advance(40_000)
  const [reads, writes] = [w.listCalls, w.recordWrites]
  await clock.advance(60_000)
  await ui.unmount()
  return { reads: w.listCalls - reads, writes: w.recordWrites - writes }
}

test('an open tab with no agent stops reading the list once nothing moves', { options: ALONE }, async ($, on) => {
  expect(await isStill($, on, {})).toEqual({ reads: 0, writes: 0 })
})

test('an open tab whose one agent finished reads and writes nothing once its card has folded', { options: ALONE }, async ($, on) => {
  expect(await isStill($, on, { listed: [{ ...OLD, status: 'completed', taskStatus: 'completed' }] })).toEqual({ reads: 0, writes: 0 })
})

test('a failing list that fails the same way again writes nothing more', { options: ALONE }, async ($, on) => {
  expect(await isStill($, on, { listFails: 'the session is not bound yet' })).toEqual({ reads: 0, writes: 0 })
})

test('a resumed agent runs, though a list read asked before the resume answers that it is done', async ($, on) => {
  const { w, clock } = engine(on, { isHoldingBash: true })
  await start($, clock)
  const { agentId = '' } = await spawn($, 'scout', 'x')
  await $.turn.start({ text: 'go', turnId: 't1', agentId })
  await drain($.turn.step({ turnId: 't1', index: 0, model: 'opus', messageCount: 1, agentId }) as never)
  await $.turn.complete({ answer: 'Done.', durationMs: 5, isAborted: false, turnId: 't1', agentId, reason: 'answer' } as never)
  w.listed = [{ ...OLD, id: agentId, status: 'completed', taskStatus: 'completed', startTime: 1_000_000 }]
  const ui = await $.ui.mount({ ...tab(TAB, { columns: 60 }), surface: 'terminal' })
  await clock.advance(1300)
  // A read is asked, and held while the agent is resumed.
  let open = () => {}
  w.listGate = new Promise(done => (open = done))
  await clock.advance(1000)
  await spawn($, 'scout', 'x', { resume: { agentId } })
  await $.turn.start({ text: 'again', turnId: 't2', agentId })
  w.listed = [{ ...OLD, id: agentId, status: 'running', startTime: 1_000_000 }]
  open()
  w.listGate = undefined
  await clock.advance(300)
  const running = $.tool.call({ tool: 'Bash', command: 'npm test', agentId })
  await clock.advance(4000)
  expect(await ui.find({ type: 'Text', text: /^1 running$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^running$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^done$/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /^Bash: npm test$/ })).toBeDefined()
  await ui.unmount()
  w.release?.()
  await running
})

test('a list read that never answers is given up on, and a later read shows what the list holds', { options: ALONE }, async ($, on) => {
  const { w, clock } = engine(on, { listed: [{ ...OLD, status: 'running' }], isNextListStuck: true })
  await start($, clock)
  const ui = await $.ui.mount({ ...tab(TAB, { columns: 80 }), surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /^Reading the agent list…$/ })).toBeDefined()
  await clock.advance(7000)
  expect(w.listCalls).toBeGreaterThan(1)
  expect(await ui.find({ type: 'Text', text: /^index the docs folder$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^agent list: $/ })).toBeUndefined()
  await ui.unmount()
})

test('with the list failing and no agent seen, the tab says the list could not be read, not that there are none', async ($, on) => {
  const { clock } = engine(on, { listFails: 'the session is not bound yet' })
  await start($, clock)
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...tab(TAB, { columns: 40 }), surface })
    await clock.advance(1000)
    expect(await ui.find({ type: 'Text', text: /^No subagents seen since \d\d:\d\d:\d\d\.$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /could not be read/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^Each agent Claude starts/ })).toBeUndefined()
    // The reason is wrapped, not cut: all of it reads at 40 columns.
    expect(await ui.find({ type: 'Text', text: /^agent list: $/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /agent\.list$/ })).toBeDefined()
    await ui.unmount()
  }
})

test('as a widget the tab says it is reading the list, or that it failed, and never draws that as none', async ($, on) => {
  const { w, clock } = engine(on, { isListStuck: true })
  await start($, clock)
  const base = tab(TAB, { columns: 40, rows: 6 })
  const widget = () => $.ui.mount({ ...base, props: { ...base.props, placement: 'widget' }, surface: 'desktop' })
  let ui = await widget()
  expect(await ui.find({ type: 'Text', text: /^Reading the agent list…$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^0 running/ })).toBeUndefined()
  await ui.unmount()
  w.isListStuck = false
  w.listFails = 'the session is not bound yet'
  await clock.advance(6000)
  ui = await widget()
  expect(await ui.find({ type: 'Text', text: /^agent list: $/ })).toMatchObject({ props: { color: 'error' } })
  expect(await ui.find({ type: 'Text', text: /could not be read/ })).toBeDefined()
  await ui.unmount()
  const { agentId = '' } = await spawn($, 'scout', 'x')
  await $.turn.start({ text: 'go', turnId: 't1', agentId })
  await clock.advance(1000)
  ui = await widget()
  expect(await ui.find({ type: 'Text', text: /^agent list: $/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^scout$/ })).toBeDefined()
  await ui.unmount()
})

test('what the keys do is said whole at every width, in fewer words where it is narrow', async ($, on) => {
  const { clock } = engine(on)
  await start($, clock)
  await busyAgent($, clock)
  for (const [columns, hint] of [[28, /^Tab moves · Enter presses$/], [48, /^Tab moves; Enter folds or opens$/], [60, /^Tab moves; Enter folds a card or opens its transcript$/]] as const) {
    const ui = await $.ui.mount({ ...tab(TAB, { columns, isFocused: true }), surface: 'terminal' })
    expect(await ui.find({ type: 'Text', text: hint })).toBeDefined()
    await ui.unmount()
  }
})

test("an agent's name, task and progress are covered for credentials, and who started it is said", async ($, on) => {
  const listed = [{ ...OLD, id: 'p1', name: `helper ${TOKEN}`, description: 'by a plugin', status: 'running', label: `Read ${TOKEN} from the env`, spawnedBy: 'docs-helper' }]
  const { clock } = engine(on, { listed })
  await start($, clock)
  const { agentId = '' } = await spawn($, `scout ${TOKEN}`, `map the routes with ${TOKEN}`)
  await $.turn.start({ text: 'go', turnId: 't1', agentId })
  await clock.advance(1300)
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...tab(TAB, { columns: 100 }), surface })
    expect(await ui.find({ type: 'Text', text: /ghp_/ })).toBeUndefined()
    expect(await ui.find({ type: 'Text', text: /^scout …$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^map the routes with …$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^Read … from the env$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^by plugin docs-helper$/ })).toBeDefined()
    await ui.unmount()
  }
})

test("a refusal to show an agent's transcript is said whole, on as many lines as it takes", async ($, on) => {
  const { w, clock } = engine(on)
  await start($, clock)
  const id = await busyAgent($, clock)
  w.viewDeny = 'the tasks list shows the person no row for it, so the view cannot move'
  const ui = await $.ui.mount({ ...tab(TAB, { columns: 40 }), surface: 'terminal' })
  await ui.press({ key: `view-${id}` })
  expect(await ui.find({ type: 'Text', text: /^not shown: the tasks/ })).toMatchObject({ props: { color: 'error' } })
  expect(await ui.find({ type: 'Text', text: /cannot move$/ })).toBeDefined()
  await ui.unmount()
})

for (const reason of ['clear', 'resume'] as const) {
  test(`/${reason} starts the tab over: the ended conversation's agents, figures and a list read asked in it go`, async ($, on) => {
    const { w, clock } = engine(on)
    await start($, clock)
    const { agentId = '' } = await spawn($, 'scout', 'map the API routes')
    await $.turn.start({ text: 'go', turnId: 't1', agentId })
    await drain($.turn.step({ turnId: 't1', index: 0, model: 'opus', messageCount: 1, agentId }) as never)
    await $.turn.complete({ answer: 'Done.', durationMs: 5, isAborted: false, turnId: 't1', agentId, reason: 'answer' } as never)
    const ui = await $.ui.mount({ ...tab(TAB, { columns: 60 }), surface: 'terminal' })
    await clock.advance(1300)
    expect(await ui.find({ type: 'Text', text: /^1 done$/ })).toBeDefined()
    await ui.press({ key: `fold-${agentId}` })
    // A read is asked while it is still listed, and answers after the conversation ended.
    w.listed = [{ ...OLD, id: agentId, status: 'completed', taskStatus: 'completed', startTime: 1_000_000 }]
    let open = () => {}
    w.listGate = new Promise(done => (open = done))
    await clock.advance(1000)
    // The next conversation's list is its own, and empty: the tab asks for it as the old one ends.
    w.listed = []
    await $.session.end({ reason, sessionId: 's1', resume: {} } as never)
    open()
    w.listGate = undefined
    await clock.advance(2300)
    expect(await ui.find({ type: 'Text', text: /^scout$/ })).toBeUndefined()
    expect(await ui.find({ type: 'Text', text: /^1 done$/ })).toBeUndefined()
    expect(await ui.find({ type: 'Text', text: /^No subagents seen since \d\d:\d\d:\d\d\.$/ })).toBeDefined()
    // The next conversation's agents are its own, with nothing kept of the last.
    const { agentId: next = '' } = await spawn($, 'helper', 'x')
    await $.turn.start({ text: 'go', turnId: 't2', agentId: next })
    await clock.advance(1300)
    expect(await ui.find({ type: 'Text', text: /^helper$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^1 running$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^0 done$/ })).toBeDefined()
    await ui.unmount()
  })
}

for (const reason of ['clear', 'resume'] as const) {
  test(`a list read still unanswered at /${reason} holds back no read of the new conversation`, { options: ALONE }, async ($, on) => {
    const { w, clock } = engine(on)
    await start($, clock)
    await busyAgent($, clock)
    const ui = await $.ui.mount({ ...tab(TAB, { columns: 60 }), surface: 'terminal' })
    await clock.advance(1300)
    // The list turns slow: a read is asked and waits.
    let open = () => {}
    w.listGate = new Promise(done => (open = done))
    await clock.advance(1000)
    const asked = w.listCalls
    // The next conversation's list answers, and holds an agent that raises no event.
    w.listGate = undefined
    w.listed = [{ ...OLD, id: 'bg', name: 'bg', status: 'running' }]
    await $.session.end({ reason, sessionId: 's1', resume: {} } as never)
    await clock.advance(1500)
    expect(w.listCalls).toBeGreaterThan(asked)
    expect(await ui.find({ type: 'Text', text: /^bg$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^Reading the agent list…$/ })).toBeUndefined()
    // The old read answers at last: it changes nothing, and the tab goes on reading.
    open()
    await clock.advance(10_000)
    expect(await ui.find({ type: 'Text', text: /^scout$/ })).toBeUndefined()
    expect(await ui.find({ type: 'Text', text: /^bg$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^1 running$/ })).toBeDefined()
    await ui.unmount()
  })

  test(`a list that stays slow across /${reason} is read for the new conversation all the same, once`, { options: ALONE }, async ($, on) => {
    const { w, clock } = engine(on)
    await start($, clock)
    await busyAgent($, clock)
    let ui = await $.ui.mount({ ...tab(TAB, { columns: 60 }), surface: 'terminal' })
    await clock.advance(1300)
    // A read of the ending conversation never answers; the next one's waits.
    w.isNextListStuck = true
    await clock.advance(4000)
    expect(w.isNextListStuck).toBe(false)
    const asked = w.listCalls
    let open = () => {}
    w.listGate = new Promise(done => (open = done))
    w.listed = [{ ...OLD, id: 'bg', name: 'bg', status: 'running' }]
    await $.session.end({ reason, sessionId: 's1', resume: {} } as never)
    // Past the time the old read is given up at: that frees no second read beside the new one.
    await clock.advance(2500)
    expect(await ui.find({ type: 'Text', text: /^Reading the agent list…$/ })).toBeDefined()
    // Drawn anew, as on a reopening: that asks for a read, and one is under way.
    await ui.unmount()
    ui = await $.ui.mount({ ...tab(TAB, { columns: 60 }), surface: 'terminal' })
    await clock.settle()
    expect(w.listCalls).toBe(asked + 1)
    open()
    w.listGate = undefined
    await clock.advance(2300)
    expect(await ui.find({ type: 'Text', text: /^scout$/ })).toBeUndefined()
    expect(await ui.find({ type: 'Text', text: /^bg$/ })).toBeDefined()
    await ui.unmount()
  })

  test(`/${reason} counts "seen since" from the new conversation's start`, async ($, on) => {
    const { clock } = engine(on)
    await start($, clock)
    const ui = await $.ui.mount({ ...tab(TAB, { columns: 60 }), surface: 'terminal' })
    await clock.advance(1300)
    const since = /^No subagents seen since \d\d:\d\d:\d\d\.$/
    const first = (await ui.find({ type: 'Text', text: since }))?.text
    expect(first).toBeDefined()
    await clock.advance(90_000)
    // Time alone moves nothing: it is still the session's start.
    expect((await ui.find({ type: 'Text', text: since }))?.text).toBe(first)
    await $.session.end({ reason, sessionId: 's1', resume: {} } as never)
    await clock.advance(1300)
    const second = (await ui.find({ type: 'Text', text: since }))?.text
    expect(second).toBeDefined()
    expect(second).not.toBe(first)
    await ui.unmount()
  })

  test(`/${reason} drops what the person chose of the cards: an agent the list brings back under an old id is open`, async ($, on) => {
    const { w, clock } = engine(on)
    await start($, clock)
    const id = await busyAgent($, clock)
    const ui = await $.ui.mount({ ...tab(TAB, { columns: 60 }), surface: 'terminal' })
    await clock.advance(1300)
    await ui.press({ key: `fold-${id}` })
    await clock.settle()
    expect(await ui.find({ type: 'Button', key: `fold-${id}` })).toMatchObject({ text: expect.stringContaining('▸') })
    w.listed = [{ ...OLD, id, name: 'scout', status: 'running' }]
    await $.session.end({ reason, sessionId: 's1', resume: {} } as never)
    await clock.advance(2300)
    expect(await ui.find({ type: 'Button', key: `fold-${id}` })).toMatchObject({ text: expect.stringContaining('▾') })
    await ui.unmount()
  })

  test(`at /${reason} a shown tab reads the list at once, and shows an agent no event named`, { options: ALONE }, async ($, on) => {
    const { w, clock } = engine(on)
    await start($, clock)
    await busyAgent($, clock)
    const ui = await $.ui.mount({ ...tab(TAB, { columns: 60 }), surface: 'terminal' })
    await clock.advance(1300)
    const asked = w.listCalls
    w.listed = [{ ...OLD, id: 'bg', name: 'bg', status: 'running' }]
    await $.session.end({ reason, sessionId: 's1', resume: {} } as never)
    // No second has passed, and no event was raised.
    await clock.settle()
    expect(w.listCalls).toBe(asked + 1)
    expect(await ui.find({ type: 'Text', text: /^bg$/ })).toBeDefined()
    await ui.unmount()
  })

  test(`at /${reason} a hidden tab reads nothing`, { options: ALONE }, async ($, on) => {
    const { w, clock } = engine(on, { isShown: false })
    await start($, clock)
    await busyAgent($, clock)
    await clock.advance(1300)
    const asked = w.listCalls
    await $.session.end({ reason, sessionId: 's1', resume: {} } as never)
    await clock.advance(5000)
    expect(w.listCalls).toBe(asked)
  })
}

for (const reason of ['clear', 'resume'] as const) {
  test(`events gathered just before /${reason} and not yet written are dropped: their agent has no card in the new conversation`, async ($, on) => {
    const { clock } = engine(on)
    await start($, clock)
    const ui = await $.ui.mount({ ...tab(TAB, { columns: 60 }), surface: 'terminal' })
    await clock.advance(1300)
    // Spawned and begun, and the conversation ends before the quarter second its events wait for a write.
    const { agentId = '' } = await spawn($, 'scout', 'map the API routes')
    await $.turn.start({ text: 'go', turnId: 't1', agentId })
    await $.session.end({ reason, sessionId: 's1', resume: {} } as never)
    await clock.advance(1300)
    expect(await ui.find({ type: 'Text', text: /^scout$/ })).toBeUndefined()
    expect(await ui.find({ type: 'Text', text: /^No subagents seen since \d\d:\d\d:\d\d\.$/ })).toBeDefined()
    // Nor do they ride along with the next conversation's first write.
    const { agentId: next = '' } = await spawn($, 'helper', 'x', { resume: { agentId: 'h1' } })
    await $.turn.start({ text: 'go', turnId: 't2', agentId: next })
    await clock.advance(1300)
    expect(await ui.find({ type: 'Text', text: /^helper$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^scout$/ })).toBeUndefined()
    expect(await ui.find({ type: 'Text', text: /^1 running$/ })).toBeDefined()
    await ui.unmount()
  })

  test(`a write under way as /${reason} lands puts nothing of the ended conversation in the new one`, async ($, on) => {
    const { clock } = engine(on)
    // The write reads the record before it lands: that one read is held, so the conversation can end meanwhile.
    let isArmed = false
    let open = () => {}
    let held = 0
    on('state.get', { plugin: 'cockpit', key: 'agentsTabRecord' }, async ($, e, next) => {
      if (isArmed) {
        isArmed = false
        held += 1
        await new Promise<void>(done => (open = done))
      }
      return next(e)
    })
    await start($, clock)
    const ui = await $.ui.mount({ ...tab(TAB, { columns: 60 }), surface: 'terminal' })
    await clock.advance(1300)
    const { agentId = '' } = await spawn($, 'scout', 'map the API routes')
    await $.turn.start({ text: 'go', turnId: 't1', agentId })
    isArmed = true
    await clock.advance(250)
    expect(held).toBe(1)
    await $.session.end({ reason, sessionId: 's1', resume: {} } as never)
    open()
    await clock.advance(1300)
    expect(await ui.find({ type: 'Text', text: /^scout$/ })).toBeUndefined()
    expect(await ui.find({ type: 'Text', text: /^No subagents seen since \d\d:\d\d:\d\d\.$/ })).toBeDefined()
    await ui.unmount()
  })

  test(`with the tab hidden, events gathered just before /${reason} are not written with the next conversation's first`, async ($, on) => {
    const { w, clock } = engine(on, { isShown: false })
    await start($, clock)
    await clock.advance(1300)
    const { agentId = '' } = await spawn($, 'scout', 'map the API routes')
    await $.turn.start({ text: 'go', turnId: 't1', agentId })
    await $.session.end({ reason, sessionId: 's1', resume: {} } as never)
    const { agentId: next = '' } = await spawn($, 'helper', 'x', { resume: { agentId: 'h1' } })
    await $.turn.start({ text: 'go', turnId: 't2', agentId: next })
    await clock.advance(1300)
    w.isShown = true
    const ui = await $.ui.mount({ ...tab(TAB, { columns: 60 }), surface: 'terminal' })
    await clock.settle()
    expect(await ui.find({ type: 'Text', text: /^helper$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^scout$/ })).toBeUndefined()
    await ui.unmount()
  })

  test(`a list read asked before /${reason} that fails after it says nothing in the new conversation's header`, { options: ALONE }, async ($, on) => {
    const { w, clock } = engine(on)
    await start($, clock)
    await busyAgent($, clock)
    const ui = await $.ui.mount({ ...tab(TAB, { columns: 60 }), surface: 'terminal' })
    await clock.advance(1300)
    // A read is asked and waits; it will fail.
    let fail = () => {}
    w.listGate = new Promise((_, no) => (fail = () => no(new Error('the old list broke'))))
    await clock.advance(1000)
    // The next conversation's list answers, and is empty: its tab comes to rest.
    w.listGate = undefined
    w.listed = []
    await $.session.end({ reason, sessionId: 's1', resume: {} } as never)
    await clock.advance(1300)
    const asked = w.listCalls
    fail()
    await clock.advance(3000)
    // At rest nothing is read again, so a failure written now would stay.
    expect(w.listCalls).toBe(asked)
    expect(await ui.find({ type: 'Text', text: /^agent list: $/ })).toBeUndefined()
    expect(await ui.find({ type: 'Text', text: /the old list broke/ })).toBeUndefined()
    expect(await ui.find({ type: 'Text', text: /^No subagents seen since \d\d:\d\d:\d\d\.$/ })).toBeDefined()
    await ui.unmount()
  })

  test(`/${reason} drops a refusal said on a card: an agent the list brings back under that id has none`, async ($, on) => {
    const { w, clock } = engine(on)
    await start($, clock)
    const id = await busyAgent($, clock)
    const ui = await $.ui.mount({ ...tab(TAB, { columns: 80 }), surface: 'terminal' })
    await clock.advance(1300)
    w.viewDeny = 'the tasks list shows none for it'
    await ui.press({ key: `view-${id}` })
    await clock.settle()
    expect(await ui.find({ type: 'Text', text: /^not shown: / })).toBeDefined()
    w.listed = [{ ...OLD, id, name: 'scout', status: 'running' }]
    await $.session.end({ reason, sessionId: 's1', resume: {} } as never)
    await clock.advance(2300)
    expect(await ui.find({ type: 'Text', text: /^scout$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^not shown: / })).toBeUndefined()
    await ui.unmount()
  })

  test(`the first list read after /${reason} places nothing by the ended conversation's reads: an agent it finds over ended unseen`, { options: ALONE }, async ($, on) => {
    const { w, clock } = engine(on)
    await start($, clock)
    await busyAgent($, clock)
    const ui = await $.ui.mount({ ...tab(TAB, { columns: 80 }), surface: 'terminal' })
    // The list is read each second while the agent runs: the last read is under a second old.
    await clock.advance(2300)
    w.listed = [{ ...OLD, id: 'bg', name: 'bg', status: 'completed', taskStatus: 'completed' }]
    await $.session.end({ reason, sessionId: 's1', resume: {} } as never)
    await clock.settle()
    expect(await ui.find({ type: 'Text', text: /^bg$/ })).toBeDefined()
    // No read of this conversation saw it run, so when it ended is not known.
    expect(await ui.find({ type: 'Text', text: /^ended unseen, by \d\d:\d\d:\d\d$/ })).toBeDefined()
    await ui.unmount()
  })
}

test('an exit ends nothing the tab shows: only /clear and /resume start it over', async ($, on) => {
  const { clock } = engine(on)
  await start($, clock)
  await busyAgent($, clock)
  await $.session.end({ reason: 'other', sessionId: 's1', resume: {} } as never)
  await clock.advance(1300)
  const ui = await $.ui.mount({ ...tab(TAB, { columns: 60 }), surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /^scout$/ })).toBeDefined()
  await ui.unmount()
})

test('a resumed agent whose list lags past its first request runs while the request is under way, and once the list says so', async ($, on) => {
  const { w, clock } = engine(on)
  await start($, clock)
  const { agentId = '' } = await spawn($, 'scout', 'x')
  await $.turn.start({ text: 'go', turnId: 't1', agentId })
  await drain($.turn.step({ turnId: 't1', index: 0, model: 'opus', messageCount: 1, agentId }) as never)
  await $.turn.complete({ answer: 'Done.', durationMs: 5, isAborted: false, turnId: 't1', agentId, reason: 'answer' } as never)
  w.listed = [{ ...OLD, id: agentId, status: 'completed', taskStatus: 'completed', startTime: 1_000_000 }]
  const ui = await $.ui.mount({ ...tab(TAB, { columns: 60 }), surface: 'terminal' })
  await clock.advance(20_000)
  await spawn($, 'scout', 'x', { resume: { agentId } })
  await $.turn.start({ text: 'again', turnId: 't2', agentId })
  await clock.advance(2300)
  // The list still says completed: a request starts, and streams.
  const stream = $.turn.step({ turnId: 't2', index: 0, model: 'opus', messageCount: 3, agentId })
  await stream.next()
  await clock.advance(3000)
  expect(await ui.find({ type: 'Text', text: /^1 running$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^thinking$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^ended / })).toBeUndefined()
  await stream.return(undefined as never)
  await clock.advance(2000)
  // Over, the lagging list ends the run; once it says running, it runs again.
  w.listed = [{ ...OLD, id: agentId, status: 'running', startTime: 1_000_000 }]
  await clock.advance(2000)
  expect(await ui.find({ type: 'Text', text: /^1 running$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^running$/ })).toBeDefined()
  await ui.unmount()
})

test('off the terminal, a time that ticks has digits of one width, and its line the face of one width its blanks line up in', async ($, on) => {
  // A teammate first met resting has no run to time: its head is drawn in that face all the same, as every head is.
  const mate = { ...OLD, id: 'mate', name: 'mate', description: '', status: 'idle', kind: 'in_process_teammate' }
  const { w, clock } = engine(on, { isHoldingBash: true, listed: [mate] })
  await start($, clock)
  const id = await busyAgent($, clock)
  await clock.advance(2000)
  const running = $.tool.call({ tool: 'Bash', command: 'npm test', agentId: id })
  await clock.advance(5300)
  const ui = await $.ui.mount({ ...tab(TAB, { columns: 80 }), surface: 'desktop' })
  // The card's time, in its head, and the tool's own, on the line of what it does.
  expect(await ui.find({ type: 'Text', text: /^7s$/ })).toMatchObject({ props: { tabular: true, mono: true } })
  expect(await ui.find({ type: 'Text', text: /^5s$/ })).toMatchObject({ props: { tabular: true, mono: true } })
  expect(await ui.find({ type: 'Text', text: /^Bash: npm test$/ })).toMatchObject({ props: { mono: true } })
  expect(await ui.find({ type: 'Text', text: /^scout$/ })).toMatchObject({ props: { bold: true, mono: true } })
  expect(await ui.find({ type: 'Text', text: /^mate$/ })).toMatchObject({ props: { bold: true, mono: true } })
  // A line with no time that ticks keeps the surface's own face.
  expect((await ui.find({ type: 'Text', text: /^Looking closer\.$/ }))?.props).not.toHaveProperty('mono')
  await ui.unmount()
  w.release?.()
  await running
})
