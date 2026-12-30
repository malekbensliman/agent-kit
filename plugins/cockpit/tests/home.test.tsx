import { expect, mock, test } from 'claude-code/testing'
import type { Plugin, TestBody } from 'claude-code/testing'
import { atom, update } from 'claude-code'
import type { ElementTable, RenderElement } from 'claude-code'

import { agentsGlance } from '../hooks/agents'
import { cells } from '../hooks/band/cells'
import { cacheGlance } from '../hooks/cache'
import { filesGlance } from '../hooks/files/glance'
import { registerHome } from '../hooks/home'
import { framed } from '../hooks/home/frame'
import { PAGES, tabOf } from '../hooks/home/pages'
import { labels } from '../hooks/home/strip'
import { servicesGlance } from '../hooks/services/live'
import { afterDrawing, isCutOff } from '../hooks/shared/after'
import { PANE, TABS } from '../hooks/shared/tabs'
import type { Tab } from '../hooks/shared/tabs'
import { stackGlance } from '../hooks/stack'
import { timelineGlance } from '../hooks/timeline/state'
import { viewGlance } from '../hooks/view'
import { BAND, SURFACES, picturesKnown, ran, sidebar, standIn, tab } from './kit'

type On = Parameters<TestBody>[1]
type Test = Parameters<TestBody>[0]

const ALL = ['home', 'session', 'files', 'view', 'agents', 'handoffs', 'services', 'timeline', 'stack', 'cache'] as const

type World = {
  /** The sidebar as the engine has it: open, in sight, and with room to be drawn. */
  isOpen: boolean
  isShown: boolean
  hasRoom: boolean
  /** Another plugin's pane, in front of the sidebar. */
  other?: boolean
  /** Why the panel opens nothing. */
  refusal?: string
  /** The folder is a git repository, on a branch, with nothing changed. */
  isRepo?: boolean
  /** The programs installed. */
  tools?: string[]
  /** Nothing can be read: every question to the engine is refused. */
  isDown?: boolean
  did: string[]
  /** Every command run. */
  ran: string[]
  registered: Record<string, string[]>
  /** The elements of the surface drawn last. */
  table?: ElementTable
}

/** An engine with an empty repository beneath, and the panes as they are opened and closed. */
function engine(on: On, over: Partial<World> = {}) {
  const w: World = { isOpen: false, isShown: true, hasRoom: true, did: [], ran: [], registered: {}, ...over }
  const clock = mock.clock(on, { now: Date.parse('2026-12-26T18:00:00Z') })
  const answer = (value: unknown) => () => (w.isDown ? { deny: 'the engine gave no answer' } : { value }) as never
  on('env.get', ($, e) => answer(e.name === 'HOME' ? '/home/me' : undefined)())
  on('session.start', () => ({ cwd: '/work/repo' }))
  on('session.cwd', answer('/work/repo'))
  on('session.root', answer('/work/repo'))
  on('session.info', answer({ transcriptPath: '', platform: 'macos', isHosted: false }))
  on('session.usage', answer({ context: { window: 200_000 }, rateLimits: [] }))
  on('process.run', ($, e) => {
    const argv = e.argv.join(' ')
    w.ran.push(argv)
    if (w.tools?.includes(e.argv[0]!)) return ran(`${e.argv[0]} 1.0`)
    if (!w.isRepo || !argv.startsWith('git')) return answer(ran('', 1).value)()
    return ran(argv.includes('--show-toplevel') ? '/work/repo\n' : argv.includes(' status ') ? `# branch.oid ${'c'.repeat(40)}\0# branch.head main\0` : '')
  })
  on('agent.list', answer([]))
  on('fs.list', () => ({ value: [] }) as never)
  on('fs.stat', () => ({ deny: 'ENOENT' }) as never)
  on('fs.read', () => ({ deny: 'ENOENT' }) as never)
  on('turn.start', ($, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }) as never)
  on('command.register', ($, e) => ((w.registered[e.name] = [...(e.aliases ?? [])]), { value: { command: e.name } }))
  on('ui.panes', () => ({
    value: [
      ...(w.other ? [{ id: 'theirs', title: 'Theirs', isShown: true, isFocused: false, isPlaced: true }] : []),
      ...(w.isOpen ? [{ id: PANE, title: 'Cockpit', isShown: w.isShown && !w.other, isFocused: false, isPlaced: w.hasRoom }] : []),
    ],
  }))
  on('ui.open', ($, e) => {
    if (w.refusal) return { deny: w.refusal } as never
    w.did.push(`open ${e.id}${e.focus ? ' with the keyboard' : ''}`)
    // One already open is only given its title again: it comes forward by being closed first.
    if (!w.isOpen && e.id === PANE) w.other = false
    if (e.id === PANE) w.isOpen = true
    else w.other = true
    return { value: { isPlaced: w.hasRoom } } as never
  })
  on('ui.close', ($, e) => {
    w.did.push(`close ${e.id}`)
    if (e.id === PANE) w.isOpen = false
    return { value: undefined } as never
  })
  on('ui.focus', { plugin: '*' }, ($, e) => (w.did.push(`focus ${String(e.element)}`), {}) as never)
  on('ui.render', ($, e) => ((w.table = $.ui.resolve(e) as ElementTable), { type: 'Text', props: {}, children: ['engine'] }) as never)
  return { w, clock }
}

