// The secret redactor as the engine runs it: rows raised at each door, stored
// masked, a line for the person saying what was hidden, and a count for the
// session. Every credential is put together as the test runs.
import { expect, mock, test } from 'claude-code/testing'
import type { Engine, TestBody } from 'claude-code/testing'

import { findTokens } from '../hooks/shared/secrets'

type On = Parameters<TestBody>[1]

const x = (n: number) => 'aB3dE5fG7h'.repeat(Math.ceil(n / 10)).slice(0, n)
const GH = () => 'ghp' + '_' + x(36)
const mark = (what: string) => `[${what} hidden by the cockpit]`
/** The name the shared search gives a credential: its list is growing, and renames some kinds. */
const kindOf = (token: string) => findTokens(token)[0]?.kind ?? 'no shape'
const GITHUB = kindOf(GH())

function world(on: On) {
  const logs: string[] = []
  const session = mock.session(on)
  on('ui.log', ($, e) => (logs.push(e.text), { value: undefined }) as never)
  return { logs, rows: () => session.appended() }
}

type Row = { door: string; content: unknown[]; origin?: object; agentId?: string; type?: string }

let n = 0
const raise = ($: Engine, row: Row) =>
  $.session.append({
    message: { type: row.type ?? 'user', role: 'user', content: row.content },
    door: row.door,
    origin: row.origin ?? { kind: 'tool', tool: 'Bash' },
    uuid: `u${++n}`,
    ...(row.agentId ? { agentId: row.agentId } : {}),
  } as never)

const result = (content: unknown) => [{ type: 'tool_result', tool_use_id: 'toolu_1', content }]

test('a tool result is stored with its secrets hidden, and the person is told what, never the value', async ($, on) => {
  const { logs, rows } = world(on)
  const token = GH()
  await raise($, { door: 'tool-result', content: result(`pushed with ${token}\nDB_PASSWORD=${'Zq' + x(18)}`) })
  expect(rows().at(-1)?.message.content).toEqual(result(`pushed with ${mark(GITHUB)}\nDB_PASSWORD=${mark('value')}`))
  expect(logs).toEqual(['Hidden from Claude in Bash output: 1 GitHub token, the value of DB_PASSWORD. 2 this session.'])
  expect(logs.join('\n')).not.toContain(token.slice(4))
})

test('what only the command says is secret is hidden, by the id of its call', async ($, on) => {
  const { logs, rows } = world(on)
  on('tool.call', () => ({ result: 'ok', text: 'ok' }))
  const value = ['velvet', 'harbor'].join('-')
  await $.tool.call({ tool: 'Bash', command: 'printenv DB_PASSWORD', tool_use_id: 'toolu_1' } as never)
  await raise($, { door: 'tool-result', content: result(value) })
  expect(rows().at(-1)?.message.content).toEqual(result(mark('value')))
  expect(logs).toEqual(['Hidden from Claude in Bash output: 1 secret a command printed. 1 this session.'])
})

