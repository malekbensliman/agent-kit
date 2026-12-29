// When the timeline makes its snapshots, and what the tab says while one is
// under way: a prompt never waits, the turn's first tool does, and a session
// with nobody at it has no timeline at all.
import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

import { mayWait } from '../hooks/timeline/flow'
import { cells, storeKey, wrapWords } from '../hooks/timeline/model'
import { tab } from './kit'
import { HOME, ROOT, World } from './timeline-world'

const TAB = 'cockpit-timeline'
const DAY0 = new Date(2026, 11, 24, 14, 0).getTime()
const STORE = `${HOME}/.local/state/cockpit/${storeKey(`${ROOT}/.git`)}`

type Clock = ReturnType<World['engine']>

async function begin($: Engine, clock: Clock) {
  await clock.set(DAY0)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: ROOT })
  await clock.settle()
}

const texts = async (ui: { findAll: (q: { type: string }) => Promise<{ text: string }[]> }) => (await ui.findAll({ type: 'Text' })).map(t => t.text).join('\n')

async function drawn($: Engine, columns = 100) {
  const ui = await $.ui.mount({ ...tab(TAB, { columns }), surface: 'terminal' })
  const all = await texts(ui)
  await ui.unmount()
  return all
}

/** Whether a promise has settled, without waiting for it. */
async function isSettled(p: Promise<unknown>) {
  let isDone = false
  void p.then(
    () => (isDone = true),
    () => (isDone = true),
  )
  for (let i = 0; i < 20; i++) await Promise.resolve()
  return isDone
}

test('a prompt goes on while its snapshot still runs, and the point says the snapshot is being made', { timeoutMs: 30_000 }, async ($, on) => {
  const w = new World()
  w.track('a.txt', 'a\n')
  const clock = w.engine(on)
  await begin($, clock)
  // git answers only after a minute of the clock, which the test never gives it.
  w.slow['ls-files'] = 60_000
  const started = $.turn.start({ text: 'Go', turnId: 't1' })
  await clock.settle()
  expect(await isSettled(started)).toBe(true)
  const all = await drawn($)
  expect(all).toContain('snapshot being made')
  expect(all).not.toContain('no snapshot')
  // Opened, it says the same in a sentence, as no fault, and offers no restore yet.
  const ui = await $.ui.mount({ ...tab(TAB, { columns: 100 }), surface: 'terminal' })
  await ui.press({ key: (await ui.findAll({ type: 'Button' })).find(b => b.key?.startsWith('pt-'))?.key ?? '' })
  expect(await texts(ui)).toContain('The snapshot of the files as it began is being made…')
  expect(await texts(ui)).not.toContain('No snapshot when it began')
  expect((await ui.findAll({ type: 'Button' })).some(b => b.key === 'act-restore')).toBe(false)
  await ui.unmount()
})

test("the turn's first tool waits for the snapshot, which is then the point's own", { timeoutMs: 30_000 }, async ($, on) => {
  const w = new World()
  w.track('a.txt', 'a\n')
  const clock = w.engine(on)
  await begin($, clock)
  // Two lists one after the other, 1.5 s each: the snapshot takes three seconds.
  w.slow['ls-files'] = 1500
  await $.turn.start({ text: 'Go', turnId: 't1' })
  await clock.settle()
  let hasRun = false
  const call = $.tool.call({ tool: 'Write', file_path: `${ROOT}/a.txt` } as never).then(r => {
    // What the tool writes is not in the snapshot it waited for.
    w.write(`${ROOT}/a.txt`, 'changed by the tool\n')
    hasRun = true
    return r
  })
  await clock.advance(2000)
  expect(hasRun).toBe(false)
  await clock.advance(1500)
  await call
  expect(hasRun).toBe(true)
  await clock.advance(10_000)
  await $.turn.complete({ reason: 'answer', answer: 'Done.', durationMs: 20_000, isAborted: false, turnId: 't1' } as never)
  await clock.settle()
  await clock.advance(10_000)
  const all = await drawn($)
  expect(all).not.toContain('no snapshot')
  expect(all).not.toContain('snapshot being made')
  expect(all).toMatch(/answered · Claude 1 file \+1 −1/)
})

test('past the limit the tool goes ahead, the point says it has no snapshot, and one made later is not claimed for it', { timeoutMs: 30_000 }, async ($, on) => {
  const w = new World()
  w.track('a.txt', 'a\n')
  const clock = w.engine(on)
  await begin($, clock)
  w.slow['ls-files'] = 40_000
  await $.turn.start({ text: 'Go', turnId: 't1' })
  // Claude thinks for a while: the limit runs from the tool that waits, not from the prompt.
  await clock.advance(10_000)
  let hasRun = false
  const call = $.tool.call({ tool: 'Bash', command: 'ls' }).then(r => ((hasRun = true), r))
  // A second tool of the same turn shares the one wait.
  const other = $.tool.call({ tool: 'Bash', command: 'pwd' })
  await clock.advance(7500)
  expect(hasRun).toBe(false)
  await clock.advance(1000)
  await call
  await other
  expect(hasRun).toBe(true)
  expect(await drawn($, 120)).toContain("no snapshot: not ready after Claude's first tool waited 8 s for it")
  // A later tool of the turn is not held again.
  const third = $.tool.call({ tool: 'Bash', command: 'date' })
  await clock.settle()
  expect(await isSettled(third)).toBe(true)
  // The late snapshot gets done, and is still not the point's.
  await clock.advance(120_000)
  const all = await drawn($, 120)
  expect(all).toContain("no snapshot: not ready after Claude's first tool waited 8 s for it")
  expect(all).not.toContain('snapshot being made')
})

test("the first tool's wait follows its setting", { timeoutMs: 30_000, options: { timelineWaitSeconds: 2 } }, async ($, on) => {
  const w = new World()
  const clock = w.engine(on)
  await begin($, clock)
  w.slow['ls-files'] = 60_000
  await $.turn.start({ text: 'Go', turnId: 't1' })
  const call = $.tool.call({ tool: 'Bash', command: 'ls' })
  await clock.advance(1900)
  expect(await isSettled(call)).toBe(false)
  await clock.advance(200)
  await call
  expect(await drawn($, 120)).toContain("not ready after Claude's first tool waited 2 s for it")
})

test('a turn that ends before its snapshot is made keeps it: no tool ran, so it is what the person had', { timeoutMs: 30_000 }, async ($, on) => {
  const w = new World()
  w.track('a.txt', 'a\n')
  const clock = w.engine(on)
  await begin($, clock)
  w.slow['ls-files'] = 2500
  await $.turn.start({ text: 'Just a question', turnId: 't1' })
  await clock.advance(1000)
  await $.turn.complete({ reason: 'answer', answer: 'An answer.', durationMs: 1000, isAborted: false, turnId: 't1' } as never)
  await clock.settle()
  expect(await drawn($)).toContain('snapshot being made')
  // The next prompt comes while both of the first one's snapshots are still to do: each is made in its turn.
  await $.turn.start({ text: 'Second', turnId: 't2' })
  await clock.advance(60_000)
  const all = await drawn($, 120)
  expect(all).not.toContain('snapshot being made')
  expect(all).not.toContain('no snapshot')
  expect(all).toMatch(/1s answered · no file changed/)
  expect(all).toMatch(/1:00 working/)
})

test('a point that is open lists its files once its snapshots are made', { timeoutMs: 30_000 }, async ($, on) => {
  const w = new World()
  w.track('a.txt', 'a\n')
  const clock = w.engine(on)
  await begin($, clock)
  w.slow['ls-files'] = 1500
  await $.turn.start({ text: 'Go', turnId: 't1' })
  await clock.settle()
  const ui = await $.ui.mount({ ...tab(TAB, { columns: 100 }), surface: 'terminal' })
  await ui.press({ key: (await ui.findAll({ type: 'Button' })).find(b => b.key?.startsWith('pt-'))?.key ?? '' })
  expect(await texts(ui)).toContain('is being made…')
  await clock.advance(4000)
  // Made: the restore is offered, and the list says the turn still runs.
  expect((await ui.findAll({ type: 'Button' })).some(b => b.key === 'act-restore')).toBe(true)
  expect(await texts(ui)).toContain('No list: still running.')
  w.write(`${ROOT}/a.txt`, 'b\n')
  await $.turn.complete({ reason: 'answer', answer: 'Done.', durationMs: 4000, isAborted: false, turnId: 't1' } as never)
  await clock.advance(10_000)
  expect(await texts(ui)).not.toContain('still running')
  expect((await ui.findAll({ type: 'Button' })).some(b => b.key === 'file-a.txt')).toBe(true)
  await ui.unmount()
})

test('a prompt that comes while the store is still being found keeps its point, and its snapshot', { timeoutMs: 30_000 }, async ($, on) => {
  const w = new World()
  w.track('a.txt', 'a\n')
  const clock = w.engine(on)
  await clock.set(DAY0)
  // As in a session that opens with a prompt: session.start, and the turn at once.
  w.slow['rev-parse'] = 2000
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: ROOT })
  const started = $.turn.start({ text: 'First thing', turnId: 't1' })
  await clock.settle()
  expect(await isSettled(started)).toBe(true)
  expect(await drawn($)).toContain('First thing')
  await clock.advance(30_000)
  const all = await drawn($)
  expect(all).toContain('First thing')
  expect(all).toContain('repo · 1 point')
  expect(all).not.toContain('snapshot being made')
  expect(all).not.toContain('no snapshot')
})

