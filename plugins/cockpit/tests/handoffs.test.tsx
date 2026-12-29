import { expect, mock, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'

import { SURFACES, ran, sidebar, tab, turnedTo } from './kit'

type On = Parameters<TestBody>[1]
type Test = Parameters<TestBody>[0]

const FIX = '/work/repo/.claude/worktrees/fix'
const NOTES = '.agents/handoffs'
const HOME = '/home/me/.claude/handoffs'
const NOW = new Date(2026, 11, 27, 18).getTime()

type World = {
  /** Every file by its whole path. */
  files: Record<string, string>
  /** When a file last changed, where that isn't now. */
  changed: Record<string, number>
  /** Why git can't look for plans. */
  noPlans?: string
  /** Folders that are there and can't be read. */
  locked: string[]
  /** What was asked of the disk and of git. */
  asked: string[]
  isShown: boolean
  /** The tab that the sidebar is turned to. */
  at: 'handoffs' | 'home'
  /** The environment beside HOME. */
  env: Record<string, string>
  /** What a program answers, by its name: else it can't be run. */
  programs: Record<string, (argv: readonly string[], stdin?: string) => ReturnType<typeof ran>>
  copied: string[]
  /** Every prompt as it reached the model, with what was told beside it. */
  prompts: { text: string; context?: readonly string[] | undefined; origin: unknown }[]
}

/** An engine over a repository with a second checkout, turned to the Handoffs tab. */
function engine(on: On, over: Partial<World> = {}) {
  const w: World = { files: {}, changed: {}, locked: [], asked: [], isShown: true, at: 'handoffs', env: {}, programs: {}, copied: [], prompts: [], ...over }
  const clock = mock.clock(on, { now: NOW })
  on('env.get', ($, e) => ({ value: e.name === 'HOME' ? '/home/me' : w.env[e.name] }))
  on('session.info', () => ({ value: { transcriptPath: '', platform: 'macos', isHosted: false } }) as never)
  on('settings.read', () => ({ value: { enabledPlugins: { 'devbar@mine': false } } }) as never)
  on('ui.copy', ($, e) => (w.copied.push(e.text), { value: { isCopied: true } }) as never)
  on('session.start', () => ({ cwd: '/work/repo' }))
  on('session.cwd', () => ({ value: '/work/repo' }))
  on('session.root', () => ({ value: '/work/repo' }))
  on('command.register', ($, e) => ({ value: { command: e.name } }))
  on('process.run', ($, e) => {
    w.asked.push(e.argv.join(' '))
    const program = w.programs[e.argv[0]!]
    if (program) return program(e.argv, e.init?.stdin)
    if (e.argv.includes('grep')) {
      // As git answers: every such file that has a box, by its path below the folder it is asked in.
      const names = Object.keys(w.files).filter(path => /^\/work\/repo\/(?!\.claude).*(?:plan|todo|roadmap).*\.md$/i.test(path) && /\[[ x]\] /i.test(w.files[path]!))
      return w.noPlans ? ran('', 128, w.noPlans) : names.length ? ran(names.map(path => `${path.slice('/work/repo/'.length)}\0`).join('')) : ran('', 1)
    }
    return e.argv.join(' ') === 'git worktree list --porcelain' ? ran(`worktree /work/repo\nbranch refs/heads/main\n\nworktree ${FIX}\nbranch refs/heads/feat/billing\n`) : ran('', 1)
  })
  on('fs.list', ($, e) => {
    w.asked.push(e.path)
    const names = Object.keys(w.files).filter(path => path.startsWith(`${e.path}/`))
    if (!names.length || w.locked.includes(e.path)) return { deny: 'EACCES: permission denied' } as never
    return { value: names.map(path => ({ name: path.slice(e.path.length + 1), kind: 'file', size: w.files[path]!.length, mtimeMs: NOW, isLink: false })) } as never
  })
  on('fs.exists', ($, e) => ({ value: w.locked.includes(e.path) || e.path in w.files }))
  on('fs.stat', ($, e) => (e.path in w.files ? { value: { size: w.files[e.path]!.length, mtimeMs: w.changed[e.path] ?? NOW, kind: 'file' } } : { deny: 'ENOENT' }) as never)
  on('fs.read', ($, e) => (e.path in w.files ? { value: w.files[e.path] } : { deny: 'ENOENT: no such file' }) as never)
  on('prompt.submit', ($, e) => (w.prompts.push({ text: e.text, context: e.context, origin: e.origin }), { text: e.text }))
  on('ui.panes', () => ({ value: [sidebar(w.isShown)] }))
  turnedTo(on, w.at)
  return { w, clock }
}

const start = ($: Test) => $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work/repo' })
const PANE = tab('cockpit', { columns: 74, rows: 40 })
type Mounted = { findAll: (q: { type: 'Text' }) => Promise<{ text: string }[]> }
const text = async (ui: Mounted) => (await ui.findAll({ type: 'Text' })).map(t => t.text).join(' | ').replace(/\s+/g, ' ')

const ALL = {
  [`/work/repo/${NOTES}/2026-12-27-webhook.md`]: '# Handoff: finish the webhook\n\nThe **retry** is missing.\n',
  [`/work/repo/${NOTES}/README.md`]: '# How notes are written\n',
  // Branches share their notes: this one is the same handoff.
  [`${FIX}/${NOTES}/2026-12-27-webhook.md`]: '# Handoff: finish the webhook\n',
  [`${FIX}/${NOTES}/2026-12-26-invoices.md`]: '# Invoices as PDF\n',
  [`${HOME}/repo-20261225-0910.md`]: '# Handoff\n\n```text\nrepo @ main\n```\n',
  [`${HOME}/repo-20261201-0910.md`]: '# A note from long ago\n',
  [`${HOME}/another-20261227-0910.md`]: "# Another project's\n",
}

for (const surface of SURFACES) {
  test(`the tab lists this project's notes from every checkout and the home folder, newest first (${surface})`, { timeoutMs: 60_000 }, async ($, on) => {
    const { w, clock } = engine(on, { files: { ...ALL } })
    await start($)
    const ui = await $.ui.mount({ ...PANE, surface })
    await clock.settle()
    await ui.redraw()
    const all = await text(ui)
    expect(all).toContain('repo | · 3 handed off')
    const at = ['finish the webhook', 'main · 2026-12-27-webhook.md', 'Invoices as PDF', 'feat/billing · 2026-12-26-invoices.md', 'repo @ main', '~/.claude/handoffs/repo-20261225-0910.md', '1 older than a week'].map(s => all.indexOf(s))
    expect(at.every((n, i) => n > (at[i - 1] ?? -1))).toBe(true)
    for (const no of ['How notes are written', "Another project's", 'A note from long ago', 'could not']) expect(all).not.toContain(no)
    expect(all.split('finish the webhook')).toHaveLength(2)

    // A note opens under its row, and closes again.
    await ui.press({ key: `read-/work/repo/${NOTES}/2026-12-27-webhook.md` })
    expect((await ui.find({ type: 'Markdown', key: 'note-text' }))?.props).toMatchObject({ text: expect.stringContaining('The **retry** is missing.') })
    await ui.press({ key: `read-/work/repo/${NOTES}/2026-12-27-webhook.md` })
    expect(await ui.find({ type: 'Markdown', key: 'note-text' })).toBeUndefined()

    await ui.press({ key: 'toggle-older' })
    expect(await text(ui)).toContain('A note from long ago')

    // The work is done, and its note deleted.
    delete w.files[`/work/repo/${NOTES}/2026-12-27-webhook.md`]
    delete w.files[`${FIX}/${NOTES}/2026-12-27-webhook.md`]
    await clock.advance(4000)
    await clock.settle()
    expect(await text(ui)).toContain('2 handed off')
    await ui.unmount()
  })
}

test('without a note the tab says what one is and how to get one', { timeoutMs: 60_000 }, async ($, on) => {
  const { clock } = engine(on)
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await text(ui)).toContain('looking for handoff notes…')
  await clock.settle()
  const all = await text(ui)
  expect(all).toContain('nothing handed off')
  expect(all).toContain('Ask Claude to “hand this off”')
  await ui.unmount()
})

