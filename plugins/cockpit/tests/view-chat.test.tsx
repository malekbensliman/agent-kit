// Pictures in the chat: whether the terminal draws them, blocks and formulas in
// a reply, the press that shows a source, and what Claude is told.
import { expect, mock, test } from 'claude-code/testing'
import type { Engine, TestBody } from 'claude-code/testing'

import { drawnBy } from '../hooks/shared/pictures'
import { toldOf } from '../hooks/view/chat'
import { inkOf } from '../hooks/view/ink'
import { chatText } from '../hooks/view/parts'
import { BAND, picturesKnown, ran } from './kit'

type On = Parameters<TestBody>[1]

// A PNG as the mod checks one: signature, header chunk with its size, end chunk last.
function png(w: number, h: number): string {
  const be = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]
  const head = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, ...be(w), ...be(h), 8, 6, 0, 0, 0, 0, 0, 0, 0]
  const end = [0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]
  return btoa(String.fromCharCode(...head, ...new Array<number>(24).fill(7), ...end))
}

type World = {
  files: Record<string, { text?: string; base64?: string }>
  runs: (readonly string[])[]
  documents: string[]
  scenes: string[]
  missing: Set<string>
  theme: string
  blits: number
  blit: () => object
  // What reached the engine's own drawing of a reply or a block.
  passed: Record<string, unknown>[]
}

/** The engine beneath: a disk in memory, typst and latex that write a picture, a terminal that answers for its pictures. */
function engine(on: On, setup: Partial<World> = {}) {
  const w: World = { files: {}, runs: [], documents: [], scenes: [], missing: new Set(), theme: 'dark', blits: 0, blit: () => ({}), passed: [], ...setup }
  const clock = mock.clock(on)
  mock.env(on, { HOME: '/home/me', XDG_STATE_HOME: '/state' })
  on('session.start', () => ({ cwd: '/work' }))
  on('session.cwd', () => ({ value: '/work' }))
  on('session.root', () => ({ value: '/work' }))
  on('session.end', ($, e) => ({ sessionId: e.sessionId }))
  on('command.register', ($, e) => ({ value: { command: e.name } }))
  on('ui.open', () => ({ value: { isPlaced: false } }) as never)
  on('ui.panes', () => ({ value: [] }))
  on('config.list', () => ({ value: [{ key: 'theme', value: w.theme, options: ['auto', 'dark', 'light'] }] }) as never)
  on('ui.blit', () => (w.blits++, { value: w.blit() }) as never)
  on('ui.render', ($, e) => (w.passed.push(e.props as never), { type: 'Text', props: {}, children: [`engine: ${String((e.props as { source?: string; text?: string }).source ?? (e.props as { text?: string }).text ?? '')}`] }))
  on('prompt.compose', () => ({ sections: [{ id: 'intro', text: 'You are Claude.', scope: 'shared' }] }) as never)
  on('fs.stat', ($, e) => {
    const f = w.files[e.path]
    if (f) return { value: { kind: 'file', size: (f.text ?? f.base64 ?? '').length, mtimeMs: 1, isLink: false, realPath: e.path } } as never
    return { deny: `stat ${e.path} failed: ENOENT` }
  })
  on('fs.read', ($, e) => {
    const f = w.files[e.path]
    if (!f) return { deny: `read ${e.path} failed: ENOENT` }
    return { value: (e as { as?: string }).as === 'bytes' ? { base64: f.base64 ?? btoa(f.text ?? '') } : (f.text ?? '') } as never
  })
  on('fs.write', ($, e) => ((w.files[e.path] = e.base64 !== undefined ? { base64: e.base64 } : { text: e.text }), { value: undefined }) as never)
  on('fs.rename', ($, e) => {
    const { from, to } = e as unknown as { from: string; to: string }
    w.files[to] = w.files[from]!
    delete w.files[from]
    return { value: undefined } as never
  })
  on('fs.remove', ($, e) => (delete w.files[e.path], { value: undefined }) as never)
  on('fs.list', () => ({ value: [] }))
  on('process.run', ($, e) => {
    const [tool, flag] = e.argv
    w.runs.push(e.argv)
    if (tool && w.missing.has(tool)) return { deny: `spawn ${tool} ENOENT` }
    if (flag === '--version' || flag === '-v') return ran(`${tool} 1.0`)
    const cwd = e.init?.cwd ?? '/'
    if (tool === 'latex') {
      w.documents.push(w.files[`${cwd}/f.tex`]?.text ?? '')
      w.files[`${cwd}/f.dvi`] = { text: 'dvi' }
      return ran('Output written on f.dvi (1 page, 900 bytes).')
    }
    if (tool === 'dvipng') {
      w.files[`${cwd}/p1.png`] = { base64: png(460, 113) }
      return ran('')
    }
    if (tool === 'typst') {
      w.scenes.push(w.files[`${cwd}/d.typ`]?.text ?? '')
      w.files[`${cwd}/d.png`] = { base64: png(440, 110) }
    }
    return ran('')
  })
  return { w, clock }
}

