import { expect, test } from 'claude-code/testing'

import {
  EMPTY,
  MOST_ASKED,
  MOST_CHECKS,
  MOST_ENTRIES,
  MOST_QUESTIONS,
  addQuestions,
  applyAll,
  checkText,
  countLines,
  costText,
  dots,
  isAdvisor,
  isNotable,
  markOlder,
  outcomeOf,
  questionsIn,
  replyTo,
  settleDialog,
  tallyParts,
  unanswered,
  waitingOf,
} from '../hooks/session/model'
import type { Op } from '../hooks/session/model'

const T0 = 1_000_000

// ── questions ──

test('a message leaves the questions its paragraphs end on, and every one of its last paragraph', () => {
  expect(questionsIn('All done.\n\nWant me to merge PR #3 by squash?')).toEqual(['Want me to merge PR #3 by squash?'])
  // In the last paragraph, with more behind it.
  expect(questionsIn("Built.\n\nShall I push it? I'd do it now.")).toEqual(['Shall I push it?'])
  // Earlier, only where nothing answers it.
  expect(questionsIn('Why did it fail? Because the port was taken.\n\nFixed now.')).toEqual([])
  expect(questionsIn('Two things to decide:\n- Which region, us or eu?\n- Keep the old table?\n\nThe rest is done.')).toEqual(['Which region, us or eu?', 'Keep the old table?'])
  // A paragraph over two lines is one.
  expect(questionsIn('Should the job run\nevery hour?')).toEqual(['Should the job run every hour?'])
  expect(questionsIn('')).toEqual([])
  expect(questionsIn('Nothing to ask.')).toEqual([])
})

test('code, quotes, tables and headings ask nothing, and Markdown is read as its reader sees it', () => {
  expect(questionsIn('```ts\nconst a = b ? c : d // why?\n```\n\n> Can you do it?\n\n## What changed?\n\n| Ready? |\n\nDone.')).toEqual([])
  expect(questionsIn('**Merge [the PR](https://example.com/a?b=c) into `main`?**')).toEqual(['Merge the PR into main?'])
  expect(questionsIn('Open https://example.com/?a=b and look.')).toEqual([])
  // A fence that never closes hides what follows, as it does on screen.
  expect(questionsIn('```\nreally?')).toEqual([])
})

test('a small word with a dot does not cut a question, and other scripts ask too', () => {
  expect(questionsIn('Use a safe target, e.g. kiosk-staging?')).toEqual(['Use a safe target, e.g. kiosk-staging?'])
  expect(questionsIn('完成了。要合并吗？')).toEqual(['要合并吗？'])
  expect(questionsIn('هل أدمج الطلب؟')).toEqual(['هل أدمج الطلب؟'])
})

test('one message leaves a few questions at most, its last ones, and none twice', () => {
  const many = Array.from({ length: 9 }, (_, i) => `- Question ${i}?`).join('\n')
  expect(questionsIn(many)).toHaveLength(MOST_ASKED)
  expect(questionsIn(many).at(-1)).toBe('Question 8?')
  expect(questionsIn('- Go?\n- Go?')).toEqual(['Go?'])
})

test('a long text of nothing but marks takes no time', () => {
  for (const mark of ['[', '[a](', '*a ', '?) ', '. ']) {
    const text = mark.repeat(Math.floor(40_000 / mark.length))
    let best = Infinity
    for (let i = 0; i < 4; i++) {
      const from = performance.now()
      questionsIn(text)
      best = Math.min(best, performance.now() - from)
    }
    expect([mark, best < 150]).toEqual([mark, true])
  }
})

test('a dialog leaves what it got no answer to', () => {
  const input = { questions: [{ question: 'Which one?' }, { question: 'And when?' }] }
  expect(unanswered(input, 'refused', undefined)).toEqual(['Which one?', 'And when?'])
  expect(unanswered(input, 'ran', { answers: { 'Which one?': 'A' } })).toEqual(['And when?'])
  expect(unanswered(input, 'ran', { answers: { 'Which one?': 'A', 'And when?': 'now' } })).toEqual([])
  expect(unanswered(input, 'ran', { answers: {}, response: 'neither, thanks' })).toEqual([])
  // Answers nobody can read are no lack of them.
  expect(unanswered(input, 'ran', undefined)).toEqual([])
  expect(unanswered({}, 'refused', undefined)).toEqual([])
})

test('the list keeps the newest, and one asked again moves to its end and waits anew', () => {
  let list = addQuestions([], ['Merge?', 'Deploy?'], T0, 'answer')
  list = markOlder(list)
  expect(waitingOf(list)).toEqual([])
  list = addQuestions(list, ['Merge?'], T0 + 1, 'answer')
  expect(list.map(q => [q.text, q.isOlder])).toEqual([['Deploy?', true], ['Merge?', false]])
  for (let i = 0; i < 40; i++) list = addQuestions(list, [`Q${i}?`], T0 + 2 + i, 'answer')
  expect(list).toHaveLength(MOST_QUESTIONS)
  expect(new Set(list.map(q => q.id)).size).toBe(MOST_QUESTIONS)
})