test('a row with nothing to hide is stored as it came, and nothing is said', async ($, on) => {
  const { logs, rows } = world(on)
  const content = result([{ type: 'text', text: 'build ok' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBOR' } }])
  await raise($, { door: 'tool-result', content })
  expect(rows().at(-1)?.message.content).toEqual(content)
  expect(logs).toEqual([])
})

test('the count is kept for the session', async ($, on) => {
  const { logs } = world(on)
  await raise($, { door: 'tool-result', content: result(GH()) })
  await raise($, { door: 'tool-result', content: result(`${GH()} and ${GH()}`) })
  expect(logs.map(l => l.replace(/^.*\. /, ''))).toEqual(['1 this session.', '3 this session.'])
})

test('a /clear or a resume starts the count again; leaving the session keeps it', async ($, on) => {
  const { logs } = world(on)
  on('session.end', ($, e) => ({ sessionId: e.sessionId }))
  await raise($, { door: 'tool-result', content: result(`${GH()} and ${GH()}`) })
  await $.session.end({ reason: 'clear', sessionId: 's1', resume: { id: 's1' } } as never)
  await raise($, { door: 'tool-result', content: result(GH()) })
  await $.session.end({ reason: 'resume', sessionId: 's2', resume: { id: 's2' } } as never)
  await raise($, { door: 'tool-result', content: result(GH()) })
  await $.session.end({ reason: 'other', sessionId: 's3', resume: { id: 's3' } } as never)
  await raise($, { door: 'tool-result', content: result(GH()) })
  expect(logs.map(l => l.replace(/^.*\. /, ''))).toEqual(['2 this session.', '1 this session.', '1 this session.', '2 this session.'])
})

test('a subagent’s output is screened as the main loop’s is', async ($, on) => {
  const { logs, rows } = world(on)
  on('agent.list', () => ({ value: [{ id: 'a1', status: 'running' }] as never }))
  await raise($, { door: 'tool-result', content: result(GH()), agentId: 'a1', origin: { kind: 'tool', tool: 'Read' } })
  expect(rows().at(-1)?.message.content).toEqual(result(mark(GITHUB)))
  expect(logs).toEqual(["Hidden from Claude in a subagent's Read output: 1 GitHub token. 1 this session."])
})

test('tool output by its other doors is screened; the person’s words and the model’s are not', async ($, on) => {
  const { rows } = world(on)
  const text = (t: string) => [{ type: 'text', text: t }]
  const screened: Row[] = [
    { door: 'tool-message', content: text(GH()), origin: { kind: 'tool', tool: 'Skill' } },
    { door: 'attachment', content: text(GH()), origin: { kind: 'engine' }, type: 'attachment' },
    { door: 'hook-context', content: text(GH()), origin: { kind: 'hook', event: 'SessionStart' } },
    { door: 'command', content: text(GH()), origin: { kind: 'composer' } },
    { door: 'delivery', content: text(GH()), origin: { kind: 'task-notification' } },
  ]
  for (const row of screened) {
    await raise($, row)
    expect(rows().at(-1)?.message.content, row.door).toEqual(text(mark(GITHUB)))
  }
  const token = GH()
  for (const row of [
    { door: 'prompt', content: text(token), origin: { kind: 'composer' } },
    { door: 'delivery', content: text(token), origin: { kind: 'composer' } },
  ] as Row[]) {
    await raise($, row)
    expect(rows().at(-1)?.message.content, row.door).toEqual(text(token))
  }
})

test('with secretRedactor off, rows go on untouched', { options: { secretRedactor: false } }, async ($, on) => {
  const { logs, rows } = world(on)
  const token = GH()
  await raise($, { door: 'tool-result', content: result(token) })
  expect(rows().at(-1)?.message.content).toEqual(result(token))
  expect(logs).toEqual([])
})

test('with humanGate off, the redactor still works', { options: { humanGate: false } }, async ($, on) => {
  const { rows } = world(on)
  await raise($, { door: 'tool-result', content: result(GH()) })
  expect(rows().at(-1)?.message.content).toEqual(result(mark(GITHUB)))
})

// The rule: "a failure hides the result, it doesn't let it through." The redactor's own code
// throws on a row it can't walk (a block that is no object); the hook's catch must store the
// row with its text hidden, never as it came.
test('a redactor that throws stores the row hidden, at the hook itself', async ($, on) => {
  const { rows } = world(on)
  const token = GH()
  await raise($, { door: 'tool-result', content: [null, { type: 'text', text: `before ${token}` }, { type: 'tool_result', tool_use_id: 'toolu_1', content: `DB_PASSWORD=${token}` }] })
  const stored = JSON.stringify(rows().at(-1)?.message.content)
  expect(stored).not.toContain(token.slice(4))
  expect(stored).toContain("couldn't check this output for credentials")
  // A row that isn't screened goes on as it came, also when reading it would have failed.
  const own = [null, { type: 'text', text: token }]
  await raise($, { door: 'prompt', content: own, origin: { kind: 'composer' } })
  expect(rows().at(-1)?.message.content).toEqual(own)
})