const FLOW = 'graph LR\n  A[Node A] --> B[Node B]'
const VIEWPORT = { columns: 120, rows: 40, isFullscreen: true }

const block = (language: string, source: string, more: object = {}) => ({ plugin: 'cockpit', surface: 'terminal' as const, component: 'CodeBlock' as const, requestId: `code-${language}-${source.length}`, viewport: VIEWPORT, props: { language, source, isClosed: true }, ...more })
const reply = (text: string) => ({ plugin: 'cockpit', surface: 'terminal' as const, component: 'AssistantMessage' as const, requestId: 'm1', viewport: VIEWPORT, props: { text, isFirstOfReply: true } })

const start = async ($: Engine, clock: ReturnType<typeof mock.clock>) => {
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await clock.settle()
}

type Ui = { find: (q: object) => Promise<{ props?: Record<string, unknown>; text?: string } | undefined> }
const image = (ui: Ui) => ui.find({ type: 'Image', key: 'picture' })
const says = (ui: Ui, text: RegExp) => ui.find({ type: 'Text', text })

// ── whether pictures are drawn here ──

test('a see-through pixel above the prompt asks the terminal once, and goes when it has answered', async ($, on) => {
  const { w, clock } = engine(on)
  await start($, clock)
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  await clock.settle()
  expect(w.blits).toBe(1)
  await ui.redraw()
  expect(await ui.find({ type: 'Image' })).toBeUndefined()
  await ui.redraw()
  await clock.settle()
  expect(w.blits).toBe(1)
  await ui.unmount()
})

test('the pixel takes no room, and stands on the terminal alone', async ($, on) => {
  // The terminal hasn't drawn it yet: it is asked again, for a while.
  const { w, clock } = engine(on, { blit: () => ({ deny: 'no Image of its own is mounted under key "pictures-pixel" in above-prompt' }) })
  await start($, clock)
  const desktop = await $.ui.mount({ ...BAND, surface: 'desktop' })
  await clock.settle()
  expect(await desktop.find({ type: 'Image' })).toBeUndefined()
  expect(w.blits).toBe(0)
  await desktop.unmount()
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await ui.find({ type: 'Image', key: 'pictures-pixel' })).toMatchObject({ props: { columns: 1, rows: 1, alt: ' ' } })
  expect(await ui.find({ type: 'Box', key: 'pictures-pixel-box' })).toMatchObject({ props: { position: 'absolute' } })
  // Asked twelve times, it is taken for a terminal without pictures.
  await clock.advance(10_000)
  expect(w.blits).toBe(12)
  await ui.redraw()
  expect(await ui.find({ type: 'Image' })).toBeUndefined()
  await ui.unmount()
})

test('what the terminal answers, in words', () => {
  expect(drawnBy({})).toEqual({ isDrawn: true })
  expect(drawnBy({ deny: 'above-prompt draws its alt here: the terminal draws neither kitty placeholder images nor iTerm2 inline images' })).toEqual({ isDrawn: false, why: 'this terminal draws no pictures' })
  expect(drawnBy({ deny: 'above-prompt draws its alt here: tmux', fix: 'tmux-passthrough' })?.why).toMatch(/^tmux holds pictures back: it needs allow-passthrough/)
  expect(drawnBy({ deny: 'no Image of its own is mounted under key "pictures-pixel" in above-prompt' })).toBeUndefined()
})

test('the ink follows the theme', () => {
  expect(['dark', 'dark-daltonized', 'dark-ansi', 'light', 'light-ansi', 'auto', ''].map(inkOf)).toEqual(['dark', 'dark', 'dark', 'light', 'light', 'any', 'any'])
})

// ── a block ──

