// The band, mounted on the terminal and the desktop: what it draws in each
// state, what each Button and hotkey does, its settings and its sounds.
import { expect, mock, test } from 'claude-code/testing'
import type { Engine, TestBody } from 'claude-code/testing'

import { bandOptions } from '../hooks/band/segment'
import { BAND, RECORD_PATH, SURFACES, gcloudConfig, isRecordedGcloud, ran, recordText, picturesKnown } from './kit'

type On = Parameters<TestBody>[1]
type Surface = (typeof SURFACES)[number]

const RECORDED = recordText({ CLOUDSDK_CORE_PROJECT: 'kiosk-staging', CLOUDSDK_CORE_ACCOUNT: 'me@kiosk.io' }, 'localhost')

// Only the band: a test that counts what is read, drawn or played would
// count the whole mod's once the other areas stand beside it.
const ALONE = { filesTab: false, viewTab: false, agentsTab: false, humanGate: false, secretRedactor: false, servicesTab: false, timelineTab: false, sessionTab: false, stackTab: false, cacheTab: false }

const agent = (i: number, status = 'running') => ({
  id: `a${i}`,
  description: ['review the shell', 'map the API', 'write tests', 'scan secrets', 'read the spec', 'check the docs'][i % 6]!,
  type: 'Explore',
  model: 'opus',
  status,
  kind: 'local_agent',
  taskStatus: status,
  label: 'x',
  startTime: i * 1000,
  cwd: '/work/repo',
  tokenCount: 4200,
})

type Extra = {
  files?: Record<string, string>
  agents?: object[]
  /** While true, agent.list fails. */
  agentsFail?: { now: boolean }
  /** Counts, kept as the test goes. */
  seen?: { agentLists: number; renders: number }
  /** The session's id, changed by a /clear. */
  session?: { id: string }
  idError?: string
  /** TaskCreate's numbering, which a new conversation starts again. */
  made?: { n: number }
  isMiseRefused?: boolean
  areCommandsTaken?: boolean
  segments?: boolean
  hasNoId?: boolean
  hold?: Promise<void>
  plays?: string[]
  written?: Record<string, string>
  registered?: string[]
  /** Every path the mod reads or asks about, kept as the test goes. */
  reads?: string[]
}

// Hooks that stand for the engine: a repo at /work/repo, the session s1 with
// the record given (or none), gcloud and mise reading it, task tools that
// answer as Claude Code's do, and an inner area's segments when asked.
function engine(on: On, record: string | undefined, extra: Extra = {}) {
  const files: Record<string, string> = { ...(record === undefined ? {} : { [RECORD_PATH]: record }), ...extra.files }
  const clock = mock.clock(on)
  mock.env(on, { HOME: '/home/me' })
  picturesKnown(on)
  on('session.start', () => ({ cwd: '/work/repo' }))
  on('session.root', () => ({ value: '/work/repo' }))
  on('session.id', async () => {
    if (extra.hasNoId) throw new Error(extra.idError ?? 'no session id')
    await extra.hold
    return { value: extra.session?.id ?? 's1' }
  })
  on('session.cwd', () => ({ value: '/work/repo' }))
  on('session.measure', ($, e) => ({ changed: e.changed }))
  on('command.register', ($, e) => {
    extra.registered?.push(e.name)
    return extra.areCommandsTaken ? { deny: `"/${e.name}" refused: another plugin registered it already` } : { value: { command: e.name } }
  })
  on('ui.render', () => ({ type: 'Text', props: {}, children: ['engine'] }))
  // An inner area of the cockpit with two parts of its own to add.
  on('ui.render', { plugin: 'cockpit', component: 'AbovePrompt' }, () => {
    if (extra.seen) extra.seen.renders += 1
    return extra.segments
      ? ({
          type: 'Box',
          props: { key: 'segment-services', gap: 'sm' },
          children: [
            { type: 'Text', props: { color: 'error' }, children: ['✕ CI failing'] },
            { type: 'Box', props: { key: 'segment-cache' }, children: [{ type: 'Text', props: { color: 'warning' }, children: ['cache 2m left'] }] },
          ],
        } as never)
      : ({ type: 'Text', props: {}, children: ['engine'] } as never)
  })
  on('agent.list', () => {
    if (extra.seen) extra.seen.agentLists += 1
    return extra.agentsFail?.now ? { deny: 'the engine gave no answer' } : { value: (extra.agents ?? []) as never }
  })
  on('prompt.attachment', ($, e) => ({ text: e.text }))
  on('prompt.submit', ($, e) => ({ text: e.text }) as never)
  on('classic.Stop', () => ({}) as never)
  on('classic.CwdChanged', () => ({}) as never)
  on('session.end', ($, e) => ({ sessionId: e.sessionId }))
  on('turn.start', ($, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: 'engine' }))
  on('audio.play', ($, e) => {
    extra.plays?.push(String((e.clip as { asset?: string }).asset))
    return { value: undefined }
  })
  // Files as they are when read: a test may add one as it goes.
  on('fs.stat', ($, e) => {
    extra.reads?.push(e.path)
    return { deny: 'ENOENT: no such file or directory' }
  })
  on('fs.read', ($, e) => {
    extra.reads?.push(e.path)
    const file = extra.files?.[e.path] ?? files[e.path]
    return file !== undefined ? { value: file } : { deny: 'ENOENT: no such file or directory' }
  })
  on('fs.list', () => ({ value: [] }))
  on('fs.write', ($, e) => {
    if (extra.written) extra.written[e.path] = e.text
    return { value: { isSet: true, version: 1 } }
  })
  on('process.run', ($, e) => {
    const cmd = e.argv.join(' ')
    if (cmd === 'git rev-parse --show-toplevel') return ran('/work/repo\n')
    if (cmd === 'git branch --show-current') return ran('main\n')
    if (cmd === 'git -c core.fsmonitor=false status --short') return ran(' M app.py\n')
    if (cmd === 'git -c log.showSignature=false log --oneline -5') return ran('abc123 fix it\n')
    if (cmd === 'mise env') return ran('', extra.isMiseRefused ? 1 : 0)
    if (isRecordedGcloud(e.argv, 'config', 'list', '--format=json')) return gcloudConfig(e.argv)
    return ran('', 1, 'no pull requests found for branch "main"')
  })
  const made = extra.made ?? { n: 0 }
  on('tool.call', ($, e) => {
    if (e.tool === 'TaskCreate') {
      made.n += 1
      const text = `Task #${made.n} created successfully: ${String((e as { subject?: string }).subject)}`
      return { result: text, text }
    }
    if (e.tool === 'Bash' && /fail/.test(String((e as { command?: string }).command))) return { result: 'Exit code 1', text: 'Exit code 1', isError: true }
    if (e.tool === 'Bash' && /denied/.test(String((e as { command?: string }).command))) return { deny: 'the person said no' } as never
    if (e.tool === 'Bash' && (e as { run_in_background?: boolean }).run_in_background) return { result: 'Command running in background with ID: b1', text: 'Command running in background with ID: b1' }
    return { result: 'ok', text: 'ok' }
  })
  return clock
}

const start = async ($: Engine, clock: ReturnType<typeof mock.clock>) => {
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work/repo' })
  await clock.settle()
}

const mount = ($: Engine, surface: Surface, props: object = {}) => $.ui.mount({ ...BAND, props: { ...BAND.props, ...props }, surface })

const tasks = async ($: Engine, ...subjects: string[]) => {
  for (const subject of subjects) await $.tool.call({ tool: 'TaskCreate', subject, description: 'x', activeForm: `Doing: ${subject}` })
}
const setStatus = (taskId: string, status: 'pending' | 'in_progress' | 'completed' | 'deleted') => ({ tool: 'TaskUpdate', taskId, status }) as const

