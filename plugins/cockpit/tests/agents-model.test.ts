// The Agents tab's pure logic: cleaning, layout, the record, the cards and the
// timeline, each without a `$`.
import { describe, expect, test } from 'claude-code/testing'

import type { AgentsTabAgent, AgentsTabRecord } from '../types'
import { cardOf, coversOf, emptyLines, headNotes, lookOf, tokenParts, tokensBrief, totalsLines } from '../hooks/agents/cards'
import { labelWidth, nested, sharedLead, timeline } from '../hooks/agents/lanes'
import { cutLine, fit, flow, textOfLine, widthOfLine } from '../hooks/agents/lines'
import {
  EMPTY,
  MAX_AGENTS,
  MAX_RUNS,
  MAX_SPANS,
  activityOf,
  applyAll,
  figuresOf,
  isFoldDue,
  isFolded,
  ledgerOf,
  namesOf,
  ordered,
  runsOf,
  statusOf,
  timeOf,
  totalsOf,
} from '../hooks/agents/model'
import type { Facts, Op } from '../hooks/agents/model'
import { mask } from '../hooks/model'
import { cleanLines, cleanText, cutName, cutTo, effortText, shortModel, toolText, widthOf, wrapWords } from '../hooks/agents/text'

const STILL = { frame: 0, isMoving: false }
// Made up as the test runs, so no file holds a credential's shape.
const TOKEN = 'ghp' + '_' + 'x'.repeat(36)

const usage = (input: number, read: number, write: number, output: number) => ({
  input_tokens: input,
  cache_read_input_tokens: read,
  cache_creation_input_tokens: write,
  output_tokens: output,
})

const spawn = (id: string, at: number, extra: Partial<Extract<Op, { kind: 'spawn' }>> = {}): Op => ({
  kind: 'spawn',
  at,
  id,
  name: '',
  task: `task of ${id}`,
  type: 'Explore',
  origin: { kind: 'main' },
  isTeammate: false,
  isResume: false,
  ...extra,
})

const facts = (id: string, extra: Partial<Facts> = {}): Facts => ({
  id,
  name: '',
  task: `task of ${id}`,
  type: 'general-purpose',
  status: 'running',
  origin: { kind: 'main' },
  isTeammate: false,
  startTime: 0,
  label: '',
  ...extra,
})

const run = (ops: Op[], now = 1_000_000) => applyAll(EMPTY, ops, now)
const only = (r: AgentsTabRecord, id = 'a1') => r.agents.find(a => a.id === id) as AgentsTabAgent