/** Another plugin, whose command opens a pane of its own or closes the sidebar: the cockpit hears both, as it hears the person's clicks. */
const OTHER: Plugin = {
  name: 'theirs',
  register(on) {
    on('command.run', { command: 'theirs' }, async ($, e) => {
      if (e.args === 'open') await $.ui.open({ id: 'another', title: 'Another' })
      else await $.ui.close({ id: 'cockpit' })
      return { text: 'done' }
    })
  },
}
const theirs = ($: Test, args: 'open' | 'close') => $.command.run({ command: 'theirs', args, origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 160 } } as never)

const start = ($: Test) => $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work/repo' })
const cockpit = async ($: Test, args = '') => (await $.command.run({ command: 'cockpit', args, origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 160 } } as never)) as { text?: string }
const FULLSCREEN = { ...BAND, viewport: { columns: 200, rows: 50, isFullscreen: true }, surface: 'terminal' } as const
const SIDEBAR = tab(PANE, { columns: 74, rows: 40 })
const FOCUSED = tab(PANE, { columns: 74, rows: 40, isFocused: true })
const words = (text: string | undefined) => (text ?? '').replace(/\s+/g, ' ').trim()
const opens = (w: World) => w.did.filter(d => d.startsWith('open'))
const HIDDEN = 'sidebar hidden; /cockpit shows it again'

type Mounted = { drawn: () => Promise<unknown> }
type Node = { type?: string; props?: Record<string, unknown>; hover?: unknown; children?: unknown }

/** Every node of a drawing, outermost first. */
function nodes(value: unknown): Node[] {
  if (Array.isArray(value)) return value.flatMap(nodes)
  if (typeof value !== 'object' || value === null) return []
  return [value as Node, ...nodes((value as Node).children)]
}
const names = async (ui: Mounted) => nodes(await ui.drawn()).filter(n => n.type === 'Button' && String(n.props?.key).startsWith('tab-'))
/** The tab whose name the strip has in bold: the one shown. */
const shown = async (ui: Mounted) => (await names(ui)).filter(n => nodes(n.children).some(child => child.props?.bold === true)).map(n => String(n.props?.key).slice(4))

// ── the strip's names ──

test("the strip has every tab's name, and icons where they don't fit", () => {
  const at = (width: number, current: Tab = 'files') => labels(ALL, current, width, 'unicode')
  // The tab's own width in the sidebar: all of them fit.
  expect(at(70)).toEqual({ names: ['Home', 'Session', 'Files', 'View', 'Agents', 'Handoffs', 'Services', 'Timeline', 'Stack', 'Cache'], gap: 1 })
  // 60 letters and nine gaps: of two cells each, then of one.
  expect(at(78)).toEqual({ names: at(70).names, gap: 2 })
  expect(at(77).gap).toBe(1)
  expect(at(69).names).toEqual(at(70).names)
  const short = at(68)
  expect(short.names[2]).toMatch(/^\S+ Files$/)
  expect(short.names.filter(name => /[A-Za-z]{3}/.test(name))).toHaveLength(1)
  // Narrower still, icons alone.
  expect(at(19).names.every(name => !/[A-Za-z]{3}/.test(name))).toBe(true)
  for (const width of [19, 24, 40, 60, 68, 69, 77, 78, 100])
    for (const current of ALL) {
      const { names, gap } = at(width, current)
      expect([width, current, names.reduce((n, name) => n + name.length, 0) + gap * (names.length - 1) <= width]).toEqual([width, current, true])
    }
})

test('a word names its tab, by its name or the short one', () => {
  for (const page of PAGES) expect(tabOf(page.tab)).toBe(page.tab)
  expect(tabOf('home')).toBe('home')
  expect(tabOf('nothing')).toBeUndefined()
  // A letter for each line, and none twice.
  expect(new Set(PAGES.map(p => p.letter)).size).toBe(PAGES.length)
})

// ── what to ask for ──

test('the page says what comes as a picture when asked for: only what is drawn in the chat here', { timeoutMs: 60_000 }, async ($, on) => {
  const { w, clock } = engine(on, { tools: ['typst'] })
  picturesKnown(on, true)
  await start($)
  const ui = await $.ui.mount({ ...SIDEBAR, surface: 'terminal' })
  await clock.settle()
  await ui.redraw()
  // No LaTeX here: no word of formulas.
  expect((await ui.find({ type: 'Text', text: /^Ask for/ }))?.text).toBe('Ask for a diagram or a chart: you get a picture')
  // The tools are asked after once, not at each drawing.
  const asked = w.ran.filter(argv => argv.startsWith('typst')).length
  await ui.redraw()
  await clock.settle()
  expect(w.ran.filter(argv => argv.startsWith('typst')).length).toBe(asked)
  await ui.unmount()
  // An app draws no pictures in the chat.
  const app = await $.ui.mount({ ...SIDEBAR, surface: 'desktop' })
  await clock.settle()
  expect(await app.find({ type: 'Text', text: /^Ask for/ })).toBeUndefined()
  await app.unmount()
})