test('a block says what comes while it is written, then holds its place, then is the picture', async ($, on) => {
  const { w, clock } = engine(on)
  picturesKnown(on, true)
  await start($, clock)
  const open = await $.ui.mount(block('mermaid', '', { props: { language: 'mermaid', source: '', isClosed: false } }))
  expect(await says(open, /drawing a diagram…$/)).toBeDefined()
  await open.unmount()
  const ui = await $.ui.mount(block('mermaid', FLOW))
  // Before typst has run: the words, in a box as tall as the picture will be.
  expect(await says(ui, /drawing a diagram…$/)).toBeDefined()
  expect(await image(ui)).toBeUndefined()
  await clock.settle()
  await ui.redraw()
  const drawn = await image(ui)
  expect(drawn?.props).toMatchObject({ alt: 'diagram of 2 nodes and 1 link: Node A, Node B' })
  expect(Number(drawn?.props?.rows)).toBeLessThanOrEqual(5)
  // Drawn in light ink on nothing: the theme is dark. The mod's own shapes, with the names as quoted strings.
  expect(w.scenes.length).toBe(1)
  expect(w.scenes[0]).toContain('fill: none')
  expect(w.scenes[0]).toContain('"Node A"')
  await ui.unmount()
})

test('a press on a picture shows its source, and one more the picture', async ($, on) => {
  const { clock } = engine(on)
  picturesKnown(on, true)
  await start($, clock)
  const ui = await $.ui.mount(block('mermaid', FLOW))
  await clock.settle()
  await ui.redraw()
  // A hint beside it as the pointer comes, and the picture in line with the text: the button's own cell is taken from the margin.
  expect(await ui.find({ type: 'Box', key: 'picture-box' })).toMatchObject({ props: { marginLeft: -1 } })
  expect(await says(ui, /click for its source/)).toBeDefined()
  await ui.press({ key: 'picture-button' })
  expect(await image(ui)).toBeUndefined()
  expect(await says(ui, /^engine: graph LR/)).toBeDefined()
  await ui.press({ key: 'picture-button' })
  expect(await image(ui)).toBeDefined()
  await ui.unmount()
})