test('a question put in the prompt names no file for Claude Code to attach', () => {
  const texts = ['Read @.env?', '@~/.ssh/id?', 'Use "@secrets/key.pem"?', '(@@.env)?', 'x@.env?', '读@.env?', 'ok\u00a0@.env?', '@"my file"?']
  for (const text of texts) expect([text, replyTo(text).includes('@')]).toEqual([text, false])
  expect(replyTo('Mail me@example.com?')).toBe('About "Mail me@example.com?": ')
})

test('a dialog that closed takes what it got an answer to off the list, and nothing else', () => {
  const list = addQuestions(addQuestions([], ['Merge?'], T0, 'answer'), ['Which one?', 'And when?'], T0 + 1, 'dialog')
  expect(settleDialog(list, ['Which one?', 'And when?', 'Merge?'], ['And when?']).map(q => q.text)).toEqual(['Merge?', 'And when?'])
})

// ── the record ──

const check = (id: string, decision: 'allow' | 'ask' | 'deny', approver: 'person' | 'host' | undefined = 'person'): Op => ({ kind: 'check', at: T0, id, by: '', what: 'Bash: ls', decision, approver })
const end = (id: string, outcome: 'ran' | 'failed' | 'refused', more: object = {}): Op => ({ kind: 'call-end', at: T0 + 1, id, by: '', what: 'Bash: ls', outcome, ...more })

test("a turn's tally counts what happened while it ran, and becomes the last turn", () => {
  const r = applyAll(EMPTY, [
    end('before', 'ran', { file: 'z.ts' }),
    { kind: 'turn-start', at: T0, turnId: 't1' },
    { kind: 'turn-cost', at: T0, turnId: 't1', side: 'from', usd: 1 },
    { kind: 'request', at: T0 },
    end('1', 'ran', { file: 'a.ts' }),
    end('2', 'ran', { file: 'a.ts' }),
    end('3', 'failed', { why: 'Exit code 1' }),
    end('4', 'refused'),
    { kind: 'spawn', at: T0, id: 'a1', name: 'scout', isAdvisor: false },
    { kind: 'turn-end', at: T0 + 9, turnId: 't1', durationMs: 9000, reason: 'answer' },
    // The cost is read once the turn is over.
    { kind: 'turn-cost', at: T0 + 10, turnId: 't1', side: 'to', usd: 1.42 },
  ])
  expect(r.turn).toBeUndefined()
  expect(r.last!.tally).toEqual({ requests: 1, calls: 4, edits: 2, files: ['a.ts'], agents: 1, consults: 0, errors: 1, refused: 1 })
  expect(tallyParts(r.last!.tally).join(' · ')).toBe('1 request · 4 tool calls · 2 edits in 1 file · 1 agent · 1 error · 1 refused')
  expect(costText(r.last!)).toBe('$0.42 added')
  expect(costText({ ...r.last!, costFrom: undefined })).toBe('cost not known')
  expect(r.log.map(x => x.kind)).toEqual(['edit', 'edit', 'error', 'refused', 'agent', 'turn'].slice(1))
  // The same edit three times over is one line.
  expect(r.log[0]).toMatchObject({ kind: 'edit', times: 3 })
})

test('an ask says who settled it, only where that is known', () => {
  const ask = (ops: Op[], mode?: string) => checkText(applyAll({ ...EMPTY, mode }, [check('1', 'ask'), ...ops]).checks[0]!)
  expect(ask([])).toBe('asked')
  expect(ask([{ kind: 'person-asked', at: T0, what: 'Bash: ls' }])).toBe('asked you')
  expect(ask([{ kind: 'person-asked', at: T0, what: 'Bash: ls' }, end('1', 'ran')], 'auto')).toBe('allowed by you')
  expect(ask([{ kind: 'person-asked', at: T0, what: 'Bash: ls' }, end('1', 'refused')])).toBe('refused by you')
  expect(ask([end('1', 'ran')], 'auto')).toBe('allowed by auto mode')
  expect(ask([{ kind: 'mode-refused', at: T0, id: '1', why: 'too wide' }, end('1', 'refused')], 'auto')).toBe('refused by auto mode')
  // A program answers for its person; where nobody can answer, nobody is named.
  const asked: Op = { kind: 'person-asked', at: T0, what: 'Bash: ls' }
  const settled = (approver: 'host' | undefined) => checkText(applyAll(EMPTY, [{ ...(check('1', 'ask') as Extract<Op, { kind: 'check' }>), approver }, asked, end('1', 'refused')]).checks[0]!)
  expect([settled('host'), settled(undefined)]).toEqual(['refused by the app', 'asked, refused'])
  // The mode never heard, or another one: nobody is named.
  expect(ask([end('1', 'ran')])).toBe('asked, then ran')
  expect(ask([end('1', 'refused')], 'auto')).toBe('asked, refused')
})