type Node = { type?: string; key?: string; props?: Record<string, unknown>; hover?: Record<string, unknown>; children?: unknown[] }
const isNode = (v: unknown): v is Node => typeof v === 'object' && v !== null && 'type' in v
function walk(tree: unknown, visit: (n: Node) => void) {
  if (!isNode(tree)) return
  visit(tree)
  for (const child of tree.children ?? []) walk(child, visit)
}
// Widths as a terminal draws them, by a table of this file's own and not the
// band's: a drawn character (an emoji with U+FE0F, a keycap, a joined emoji, a
// flag) is two cells, East Asian wide letters two, marks none.
const WIDE = [[0x1100, 0x115f], [0x2e80, 0x303e], [0x3041, 0x33ff], [0x3400, 0x4dbf], [0x4e00, 0x9fff], [0xa000, 0xa4cf], [0xac00, 0xd7a3], [0xf900, 0xfaff], [0xfe30, 0xfe4f], [0xff00, 0xff60], [0xffe0, 0xffe6], [0x1f300, 0x1f64f], [0x1f680, 0x1f6ff], [0x1f900, 0x1f9ff], [0x20000, 0x3fffd]]
const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
function cellsOwn(text: string): number {
  let n = 0
  for (const { segment } of segmenter.segment(text)) {
    const code = segment.codePointAt(0) ?? 0
    if (/\ufe0f|\u20e3|\u200d/.test(segment) || /^[\u{1f1e6}-\u{1f1ff}]{2}$/u.test(segment)) n += 2
    else if (/^\p{M}+$/u.test(segment) || code < 0x20) n += 0
    else n += WIDE.some(([a, b]) => code >= a! && code <= b!) ? 2 : 1
  }
  return n
}
// A row's width: its texts, a Button's label with its hotkey's `q: `, a gap of one between a Box's children; a card that floats counts nothing.
function widthOf(node: unknown): number {
  if (typeof node === 'string' || typeof node === 'number') return cellsOwn(String(node))
  if (!isNode(node)) return 0
  const props = node.props ?? {}
  if (props.position === 'absolute' || props.display === 'none') return 0
  const kids = (node.children ?? []).flat(9).filter(c => c !== null && c !== undefined && c !== false && c !== '')
  if (node.type === 'Button') return (typeof props.hotkey === 'string' ? 3 : 0) + (typeof props.label === 'string' ? cellsOwn(props.label) : kids.reduce((n: number, c) => n + widthOf(c), 0))
  const widths = kids.map(widthOf)
  if (node.type === 'Box' && String(props.flexDirection ?? 'row').startsWith('column')) return Math.max(0, ...widths)
  const gap = node.type === 'Box' && props.gap ? 1 : 0
  return widths.reduce((a, b) => a + b, 0) + gap * Math.max(0, widths.filter(x => x > 0).length - 1)
}

// The band's rows: the children of its own column, the cockpit's part.
async function rows(ui: Awaited<ReturnType<typeof mount>>): Promise<Node[]> {
  const tree = (await ui.drawn()) as Node
  let band: Node | undefined
  walk(tree, n => {
    if (!band && (n as { part?: { plugin?: string } }).part?.plugin === 'cockpit') band = n
  })
  return ((band?.children ?? []) as Node[]).filter(isNode)
}