test("a folder that can't be read is said, and so is a note", { timeoutMs: 60_000 }, async ($, on) => {
  const { w, clock } = engine(on, { files: { ...ALL }, locked: [HOME] })
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await clock.settle()
  expect(await text(ui)).toMatch(/\/home\/me\/\.claude\/handoffs could not be read: .*permission denied/)
  const path = `${FIX}/${NOTES}/2026-12-26-invoices.md`
  delete w.files[path]
  await ui.press({ key: `read-${path}` })
  expect(String((await ui.find({ type: 'Markdown', key: 'note-text' }))?.props.text)).toMatch(/^It could not be read: .*ENOENT/)
  await ui.unmount()
})

const WEBHOOK = `/work/repo/${NOTES}/2026-12-27-webhook.md`
const COMMAND = `cd '/work/repo' && claude --settings '{"enabledPlugins":{"devbar@mine":false}}' 'Take over the work in this handoff note and finish it. Delete the note with the change that finishes it: @${WEBHOOK}'`

/** The tab with one note, and the button that starts a session for it. */
async function oneNote($: Test, on: On, over: Partial<World>) {
  const { w, clock } = engine(on, { files: { [WEBHOOK]: ALL[WEBHOOK]! }, ...over })
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await clock.settle()
  const label = async () => (await ui.find({ type: 'Button', key: `start-${WEBHOOK}` }))?.props.label
  return { w, ui, label, press: () => ui.press({ key: `start-${WEBHOOK}` }) }
}