test('a session with nobody at it has no timeline: no store, no snapshot, no tool held; one begins when a client attaches', { timeoutMs: 30_000 }, async ($, on) => {
  const w = new World()
  w.track('a.txt', 'a\n')
  const clock = w.engine(on)
  on('session.attach', ($, e) => ({ clientId: e.clientId }))
  await clock.set(DAY0)
  // A `claude -p` run.
  await $.session.start({ surface: null, isInteractive: false, cwd: ROOT })
  await clock.settle()
  w.slow['ls-files'] = 60_000
  await $.prompt.submit({ text: 'Do it', origin: { kind: 'sdk' }, wait: false } as never)
  await $.turn.start({ text: 'Do it', turnId: 't1' })
  const call = $.tool.call({ tool: 'Bash', command: 'ls' })
  await clock.settle()
  expect(await isSettled(call)).toBe(true)
  await $.turn.complete({ reason: 'answer', answer: 'Done.', durationMs: 1000, isAborted: false, turnId: 't1' } as never)
  await clock.advance(60_000)
  // Other areas ask where the repository is; the timeline lists no file and writes nothing.
  expect(w.log.filter(l => l !== 'git rev-parse')).toEqual([])
  expect([...w.fs.keys()].some(p => p.startsWith(`${HOME}/.local`))).toBe(false)
  // A client joins: from here on it has a timeline, and says the earlier prompt made no point.
  w.slow = {}
  await $.session.attach({ surface: 'desktop', clientId: 'desktop:default' } as never)
  await clock.advance(1000)
  expect(w.fs.has(STORE)).toBe(true)
  expect(await drawn($)).toContain('No points yet. Each prompt from here on makes one')
  await $.turn.start({ text: 'Now seen', turnId: 't2' })
  await clock.advance(5000)
  const all = await drawn($)
  expect(all).toContain('Now seen')
  expect(all).not.toContain('Do it')
  expect(all).not.toContain('no snapshot')
})

test('a point whose snapshot was under way when the cockpit stopped says it has none, and why', { timeoutMs: 30_000 }, async ($, on) => {
  const w = new World()
  w.track('a.txt', 'a\n')
  const clock = w.engine(on)
  // The journal of a session that was killed mid-snapshot: a point with neither a snapshot nor a reason.
  w.write(
    `${STORE}/cockpit/sessions/${w.sid}.json`,
    `${JSON.stringify({ v: 1, sid: w.sid, root: ROOT, points: [{ id: 'pold1', kind: 'prompt', at: DAY0 - 3_600_000, words: 'Earlier', from: 'you', ending: 'running', start: { at: DAY0 - 3_600_000 }, root: ROOT }] })}\n`,
  )
  await begin($, clock)
  const all = await drawn($, 140)
  expect(all).toContain('Earlier')
  expect(all).not.toContain('snapshot being made')
  expect(all).toContain('no snapshot: the cockpit stopped or reloaded before it was made')
  // Its end was not seen either: no length is made up for it, and none grows as the hours pass.
  expect(all).toContain('end not seen · no snapshot')
  expect(all).not.toMatch(/\d unknown/)
  // At the narrowest the missing snapshot is still said in words.
  expect(await drawn($, 28)).toContain('no snapshot')
})

test("a subagent that compacts its own conversation leaves the main one's points forkable", { timeoutMs: 30_000 }, async ($, on) => {
  const w = new World()
  const clock = w.engine(on)
  await begin($, clock)
  await $.prompt.submit({ text: 'First', origin: { kind: 'composer' }, wait: false } as never)
  w.rows.push({ role: 'user', text: 'First', toolUses: [], handle: 'h0', uuid: 'u0' })
  await $.session.append({ message: { type: 'user', role: 'user', content: [{ type: 'text', text: 'First' }] }, door: 'prompt', origin: { kind: 'composer' }, uuid: 'u0' } as never)
  await $.turn.start({ text: 'First', turnId: 't1' })
  await clock.advance(5000)
  await $.turn.complete({ reason: 'answer', answer: 'Done.', durationMs: 5000, isAborted: false, turnId: 't1' } as never)
  await clock.advance(5000)
  await $.session.compact({ trigger: 'auto', agentId: 'agent-1', messages: [{ role: 'user', text: 'summary', toolUses: [] }] } as never)
  await clock.settle()
  const ui = await $.ui.mount({ ...tab(TAB, { columns: 90 }), surface: 'terminal' })
  await ui.press({ key: (await ui.findAll({ type: 'Button' })).find(b => b.key?.startsWith('pt-'))?.key ?? '' })
  expect((await ui.find({ type: 'Button', key: 'act-fork' }))?.props.label).toBe('Fork the conversation from here')
  await ui.unmount()
})

test("a turn over before the store is found still gets its two snapshots in order: the start, then the end", { timeoutMs: 30_000 }, async ($, on) => {
  const w = new World()
  w.track('a.txt', 'a\n')
  const clock = w.engine(on)
  await clock.set(DAY0)
  w.slow['rev-parse'] = 2000
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: ROOT })
  await $.turn.start({ text: 'Quick one', turnId: 't1' })
  await clock.advance(500)
  await $.turn.complete({ reason: 'answer', answer: 'Yes.', durationMs: 500, isAborted: false, turnId: 't1' } as never)
  await clock.advance(30_000)
  // Compared start to end, which only works when the start was made first.
  expect(await drawn($)).toMatch(/answered · no file changed/)
})

test('after a snapshot failed and was told, the first one that works is told once too, and a later failure anew', { timeoutMs: 30_000 }, async ($, on) => {
  const w = new World()
  w.track('a.txt', 'a\n')
  const clock = w.engine(on)
  await begin($, clock)
  const turn = async (n: number, work: () => void = () => undefined) => {
    await $.turn.start({ text: `Prompt ${n}`, turnId: `t${n}` })
    await clock.advance(2000)
    work()
    await $.turn.complete({ reason: 'answer', answer: 'Done.', durationMs: 2000, isAborted: false, turnId: `t${n}` } as never)
    await clock.advance(5000)
  }
  w.broken['update-index'] = 'fatal: unable to write new index file: No space left on device'
  w.write(`${ROOT}/a.txt`, 'b\n')
  await turn(1)
  expect(w.toasts.filter(t => /No space left on device/.test(t))).toHaveLength(1)
  expect(w.toasts.filter(t => /work again/.test(t))).toHaveLength(0)
  // Room again.
  w.broken = {}
  await turn(2, () => w.write(`${ROOT}/a.txt`, 'c\n'))
  await turn(3, () => w.write(`${ROOT}/a.txt`, 'd\n'))
  expect(w.toasts.filter(t => /work again/.test(t))).toEqual(['Timeline: snapshots work again'])
  w.broken['update-index'] = 'fatal: unable to write new index file: No space left on device'
  await turn(4, () => w.write(`${ROOT}/a.txt`, 'e\n'))
  expect(w.toasts.filter(t => /No space left on device/.test(t))).toHaveLength(2)
})