for (const [why, options, isDrawn] of [['the terminal draws no pictures', {}, false], ['they are switched off', { viewInChat: false }, true]] as const) {
  test(`the page says nothing of pictures where ${why}`, { options, timeoutMs: 60_000 }, async ($, on) => {
    const { w, clock } = engine(on, { tools: ['typst', 'latex', 'dvipng'] })
    picturesKnown(on, isDrawn)
    await start($)
    const ui = await $.ui.mount({ ...SIDEBAR, surface: 'terminal' })
    await clock.settle()
    await ui.redraw()
    expect(await ui.find({ type: 'Text', text: /^Ask for/ })).toBeUndefined()
    expect(w.ran.filter(argv => argv.startsWith('typst'))).toEqual([])
    await ui.unmount()
  })
}

// ── opening ──

test('the sidebar opens by itself, once a session, and leaves the keyboard with the prompt', { plugins: [OTHER], timeoutMs: 60_000 }, async ($, on) => {
  const { w, clock } = engine(on)
  await start($)
  const band = await $.ui.mount(FULLSCREEN)
  await clock.settle()
  expect(opens(w)).toEqual([`open ${PANE}`])
  await band.unmount()
  // Closed by the person, it stays closed however often the band is drawn.
  await theirs($, 'close')
  const again = await $.ui.mount(FULLSCREEN)
  await clock.settle()
  await clock.advance(60_000)
  expect(opens(w)).toHaveLength(1)
  await again.unmount()
})

for (const [why, target, options] of [
  ['above the prompt, where no pane stands beside the chat', { ...BAND, viewport: { columns: 200, rows: 50 }, surface: 'terminal' }, {}],
  ['on the desktop', { ...BAND, surface: 'desktop' }, {}],
  ['with the setting off', FULLSCREEN, { opensAtStart: false }],
] as const) {
  test(`unasked, the sidebar stays closed ${why}`, { options, timeoutMs: 60_000 }, async ($, on) => {
    const { w, clock } = engine(on)
    await start($)
    const band = await $.ui.mount(target)
    await clock.settle()
    await clock.advance(5000)
    expect(opens(w)).toEqual([])
    await band.unmount()
  })
}

test('a reload does not open the sidebar again', { timeoutMs: 60_000 }, async ($, on) => {
  const { w, clock } = engine(on)
  // What the session keeps is there; what the module kept is gone.
  on('state.get', { plugin: 'cockpit', key: 'homeHasOpened' }, () => ({ value: { value: true, version: 1 } }) as never)
  await start($)
  const band = await $.ui.mount(FULLSCREEN)
  await clock.settle()
  expect(opens(w)).toEqual([])
  await band.unmount()
})

for (const surface of SURFACES) {
  test(`while the sidebar is closed the band has the way to it, beside what else stands there (${surface})`, { plugins: [OTHER], timeoutMs: 60_000 }, async ($, on) => {
    const { w, clock } = engine(on)
    await start($)
    const band = await $.ui.mount({ ...BAND, surface })
    const way = async () => band.find({ type: 'Button', key: 'open-sidebar' })
    expect(words((await way())?.text)).toBe('☰ /cockpit')
    await band.press({ key: 'open-sidebar' })
    await clock.settle()
    expect(opens(w)).toEqual([`open ${PANE} with the keyboard`])
    expect(await way()).toBeUndefined()
    // The person closes it, and it is offered again.
    await theirs($, 'close')
    await clock.settle()
    expect(await way()).toBeDefined()
    // Another plugin's pane in front hides it as well.
    await cockpit($)
    expect(await way()).toBeUndefined()
    await theirs($, 'open')
    await clock.settle()
    expect(await way()).toBeDefined()
    await band.unmount()
    const survey = await $.ui.mount({ ...BAND, props: { ...BAND.props, hasSurvey: true }, surface })
    expect(await survey.find({ type: 'Button', key: 'open-sidebar' })).toBeUndefined()
    await survey.unmount()
  })
}

// ── the commands ──

test('typing /cockpit lists every command there is; the short names are aliases, which give way', { timeoutMs: 60_000 }, async ($, on) => {
  const { w } = engine(on)
  await start($)
  const all = Object.keys(w.registered)
  expect(all.filter(name => !name.startsWith('cockpit'))).toEqual([])
  expect(all).toContain('cockpit')
  for (const page of PAGES) expect(all).toContain(`cockpit-${page.tab}`)
  // Agents is a built-in's name, so that tab's short one is another.
  expect(w.registered['cockpit-agents']).toEqual(['subagents'])
  expect(w.registered['cockpit-files']).toEqual(['files'])
})

test('/cockpit opens the home page with the keyboard, comes home from another tab, and hides the sidebar from there', { timeoutMs: 60_000 }, async ($, on) => {
  const { w } = engine(on)
  await start($)
  const open = 'sidebar open: press a letter, or click a line'
  expect(await cockpit($)).toMatchObject({ text: open })
  expect(opens(w)).toEqual([`open ${PANE} with the keyboard`])
  expect(await cockpit($, 'files')).toMatchObject({ text: 'Files tab open' })
  expect(await cockpit($)).toMatchObject({ text: open })
  expect(await cockpit($)).toMatchObject({ text: HIDDEN })
  expect(w.isOpen).toBe(false)
  // Behind another plugin's pane it is not shown, so it comes forward.
  await cockpit($)
  w.other = true
  expect(await cockpit($)).toMatchObject({ text: open })
  expect(w.other).toBe(false)
  await cockpit($)
  w.hasRoom = false
  expect(await cockpit($)).toMatchObject({ text: "sidebar open, and drawn once there's room for it" })
})