test('a block that cannot be drawn stays its source, with the reason under it', async ($, on) => {
  const { w, clock } = engine(on)
  picturesKnown(on, true)
  await start($, clock)
  for (const [language, source, why] of [
    ['mermaid', 'gantt\n  title A', /a mermaid gantt isn't drawn here/],
    ['plot', 'title: Nothing to draw', /a plot with no function/],
    ['chart', 'type: radar\na,b\n1,2', /a radar chart is not drawn here/],
    ['math', '\\input{/etc/passwd}', /\\input/],
  ] as const) {
    const ui = await $.ui.mount(block(language, source))
    await clock.settle()
    await ui.redraw()
    expect([language, (await says(ui, /^engine: /))?.text]).toEqual([language, `engine: ${source}`])
    expect([language, await says(ui, why)]).toEqual([language, expect.anything()])
    await ui.unmount()
  }
  expect(w.scenes).toEqual([])
  expect(w.documents).toEqual([])
})

test('without its tool a block is its source, and the tool is named', async ($, on) => {
  const { clock } = engine(on, { missing: new Set(['typst']) })
  picturesKnown(on, true)
  await start($, clock)
  const ui = await $.ui.mount(block('mermaid', FLOW))
  await clock.settle()
  await ui.redraw()
  expect(await image(ui)).toBeUndefined()
  expect(await says(ui, /install typst to see it drawn/)).toBeDefined()
  await ui.unmount()
})

test('every other block, and every terminal without pictures, is left alone', async ($, on) => {
  const { w, clock } = engine(on)
  picturesKnown(on, false)
  await start($, clock)
  for (const at of [block('mermaid', FLOW), block('python', 'print(1)'), block('mermaid', '', { props: { language: 'mermaid', source: '', isClosed: false } })]) {
    const ui = await $.ui.mount(at)
    await clock.settle()
    expect((await says(ui, /^engine: ?/))?.text).toBe(`engine: ${at.props.source}`)
    await ui.unmount()
  }
  expect(w.scenes).toEqual([])
})

test('on the main screen the source stands there until the picture is made', async ($, on) => {
  const { clock } = engine(on)
  picturesKnown(on, true)
  await start($, clock)
  const ui = await $.ui.mount(block('mermaid', FLOW, { viewport: { ...VIEWPORT, isFullscreen: false } }))
  expect(await says(ui, /^engine: graph LR/)).toBeDefined()
  await clock.settle()
  await ui.redraw()
  expect(await image(ui)).toBeDefined()
  await ui.unmount()
})

test('switched off, nothing is drawn in the chat and Claude is told nothing', { options: { viewInChat: false } }, async ($, on) => {
  const { clock } = engine(on)
  picturesKnown(on, true)
  await start($, clock)
  const ui = await $.ui.mount(block('mermaid', FLOW))
  expect(await says(ui, /^engine: graph LR/)).toBeDefined()
  await ui.unmount()
  expect(idsOf(await $.prompt.compose(COMPOSE))).toEqual(['intro'])
})

// ── a reply ──

test('a formula on its own becomes a block, one in a sentence is set in characters', () => {
  expect(chatText('The mass:\n\n$$E = mc^2$$\n\nso $E$ grows.')).toBe('The mass:\n\n```math\nE = mc^2\n```\n\nso *E* grows.')
  // Where nothing is a formula the reply is the very same, to the character.
  for (const same of ['It costs $5 and $10.', 'Run `echo $HOME`.\n\n```sh\nx=$1\n```', '| a |\n|---|\n| 1 |', '> quoted $x$\n', 'A tail  \n\n\n- and   blanks ', '']) expect(chatText(same)).toBe(same)
  // A reply mended in one place keeps every other line as it was written.
  expect(chatText('# Title\n\n* one\n* two\n\nSo $x^2$.\n\n```mermaid\ngraph TD\n  A --> B\n```\n')).toBe('# Title\n\n* one\n* two\n\nSo *x*².\n\n```mermaid\ngraph TD\n  A --> B\n```\n')
  // Without pictures no block is made of it: its characters stand on a line of their own.
  expect(chatText('So\n\n$$x^2 + 1$$', false)).toBe('So\n\n*x*² + 1')
})

test("a reply's formulas are handed on made ready, and its text is never changed where pictures are unknown", async ($, on) => {
  const { w, clock } = engine(on)
  await start($, clock)
  let ui = await $.ui.mount(reply('So $$x^2$$'))
  expect(w.passed.at(-1)?.text).toBe('So $$x^2$$')
  await ui.unmount()
  // The band asks the terminal; the reply is drawn again with the answer.
  const band = await $.ui.mount({ ...BAND, surface: 'terminal' })
  await clock.settle()
  await band.unmount()
  ui = await $.ui.mount(reply('So $$x^2$$'))
  expect(w.passed.at(-1)?.text).toBe('So\n\n```math\nx^2\n```')
  await ui.unmount()
})

// ── what Claude is told ──

const COMPOSE = { model: 'claude-haiku-5-5', promptModel: 'claude-haiku-5-5', outputStyle: null, surfaces: ['terminal' as const], traits: [], tools: [] }
const idsOf = (r: { sections: readonly { id: string }[] }) => r.sections.map(s => s.id)

test('Claude is told once what is drawn here, in the same words for the whole session', async ($, on) => {
  const { w, clock } = engine(on)
  picturesKnown(on, true)
  await start($, clock)
  const first = await $.prompt.compose(COMPOSE)
  expect(idsOf(first)).toEqual(['intro', 'cockpit:pictures'])
  const said = first.sections.at(-1)
  expect(said).toMatchObject({ scope: 'session' })
  for (const word of ['```math', '```mermaid', '```plot', '```chart']) expect(said?.text).toContain(word)
  // A tool that goes, or comes, later in the session changes nothing: the text is cached with the rest.
  w.missing.add('typst')
  const later = await $.prompt.compose({ ...COMPOSE, tools: ['mcp__easel__chart'] })
  expect(later.sections.at(-1)?.text).toBe(said?.text)
})

test('Claude is told nothing where nobody would see a picture', async ($, on) => {
  const { clock } = engine(on)
  picturesKnown(on, true)
  await start($, clock)
  for (const facts of [{ ...COMPOSE, surfaces: [] }, { ...COMPOSE, surfaces: ['desktop' as const] }, { ...COMPOSE, traits: ['print' as const] }, { ...COMPOSE, traits: ['bare' as const] }, { ...COMPOSE, traits: ['teammate' as const] }]) {
    expect(idsOf(await $.prompt.compose(facts))).toEqual(['intro'])
  }
})

test('a terminal without pictures leaves the prompt as it is', async ($, on) => {
  const { clock } = engine(on)
  picturesKnown(on, false)
  await start($, clock)
  expect(idsOf(await $.prompt.compose(COMPOSE))).toEqual(['intro'])
})

test('only what the tools here can draw is named; the plain chart tool only where it is', () => {
  expect(toldOf({ math: false, scenes: false })).toBe('')
  expect(toldOf({ math: true, scenes: false })).not.toContain('mermaid')
  expect(toldOf({ math: false, scenes: true })).not.toContain('```math')
  expect(toldOf({ math: true, scenes: true })).not.toContain('easel')
  expect(toldOf({ math: true, scenes: true }, ['Bash', 'mcp__easel__chart'])).toContain('not a call of mcp__easel__chart')
})