test('a call checked twice counts once, by its last verdict', () => {
  const r = applyAll(EMPTY, [check('1', 'ask'), check('1', 'allow'), end('1', 'ran')])
  expect(r.counts).toEqual({ allowed: 1, asked: 0, refused: 0, byYou: 0, byMode: 0 })
  expect(r.checks).toHaveLength(1)
})

test('checks are counted, and those simply allowed are not notable', () => {
  const r = applyAll(EMPTY, [check('1', 'allow'), end('1', 'ran'), check('2', 'deny'), end('2', 'refused'), check('3', 'ask')])
  expect(r.counts).toEqual({ allowed: 1, asked: 1, refused: 1, byYou: 0, byMode: 0 })
  expect(r.checks.map(isNotable)).toEqual([false, true, true])
  expect(countLines(r.counts)).toEqual(['1 allowed · 1 asked', '1 refused'])
  const auto = applyAll({ ...EMPTY, mode: 'auto' }, [check('1', 'ask'), end('1', 'ran'), check('2', 'ask'), { kind: 'person-asked', at: T0, what: 'Bash: ls' }, end('2', 'failed')])
  expect(countLines(auto.counts)).toEqual(['0 allowed · 1 by auto mode', '1 by you · none refused'])
  const many = applyAll(EMPTY, Array.from({ length: 300 }, (_, i) => [check(`${i}`, 'allow'), end(`${i}`, 'failed', { why: `${i}` })]).flat())
  expect(many.checks).toHaveLength(MOST_CHECKS)
  expect(many.log).toHaveLength(MOST_ENTRIES)
  expect(many.counts.allowed).toBe(300)
  expect(many.calls).toEqual({})
})

test("the advisor's consults are timed, the API's own and an agent's", () => {
  let r = applyAll(EMPTY, [{ kind: 'consult', at: T0 + 9, name: 'advisor', startedAt: T0, endedAt: T0 + 5000 }, { kind: 'consult', at: T0 + 9, name: 'advisor', startedAt: T0 }])
  expect(r.consults).toMatchObject({ count: 2, ms: 5000, untimed: 1, lastAt: T0, lastMs: undefined })
  r = applyAll(r, [{ kind: 'spawn', at: T0, id: 'a1', name: 'plan review', isAdvisor: true }, { kind: 'loop-start', at: T0, id: 'a1' }])
  expect(r.consults.running).toEqual({ a1: T0 })
  r = applyAll(r, [{ kind: 'loop-end', at: T0 + 2000, id: 'a1' }])
  expect(r.consults).toMatchObject({ count: 3, ms: 7000, running: {}, lastMs: 2000 })
  expect(r.agents).toEqual([])
  expect(['advisor', 'feature-dev:code-architect', 'architect_v2', 'Explore', 'architecture'].map(isAdvisor)).toEqual([true, true, true, false, false])
})

test('a call whose end nobody heard goes with its loop', () => {
  const r = applyAll(EMPTY, [
    { kind: 'turn-start', at: T0, turnId: 't1' },
    { kind: 'call-start', at: T0, id: 'mine', loop: '' },
    { kind: 'call-start', at: T0, id: 'theirs', loop: 'a1' },
    { kind: 'turn-end', at: T0, turnId: 't1', durationMs: 1, reason: 'aborted' },
  ])
  expect(r.calls).toEqual({ theirs: 'a1' })
  expect(applyAll(r, [{ kind: 'loop-end', at: T0, id: 'a1' }]).calls).toEqual({})
})

test('a call that was refused is told from one that ran and failed', () => {
  expect(outcomeOf({ deny: 'no' })).toBe('refused')
  expect(outcomeOf({ text: 'Permission denied' })).toBe('ran')
  const failed = (text: string) => outcomeOf({ isError: true, text })
  expect(failed("The user doesn't want to proceed with this tool use. The tool use was rejected")).toBe('refused')
  expect(failed('Permission to use Bash with command git push has been denied.')).toBe('refused')
  expect(failed('Permission for this action was denied by the Claude Code auto mode classifier. Reason: x')).toBe('refused')
  expect(failed('Exit code 1\ncat: /etc/x: Permission denied')).toBe('failed')
  expect(failed('')).toBe('failed')
})

test('the dots stand still unless work goes that way and things move', () => {
  const still = { frame: 7, isMoving: false }
  expect(dots(5, false, { frame: 2, isMoving: true })).toEqual({ before: '·····', lit: '', after: '' })
  expect(dots(5, true, still)).toEqual({ before: '····', lit: '●', after: '' })
  expect([5, 6, 7].map(frame => dots(5, true, { frame, isMoving: true }).before.length)).toEqual([0, 1, 2])
})