test('after a restore, each file it left alone is named with its own reason', { timeoutMs: 30_000 }, async ($, on) => {
  const w = new World()
  w.track('a.txt', 'a\n')
  w.write(`${ROOT}/out.txt`, 'kept by the snapshot\n')
  const clock = w.engine(on)
  await begin($, clock)
  await $.turn.start({ text: 'Edit both', turnId: 't1' })
  await clock.advance(2000)
  w.write(`${ROOT}/a.txt`, 'b\n')
  w.ignored.push(/^out\.txt$/)
  w.write(`${ROOT}/out.txt`, 'ignored now, and not saved\n')
  await $.turn.complete({ reason: 'answer', answer: 'Done.', durationMs: 2000, isAborted: false, turnId: 't1' } as never)
  await clock.advance(5000)
  const ui = await $.ui.mount({ ...tab(TAB, { columns: 120 }), surface: 'terminal' })
  await ui.press({ key: (await ui.findAll({ type: 'Button' })).find(b => b.key?.startsWith('pt-'))?.key ?? '' })
  await ui.press({ key: 'act-restore' })
  await ui.press({ key: 'plan-go' })
  await clock.advance(5000)
  expect(w.read(`${ROOT}/a.txt`)).toBe('a\n')
  expect(w.read(`${ROOT}/out.txt`)).toBe('ignored now, and not saved\n')
  const all = await texts(ui)
  expect(all).toContain('Restored 1 file to before the prompt of 14:00.')
  expect(all).toContain('1 left as it was:')
  // The reason whole on its own line, its file under it.
  expect(all).toMatch(/a file is there that no snapshot holds \(git ignores it\), so it isn't overwritten:\n +out\.txt/)
  await ui.unmount()
})

// ── what the reviewers found ─────────────────────────────────────────────────

type Ui = { findAll: (q: { type: string }) => Promise<{ key?: string; text: string; props: Record<string, unknown> }[]>; press: (q: { key: string }) => Promise<unknown> }
const openFirst = async (ui: Ui) => ui.press({ key: (await ui.findAll({ type: 'Button' })).find(b => b.key?.startsWith('pt-'))?.key ?? '' })
const hasButton = async (ui: Ui, key: string) => (await ui.findAll({ type: 'Button' })).some(b => b.key === key)

/** One prompt and its turn with a row of its own, as a session raises them. */
async function turnOf($: Engine, w: World, clock: Clock, text: string, work: () => void = () => undefined, reason: 'answer' | 'aborted' = 'answer') {
  await $.prompt.submit({ text, origin: { kind: 'composer' }, wait: false } as never)
  const uuid = `u${w.rows.length}`
  w.rows.push({ role: 'user', text, toolUses: [], handle: `h${w.rows.length}`, uuid })
  await $.session.append({ message: { type: 'user', role: 'user', content: [{ type: 'text', text }] }, door: 'prompt', origin: { kind: 'composer' }, uuid } as never)
  const turnId = `t${w.rows.length}`
  await $.turn.start({ text, turnId })
  await clock.advance(2000)
  work()
  w.rows.push({ role: 'assistant', text: 'Done.', toolUses: [], handle: `h${w.rows.length}`, uuid: `u${w.rows.length}` })
  await clock.advance(28_000)
  await $.turn.complete({ reason, answer: 'Done.', durationMs: 30_000, isAborted: reason === 'aborted', turnId } as never)
  await clock.advance(5000)
}

test('the setting can ask for no more than a hook may wait: past eight seconds the tool goes, and the point says so before it does', { timeoutMs: 30_000, options: { timelineWaitSeconds: 60 } }, async ($, on) => {
  const w = new World()
  w.track('a.txt', 'a\n')
  const clock = w.engine(on)
  await begin($, clock)
  // The snapshot takes twelve seconds: done after the tool went, and inside the old limit of fifteen.
  w.slow['ls-files'] = 6000
  await $.turn.start({ text: 'Go', turnId: 't1' })
  let hasRun = false
  const call = $.tool.call({ tool: 'Bash', command: 'ls' }).then(r => ((hasRun = true), r))
  await clock.advance(7900)
  expect(hasRun).toBe(false)
  await clock.advance(700)
  await call
  expect(hasRun).toBe(true)
  // Said at once, not when the snapshot is done.
  expect(await drawn($, 120)).toContain("no snapshot: not ready after Claude's first tool waited 8 s for it")
  await clock.advance(30_000)
  const all = await drawn($, 120)
  expect(all).toContain("no snapshot: not ready after Claude's first tool waited 8 s for it")
})

test('a restore that outlasts what a hook may wait refuses the tool with a reason, and the tool does not run', { timeoutMs: 30_000 }, async ($, on) => {
  const w = new World()
  w.track('a.txt', 'a\n')
  const clock = w.engine(on)
  await begin($, clock)
  await turnOf($, w, clock, 'Edit', () => w.write(`${ROOT}/a.txt`, 'b\n'))
  const ui = await $.ui.mount({ ...tab(TAB, { columns: 100 }), surface: 'terminal' })
  await openFirst(ui)
  await ui.press({ key: 'act-restore' })
  w.slow['checkout-index'] = 30_000
  const going = ui.press({ key: 'plan-go' })
  await clock.advance(100)
  const call = $.tool.call({ tool: 'Write', file_path: `${ROOT}/a.txt`, content: 'c\n' } as never)
  await clock.advance(8000)
  expect(await isSettled(call)).toBe(false)
  await clock.advance(1000)
  const answer = (await call) as { deny?: string; result?: unknown }
  expect(answer.result).toBeUndefined()
  expect(answer.deny).toContain('putting files back')
  expect(answer.deny).toContain('Call it again')
  await clock.advance(30_000)
  await going
  expect(w.read(`${ROOT}/a.txt`)).toBe('a\n')
  await ui.unmount()
})

test('a command sent to the background in a turn stopped with Esc holds a restore: no Stop said whether it still runs', { timeoutMs: 30_000 }, async ($, on) => {
  const w = new World()
  w.track('a.txt', 'a\n')
  const clock = w.engine(on)
  await begin($, clock)
  await turnOf($, w, clock, 'First', () => w.write(`${ROOT}/a.txt`, 'b\n'))
  await $.classic.Stop({ stop_hook_active: false, background_tasks: [] } as never)
  // Claude starts a build in the background, and the person presses Esc: no Stop follows.
  await $.turn.start({ text: 'Build it', turnId: 't9' })
  await clock.advance(3000)
  await $.tool.call({ tool: 'Bash', command: 'npm run build', run_in_background: true } as never)
  await clock.advance(2000)
  await $.turn.complete({ reason: 'aborted', answer: '', durationMs: 5000, isAborted: true, turnId: 't9' } as never)
  await clock.advance(5000)
  const ui = await $.ui.mount({ ...tab(TAB, { columns: 160 }), surface: 'terminal' })
  const first = (await ui.findAll({ type: 'Button' })).find(b => b.key?.startsWith('pt-') && String(b.props.label).includes('First'))
  await ui.press({ key: first?.key ?? '' })
  await ui.press({ key: 'act-restore' })
  const all = await texts(ui)
  expect(all).toContain('Restore waits for 1 background command (npm run build)')
  expect(all).toContain('whether it still runs is not known until the next turn ends')
  expect(await hasButton(ui, 'plan-go')).toBe(false)
  expect(w.read(`${ROOT}/a.txt`)).toBe('b\n')
  // The next turn's end lists what runs: nothing, and the restore is offered again.
  await $.turn.start({ text: 'ok', turnId: 't10' })
  await clock.advance(2000)
  await $.turn.complete({ reason: 'answer', answer: 'ok', durationMs: 2000, isAborted: false, turnId: 't10' } as never)
  await $.classic.Stop({ stop_hook_active: false, background_tasks: [] } as never)
  await clock.advance(5000)
  await ui.press({ key: 'act-restore' })
  expect(await hasButton(ui, 'plan-go')).toBe(true)
  await ui.unmount()
})

test('a turn stopped with Esc that sent nothing to the background holds no restore', { timeoutMs: 30_000 }, async ($, on) => {
  const w = new World()
  w.track('a.txt', 'a\n')
  const clock = w.engine(on)
  await begin($, clock)
  await turnOf($, w, clock, 'Edit', () => w.write(`${ROOT}/a.txt`, 'b\n'), 'aborted')
  const ui = await $.ui.mount({ ...tab(TAB, { columns: 120 }), surface: 'terminal' })
  await openFirst(ui)
  await ui.press({ key: 'act-restore' })
  expect(await hasButton(ui, 'plan-go')).toBe(true)
  await ui.unmount()
})

test("a restore refuses when it can't read whether subagents run", { timeoutMs: 30_000 }, async ($, on) => {
  const w = new World()
  w.track('a.txt', 'a\n')
  const clock = w.engine(on)
  let isListBroken = false
  w.onAgentList = () => {
    if (isListBroken) throw new Error('the list is gone')
  }
  await begin($, clock)
  await turnOf($, w, clock, 'Edit', () => w.write(`${ROOT}/a.txt`, 'b\n'))
  isListBroken = true
  const ui = await $.ui.mount({ ...tab(TAB, { columns: 160 }), surface: 'terminal' })
  await openFirst(ui)
  await ui.press({ key: 'act-restore' })
  const all = await texts(ui)
  expect(all).toContain('the list of subagents could not be read')
  expect(all).toContain('Nothing was changed.')
  expect(await hasButton(ui, 'plan-go')).toBe(false)
  await ui.unmount()
})

test('a restore of many files lists every one before the second press, what would be removed first', { timeoutMs: 30_000 }, async ($, on) => {
  const w = new World()
  for (let i = 0; i < 30; i++) w.track(`src/f${String(i).padStart(2, '0')}.ts`, 'one\n')
  const clock = w.engine(on)
  await begin($, clock)
  await turnOf($, w, clock, 'Edit them all', () => {
    for (let i = 0; i < 30; i++) w.write(`${ROOT}/src/f${String(i).padStart(2, '0')}.ts`, 'two\n')
    w.write(`${ROOT}/zz-made-later.ts`, 'new\n')
  })
  const ui = await $.ui.mount({ ...tab(TAB, { columns: 100, rows: 80 }), surface: 'terminal' })
  await openFirst(ui)
  await ui.press({ key: 'act-restore' })
  let all = await texts(ui)
  expect(all).toContain('change 30 · remove 1')
  // The one removal leads the list, though its name sorts last.
  expect(all.indexOf('zz-made-later.ts')).toBeGreaterThan(-1)
  expect(all.indexOf('zz-made-later.ts')).toBeLessThan(all.indexOf('src/f00.ts'))
  expect(all).not.toContain('src/f25.ts')
  expect((await ui.findAll({ type: 'Button' })).find(b => b.key === 'plan-later')?.props.label).toContain('↓ 11 more of the list')
  expect(all).toContain('r goes ahead · n cancels')
  await ui.press({ key: 'plan-later' })
  all = await texts(ui)
  expect(all).toContain('src/f25.ts')
  expect(all).toContain('src/f29.ts')
  expect((await ui.findAll({ type: 'Button' })).find(b => b.key === 'plan-earlier')?.props.label).toContain('↑ 20 more of the list')
  expect(await hasButton(ui, 'plan-go')).toBe(true)
  await ui.unmount()
})

test('the restore button pressed twice at once restores once, and the account of it stays', { timeoutMs: 30_000 }, async ($, on) => {
  const w = new World()
  w.track('a.txt', 'a\n')
  const clock = w.engine(on)
  await begin($, clock)
  await turnOf($, w, clock, 'Edit', () => w.write(`${ROOT}/a.txt`, 'b\n'))
  const ui = await $.ui.mount({ ...tab(TAB, { columns: 120 }), surface: 'terminal' })
  await openFirst(ui)
  await ui.press({ key: 'act-restore' })
  const one = ui.press({ key: 'plan-go' })
  const two = ui.press({ key: 'plan-go' }).catch(() => undefined)
  await clock.advance(5000)
  await one
  await two
  await clock.advance(1000)
  expect(w.read(`${ROOT}/a.txt`)).toBe('a\n')
  const all = await texts(ui)
  expect(all).toContain('Restored 1 file to before the prompt of 14:00.')
  expect(all).not.toContain('made again')
  expect(await hasButton(ui, 'note-undo')).toBe(true)
  await ui.unmount()
})

test('after restoring files as Claude left them, the fork offered ends after that turn, not before its prompt', { timeoutMs: 30_000 }, async ($, on) => {
  const w = new World()
  w.track('a.txt', 'a\n')
  const clock = w.engine(on)
  await begin($, clock)
  await turnOf($, w, clock, 'First', () => w.write(`${ROOT}/a.txt`, 'b\n'))
  await turnOf($, w, clock, 'Second', () => w.write(`${ROOT}/a.txt`, 'c\n'))
  await turnOf($, w, clock, 'Third', () => w.write(`${ROOT}/a.txt`, 'd\n'))
  const ui = await $.ui.mount({ ...tab(TAB, { columns: 120 }), surface: 'terminal' })
  const second = (await ui.findAll({ type: 'Button' })).find(b => b.key?.startsWith('pt-') && String(b.props.label).includes('Second'))
  await ui.press({ key: second?.key ?? '' })
  await ui.press({ key: 'act-restore-end' })
  await ui.press({ key: 'plan-go' })
  await clock.advance(3000)
  expect(w.read(`${ROOT}/a.txt`)).toBe('c\n')
  await ui.press({ key: 'note-fork' })
  await clock.advance(1000)
  // The new conversation holds the turn whose files are on disk: First and Second, with their answers.
  const rows = (w.loads.at(-1) as { messages: { text: string }[] }).messages.map(m => m.text)
  expect(rows).toEqual(['First', 'Done.', 'Second', 'Done.'])
  await ui.unmount()
})

test('after restoring as Claude left the newest turn, no fork is offered: the conversation is there already', { timeoutMs: 30_000 }, async ($, on) => {
  const w = new World()
  w.track('a.txt', 'a\n')
  const clock = w.engine(on)
  await begin($, clock)
  await turnOf($, w, clock, 'Only', () => w.write(`${ROOT}/a.txt`, 'b\n'))
  w.write(`${ROOT}/a.txt`, 'mine\n')
  const ui = await $.ui.mount({ ...tab(TAB, { columns: 120 }), surface: 'terminal' })
  await openFirst(ui)
  await ui.press({ key: 'act-restore-end' })
  await ui.press({ key: 'plan-go' })
  await clock.advance(3000)
  expect(w.read(`${ROOT}/a.txt`)).toBe('b\n')
  expect(await hasButton(ui, 'note-undo')).toBe(true)
  expect(await hasButton(ui, 'note-fork')).toBe(false)
  await ui.unmount()
})

test("after a /clear the restore's way back is still one press away: its point comes along", { timeoutMs: 30_000 }, async ($, on) => {
  const w = new World()
  w.track('a.txt', 'a\n')
  const clock = w.engine(on)
  await begin($, clock)
  await turnOf($, w, clock, 'Edit', () => w.write(`${ROOT}/a.txt`, 'b\n'))
  const ui = await $.ui.mount({ ...tab(TAB, { columns: 120 }), surface: 'terminal' })
  await openFirst(ui)
  await ui.press({ key: 'act-restore' })
  await ui.press({ key: 'plan-go' })
  await clock.advance(3000)
  expect(w.read(`${ROOT}/a.txt`)).toBe('a\n')
  w.sid = 's2'
  await $.session.end({ reason: 'clear', sessionId: 's1', resume: { id: 's1' } } as never)
  await clock.advance(3000)
  const all = await texts(ui)
  expect(all).toContain('repo · 1 point')
  expect(all).toContain('restore it to undo')
  expect(await hasButton(ui, 'note-undo')).toBe(true)
  await ui.press({ key: 'note-undo' })
  await ui.press({ key: 'plan-go' })
  await clock.advance(3000)
  expect(w.read(`${ROOT}/a.txt`)).toBe('b\n')
  // The new conversation's journal holds the point, and its snapshot is kept under the new name.
  expect([...w.refs.keys()].some(r => r.startsWith('refs/cockpit/s2/r') && r.endsWith('-start'))).toBe(true)
  await ui.unmount()
})

test('a precompute compacts nothing: the points stay forkable', { timeoutMs: 30_000 }, async ($, on) => {
  const w = new World()
  const clock = w.engine(on)
  await begin($, clock)
  await turnOf($, w, clock, 'First')
  await $.session.compact({ trigger: 'precompute', messages: [{ role: 'user', text: 'summary', toolUses: [] }] } as never)
  await clock.settle()
  const ui = await $.ui.mount({ ...tab(TAB, { columns: 90 }), surface: 'terminal' })
  await openFirst(ui)
  expect((await ui.findAll({ type: 'Button' })).find(b => b.key === 'act-fork')?.props.label).toBe('Fork the conversation from here')
  await ui.unmount()
})

test('a fork from a prompt a rewind took away says so, and blames no /compact', { timeoutMs: 30_000 }, async ($, on) => {
  const w = new World()
  const clock = w.engine(on)
  await begin($, clock)
  await turnOf($, w, clock, 'First')
  await turnOf($, w, clock, 'Second')
  // The person rewinds to before "Second": its rows leave the conversation, the id stays.
  w.rows.splice(2)
  const ui = await $.ui.mount({ ...tab(TAB, { columns: 140 }), surface: 'terminal' })
  await openFirst(ui)
  await ui.press({ key: 'act-fork' })
  const all = await texts(ui)
  expect(all).toContain('This prompt is no longer in the conversation (a rewind or a /compact took it away)')
  expect(w.loads).toHaveLength(0)
  await ui.unmount()
})

test('the keys line names only buttons that are drawn: none while a restore writes, and no r where nothing would change', { timeoutMs: 30_000 }, async ($, on) => {
  const w = new World()
  w.track('a.txt', 'a\n')
  const clock = w.engine(on)
  await begin($, clock)
  await turnOf($, w, clock, 'Edit', () => w.write(`${ROOT}/a.txt`, 'b\n'))
  const ui = await $.ui.mount({ ...tab(TAB, { columns: 100 }), surface: 'terminal' })
  await openFirst(ui)
  await ui.press({ key: 'act-restore' })
  expect(await texts(ui)).toContain('r goes ahead · n cancels')
  w.slow['checkout-index'] = 5000
  const going = ui.press({ key: 'plan-go' })
  await clock.advance(1000)
  let all = await texts(ui)
  expect(all).toContain('Restoring:')
  expect(all).not.toContain('r goes ahead')
  expect(all).not.toContain('n cancels')
  await clock.advance(6000)
  await going
  // The files are as the point has them now: its list has nothing, and no button to go ahead.
  await ui.press({ key: 'note-dismiss' })
  await ui.press({ key: 'act-restore' })
  all = await texts(ui)
  expect(all).toContain('Nothing would change')
  expect(all).toContain('n cancels')
  expect(all).not.toContain('r goes ahead')
  await ui.unmount()
})

const DAY = 86_400_000

test("tidying leaves a living session's snapshots alone, however old the commit they reuse, and drops a dead one's", { timeoutMs: 30_000 }, async ($, on) => {
  const w = new World()
  w.track('a.txt', 'a\n')
  const clock = w.engine(on)
  await clock.set(DAY0 - 8 * DAY)
  w.sid = 's0'
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: ROOT })
  await clock.settle()
  await turnOf($, w, clock, 'Old work', () => w.write(`${ROOT}/a.txt`, 'b\n'))
  await clock.set(DAY0)
  // Eight days later in the same session, a question that changes no file: its snapshot is the old commit.
  await turnOf($, w, clock, 'Just a question')
  const mine = () => [...w.refs.keys()].filter(r => r.startsWith('refs/cockpit/s0/p'))
  expect(mine().length).toBeGreaterThan(0)
  const before = mine()
  // A second session opens in the repository, and tidies half a minute in.
  w.sid = 's1'
  await $.session.end({ reason: 'resume', sessionId: 's0', resume: { id: 's1' } } as never)
  await clock.advance(40_000)
  expect(mine()).toEqual(before)
  // Its own baseline is that old commit too, and stays.
  expect(w.refs.has('refs/cockpit/s1/baseline')).toBe(true)
  // Eight more days with s0 never heard of again: its journal is past keeping, and its snapshots go.
  await clock.set(DAY0 + 8 * DAY)
  w.sid = 's2'
  await $.session.end({ reason: 'resume', sessionId: 's1', resume: { id: 's2' } } as never)
  await clock.advance(40_000)
  expect(mine()).toEqual([])
})

