import { expect, test } from 'claude-code/testing'

import {
  fullestOf,
  TARGET_VARS,
  clean,
  elapsed,
  expire,
  fill,
  gcloudArgv,
  handoffNote,
  keepFour,
  todosKey,
  isLocalHost,
  isSafeName,
  mask,
  parsePlan,
  parseRecord,
  plain,
  reduce,
  segments,
  setWaiting,
  stageFor,
  strips,
  tokens,
  toolSummary,
  underRecord,
  usageText,
  viewOf,
} from '../hooks/model'
import type { Bar } from '../types'
import { assignments } from './kit'

const T0 = 1_000_000

test('text is cleaned before it is drawn', () => {
  expect(plain('Run\x1b[2J the\u202e tests\n\tnow')).toBe('Run the tests now')
  expect(plain('x'.repeat(100), 10)).toBe(`${'x'.repeat(9)}…`)
  expect(plain(42)).toBe('')
  expect(clean('\x1b]8;;http://x\x07evil')).toBe('8http://xevil')
  expect(elapsed(4_500)).toBe('4s')
  expect(elapsed(125_000)).toBe('2:05')
  expect(elapsed(3_725_000)).toBe('1:02:05')
  expect(tokens(950)).toBe('950')
  expect(tokens(48_200)).toBe('48k')
  expect(tokens(1_250_000)).toBe('1.3M')
})

test('targets: names and hosts colour as safe or not', () => {
  expect(isSafeName('kiosk-staging')).toBe(true)
  expect(isSafeName('my-family-archive')).toBe(false)
  // Unanchored once, so this showed as safe.
  expect(isSafeName('devops-prod')).toBe(false)
  expect(isLocalHost('localhost')).toBe(true)
  expect(isLocalHost('db')).toBe(true)
  expect(isLocalHost('prod-db')).toBe(false)
  expect(isLocalHost('ep-x-pooler.neon.tech')).toBe(false)
})

test('targets come from the recorded environment, and say so when they cannot', () => {
  const rec = { recorded: true, gcpProject: 'kiosk-staging', gcpAccount: 'me@kiosk.io', awsProfile: '', dbHost: 'localhost', dir: '/src/kiosk', miseOk: true }
  expect(segments(rec, undefined, '/src/kiosk')).toEqual([
    { label: 'GCP', value: 'kiosk-staging', isSafe: true, detail: 'me@kiosk.io' },
    { label: 'DB', value: 'localhost', isSafe: true },
  ])
  expect(segments(undefined, undefined, '/r')).toEqual([{ label: 'targets', value: 'unknown', isSafe: false }])
  // Firebase is a file of the folder, so it shows even with no record.
  expect(segments({ recorded: false }, 'the-tea-list-v2', '/r')).toMatchObject([
    { label: 'env', value: 'unrecorded', isSafe: false },
    { label: 'Firebase', value: 'the-tea-list-v2', isSafe: false },
  ])
  expect(segments({ recorded: true, miseOk: false, dir: '/r' }, undefined, '/r')).toMatchObject([{ label: 'mise', value: 'refused', isSafe: false }])
  // A reading that failed says why, and never reads as nothing there.
  expect(segments({ recordWhy: "can't read s1: EACCES" }, undefined, '/r')).toEqual([{ label: 'targets', value: 'unknown', isSafe: false, why: "can't read s1: EACCES" }])
  // Longer than any real name: held to 200 characters, its prod kept.
  const huge = 'db-' + 'x'.repeat(300) + '-prod'
  expect(segments({ recorded: true, dbHost: huge }, undefined, '/r')[0]).toMatchObject({ label: 'DB', isSafe: false })
  expect((segments({ recorded: true, dbHost: huge }, undefined, '/r')[0]?.value ?? '').includes('prod')).toBe(true)
  expect(segments({ recorded: true, gcpWhy: 'gcloud gave no answer: timed out' }, undefined, '/r')).toEqual([{ label: 'GCP', value: 'unknown', isSafe: false, why: 'gcloud gave no answer: timed out' }])
  expect(segments({ recorded: true, miseWhy: 'mise gave no answer: timed out' }, undefined, '/r')).toEqual([{ label: 'mise', value: 'unknown', isSafe: false, why: 'mise gave no answer: timed out' }])
  expect(segments({ recorded: true, firebaseWhy: ".firebaserc isn't JSON" }, 'ignored', '/r')).toEqual([{ label: 'Firebase', value: 'unknown', isSafe: false, why: ".firebaserc isn't JSON" }])
  // Only strings count; anything else is no value.
  expect(segments({ recorded: true, gcpProject: ['x'], awsProfile: 7, dbHost: { host: 'x' } } as never, undefined, '/r')).toEqual([])
  // A long name is kept whole here: it is cut where it is drawn, around `prod`.
  const long = 'acme-' + 'x'.repeat(70) + '-prod'
  expect(segments({ recorded: true, gcpProject: long }, undefined, '/r')[0]).toMatchObject({ value: long, isSafe: false })
  // Values a command recorded in another folder say where they came from.
  expect(segments({ recorded: true, gcpProject: 'p-dev', dir: '/src/my-fam' }, undefined, '/src/kiosk').at(-1)).toMatchObject({
    label: 'from',
    value: 'my-fam',
    isSafe: true,
    isNote: true,
  })
  expect(segments({ recorded: true, dir: '/src/kiosk/apps/api' }, undefined, '/src/kiosk')).toEqual([])
})