for (const surface of SURFACES) {
  test(`${surface}: a task list is a live bar, green once every step is done`, async ($, on) => {
    const clock = engine(on, RECORDED)
    await start($, clock)
    await tasks($, 'Write the spec', 'Build the band', 'Open the PR')
    await $.tool.call(setStatus('1', 'in_progress'))
    const ui = await mount($, surface)
    expect(await ui.find({ type: 'Text', text: /^Tasks$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^❮ Doing: Write the spec · 1 of 3 ❯$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^ {2}0%$/ })).toMatchObject({ props: { color: 'claude' } })
    for (const id of ['1', '2', '3']) await $.tool.call(setStatus(id, 'completed'))
    expect(await ui.find({ type: 'Text', text: /^done in / })).toMatchObject({ props: { color: 'success' } })
    expect(await ui.find({ type: 'Text', text: /^100%$/ })).toMatchObject({ props: { color: 'success' } })
    expect(await ui.find({ type: 'Text', text: /^✓$/ })).toMatchObject({ props: { color: 'success' } })
    await ui.unmount()
  })

  test(`${surface}: the targets row is what the session recorded, an unsafe target marked`, async ($, on) => {
    const clock = engine(on, recordText({ CLOUDSDK_CORE_PROJECT: 'kiosk-staging', CLOUDSDK_CORE_ACCOUNT: 'me@kiosk.io', AWS_PROFILE: 'devops-prod' }, 'prod-db'))
    await start($, clock)
    const ui = await mount($, surface)
    expect(await ui.find({ type: 'Text', text: /^GCP kiosk-staging$/ })).toMatchObject({ props: { color: 'success' } })
    expect(await ui.find({ type: 'Text', text: /^ as me@kiosk\.io$/ })).toMatchObject({ props: { dimColor: true } })
    // Color never says it alone: the error glyph marks what is unsafe.
    expect(await ui.find({ type: 'Text', text: /^✕ AWS devops-prod$/ })).toMatchObject({ props: { color: 'error' } })
    expect(await ui.find({ type: 'Text', text: /^✕ DB prod-db$/ })).toMatchObject({ props: { color: 'error' } })
    // The engine's own drawing beneath is no part of the row: nobody else had anything to say.
    expect(JSON.stringify(await rows(ui))).not.toContain('"engine"')
    await ui.unmount()
  })

  test(`${surface}: what can't be known is said in red, and why on hover`, async ($, on) => {
    const clock = engine(on, recordText({}, 'localhost'), { isMiseRefused: true, files: { '/work/repo/.firebaserc': '{"projects": ["x"]}' } })
    await start($, clock)
    const ui = await mount($, surface)
    expect(await ui.find({ type: 'Text', text: /^✕ mise refused$/ })).toMatchObject({ props: { color: 'error' } })
    expect(await ui.find({ type: 'Text', text: /^✕ Firebase unknown$/ })).toMatchObject({ props: { color: 'error' } })
    expect(await ui.find({ type: 'Text', text: /shape firebase-tools/ })).toBeDefined()
    await ui.unmount()
  })

  test(`${surface}: a reading that throws is "targets unknown", and the first reading says it's under way`, async ($, on) => {
    let release = () => {}
    const hold = new Promise<void>(resolve => (release = resolve))
    const clock = engine(on, RECORDED, { hold })
    await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work/repo' })
    const ui = await mount($, surface)
    expect(await ui.find({ type: 'Text', text: /^reading targets…$/ })).toBeDefined()
    release()
    await clock.settle()
    expect(await ui.find({ type: 'Text', text: /^GCP kiosk-staging$/ })).toBeDefined()
    await ui.unmount()
  })

  test(`${surface}: env unrecorded, and targets unknown when the reading throws`, async ($, on) => {
    const clock = engine(on, undefined)
    await start($, clock)
    await clock.advance(10_000)
    const ui = await mount($, surface)
    expect(await ui.find({ type: 'Text', text: /^✕ env unrecorded$/ })).toMatchObject({ props: { color: 'error' } })
    await ui.unmount()
  })

  test(`${surface}: plan bars, lists of steps and the hover card tell the same facts`, async ($, on) => {
    const plan = '# Ship the cockpit\n\n## Build\n- Write the model\n- Draw the band\n\n## Ship\n- Open the PR\n'
    const clock = engine(on, RECORDED, { files: { '/home/me/.claude/plans/p.md': plan } })
    await start($, clock)
    await $.prompt.attachment({ type: 'plan_mode_exit', text: 'x', origin: { kind: 'engine' }, detail: { hasPlan: true, planFilePath: '/home/me/.claude/plans/p.md' } } as never)
    const ui = await mount($, surface, { bodyColumns: 100 })
    expect(await ui.find({ type: 'Text', text: /^Ship the cockpit$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^no progress reported$/ })).toBeDefined()
    expect((await ui.findAll({ type: 'Text', text: /^⦗$/ })).length).toBe(2)
    expect(await ui.find({ type: 'Text', text: /%$/ })).toBeUndefined()

    await tasks($, 'Write the model', 'Draw the band')
    await $.tool.call(setStatus('1', 'in_progress'))
    await clock.advance(42_000)
    await $.tool.call(setStatus('1', 'completed'))
    await $.tool.call(setStatus('2', 'in_progress'))

    // The hover card: placed over the rows above, hidden until the pointer is on its dot.
    let card: Node | undefined
    walk(await ui.drawn(), n => {
      if (/^step-.+-1$/.test(String(n.props?.key))) card = (n.children as Node[]).find(c => c.props?.position === 'absolute')
    })
    expect(card).toMatchObject({ props: { position: 'absolute', display: 'none' }, hover: { display: 'flex' } })
    const cardText = JSON.stringify(card)
    expect(cardText).toContain('Write the model')
    expect(cardText).toContain('done · Build · 42s')

    // The same facts without hover: the title opens the bar's list.
    const title = (await ui.findAll({ type: 'Button' })).find(b => b.key?.startsWith('steps-'))!
    await ui.press({ key: title.key! })
    expect(await ui.find({ type: 'Text', text: /^Write the model/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^done/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^Build/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^42s/ })).toBeDefined()
    await ui.press({ key: title.key! })
    expect(await ui.find({ type: 'Text', text: /^Write the model/ })).toBeUndefined()
    await ui.unmount()
  })

  test(`${surface}: a bar waits on the person until the next prompt; a failed turn says so`, async ($, on) => {
    const clock = engine(on, RECORDED)
    await start($, clock)
    await tasks($, 'Decide')
    await $.classic.Stop({ stop_hook_active: false, last_assistant_message: 'Should I merge it?' } as never)
    const ui = await mount($, surface)
    expect(await ui.find({ type: 'Text', text: /^needs your input$/ })).toMatchObject({ props: { color: 'warning' } })
    expect(await ui.find({ type: 'Text', text: /^◆$/ })).toMatchObject({ props: { color: 'warning' } })
    await $.prompt.submit({ text: 'yes', origin: { kind: 'composer' } } as never)
    expect(await ui.find({ type: 'Text', text: /^needs your input$/ })).toBeUndefined()
    await $.turn.complete({ turnId: 't', reason: 'error', answer: '', durationMs: 1, isAborted: false } as never)
    expect(await ui.find({ type: 'Text', text: /^the turn ended on an API error$/ })).toMatchObject({ props: { color: 'error' } })
    await $.prompt.submit({ text: 'again', origin: { kind: 'composer' } } as never)
    expect(await ui.find({ type: 'Text', text: /API error/ })).toBeUndefined()
    await ui.unmount()
  })

  test(`${surface}: each running subagent gets a strip, folded with the bar's fold`, async ($, on) => {
    const clock = engine(on, RECORDED, { agents: [agent(0)] })
    await start($, clock)
    await tasks($, 'Review')
    await $.tool.call({ tool: 'Bash', command: 'API_KEY=s3cret shellcheck x.sh', agentId: 'a0' })
    await clock.advance(1000)
    const ui = await mount($, surface)
    expect(await ui.find({ type: 'Text', text: /^review the shell$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^Bash: API_KEY=… shellcheck x\.sh$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /s3cret/ })).toBeUndefined()
    // Drawn as SPEC.md draws a fold: `[▾]`, `[▸]`.
    const fold = (await ui.findAll({ type: 'Button' })).find(b => b.key?.startsWith('fold-'))!
    expect(fold.props.label).toBe('[▾]')
    await ui.press({ key: fold.key! })
    expect(await ui.find({ type: 'Text', text: /^review the shell$/ })).toBeUndefined()
    expect((await ui.find({ key: fold.key! }))?.props.label).toBe('[▸]')
    await ui.unmount()
  })

  test(`${surface}: more than four agents fold into one line, and a choice holds until they are gone`, async ($, on) => {
    const list = [0, 1, 2, 3, 4].map(i => agent(i, i === 1 ? 'waiting' : 'running'))
    const clock = engine(on, RECORDED, { agents: list })
    await start($, clock)
    await $.tool.call({ tool: 'Read', file_path: '/work/repo/x.ts', agentId: 'a4' })
    await clock.advance(1000)
    const ui = await mount($, surface, { bodyColumns: 120 })
    expect(await ui.find({ type: 'Text', text: /^review the shell$/ })).toBeUndefined()
    const line = (await ui.find({ key: 'agents' }))!
    expect(line.text).toContain('5 agents · 4 running · 1 waiting · latest read the spec: Read: x.ts')
    await ui.press({ key: 'agents' })
    expect(await ui.find({ type: 'Text', text: /^review the shell$/ })).toBeDefined()
    // Down to three, the person's choice still holds.
    list.splice(3)
    await clock.advance(1000)
    expect(await ui.find({ type: 'Text', text: /^review the shell$/ })).toBeDefined()
    await ui.press({ key: 'agents' })
    expect(await ui.find({ type: 'Text', text: /^review the shell$/ })).toBeUndefined()
    // Gone, and back: automatic again, rows shown up to four.
    list.splice(0)
    await clock.advance(1000)
    list.push(agent(0))
    // A new agent's first tool call starts the poll again, as in a session.
    await $.tool.call({ tool: 'Read', file_path: '/work/repo/x.ts', agentId: 'a0' })
    await clock.advance(1000)
    expect(await ui.find({ type: 'Text', text: /^review the shell$/ })).toBeDefined()
    await ui.unmount()
  })

  test(`${surface}: hotkeys are unique across the band and given only while it has the keyboard`, async ($, on) => {
    const clock = engine(on, RECORDED, { agents: [agent(0)] })
    await start($, clock)
    await tasks($, 'One')
    for (const id of ['1']) await $.tool.call(setStatus(id, 'completed'))
    await tasks($, 'Two')
    await clock.advance(1000)
    const focused = await mount($, surface, { isFocused: true })
    const keys = (await focused.findAll({ type: 'Button' })).map(b => b.props.hotkey)
    expect(keys.filter(Boolean).length).toBe(keys.length)
    expect(new Set(keys).size).toBe(keys.length)
    // A keyboard column a bar: the top row opens its steps, the home row folds, the bottom row closes.
    expect(keys).toEqual(['q', 'z', 'w', 's', 'x'])
    await focused.unmount()
    const unfocused = await mount($, surface, { isFocused: false })
    expect((await unfocused.findAll({ type: 'Button' })).some(b => b.props.hotkey !== undefined)).toBe(false)
    await unfocused.unmount()
    // Where the surface doesn't say, the band isn't known to have the keyboard: no keys, no labels.
    const unknown = await mount($, surface)
    expect((await unknown.findAll({ type: 'Button' })).some(b => b.props.hotkey !== undefined)).toBe(false)
    await unknown.unmount()
  })

  test(`${surface}: the close Button takes its bar away`, async ($, on) => {
    const clock = engine(on, RECORDED)
    await start($, clock)
    await tasks($, 'One')
    const ui = await mount($, surface)
    const close = (await ui.findAll({ type: 'Button' })).find(b => b.key?.startsWith('close-'))!
    // Drawn as SPEC.md draws it, so its ✕ is never read as the error glyph.
    expect(close.props.label).toBe('[✕]')
    await ui.press({ key: close.key! })
    expect(await ui.find({ type: 'Text', text: /^Tasks$/ })).toBeUndefined()
    expect(await ui.find({ type: 'Text', text: /^GCP kiosk-staging$/ })).toBeDefined()
    // A later update to one of its tasks brings no bar back; new work does.
    await $.tool.call(setStatus('1', 'in_progress'))
    expect(await ui.find({ type: 'Text', text: /^Tasks$/ })).toBeUndefined()
    await tasks($, 'Two')
    expect(await ui.find({ type: 'Text', text: /^Tasks$/ })).toBeDefined()
    await ui.unmount()
  })

  test(`${surface}: every row is one line at every width, and the band keeps to its rows`, { timeoutMs: 60_000 }, async ($, on) => {
    const clock = engine(on, recordText({ CLOUDSDK_CORE_PROJECT: 'kiosk-staging', AWS_PROFILE: 'acme-company-production-eu-west1' }, 'ep-cool-pooler.neon.tech'), { agents: [0, 1, 2].map(i => agent(i)) })
    await start($, clock)
    await tasks($, 'Write the spec', 'Build the band and every one of its tests', '仕様を書く')
    await $.tool.call(setStatus('2', 'in_progress'))
    await $.session.measure({ context: {} as never, rateLimits: [{ kind: 'five_hour', percentUsed: 63 }], changed: ['rateLimits'] } as never)
    await $.tool.call({ tool: 'Read', file_path: '/work/repo/hooks/band/index.tsx', agentId: 'a0' })
    await clock.advance(65_000)
    for (const bodyColumns of [28, 33, 40, 48, 60, 80, 120]) {
      for (const isFocused of [true, false]) {
        const ui = await mount($, surface, { bodyColumns, isFocused })
        for (const row of await rows(ui)) expect([bodyColumns, widthOf(row) <= bodyColumns]).toEqual([bodyColumns, true])
        // `prod` never leaves a target's name.
        expect(JSON.stringify(await ui.drawn())).toContain('production')
        await ui.unmount()
      }
    }
    for (const maxRows of [2, 3, 4, 8]) {
      const ui = await mount($, surface, { maxRows })
      expect([maxRows, (await rows(ui)).length <= maxRows]).toEqual([maxRows, true])
      // What doesn't fit is said.
      if (maxRows < 6) expect([maxRows, (await ui.find({ type: 'Text', text: /^\+\d+ (?:more|bars?|agents?)$/ })) !== undefined]).toEqual([maxRows, true])
      await ui.unmount()
    }
  })

  test(`${surface}: usage shows amber from 50%, red from 80%, with its reset time, and by its window's name`, async ($, on) => {
    const clock = engine(on, RECORDED)
    await start($, clock)
    const soon = new Date(clock.now() + 5 * 60_000)
    const later = new Date(clock.now() + 5 * 24 * 60 * 60_000)
    const time = (d: Date) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
    const measure_ = (...rateLimits: object[]) => $.session.measure({ context: {} as never, rateLimits, changed: ['rateLimits'] } as never)
    const five = (percentUsed: number) => ({ kind: 'five_hour', percentUsed, resetsAt: soon.toISOString() })
    const week = (percentUsed: number) => ({ kind: 'seven_day', percentUsed, resetsAt: later.toISOString() })
    await measure_(five(42))
    const ui = await mount($, surface, { bodyColumns: 120 })
    const said = async () => (await ui.findAll({ type: 'Text', text: /^(weekly )?usage \d/ })).map(t => ({ text: t.text, color: t.props.color }))
    expect(await said()).toEqual([])
    await measure_(five(63))
    expect(await said()).toContainEqual({ text: `usage 63% · resets ${time(soon)}`, color: 'warning' })
    await measure_(five(85))
    expect(await said()).toContainEqual({ text: `usage 85% · resets ${time(soon)}`, color: 'error' })
    // On a plan with a weekly window alone, or a fuller one, that is the one to know of: with the day it resets.
    const day = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][later.getDay()]
    for (const windows of [[week(53)], [five(12), week(53)], [week(53), five(12)]]) {
      await measure_(...windows)
      expect(await said()).toContainEqual({ text: `weekly usage 53% · resets ${day} ${time(later)}`, color: 'warning' })
    }
    await ui.unmount()
  })

  test(`${surface}: other areas' parts stand at the end of the targets row, each apart`, { timeoutMs: 20_000 }, async ($, on) => {
    const clock = engine(on, RECORDED, { segments: true })
    await start($, clock)
    const ui = await mount($, surface, { bodyColumns: 60 })
    const all = await rows(ui)
    const last = JSON.stringify(all.slice(-2))
    expect(last).toContain('✕ CI failing')
    expect(last).toContain('cache 2m left')
    expect(last.indexOf('GCP kiosk-staging')).toBeLessThan(last.indexOf('✕ CI failing'))
    // Each part apart: a separator stands between the two.
    expect(last.slice(last.indexOf('✕ CI failing'))).toContain(' · ')
    await ui.unmount()
  })

  test(`${surface}: two parts from other areas never push the band's own targets out of the row`, { timeoutMs: 30_000 }, async ($, on) => {
    const clock = engine(on, RECORDED, { segments: true, agents: [0, 1, 2].map(i => agent(i)) })
    await start($, clock)
    await $.tool.call({ tool: 'Read', file_path: '/work/repo/x.ts', agentId: 'a0' })
    await clock.advance(1000)
    for (const bodyColumns of [28, 36, 48]) {
      for (const maxRows of [2, 4, 8]) {
        const ui = await mount($, surface, { bodyColumns, maxRows })
        const all = await rows(ui)
        const said = JSON.stringify(all)
        // The project and the database stay, whatever else the row is asked to hold.
        expect([bodyColumns, maxRows, said.includes('-staging'), said.includes('DB localhost')]).toEqual([bodyColumns, maxRows, true, true])
        expect([bodyColumns, maxRows, /\+\d+ targets?/.test(said)]).toEqual([bodyColumns, maxRows, false])
        for (const row of all) expect([bodyColumns, maxRows, widthOf(row) <= bodyColumns]).toEqual([bodyColumns, maxRows, true])
        await ui.unmount()
      }
    }
  })

  test(`${surface}: collapsed, a glance and no layout; under a survey, the engine's own`, async ($, on) => {
    const clock = engine(on, RECORDED, { agents: [agent(0)] })
    await start($, clock)
    await tasks($, 'One')
    await $.tool.call({ tool: 'Read', file_path: '/work/repo/x.ts', agentId: 'a0' })
    await clock.advance(1000)
    const collapsed = await mount($, surface, { isCollapsed: true })
    expect(await collapsed.find({ type: 'Text', text: /^1 bar · 1 agent$/ })).toBeDefined()
    expect(await collapsed.find({ type: 'Button' })).toBeUndefined()
    await collapsed.unmount()
    const survey = await mount($, surface, { hasSurvey: true })
    expect(await survey.find({ type: 'Text', text: /^Tasks$/ })).toBeUndefined()
    await survey.unmount()
  })
}