test('in tmux a press opens a window and types the command there, once', { timeoutMs: 60_000 }, async ($, on) => {
  const typed: string[][] = []
  const { ui, label, press } = await oneNote($, on, { env: { TMUX: '/tmp/tmux,1,0', TERM_PROGRAM: 'ghostty' }, programs: { tmux: argv => (typed.push(argv.slice(1)), ran(argv[1] === 'new-window' ? '%7\n' : '')) } })
  expect(await label()).toBe('Start in a new window')
  await Promise.all([press(), press()])
  expect(typed).toEqual([['new-window', '-P', '-F', '#{pane_id}'], ['send-keys', '-t', '%7', '-l', '--', COMMAND], ['send-keys', '-t', '%7', 'Enter']])
  expect(await text(ui)).toContain('started 18:00')
  expect(await label()).toBe('Start it again')
  await ui.unmount()
})

test('in Ghostty a press opens a tab, and the command is no part of the script', { timeoutMs: 60_000 }, async ($, on) => {
  const scripts: [readonly string[], string][] = []
  const { ui, label, press, w } = await oneNote($, on, { env: { TERM_PROGRAM: 'ghostty' }, programs: { osascript: (argv, stdin) => (scripts.push([argv, stdin ?? '']), ran('')) } })
  expect(await label()).toBe('Start in a new tab')
  await press()
  expect(scripts.map(([argv]) => argv)).toEqual([['osascript', '-', COMMAND]])
  expect(scripts[0]![1]).toContain('tell application "Ghostty"')
  expect(scripts[0]![1]).not.toContain('webhook')
  expect(await text(ui)).toContain('started 18:00')
  expect(w.copied).toEqual([])
  await ui.unmount()
})

test('a tab that does not open is said, with the reason, and the command is copied', { timeoutMs: 60_000 }, async ($, on) => {
  const { ui, label, press, w } = await oneNote($, on, { env: { GHOSTTY_RESOURCES_DIR: '/g' }, programs: { osascript: () => ran('', 1, 'execution error: Not authorized to send Apple events to Ghostty. (-1743)') } })
  await press()
  expect(await text(ui)).toContain('No tab opened: macOS does not let it steer Ghostty (System Settings, Privacy & Security, Automation). The command is copied: paste it in a new terminal tab.')
  expect(w.copied).toEqual([COMMAND])
  expect(await label()).toBe('Start in a new tab')
  await ui.unmount()
})