test("a subagent's turn makes no point and ends none, and its prompt's row places none", { timeoutMs: 30_000 }, async ($, on) => {
  const w = new World()
  const clock = w.engine(on)
  await begin($, clock)
  // The main turn, whose own row the cockpit never heard of.
  await $.prompt.submit({ text: 'Main work', origin: { kind: 'composer' }, wait: false } as never)
  await $.turn.start({ text: 'Main work', turnId: 't1' })
  await clock.advance(2000)
  // A subagent starts, its prompt is kept, and it ends: all three carry its id.
  await $.turn.start({ text: 'Look into it', turnId: 'a1', agentId: 'agent-1' } as never)
  await $.session.append({ message: { type: 'user', role: 'user', content: [{ type: 'text', text: 'Look into it' }] }, door: 'prompt', origin: { kind: 'coordinator' }, uuid: 'ua', agentId: 'agent-1' } as never)
  await clock.advance(2000)
  await $.turn.complete({ reason: 'answer', answer: 'Found.', durationMs: 2000, isAborted: false, turnId: 'a1', agentId: 'agent-1' } as never)
  await clock.advance(2000)
  let all = await drawn($)
  expect(all).toContain('repo · 1 point')
  expect(all).not.toContain('Look into it')
  expect(all).toMatch(/\ds working/)
  await $.turn.complete({ reason: 'answer', answer: 'Done.', durationMs: 8000, isAborted: false, turnId: 't1' } as never)
  await clock.advance(5000)
  all = await drawn($)
  expect(all).toContain('8s answered')
  const ui = await $.ui.mount({ ...tab(TAB, { columns: 90 }), surface: 'terminal' })
  await openFirst(ui)
  expect((await ui.findAll({ type: 'Button' })).find(b => b.key === 'act-fork')?.props.label).toBe('Fork: place unknown')
  await ui.unmount()
})