test('/cockpit progress hides the progress part and shows it again; /cockpit targets says why', async ($, on) => {
  const clock = engine(on, RECORDED)
  await start($, clock)
  await tasks($, 'Write')
  const run = (args: string) => $.command.run({ command: 'cockpit', args, origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 120 } })
  expect((await run('progress')) as unknown).toMatchObject({ text: 'progress hidden; /cockpit progress shows it again' })
  const ui = await mount($, 'terminal')
  expect(await ui.find({ type: 'Text', text: /^Tasks$/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /^GCP kiosk-staging$/ })).toBeDefined()
  expect((await run('progress')) as unknown).toMatchObject({ text: 'progress shown' })
  expect(await ui.find({ type: 'Text', text: /^Tasks$/ })).toBeDefined()
  expect((await run('targets')) as unknown).toMatchObject({ text: 'GCP kiosk-staging as me@kiosk.io (safe); DB localhost (safe)' })
  await ui.unmount()
})

test('a command name another plugin holds costs that command, not the targets', async ($, on) => {
  const clock = engine(on, RECORDED, { areCommandsTaken: true })
  await start($, clock)
  const ui = await mount($, 'terminal')
  expect(await ui.find({ type: 'Text', text: /^GCP kiosk-staging$/ })).toBeDefined()
  await ui.unmount()
})