test('a word opens its tab; one that is unknown, and a tab switched off, are said', { options: { cacheTab: false }, timeoutMs: 60_000 }, async ($, on) => {
  engine(on)
  await start($)
  for (const [word, title] of [
    ['session', 'Session'],
    ['questions', 'Session'],
    ['files', 'Files'],
    ['git', 'Files'],
    ['plan', 'View'],
    ['answer', 'View'],
    ['subagents', 'Agents'],
    ['SERVICES', 'Services'],
    [' timeline ', 'Timeline'],
    ['stack', 'Stack'],
    ['home', 'Home'],
  ])
    expect([word, await cockpit($, word)]).toMatchObject([word, { text: `${title} tab open` }])
  for (const word of ['cache', 'usage']) expect(await cockpit($, word)).toMatchObject({ text: 'the Cache tab is switched off in /config' })
  expect(await cockpit($, 'fils')).toMatchObject({ text: '/cockpit doesn\'t know "fils". It takes session, files, view, agents, handoffs, services, timeline, stack, progress or targets' })
  // What was typed comes back cleaned.
  expect((await cockpit($, '\u001b[31mred')).text).not.toContain('\u001b')
})

test('a panel that refuses the sidebar is said in the answer', { timeoutMs: 60_000 }, async ($, on) => {
  engine(on, { refusal: 'another plugin refused the pane' })
  await start($)
  expect((await cockpit($)).text).toMatch(/^the sidebar did not open: .*another plugin refused the pane/)
})

// ── the sidebar ──

for (const surface of SURFACES) {
  test(`the strip stands over the tab the sidebar is turned to, and each name turns it (${surface})`, { timeoutMs: 60_000 }, async ($, on) => {
    const { clock } = engine(on, { isOpen: true })
    await start($)
    const ui = await $.ui.mount({ ...SIDEBAR, surface })
    await clock.settle()
    expect((await names(ui)).map(n => words(nodes(n.children).flatMap(x => (Array.isArray(x.children) ? x.children.filter(c => typeof c === 'string') : [])).join('')))).toEqual(ALL.map(t => TABS[t].title))
    for (const page of PAGES) expect(await ui.find({ type: 'Button', key: page.tab })).toBeDefined()
    for (const t of [...ALL.slice(1), 'home'] as const) {
      await ui.press({ key: `tab-${t}` })
      await clock.settle()
      expect([t, await shown(ui)]).toEqual([t, [t]])
      // Home's lines are there on the home page alone.
      expect([t, (await ui.find({ type: 'Button', key: 'files' })) !== undefined]).toEqual([t, t === 'home'])
      expect([t, JSON.stringify(await ui.drawn()).includes('could not draw')]).toEqual([t, false])
    }
    // A line of the home page is the other way in.
    await ui.press({ key: 'timeline' })
    await clock.settle()
    expect(await shown(ui)).toEqual(['timeline'])
    await ui.unmount()
  })
}

test('a tab switched off is neither in the strip nor on the home page, and is not drawn if the sidebar held it', { options: { filesTab: false, stackTab: false }, timeoutMs: 60_000 }, async ($, on) => {
  const { clock } = engine(on, { isOpen: true })
  on('state.get', { plugin: 'cockpit', key: 'sidebarTab' }, () => ({ value: { value: 'files', version: 1 } }) as never)
  await start($)
  const ui = await $.ui.mount({ ...SIDEBAR, surface: 'terminal' })
  await clock.settle()
  expect((await names(ui)).map(n => n.props?.key)).toEqual(['tab-home', 'tab-session', 'tab-view', 'tab-agents', 'tab-handoffs', 'tab-services', 'tab-timeline', 'tab-cache'])
  expect(await shown(ui)).toEqual(['home'])
  for (const page of PAGES) expect([page.tab, (await ui.find({ type: 'Button', key: page.tab })) !== undefined]).toEqual([page.tab, page.tab !== 'files' && page.tab !== 'stack'])
  await ui.unmount()
})

test('with nothing to be read, the home page still has a line for every part', { timeoutMs: 60_000 }, async ($, on) => {
  const { clock } = engine(on, { isOpen: true, isDown: true })
  await start($)
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...SIDEBAR, surface })
    await clock.settle()
    for (const page of PAGES) expect(await ui.find({ type: 'Button', key: page.tab })).toBeDefined()
    await ui.unmount()
  }
})

type KeyHook = ($: unknown, e: object, next: (e: object) => unknown) => unknown