test('a point past the days kept goes when a turn ends, and its snapshots with it', { timeoutMs: 30_000 }, async ($, on) => {
  const w = new World()
  w.track('a.txt', 'a\n')
  const clock = w.engine(on)
  await clock.set(DAY0 - 8 * DAY)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: ROOT })
  await clock.settle()
  await turnOf($, w, clock, 'Eight days ago', () => w.write(`${ROOT}/a.txt`, 'b\n'))
  const old = [...w.refs.keys()].filter(r => /\/p[^/]*-(start|end)$/.test(r))
  expect(old.length).toBe(2)
  await clock.set(DAY0)
  await turnOf($, w, clock, 'Today', () => w.write(`${ROOT}/a.txt`, 'c\n'))
  const all = await drawn($)
  expect(all).toContain('repo · 1 point')
  expect(all).not.toContain('Eight days ago')
  for (const ref of old) expect(w.refs.has(ref)).toBe(false)
})

test('a restore writes its mark again as it goes, so another session sees it is alive', { timeoutMs: 30_000 }, async ($, on) => {
  const w = new World()
  w.track('a.txt', 'a\n')
  const clock = w.engine(on)
  await begin($, clock)
  await turnOf($, w, clock, 'Edit', () => w.write(`${ROOT}/a.txt`, 'b\n'))
  const ui = await $.ui.mount({ ...tab(TAB, { columns: 100 }), surface: 'terminal' })
  await openFirst(ui)
  await ui.press({ key: 'act-restore' })
  const marksBefore = w.log.filter(l => l.startsWith('mark ')).length
  await ui.press({ key: 'plan-go' })
  await clock.advance(3000)
  // Once before any file is touched, and again with each step of the writing.
  expect(w.log.filter(l => l.startsWith('mark ')).length - marksBefore).toBeGreaterThanOrEqual(2)
  expect(w.log.filter(l => l.startsWith('unmark ')).length).toBe(1)
  await ui.unmount()
})

test('a /clear while a restore writes waits for it: the restore ends in its own conversation, and its way back comes along', { timeoutMs: 30_000 }, async ($, on) => {
  const w = new World()
  w.track('a.txt', 'a\n')
  const clock = w.engine(on)
  await begin($, clock)
  await turnOf($, w, clock, 'Edit', () => w.write(`${ROOT}/a.txt`, 'b\n'))
  const ui = await $.ui.mount({ ...tab(TAB, { columns: 120 }), surface: 'terminal' })
  await openFirst(ui)
  await ui.press({ key: 'act-restore' })
  w.slow['checkout-index'] = 5000
  const going = ui.press({ key: 'plan-go' })
  await clock.advance(1000)
  w.sid = 's2'
  await $.session.end({ reason: 'clear', sessionId: 's1', resume: { id: 's1' } } as never)
  await clock.advance(1000)
  // Still the old conversation's tab: the restore is writing.
  expect(await texts(ui)).toContain('Restoring:')
  await clock.advance(8000)
  await going
  await clock.advance(3000)
  expect(w.read(`${ROOT}/a.txt`)).toBe('a\n')
  const all = await texts(ui)
  expect(all).toContain('Restored 1 file')
  expect(all).toContain('repo · 1 point')
  expect(await hasButton(ui, 'note-undo')).toBe(true)
  await ui.unmount()
})

test('what a hook may wait is its ten seconds less a margin, or less where the engine says less is left', () => {
  expect(mayWait()).toBe(8500)
  expect(mayWait(Infinity)).toBe(8500)
  expect(mayWait(0)).toBe(8500)
  expect(mayWait(40_000)).toBe(8500)
  expect(mayWait(3000)).toBe(1500)
  expect(mayWait(1000)).toBe(0)
})