test('a subagent task list stays its own', async ($, on) => {
  const clock = engine(on, RECORDED)
  await start($, clock)
  await $.tool.call({ tool: 'TaskCreate', subject: 'Agent work', description: 'x', agentId: 'a1' })
  const ui = await mount($, 'terminal')
  expect(await ui.find({ type: 'Text', text: /^Tasks$/ })).toBeUndefined()
  await ui.unmount()
})

test('/handoff keeps the test runner and its status, never the command', async ($, on) => {
  const written: Record<string, string> = {}
  const clock = engine(on, RECORDED, { written })
  await start($, clock)
  await $.tool.call({ tool: 'Bash', command: 'DATABASE_URL=postgres://u:hunter2@h/d uv run pytest -k fail' })
  const answer = await $.command.run({ command: 'cockpit-handoff', args: 'facts', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 120 } })
  expect(answer as unknown).toMatchObject({ text: 'handoff note written to /home/me/.claude/handoffs/repo-20261224-0000.md'.replace('20261224-0000', (answer as { text: string }).text.slice(-16, -3)) })
  const note = Object.values(written)[0]!
  expect(note).toContain('`uv run pytest`: exit 1, failed')
  expect(note).not.toContain('hunter2')
  expect(note).not.toContain('DATABASE_URL')
  // A runner whose status is not its own says so.
  await $.tool.call({ tool: 'Bash', command: 'pytest | tail -5' })
  await $.command.run({ command: 'cockpit-handoff', args: 'facts', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 120 } })
  expect(Object.values(written).at(-1)).toContain('`pytest`: exit status not known')
})

test('a hook of the band that fails breaks neither the call nor the turn', async ($, on) => {
  const clock = engine(on, RECORDED, { hasNoId: true })
  await start($, clock)
  // The reading threw: targets unknown, in red.
  const ui = await mount($, 'terminal')
  expect(await ui.find({ type: 'Text', text: /^✕ targets unknown$/ })).toMatchObject({ props: { color: 'error' } })
  // A malformed call still gets the engine's answer.
  expect(await $.tool.call({ tool: 'TaskUpdate', taskId: undefined as never, status: 'bogus' as never })).toMatchObject({ text: 'ok' })
  expect(await $.tool.call({ tool: 'TodoWrite', todos: [{ content: 7 as never, activeForm: null as never, status: 'pending' }] })).toMatchObject({ text: 'ok' })
  expect(await $.turn.complete({ turnId: 't', reason: 'answer', answer: 'done', durationMs: 1, isAborted: false } as never)).toMatchObject({ text: 'engine' })
  expect(await ui.find({ type: 'Text', text: /^✕ targets unknown$/ })).toBeDefined()
  await ui.unmount()
})

// ── settings ──

test('sounds off: nothing plays', { options: ALONE }, async ($, on) => {
  const plays: string[] = []
  const clock = engine(on, RECORDED, { plays })
  await start($, clock)
  await tasks($, 'One')
  await $.tool.call(setStatus('1', 'completed'))
  await $.tool.call({ tool: 'Bash', command: 'pytest fail' })
  expect(plays).toEqual([])
})

test('sounds on: one chime per change of state, never one per redraw or per agent', { options: { ...ALONE, sounds: true } }, async ($, on) => {
  const plays: string[] = []
  const clock = engine(on, RECORDED, { plays, agents: [agent(0), agent(1)] })
  await start($, clock)
  await tasks($, 'One', 'Two')
  await $.tool.call(setStatus('1', 'completed'))
  await $.tool.call(setStatus('2', 'completed'))
  const ui = await mount($, 'terminal')
  for (let i = 0; i < 3; i++) await ui.redraw()
  await clock.advance(3000)
  expect(plays).toEqual(['sounds/done.wav'])
  await tasks($, 'Ask')
  await $.classic.Stop({ stop_hook_active: false, last_assistant_message: 'Which one?' } as never)
  await $.classic.Stop({ stop_hook_active: false, last_assistant_message: 'Still: which one?' } as never)
  expect(plays).toEqual(['sounds/done.wav', 'sounds/decision.wav'])
  // Tests that keep failing chime once, when they start.
  await $.tool.call({ tool: 'Bash', command: 'pytest fail' })
  await $.tool.call({ tool: 'Bash', command: 'pytest fail again' })
  expect(plays).toEqual(['sounds/done.wav', 'sounds/decision.wav', 'sounds/error.wav'])
  await $.tool.call({ tool: 'Bash', command: 'pytest' })
  await $.tool.call({ tool: 'Bash', command: 'pytest fail' })
  expect(plays.filter(p => p === 'sounds/error.wav').length).toBe(2)
  await ui.unmount()
})

test('autoCloseSeconds is brought into range: 5 to 600, 30 when it is no number', () => {
  const kept = (value: unknown) => bandOptions({ autoCloseSeconds: value as never }).keepMs / 1000
  expect([kept(30), kept(0), kept(-4), kept(99_999), kept(12.6), kept('x'), kept(true), kept(''), kept(undefined), kept(Number.NaN)]).toEqual([30, 5, 5, 600, 13, 30, 30, 30, 30, 30])
  expect(bandOptions({ agents: false }).showAgents).toBe(false)
  expect(bandOptions({}).showAgents).toBe(true)
})

for (const [seconds, keptMs] of [[10, 10_000], [0, 5_000], [12.6, 13_000]] as const) {
  test(`a finished bar dims, then fades after autoCloseSeconds (${seconds} keeps it ${keptMs / 1000}s)`, { options: { autoCloseSeconds: seconds }, timeoutMs: 30_000 }, async ($, on) => {
    const clock = engine(on, RECORDED)
    await start($, clock)
    await tasks($, 'One')
    await $.tool.call(setStatus('1', 'completed'))
    const ui = await mount($, 'terminal')
    await clock.advance(keptMs - 1000)
    expect(await ui.find({ type: 'Text', text: /^Tasks$/ })).toMatchObject({ props: { dimColor: true } })
    await clock.advance(2000)
    expect(await ui.find({ type: 'Text', text: /^Tasks$/ })).toBeUndefined()
    await ui.unmount()
  })
}

test('agents off: no strips, and no agents line', { options: { agents: false } }, async ($, on) => {
  const clock = engine(on, RECORDED, { agents: [0, 1, 2, 3, 4, 5].map(i => agent(i)) })
  await start($, clock)
  await tasks($, 'One')
  await clock.advance(1000)
  const ui = await mount($, 'terminal')
  expect(await ui.find({ type: 'Text', text: /review the shell/ })).toBeUndefined()
  expect(await ui.find({ key: 'agents' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /^Tasks$/ })).toBeDefined()
  await ui.unmount()
})