test('in another terminal the button copies the command, and nothing is run', { timeoutMs: 60_000 }, async ($, on) => {
  const { ui, label, press, w } = await oneNote($, on, { env: { TERM_PROGRAM: 'iTerm.app' } })
  expect(await label()).toBe('Copy the command')
  await press()
  expect(w.copied).toEqual([COMMAND])
  expect(w.asked.filter(what => /osascript|tmux/.test(what))).toEqual([])
  expect(await text(ui)).toContain('The command is copied: paste it in a new terminal tab.')
  await ui.unmount()
})

// ── plans ──

const PLAN = '/work/repo/docs/plans/two-columns.md'
const PLANS = {
  [PLAN]: '# Two columns for the band\n\n- [x] Measure\n- [ ] Draw the second column\n- [ ] Write the docs\n- [ ] Try it\n',
  '/work/repo/TODO.md': '- [ ] Order new chimes\n',
  '/work/repo/docs/plans/old.md': '# The Handoffs tab\n\n- [x] List\n- [x] Start\n',
  '/work/repo/docs/explanation.md': '# Why it is so\n\n- [ ] not a plan\n',
  '/work/repo/docs/plans/how.md': '# How plans are written\n\n```md\n- [ ] a step\n```\n',
}

for (const surface of SURFACES) {
  test(`plans stand below the notes with how far each is, and move as another session ticks them (${surface})`, { timeoutMs: 60_000 }, async ($, on) => {
    const { w, clock } = engine(on, { files: { ...PLANS }, changed: { '/work/repo/TODO.md': NOW - 86_400_000 } })
    await start($)
    const ui = await $.ui.mount({ ...PANE, surface })
    await clock.settle()
    await ui.redraw()
    const all = await text(ui)
    const at = ['nothing handed off', 'Plans', 'Two columns for the band', '1 of 4 | ━━━', '━─', 'next: Draw the second column', 'changed 18:00 · docs/plans/two-columns.md', 'TODO.md', '0 of 1', 'next: Order new chimes', 'changed Dec 26 · TODO.md', 'The Handoffs tab · 2 of 2'].map(s => all.indexOf(s))
    expect(at.every((n, i) => n > (at[i - 1] ?? -1))).toBe(true)
    for (const no of ['Why it is so', 'How plans are written']) expect(all).not.toContain(no)
    // The bar is made of characters: off the terminal it needs the face where all are equally wide.
    const bars = (await ui.findAll({ type: 'Text', text: /^[━─]+$/ })).filter(t => t.children.length === 2)
    expect(bars.map(t => t.props.mono)).toEqual([true, true])
    // Nothing is left of a plan that is done.
    expect((await ui.findAll({ type: 'Button' })).map(b => b.props.key).filter(key => String(key).includes('/docs/plans/'))).toEqual([`start-${PLAN}`, `read-${PLAN}`])

    w.files[PLAN] = PLANS[PLAN]!.replace('[ ] Draw', '[x] Draw')
    w.changed[PLAN] = NOW + 3000
    await clock.advance(4000)
    await clock.settle()
    expect(await text(ui)).toMatch(/2 of 4.*next: Write the docs/)

    await ui.press({ key: `read-${PLAN}` })
    expect((await ui.find({ type: 'Markdown', key: 'note-text' }))?.props).toMatchObject({ text: expect.stringContaining('- [ ] Try it') })
    await ui.unmount()
  })
}

test('one press carries on with a plan in a new tab', { timeoutMs: 60_000 }, async ($, on) => {
  const scripts: (readonly string[])[] = []
  const { clock } = engine(on, { files: { [PLAN]: PLANS[PLAN]! }, env: { TERM_PROGRAM: 'ghostty' }, programs: { osascript: argv => (scripts.push(argv), ran('')) } })
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await clock.settle()
  const label = async () => (await ui.find({ type: 'Button', key: `start-${PLAN}` }))?.props.label
  expect(await label()).toBe('Carry on in a new tab')
  await ui.press({ key: `start-${PLAN}` })
  expect(scripts).toEqual([['osascript', '-', expect.stringMatching(/^cd '\/work\/repo' && claude .*'Carry on with this plan\. .*: @\/work\/repo\/docs\/plans\/two-columns\.md'$/)]])
  expect(await text(ui)).toContain('started 18:00 · docs/plans/two-columns.md')
  expect(await label()).toBe('Carry on again')
  await ui.unmount()
})