test('a tool that waited for a restore and then for its snapshot still goes before its hook runs out, and the point says so', { timeoutMs: 30_000 }, async ($, on) => {
  const w = new World()
  w.track('a.txt', 'a\n')
  const clock = w.engine(on)
  await begin($, clock)
  await turnOf($, w, clock, 'Edit', () => w.write(`${ROOT}/a.txt`, 'b\n'))
  const ui = await $.ui.mount({ ...tab(TAB, { columns: 120 }), surface: 'terminal' })
  await openFirst(ui)
  await ui.press({ key: 'act-restore' })
  // The restore takes six seconds, the save it makes first included; the snapshot of the prompt
  // sent meanwhile is made after it and needs four more.
  w.slow['checkout-index'] = 2000
  const going = ui.press({ key: 'plan-go' })
  await clock.advance(100)
  w.slow['ls-files'] = 2000
  await $.turn.start({ text: 'Meanwhile', turnId: 't7' })
  let hasRun = false
  const call = $.tool.call({ tool: 'Bash', command: 'ls' }).then(r => ((hasRun = true), r))
  await clock.advance(8000)
  expect(hasRun).toBe(false)
  // Eight and a half seconds after it came, not eight after the restore ended.
  await clock.advance(700)
  expect(await call).toEqual({ result: 'ok', text: 'ok' })
  expect(hasRun).toBe(true)
  await going
  expect(await texts(ui)).toMatch(/no snapshot: not ready after Claude's first tool waited \d s for it/)
  await clock.advance(30_000)
  expect(await texts(ui)).toMatch(/no snapshot: not ready after Claude's first tool waited \d s for it/)
  await ui.unmount()
})

// ── two sessions, two work trees, and what the second round of reviewers found ──

const JOURNALS = `${STORE}/cockpit/sessions`
const seedStore = (w: World) => {
  w.write(`${STORE}/cockpit/repo`, `${ROOT}/.git\n`)
  w.write(`${STORE}/HEAD`, 'ref: refs/heads/main\n')
}
const markOf = (root: string | undefined, at: number, sid = 's0') => JSON.stringify({ v: 1, sid, at, before: 'c'.repeat(40), beforePoint: 'r1', words: 'Rework the store', ...(root ? { root } : {}) })

test("a restore cut off in another work tree of the repository is told and never offered here: no way back, no setting aside, its mark stays", { timeoutMs: 30_000 }, async ($, on) => {
  const w = new World()
  w.track('a.txt', 'a\n')
  seedStore(w)
  // Worktrees of one repository share a store: this mark is the feature worktree's.
  w.write(`${JOURNALS}/s0.restore.json`, markOf('/work/repo-feature', DAY0 - 3_600_000))
  const clock = w.engine(on)
  await begin($, clock)
  const ui = await $.ui.mount({ ...tab(TAB, { columns: 100 }), surface: 'terminal' })
  const all = (await texts(ui)).replace(/\n\s*/g, ' ')
  expect(all).toContain('A restore was cut off at 13:00 in another work tree of this repository: /work/repo-feature.')
  expect(all).toContain('Nothing in this folder was touched.')
  expect(all).not.toContain('restore it to go back')
  expect(await hasButton(ui, 'cutoff-show')).toBe(false)
  expect(await hasButton(ui, 'cutoff-dismiss')).toBe(false)
  // Its "before" save is no point of this folder.
  expect(all).toContain('repo · 0 points')
  expect([...w.refs.keys()].some(r => /\/c[^/]*-start$/.test(r))).toBe(false)
  expect(w.read(`${JOURNALS}/s0.restore.json`)).toBeDefined()
  await ui.unmount()
})

test('a mark that names no work tree (an older cockpit wrote it) is told without a way back, and can be set aside', { timeoutMs: 30_000 }, async ($, on) => {
  const w = new World()
  seedStore(w)
  w.write(`${JOURNALS}/s0.restore.json`, markOf(undefined, DAY0 - 3_600_000))
  const clock = w.engine(on)
  await begin($, clock)
  const ui = await $.ui.mount({ ...tab(TAB, { columns: 100 }), surface: 'terminal' })
  expect(await texts(ui)).toContain('its record does not say in which work tree')
  expect(await hasButton(ui, 'cutoff-show')).toBe(false)
  await ui.press({ key: 'cutoff-dismiss' })
  expect(w.read(`${JOURNALS}/s0.restore.json`)).toBeUndefined()
  await ui.unmount()
})

test("a restore's mark names its work tree, and is written again every five seconds while it writes, not only at each step", { timeoutMs: 30_000 }, async ($, on) => {
  const w = new World()
  w.track('a.txt', 'a\n')
  const clock = w.engine(on)
  await begin($, clock)
  await turnOf($, w, clock, 'Edit', () => w.write(`${ROOT}/a.txt`, 'b\n'))
  const ui = await $.ui.mount({ ...tab(TAB, { columns: 100 }), surface: 'terminal' })
  await openFirst(ui)
  await ui.press({ key: 'act-restore' })
  w.slow['checkout-index'] = 21_000
  const marksBefore = w.log.filter(l => l.startsWith('mark ')).length
  const going = ui.press({ key: 'plan-go' })
  await clock.advance(1000)
  expect(JSON.parse(w.read(`${JOURNALS}/s1.restore.json`) ?? '{}').root).toBe(ROOT)
  await clock.advance(19_000)
  // One slow step of twenty seconds: the mark was written at least three times more meanwhile.
  expect(w.log.filter(l => l.startsWith('mark ')).length - marksBefore).toBeGreaterThanOrEqual(4)
  await clock.advance(10_000)
  await going
  const marks = w.log.filter(l => l.startsWith('mark ')).length
  expect(w.read(`${JOURNALS}/s1.restore.json`)).toBeUndefined()
  // Over, it beats no more, and no late beat brings the mark back.
  await clock.advance(30_000)
  expect(w.log.filter(l => l.startsWith('mark ')).length).toBe(marks)
  expect(w.read(`${JOURNALS}/s1.restore.json`)).toBeUndefined()
  await ui.unmount()
})

test("while another session's restore writes in this folder, the tab says so, a restore here waits and a tool is refused; left alone a minute, it is told as cut off and tools run", { timeoutMs: 30_000 }, async ($, on) => {
  const w = new World()
  w.track('a.txt', 'a\n')
  const clock = w.engine(on)
  await begin($, clock)
  await turnOf($, w, clock, 'Edit', () => w.write(`${ROOT}/a.txt`, 'b\n'))
  // Another session in this folder starts a restore, and its mark is written just now.
  w.write(`${JOURNALS}/s0.restore.json`, markOf(ROOT, await clock.now()))
  await $.turn.start({ text: 'Go on', turnId: 't9' })
  await clock.advance(1000)
  const call = $.tool.call({ tool: 'Write', file_path: `${ROOT}/a.txt` } as never)
  await clock.advance(4000)
  const answer = (await call) as { deny?: string; result?: unknown }
  expect(answer.result).toBeUndefined()
  expect(answer.deny).toContain("Another session's cockpit is putting files back in this folder")
  await $.turn.complete({ reason: 'answer', answer: 'Done.', durationMs: 5000, isAborted: false, turnId: 't9' } as never)
  await clock.advance(2000)
  // It is still alive: it wrote its mark again.
  w.write(`${JOURNALS}/s0.restore.json`, markOf(ROOT, (await clock.now()) - 7000))
  const ui = await $.ui.mount({ ...tab(TAB, { columns: 100 }), surface: 'terminal' })
  await $.command.run({ command: 'cockpit-timeline', args: '', origin: { kind: 'composer' } } as never)
  await clock.settle()
  expect(await texts(ui)).toContain('Another session is restoring files in this folder')
  expect(await hasButton(ui, 'cutoff-show')).toBe(false)
  await ui.press({ key: (await ui.findAll({ type: 'Button' })).find(b => String(b.props.label).includes('Edit'))?.key ?? '' })
  await ui.press({ key: 'act-restore' })
  expect(await texts(ui)).toContain("Restore waits for another session's restore of files in this folder")
  expect(await hasButton(ui, 'plan-go')).toBe(false)
  // Killed: no more beats. Within a minute this session says so by itself, with the way back.
  await clock.advance(55_000)
  expect(await texts(ui)).toContain('A restore was cut off')
  expect(await hasButton(ui, 'cutoff-show')).toBe(true)
  const later = (await $.tool.call({ tool: 'Bash', command: 'ls' } as never)) as { deny?: string; result?: unknown }
  expect(later.deny).toBeUndefined()
  await ui.unmount()
})

test("a restore waits while another session's turn runs in this folder; a turn whose end was never written is told as a warning, and one in another work tree is not this folder's", { timeoutMs: 30_000 }, async ($, on) => {
  const w = new World()
  w.track('a.txt', 'a\n')
  const clock = w.engine(on)
  await begin($, clock)
  await turnOf($, w, clock, 'Edit', () => w.write(`${ROOT}/a.txt`, 'b\n'))
  const now = await clock.now()
  const journal = (sid: string, root: string) => JSON.stringify({ v: 1, sid, root, points: [{ id: 'p1', kind: 'prompt', at: now - 120_000, words: 'Their work', ending: 'running', root, start: { at: now - 120_000 } }] })
  // In another work tree: no business of this folder's.
  w.write(`${JOURNALS}/s7.json`, journal('s7', '/work/repo-feature'))
  w.write(`${JOURNALS}/s8.json`, journal('s8', ROOT))
  const ui = await $.ui.mount({ ...tab(TAB, { columns: 110 }), surface: 'terminal' })
  await openFirst(ui)
  await ui.press({ key: 'act-restore' })
  let all = await texts(ui)
  expect(all).toContain("Restore waits for another session's turn in this folder (began 13:58). Nothing was changed.")
  expect(await hasButton(ui, 'plan-go')).toBe(false)
  expect(w.read(`${ROOT}/a.txt`)).toBe('b\n')
  // That journal is not written again for a quarter of an hour: the session may be gone. Said, not guessed.
  await clock.advance(15 * 60_000)
  await ui.press({ key: 'act-restore' })
  all = (await texts(ui)).replace(/\n\s*/g, ' ')
  expect(all).toContain('was not seen to end. If that session still runs, wait for it before you restore')
  expect(await hasButton(ui, 'plan-go')).toBe(true)
  await ui.unmount()
})

test('a turn is in its journal as running from its start, and the journal is written again at a tool once a minute has passed', { timeoutMs: 30_000 }, async ($, on) => {
  const w = new World()
  w.track('a.txt', 'a\n')
  const clock = w.engine(on)
  await begin($, clock)
  // Before its snapshot is made, which takes a while here.
  w.slow['ls-files'] = 1500
  await $.turn.start({ text: 'Long work', turnId: 't1' })
  await clock.advance(500)
  expect(w.read(`${JOURNALS}/s1.json`)).toContain('"ending":"running"')
  await clock.advance(9500)
  w.slow = {}
  const first = w.mtimes.get(`${JOURNALS}/s1.json`) ?? 0
  await clock.advance(30_000)
  await $.tool.call({ tool: 'Bash', command: 'ls' } as never)
  await clock.settle()
  expect(w.mtimes.get(`${JOURNALS}/s1.json`)).toBe(first)
  await clock.advance(40_000)
  await $.tool.call({ tool: 'Bash', command: 'ls' } as never)
  await clock.settle()
  expect(w.mtimes.get(`${JOURNALS}/s1.json`) ?? 0).toBeGreaterThan(first + 60_000)
})

test("the next turn's tool goes ahead of the snapshot of how a turn ended: that snapshot is not claimed for the turn, and the point says it has none", { timeoutMs: 30_000 }, async ($, on) => {
  const w = new World()
  w.track('a.txt', 'as the session began\n')
  const clock = w.engine(on)
  await begin($, clock)
  await $.turn.start({ text: 'One', turnId: 't1' })
  await clock.advance(3000)
  w.write(`${ROOT}/a.txt`, 'as turn ONE left it\n')
  // git is slow from here on: each list takes twelve seconds.
  w.slow['ls-files'] = 12_000
  await $.turn.complete({ reason: 'answer', answer: 'Done.', durationMs: 3000, isAborted: false, turnId: 't1' } as never)
  // The next prompt comes at once, and its first tool writes after its eight seconds.
  await $.turn.start({ text: 'Two', turnId: 't2' })
  const call = $.tool.call({ tool: 'Write', file_path: `${ROOT}/a.txt` } as never).then(() => w.write(`${ROOT}/a.txt`, 'written by turn TWO\n'))
  await clock.advance(9000)
  await call
  // Said before the tool ran.
  expect(await drawn($, 140)).toContain("no end snapshot: the next turn's first tool ran before it was made")
  w.slow = {}
  await clock.advance(120_000)
  await $.turn.complete({ reason: 'answer', answer: 'Done.', durationMs: 60_000, isAborted: false, turnId: 't2' } as never)
  await clock.advance(10_000)
  const all = await drawn($, 140)
  expect(all).toContain("no end snapshot: the next turn's first tool ran before it was made")
  // Turn one is not said to have made turn two's change, and no snapshot is kept as its end.
  expect(all).not.toMatch(/One\n.*Claude 1 file/)
  const ends = [...w.refs].filter(([name]) => name.endsWith('-end'))
  for (const [, commit] of ends) {
    const tree = (w.objects.get(commit) as { tree: string }).tree
    expect(JSON.stringify(w.objects.get(tree))).toBeDefined()
  }
  expect(ends.length).toBe(1)
  const ui = await $.ui.mount({ ...tab(TAB, { columns: 140 }), surface: 'terminal' })
  await ui.press({ key: (await ui.findAll({ type: 'Button' })).find(b => String(b.props.label).includes('One'))?.key ?? '' })
  expect(await hasButton(ui, 'act-restore-end')).toBe(false)
  await ui.unmount()
})

test("the session moves to another folder during a turn: the end snapshot is of the folder the turn began in, and the point says where the session went", { timeoutMs: 30_000 }, async ($, on) => {
  const w = new World()
  w.track('a.txt', 'a\n')
  const clock = w.engine(on)
  await begin($, clock)
  await $.turn.start({ text: 'Work in a worktree', turnId: 't1' })
  await clock.advance(3000)
  // Claude changes one file here, then the session's folder moves (EnterWorktree, a cd).
  w.write(`${ROOT}/a.txt`, 'one line by Claude\n')
  w.cwd = '/elsewhere/wt'
  await $.classic.CwdChanged({ old_cwd: ROOT, new_cwd: '/elsewhere/wt' } as never)
  await $.turn.complete({ reason: 'answer', answer: 'Done.', durationMs: 3000, isAborted: false, turnId: 't1' } as never)
  await clock.advance(10_000)
  const ui = await $.ui.mount({ ...tab(TAB, { columns: 120 }), surface: 'terminal' })
  await openFirst(ui)
  const all = (await texts(ui)).replace(/\n\s*/g, ' ')
  expect(all).toContain('The session moved to /elsewhere/wt during this turn.')
  expect(all).toContain(`its snapshots are of ${ROOT} alone`)
  // What it counts is what changed in the folder it began in, and nothing else.
  expect(all).toMatch(/answered · Claude 1 file \+1 −1/)
  await ui.unmount()
})

test("undoing a restore names the restore and its time, never a prompt, in the tab and in what Claude is told", { timeoutMs: 30_000 }, async ($, on) => {
  const w = new World()
  w.track('a.txt', 'a\n')
  const clock = w.engine(on)
  const session = mock.session(on)
  await begin($, clock)
  await turnOf($, w, clock, 'Edit', () => w.write(`${ROOT}/a.txt`, 'b\n'))
  await clock.advance(47 * 60_000)
  const ui = await $.ui.mount({ ...tab(TAB, { columns: 120 }), surface: 'terminal' })
  await openFirst(ui)
  await ui.press({ key: 'act-restore' })
  await ui.press({ key: 'plan-go' })
  expect(await texts(ui)).toContain('Restored 1 file to before the prompt of 14:00.')
  await clock.advance(10 * 60_000)
  await ui.press({ key: 'note-undo' })
  await ui.press({ key: 'plan-go' })
  expect(w.read(`${ROOT}/a.txt`)).toBe('b\n')
  const all = await texts(ui)
  expect(all).toContain('Undid the restore of 14:47: 1 file is as it was before it.')
  expect(all).not.toContain('the prompt of 14:47')
  const said = session.appended().filter(r => r.door === 'note').map(r => (r.message.content[0] as { text?: string } | undefined)?.text ?? '')
  expect(said.length).toBe(2)
  expect(said[1]).toContain('to undo a restore of files made at 14:47')
  expect(said[1]).not.toContain('prompt sent at')
  await ui.unmount()
})

test('with no home folder known there is no store, at the root of the disk or anywhere, and the tab says why', { timeoutMs: 30_000 }, async ($, on) => {
  const w = new World()
  w.track('a.txt', 'a\n')
  // Neither XDG_STATE_HOME nor HOME: the state home is '' (or, with the older shared code, a relative path).
  w.env = {}
  const clock = w.engine(on)
  await begin($, clock)
  await turnOf($, w, clock, 'Edit', () => w.write(`${ROOT}/a.txt`, 'b\n'))
  expect([...w.fs.keys()].filter(p => /(^|\/)cockpit(\/|$)/.test(p))).toEqual([])
  expect([...w.fs.keys()].filter(p => p.startsWith('/undefined') || p.startsWith('undefined'))).toEqual([])
  const all = await drawn($, 120)
  expect(all).toContain('No snapshots: no home folder is known, so there is nowhere to keep them.')
  expect(all).toContain('Edit')
})

test('files that differ and are all left alone: the list does not say they are as the snapshot has them', { timeoutMs: 30_000 }, async ($, on) => {
  const w = new World()
  w.track('a.txt', 'a\n')
  w.write(`${ROOT}/out.txt`, 'kept by the snapshot\n')
  const clock = w.engine(on)
  await begin($, clock)
  await turnOf($, w, clock, 'Only what git ignores now', () => {
    w.ignored.push(/^out\.txt$/)
    w.write(`${ROOT}/out.txt`, 'ignored now, and not saved\n')
  })
  const ui = await $.ui.mount({ ...tab(TAB, { columns: 120 }), surface: 'terminal' })
  await openFirst(ui)
  await ui.press({ key: 'act-restore' })
  const all = await texts(ui)
  expect(all).toContain('Nothing can be restored: the one file that differs is left as it is.')
  expect(all).not.toContain('Nothing would change')
  expect(all).toContain('1 left as it is:')
  expect(await hasButton(ui, 'plan-go')).toBe(false)
  await ui.unmount()
})

test('the tab can be turned off: no command, no store, no snapshot, no point, and no tool held', { timeoutMs: 30_000, options: { timelineTab: false } }, async ($, on) => {
  const w = new World()
  w.track('a.txt', 'a\n')
  const clock = w.engine(on)
  await begin($, clock)
  w.slow['ls-files'] = 30_000
  await $.turn.start({ text: 'Go', turnId: 't1' })
  const call = $.tool.call({ tool: 'Bash', command: 'ls' } as never)
  await clock.settle()
  expect(await isSettled(call)).toBe(true)
  await $.turn.complete({ reason: 'answer', answer: 'Done.', durationMs: 1000, isAborted: false, turnId: 't1' } as never)
  await clock.advance(60_000)
  expect(w.commands).not.toContain('timeline')
  expect([...w.fs.keys()].some(p => /(^|\/)cockpit(\/|$)/.test(p))).toBe(false)
  expect(w.refs.size).toBe(0)
  expect(await drawn($)).not.toContain('point')
})



// ── what is drawn ────────────────────────────────────────────────────────────

test("a running turn's time is counted only while something redraws it: with effects off it says working, and never a number that stands still", { timeoutMs: 30_000, options: { effects: false } }, async ($, on) => {
  const w = new World()
  const clock = w.engine(on)
  await begin($, clock)
  await $.turn.start({ text: 'Long work', turnId: 't1' })
  await clock.advance(3000)
  const ui = await $.ui.mount({ ...tab(TAB, { columns: 80 }), surface: 'terminal' })
  expect(await texts(ui)).toMatch(/^ {4}working/m)
  await clock.advance(300_000)
  const later = await texts(ui)
  expect(later).toMatch(/^ {4}working/m)
  expect(later).not.toMatch(/\ds working/)
  await ui.unmount()
})

test('with effects on, the running time is counted, and the same mount shows it move', { timeoutMs: 60_000 }, async ($, on) => {
  const w = new World()
  const clock = w.engine(on)
  await begin($, clock)
  await $.turn.start({ text: 'Long work', turnId: 't1' })
  await clock.advance(3000)
  const ui = await $.ui.mount({ ...tab(TAB, { columns: 80 }), surface: 'terminal' })
  expect(await texts(ui)).toMatch(/3s working/)
  // Each frame of the motion clock draws the mounted tab again: a few seconds of them are enough to see it move.
  await clock.advance(20_000)
  expect(await texts(ui)).toMatch(/2\ds working/)
  await ui.unmount()
})

test('the whole tab is a mono Box, on the desktop too: its indents are spaces and its widths are cells', { timeoutMs: 30_000 }, async ($, on) => {
  const w = new World()
  const clock = w.engine(on)
  await begin($, clock)
  await turnOf($, w, clock, 'Edit')
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...tab(TAB, { columns: 60 }), surface })
    const top = (await ui.drawn()) as { type: string; props?: { mono?: boolean } }
    expect(top.type).toBe('Box')
    expect(top.props?.mono).toBe(true)
    await ui.unmount()
  }
})