describe('text', () => {
  test('what an agent says is covered for credentials and made plain, a few lines', () => {
    const lines = cleanLines(`# Found it\n\n**the key** is ${TOKEN}\x1b[31m red\n\u202eevil\nfour\nfive\nsix\nseven`, 3)
    // No escape, control, bidi or zero-width character is left, whatever plain() makes of the rest of a sequence.
    expect(lines).toHaveLength(3)
    expect(lines[0]).toBe('Found it')
    expect(lines[1]).toMatch(/^the key is … (?:\[31m )?red$/)
    expect(lines[2]).toBe('evil')
    expect(lines.join(' ')).not.toMatch(/ghp_|[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/)
  })

  test('a key block across lines is covered whole, before the text is split', () => {
    const block = ['-----BEGIN PRIVATE KEY-----', 'MIIEvQIBADANBgkqhkiG9w0BAQEFAASC', '-----END PRIVATE KEY-----'].join('\n')
    expect(cleanLines(`here:\n${block}\nafter`)).toEqual(['here:', '…', 'after'])
  })

  test('a tool is named with its input masked: Bash by mask, a token before the cut, MCP with no input at all', () => {
    expect(toolText('Bash', { command: 'API_KEY=s3cret npm test' })).toBe('Bash: API_KEY=… npm test')
    expect(toolText('Bash', { command: `curl -H "Authorization: token ${TOKEN}" https://api.github.com/user/repos?per_page=100` })).not.toMatch(/ghp_x/)
    expect(toolText('Read', { file_path: '/work/repo/src/auth/session.ts' })).toBe('Read: session.ts')
    expect(toolText('mcp__github__create_issue', { title: 'x', body: TOKEN })).toBe('github: create_issue')
    expect(toolText('\x1b]0;evil\x07Bash', { command: 'ls' })).not.toMatch(/\x1b|\x07/)
  })

  test('models and efforts read as a person says them', () => {
    expect(shortModel('claude-opus-4-5-20251101')).toBe('opus 4.5')
    expect(shortModel('claude-sonnet-4-20250514')).toBe('sonnet 4')
    expect(shortModel('claude-opus-5-5[1m]')).toBe('opus 5.5 1m')
    expect(shortModel('haiku')).toBe('haiku')
    expect(effortText('high')).toBe('high')
    expect(effortText(32_000)).toBe('32k budget')
    expect(effortText(undefined)).toBeUndefined()
  })

  test('wide characters take two cells, and a cut ends in an ellipsis within the width', () => {
    expect(widthOf('検索')).toBe(4)
    expect(widthOf('🔍a')).toBe(3)
    expect(cutTo('検索エージェント', 7)).toBe('検索エ…')
    expect(widthOf(cutTo('検索エージェント', 7))).toBeLessThanOrEqual(7)
    expect(cutTo('short', 10)).toBe('short')
    // Gone, or a space where it stood: plain() decides.
    expect(cleanText('a\u200bb\u0000c', 10)).toMatch(/^a ?b ?c$/)
  })

  test('words wrap into rows, and the last row says when more is left', () => {
    expect(wrapWords(['one two three four five six'], 9, 2)).toEqual(['one two', 'three…'])
    expect(wrapWords(['one two'], 20, 3)).toEqual(['one two'])
    expect(wrapWords(['a', 'b', 'c', 'd'], 10, 3)).toEqual(['a', 'b', 'c…'])
    // A word wider than a row is broken where the row ends, not cut.
    expect(wrapWords(['averyveryverylongword'], 8, 2)).toEqual(['averyver', 'yverylo…'])
  })
})

describe('lines', () => {
  test('what matters least gives way first: its short form, then itself; rank 0 stays', () => {
    const parts = [
      { line: [{ text: 'name' }], rank: 0, isFlexible: true, min: 4 },
      { line: [{ text: 'running' }], rank: 3 },
      { line: [{ text: 'took 1:24' }], short: [{ text: '1:24' }], rank: 1 },
    ]
    expect(textOfLine(fit(parts, 40))).toBe('name  running  took 1:24')
    expect(textOfLine(fit(parts, 21))).toBe('name  running  1:24')
    expect(textOfLine(fit(parts, 12))).toBe('name  1:24')
  })

  test('the flexible part is cut with an ellipsis and takes back the room left', () => {
    const name = { line: [{ text: 'a-very-long-agent-name' }], rank: 0, isFlexible: true, min: 6 }
    const time = { line: [{ text: '1:24' }], rank: 1 }
    const out = fit([name, time], 16)
    expect(textOfLine(out)).toBe('a-very-lo…  1:24')
    expect(widthOfLine(out)).toBe(16)
  })

  test('a glued part follows with no gap, and nothing is ever wider than asked', () => {
    const out = fit([{ line: [{ text: '▸ ◐ ' }], rank: 0 }, { line: [{ text: 'scout' }], rank: 0, isFlexible: true, isGlued: true }], 30)
    expect(textOfLine(out)).toBe('▸ ◐ scout')
    for (const width of [1, 3, 5, 8]) expect(widthOfLine(fit([{ line: [{ text: 'abcdefghij' }], rank: 0 }, { line: [{ text: 'klm' }], rank: 0 }], width))).toBeLessThanOrEqual(width)
    expect(textOfLine(cutLine([{ text: 'ab' }, { text: 'cd' }], 3))).toBe('ab…')
  })
})

describe('the record', () => {
  test('a run seen from its start: spawn, a request, a tool, its end and its report', () => {
    const r = run([
      spawn('a1', 100, { name: 'explore-auth', model: 'claude-opus-4-5' }),
      { kind: 'turn-start', at: 110, id: 'a1', turnId: 't1' },
      { kind: 'request-start', at: 120, id: 'a1', model: 'claude-opus-4-5', effort: 'high' },
      { kind: 'request-end', at: 900, id: 'a1', turnId: 't1', usage: usage(100, 9000, 500, 300), text: ['Looking at session.ts'] },
      { kind: 'tool-start', at: 910, id: 'a1', callId: 'c1', summary: 'Read: session.ts' },
      { kind: 'tool-end', at: 1500, id: 'a1', callId: 'c1' },
      { kind: 'turn-end', at: 2000, id: 'a1', turnId: 't1', reason: 'answer', text: ['Done.'], usage: usage(100, 9000, 500, 300) },
      { kind: 'report', at: 2010, id: 'a1', status: 'completed', text: ['Sessions expire in session.ts, line 40.'] },
    ])
    const a = only(r)
    expect(a).toMatchObject({ status: 'completed', isWhole: true, isConfirmed: true, effort: 'high', endedAt: 2000, runs: [{ start: 110, end: 2000 }] })
    // The turn's usage is not counted again: its request already was.
    expect(a.tokens).toEqual({ input: 100, cacheRead: 9000, cacheWrite: 500, output: 300, requests: 1, unreported: 0 })
    expect(a.spans.map(s => s.kind)).toEqual(['think', 'tool'])
    expect(a.report).toEqual(['Sessions expire in session.ts, line 40.'])
    expect(timeOf(a, 5000)).toEqual({ ms: 1890, kind: 'took', isAtMost: false })
  })

  test('a turn whose requests no step reported still counts its usage, once', () => {
    const r = run([spawn('a1', 0), { kind: 'turn-start', at: 0, id: 'a1', turnId: 't1' }, { kind: 'turn-end', at: 50, id: 'a1', turnId: 't1', reason: 'answer', text: [], usage: usage(1, 2, 3, 4) }])
    expect(only(r).tokens).toEqual({ input: 1, cacheRead: 2, cacheWrite: 3, output: 4, requests: 0, unreported: 0 })
    expect(figuresOf(only(r)).source).toBe('turns')
  })

  test('finished well, failed and stopped are three different ends', () => {
    const end = (reason: string) => only(run([spawn('a1', 0), { kind: 'turn-start', at: 0, id: 'a1', turnId: 't' }, { kind: 'turn-end', at: 9, id: 'a1', turnId: 't', reason, text: [] }]))
    expect(end('answer').status).toBe('completed')
    expect(end('aborted').status).toBe('stopped')
    expect(end('error')).toMatchObject({ status: 'failed', note: 'on an API error' })
    expect(end('refusal')).toMatchObject({ status: 'failed', note: 'refused by the model' })
    expect([lookOf('completed').look, lookOf('failed').look, lookOf('stopped').word]).toEqual(['done', 'error', 'stopped'])
  })

  test('one that fails before its first request has no figures and says so', () => {
    const r = run([spawn('a1', 0), { kind: 'report', at: 5, id: 'a1', status: 'failed', text: [] }])
    const a = only(r)
    expect(a.status).toBe('failed')
    expect(coversOf(a, figuresOf(a), false)).toBe('no requests made')
  })

  test('a resumed agent keeps its id and has a second run; its old report goes', () => {
    const r = run([
      spawn('a1', 0),
      { kind: 'turn-start', at: 0, id: 'a1', turnId: 't1' },
      { kind: 'turn-end', at: 10, id: 'a1', turnId: 't1', reason: 'answer', text: [] },
      { kind: 'report', at: 11, id: 'a1', status: 'completed', text: ['first'] },
      spawn('a1', 100, { isResume: true }),
      { kind: 'turn-start', at: 101, id: 'a1', turnId: 't2' },
    ])
    const a = only(r)
    expect(a).toMatchObject({ status: 'running', report: [], endedAt: undefined })
    expect(a.runs).toEqual([{ start: 0, end: 10 }, { start: 101 }])
    expect(timeOf(a, 150)).toEqual({ ms: 49, kind: 'live', isAtMost: false })
  })

  test('a teammate rests between turns instead of ending', () => {
    const r = run([spawn('a1', 0, { isTeammate: true }), { kind: 'turn-start', at: 0, id: 'a1', turnId: 't' }, { kind: 'turn-end', at: 9, id: 'a1', turnId: 't', reason: 'answer', text: [] }])
    expect(only(r)).toMatchObject({ status: 'idle', endedAt: undefined })
    expect(activityOf(only(r)).kind).toBe('idle')
  })

  test('the events of a loop no spawn named stay out of sight, and go after a while', () => {
    const r = run([{ kind: 'turn-start', at: 0, id: 'fork', turnId: 't' }], 1000)
    expect(r.agents).toHaveLength(1)
    expect(ordered(r)).toHaveLength(0)
    expect(applyAll(r, [], 11 * 60_000).agents).toHaveLength(0)
  })

  test('the list names an agent the cockpit never saw start: seen in part, /cost counting the rest', () => {
    const ledger = ledgerOf([usage(10, 1000, 0, 50), { model: 'claude-haiku-4-5', ...usage(5, 0, 0, 5) }])
    const r = run([{ kind: 'list', at: 5000, agents: [facts('a1', { startTime: 1000, ledger, label: 'Indexed 40 of 112 files' })] }])
    const a = only(r)
    expect(a).toMatchObject({ isWhole: false, isConfirmed: true, isListed: true, startedAt: 1000, seenAt: 5000, label: 'Indexed 40 of 112 files', runs: [{ start: 1000 }] })
    expect(figuresOf(a)).toMatchObject({ source: 'cost', tally: { input: 15, cacheRead: 1000, output: 55 } })
    expect(coversOf(a, figuresOf(a), true)).toMatch(/^all its requests, as \/cost counts them; seen from/)
  })

  test('a report already heard stands against a list that still says running', () => {
    const r = run([spawn('a1', 0), { kind: 'report', at: 10, id: 'a1', status: 'failed', text: ['broke'] }, { kind: 'list', at: 20, agents: [facts('a1')] }])
    expect(only(r).status).toBe('failed')
  })

  test('a list that lags behind the events does not undo them; a wait after the end is taken', () => {
    const base: Op[] = [spawn('a1', 0), { kind: 'turn-start', at: 1, id: 'a1', turnId: 't' }]
    expect(only(run([...base, { kind: 'list', at: 2, agents: [facts('a1', { status: 'pending' })] }])).status).toBe('running')
    const done: Op[] = [...base, { kind: 'turn-end', at: 5, id: 'a1', turnId: 't', reason: 'answer', text: [] }]
    expect(only(run([...done, { kind: 'list', at: 6, agents: [facts('a1', { status: 'running' })] }])).status).toBe('completed')
    expect(only(run([...done, { kind: 'list', at: 6, agents: [facts('a1', { status: 'waiting' })] }])).status).toBe('waiting')
  })

  test('the list ends a run the events missed, and one that leaves the list unseen is said to be unknown', () => {
    const ended = run([spawn('a1', 0), { kind: 'list', at: 10, agents: [facts('a1', { status: 'killed' })] }])
    expect(only(ended)).toMatchObject({ status: 'stopped', endedAt: 10 })
    const gone = run([spawn('a1', 0), { kind: 'list', at: 10, agents: [facts('a1')] }, { kind: 'list', at: 20, agents: [] }])
    expect(only(gone)).toMatchObject({ status: 'unknown', isListed: false, endedAt: 20 })
    expect(statusOf('nonsense')).toBe('unknown')
  })

  test('a wait the list reports becomes a span on the timeline', () => {
    const r = run([spawn('a1', 0), { kind: 'list', at: 10, agents: [facts('a1', { status: 'waiting' })] }, { kind: 'list', at: 50, agents: [facts('a1')] }])
    expect(only(r).spans).toEqual([{ kind: 'wait', start: 10, end: 50 }])
    expect(only(r).status).toBe('running')
    // One whose end fell between reads far apart reaches only as far as it was seen.
    const hidden = run([spawn('a1', 0), { kind: 'list', at: 1000, agents: [facts('a1', { status: 'waiting' })] }, { kind: 'list', at: 600_000, prevAt: 1000, agents: [facts('a1')] }])
    expect(only(hidden).spans).toEqual([{ kind: 'wait', start: 1000, end: 1000 }])
  })

  test('a failed list call is said, not shown as an empty list, and the next answer clears it', () => {
    const r = run([{ kind: 'list-failed', at: 0, why: 'no answer' }])
    expect(r.listWhy).toBe('no answer')
    expect(applyAll(r, [{ kind: 'list', at: 1, agents: [] }], 2).listWhy).toBe('')
  })

  test('past the cap the oldest finished agents go first, and the record says how many went', () => {
    const ops: Op[] = []
    for (let i = 0; i < MAX_AGENTS + 5; i++) {
      ops.push(spawn(`a${i}`, i))
      if (i < 10) ops.push({ kind: 'report', at: 100 + i, id: `a${i}`, status: 'completed', text: [] })
    }
    const r = run(ops)
    expect(r.agents).toHaveLength(MAX_AGENTS)
    expect(r.dropped).toBe(5)
    expect(r.agents.some(a => a.id === 'a0')).toBe(false)
    expect(r.agents.some(a => a.id === 'a64')).toBe(true)
  })

  test('running ones come first, by start; then the last to finish', () => {
    const r = run([spawn('old', 0), spawn('new', 5), spawn('done1', 1), spawn('done2', 2), { kind: 'report', at: 10, id: 'done1', status: 'completed', text: [] }, { kind: 'report', at: 20, id: 'done2', status: 'failed', text: [] }])
    expect(ordered(r).map(a => a.id)).toEqual(['old', 'new', 'done2', 'done1'])
  })

  test('two agents of one name are told apart by the order they started in', () => {
    const r = run([spawn('x', 5, { name: 'scout' }), spawn('y', 1, { name: 'scout' }), spawn('z', 3, { name: 'other' })])
    const names = namesOf(r.agents)
    expect([names.get('y'), names.get('x'), names.get('z')]).toEqual(['scout #1', 'scout #2', 'other'])
  })

  test('a finished card folds by itself after the wait; what the person chose holds', () => {
    const a = only(run([spawn('a1', 0), { kind: 'report', at: 1000, id: 'a1', status: 'completed', text: [] }]))
    expect(isFolded(a, undefined, 1000 + 29_000, 30_000)).toBe(false)
    expect(isFolded(a, undefined, 1000 + 30_000, 30_000)).toBe(true)
    expect(isFolded(a, false, 1000 + 99_000, 30_000)).toBe(false)
    expect(isFoldDue([a], {}, 1000 + 29_000, 30_000)).toBe(true)
    expect(isFoldDue([a], { a1: false }, 1000 + 29_000, 30_000)).toBe(false)
  })

  test('what it does now: a tool, a request under way, starting, or between steps', () => {
    const base = [spawn('a1', 0), { kind: 'turn-start', at: 0, id: 'a1', turnId: 't' } as Op]
    expect(activityOf(only(run(base))).kind).toBe('starting')
    expect(activityOf(only(run([...base, { kind: 'request-start', at: 1, id: 'a1' }])))).toEqual({ kind: 'think', since: 1 })
    const working = run([...base, { kind: 'tool-start', at: 2, id: 'a1', callId: 'c1', summary: 'Read: a.ts' }, { kind: 'tool-start', at: 3, id: 'a1', callId: 'c2', summary: 'Grep: x' }])
    expect(activityOf(only(working))).toEqual({ kind: 'tool', text: 'Grep: x', since: 3, more: 1 })
    expect(activityOf(only(run([...base, { kind: 'request-start', at: 1, id: 'a1' }, { kind: 'request-end', at: 2, id: 'a1', turnId: 't', text: [] }]))).kind).toBe('between')
  })

  test('totals add the figures the cards show, and say what they cover', () => {
    const r = run([
      spawn('a1', 0),
      { kind: 'turn-start', at: 0, id: 'a1', turnId: 't' },
      { kind: 'request-end', at: 1, id: 'a1', turnId: 't', usage: usage(10, 90, 0, 5), text: [] },
      { kind: 'list', at: 2, agents: [facts('a1'), facts('b1', { ledger: { input: 1, cacheRead: 9, cacheWrite: 0, output: 1 } })] },
    ])
    const t = totalsOf(ordered(r))
    expect(t).toMatchObject({ running: 2, requests: 1, byCost: 1, tally: { input: 11, cacheRead: 99, output: 6 } })
    expect(totalsLines(t, 200).map(textOfLine)).toEqual(['2 running · 0 done · in 110 · 90% cached · out 6 · 1 request; 1 agent by /cost'])
    expect(totalsLines(t, 28).map(textOfLine)[0]).toBe('2 running · 0 done')
  })
})

describe('cards and lanes', () => {
  const many = () => {
    const ops: Op[] = []
    for (let i = 0; i < 30; i++) {
      ops.push(spawn(`a${i}`, i * 1000, { name: i % 7 === 0 ? '検索エージェント 🔍 全文' : `agent-with-a-rather-long-name-${i}`, origin: i % 3 === 1 ? { kind: 'agent', id: `a${i - 1}` } : { kind: 'main' } }))
      ops.push({ kind: 'turn-start', at: i * 1000 + 10, id: `a${i}`, turnId: `t${i}` })
      ops.push({ kind: 'tool-start', at: i * 1000 + 20, id: `a${i}`, callId: `c${i}`, summary: `Bash: npm test -- --grep ${'x'.repeat(i)}` })
      if (i % 4 === 0) ops.push({ kind: 'report', at: i * 1000 + 900, id: `a${i}`, status: i % 8 ? 'completed' : 'failed', text: ['A report whose words run on past any width a pane may have, and then some more.'] })
    }
    return run(ops, 40_000)
  }

  test('no card line is ever wider than the pane, folded or open, from 28 columns up', () => {
    const r = many()
    const names = namesOf(r.agents)
    for (const width of [28, 33, 44, 60, 100, 140]) {
      for (const [row, agent] of ordered(r).entries()) {
        for (const isCardFolded of [true, false]) {
          const card = cardOf({ agent, name: names.get(agent.id) ?? '', names, now: 40_000, width, isFolded: isCardFolded, isInView: false, motion: STILL, row })
          for (const line of [card.head, ...card.body]) expect(widthOfLine(line)).toBeLessThanOrEqual(width)
        }
      }
    }
  })

  test('a folded card still says who, its state, what it does, its time and its tokens', () => {
    const r = run([spawn('a1', 0, { name: 'scout' }), { kind: 'turn-start', at: 0, id: 'a1', turnId: 't' }, { kind: 'request-end', at: 1, id: 'a1', turnId: 't', usage: usage(1000, 99_000, 0, 4200), text: [] }, { kind: 'tool-start', at: 2, id: 'a1', callId: 'c', summary: 'Read: session.ts' }])
    const head = textOfLine(cardOf({ agent: only(r), name: 'scout', names: new Map(), now: 65_000, width: 60, isFolded: true, isInView: false, motion: STILL, row: 0 }).head)
    expect(head).toBe('▸ ◐ scout  Read: session.ts  1:05  in 100k out 4.2k')
  })

  test('the timeline nests agents under their parent and keeps every lane within the width', () => {
    const r = many()
    const tree = nested(ordered(r))
    expect(tree.find(t => t.agent.id === 'a1')?.depth).toBe(1)
    expect(tree.findIndex(t => t.agent.id === 'a1')).toBe(tree.findIndex(t => t.agent.id === 'a0') + 1)
    for (const width of [28, 44, 60, 100]) {
      const lines = timeline({ agents: ordered(r), names: namesOf(r.agents), now: 40_000, width, rows: 60, motion: STILL })
      expect(lines).toHaveLength(2 + 30 + 1)
      for (const line of lines) expect(widthOfLine(line)).toBeLessThanOrEqual(width)
    }
  })

  test('thirty lanes in twelve rows: running ones stay, the rest share one lane that says how many', () => {
    const r = many()
    const lines = timeline({ agents: ordered(r), names: namesOf(r.agents), now: 40_000, width: 60, rows: 12, motion: STILL })
    expect(lines).toHaveLength(12)
    const labels = lines.slice(2, -1).map(l => textOfLine(l).slice(0, labelWidth(60)).trim())
    expect(labels.at(-1)).toMatch(/^\+\d+ more$/)
    const shown = Number(/\+(\d+)/.exec(labels.at(-1) ?? '')?.[1])
    expect(shown + labels.length - 1).toBe(30)
  })

  test('the words every lane starts with are left out, so narrow lanes can be told apart', () => {
    expect(sharedLead(['shard 5 of the suite', 'shard 7 of the suite'])).toBe('shard ')
    expect(sharedLead(['scout', 'scout #2'])).toBe('')
    expect(sharedLead(['a b c', 'a b'])).toBe('a ')
    expect(sharedLead(['only'])).toBe('')
    const r = run([spawn('a1', 0, { name: 'shard 5 of the suite' }), spawn('a2', 1, { name: 'shard 7 of the suite' })])
    const lanes = timeline({ agents: ordered(r), names: namesOf(r.agents), now: 20_000, width: 28, rows: 10, motion: STILL }).slice(2, 4).map(textOfLine)
    expect(lanes.map(l => l.slice(0, 8))).toEqual(['5 of th…', '7 of th…'])
  })

  test('the axis reads real times, and "now" while something runs', () => {
    const r = run([spawn('a1', 0), { kind: 'turn-start', at: 0, id: 'a1', turnId: 't' }])
    const [top, rule] = timeline({ agents: ordered(r), names: namesOf(r.agents), now: 125_000, width: 60, rows: 10, motion: STILL }).map(textOfLine)
    expect(top).toMatch(/^last 2:05 +\d\d:\d\d:\d\d .* \d\d:\d\d:\d\d .*now$/)
    expect(rule).toMatch(/^ +├─+┼─+┤$/)
    // Once nothing runs, the axis ends where the last agent did.
    const over = run([spawn('a1', 0), { kind: 'turn-start', at: 0, id: 'a1', turnId: 't' }, { kind: 'turn-end', at: 60_000, id: 'a1', turnId: 't', reason: 'answer', text: [] }])
    const [overTop] = timeline({ agents: ordered(over), names: namesOf(over.agents), now: 500_000, width: 60, rows: 10, motion: STILL }).map(textOfLine)
    expect(overTop).toMatch(/^over 1:00 .*\d\d:\d\d:\d\d$/)
  })

  test('a legend too narrow for every sign keeps the ones its lanes hold, and all of them where there is room', () => {
    const r = run([spawn('a1', 0), { kind: 'turn-start', at: 0, id: 'a1', turnId: 't' }, { kind: 'tool-start', at: 1000, id: 'a1', callId: 'c', summary: 'Read: a.ts' }, { kind: 'tool-end', at: 5000, id: 'a1', callId: 'c' }])
    const legendAt = (width: number) => textOfLine(timeline({ agents: ordered(r), names: namesOf(r.agents), now: 10_000, width, rows: 10, motion: STILL }).at(-1) ?? [])
    expect(legendAt(28)).toBe('━ tool  · between')
    expect(legendAt(60)).toBe('━ tool  ╌ thinking  ┄ waiting  · between')
  })
})

// ── what a hunt for faults found, each fixed and kept so ──

const card = (agent: AgentsTabAgent, width: number, now: number, isCardFolded = false, name = agent.name || agent.id) =>
  cardOf({ agent, name, names: new Map(), now, width, isFolded: isCardFolded, isInView: false, motion: STILL, row: 0 })
const bodyText = (c: ReturnType<typeof cardOf>) => c.body.map(textOfLine).join('\n')

describe('what the list says, and when it says it', () => {
  test('a list asked before a resume says nothing of the new run, though it answers after it', () => {
    const r = run([
      spawn('a1', 0),
      { kind: 'turn-start', at: 1, id: 'a1', turnId: 't1' },
      { kind: 'turn-end', at: 5, id: 'a1', turnId: 't1', reason: 'answer', text: [] },
      spawn('a1', 100, { isResume: true }),
      { kind: 'turn-start', at: 101, id: 'a1', turnId: 't2' },
      { kind: 'list', at: 102, askedAt: 90, prevAt: 0, agents: [facts('a1', { status: 'completed' })] },
    ])
    expect(only(r)).toMatchObject({ status: 'running', endedAt: undefined })
    // The next read, asked after the resume, is taken.
    const next = applyAll(r, [{ kind: 'list', at: 1102, askedAt: 1101, prevAt: 102, agents: [facts('a1', { status: 'running' })] }], 1102)
    expect(only(next).status).toBe('running')
  })

  test('an event of its loop puts an agent a lagging list called done back to running, its run open again', () => {
    const r = run([
      spawn('a1', 0),
      { kind: 'turn-start', at: 1, id: 'a1', turnId: 't1' },
      { kind: 'list', at: 10, askedAt: 9, prevAt: 8, agents: [facts('a1', { status: 'completed' })] },
      { kind: 'request-start', at: 11, id: 'a1' },
    ])
    expect(only(r)).toMatchObject({ status: 'running', endedAt: undefined, runs: [{ start: 1 }] })
    expect(activityOf(only(r)).kind).toBe('think')
    // A tool's start does the same for one the list stopped listing.
    const gone = run([spawn('a1', 0), { kind: 'list', at: 10, agents: [facts('a1')] }, { kind: 'list', at: 20, prevAt: 10, agents: [] }, { kind: 'tool-start', at: 21, id: 'a1', callId: 'c', summary: 'Read: a.ts' }])
    expect(only(gone)).toMatchObject({ status: 'running', note: undefined })
  })

  test('a list that ends a resumed run while it lags is taken back by a later read that says it runs, or by an event after it', () => {
    const resumed: Op[] = [
      spawn('a1', 0),
      { kind: 'turn-start', at: 1, id: 'a1', turnId: 't1' },
      { kind: 'turn-end', at: 5, id: 'a1', turnId: 't1', reason: 'answer', text: [] },
      spawn('a1', 100, { isResume: true }),
      { kind: 'turn-start', at: 101, id: 'a1', turnId: 't2' },
      // Asked after the resume, and still lagging.
      { kind: 'list', at: 2000, askedAt: 1999, prevAt: 1000, agents: [facts('a1', { status: 'completed' })] },
    ]
    expect(only(run(resumed))).toMatchObject({ status: 'completed', listEndAsked: 1999 })
    // A request starts: the run it ended opens again.
    const asking = run([...resumed, { kind: 'request-start', at: 2100, id: 'a1' }])
    expect(only(asking)).toMatchObject({ status: 'running', runs: [{ start: 1, end: 5 }, { start: 101 }] })
    // While the tab's own hooks are inside the request, a list that lags still ends nothing.
    const lagging = applyAll(asking, [{ kind: 'list', at: 3000, askedAt: 2999, prevAt: 2000, agents: [facts('a1', { status: 'completed' })] }], 3000)
    expect(only(lagging).status).toBe('running')
    // A list that goes on saying so for longer than a lag lasts is believed.
    const stuck = applyAll(lagging, [{ kind: 'list', at: 13_500, askedAt: 13_499, prevAt: 3000, agents: [facts('a1', { status: 'completed' })] }], 13_500)
    expect(only(stuck)).toMatchObject({ status: 'completed', requestSince: undefined })
    // One that says it runs between starts the wait over.
    const between = applyAll(lagging, [
      { kind: 'list', at: 9000, askedAt: 8999, prevAt: 3000, agents: [facts('a1', { status: 'running' })] },
      { kind: 'list', at: 13_500, askedAt: 13_499, prevAt: 9000, agents: [facts('a1', { status: 'completed' })] },
    ], 13_500)
    expect(only(between).status).toBe('running')
    // Once it is over, a lagging list ends the run again, and a later read that says it runs takes that back.
    const over = applyAll(lagging, [
      { kind: 'request-end', at: 3500, id: 'a1', turnId: 't2', usage: usage(1, 2, 0, 3), text: [] },
      { kind: 'list', at: 4000, askedAt: 3999, prevAt: 3000, agents: [facts('a1', { status: 'completed' })] },
    ], 4000)
    expect(only(over).status).toBe('completed')
    const back = applyAll(over, [{ kind: 'list', at: 5000, askedAt: 4999, prevAt: 4000, agents: [facts('a1', { status: 'running' })] }], 5000)
    expect(only(back)).toMatchObject({ status: 'running', endedAt: undefined, runs: [{ start: 1, end: 5 }, { start: 101 }] })
    // So does any word of its loop heard after that read was asked.
    const said = applyAll(over, [{ kind: 'said', at: 4100, id: 'a1', text: ['Still on it.'] }], 4100)
    expect(only(said)).toMatchObject({ status: 'running', text: ['Still on it.'] })
    // A read asked before the latest event says older news, and is not taken.
    const older = applyAll(asking, [{ kind: 'request-end', at: 2200, id: 'a1', turnId: 't2', usage: usage(1, 2, 0, 3), text: [] }, { kind: 'list', at: 2600, askedAt: 2150, prevAt: 2000, agents: [facts('a1', { status: 'completed' })] }], 2600)
    expect(only(older).status).toBe('running')
    // An end its events said stands against a read that says it runs.
    const done = applyAll(over, [{ kind: 'turn-end', at: 4500, id: 'a1', turnId: 't2', reason: 'answer', text: [] }, { kind: 'list', at: 6000, askedAt: 5999, prevAt: 5000, agents: [facts('a1', { status: 'running' })] }], 6000)
    expect(only(done)).toMatchObject({ status: 'completed', listEndAsked: undefined, endedAt: 4500, runs: [{ start: 1, end: 5 }, { start: 101, end: 4500 }] })
  })

  test('an agent first met already over says when it was known to be over, and how long it took at most', () => {
    const r = run([{ kind: 'list', at: 901_000, prevAt: 0, agents: [facts('old', { status: 'completed', startTime: 1000 })] }])
    const a = only(r, 'old')
    expect(a).toMatchObject({ status: 'completed', isEndUnseen: true, endedAt: 901_000, aliveUntil: 1000 })
    expect(timeOf(a, 901_000)).toEqual({ ms: 900_000, kind: 'took', isAtMost: true })
    expect(textOfLine(card(a, 80, 901_000).head)).toMatch(/done  took ≤15:00$/)
    expect(bodyText(card(a, 80, 901_000))).toMatch(/^ +ended unseen, by \d\d:\d\d:\d\d$/m)
    expect(bodyText(card(a, 80, 901_000))).not.toMatch(/ended \d\d:/)
    // The time it can't account for is drawn as not seen, and the legend says what ~ is.
    const lines = timeline({ agents: [a], names: new Map([['old', 'old']]), now: 901_000, width: 60, rows: 6, motion: STILL }).map(textOfLine)
    expect(lines[2]).toMatch(/^old +~+✓$/)
    expect(lines.at(-1)).toMatch(/~ not seen/)
  })

  test('a run the list ends within moments of the read before says when it ended', () => {
    const r = run([
      spawn('a1', 0),
      { kind: 'turn-start', at: 0, id: 'a1', turnId: 't' },
      { kind: 'list', at: 5000, prevAt: 4000, agents: [facts('a1')] },
      { kind: 'list', at: 6000, prevAt: 5000, agents: [facts('a1', { status: 'failed' })] },
    ])
    expect(only(r)).toMatchObject({ status: 'failed', endedAt: 6000 })
    expect(only(r).isEndUnseen).toBeUndefined()
    expect(bodyText(card(only(r), 80, 7000))).toMatch(/^ +ended \d\d:\d\d:\d\d$/m)
  })

  test('one that left the list long after it was last heard of left by then, and how it ended was not seen', () => {
    const r = run([spawn('a1', 0), { kind: 'turn-start', at: 0, id: 'a1', turnId: 't' }, { kind: 'list', at: 1000, agents: [facts('a1')] }, { kind: 'list', at: 600_000, prevAt: 1000, agents: [] }])
    const a = only(r)
    expect(a).toMatchObject({ status: 'unknown', isEndUnseen: true, aliveUntil: 1000, endedAt: 600_000, note: 'how it ended was not seen' })
    const body = bodyText(card(a, 80, 600_000))
    expect(body).toMatch(/left the agent list by \d\d:\d\d:\d\d/)
    expect(body).toMatch(/how it ended was not seen/)
    expect(textOfLine(card(a, 80, 600_000).head)).toMatch(/end unseen  took ≤10:00$/)
  })

  test('a wait first seen long after anything was heard has lasted at least so long; one seen at once, exactly', () => {
    const base: Op[] = [spawn('a1', 0), { kind: 'turn-start', at: 0, id: 'a1', turnId: 't' }]
    const late = only(run([...base, { kind: 'list', at: 600_000, prevAt: 0, agents: [facts('a1', { status: 'waiting' })] }]))
    expect(late).toMatchObject({ status: 'waiting', waitSince: 600_000, isWaitUnseen: true })
    expect(bodyText(card(late, 80, 602_000))).toMatch(/^ +waiting  ≥2s$/m)
    const prompt = only(run([...base, { kind: 'list', at: 1000, agents: [facts('a1')] }, { kind: 'list', at: 2000, prevAt: 1000, agents: [facts('a1', { status: 'waiting' })] }]))
    expect(prompt.isWaitUnseen).toBeUndefined()
    expect(bodyText(card(prompt, 80, 4000))).toMatch(/^ +waiting  2s$/m)
  })
})

describe('a long agent', () => {
  test('eighty rounds of thinking and tools keep their shape: the oldest go into a coarse history, none drawn as between', () => {
    const ops: Op[] = [spawn('a1', 0, { name: 'explore' }), { kind: 'turn-start', at: 0, id: 'a1', turnId: 't' }]
    let t = 0
    for (let i = 0; i < 80; i++) {
      ops.push({ kind: 'request-start', at: t, id: 'a1' }, { kind: 'request-end', at: t + 2000, id: 'a1', turnId: 't', usage: usage(1, 1, 0, 1), text: [] })
      ops.push({ kind: 'tool-start', at: t + 2000, id: 'a1', callId: `c${i}`, summary: 'Read: x' }, { kind: 'tool-end', at: t + 5000, id: 'a1', callId: `c${i}` })
      t += 6000
    }
    const a = only(run(ops))
    expect(a.spans.length).toBeLessThanOrEqual(MAX_SPANS)
    expect(a.history?.cells).toMatch(/4/)
    for (const width of [48, 80, 140]) {
      const lane = textOfLine(timeline({ agents: [a], names: new Map([['a1', 'explore']]), now: t, width, rows: 6, motion: STILL })[2] ?? [])
      // Busy all through, as it was: never a stretch of between wider than its gaps.
      expect(lane.slice(labelWidth(width))).not.toMatch(/·{2,}/)
    }
  })

  test('a teammate with many turns keeps them all in its time and its count of runs', () => {
    const ops: Op[] = [spawn('m', 0, { isTeammate: true })]
    for (let i = 0; i < 20; i++) ops.push({ kind: 'turn-start', at: i * 10_000, id: 'm', turnId: `t${i}` }, { kind: 'turn-end', at: i * 10_000 + 4000, id: 'm', turnId: `t${i}`, reason: 'answer', text: [] })
    const a = only(run(ops), 'm')
    expect(a.runs.length).toBeLessThanOrEqual(MAX_RUNS)
    expect(runsOf(a)).toBe(20)
    expect(timeOf(a, 300_000)).toEqual({ ms: 80_000, kind: 'ran', isAtMost: false })
    expect(textOfLine(card(a, 80, 300_000).head)).toMatch(/idle  ran 1:20  20 runs$/)
  })
})

describe('requests that reported no usage', () => {
  test('a failed or stopped request is counted as made, and the card says no usage was reported', () => {
    const r = run([
      spawn('a1', 0),
      { kind: 'turn-start', at: 0, id: 'a1', turnId: 't' },
      { kind: 'request-start', at: 1, id: 'a1' },
      { kind: 'request-end', at: 2, id: 'a1', turnId: 't', usage: undefined, text: [] },
      { kind: 'turn-end', at: 3, id: 'a1', turnId: 't', reason: 'error', text: [] },
    ])
    const a = only(r)
    expect(a.tokens).toMatchObject({ requests: 0, unreported: 1 })
    expect(coversOf(a, figuresOf(a), false)).toBe('1 request, no usage reported')
    expect(textOfLine(tokensBrief(a, figuresOf(a)).line)).toBe('no usage reported')
    expect(totalsLines(totalsOf([a]), 80).map(textOfLine)).toEqual(['0 running · 0 done · 1 failed · no usage reported · 1 request with no usage'])
  })

  test('figures /cost gave count no requests of the cockpit’s own, and the totals say whose they are', () => {
    const r = run([{ kind: 'list', at: 1, agents: [facts('b1', { ledger: { input: 1000, cacheRead: 40_000, cacheWrite: 0, output: 900 } }), facts('b2', { startTime: 1 })] }])
    const lines = totalsLines(totalsOf(ordered(r)), 200).map(textOfLine).join('\n')
    expect(lines).not.toMatch(/0 requests/)
    expect(lines).toMatch(/1 agent by \/cost, 1 seen in part$/)
  })

  test('the cached share is of all a request read, cache writes included', () => {
    const parts = tokenParts({ input: 100, cacheRead: 6000, cacheWrite: 3900, output: 10 })
    expect(parts.map(p => textOfLine(p.line))).toEqual(['in 10k', '60% cached', 'out 10'])
  })
})

describe('teammates and counts', () => {
  test('a teammate whose turn failed rests, says how its last turn went, and has run, not taken, its time', () => {
    const r = run([spawn('m', 0, { isTeammate: true, name: 'mate' }), { kind: 'turn-start', at: 0, id: 'm', turnId: 't' }, { kind: 'turn-end', at: 4000, id: 'm', turnId: 't', reason: 'error', text: [] }])
    const a = only(r, 'm')
    expect(a).toMatchObject({ status: 'idle', note: 'its last turn ended on an API error', isNoteError: true })
    expect(textOfLine(card(a, 60, 60_000).head)).toBe('▾ ○ mate  idle  ran 4s')
    expect(card(a, 60, 60_000).body.map(textOfLine)).toContain('    its last turn ended on an API error')
    // Its next turn starts with nothing of the last one's end.
    expect(only(applyAll(r, [{ kind: 'turn-start', at: 70_000, id: 'm', turnId: 't2' }], 70_000), 'm').note).toBeUndefined()
    // Seen only by the list, idle, with no run seen: no time, rather than one that grows.
    const listed = only(run([{ kind: 'list', at: 60_000, agents: [facts('r', { name: 'reviewer', status: 'idle', isTeammate: true, startTime: 1000 })] }]), 'r')
    expect(timeOf(listed, 120_000).ms).toBeUndefined()
    expect(textOfLine(card(listed, 48, 120_000, true).head)).toBe('▸ ○ reviewer  idle  tokens not seen')
  })

  test('every state with an agent in it is counted, on as many lines as it takes, at any width', () => {
    const ops: Op[] = [
      spawn('run', 0),
      { kind: 'turn-start', at: 0, id: 'run', turnId: 't' },
      spawn('mate', 1, { isTeammate: true }),
      { kind: 'turn-start', at: 1, id: 'mate', turnId: 't' },
      { kind: 'turn-end', at: 2, id: 'mate', turnId: 't', reason: 'answer', text: [] },
      spawn('bad', 2),
      { kind: 'report', at: 3, id: 'bad', status: 'failed', text: [] },
      spawn('halt', 3),
      { kind: 'report', at: 4, id: 'halt', status: 'stopped', text: [] },
      { kind: 'list', at: 5, agents: [facts('hold', { status: 'waiting' }), facts('queued', { status: 'pending' })] },
    ]
    const t = totalsOf(ordered(run(ops)))
    expect(t).toMatchObject({ running: 1, waiting: 1, pending: 1, idle: 1, done: 0, failed: 1, stopped: 1 })
    for (const width of [28, 36, 48, 80]) {
      const lines = totalsLines(t, width).map(textOfLine)
      for (const line of lines) expect(widthOf(line)).toBeLessThanOrEqual(width)
      const counted = [...lines.join(' · ').matchAll(/(\d+) /g)].reduce((n, m) => n + Number(m[1]), 0)
      expect(counted).toBe(6)
      expect(lines.join(' ')).toMatch(/1 (?:idle)/)
    }
    expect(flow([{ line: [{ text: 'abcd' }], rank: 0 }, { line: [{ text: 'efgh' }], rank: 0 }], 6, [{ text: ' · ' }]).map(textOfLine)).toEqual(['abcd', 'efgh'])
  })

  test('with the list failing and no agent the tab says so; with running only, those not running are hidden', () => {
    expect(emptyLines('unlisted', 0, 1000, 80).map(textOfLine)).toEqual([expect.stringMatching(/^No subagents seen since \d\d:\d\d:\d\d\.$/), 'The agent list could not be read, so any that began before may be missing.'])
    expect(emptyLines('none-running', 2, 0, 80).map(textOfLine)).toEqual(['None running now.', '2 agents not running are hidden: r shows them.'])
    // The list's reason is wrapped, not cut.
    for (const width of [28, 40]) expect(headNotes('no implementation for agent.list in this host', 0, width).map(textOfLine).join(' ')).toBe('agent list: no implementation for agent.list in this host')
  })
})

describe('commands and text', () => {
  test('a command shows no part of a bearer token, a mysql or sshpass password, or curl’s user password', () => {
    const secret = 'abcdef' + '0123456789abcdef'
    const pass = 'Hunter' + '2xyz'
    expect(toolText('Bash', { command: `curl -H "Authorization: Bearer ${secret}" https://api.x.io` })).not.toMatch(/abcdef|0123/)
    expect(toolText('Bash', { command: `curl -H "X-Api-Key: ${secret}" https://api.x.io` })).not.toMatch(/abcdef|0123/)
    expect(toolText('Bash', { command: `mysql -u root -p${pass} shop` })).toBe('Bash: mysql -u root -p… shop')
    expect(toolText('Bash', { command: `sshpass -p ${pass} ssh root@10.0.0.1` })).toBe('Bash: sshpass -p … ssh root@10.0.0.1')
    expect(toolText('Bash', { command: `curl -u admin:${pass} https://x.io` })).toBe('Bash: curl -u admin:… https://x.io')
    // A -p that is no password is left alone.
    expect(toolText('Bash', { command: 'mkdir -p build/out && ssh -p 2222 host' })).toBe('Bash: mkdir -p build/out && ssh -p 2222 host')
  })

  // Made up as the test runs, in the forms an earlier masker let through.
  const S = ['Zq7', 'Lm2', 'Rt9'].join('')
  const shown = (command: string) => toolText('Bash', { command })

  test('a password is covered to the end of its shell word: quotes, spaces, bars and semicolons in it, flags joined', () => {
    expect(shown(`sshpass -p 'a ${S}' ssh box`)).toBe('Bash: sshpass -p … ssh box')
    expect(shown(`sshpass -p "a|${S}" ssh box`)).toBe('Bash: sshpass -p … ssh box')
    // The Band's mask() covers the word after a joined -p too: only the start is held to.
    expect(shown(`sshpass -f pw -p'a;${S}' ssh box`)).toMatch(/^Bash: sshpass -f pw -p'…' /)
    expect(shown(`sshpass -f pw -p'a;${S}' ssh box`)).not.toContain(S)
    expect(shown(`mysql -p'a;${S}' db`)).toBe("Bash: mysql -p'…' db")
    expect(shown(`mysql -p'a ${S}' db`)).toBe("Bash: mysql -p'…' db")
    expect(shown(`mysql -p"${S}" db`)).toBe('Bash: mysql -p"…" db')
    expect(shown(`curl -su me:${S} x`)).toBe('Bash: curl -su me:… x')
    expect(shown(`curl -u 'me:a ${S}' x`)).toBe("Bash: curl -u 'me:…' x")
    expect(shown(`curl --user="me:a ${S}" x`)).toBe('Bash: curl --user="me:…" x')
    expect(shown(`curl -u'me:${S}' x`)).toBe("Bash: curl -u'me:…' x")
    // A program named in another case is the same program on this Mac.
    expect(shown(`/usr/bin/SSHPASS -p ${S} ssh box`)).toBe('Bash: /usr/bin/SSHPASS -p … ssh box')
    expect(shown(`MySQL -p${S} db`)).toBe('Bash: MySQL -p… db')
    // The program named once as a name and once as itself.
    expect(shown(`env -u SSHPASS sshpass -p ${S} ssh box`)).not.toContain(S)
    // The command sshpass runs keeps its own -p: the rules here cover it only where mask() does.
    const port = `sshpass -p ${S} ssh -p 2222 box`
    expect(shown(port)).toMatch(/^Bash: sshpass -p … ssh -p /)
    expect(shown(port).includes('2222')).toBe(mask(port).includes('2222'))
    // A user with no password, and a -u that holds none, stay as they are.
    expect(shown('git push -u origin main')).toBe('Bash: git push -u origin main')
    expect(shown('curl -u me https://x.io')).toBe('Bash: curl -u me https://x.io')
  })

  test('an Authorization or Cookie header is covered to its end, whatever its scheme and the quotes in it', () => {
    expect(shown(`curl -H "Authorization: Custom ${S}" x`)).toBe('Bash: curl -H "Authorization: …" x')
    expect(shown(`curl -H "Authorization: AWS4-HMAC-SHA256 Credential=me/x, SignedHeaders=host, Signature=${S}" x`)).toBe('Bash: curl -H "Authorization: …" x')
    expect(shown(`curl -H 'Authorization: Digest username="me", response="${S}"' x`)).toBe("Bash: curl -H 'Authorization: …' x")
    expect(shown(`curl -H "Cookie: theme=dark; session=${S}" x`)).toBe('Bash: curl -H "Cookie: …" x')
    expect(shown(`curl -H "Proxy-Authorization: Basic ${S}" x`)).toBe('Bash: curl -H "Proxy-Authorization: …" x')
    // A quote that ends before the header does: the header is the whole word.
    expect(shown(`curl -H "Authorization: Bearer "${S} x`)).toBe('Bash: curl -H "Authorization: …" x')
    expect(shown(`curl -H 'X-Api-Key: '${S} x`)).toBe("Bash: curl -H 'X-Api-Key: '… x")
    // A header on a line of its own, as a heredoc holds it.
    expect(shown(`cat > req <<EOF\nAuthorization: Custom ${S}\nEOF`)).toBe('Bash: cat > req <<EOF Authorization: … EOF')
    // An empty header, which curl takes as "send none", covers nothing after it.
    expect(shown('curl -H "Authorization:" https://x.io')).toBe('Bash: curl -H "Authorization:" https://x.io')
  })

  test('a command of any length is named at once: only its opening is read, and a quote it leaves open covers more', () => {
    const started = performance.now()
    for (const filler of ['$('.repeat(500_000), '"\'' .repeat(500_000), 'a '.repeat(500_000)]) expect(shown(`sshpass -p 'x ${S} ${filler}'`)).not.toContain(S)
    expect(performance.now() - started).toBeLessThan(2000)
  })

  test('mask() reads the whole command before any rule here changes it, and a card hides at least what it hides', () => {
    const forms = [
      `cli --token ${S} run`,
      `API_KEY=${S} npm start`,
      `psql postgres://me:${S}@db/x`,
      `sshpass -p 'a ${S}' ssh box`,
      `curl -u 'me:a ${S}' x`,
      `mysql -p'a;${S}' db`,
      // A rule here that ran first would take the flag mask() reads across the space.
      `curl -u me:--password ${S} x`,
      `cli --password "a ${S}" && sshpass -p 'b ${S}' ssh box`,
    ]
    for (const command of forms) {
      if (!mask(command).includes(S)) expect(shown(command)).not.toContain(S)
    }
  })

  test('the emoji agents write most take two cells, and so does a character asked to be an emoji', () => {
    for (const ch of ['✅', '❌', '✨', '⚡', '⭐', '⏳', '🟢', '🔥', '⌛']) expect(widthOf(ch)).toBe(2)
    expect(widthOf('❤\ufe0f')).toBe(2)
    expect(widthOf('❤')).toBe(1)
    expect(widthOf('e\u0301')).toBe(1)
    expect(widthOf('✅ All tests pass')).toBe(17)
    expect(cutTo('✅✅✅', 5)).toBe('✅✅…')
    expect(cutTo('a❤\ufe0fb', 3)).toBe('a…')
  })

  test('a card or a lane named with emoji is no wider than the pane, measured apart from widthOf', () => {
    // A count of its own: these are two cells; everything else drawn here, one.
    const WIDE = new Set([...'✅❌✨⚡'].map(c => c.codePointAt(0)))
    const cells = (s: string) => [...s].reduce((n, c) => n + (WIDE.has(c.codePointAt(0)) ? 2 : 1), 0)
    const r = run([
      spawn('a1', 0, { name: '✅ verify the release notes and changelog' }),
      { kind: 'turn-start', at: 0, id: 'a1', turnId: 't' },
      { kind: 'said', at: 1, id: 'a1', text: ['✅ All 42 tests pass now ✅ and ❌ 0 fail; ✨ done. And more words after them.'] },
      spawn('a2', 1, { name: '⚡ fast lint pass over everything here' }),
      { kind: 'turn-start', at: 1, id: 'a2', turnId: 't' },
    ])
    for (const width of [28, 36, 48, 60, 80]) {
      for (const a of ordered(r)) for (const isCardFolded of [true, false]) for (const line of [card(a, width, 60_000, isCardFolded).head, ...card(a, width, 60_000, isCardFolded).body]) expect(cells(textOfLine(line))).toBeLessThanOrEqual(width)
      for (const line of timeline({ agents: ordered(r), names: namesOf(r.agents), now: 60_000, width, rows: 10, motion: STILL })) expect(cells(textOfLine(line))).toBeLessThanOrEqual(width)
    }
  })

  test('a message in a language written without spaces fills its rows', () => {
    const ja = '検索結果は三件です。認証の期限切れはsession.tsの中にあり、秒とミリ秒を比べています。テストで確かめます。'
    for (const width of [22, 30, 42]) {
      const rows = wrapWords([ja], width, 3)
      expect(rows).toHaveLength(3)
      for (const row of rows) expect(widthOf(row)).toBeLessThanOrEqual(width)
    }
  })

  test('a name cut short never leaves half an emoji behind', () => {
    const LONE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/
    for (const max of [10, 47, 48, 49]) expect(cleanText('🔥'.repeat(30), max)).not.toMatch(LONE)
    expect(cleanLines('🔥'.repeat(200), 1, 41)[0]).not.toMatch(LONE)
    expect(toolText('Read', { file_path: `/w/${'🔥'.repeat(40)}.ts` })).not.toMatch(LONE)
    expect(cleanText('🔥'.repeat(30), 10)).toBe(`${'🔥'.repeat(9)}…`)
  })
})

describe('laying out', () => {
  test('a folded card says tokens it never saw are not seen, marks figures seen in part, and keeps 0/0 for a true zero', () => {
    const brief = (a: AgentsTabAgent) => tokensBrief(a, figuresOf(a))
    const partial = only(run([{ kind: 'list', at: 60_000, agents: [facts('a1', { startTime: 1000 })] }]))
    expect(textOfLine(brief(partial).line)).toBe('tokens not seen')
    expect(textOfLine(brief(partial).short ?? [])).toBe('?/?')
    const inPart = only(run([{ kind: 'list', at: 60_000, agents: [facts('a1', { startTime: 1000 })] }, { kind: 'request-end', at: 61_000, id: 'a1', turnId: 't', usage: usage(100, 9900, 0, 250), text: [] }]))
    expect(textOfLine(brief(inPart).line)).toBe('in 10k+ out 250+')
    const none = only(run([spawn('a1', 0), { kind: 'turn-start', at: 0, id: 'a1', turnId: 't' }, { kind: 'turn-end', at: 3000, id: 'a1', turnId: 't', reason: 'answer', text: [] }]))
    expect(textOfLine(brief(none).line)).toBe('no requests')
    const fresh = only(run([spawn('a1', 0), { kind: 'turn-start', at: 0, id: 'a1', turnId: 't' }]))
    expect([textOfLine(brief(fresh).line), textOfLine(brief(fresh).short ?? [])]).toEqual(['no tokens yet', '0/0'])
  })

  test('why a run ended stays on its open card at every width', () => {
    const r = run([spawn('a1', 0, { name: 'refused one' }), { kind: 'turn-start', at: 0, id: 'a1', turnId: 't' }, { kind: 'turn-end', at: 3000, id: 'a1', turnId: 't', reason: 'refusal', text: [] }])
    for (const width of [28, 36, 48]) {
      const body = bodyText(card(only(r), width, 9000))
      expect(body).toMatch(/refused by the model/)
      expect(body).toMatch(/ended \d\d:\d\d:\d\d/)
    }
  })

  test('a time that grows moves nothing after it until it gains a place, and the folded tokens keep one form at a width', () => {
    const base: Op[] = [spawn('a1', 0, { name: 'grower' }), { kind: 'turn-start', at: 0, id: 'a1', turnId: 't' }, { kind: 'tool-start', at: 0, id: 'a1', callId: 'c', summary: 'Bash: npx vitest run src/auth/session.test.ts' }]
    const toolLine = (now: number) => card(only(run(base)), 36, now).body.map(textOfLine).find(l => l.includes('Bash'))?.replace(/\s+\S+$/, '')
    expect(toolLine(5000)).toBe(toolLine(59_000))
    expect(toolLine(60_000)).toBe(toolLine(599_000))
    const grown = (n: number) => textOfLine(card(only(run([...base, { kind: 'request-end', at: 1, id: 'a1', turnId: 't', usage: usage(n, 0, 0, n / 10), text: [] }])), 36, 9000, true).head)
    const forms = [900, 11_000, 110_000].map(grown).map(head => (head.includes(' out ') ? 'long' : 'short'))
    expect(new Set(forms).size).toBe(1)
    // Nor do the names beside them choose it: one form for the pane.
    for (const width of [40, 48, 60, 80]) {
      const heads = ['lint', 'tests', 'a much longer name'].map(name =>
        textOfLine(card(only(run([spawn('a1', 0, { name }), { kind: 'turn-start', at: 0, id: 'a1', turnId: 't' }, { kind: 'request-end', at: 1, id: 'a1', turnId: 't', usage: usage(10_000, 0, 0, 250), text: [] }])), width, 9000, true).head),
      )
      expect(new Set(heads.map(head => (head.includes(' out ') ? 'long' : 'short'))).size).toBe(1)
    }
  })

  test('a shared first word is left out only where names don’t fit whole, and never down to a bare number', () => {
    const r = run([spawn('a1', 0, { name: 'scout' }), spawn('a2', 1, { name: 'scout' }), spawn('a3', 2, { name: 'scout' })])
    for (const width of [28, 36, 80]) {
      const lanes = timeline({ agents: ordered(r), names: namesOf(r.agents), now: 20_000, width, rows: 10, motion: STILL }).slice(2, 5).map(textOfLine)
      expect(lanes.map(l => l.slice(0, 8))).toEqual(['scout #1', 'scout #2', 'scout #3'])
    }
  })

  test('agents of one name cut short keep their numbers, on the lanes and on the cards, so they still read apart', () => {
    expect(cutName('Explore #2', 8)).toBe('Expl… #2')
    expect(cutName('Explore #12', 6)).toBe('E… #12')
    // Too narrow for a letter beside the number: an ordinary cut.
    expect(cutName('Explore #12', 4)).toBe('Exp…')
    expect(cutName('scout', 8)).toBe('scout')
    const r = run([0, 1, 2].flatMap(i => [spawn(`a${i}`, i, { task: '' }), { kind: 'turn-start', at: i, id: `a${i}`, turnId: `t${i}` } as Op]))
    const names = namesOf(r.agents)
    for (const width of [28, 32]) {
      const lanes = timeline({ agents: ordered(r), names, now: 20_000, width, rows: 10, motion: STILL }).slice(2, 5).map(textOfLine)
      const labels = lanes.map(l => l.slice(0, labelWidth(width)).trim())
      expect(new Set(labels).size).toBe(3)
      for (const [i, label] of labels.entries()) expect(label.endsWith(`#${i + 1}`)).toBe(true)
    }
    for (const width of [28, 32]) {
      const heads = ordered(r).map(a => textOfLine(card(a, width, 20_000, true, names.get(a.id)).head))
      expect(new Set(heads.map(h => /#\d/.exec(h)?.[0])).size).toBe(3)
    }
  })

  test('where the glyph is shared, a narrow card keeps the word of its state and gives up the time first', () => {
    const r = run([spawn('a1', 0, { name: 'queued' }), { kind: 'list', at: 1000, agents: [facts('a1')] }, { kind: 'list', at: 63_000, prevAt: 1000, agents: [] }], 63_000)
    for (const width of [28, 32, 36]) {
      const head = textOfLine(card(only(r), width, 63_000).head)
      expect(head).toContain('end unseen')
      expect(widthOf(head)).toBeLessThanOrEqual(width)
    }
    expect(textOfLine(card(only(r), 48, 63_000).head)).toMatch(/end unseen +took ≤1:03/)
  })

  test('in the first seconds the axis still ends at now, with the lanes running up to it', () => {
    const ops: Op[] = []
    for (let i = 0; i < 5; i++) ops.push(spawn(`a${i}`, i * 1000), { kind: 'turn-start', at: i * 1000, id: `a${i}`, turnId: `t${i}` })
    const r = run(ops)
    for (const width of [28, 48, 80]) {
      const [top, , ...rest] = timeline({ agents: ordered(r), names: namesOf(r.agents), now: 8000, width, rows: 10, motion: STILL }).map(textOfLine)
      expect(top).toMatch(/^last 10s .*now$/)
      for (const lane of rest.slice(0, 5)) expect(lane).toMatch(/◐$/)
    }
  })

  test('a narrow axis keeps its word and gives up the smaller units of its span', () => {
    const r = run([spawn('a1', 0), { kind: 'turn-start', at: 0, id: 'a1', turnId: 't' }])
    const [top] = timeline({ agents: ordered(r), names: namesOf(r.agents), now: 3 * 3_600_000 + 3000, width: 28, rows: 10, motion: STILL }).map(textOfLine)
    expect(top).toMatch(/^last 3h /)
  })

  test('the timeline never takes more rows than it is given, down to one', () => {
    const ops: Op[] = []
    for (let i = 0; i < 6; i++) ops.push(spawn(`a${i}`, i * 1000), { kind: 'turn-start', at: i * 1000, id: `a${i}`, turnId: `t${i}` })
    const r = run(ops)
    for (const rows of [1, 2, 3, 4, 5, 6, 8, 12]) {
      const lines = timeline({ agents: ordered(r), names: namesOf(r.agents), now: 20_000, width: 60, rows, motion: STILL })
      expect(lines.length).toBeLessThanOrEqual(rows)
      expect(lines.length).toBeGreaterThan(0)
    }
  })
})