// A test's engine presses no key in a pane, so the hooks are asked as the engine would ask them.
test('the arrows turn to the next tab and round, and a letter opens its tab from the home page alone', async () => {
  const hooks: { matcher: { component?: string; requestId?: string; key?: string | readonly string[] }; hook: KeyHook }[] = []
  registerHome(((event: string, matcher: object, hook: KeyHook) => void (event === 'ui.key' && hooks.push({ matcher, hook }))) as never, { stackTab: false })
  const kept = new Map<string, { value: unknown; version: number }>()
  const $ = standIn({
    state: {
      get: async (ref: { key: string }) => kept.get(ref.key) ?? { value: undefined, version: 0 },
      set: async (ref: { key: string }, value: unknown) => (kept.set(ref.key, { value, version: (kept.get(ref.key)?.version ?? 0) + 1 }), { isSet: true, version: 1 }),
    },
    ui: { scroll: async () => undefined },
    session: { info: async () => Promise.reject(new Error('no session')) },
  })
  /** The tab the key leaves the sidebar at, and whether the cockpit took the key. */
  const press = async (key: string, held: object = {}) => {
    let isTaken = true
    for (const { matcher, hook } of hooks) {
      if (matcher.component !== 'Pane' || matcher.requestId !== PANE || ![matcher.key].flat().includes(key)) continue
      isTaken = true
      await hook($, { component: 'Pane', requestId: PANE, key, ...held }, () => ((isTaken = false), {}))
      if (isTaken) break
    }
    for (let i = 0; i < 60; i++) await Promise.resolve()
    return [kept.get('sidebarTab')?.value ?? 'home', isTaken]
  }
  const on = ALL.filter(t => t !== 'stack')
  for (const t of [...on.slice(1), 'home', 'session']) expect(await press('right')).toEqual([t, true])
  expect(await press('left')).toEqual(['home', true])
  expect(await press('left')).toEqual(['cache', true])
  // On a tab a letter is that tab's own.
  expect(await press('v')).toEqual(['cache', false])
  expect(await press('right')).toEqual(['home', true])
  for (const held of [{ ctrl: true }, { meta: true }]) for (const key of ['v', 'right']) expect(await press(key, held)).toEqual(['home', false])
  for (const page of PAGES) {
    // The letter of a tab that is switched off does nothing.
    expect([page.letter, await press(page.letter)]).toEqual([page.letter, page.tab === 'stack' ? ['home', false] : [page.tab, true]])
    kept.delete('sidebarTab')
  }
})

test('another conversation in the same window leaves the sidebar at its tab, though the kept state starts over', async () => {
  let hook: KeyHook | undefined
  registerHome(((event: string, matcher: object, h: KeyHook) => void (event === 'session.load' && (hook = h))) as never, {})
  const kept = new Map<string, unknown>([['sidebarTab', 'timeline']])
  let later: (() => void)[] = []
  const $ = standIn({
    state: {
      get: async (ref: { key: string }) => (kept.has(ref.key) ? { value: kept.get(ref.key), version: 1 } : { value: undefined, version: 0 }),
      set: async (ref: { key: string }, value: unknown) => (kept.set(ref.key, value), { isSet: true, version: 1 }),
    },
    clock: { after: (ms: number, work: () => void) => (later.push(work), { cancel: () => undefined }) },
    ui: { scroll: async () => undefined, panes: async () => [sidebar()] },
  })
  const swap = async (result: object) => {
    expect(await hook?.($, {}, () => ('id' in result && kept.clear(), result))).toEqual(result)
    for (const work of later) work()
    later = []
    for (let i = 0; i < 60; i++) await Promise.resolve()
    return kept.get('sidebarTab')
  }
  expect(await swap({ id: 's2' })).toBe('timeline')
  // One that was refused changes nothing, and asks for nothing.
  kept.set('sidebarTab', 'files')
  expect(await swap({ skip: 'on hold' })).toBe('files')
})

test('turned to a tab with the keyboard in the sidebar, the focus ring goes along into it', { timeoutMs: 60_000 }, async ($, on) => {
  const { w, clock } = engine(on, { isOpen: true })
  await start($)
  const ui = await $.ui.mount({ ...FOCUSED, surface: 'terminal' })
  await clock.settle()
  w.did.length = 0
  await ui.press({ key: 'stack' })
  await clock.settle()
  const first = nodes(await ui.drawn()).find(n => n.props?.autoFocus === true)
  expect(w.did.filter(d => d.startsWith('focus'))).toEqual([`focus ${String(first?.props?.key)}`])
  await ui.unmount()
  // With the keyboard at the prompt nothing moves.
  w.did.length = 0
  const idle = await $.ui.mount({ ...SIDEBAR, surface: 'terminal' })
  await idle.press({ key: 'tab-home' })
  await clock.settle()
  expect(w.did.filter(d => d.startsWith('focus'))).toEqual([])
  await idle.unmount()
})

test('a small panel keeps its rows for the tab: first the gap goes, then the line under the names', { timeoutMs: 60_000 }, async ($, on) => {
  const { clock } = engine(on, { isOpen: true })
  await start($)
  for (const [rows, hasRule, hasGap] of [
    [40, true, true],
    [18, true, true],
    [17, true, false],
    [10, true, false],
    [9, false, false],
    [6, false, false],
  ] as const) {
    const ui = await $.ui.mount({ ...tab(PANE, { columns: 74, rows }), surface: 'terminal' })
    await clock.settle()
    const drawn = nodes(await ui.drawn())
    expect([rows, JSON.stringify(drawn[0]).includes('━━━━'), drawn.some(n => n.props?.key === 'strip-gap')]).toEqual([rows, hasRule, hasGap])
    for (const page of PAGES) expect(await ui.find({ type: 'Button', key: page.tab })).toBeDefined()
    await ui.unmount()
  }
})

test('after a turn the home page has git asked once more, and hidden it asks nothing', { timeoutMs: 60_000 }, async ($, on) => {
  const { w, clock } = engine(on, { isOpen: true, isRepo: true })
  await start($)
  const ui = await $.ui.mount({ ...SIDEBAR, surface: 'terminal' })
  await clock.settle()
  const asks = async (agentId?: string) => {
    w.ran.length = 0
    await $.turn.complete({ turnId: 't', reason: 'answer', answer: 'ok', durationMs: 1, isAborted: false, ...(agentId ? { agentId } : {}) } as never)
    await clock.advance(3000)
    return w.ran.filter(argv => argv.includes(' status --porcelain=v2 ')).length
  }
  expect(await asks()).toBe(1)
  // A subagent's turn is not the end of the work.
  expect(await asks('a1')).toBe(0)
  w.isOpen = false
  expect(await asks()).toBe(0)
  await ui.unmount()
})