test('the keys are said where their buttons are: under the open point\'s actions, under a note, at the head of the list, and Back in the open point', { timeoutMs: 30_000 }, async ($, on) => {
  const w = new World()
  w.track('a.txt', 'a\n')
  const clock = w.engine(on)
  await begin($, clock)
  for (let i = 0; i < 12; i++) await turnOf($, w, clock, `Prompt number ${i}`, i === 11 ? () => w.write(`${ROOT}/a.txt`, 'b\n') : undefined)
  const ui = await $.ui.mount({ ...tab(TAB, { columns: 100, rows: 12, isFocused: true }), surface: 'terminal' })
  await openFirst(ui)
  // In the first screenful: the list's keys, the open point's keys under its buttons, and Back with its own.
  const rows = ((await ui.drawn()) as { children: { type: string; props?: Record<string, unknown>; children?: unknown[] }[] }).children
  const flat = JSON.stringify(rows.slice(0, 12))
  expect(flat).toContain('1–9 open or close a point')
  expect(flat).toContain('r restores · e restores as Claude left them · f forks')
  expect(flat).toContain('"key":"back"')
  expect((await ui.findAll({ type: 'Button' })).find(b => b.key === 'back')?.props.label).toBe('Back to the list')
  // After a restore: the note's own keys under its buttons.
  await ui.press({ key: 'act-restore' })
  await ui.press({ key: 'plan-go' })
  expect(await texts(ui)).toContain('u undoes the restore · x dismisses this')
  await ui.unmount()
})