test('effects off: a running bar is drawn still', { options: { effects: false } }, async ($, on) => {
  const clock = engine(on, RECORDED)
  await start($, clock)
  await tasks($, 'One')
  await $.tool.call(setStatus('1', 'in_progress'))
  await $.turn.start({ text: 'go', turnId: 't1' } as never)
  const ui = await mount($, 'terminal', { isWorking: true })
  const glyphs = new Set<string>()
  for (let i = 0; i < 6; i++) {
    await clock.advance(160)
    glyphs.add((await ui.find({ type: 'Text', text: /^[◐◓◑◒]$/ }))!.text)
  }
  expect([...glyphs]).toEqual(['◐'])
  await ui.unmount()
})

test('band off: nothing drawn, and /cockpit says why', { options: { band: false } }, async ($, on) => {
  const clock = engine(on, RECORDED)
  await start($, clock)
  await tasks($, 'One')
  const ui = await mount($, 'terminal')
  expect(await ui.find({ type: 'Text', text: /^Tasks$/ })).toBeUndefined()
  commands($)
  // The sidebar's command stays: what it is asked for is off, and it says so.
  for (const word of ['progress', 'targets']) expect(await command('cockpit', word)).toMatchObject({ text: 'the band is switched off in /config' })
  await ui.unmount()
})

// ── found on febcbf1, each first seen failing ──

const command = (name: string, args = '') => $command(name, args)
let $command: (name: string, args: string) => Promise<unknown> = async () => undefined
const commands = ($: Engine) => {
  $command = (name, args) => $.command.run({ command: name, args, origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 120 } })
}

for (const surface of SURFACES) {
  test(`${surface}: rows with emoji made of several code points stay one line, measured by a table of the test's own`, { timeoutMs: 60_000 }, async ($, on) => {
    const clock = engine(on, RECORDED, { agents: [{ ...agent(0), description: '✔️✔️✔️ check ✔️ the ✔️ docs ✔️✔️✔️✔️✔️✔️✔️✔️' }] })
    await start($, clock)
    await tasks($, '⚠️ Fix the flaky ⚠️ login test ⚠️ on CI ⚠️', '1️⃣ first, then 👩‍💻 review', '❤️ ship')
    await $.tool.call(setStatus('1', 'in_progress'))
    await $.tool.call({ tool: 'Bash', command: 'echo ⚠️⚠️⚠️⚠️⚠️⚠️⚠️⚠️⚠️⚠️', agentId: 'a0' })
    await clock.advance(1000)
    for (const bodyColumns of [28, 36, 48, 60, 80, 100]) {
      for (const isFocused of [true, false]) {
        const ui = await mount($, surface, { bodyColumns, isFocused })
        for (const row of await rows(ui)) expect([bodyColumns, isFocused, widthOf(row) <= bodyColumns]).toEqual([bodyColumns, isFocused, true])
        await ui.unmount()
      }
    }
  })

  test(`${surface}: the band takes the monospaced face, and its running numbers keep one width`, async ($, on) => {
    const clock = engine(on, RECORDED)
    await start($, clock)
    await tasks($, 'One', 'Two')
    await $.tool.call(setStatus('1', 'in_progress'))
    const ui = await mount($, surface, { bodyColumns: 100 })
    const band = (await ui.drawn()) as Node
    let mono = 0
    walk(band, n => void (n.props?.mono === true && (mono += 1)))
    expect(mono).toBeGreaterThan(0)
    expect(await ui.find({ type: 'Text', text: /^ {2}0%$/ })).toMatchObject({ props: { tabular: true } })
    await ui.unmount()
  })
}

test('a record that comes seconds after the start is waited for, and never shows as unrecorded', async ($, on) => {
  const files: Record<string, string> = {}
  const clock = engine(on, undefined, { files })
  await start($, clock)
  const ui = await mount($, 'terminal')
  for (let second = 0; second < 4; second += 1) {
    expect(await ui.find({ type: 'Text', text: /^reading targets…$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /env unrecorded/ })).toBeUndefined()
    await clock.advance(1000)
  }
  files[RECORD_PATH] = RECORDED
  await clock.advance(1000)
  expect(await ui.find({ type: 'Text', text: /^GCP kiosk-staging$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /env unrecorded/ })).toBeUndefined()
  await ui.unmount()
})

test('/clear: the old conversation goes, the folder stays, and the targets are read for the new session', async ($, on) => {
  const session = { id: 's1' }
  const made = { n: 0 }
  const written: Record<string, string> = {}
  const clock = engine(on, RECORDED, { session, written, made })
  await start($, clock)
  commands($)
  await tasks($, 'Old one', 'Old two')
  await $.tool.call(setStatus('1', 'in_progress'))
  await $.tool.call({ tool: 'Bash', command: 'pytest' })
  const ui = await mount($, 'terminal')
  // The person closes the old bar: its ids would hold the new conversation's #1 and #2.
  const close = (await ui.findAll({ type: 'Button' })).find(b => b.key?.startsWith('close-'))!
  await ui.press({ key: close.key! })
  await tasks($, 'Kept one')
  session.id = 's2'
  made.n = 0
  await $.session.end({ reason: 'clear', sessionId: 's1', resume: {} } as never)
  await clock.settle()
  expect(await ui.find({ type: 'Text', text: /Kept one/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /^Tasks$/ })).toBeUndefined()
  // The record is the session's: s2 has none yet, and it gets the time to come.
  expect(await ui.find({ type: 'Text', text: /^reading targets…$/ })).toBeDefined()
  await clock.advance(10_000)
  expect(await ui.find({ type: 'Text', text: /^✕ env unrecorded$/ })).toBeDefined()
  // The new conversation numbers its tasks from 1 again, and they are its own.
  await tasks($, 'New one', 'New two')
  await $.tool.call(setStatus('1', 'in_progress'))
  expect(await ui.find({ type: 'Text', text: /^❮ Doing: New one · 1 of 2 ❯$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Old/ })).toBeUndefined()
  // The last test run was the old conversation's.
  await command('cockpit-handoff', 'facts')
  expect(Object.values(written).at(-1)).toContain('None observed this session.')
  await ui.unmount()
})

test('a test run sent to the background, or only asked its version, is no passing run', async ($, on) => {
  const written: Record<string, string> = {}
  const clock = engine(on, RECORDED, { written })
  await start($, clock)
  commands($)
  await $.tool.call({ tool: 'Bash', command: 'uv run pytest', run_in_background: true } as never)
  await command('cockpit-handoff', 'facts')
  expect(Object.values(written).at(-1)).toContain('`uv run pytest`: sent to the background: its exit status was not seen')
  await $.tool.call({ tool: 'Bash', command: 'pytest --version' })
  await command('cockpit-handoff', 'facts')
  expect(Object.values(written).at(-1)).toContain('`uv run pytest`: sent to the background')
})

test("a subagent's test run is its own: the main run stays, and nothing chimes", { options: { ...ALONE, sounds: true } }, async ($, on) => {
  const plays: string[] = []
  const written: Record<string, string> = {}
  const clock = engine(on, RECORDED, { plays, written })
  await start($, clock)
  commands($)
  await $.tool.call({ tool: 'Bash', command: 'pytest' })
  await $.tool.call({ tool: 'Bash', command: 'pytest fail', agentId: 'a1' })
  await command('cockpit-handoff', 'facts')
  expect(Object.values(written).at(-1)).toContain('`pytest`: exit 0, passed')
  expect(plays).toEqual([])
})