test('at any width no line of the home page is wider than its pane, and none of its parts is left out', { timeoutMs: 60_000 }, async ($, on) => {
  const { clock } = engine(on, { isOpen: true })
  await start($)
  const wide = (value: unknown): number => {
    if (typeof value === 'string') return cells(value)
    const n = value as Node
    const children = Array.isArray(n.children) ? n.children : []
    const inner = n.type === 'Box' && n.props?.flexDirection === 'column' ? Math.max(0, ...children.map(wide)) : children.reduce((sum: number, c) => sum + wide(c), 0) + (Number(n.props?.columnGap) || 0) * Math.max(0, children.length - 1)
    return inner + (Number(n.props?.paddingLeft) || 0) + (Number(n.props?.paddingRight) || 0)
  }
  for (const surface of SURFACES)
    for (const columns of [24, 30, 44, 60, 72, 100])
      for (const rows of [8, 24, 50]) {
        const ui = await $.ui.mount({ ...tab('cockpit-home', { columns, rows }), surface })
        await clock.settle()
        const drawn = await ui.drawn()
        expect([surface, columns, rows, wide(drawn) <= columns]).toEqual([surface, columns, rows, true])
        const said = JSON.stringify(drawn)
        for (const page of PAGES) expect([columns, rows, page.tab, said.includes(TABS[page.tab].title)]).toEqual([columns, rows, page.tab, true])
        await ui.unmount()
      }
})

// ── what the sidebar does to a tab's drawing ──

test('on a terminal every row is a card with its mark in the margin, the ring starts on the first, and keys show only while they work', { timeoutMs: 60_000 }, async ($, on) => {
  const { w } = engine(on)
  await (await $.ui.mount({ ...BAND, surface: 'terminal' })).unmount()
  const ui = w.table as ElementTable
  const { Box, Button, Text } = ui
  const press = () => undefined
  const body = (marked?: string) =>
    (
      <Box flexDirection="column">
        <Box>
          <Button key="refresh" plain hotkey="r" label="refresh" onPress={press} />
          <Button key="fold" plain hotkey="f" onPress={press}>
            <Text>fold</Text>
          </Button>
        </Box>
        <Text>a heading</Text>
        <Button key="one" plain hotkey="1" onPress={press}>
          <Text>one</Text>
        </Button>
        <Button key="two" plain {...(marked === 'two' ? { autoFocus: true } : {})} onPress={press}>
          <Box>
            <Text>two</Text>
          </Box>
        </Button>
        <Button key="go" hotkey="g" label="Go" onPress={press} />
      </Box>
    ) as RenderElement
  const all = (drawn: RenderElement) => nodes(drawn)
  const button = (drawn: RenderElement, key: string) => all(drawn).find(n => n.type === 'Button' && n.props?.key === key)

  const held = framed(ui, body(), true)
  expect(held.start).toBe('one')
  expect(all(held.body).filter(n => n.props?.autoFocus === true).map(n => n.props?.key)).toEqual(['one'])
  expect(['refresh', 'fold', 'one', 'go'].map(key => button(held.body, key)?.props?.hotkey)).toEqual(['r', 'f', '1', 'g'])
  // Rows alone are cards: not a label among others, nor a button with a frame of its own.
  const cards = all(held.body).filter(n => String(n.props?.key).startsWith('row-'))
  expect(cards.map(n => [n.props?.key, n.props?.marginLeft, n.hover])).toEqual([
    ['row-one', -1, { backgroundColor: 'userMessageBackground' }],
    ['row-two', -1, { backgroundColor: 'userMessageBackground' }],
  ])
  // Each row holds one box, its own where it has one.
  for (const key of ['one', 'two']) expect((button(held.body, key)?.children as Node[]).map(n => n.type)).toEqual(['Box'])

  // While the prompt has the keyboard, no key is named.
  const idle = framed(ui, body(), false)
  expect(all(idle.body).filter(n => n.props?.hotkey !== undefined)).toEqual([])
  expect(idle.start).toBe('one')

  // The button a tab marked goes before its first row, and with no row at all the first button is the start.
  expect(framed(ui, body('two'), true).start).toBe('two')
  const bare = (
    <Box>
      <Button key="only" label="only" onPress={press} />
    </Box>
  ) as RenderElement
  expect(framed(ui, bare, true).start).toBe('only')
  const words = (<Text>nothing to press</Text>) as RenderElement
  expect(framed(ui, words, true)).toEqual({ body: words })
})

test('off the terminal a tab is drawn as it is: no cards, no line, no key hints', { timeoutMs: 60_000 }, async ($, on) => {
  const { clock } = engine(on, { isOpen: true })
  await start($)
  const ui = await $.ui.mount({ ...SIDEBAR, surface: 'desktop' })
  await clock.settle()
  const drawn = await ui.drawn()
  expect(nodes(drawn).filter(n => String(n.props?.key).startsWith('row-') || n.props?.key === 'strip-gap')).toEqual([])
  const said = JSON.stringify(drawn)
  expect(said).not.toContain('━')
  expect(said).not.toContain('Esc')
  expect(said).toContain('Click a line to open it')
  await ui.unmount()
})