test('a point past the ninth stands in the column of the first nine: three cells in, where they show their key', { timeoutMs: 30_000 }, async ($, on) => {
  const w = new World()
  const clock = w.engine(on)
  await begin($, clock)
  for (let i = 0; i < 11; i++) await turnOf($, w, clock, `Prompt number ${i}`)
  const ui = await $.ui.mount({ ...tab(TAB, { columns: 60, rows: 80, isFocused: true }), surface: 'terminal' })
  const points = (await ui.findAll({ type: 'Button' })).filter(b => b.key?.startsWith('pt-'))
  expect(points.length).toBe(11)
  const lead = (b: (typeof points)[number]) => ((b as unknown as { children?: { children?: string[] }[] }).children?.[0]?.children?.[0] ?? '') as string
  expect(points[8]?.props.hotkey).toBe('9')
  expect(points[9]?.props.hotkey).toBeUndefined()
  expect(lead(points[9] as never)).toBe('   ')
  expect(lead(points[8] as never)).not.toBe('   ')
  await ui.unmount()
  // While the prompt has the keyboard no key works: none is said, and no room is kept for one.
  const idle = await $.ui.mount({ ...tab(TAB, { columns: 60, rows: 80 }), surface: 'terminal' })
  const quiet = (await idle.findAll({ type: 'Button' })).filter(b => b.key?.startsWith('pt-'))
  expect(quiet.filter(b => b.props.hotkey !== undefined || lead(b as never) === '   ')).toEqual([])
  expect(JSON.stringify(await idle.drawn())).not.toContain('open or close a point')
  await idle.unmount()
})

test('why a file was left alone is said whole at a narrow width, and every such file can be reached', { timeoutMs: 30_000 }, async ($, on) => {
  const w = new World()
  w.track('a.txt', 'a\n')
  for (let i = 0; i < 15; i++) w.write(`${ROOT}/gen/out-${String(i).padStart(2, '0')}.txt`, 'kept by the snapshot\n')
  const clock = w.engine(on)
  await begin($, clock)
  await turnOf($, w, clock, 'Edit', () => {
    w.write(`${ROOT}/a.txt`, 'b\n')
    w.ignored.push(/^gen\//)
    for (let i = 0; i < 15; i++) w.write(`${ROOT}/gen/out-${String(i).padStart(2, '0')}.txt`, 'ignored now\n')
  })
  const ui = await $.ui.mount({ ...tab(TAB, { columns: 48, rows: 200 }), surface: 'terminal' })
  await openFirst(ui)
  await ui.press({ key: 'act-restore' })
  let all = (await texts(ui)).replace(/\n\s+/g, ' ')
  expect(all).toContain('15 left as they are:')
  // The reason once, whole, over the files it holds for.
  expect(all).toContain("a file is there that no snapshot holds (git ignores it), so it isn't overwritten:")
  expect(all.split('no snapshot holds').length).toBe(2)
  expect(all).toContain('gen/out-00.txt')
  expect(all).not.toContain('gen/out-14.txt')
  expect((await ui.findAll({ type: 'Button' })).find(b => b.key === 'plan-left-later')?.props.label).toContain('↓ 3 more files')
  await ui.press({ key: 'plan-left-later' })
  all = await texts(ui)
  expect(all).toContain('gen/out-14.txt')
  await ui.unmount()
})

test('as room runs out a point keeps what changed longer than how long it took, and a restore never loses its count of removals', { timeoutMs: 30_000 }, async ($, on) => {
  const w = new World()
  for (let i = 0; i < 12; i++) w.track(`src/f${i}.ts`, 'one\n')
  const clock = w.engine(on)
  await begin($, clock)
  await turnOf($, w, clock, 'Edit', () => {
    for (let i = 0; i < 12; i++) w.write(`${ROOT}/src/f${i}.ts`, 'two\nthree\n')
    w.write(`${ROOT}/made.ts`, 'new\n')
  })
  expect(await drawn($, 60)).toContain('30s answered · Claude 13 files +25 −12')
  expect(await drawn($, 36)).toContain('30s answered · 13 files +25 −12')
  expect(await drawn($, 31)).toContain('13 files +25 −12 · answered')
  expect(await drawn($, 28)).toContain('30s answered · 13 files')
  const ui = await $.ui.mount({ ...tab(TAB, { columns: 28, rows: 200 }), surface: 'terminal' })
  await openFirst(ui)
  await ui.press({ key: 'act-restore' })
  const all = await texts(ui)
  expect(all).toMatch(/− remove 1\n +~ change 12/)
  await ui.unmount()
})

test('a list that failed is drawn as a failure; one that is not there yet is not', { timeoutMs: 30_000 }, async ($, on) => {
  const w = new World()
  w.track('a.txt', 'a\n')
  const clock = w.engine(on)
  await begin($, clock)
  await turnOf($, w, clock, 'Edit', () => w.write(`${ROOT}/a.txt`, 'b\n'))
  w.broken['diff-tree'] = 'fatal: bad object'
  const ui = await $.ui.mount({ ...tab(TAB, { columns: 100 }), surface: 'terminal' })
  await openFirst(ui)
  expect(await texts(ui)).toContain('✕ The list could not be read:')
  await openFirst(ui)
  w.broken = {}
  await $.turn.start({ text: 'Still going', turnId: 't7' })
  await clock.advance(3000)
  await openFirst(ui)
  const all = await texts(ui)
  expect(all).toContain('○ No list: still running.')
  expect(all).not.toContain('could not be read')
  await ui.unmount()
})

test('with the store failed, the empty tab does not promise a point for each prompt', { timeoutMs: 30_000 }, async ($, on) => {
  const w = new World()
  w.broken['init'] = 'fatal: cannot mkdir: Permission denied'
  const clock = w.engine(on)
  await begin($, clock)
  const all = await drawn($, 80)
  expect(all).toContain('Snapshots are off:')
  expect(all).toContain('No points yet.')
  expect(all).not.toContain('Each prompt from here on makes one')
})

test('a long repository name gives way in the head, never the count of points', { timeoutMs: 30_000 }, async ($, on) => {
  const w = new World()
  const clock = w.engine(on)
  await begin($, clock)
  await turnOf($, w, clock, 'Edit')
  // "repo · 1 point · store 2 MB" does not fit 20 cells: the size goes, the count stays.
  expect(await drawn($, 20)).toMatch(/^repo · 1 point$/m)
})

test('a word longer than the line goes on over the next lines: none of it is cut away', () => {
  const path = '/Users/someone/.local/state/cockpit/repo-1a2b3c4d5e6f/objects'
  const lines = wrapWords(`fatal: cannot mkdir ${path} Permission denied`, 28)
  expect(lines.join('')).toContain(path)
  expect(lines.every(l => cells(l) <= 28)).toBe(true)
  expect(lines.join(' ')).not.toContain('…')
  // Wide signs are never split, and a line never passes the width.
  expect(wrapWords('データ日本語のテキストで長い説明', 7).every(l => cells(l) <= 7)).toBe(true)
  expect(wrapWords('short words stay whole', 11)).toEqual(['short words', 'stay whole'])
})