test("why git can't look for plans is said; a folder without git has none", { timeoutMs: 60_000 }, async ($, on) => {
  const { w, clock } = engine(on, { files: { ...PLANS }, noPlans: "fatal: unable to read tree 'x'" })
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await clock.settle()
  expect(await text(ui)).toMatch(/Plans could not be looked for: .*unable to read tree/)
  w.noPlans = 'fatal: not a git repository (or any of the parent directories): .git'
  await clock.advance(32_000)
  await clock.settle()
  expect(await text(ui)).not.toMatch(/Plans|could not/)
  await ui.unmount()
})

// ── asking Claude for a note ──

const WHERE = 'Write it to `.agents/handoffs/2026-12-27-<a few words>.md` in the repository the work is about.'

test("the button on top asks Claude for a note in the person's name, and says what it has to hold", { timeoutMs: 60_000 }, async ($, on) => {
  const { ui, w } = await oneNote($, on, {})
  await ui.press({ key: 'hand-off' })
  expect(w.prompts).toHaveLength(1)
  expect(w.prompts[0]).toMatchObject({ origin: { kind: 'plugin', name: 'cockpit', asUser: true } })
  expect(w.prompts[0]!.text).toMatch(/^Hand off what is left of this session's work\.\n\nA handoff is a note for another session/)
  expect(w.prompts[0]!.text).toContain(WHERE)
  await ui.unmount()
})

const typed = ($: Test, args: string, origin: object = { kind: 'composer' }) => $.command.run({ command: 'cockpit-handoff', args, origin, presentation: { isFullscreen: true, columns: 160 } } as never)

test('/cockpit-handoff asks Claude, about the words behind it; with facts it asks nobody', { timeoutMs: 60_000 }, async ($, on) => {
  const { w, clock } = engine(on)
  await start($)
  expect(await typed($, ' the docs ')).toMatchObject({ text: 'Claude writes the note. It then has a button to start a session with it.' })
  // Nobody typed it here, so the engine holds it back until the command has answered.
  await clock.settle()
  expect(w.prompts.map(p => p.text.split('\n')[0])).toEqual(['Hand this off: the docs'])
  expect(await typed($, 'facts')).toMatchObject({ text: expect.stringMatching(/^no handoff note: /) })
  expect(w.prompts).toHaveLength(1)
})

test("only the person's own command speaks in their name: another plugin's goes to Claude as the cockpit's message", { timeoutMs: 60_000 }, async ($, on) => {
  const { w, clock } = engine(on)
  await start($)
  for (const origin of [{ kind: 'composer' }, { kind: 'bridge' }, { kind: 'plugin', name: 'other' }]) await typed($, origin.kind, origin)
  await clock.settle()
  const told = w.prompts.map(p => [p.text.split('\n')[0], (p.origin as { asUser?: true }).asUser])
  expect(told).toEqual([['Hand this off: composer', true], ['Hand this off: bridge', true], ['Hand this off: plugin', undefined]])
})

test("a person's own words for it are sent as they are, and Claude is told beside them what a handoff is here", { timeoutMs: 60_000 }, async ($, on) => {
  const { w } = engine(on)
  await start($)
  const say = (text: string, kind: string) => $.prompt.submit({ text, origin: { kind }, wait: false } as never)
  await say('please hand this off', 'composer')
  await say('please carry on', 'composer')
  await say('please hand this off', 'peer')
  expect(w.prompts.map(p => p.text)).toEqual(['please hand this off', 'please carry on', 'please hand this off'])
  const told = w.prompts.map(p => (p.context ?? []).filter(c => c.includes('handoff')))
  expect(told).toEqual([[expect.stringContaining(`If this asks for a handoff: A handoff is a note`)], [], []])
  expect(told[0]![0]).toContain(WHERE)
})

const result = (path: string, over = {}) =>
  ({ plugin: 'cockpit', component: 'ToolResult', requestId: 't1', viewport: { columns: 120, rows: 40, isFullscreen: true }, props: { tool_use_id: 't1', tool: 'Write', output: { type: 'create', filePath: path, content: '# Handoff: finish the webhook\n' }, isErrored: false, ...over } }) as const

for (const surface of SURFACES) {
  test(`under a note that Claude wrote stands the button to start a session with it (${surface})`, { timeoutMs: 60_000 }, async ($, on) => {
    const sent: string[] = []
    engine(on, { env: { TMUX: 'x' }, programs: { tmux: argv => (sent.push(argv.at(-1)!), ran('%1\n')) } })
    on('ui.render', { component: 'ToolResult' }, () => ({ type: 'Text', props: {}, children: ['the row'] }))
    await start($)
    const ui = await $.ui.mount({ ...result('/elsewhere/.agents/handoffs/2026-12-27-webhook.md'), surface } as never)
    expect(await text(ui)).toMatch(/the row \| .*finish the webhook/)
    await ui.press({ key: 'start-/elsewhere/.agents/handoffs/2026-12-27-webhook.md' })
    expect(sent.find(s => s.startsWith('cd '))).toMatch(/^cd '\/elsewhere' && claude .*@\/elsewhere\/\.agents\/handoffs\/2026-12-27-webhook\.md'$/)
    expect(await text(ui)).toContain('started 18:00')
    await ui.unmount()
  })
}

test('no other file and no call that failed has one', { timeoutMs: 60_000 }, async ($, on) => {
  engine(on)
  on('ui.render', { component: 'ToolResult' }, () => ({ type: 'Text', props: {}, children: ['the row'] }))
  await start($)
  const note = '/work/repo/.agents/handoffs/a.md'
  for (const shown of [result('/work/repo/README.md'), result(note, { output: undefined }), result(note, { isErrored: true }), result(note, { output: 'refused' }), result(note, { tool: 'Read' })]) {
    const ui = await $.ui.mount({ ...shown, surface: 'terminal' } as never)
    expect(await text(ui)).toBe('the row')
    await ui.unmount()
  }
})

test('nothing is looked for once the tab is hidden', { timeoutMs: 60_000 }, async ($, on) => {
  const { w, clock } = engine(on, { files: { ...ALL } })
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await clock.settle()
  const count = () => w.asked.filter(what => what.includes('handoffs')).length
  const before = count()
  await clock.advance(4000)
  expect(count()).toBeGreaterThan(before)
  w.isShown = false
  await clock.advance(4000)
  const hidden = count()
  await clock.advance(60_000)
  expect(count()).toBe(hidden)
  await ui.unmount()
})

test('the home page stops counting a note that another session finished, and looks less often than the tab', { timeoutMs: 60_000 }, async ($, on) => {
  const { w, clock } = engine(on, { files: { ...ALL }, at: 'home' })
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await clock.settle()
  await ui.redraw()
  expect(await text(ui)).toContain('3 open')
  const count = () => w.asked.filter(what => what.includes(NOTES)).length
  const before = count()
  for (const path of Object.keys(w.files).filter(p => p.endsWith('2026-12-27-webhook.md'))) delete w.files[path]
  await clock.advance(8000)
  expect(count()).toBe(before)
  await clock.advance(14_000)
  await clock.settle()
  await ui.redraw()
  expect(await text(ui)).toContain('2 open')
  // Hidden, it is left alone.
  w.isShown = false
  await clock.advance(20_000)
  const hidden = count()
  await clock.advance(120_000)
  expect(count()).toBe(hidden)
  await ui.unmount()
})

test('switched off, the area has no command, no tab, and reads nothing', { options: { handoffsTab: false }, timeoutMs: 60_000 }, async ($, on) => {
  const { w, clock } = engine(on, { files: { ...ALL } })
  const registered: string[] = []
  on('command.register', { name: 'cockpit-handoffs' }, ($, e, next) => (registered.push(e.name), next(e)))
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await clock.settle()
  expect(registered).toEqual([])
  expect(await ui.find({ type: 'Button', key: 'tab-handoffs' })).toBeUndefined()
  expect(w.asked.filter(what => what.includes(NOTES) || what.includes(HOME))).toEqual([])
  await ui.unmount()
})