// ── work that a drawing starts ──

/** `$` as a drawing has it: its state refuses every write until `isOver`, and its timers are let go one by one. */
function drawing() {
  const timers: { ms: number; run: () => void }[] = []
  const w = { isOver: false, writes: 0, timers }
  const $ = standIn({
    clock: { after: (ms: number, run: () => void) => (timers.push({ ms, run }), () => undefined) },
    state: {
      get: async () => ({ value: 0, version: 1 }),
      set: async () => {
        w.writes += 1
        if (!w.isOver) throw new Error('$.state.set denied: it was made while ui.render is being dispatched, and drawing is pure')
        return { isSet: true, version: 2 }
      },
    },
  })
  const tick = async () => {
    timers.shift()?.run()
    for (let i = 0; i < 40; i++) await Promise.resolve()
  }
  return { $, w, tick }
}

test('work a drawing starts waits until the drawing is over, and runs once', async () => {
  const { $, w, tick } = drawing()
  let ran = 0
  afterDrawing($, () => (ran += 1))
  for (let i = 0; i < 5; i++) await tick()
  expect([ran, w.writes]).toEqual([0, 5])
  w.isOver = true
  await tick()
  expect([ran, w.timers.length]).toEqual([1, 0])
})

test('a drawing that never ends is given up on in the time a hook has, and work that fails fails alone', async () => {
  const { $, w, tick } = drawing()
  let waited = 0
  let ran = 0
  afterDrawing($, () => (ran += 1))
  while (w.timers.length) {
    waited += w.timers[0]!.ms
    await tick()
  }
  expect(ran).toBe(0)
  // Longer than the ten seconds of its own time that a hook has.
  expect(waited).toBeGreaterThan(10_000)
  expect(waited).toBeLessThan(20_000)

  const after = drawing()
  after.w.isOver = true
  afterDrawing(after.$, () => Promise.reject(new Error('no such file')))
  await after.tick()
  expect(after.w.timers).toEqual([])
})

test('only a call that a newer drawing cut off counts as cut off', () => {
  expect(isCutOff(new Error('HooksError: ui.render: superseded'))).toBe(true)
  expect(isCutOff('ui.render: superseded')).toBe(true)
  for (const other of [new Error('ENOENT: no such file'), 'timed out', undefined, null, 7]) expect(isCutOff(other)).toBe(false)
})

// ── what each part's line says ──

const NOW = Date.parse('2026-12-26T18:00:00Z')

/** `$` that knows the given state, kept as the areas keep it: a value that has a shape goes in under it. */
async function knowing(...values: readonly (readonly [key: string, value: unknown, shape?: string])[]) {
  const kept = new Map<string, { value: unknown; version: number }>()
  const $ = standIn({
    clock: { now: async () => NOW, after: () => () => undefined },
    state: {
      get: async (ref: { key: string }) => kept.get(ref.key) ?? { value: undefined, version: 0 },
      set: async (ref: { key: string }, value: unknown) => (kept.set(ref.key, { value, version: (kept.get(ref.key)?.version ?? 0) + 1 }), { isSet: true, version: 1 }),
    },
  })
  for (const [key, value, shape] of values) await update($, atom({ plugin: 'cockpit', key } as never, null as never, (shape ? { shape } : undefined) as never), () => value as never)
  return $
}

test('files: what git counts, clean, no repository, or that git did not answer', async () => {
  const status = (over: object) => ['filesStatus', { at: NOW, kind: 'repo', branch: 'main', commit: 'abc1234', files: {}, dropped: 0, ...over }] as const
  expect(await filesGlance(await knowing())).toBeUndefined()
  expect(await filesGlance(await knowing(status({})))).toEqual({ text: 'clean', look: 'done' })
  expect(await filesGlance(await knowing(status({ kind: 'none' })))).toEqual({ text: 'not a git repository' })
  expect(await filesGlance(await knowing(status({ kind: 'failed', why: 'timed out' })))).toEqual({ text: "git didn't answer", look: 'error' })
  expect(await filesGlance(await knowing(status({ files: { 'a.ts': { xy: '.M' }, 'b.ts': { xy: '??' } } })))).toEqual({ look: 'waiting', text: '2 changed' })
  expect(await filesGlance(await knowing(status({ files: { 'a.ts': { xy: 'UU' } } })))).toMatchObject({ look: 'error' })
})

test('view: the plan by its title, else the answer and when it came', async () => {
  const answer = ['viewAnswer', { texts: ['Done.'], chosen: 0, shown: 0, reason: 'answer', at: NOW }] as const
  expect(await viewGlance(await knowing())).toBeUndefined()
  expect((await viewGlance(await knowing(answer)))?.text).toMatch(/^the answer from \d\d:\d\d$/)
  expect(await viewGlance(await knowing(['viewAnswer', { ...answer[1], at: undefined }]))).toEqual({ text: 'the last answer' })
  expect(await viewGlance(await knowing(answer, ['viewPlan', { title: 'Fix the GCP mix-up \u001b[31m' + 'and more '.repeat(9) }]))).toEqual({ text: expect.stringMatching(/^plan: Fix the GCP mix-up [^\u001b]{1,24}$/) })
})