test('a denied test run is not a failing one', { options: { ...ALONE, sounds: true } }, async ($, on) => {
  const plays: string[] = []
  const written: Record<string, string> = {}
  const clock = engine(on, RECORDED, { plays, written })
  await start($, clock)
  commands($)
  await $.tool.call({ tool: 'Bash', command: 'pytest denied' })
  await command('cockpit-handoff', 'facts')
  expect(Object.values(written).at(-1)).toContain('`pytest`: not run: the call was denied')
  expect(plays).toEqual([])
})

test('a todo list closed stays closed while Claude resends it; a different list is new work', async ($, on) => {
  const clock = engine(on, RECORDED)
  await start($, clock)
  const todo = (...items: [string, 'pending' | 'in_progress' | 'completed'][]) => $.tool.call({ tool: 'TodoWrite', todos: items.map(([content, status]) => ({ content, status, activeForm: content })) })
  await todo(['A', 'in_progress'], ['B', 'pending'])
  const ui = await mount($, 'terminal')
  const close = (await ui.findAll({ type: 'Button' })).find(b => b.key?.startsWith('close-'))!
  await ui.press({ key: close.key! })
  await todo(['A', 'completed'], ['B', 'pending'])
  expect(await ui.find({ type: 'Text', text: /^Tasks$/ })).toBeUndefined()
  await todo(['A', 'completed'], ['B', 'pending'], ['C', 'pending'])
  expect(await ui.find({ type: 'Text', text: /^Tasks$/ })).toBeDefined()
  await ui.unmount()
})

test("a subagent's TaskUpdate, TodoWrite and failed turn leave the main bars as they are", async ($, on) => {
  const clock = engine(on, RECORDED)
  await start($, clock)
  await tasks($, 'Main one')
  await $.tool.call({ ...setStatus('1', 'completed'), agentId: 'a1' } as never)
  await $.tool.call({ tool: 'TodoWrite', todos: [{ content: 'Agent todo', status: 'pending', activeForm: 'x' }], agentId: 'a1' } as never)
  await $.turn.complete({ turnId: 't', reason: 'error', answer: '', durationMs: 1, isAborted: false, agentId: 'a1' } as never)
  const ui = await mount($, 'terminal')
  expect(await ui.find({ type: 'Text', text: /^0 of 1 done$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Agent todo|API error/ })).toBeUndefined()
  expect(await ui.findAll({ type: 'Text', text: /^Tasks$/ })).toHaveLength(1)
  // The main loop's own refusal marks the bar.
  await $.turn.complete({ turnId: 't', reason: 'refusal', answer: '', durationMs: 1, isAborted: false } as never)
  expect(await ui.find({ type: 'Text', text: /^the model refused$/ })).toMatchObject({ props: { color: 'error' } })
  await ui.unmount()
})

test('an agent list that fails keeps the last rows and the choice, says so, and comes back', async ($, on) => {
  const list = [0, 1, 2, 3, 4].map(i => agent(i))
  const agentsFail = { now: false }
  const clock = engine(on, RECORDED, { agents: list, agentsFail })
  await start($, clock)
  await $.tool.call({ tool: 'Read', file_path: '/work/repo/x.ts', agentId: 'a0' })
  await clock.advance(1000)
  const ui = await mount($, 'terminal', { bodyColumns: 120 })
  await ui.press({ key: 'agents' })
  expect(await ui.find({ type: 'Text', text: /^review the shell$/ })).toBeDefined()
  agentsFail.now = true
  await clock.advance(1000)
  expect(await ui.find({ type: 'Text', text: /^review the shell$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /agents not read now/ })).toMatchObject({ props: { color: 'warning' } })
  agentsFail.now = false
  await clock.advance(1000)
  expect(await ui.find({ type: 'Text', text: /not read now/ })).toBeUndefined()
  // The choice held through the failure.
  expect(await ui.find({ type: 'Text', text: /^review the shell$/ })).toBeDefined()
  await ui.unmount()
})

test('four agents stay open as rows; a fifth folds them into one line', async ($, on) => {
  const list = [0, 1, 2, 3].map(i => agent(i))
  const clock = engine(on, RECORDED, { agents: list })
  await start($, clock)
  await $.tool.call({ tool: 'Read', file_path: '/work/repo/x.ts', agentId: 'a0' })
  await clock.advance(1000)
  const ui = await mount($, 'terminal', { bodyColumns: 120 })
  expect(await ui.find({ type: 'Text', text: /^scan secrets$/ })).toBeDefined()
  list.push(agent(4))
  await clock.advance(1000)
  expect(await ui.find({ type: 'Text', text: /^scan secrets$/ })).toBeUndefined()
  expect((await ui.find({ key: 'agents' }))?.text).toContain('5 agents')
  await ui.unmount()
})

test('/cockpit with a word it does not know changes nothing; hidden, the agent rows go too', async ($, on) => {
  const clock = engine(on, RECORDED, { agents: [agent(0)] })
  await start($, clock)
  commands($)
  await tasks($, 'Write')
  await $.tool.call({ tool: 'Read', file_path: '/work/repo/x.ts', agentId: 'a0' })
  await clock.advance(1000)
  expect(JSON.stringify(await command('cockpit', 'target'))).toContain("doesn't know")
  const ui = await mount($, 'terminal')
  expect(await ui.find({ type: 'Text', text: /^Tasks$/ })).toBeDefined()
  await command('cockpit', 'progress')
  expect(await ui.find({ type: 'Text', text: /^Tasks$/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /^review the shell$/ })).toBeUndefined()
  await ui.unmount()
})

test('what went wrong is masked before it is shown', async ($, on) => {
  const secret = 'Zq7' + 'Lm2Rt9Xw4Kp8'
  const clock = engine(on, RECORDED, { hasNoId: true, idError: `failed: TOKEN=${secret} https://me:${secret}@x.io` })
  await start($, clock)
  commands($)
  const said = JSON.stringify(await command('cockpit', 'targets'))
  expect(said).toContain('unknown')
  expect(said).not.toContain(secret)
})

test('a question with no bar open still chimes, once', { options: { ...ALONE, sounds: true } }, async ($, on) => {
  const plays: string[] = []
  const clock = engine(on, RECORDED, { plays })
  await start($, clock)
  await $.classic.Stop({ stop_hook_active: false, last_assistant_message: 'Which database should I use?' } as never)
  expect(plays).toEqual(['sounds/decision.wav'])
})

test('only the 5-hour window is usage; a window past its reset says nothing', async ($, on) => {
  const clock = engine(on, RECORDED)
  await start($, clock)
  const now = await clock.now()
  await $.session.measure({ context: {} as never, rateLimits: [{ kind: 'seven_day', percentUsed: 95 }], changed: ['rateLimits'] } as never)
  const ui = await mount($, 'terminal', { bodyColumns: 120 })
  expect(await ui.find({ type: 'Text', text: /^usage/ })).toBeUndefined()
  await $.session.measure({ context: {} as never, rateLimits: [{ kind: 'five_hour', percentUsed: 91, resetsAt: new Date(now + 60_000).toISOString() }], changed: ['rateLimits'] } as never)
  expect(await ui.find({ type: 'Text', text: /^usage 91%/ })).toBeDefined()
  await clock.advance(3 * 3_600_000)
  await ui.redraw()
  expect(await ui.find({ type: 'Text', text: /^usage/ })).toBeUndefined()
  await ui.unmount()
})