// Known fault 7: what draws nothing is judged by its property, not by a list,
// and stays only where it belongs to what is seen.
test('plain() takes out every character that draws nothing, and keeps what makes an emoji or a word', () => {
  const tags = (text: string) => [...text].map(c => String.fromCodePoint(0xe0000 + c.charCodeAt(0))).join('')
  const drawsNothing = ['\u00ad', '\u034f', '\u061c', '\u115f', '\u180e', '\u200b', '\u2060', '\u2066', '\u3164', '\ufe00', '\uffa0', '\ufeff', '\u{1d173}', '\u{e0001}', tags('run this')]
  for (const c of drawsNothing) expect([c, plain(`a${c}b`)]).toEqual([c, 'a b'])
  // U+FE0F after an emoji, a joiner between emoji or joining letters, a flag's tags.
  const england = '\u{1f3f4}' + tags('gbeng') + '\u{e007f}'
  for (const seen of ['\u2764\ufe0f done', '1\ufe0f\u20e3 one', '\u{1f469}\u200d\u{1f4bb} at work', '\u{1f3f3}\ufe0f\u200d\u{1f308}', '\u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645', '\u0915\u094d\u200d\u0937', `${england} England`]) {
    expect(plain(seen)).toBe(seen)
  }
  // The same characters elsewhere draw nothing, so they go.
  expect(plain('a\ufe0fb a\u200db x\u{1f3f4}\u{e0067}y')).toBe('a b a b x\u{1f3f4} y')
})

// Known fault 8: a cut falls between whole characters, never inside one.
test('plain() cuts between whole characters', () => {
  expect(plain('x'.repeat(8) + '\u{1f469}\u{1f469}', 10)).toBe('x'.repeat(8) + '…')
  expect(plain('x'.repeat(7) + '\u{1f469}\u200d\u{1f4bb} rest', 11)).toBe('x'.repeat(7) + '…')
  expect(plain('ab' + '\u{1f469}'.repeat(5), 7)).toBe('ab\u{1f469}\u{1f469}…')
  for (let max = 2; max < 20; max++) {
    const cut = plain('\u{1f469}\u200d\u{1f4bb}'.repeat(6), max)
    expect([max, /[\ud800-\udbff](?![\udc00-\udfff])|\u200d…/.test(cut), cut.length <= max]).toEqual([max, false, true])
  }
})