test('agents: who runs, else who failed, else how many finished', async () => {
  const record = (...status: string[]) => ['agentsTabRecord', { agents: status.map((s, i) => ({ id: `a${i}`, status: s })) }, 'agents-tab-3'] as const
  expect(await agentsGlance(await knowing())).toEqual({ text: 'none so far' })
  expect(await agentsGlance(await knowing(record('completed', 'running', 'failed', 'waiting')))).toEqual({ text: '2 running', look: 'running' })
  expect(await agentsGlance(await knowing(record('completed', 'failed')))).toEqual({ text: '1 failed', look: 'error' })
  expect(await agentsGlance(await knowing(record('completed', 'completed')))).toEqual({ text: '2 finished', look: 'done' })
})

test('services: as they were last read, and when', async () => {
  const section = (over: object) => ({ id: 'actions', title: 'GitHub Actions', isReading: false, readAt: NOW, items: [], notes: [], ...over })
  const view = (...sections: object[]) => ['servicesView', { header: {}, sections }, 'services-1'] as const
  const item = (state: string) => ({ id: '1', name: 'CI', state, word: state, isInside: true })
  expect(await servicesGlance(await knowing())).toBeUndefined()
  expect(await servicesGlance(await knowing(view(section({ readAt: undefined }))))).toBeUndefined()
  expect(await servicesGlance(await knowing(view(section({}))))).toEqual({ text: expect.stringMatching(/^all well at \d\d:\d\d$/), look: 'done' })
  expect(await servicesGlance(await knowing(view(section({ items: [item('failed')] }))))).toEqual({ text: expect.stringMatching(/^CI failing at \d\d:\d\d$/), look: 'error' })
  expect(await servicesGlance(await knowing(view(section({ items: [item('building')] }))))).toEqual({ text: expect.stringMatching(/^CI running at \d\d:\d\d$/), look: 'waiting' })
})

test('timeline: the points there are, or why there are none', async () => {
  const store = (state: string) => ['timelineStore', { state }] as const
  expect(await timelineGlance(await knowing(store('ready')))).toEqual({ text: 'starts at your next prompt' })
  expect(await timelineGlance(await knowing(store('ready'), ['timelinePoints', [{ id: 'p1' }]]))).toEqual({ text: '1 point to go back to' })
  expect(await timelineGlance(await knowing(store('ready'), ['timelinePoints', [{ id: 'p1' }, { id: 'p2' }]]))).toEqual({ text: '2 points to go back to' })
  expect(await timelineGlance(await knowing(store('none')))).toEqual({ text: 'no repository here' })
  expect(await timelineGlance(await knowing(store('error')))).toEqual({ text: 'no snapshots: see why', look: 'error' })
})

test('cache: the fullest window of the plan by its name, or how full the context is', async () => {
  const later = new Date(NOW + 3_600_000).toISOString()
  const measure = (rateLimits: object[], context: object = { window: 200_000, percent: 31.4 }) => ['cacheMeasure', { at: NOW, context, rateLimits }, 'cache-measure-1'] as const
  expect(await cacheGlance(await knowing())).toBeUndefined()
  expect(await cacheGlance(await knowing(measure([])))).toEqual({ text: 'context 31% full' })
  expect(await cacheGlance(await knowing(measure([], { window: 200_000 })))).toBeUndefined()
  const week = (percentUsed: number) => ({ kind: 'seven_day', percentUsed, resetsAt: later })
  expect(await cacheGlance(await knowing(measure([{ kind: 'five_hour', percentUsed: 12, resetsAt: later }, week(34)])))).toEqual({ text: '7-day 34% used' })
  expect(await cacheGlance(await knowing(measure([week(53)])))).toEqual({ text: '7-day 53% used', look: 'waiting' })
  expect(await cacheGlance(await knowing(measure([week(91)])))).toEqual({ text: '7-day 91% used', look: 'error' })
  // A window that has reset says nothing of now.
  expect(await cacheGlance(await knowing(measure([{ kind: 'five_hour', percentUsed: 99, resetsAt: new Date(NOW - 1).toISOString() }, week(34)])))).toEqual({ text: '7-day 34% used' })
})

test('stack: how much needs a look, else how many plugins are on', async () => {
  const items = (list: object[], notes: object[] = []) => ['stackSnapshot', { at: NOW, items: list, notes }, 'stack-snapshot-2'] as const
  const plugin = (name: string, over: object = {}) => ({ id: `plugins:user:${name}`, kind: 'plugins', name, source: 'user', state: 'active', ...over })
  expect(await stackGlance(await knowing())).toBeUndefined()
  expect(await stackGlance(await knowing(items([plugin('one'), plugin('two', { state: 'off' })])))).toEqual({ text: '1 plugin, nothing wrong', look: 'done' })
  expect(await stackGlance(await knowing(items([plugin('one'), plugin('two')])))).toEqual({ text: '2 plugins, nothing wrong', look: 'done' })
  expect(await stackGlance(await knowing(items([plugin('one'), plugin('two', { state: 'failed' })])))).toEqual({ text: '1 needs a look', look: 'waiting' })
  // A whole kind that could not be read counts too.
  expect(await stackGlance(await knowing(items([plugin('two', { state: 'failed' })], [{ kind: 'skills', text: 'not read', isProblem: true }])))).toEqual({ text: '2 need a look', look: 'waiting' })
})