test('the targets are read again when the folder changes and when a turn ends', async ($, on) => {
  const files: Record<string, string> = {}
  const clock = engine(on, RECORDED, { files })
  await start($, clock)
  const ui = await mount($, 'terminal')
  expect(await ui.find({ type: 'Text', text: /^Firebase/ })).toBeUndefined()
  files['/work/repo/.firebaserc'] = '{"projects": {"default": "site-dev"}}'
  await $.classic.CwdChanged({ old_cwd: '/work', new_cwd: '/work/repo' } as never)
  await clock.settle()
  expect(await ui.find({ type: 'Text', text: /^Firebase site-dev$/ })).toBeDefined()
  files['/work/repo/.firebaserc'] = '{"projects": {"default": "site-prod"}}'
  await $.turn.complete({ turnId: 't', reason: 'answer', answer: 'done', durationMs: 1, isAborted: false } as never)
  await clock.settle()
  expect(await ui.find({ type: 'Text', text: /^✕ Firebase site-prod$/ })).toBeDefined()
  await ui.unmount()
})

// With effects off nothing moves for the animation clock, so every redraw counted here is the band's own.
test('a turn starts the clock; at rest, between turns, nothing is read or drawn, and an open bar says when it started', { options: { ...ALONE, effects: false } }, async ($, on) => {
  const seen = { agentLists: 0, renders: 0 }
  const clock = engine(on, RECORDED, { seen })
  await start($, clock)
  await tasks($, 'Write the spec', 'Review')
  await $.tool.call(setStatus('1', 'in_progress'))
  await $.turn.start({ text: 'go', turnId: 't1' } as never)
  const ui = await mount($, 'terminal', { isWorking: true, bodyColumns: 100 })
  const before = seen.renders
  await clock.advance(5000)
  // Times move once a second while Claude works.
  expect(seen.renders - before).toBeGreaterThan(2)
  await $.turn.complete({ turnId: 't1', reason: 'answer', answer: 'done', durationMs: 1, isAborted: false } as never)
  await clock.advance(2000)
  await ui.unmount()
  const idle = await mount($, 'terminal', { isWorking: false, bodyColumns: 100 })
  expect(await idle.find({ type: 'Text', text: /^since \d\d:\d\d$/ })).toBeDefined()
  const [lists, renders] = [seen.agentLists, seen.renders]
  await clock.advance(600_000)
  expect([seen.agentLists - lists, seen.renders - renders]).toEqual([0, 0])
  await idle.unmount()
})

test('hidden or collapsed, the band reads who runs but draws nothing again', { options: ALONE }, async ($, on) => {
  const seen = { agentLists: 0, renders: 0 }
  const clock = engine(on, RECORDED, { seen, agents: [agent(0), agent(1)] })
  await start($, clock)
  commands($)
  await $.tool.call({ tool: 'Read', file_path: '/work/repo/x.ts', agentId: 'a0' })
  await clock.advance(1000)
  await command('cockpit', 'progress')
  const hidden = await mount($, 'terminal')
  const renders = seen.renders
  await clock.advance(10_000)
  expect(seen.renders - renders).toBe(0)
  await hidden.unmount()
  // Hidden, nothing on screen shows an agent: none is read. Shown again, they are read at once.
  const hiddenLists = seen.agentLists
  await clock.advance(10_000)
  expect(seen.agentLists - hiddenLists).toBe(0)
  await command('cockpit', 'progress')
  await clock.settle()
  expect(seen.agentLists - hiddenLists).toBe(1)
  const shownAgain = await mount($, 'terminal')
  await clock.advance(3000)
  expect(seen.agentLists - hiddenLists).toBeGreaterThan(2)
  expect(JSON.stringify(await rows(shownAgain))).toContain('review the shell')
  await shownAgain.unmount()
  const collapsed = await mount($, 'terminal', { isCollapsed: true })
  const lists = seen.agentLists
  await clock.advance(10_000)
  // The glance counts agents, so who runs is read; their tokens draw nothing.
  expect(seen.agentLists - lists).toBeGreaterThan(0)
  expect(await collapsed.find({ type: 'Text', text: /^2 agents$/ })).toBeDefined()
  await collapsed.unmount()
})

test('what the height leaves out is named by its kind, never as more targets', async ($, on) => {
  const clock = engine(on, RECORDED, { agents: [agent(0), agent(1)] })
  await start($, clock)
  await tasks($, 'One')
  await $.tool.call(setStatus('1', 'completed'))
  await tasks($, 'Two')
  await $.tool.call({ tool: 'Read', file_path: '/work/repo/x.ts', agentId: 'a0' })
  await clock.advance(1000)
  const ui = await mount($, 'terminal', { maxRows: 2, bodyColumns: 120 })
  const said = JSON.stringify(await rows(ui))
  expect(said).toMatch(/\+1 bar\b/)
  expect(said).toMatch(/\+2 agents/)
  expect(said).not.toMatch(/\+\d+ more/)
  await ui.unmount()
})

test('at one row the band is one row', async ($, on) => {
  const clock = engine(on, RECORDED)
  await start($, clock)
  await tasks($, 'One', 'Two', 'Three')
  for (const bodyColumns of [28, 48, 80]) {
    const ui = await mount($, 'terminal', { maxRows: 1, bodyColumns })
    expect([bodyColumns, (await rows(ui)).length]).toEqual([bodyColumns, 1])
    await ui.unmount()
  }
})

test('hidden, a finished bar still fades, and an agent that starts meanwhile is there when the band is shown', { options: ALONE }, async ($, on) => {
  const seen = { agentLists: 0, renders: 0 }
  const running: object[] = []
  const clock = engine(on, RECORDED, { seen, agents: running })
  await start($, clock)
  commands($)
  await tasks($, 'One')
  await $.tool.call(setStatus('1', 'completed'))
  await command('cockpit', 'progress')
  running.push(agent(0))
  await clock.advance(40_000)
  expect(seen.agentLists).toBe(0)
  await command('cockpit', 'progress')
  await clock.settle()
  const ui = await mount($, 'terminal')
  const said = JSON.stringify(await rows(ui))
  expect(said).toContain('review the shell')
  // The bar's thirty seconds passed while it was hidden.
  expect(said).not.toContain('Tasks')
  await ui.unmount()
})

test("a plan's file is read only when it is a Markdown file, whatever path the note names", { options: ALONE }, async ($, on) => {
  const read: string[] = []
  const plan = '# Ship the cockpit\n\n- Write the model\n'
  const clock = engine(on, RECORDED, { reads: read, files: { '/work/repo/.env': plan, '/work/repo/credentials.json': plan, '/home/me/.claude/plans/P.MD': plan } })
  await start($, clock)
  const named = ['/work/repo/.env', '/work/repo/credentials.json', '/work/repo/.env.md/../.env', '/work/repo/plan.md\u0000.env']
  for (const planFilePath of named) {
    await $.prompt.attachment({ type: 'plan_mode_exit', text: 'x', origin: { kind: 'engine' }, detail: { hasPlan: true, planFilePath } } as never)
  }
  // Only the paths the notes named are looked for: other reads are other matters.
  expect(read.filter(path => named.includes(path) || /\.env|credentials/.test(path))).toEqual([])
  const none = await mount($, 'terminal')
  expect(JSON.stringify(await rows(none))).not.toContain('Ship the cockpit')
  await none.unmount()
  // Without case: `.MD` is one.
  await $.prompt.attachment({ type: 'plan_mode_exit', text: 'x', origin: { kind: 'engine' }, detail: { hasPlan: true, planFilePath: '/home/me/.claude/plans/P.MD' } } as never)
  expect(read).toContain('/home/me/.claude/plans/P.MD')
  const ui = await mount($, 'terminal')
  expect(await ui.find({ type: 'Text', text: /^Ship the cockpit$/ })).toBeDefined()
  await ui.unmount()
})