// Known fault 5: a name cleaning would change is unknown, never what is left.
test('a target name that holds what cannot be drawn is unknown, never its cleaned rest', () => {
  const cases: [Parameters<typeof segments>, string][] = [
    [[{ recorded: true }, 'acme-web-staging \uff50\uff52\uff4f\uff44', '/r'], 'Firebase'],
    [[{ recorded: true, gcpProject: '\uff50\uff52\uff4f\uff44' }, undefined, '/r'], 'GCP'],
    [[{ recorded: true, gcpProject: 'kiosk-staging\u202e' }, undefined, '/r'], 'GCP'],
    [[{ recorded: true, gcpProject: 'kiosk-staging', gcpAccount: 'me\u200b@kiosk.io' }, undefined, '/r'], 'GCP'],
    [[{ recorded: true, awsProfile: 'sandbox/\uff4c\uff49\uff56\uff45' }, undefined, '/r'], 'AWS'],
    [[{ recorded: true, dbHost: 'local\u0430host' }, undefined, '/r'], 'DB'],
  ]
  for (const [args, label] of cases) {
    const [seg] = segments(...args)
    expect([label, seg?.label, seg?.value, seg?.isSafe, /can't be shown/.test(seg?.why ?? '')]).toEqual([label, label, 'unknown', false, true])
  }
})

test('the session record gives its target variables, database host and folder, and nothing else', () => {
  const text = [
    'CLOUDSDK_CORE_PROJECT=kiosk-staging',
    'CLOUDSDK_CORE_ACCOUNT=me@kiosk.io',
    'AWS_PROFILE=dev=west',
    'GCLOUD_PROJECT=',
    'DB_HOST=ep-x-pooler.neon.tech',
    'DIR=/work/my repo',
    '',
  ].join('\n')
  expect(parseRecord(text)).toEqual({
    // A value keeps its own `=`, and an empty one is still what the command started with.
    vars: { CLOUDSDK_CORE_PROJECT: 'kiosk-staging', CLOUDSDK_CORE_ACCOUNT: 'me@kiosk.io', AWS_PROFILE: 'dev=west', GCLOUD_PROJECT: '' },
    dbHost: 'ep-x-pooler.neon.tech',
    dir: '/work/my repo',
  })
  // A line that names no target, or isn't NAME=value, is never applied.
  expect(parseRecord('PATH=/evil\nLD_PRELOAD=x\n=x\nCLOUDSDK_CORE_PROJECT\n cloudsdk_core_project=x')).toEqual({ vars: {}, dbHost: '', dir: '' })
  expect(parseRecord('')).toEqual({ vars: {}, dbHost: '', dir: '' })
})

test('gcloud is asked with the record alone: every inherited target dropped, then the recorded ones set', () => {
  const vars = { CLOUDSDK_CORE_PROJECT: 'kiosk-staging', AWS_PROFILE: 'a b; rm -rf /' }
  const argv = gcloudArgv(vars)
  expect(argv[0]).toBe('env')
  for (const name of TARGET_VARS) expect(argv[argv.indexOf(name) - 1]).toBe('-u')
  // Each value is one argument, whatever it holds: no shell reads it.
  expect(argv.slice(1 + TARGET_VARS.length * 2)).toEqual([
    'CLOUDSDK_CORE_PROJECT=kiosk-staging',
    'AWS_PROFILE=a b; rm -rf /',
    'gcloud',
    'config',
    'list',
    '--format=json',
  ])
  expect(assignments(argv)).toEqual(vars)
  // With nothing recorded, nothing is set, and the inherited targets still go.
  expect(gcloudArgv({}).slice(1 + TARGET_VARS.length * 2)).toEqual(['gcloud', 'config', 'list', '--format=json'])
  expect(underRecord({ AWS_REGION: 'us-east-1' }, ['gcloud', 'run', 'services', 'list']).slice(-5)).toEqual(['AWS_REGION=us-east-1', 'gcloud', 'run', 'services', 'list'])
})

test('usage shows only when it matters', () => {
  expect(usageText(null)).toBeNull()
  expect(usageText({ percent: 42 })).toBeNull()
  expect(usageText({ percent: 63.4 })).toEqual({ label: 'usage', text: 'usage 63%', short: 'usage 63%', isHigh: false })
  expect(usageText({ percent: 50 })?.isHigh).toBe(false)
  expect(usageText({ percent: 79.9 })?.isHigh).toBe(false)
  expect(usageText({ percent: 80 })?.isHigh).toBe(true)
  expect(usageText({ percent: 90, resetsAt: 'not a date' })?.text).toBe('usage 90%')
  const at = new Date(2026, 11, 24, 17, 5)
  expect(usageText({ percent: 70, resetsAt: at.toISOString() })?.text).toBe('usage 70% · resets 17:05')
})

const PLAN = `# Fix the GCP mix-up

Some context that is not a step.

## Investigate
- Read \`statusline.sh\`
- Check [the devbar](https://x)

## Build
1. Write folder-env.sh
2. **Test** it in bash and zsh

## Ship
### Open the PR
### Watch CI
`

test('a plan file becomes a title, stages and steps', () => {
  expect(parsePlan(PLAN)).toEqual({
    title: 'Fix the GCP mix-up',
    stages: [
      { name: 'Investigate', steps: ['Read statusline.sh', 'Check the devbar'] },
      { name: 'Build', steps: ['Write folder-env.sh', 'Test it in bash and zsh'] },
      { name: 'Ship', steps: ['Open the PR', 'Watch CI'] },
    ],
  })
  expect(parsePlan('- one\n- [x] two\n')).toEqual({ title: 'Plan', stages: [{ name: '', steps: ['one', 'two'] }] })
  expect(parsePlan('no steps at all')).toEqual({ title: 'Plan', stages: [] })
})

test('a task joins the plan stage whose step it matches', () => {
  const plan = parsePlan(PLAN).stages.flatMap(s => s.steps.map(title => ({ title, stage: s.name })))
  expect(stageFor(plan, 'Write folder-env.sh and its install mode')).toBe('Build')
  expect(stageFor(plan, 'Watch CI on the PR')).toBe('Ship')
  expect(stageFor(plan, 'Something unrelated entirely')).toBeUndefined()
})

const create = (bars: Bar[], id: string, title: string, at = T0) => reduce(bars, { kind: 'create', id, title, active: `${title}ing` }, at)

test('tasks become one bar that fills as steps finish', () => {
  let bars = create([], '1', 'Write')
  bars = create(bars, '2', 'Test')
  bars = create(bars, '3', 'Ship')
  expect(bars).toHaveLength(1)
  bars = reduce(bars, { kind: 'update', id: '1', status: 'in_progress' }, T0 + 1000)
  let v = viewOf(bars[0]!, T0 + 5000)
  expect([v.state, v.done, v.total, v.percent]).toEqual(['running', 0, 3, 0])
  expect(v.current).toEqual({ label: 'Writeing', index: 1 })
  bars = reduce(bars, { kind: 'update', id: '1', status: 'completed' }, T0 + 6000)
  bars = reduce(bars, { kind: 'update', id: '2', status: 'deleted' }, T0 + 6000)
  v = viewOf(bars[0]!, T0 + 7000)
  expect([v.done, v.total, v.percent]).toEqual([1, 2, 50])
  bars = reduce(bars, { kind: 'update', id: '3', status: 'completed' }, T0 + 9000)
  v = viewOf(bars[0]!, T0 + 99_000)
  expect([v.state, v.percent, v.elapsedMs]).toEqual(['done', 100, 9000])
  // New tasks after a finished bar start a new one.
  bars = create(bars, '4', 'Follow up', T0 + 10_000)
  expect(bars).toHaveLength(2)
  expect(viewOf(bars[1]!, T0 + 10_000).state).toBe('idle')
})

test('a task the cockpit never saw created is tracked from its first update', () => {
  const bars = reduce([], { kind: 'update', id: '9', title: 'Late', status: 'in_progress' }, T0)
  expect(bars[0]?.steps).toEqual([{ id: '9', title: 'Late', active: undefined, stage: undefined, state: 'running', startedAt: T0, doneAt: undefined }])
  expect(reduce([], { kind: 'update', id: '9', status: 'deleted' }, T0)).toEqual([])
})

test('a plan is a bar with no progress reported, until its first task', () => {
  let bars = reduce([], { kind: 'plan', plan: parsePlan(PLAN) }, T0)
  let v = viewOf(bars[0]!, T0)
  expect([v.title, v.state, v.total]).toEqual(['Fix the GCP mix-up', 'unreported', 6])
  expect(v.groups.map(g => g.stage)).toEqual(['Investigate', 'Build', 'Ship'])
  bars = create(bars, '1', 'Write folder-env.sh', T0 + 1000)
  v = viewOf(bars[0]!, T0 + 1000)
  expect([v.title, v.state, v.total]).toEqual(['Fix the GCP mix-up', 'idle', 1])
  expect(bars[0]?.steps[0]?.stage).toBe('Build')
})

test('todos replace the list each time, keeping when each step started', () => {
  let bars = reduce([], { kind: 'todos', todos: [{ title: 'A', status: 'in_progress' }, { title: 'B', status: 'pending' }] }, T0)
  bars = reduce(bars, { kind: 'todos', todos: [{ title: 'A', status: 'completed' }, { title: 'B', status: 'in_progress' }] }, T0 + 4000)
  expect(bars[0]?.steps.map(s => [s.state, s.startedAt])).toEqual([
    ['done', T0],
    ['running', T0 + 4000],
  ])
  bars = reduce(bars, { kind: 'todos', todos: [{ title: 'A', status: 'completed' }, { title: 'B', status: 'completed' }] }, T0 + 8000)
  expect(viewOf(bars[0]!, T0 + 8000).state).toBe('done')
})

test('a bar waits on the person, then fades once finished', () => {
  let bars = create([], '1', 'Write')
  bars = setWaiting(bars, true)
  expect(viewOf(bars[0]!, T0).state).toBe('waiting')
  bars = setWaiting(bars, false)
  bars = reduce(bars, { kind: 'update', id: '1', status: 'completed' }, T0 + 1000)
  expect(expire(bars, T0 + 20_000, 30_000)).toHaveLength(1)
  expect(expire(bars, T0 + 40_000, 30_000)).toHaveLength(0)
})

test('the fill: the done part, a travelling sheen, the empty track', () => {
  expect(fill(10, 50)).toEqual({ done: '━━━━━', sheen: '', rest: '', empty: '─────' })
  const lit = (f: ReturnType<typeof fill>) => f.done.length + f.sheen.length + f.rest.length
  for (let frame = 0; frame < 30; frame++) {
    const f = fill(20, 60, frame)
    expect(lit(f)).toBe(12)
    expect(f.sheen.length).toBeLessThanOrEqual(3)
    expect(f.empty).toBe('─'.repeat(8))
  }
  expect(fill(20, 60, 5).sheen).toBe('━━━')
  expect(fill(10, 20, 3).sheen).toBe('')
})

test('agent strips: what each running agent is and does, its secrets masked', () => {
  expect(mask('API_KEY=abc curl https://me:pw@x/y --token t123 && ls')).toBe('API_KEY=… curl https://me:…@x/y --token … && ls')
  expect(toolSummary('Bash', { command: 'DATABASE_URL=postgres://u:p@h/d npm test' })).toBe('Bash: DATABASE_URL=… npm test')
  expect(toolSummary('Read', { file_path: '/repo/hooks/register.tsx' })).toBe('Read: register.tsx')
  expect(toolSummary('WebFetch', { url: 'https://docs.example.com/x?q=1' })).toBe('WebFetch: docs.example.com')
  expect(toolSummary('TaskList', {})).toBe('TaskList')
  const list = [
    { id: 'b', description: 'review', type: 'shell-script-reviewer', model: 'opus', effort: 'high', status: 'running', startTime: 20, tokenCount: 4200 },
    { id: 'a', name: 'scout', description: 'look', type: 'Explore', status: 'waiting', startTime: 10 },
    { id: 'c', description: 'done one', type: 'x', status: 'completed', startTime: 5 },
  ]
  expect(strips(list, { b: 'Bash: shellcheck x.sh' })).toEqual([
    { id: 'a', name: 'scout', type: 'Explore', model: undefined, effort: undefined, status: 'waiting', startTime: 10, tokens: 0, tool: undefined },
    { id: 'b', name: 'review', type: 'shell-script-reviewer', model: 'opus', effort: 'high', status: 'running', startTime: 20, tokens: 4200, tool: 'Bash: shellcheck x.sh' },
  ])
})

test('the handoff note holds repo state and no env values', () => {
  const note = handoffNote({
    repo: 'paperwork',
    branch: { isKnown: true, text: 'feat/x' },
    status: { isKnown: true, text: ' M app.py\n?? notes.txt\n' },
    log: { isKnown: true, text: 'abc123 fix thing\n' },
    pr: { kind: 'pr', pr: { number: 7, title: 'Fix thing', url: 'https://github.com/o/r/pull/7', state: 'OPEN' } },
    plan: 'docs/superpowers/plans/2026-10-01-x.md',
    test: { runner: 'uv run pytest', status: 'exit 1, failed' },
    when: '20261015-0930',
  })
  expect(note).toContain('# Handoff note')
  expect(note).toContain('```text\npaperwork @ feat/x\n```')
  expect(note).toContain('2 changed (1 untracked)')
  // The status columns keep their leading space.
  expect(note).toContain('\n M app.py\n?? notes.txt\n')
  expect(note).toContain('#7, OPEN\n\n```text\nFix thing\nhttps://github.com/o/r/pull/7\n```')
  expect(note).toContain('`uv run pytest`: exit 1, failed')
})

// ── found on febcbf1, each first seen failing ──

test('a bar that can never finish goes: an empty todo list, every task deleted', () => {
  let bars = reduce([], { kind: 'todos', todos: [{ title: 'A', status: 'completed' }] }, T0)
  bars = reduce(bars, { kind: 'todos', todos: [] }, T0 + 1000)
  expect(bars.filter(b => b.doneAt === undefined)).toEqual([])
  expect(reduce([], { kind: 'todos', todos: [] }, T0)).toEqual([])
  const one = reduce([], { kind: 'create', id: '1', title: 'X' }, T0)
  expect(reduce(one, { kind: 'update', id: '1', status: 'deleted' }, T0 + 1000)).toEqual([])
})

test('an update to a task whose bar has gone makes no bar, unless it is work to do', () => {
  let bars = reduce([], { kind: 'create', id: '1', title: 'One' }, T0)
  bars = reduce(bars, { kind: 'update', id: '1', status: 'completed' }, T0 + 1000)
  bars = expire(bars, T0 + 100_000, 30_000)
  expect(bars).toEqual([])
  expect(reduce(bars, { kind: 'update', id: '1', title: 'One, renamed' }, T0 + 101_000)).toEqual([])
  expect(reduce(bars, { kind: 'update', id: '1', status: 'completed' }, T0 + 101_000)).toEqual([])
  // A task made before the cockpit loaded, and started now, is work to show.
  expect(reduce(bars, { kind: 'update', id: '9', status: 'in_progress' }, T0 + 101_000)).toHaveLength(1)
})

test('at most four bars, the oldest finished one leaving first', () => {
  let bars: Bar[] = []
  for (let i = 0; i < 5; i++) {
    bars = reduce(bars, { kind: 'create', id: String(i), title: `T${i}` }, T0 + i)
    bars = reduce(bars, { kind: 'update', id: String(i), status: 'completed' }, T0 + i)
  }
  bars = keepFour(reduce(bars, { kind: 'create', id: 'r', title: 'Running' }, T0 + 9))
  expect(bars.map(b => b.steps.map(s => s.id).join())).toEqual(['2', '3', '4', 'r'])
})

test('199 of 200 done reads 99%; 100% is for a bar that is done', () => {
  let bars: Bar[] = []
  for (let i = 0; i < 200; i++) bars = reduce(bars, { kind: 'create', id: String(i), title: `T${i}` }, T0)
  for (let i = 0; i < 199; i++) bars = reduce(bars, { kind: 'update', id: String(i), status: 'completed' }, T0 + 1)
  expect(viewOf(bars[0]!, T0 + 2).percent).toBe(99)
})

test('usage past its reset time says nothing of now', () => {
  const resetsAt = new Date(T0 + 60_000).toISOString()
  expect(usageText({ percent: 91, resetsAt }, T0)?.isHigh).toBe(true)
  expect(usageText({ percent: 91, resetsAt }, T0 + 3 * 3_600_000)).toBeNull()
  expect(usageText({ percent: 91 }, T0 + 3 * 3_600_000)?.short).toBe('usage 91%')
})

test('usage is named by its window, with the day of a reset that is not today', () => {
  const now = new Date(2026, 11, 26, 12, 0).getTime()
  const friday = new Date(2027, 0, 1, 12, 0).toISOString()
  expect(usageText({ percent: 53, kind: 'seven_day', resetsAt: friday }, now)).toEqual({ label: 'weekly usage', text: 'weekly usage 53% · resets Fri 12:00', short: 'weekly usage 53%', isHigh: false })
  expect(usageText({ percent: 53, kind: 'five_hour', resetsAt: new Date(2026, 11, 26, 17, 5).toISOString() }, now)?.text).toBe('usage 53% · resets 17:05')
  expect(usageText({ percent: 53, kind: 'a_window_of_next_year' }, now)?.label).toBe('usage')
  // Of several windows the fullest counts; one that has reset, or gives no number, says nothing of now.
  const windows = [
    { kind: 'five_hour', percentUsed: 99, resetsAt: new Date(now - 1).toISOString() },
    { kind: 'seven_day', percentUsed: 53, resetsAt: friday },
    { kind: 'seven_day_opus', percentUsed: 12, resetsAt: friday },
    { kind: 'broken', percentUsed: NaN },
  ]
  expect(fullestOf(windows, now)?.kind).toBe('seven_day')
  expect(fullestOf([windows[0]!, windows[3]!], now)).toBeUndefined()
  expect(fullestOf([], now)).toBeUndefined()
})

test('a closed todo list is known again by its titles, and only by them', () => {
  expect(todosKey(['A', 'B'])).toBe(todosKey(['A', 'B']))
  expect(todosKey(['A', 'B'])).not.toBe(todosKey(['A', 'B', 'C']))
  expect(todosKey(['A', 'B'])).not.toBe(todosKey(['B', 'A']))
})

test("a task takes its plan step's stage by its very title, in any script", () => {
  const plan = [
    { title: 'スキーマを確認する', stage: '準備' },
    { title: 'Write the model', stage: 'Build' },
  ]
  expect(stageFor(plan, 'スキーマを確認する')).toBe('準備')
  expect(stageFor(plan, 'write the model')).toBe('Build')
  expect(stageFor(plan, 'Write the model tests')).toBe('Build')
  expect(stageFor(plan, 'Something else')).toBeUndefined()
})

test('production glued to a name or led by digits is not safe, nor local', () => {
  expect(isSafeName('staging-01prod')).toBe(false)
  expect(isSafeName('staging-01')).toBe(true)
  expect(isLocalHost('proddb')).toBe(false)
  expect(isLocalHost('dbprd')).toBe(false)
  expect(isLocalHost('db')).toBe(true)
  expect(isLocalHost('postgres')).toBe(true)
})
