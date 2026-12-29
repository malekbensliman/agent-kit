import { expect, mock, test } from 'claude-code/testing'
import type { Engine, TestBody } from 'claude-code/testing'

import { pictureKey } from '../hooks/view/layout'
import { isWholePng } from '../hooks/view/model'
import { splitDocument } from '../hooks/view/parts'
import type { PicturePart } from '../hooks/view/parts'
import { SURFACES, ran, sidebar, tab, turnedTo } from './kit'

type On = Parameters<TestBody>[1]

const PLAN_PATH = '/home/me/.claude/plans/p.md'
const PLAN = '# Ship the View tab\n\n## Build\n- Write the splitter\n\n$$E = mc^2$$\n'

// A PNG as the tab checks one: signature, header chunk with its size, end chunk last.
function png(w: number, h: number, isWhole = true): string {
  const be = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]
  const head = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, ...be(w), ...be(h), 8, 6, 0, 0, 0, 0, 0, 0, 0]
  const body = new Array(24).fill(7)
  const end = [0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]
  return btoa(String.fromCharCode(...head, ...body, ...(isWhole ? end : [])))
}

type File = { text?: string; base64?: string; mtimeMs?: number; size?: number; isUnreadable?: boolean }

type World = {
  files: Record<string, File>
  runs: { argv: readonly string[]; cwd?: string; env?: Record<string, string>; stdin?: string }[]
  // Each read of a file: its path, how much was asked for, and the file's size then.
  reads: { path: string; length?: number; size: number }[]
  // Called as a file lands under a new name, and right after a copy was made.
  onRename?: (to: string, w: World) => void
  onCopy?: (from: string, w: World) => void
  opens: { id: string; focus?: boolean }[]
  closes: string[]
  registered: string[]
  shown: boolean
  missing: Set<string>
  latexError?: string
  rows: object[]
  after: object[]
  exitPlan?: Promise<{ result: unknown; text: string } | { deny: string }>
  // Each LaTeX document as latex was handed it.
  documents: string[]
  // Where a link leads.
  links: Record<string, string>
  // A PDF page's size where it isn't a letter page.
  pageSizes: Record<number, [number, number]>
  // Paths whose landing place a hook above withheld.
  withheld: Set<string>
  stats: string[]
  // What typst writes, by the pixels per inch it was asked for; and each typst run's argv.
  typstPng?: (ppi: number) => string
  typsts: (readonly string[])[]
  chmodFails?: boolean
  cwdCalls: number
  // The session's folder, where it isn't /work.
  cwd?: string
}

const DEFAULT_PNG = png(240, 64)

// The engine beneath the mod: an in-memory disk, tools that write what they
// would, and the panes the tab opens and closes.
function engine(on: On, setup: Partial<World> = {}) {
  const w: World = { files: {}, runs: [], reads: [], opens: [], closes: [], registered: [], shown: false, missing: new Set(), rows: [], after: [], documents: [], links: {}, pageSizes: {}, withheld: new Set(), stats: [], typsts: [], cwdCalls: 0, ...setup }
  const clock = mock.clock(on)
  mock.env(on, { HOME: '/home/me', XDG_STATE_HOME: '/state' })
  on('session.start', () => ({ cwd: w.cwd ?? '/work' }))
  on('session.cwd', () => (w.cwdCalls++, { value: w.cwd ?? '/work' }))
  on('session.end', ($, e) => ({ sessionId: e.sessionId }))
  on('command.register', ($, e) => (w.registered.push(e.name), { value: { command: e.name } }))
  on('ui.render', () => ({ type: 'Text', props: {}, children: ['engine'] }))
  on('ui.open', ($, e) => {
    w.opens.push({ id: e.id, focus: (e as { focus?: boolean }).focus })
    w.shown = true
    return { value: { isPlaced: true } }
  })
  on('ui.close', ($, e) => {
    w.closes.push(e.id)
    w.shown = false
    return { value: undefined } as never
  })
  on('ui.panes', () => ({ value: w.shown ? [sidebar()] : [] }))
  turnedTo(on, 'view')
  on('prompt.attachment', ($, e) => ({ text: e.text }))
  on('fs.stat', ($, e) => {
    w.stats.push(e.path)
    const f = w.files[e.path]
    const link = w.links[e.path]
    // Where a path lands: a link's target, or the path itself; withheld where the world says so.
    const real = w.withheld.has(e.path) ? {} : { realPath: link ?? e.path }
    if (f) return { value: { kind: "file", size: f.size ?? (f.base64 !== undefined ? Math.floor((f.base64.length * 3) / 4) : (f.text ?? '').length), mtimeMs: f.mtimeMs ?? 1000, isLink: link !== undefined, version: 1, ...real } }
    if (Object.keys(w.files).some(p => p.startsWith(`${e.path}/`))) return { value: { kind: 'dir', size: 0, mtimeMs: 0, isLink: false, ...real } }
    return { deny: `stat ${e.path} failed: ENOENT` }
  })
  on('fs.read', ($, e) => {
    const f = w.files[w.links[e.path] ?? e.path]
    if (!f) return { deny: `read ${e.path} failed: ENOENT` }
    if (f.isUnreadable) return { deny: `read ${e.path} failed: EACCES` }
    // As the engine: one read brings in at most 4 MiB, and a whole file over that is refused.
    const length = (e as { length?: number }).length
    const bytes = f.size ?? (f.base64 !== undefined ? Math.floor((f.base64.length * 3) / 4) : (f.text ?? '').length)
    w.reads.push({ path: e.path, length, size: bytes })
    if ((length ?? bytes) > 4 * 1024 * 1024) return { deny: `read ${e.path} failed: more than 4 MiB` }
    if (length !== undefined && (e as { as?: string }).as === 'bytes') return { value: { base64: btoa(atob(f.base64 ?? btoa(f.text ?? '')).slice(0, length)) } }
    if ((e as { as?: string }).as === 'bytes') return { value: { base64: f.base64 ?? btoa(f.text ?? '') } }
    return { value: f.text ?? atob(f.base64 ?? '') }
  })
  on("fs.write", ($, e) => {
    w.files[e.path] = e.base64 !== undefined ? { base64: e.base64 } : { text: e.text }
    return { value: undefined } as never
  })
  on('fs.rename', ($, e) => {
    const { from, to } = e as unknown as { from: string; to: string }
    w.files[to] = w.files[from]!
    delete w.files[from]
    w.onRename?.(to, w)
    return { value: undefined } as never
  })
  on('fs.copy', ($, e) => {
    const { from, to } = e as unknown as { from: string; to: string }
    w.files[to] = { ...w.files[w.links[from] ?? from]! }
    w.onCopy?.(from, w)
    return { value: undefined } as never
  })
  on('fs.remove', ($, e) => (delete w.files[e.path], { value: undefined }) as never)
  on('fs.list', ($, e) => ({
    value: Object.keys(w.files)
      .filter(p => p.startsWith(`${e.path}/`) && !p.slice(e.path.length + 1).includes('/'))
      .map(p => ({ name: p.slice(e.path.length + 1), kind: 'file', size: 1, mtimeMs: 0, isLink: false })) as never,
  }))
  on('process.run', ($, e) => {
    const init = { argv: e.argv, cwd: e.init?.cwd, env: e.init?.env, stdin: e.init?.stdin }
    w.runs.push(init)
    const [tool, flag] = init.argv
    if (tool && w.missing.has(tool)) return { deny: `spawn ${tool} ENOENT` }
    if (flag === '--version' || flag === '-v') return ran(`${tool} 1.0`)
    const cwd = init.cwd ?? '/'
    if (tool === "latex") {
      const tex = w.files[`${cwd}/f.tex`]?.text ?? ""
      w.documents.push(tex)
      if (w.latexError) return ran(`This is pdfTeX\n! ${w.latexError}.\nl.7`, 1)
      // A formula that says "spill" spills onto a second page, as one taller than the page once did.
      const cards = tex.split('\\sbox\\card{').slice(1)
      const pages = cards.reduce((n, c) => n + (c.includes('spill') ? 2 : 1), 0)
      w.files[`${cwd}/f.dvi`] = { text: 'dvi' }
      return ran(`Output written on f.dvi (${pages} page${pages === 1 ? '' : 's'}, 900 bytes).`)
    }
    if (tool === 'dvipng') {
      const pages = (w.files[`${cwd}/f.tex`]?.text ?? '').split('\\newpage').length - 1
      for (let p = 1; p <= pages; p++) w.files[`${cwd}/p${p}.png`] = { base64: DEFAULT_PNG }
      return ran('')
    }
    if (tool === 'typst') {
      w.typsts.push(init.argv)
      const ppi = Number(init.argv[init.argv.indexOf('--ppi') + 1])
      w.files[`${cwd}/d.png`] = { base64: w.typstPng?.(ppi) ?? png(600, 300) }
      return ran('')
    }
    if (tool === "pdfinfo") {
      if (init.argv.at(-1)?.includes('empty')) return ran('', 99, 'Syntax Error: Invalid page count 0\nCommand Line Error: Wrong page range given')
      const at = init.argv.indexOf("-f")
      if (at < 0) return ran("Pages:          12\nEncrypted:      no\nPage size:      612 x 792 pts (letter)\n")
      const page = Number(init.argv[at + 1])
      const [pw, ph] = w.pageSizes[page] ?? [612, 792]
      return ran(`Pages:          12\nPage    ${page} size:  ${pw} x ${ph} pts\nPage    ${page} rot:   0\n`)
    }
    if (tool === 'pdftoppm') {
      w.files[`${init.argv.at(-1)}.png`] = { base64: png(800, 1035) }
      return ran('')
    }
    if (tool === 'chmod' && w.chmodFails) return ran('', 1)
    return ran('')
  })
  on('session.messages', ($, e) => ({ value: ((e as { after?: string }).after ? w.after : w.rows) as never }))
  on('turn.start', ($, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  on('tool.call', async ($, e) => {
    if (e.tool === 'ExitPlanMode') return (await (w.exitPlan ?? Promise.resolve({ result: { plan: null, isAgent: false, filePath: PLAN_PATH }, text: /^approved$/ }))) as never
    return { result: 'ok', text: 'ok' }
  })
  return { w, clock }
}

const start = async ($: Engine, clock: ReturnType<typeof mock.clock>) => {
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await clock.settle()
}

const PLAN_NOTE = { type: 'plan_mode', text: 'Plan mode is on.', origin: { kind: 'engine' }, detail: { reminder: 'full', planFilePath: PLAN_PATH, hasPlan: true } } as never
const COMMAND = { origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 160 } } as const

// Waits until what is asked is so, thirty rounds at most. Never a count of rounds: beside the other
// areas each event passes through more hooks, and work that took three rounds alone takes more.
async function until(clock: ReturnType<typeof mock.clock>, isSo: () => Promise<boolean> | boolean) {
  for (let i = 0; i < 30 && !(await isSo()); i++) {
    await clock.advance(100)
    await clock.settle()
  }
}

// Mounts the tab and lets the pictures it asked for be made: until none is still being made.
async function mount($: Engine, clock: ReturnType<typeof mock.clock>, surface: (typeof SURFACES)[number], size = { columns: 60, rows: 40 }) {
  const ui = await $.ui.mount({ ...tab('cockpit-view', size), surface })
  let rounds = 0
  await until(clock, async () => ++rounds > 4 && !(await ui.findAll({ type: 'Text' })).some(t => /(typesetting|drawing|loading)…$/.test(t.text ?? '')))
  return ui
}

type Drawn = { findAll: (q: { type: "Text" }) => Promise<{ text?: string }[]> }
const texts = async (ui: Drawn) => (await ui.findAll({ type: 'Text' })).map(t => t.text)

for (const surface of SURFACES) {
  test(`${surface}: in plan mode the tab opens once, beside the chat and without the keyboard`, { timeoutMs: 20_000 }, async ($, on) => {
    const { w, clock } = engine(on, { files: { [PLAN_PATH]: { text: PLAN } } })
    await start($, clock)
    await $.prompt.attachment(PLAN_NOTE)
    await clock.settle()
    expect(w.opens).toEqual([{ id: 'cockpit', focus: undefined }])
    // The reminder comes again with each request: the tab doesn't come forward again.
    w.shown = false
    await $.prompt.attachment(PLAN_NOTE)
    await clock.settle()
    expect(w.opens.length).toBe(1)

    const ui = await mount($, clock, surface)
    expect(await ui.find({ type: 'Text', text: 'Ship the View tab' })).toMatchObject({ props: { bold: true } })
    expect(await ui.find({ type: 'Text', text: /^being written$/ })).toMatchObject({ props: { color: 'claude' } })
    expect((await ui.find({ type: 'Markdown' }))?.props.text).toContain('## Build')
    // The plan's formula, typeset.
    expect((await ui.find({ type: 'Image' }))?.props).toMatchObject({ alt: 'E = mc^2' })
    await ui.unmount()
  })

  test(`${surface}: the plan's state is only what an event said`, { timeoutMs: 20_000 }, async ($, on) => {
    let allow: (v: { result: unknown; text: string } | { deny: string }) => void = () => undefined
    const { w, clock } = engine(on, { files: { [PLAN_PATH]: { text: PLAN } } })
    w.exitPlan = new Promise(r => (allow = r))
    await start($, clock)
    await $.prompt.attachment(PLAN_NOTE)
    await clock.settle()
    const ui = await mount($, clock, surface)

    // Claude asks: the person's yes is awaited while the dialog is up.
    const asking = $.tool.call({ tool: 'ExitPlanMode' } as never)
    await clock.settle()
    expect(await ui.find({ type: 'Text', text: /^waiting for your yes$/ })).toMatchObject({ props: { color: 'warning' } })
    allow({ deny: 'The user does not want to proceed' })
    await asking
    await clock.settle()
    expect(await ui.find({ type: 'Text', text: /^not approved: still planning$/ })).toBeDefined()

    // Claude writes again, and asks again: this time a yes.
    w.files[PLAN_PATH] = { text: '# Ship the View tab, second try\n', mtimeMs: 2000 }
    await $.tool.call({ tool: 'Write', file_path: PLAN_PATH, content: 'x' } as never)
    await clock.settle()
    expect(await ui.find({ type: 'Text', text: 'Ship the View tab, second try' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^being written$/ })).toBeDefined()
    w.exitPlan = Promise.resolve({ result: { plan: null, isAgent: false, filePath: PLAN_PATH }, text: 'ok' })
    await $.tool.call({ tool: 'ExitPlanMode' } as never)
    await clock.settle()
    expect(await ui.find({ type: 'Text', text: /^approved$/ })).toMatchObject({ props: { color: 'success' } })
    await ui.unmount()
  })

  test(`${surface}: plan mode left without a yes sets the plan aside; a write elsewhere changes nothing`, { timeoutMs: 20_000 }, async ($, on) => {
    const { w, clock } = engine(on, { files: { [PLAN_PATH]: { text: PLAN }, '/work/other.md': { text: '# Other' } } })
    await start($, clock)
    await $.prompt.attachment(PLAN_NOTE)
    await $.tool.call({ tool: 'Write', file_path: '/work/other.md', content: 'x' } as never)
    await $.prompt.attachment({ type: 'plan_mode_exit', text: 'Exited plan mode.', origin: { kind: 'engine' }, detail: { planFilePath: PLAN_PATH, hasPlan: true } } as never)
    await clock.settle()
    const ui = await mount($, clock, surface)
    expect(await ui.find({ type: 'Text', text: /^set aside: plan mode ended$/ })).toMatchObject({ props: { color: 'inactive' } })
    expect(await ui.find({ type: 'Text', text: 'Ship the View tab' })).toBeDefined()
    expect(w.opens.length).toBe(1)
    await ui.unmount()
  })

  test(`${surface}: /view shows the answer the person would call the answer, and steps through the turn's texts`, { timeoutMs: 20_000 }, async ($, on) => {
    const writeUp = `## Findings\n\n${'The cache misses come from the key. '.repeat(20)}`
    const { w, clock } = engine(on, {
      rows: [{ role: 'user', text: 'why?', toolUses: [], uuid: 'u1' }],
      after: [
        { role: 'user', text: 'why?', toolUses: [] },
        { role: 'assistant', text: 'Let me look.', toolUses: [] },
        { role: 'assistant', text: writeUp, toolUses: [] },
        { role: 'assistant', text: 'Saved it to notes.md.', toolUses: [] },
      ],
    })
    await start($, clock)
    await $.turn.start({ text: 'why?', turnId: 't1' } as never)
    await clock.advance(65_000)
    await $.turn.complete({ turnId: 't1', reason: 'answer', answer: 'Saved it to notes.md.', durationMs: 65_000, isAborted: false } as never)
    await clock.settle()
    const said = await $.command.run({ command: 'cockpit-view', args: '', ...COMMAND })
    expect(said.text).toMatch(/^View tab: the answer from \d\d:\d\d$/)
    expect(w.opens.length).toBe(1)

    const ui = await mount($, clock, surface)
    expect((await ui.find({ type: 'Markdown' }))?.props.text).toContain('## Findings')
    expect((await texts(ui)).some(t => /the longest, text 2 of 3 · \d\d:\d\d · took 1:05/.test(t ?? ''))).toBe(true)
    await ui.press({ key: 'next-text' })
    expect((await ui.find({ type: 'Markdown' }))?.props.text).toBe('Saved it to notes.md.')
    await ui.press({ key: 'prev-text' })
    await ui.press({ key: 'prev-text' })
    expect((await ui.find({ type: 'Markdown' }))?.props.text).toBe('Let me look.')
    await ui.unmount()

    // /view again, with the answer shown: the sidebar closes.
    expect((await $.command.run({ command: 'cockpit-view', args: '', ...COMMAND })).text).toBe('sidebar hidden; /cockpit shows it again')
    expect(w.closes).toEqual(['cockpit'])
  })

  test(`${surface}: with nothing to show, the tab says so; after a reload the transcript stands in`, { timeoutMs: 20_000 }, async ($, on) => {
    const { w, clock } = engine(on)
    await start($, clock)
    let ui = await mount($, clock, surface)
    expect(await ui.find({ type: 'Text', text: 'Nothing to view yet.' })).toBeDefined()
    expect(await ui.find({ type: 'Button' })).toBeUndefined()
    await ui.unmount()
    w.rows = [
      { role: 'user', text: 'hi', toolUses: [] },
      { role: 'assistant', text: 'Hello there.', toolUses: [] },
    ]
    await $.command.run({ command: 'cockpit-view', args: '', ...COMMAND })
    ui = await mount($, clock, surface)
    expect((await ui.find({ type: 'Markdown' }))?.props.text).toBe('Hello there.')
    expect((await texts(ui)).some(t => /read back from the transcript/.test(t ?? ''))).toBe(true)
    await ui.unmount()
  })

  test(`${surface}: /view <pdf> shows it page by page`, { timeoutMs: 20_000 }, async ($, on) => {
    const { w, clock } = engine(on, { files: { '/work/docs/-my report.pdf': { base64: btoa('%PDF-1.7\n') } } })
    await start($, clock)
    expect((await $.command.run({ command: 'cockpit-view', args: 'docs/-my report.pdf', ...COMMAND })).text).toBe('View tab: -my report.pdf, page 1 of 12')
    const ui = await mount($, clock, surface)
    expect((await texts(ui)).some(t => (t ?? '').startsWith('PDF · page 1 of 12'))).toBe(true)
    expect((await ui.find({ type: 'Image' }))?.props.alt).toBe('page 1 of the PDF')
    await ui.press({ key: 'next-page' })
    await until(clock, async () => (await ui.find({ type: 'Image' }))?.props.alt === 'page 2 of the PDF')
    expect((await texts(ui)).some(t => (t ?? '').startsWith('PDF · page 2 of 12'))).toBe(true)
    expect((await ui.find({ type: 'Image' }))?.props.alt).toBe('page 2 of the PDF')
    // The path from outside goes after `--`, so a name that starts with `-` stays a name.
    const ppm = w.runs.filter(r => r.argv[0] === 'pdftoppm').at(-1)?.argv ?? []
    expect(ppm.slice(0, 5)).toEqual(['pdftoppm', '-f', '2', '-l', '2'])
    expect(ppm.slice(-3, -1)).toEqual(['--', '/work/docs/-my report.pdf'])
    expect(w.runs.find(r => r.argv[0] === 'pdfinfo' && r.argv[1] === '--')?.argv).toEqual(['pdfinfo', '--', '/work/docs/-my report.pdf'])
    await ui.unmount()
  })

  test(`${surface}: /view says why a path can't be shown, and keys stay closed`, { timeoutMs: 20_000 }, async ($, on) => {
    const { w, clock } = engine(on, { files: { '/work/.env': { text: 'SECRET=1' }, '/work/notes.txt': { text: 'hello' }, '/work/fake.png': { text: '%PDF-1.4 really a pdf' } } })
    await start($, clock)
    const answer = async (args: string) => (await $.command.run({ command: 'cockpit-view', args, ...COMMAND })).text
    expect(await answer('.env')).toBe('not shown: it looks like an .env file')
    expect(await answer('missing.pdf')).toBe('no file at /work/missing.pdf')
    expect(await answer('notes.txt')).toBe('notes.txt is a text file: /view shows pictures (PNG, JPEG, GIF, WebP, SVG), PDFs and Markdown files')
    expect(await answer('~bob/x.png')).toBe("another user's ~ isn't read: give the path in full")
    // A `.png` that holds a PDF is a PDF.
    expect(await answer('fake.png')).toBe('View tab: fake.png, page 1 of 12')
    // The .env file was never read.
    expect(w.runs.some(r => r.argv.includes('/work/.env'))).toBe(false)
  })

  test(`${surface}: a picture file is drawn whole, fitted, and a Markdown file with its pictures`, { timeoutMs: 20_000 }, async ($, on) => {
    const { clock } = engine(on, {
      files: {
        '/home/me/shots/プロット.png': { base64: png(1600, 900) },
        '/home/me/shots/tall.png': { base64: png(900, 1600) },
        '/work/notes.md': { text: '# Notes\n\nA key: ' + 'ghp' + '_' + 'x'.repeat(36) + '\n\n```mermaid\ngraph LR\n  A --> B\n```\n' },
      },
    })
    await start($, clock)
    await $.command.run({ command: 'cockpit-view', args: '"~/shots/プロット.png"', ...COMMAND })
    let ui = await mount($, clock, surface)
    expect((await ui.find({ type: 'Image' }))?.props).toMatchObject({ alt: "プロット.png", columns: 57 })
    // Wide already: fitting the width would change nothing, so the key isn't there.
    expect(await ui.find({ type: 'Button', key: 'fit' })).toBeUndefined()
    await ui.unmount()

    await $.command.run({ command: 'cockpit-view', args: '~/shots/tall.png', ...COMMAND })
    ui = await mount($, clock, surface)
    const fitted = (await ui.find({ type: 'Image' }))?.props as { columns: number; rows: number }
    expect(fitted.columns).toBeLessThan(56)
    await ui.press({ key: 'fit' })
    expect(await ui.find({ type: 'Button', text: /fit the view/ })).toBeDefined()
    // Its own size, as wide as the pane allows: 50 rows of 56 columns.
    expect((await ui.find({ type: 'Image' }))?.props).toMatchObject({ columns: 56, rows: 50 })
    await ui.unmount()

    await $.command.run({ command: 'cockpit-view', args: 'notes.md', ...COMMAND })
    ui = await mount($, clock, surface)
    const md = (await ui.find({ type: 'Markdown' }))?.props.text ?? ''
    // A credential in a file never reaches the screen.
    expect(md).toContain('A key: …')
    expect(md).not.toContain('ghp_')
    expect((await ui.find({ type: 'Image' }))?.props.alt).toBe('diagram of 2 nodes and 1 link: A, B')
    await ui.unmount()
  })

  test(`${surface}: formulas run latex in a box; a press shows the source, and back`, { timeoutMs: 20_000 }, async ($, on) => {
    const { w, clock } = engine(on, { files: { [PLAN_PATH]: { text: '# P\n\n$$a^2 + b^2 = c^2$$\n\n$$\\input{/etc/passwd}$$\n' } } })
    await start($, clock)
    await $.prompt.attachment(PLAN_NOTE)
    const ui = await mount($, clock, surface)
    const latex = w.runs.find(r => r.argv[0] === 'latex' && r.argv[1] !== '--version')
    expect(latex?.argv).toEqual(['latex', '-no-shell-escape', '-halt-on-error', '-interaction=nonstopmode', 'f.tex'])
    expect(latex?.env).toEqual({ openin_any: 'p', openout_any: 'p', shell_escape: 'f', MKTEXTFM: '0', MKTEXMF: '0', MKTEXPK: '0', MKTEXTEX: '0' })
    // An empty standard input, closed: latex can wait on nothing.
    expect(latex?.stdin).toBe('')
    expect(latex?.cwd).toMatch(/^\/state\/cockpit\/view\/work\/[0-9a-f-]+$/)
    expect(w.runs.find(r => r.argv[0] === 'dvipng' && r.argv[1] !== '--version')?.argv).toContain('--nogs')
    expect(w.runs.find(r => r.argv[0] === 'mkdir')?.argv).toEqual(['mkdir', '-p', '-m', '700', '--', '/state/cockpit/view', '/state/cockpit/view/pictures', '/state/cockpit/view/work'])
    // The refused formula never reached latex: the one document holds one formula.
    expect(w.documents.length).toBe(1)
    expect(w.documents[0]).toContain('a^2 + b^2 = c^2')
    expect(w.documents[0]).not.toContain('input')
    expect(await ui.find({ type: 'Text', text: /not typeset: \\input is not allowed/ })).toBeDefined()
    expect((await ui.find({ type: 'Code', text: /input/ }))?.props.source).toBe('\\input{/etc/passwd}')
    // The work folder is gone once the run is over; the picture is kept.
    expect(Object.keys(w.files).filter(p => p.includes('/work/'))).toEqual([])
    expect(Object.keys(w.files).filter(p => p.includes('/pictures/')).length).toBe(1)

    const card = await ui.find({ type: 'Button', text: /a\^2/ })
    expect(card).toBeDefined()
    await ui.press({ key: card!.key! })
    expect((await ui.find({ type: 'Code', text: /a\^2/ }))?.props).toMatchObject({ source: 'a^2 + b^2 = c^2', language: 'latex' })
    await ui.press({ key: 'back-1' })
    expect(await ui.find({ type: 'Image' })).toBeDefined()
    // `s` shows every source at once.
    await ui.press({ key: 'sources' })
    expect(await ui.find({ type: 'Image' })).toBeUndefined()
    await ui.unmount()
  })

  test(`${surface}: a missing tool is named beside the source; latex's own error is shown`, { timeoutMs: 20_000 }, async ($, on) => {
    const { w, clock } = engine(on, { files: { [PLAN_PATH]: { text: '# P\n\n$$x^2$$\n' } }, missing: new Set(['latex']) })
    await start($, clock)
    await $.prompt.attachment(PLAN_NOTE)
    let ui = await mount($, clock, surface)
    expect(await ui.find({ type: 'Text', text: "◆ latex isn't installed: install latex (TeX Live or MacTeX) to see it drawn" })).toMatchObject({ props: { color: 'warning' } })
    expect((await ui.find({ type: 'Code' }))?.props.source).toBe('x^2')
    await ui.unmount()

    w.missing.clear()
    w.latexError = 'Undefined control sequence'
    // A missing tool is looked for again after 30 seconds.
    await clock.advance(31_000)
    w.files[PLAN_PATH] = { text: '# P\n\n$$y^2$$\n', mtimeMs: 3000 }
    await $.tool.call({ tool: 'Edit', file_path: PLAN_PATH, old_string: 'x', new_string: 'y' } as never)
    ui = await mount($, clock, surface)
    expect(await ui.find({ type: 'Text', text: '✕ latex: Undefined control sequence' })).toMatchObject({ props: { color: 'error' } })
    await ui.unmount()
  })
}

test('with pictures off, nothing is typeset and the tab says so', { options: { viewPictures: false } }, async ($, on) => {
  const { w, clock } = engine(on, { files: { [PLAN_PATH]: { text: PLAN } } })
  await start($, clock)
  await $.prompt.attachment(PLAN_NOTE)
  const ui = await mount($, clock, 'terminal')
  expect(w.runs.some(r => r.argv[0] === 'latex')).toBe(false)
  expect(await ui.find({ type: 'Text', text: 'pictures are off in /config: their sources are shown' })).toBeDefined()
  expect((await ui.find({ type: 'Code' }))?.props.source).toBe('E = mc^2')
  await ui.unmount()
})

test('pictures for a dark theme are light ink with nothing behind', { options: { viewInk: 'dark' } }, async ($, on) => {
  const { w, clock } = engine(on, { files: { [PLAN_PATH]: { text: PLAN } } })
  await start($, clock)
  await $.prompt.attachment(PLAN_NOTE)
  const ui = await mount($, clock, 'terminal')
  const tex = w.runs.find(r => r.argv[0] === 'latex' && r.argv[1] !== '--version')
  expect(tex).toBeDefined()
  expect(Object.keys(w.files).some(p => p.includes('-dark-'))).toBe(true)
  await ui.unmount()
})

test('with the plan setting off the tab never opens by itself', { options: { viewPlanOpens: false } }, async ($, on) => {
  const { w, clock } = engine(on, { files: { [PLAN_PATH]: { text: PLAN } } })
  await start($, clock)
  await $.prompt.attachment(PLAN_NOTE)
  await clock.settle()
  expect(w.opens).toEqual([])
})

test('more formulas than one view typesets stay as source, counted', async ($, on) => {
  const many = Array.from({ length: 62 }, (_, i) => `$$x_{${i}}$$`).join('\n\n')
  const { clock } = engine(on, { files: { [PLAN_PATH]: { text: `# Many\n\n${many}` } } })
  await start($, clock)
  await $.prompt.attachment(PLAN_NOTE)
  const ui = await mount($, clock, 'terminal', { columns: 60, rows: 30 })
  expect(await ui.find({ type: 'Text', text: '2 more formulas shown as source: one view draws 60' })).toBeDefined()
  await ui.unmount()
})

test('a narrow tab keeps the state whole and cuts the details', async ($, on) => {
  const { clock } = engine(on, { files: { [PLAN_PATH]: { text: `# ${'A very long plan title '.repeat(4)}\n` } } })
  await start($, clock)
  await $.prompt.attachment(PLAN_NOTE)
  const ui = await mount($, clock, 'terminal', { columns: 28, rows: 20 })
  expect(await ui.find({ type: 'Text', text: /^A very long plan title/ })).toMatchObject({ props: { wrap: 'truncate-end' } })
  expect(await ui.find({ type: "Button", text: "re-read" })).toBeDefined()
  await ui.unmount()
})

test('a tab whose setting is off registers and draws nothing', { options: { viewTab: false } }, async ($, on) => {
  const { w, clock } = engine(on, { files: { [PLAN_PATH]: { text: PLAN } } })
  await start($, clock)
  await $.prompt.attachment(PLAN_NOTE)
  expect(w.registered.includes('view')).toBe(false)
  expect(w.opens).toEqual([])
  const ui = await $.ui.mount({ ...tab('cockpit-view'), surface: 'terminal' })
  expect((await ui.findAll({ type: 'Text' })).map(t => t.text)).toEqual(['engine'])
  await ui.unmount()
})

test('a kept picture cut short is never drawn: it is made again, and the tab still draws', async ($, on) => {
  // The picture the plan's formula is kept under, left cut short by another session or a full disk.
  const part = splitDocument(PLAN).parts.find((p): p is PicturePart => p.kind === 'picture')!
  const key = pictureKey(part, { cols: 57, rows: 30, aspect: 2, cellHeight: 32, ink: 'any', base: '/', home: '/home/me', root: '/work' })
  const kept = `/state/cockpit/view/pictures/${key}.png`
  const { w, clock } = engine(on, { files: { [PLAN_PATH]: { text: PLAN }, [kept]: { base64: png(240, 64, false) } } })
  await start($, clock)
  await $.prompt.attachment(PLAN_NOTE)
  const ui = await mount($, clock, 'terminal')
  expect(w.documents.length).toBe(1)
  expect(isWholePng(w.files[kept]?.base64 ?? '')).toBe(true)
  expect((await ui.find({ type: 'Image' }))?.props.alt).toBe('E = mc^2')
  await ui.unmount()
})

test('a link with an innocent name that leads to a key stays closed', async ($, on) => {
  const { w, clock } = engine(on, { files: { "/work/plot.png": { base64: png(10, 10) } }, links: { "/work/plot.png": "/home/me/.ssh/id_ed25519" } })
  await start($, clock)
  expect((await $.command.run({ command: 'cockpit-view', args: 'plot.png', ...COMMAND })).text).toBe('not shown: it is in a folder that keeps credentials')
  expect(w.opens).toEqual([])
})

test('a PDF page of any shape is made at a bounded size, both sides', async ($, on) => {
  // Page 1 is a letter page; page 2 is a hundred times as high as it is wide.
  const { w, clock } = engine(on, { files: { "/work/tall.pdf": { base64: btoa("%PDF-1.7\n") } }, pageSizes: { 2: [612, 61200] } })
  await start($, clock)
  await $.command.run({ command: 'cockpit-view', args: 'tall.pdf', ...COMMAND })
  const ui = await mount($, clock, 'terminal')
  await ui.press({ key: 'next-page' })
  await until(clock, () => w.runs.some(r => r.argv[0] === 'pdftoppm' && r.argv[2] === '2'))
  const ppm = w.runs.filter(r => r.argv[0] === 'pdftoppm' && r.argv[1] !== '-v').at(-1)?.argv ?? []
  const x = Number(ppm[ppm.indexOf('-scale-to-x') + 1])
  const y = Number(ppm[ppm.indexOf('-scale-to-y') + 1])
  expect(x).toBeGreaterThan(0)
  expect(y).toBeGreaterThan(0)
  expect(Math.max(x, y)).toBeLessThanOrEqual(3000)
  await ui.unmount()
})

test('a picture that unpacks to too many pixels is refused before any tool reads it', async ($, on) => {
  const { w, clock } = engine(on, { files: { '/work/bomb.png': { base64: png(100_000, 100_000) } } })
  await start($, clock)
  await $.command.run({ command: 'cockpit-view', args: 'bomb.png', ...COMMAND })
  const ui = await mount($, clock, 'terminal')
  expect(w.runs.some(r => r.argv[0] === 'typst' && r.argv[1] === 'compile')).toBe(false)
  expect(await ui.find({ type: 'Text', text: /too large to draw: 100000×100000 pixels/ })).toBeDefined()
  await ui.unmount()
})

// ── found by review at a51cca4: each of these failed before its fix ──

// A whole PNG of `bytes` bytes: what a photo or a scanned page comes to once it is a PNG.
function bigPng(w: number, h: number, bytes: number): string {
  const small = atob(png(w, h))
  return btoa(small.slice(0, 33) + '\u0007'.repeat(Math.max(0, bytes - small.length)) + small.slice(33))
}

const turnOf = async ($: Engine, clock: ReturnType<typeof mock.clock>, id: string, end: { reason: string; answer: string; durationMs?: number }, agentId?: string) => {
  await $.turn.start({ text: 'go', turnId: id, ...(agentId ? { agentId } : {}) } as never)
  await $.turn.complete({ turnId: id, durationMs: 1000, isAborted: end.reason === 'aborted', ...end, ...(agentId ? { agentId } : {}) } as never)
  await clock.settle()
}

test('a photo whose PNG passes what one drawing holds is made again smaller, and drawn', async ($, on) => {
  // A JPEG's frame header: 3000 by 2000 pixels.
  const jpeg = btoa(String.fromCharCode(0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 17, 8, 0x07, 0xd0, 0x0b, 0xb8, 3, 0, 0, 0, 0, 0, 0, 0))
  const { w, clock } = engine(on, { files: { '/work/photo.jpg': { base64: jpeg } } })
  // At its own size typst makes 2.4 MB; at fewer pixels per inch, a picture that fits.
  w.typstPng = ppi => (ppi >= 72 ? bigPng(1600, 1067, 2_400_000) : png(1000, 667))
  await start($, clock)
  await $.command.run({ command: 'cockpit-view', args: 'photo.jpg', ...COMMAND })
  const ui = await mount($, clock, 'terminal')
  expect(await ui.find({ type: 'Image' })).toBeDefined()
  expect(w.typsts.length).toBe(2)
  expect(Number(w.typsts[1]![w.typsts[1]!.indexOf('--ppi') + 1])).toBeLessThan(72)
  expect(await ui.find({ type: 'Text', text: /scrolls into view/ })).toBeUndefined()
  await ui.unmount()
})

test('pictures in view past what one drawing holds say why, instead of waiting to be scrolled to', async ($, on) => {
  const big = bigPng(400, 300, 1_000_000)
  const { clock } = engine(on, { files: { [PLAN_PATH]: { text: '# Shots\n\n![a](a.png)\n\n![b](b.png)\n' }, '/work/a.png': { base64: big }, '/work/b.png': { base64: big } } })
  await start($, clock)
  await $.prompt.attachment(PLAN_NOTE)
  const ui = await mount($, clock, 'terminal', { columns: 60, rows: 80 })
  expect((await ui.findAll({ type: 'Image' })).length).toBe(1)
  expect(await ui.find({ type: 'Text', text: 'not drawn: the pictures in view fill what one drawing holds' })).toBeDefined()
  await ui.unmount()
})

test('a picture made again on disk is a new picture: re-read shows it, never the old one', async ($, on) => {
  const { w, clock } = engine(on, { files: { '/work/plot.png': { base64: png(400, 400), mtimeMs: 1000 } } })
  await start($, clock)
  await $.command.run({ command: 'cockpit-view', args: 'plot.png', ...COMMAND })
  let ui = await mount($, clock, 'terminal')
  const first = (await ui.find({ type: 'Image' }))?.props as { rows: number; columns: number }
  w.files['/work/plot.png'] = { base64: png(1600, 400), mtimeMs: 9000 }
  await ui.press({ key: 'reread' })
  await until(clock, async () => (((await ui.find({ type: 'Image' }))?.props as { rows?: number } | undefined)?.rows ?? first.rows) < first.rows)
  await ui.unmount()
  ui = await mount($, clock, 'terminal')
  const second = (await ui.find({ type: 'Image' }))?.props as { rows: number; columns: number; source: { png: string } }
  expect(second.rows).toBeLessThan(first.rows)
  // What is drawn is the copy that was checked, in the mod's own folder.
  expect(Object.keys(w.files).some(p => p.startsWith('/state/cockpit/view/pictures/i-'))).toBe(true)
  await ui.unmount()
})

test('a file swapped for a picture bomb after it was drawn is checked again, and refused', async ($, on) => {
  const { w, clock } = engine(on, { files: { '/work/p.png': { base64: png(15, 2), mtimeMs: 1000 } } })
  await start($, clock)
  await $.command.run({ command: 'cockpit-view', args: 'p.png', ...COMMAND })
  let ui = await mount($, clock, 'terminal')
  expect(await ui.find({ type: 'Image' })).toBeDefined()
  await ui.unmount()
  w.files['/work/p.png'] = { base64: png(30_000, 30_000), mtimeMs: 2000 }
  await clock.advance(6000)
  ui = await mount($, clock, 'terminal')
  await clock.settle()
  await ui.unmount()
  ui = await mount($, clock, 'terminal')
  expect(await ui.find({ type: 'Image' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /too large to draw: 30000×30000/ })).toBeDefined()
  // Its header says so: ✕, not ✓.
  expect(await ui.find({ type: 'Text', text: '✕' })).toMatchObject({ props: { color: 'error' } })
  await ui.unmount()
})

test('a second round of plan mode opens the tab again, though the first already did', async ($, on) => {
  const { w, clock } = engine(on, { files: { [PLAN_PATH]: { text: PLAN } } })
  await start($, clock)
  await $.prompt.attachment(PLAN_NOTE)
  await clock.settle()
  expect(w.opens.length).toBe(1)
  // The reminder comes again in the same round: nothing more.
  w.shown = false
  await $.prompt.attachment(PLAN_NOTE)
  await clock.settle()
  expect(w.opens.length).toBe(1)
  await $.tool.call({ tool: 'ExitPlanMode' } as never)
  await $.prompt.attachment({ type: 'plan_mode_exit', text: 'Exited plan mode.', origin: { kind: 'engine' }, detail: { planFilePath: PLAN_PATH, hasPlan: true } } as never)
  await clock.settle()
  // Approved and left: a write now opens nothing.
  w.files[PLAN_PATH] = { text: '# Edited after\n', mtimeMs: 4000 }
  await $.tool.call({ tool: 'Write', file_path: PLAN_PATH, content: 'x' } as never)
  await clock.settle()
  expect(w.opens.length).toBe(1)
  // The same file, a new round: the tab comes out again.
  w.files[PLAN_PATH] = { text: '# A different plan\n', mtimeMs: 5000 }
  await $.prompt.attachment({ type: 'plan_mode_reentry', text: 'Plan mode again.', origin: { kind: 'engine' }, detail: { planFilePath: PLAN_PATH } } as never)
  await clock.settle()
  expect(w.opens.length).toBe(2)
})

test("the tab closing by the mod's own command is not the person closing it", async ($, on) => {
  // No plan written yet: the person opens the tab with /view, and /view closes it again.
  const { w, clock } = engine(on, { files: {} })
  await start($, clock)
  await $.prompt.attachment({ ...(PLAN_NOTE as object), detail: { planFilePath: PLAN_PATH, hasPlan: false } } as never)
  await $.command.run({ command: 'cockpit-view', args: '', ...COMMAND })
  expect((await $.command.run({ command: 'cockpit-view', args: '', ...COMMAND })).text).toBe('sidebar hidden; /cockpit shows it again')
  // Claude writes the plan: the tab comes out, since nobody closed it on this plan.
  w.files[PLAN_PATH] = { text: PLAN, mtimeMs: 2000 }
  await $.tool.call({ tool: 'Write', file_path: PLAN_PATH, content: 'x' } as never)
  await clock.settle()
  expect(w.opens.length).toBe(2)
})

test("a plan's pictures are found from the session's folder, not from where the engine keeps plans", async ($, on) => {
  const { clock } = engine(on, { files: { [PLAN_PATH]: { text: '# Plan\n\n![loss](out/loss.png)\n' }, '/work/out/loss.png': { base64: png(400, 300) } } })
  await start($, clock)
  await $.prompt.attachment(PLAN_NOTE)
  const ui = await mount($, clock, 'terminal')
  expect((await ui.find({ type: 'Image' }))?.props.alt).toBe('loss')
  await ui.unmount()
})

test('an answer read back from the transcript says no time, since nobody saw it end', async ($, on) => {
  const { w, clock } = engine(on)
  await start($, clock)
  await clock.advance(5 * 3600_000)
  w.rows = [
    { role: 'user', text: 'hi', toolUses: [] },
    { role: 'assistant', text: '## Findings\n\nWritten yesterday.', toolUses: [] },
  ]
  expect((await $.command.run({ command: 'cockpit-view', args: '', ...COMMAND })).text).toBe('View tab: the last answer in the transcript')
  const ui = await mount($, clock, 'terminal')
  const shown = await texts(ui)
  // The state and that the time isn't known fit the narrowest tab; where it was read from is a note, which wraps.
  const at = shown.indexOf('read back')
  expect(shown[at + 1]).toMatch(/^ · time unknown/)
  expect([...`read back${shown[at + 1]}`.slice(0, 24)].join('')).toBe('read back · time unknown')
  expect(shown).toContain('read back from the transcript: other texts of that turn may be missing')
  expect(shown.some(t => /\d\d:\d\d/.test(t ?? ''))).toBe(false)
  expect(await ui.find({ type: 'Text', text: '✓' })).toBeUndefined()
  await ui.unmount()
})

test('a turn that ends with no text replaces nothing: the answer before it stays, and the tab says what happened', async ($, on) => {
  const { w, clock } = engine(on, { rows: [{ role: 'user', text: 'go', toolUses: [], uuid: 'u1' }] })
  await start($, clock)
  w.after = [{ role: 'assistant', text: 'A long and useful answer.', toolUses: [] }]
  await turnOf($, clock, 't1', { reason: 'answer', answer: 'A long and useful answer.' })
  w.after = [{ role: 'user', text: 'and the other one?', toolUses: [] }]
  await turnOf($, clock, 't2', { reason: 'aborted', answer: '' })
  expect((await $.command.run({ command: 'cockpit-view', args: '', ...COMMAND })).text).toMatch(/^View tab: the answer from \d\d:\d\d; the turn after it was interrupted before any text$/)
  const ui = await mount($, clock, 'terminal')
  expect((await ui.find({ type: 'Markdown' }))?.props.text).toBe('A long and useful answer.')
  expect(await ui.find({ type: 'Text', text: /^the turn after it was interrupted before any text at \d\d:\d\d$/ })).toBeDefined()
  await ui.unmount()
})

test("a turn's own words stand in when the transcript gives none, and a credential in them is covered", async ($, on) => {
  const { clock } = engine(on, { rows: [{ role: 'user', text: 'go', toolUses: [], uuid: 'u1' }] })
  await start($, clock)
  await turnOf($, clock, 't1', { reason: 'answer', answer: `Use ${'ghp' + '_' + 'x'.repeat(36)} for it.` })
  await $.command.run({ command: 'cockpit-view', args: '', ...COMMAND })
  const ui = await mount($, clock, 'terminal')
  expect((await ui.find({ type: 'Markdown' }))?.props.text).toBe('Use … for it.')
  // Covered as it is kept, not only as it is split: the header's title is cut from the kept text.
  expect((await texts(ui)).some(t => /ghp_/.test(t ?? ''))).toBe(false)
  expect(await ui.find({ type: 'Text', text: 'Use … for it.' })).toBeDefined()
  await ui.unmount()
})

test("a subagent writing the plan's file doesn't say the main conversation went back to writing", async ($, on) => {
  const { w, clock } = engine(on, { files: { [PLAN_PATH]: { text: PLAN } } })
  await start($, clock)
  await $.prompt.attachment(PLAN_NOTE)
  await clock.settle()
  w.exitPlan = Promise.resolve({ deny: 'The user does not want to proceed' })
  await $.tool.call({ tool: 'ExitPlanMode' } as never)
  await clock.settle()
  await $.tool.call({ tool: 'Write', file_path: PLAN_PATH, content: 'x', agentId: 'a1' } as never)
  let ui = await mount($, clock, 'terminal')
  expect(await ui.find({ type: 'Text', text: /^not approved: still planning$/ })).toBeDefined()
  await ui.unmount()
  // The main conversation's own write does.
  await $.tool.call({ tool: 'Write', file_path: PLAN_PATH, content: 'x' } as never)
  ui = await mount($, clock, 'terminal')
  expect(await ui.find({ type: 'Text', text: /^being written$/ })).toBeDefined()
  await ui.unmount()
})

test("the list of closed files is told the session's folder: a project called secrets is not locked whole", async ($, on) => {
  const { clock } = engine(on, { cwd: '/home/me/secrets', files: { '/home/me/secrets/report.pdf': { base64: btoa('%PDF-1.7\n') }, '/home/me/secrets/secrets/report.pdf': { base64: btoa('%PDF-1.7\n') } } })
  await start($, clock)
  expect((await $.command.run({ command: 'cockpit-view', args: 'report.pdf', ...COMMAND })).text).toBe('View tab: report.pdf, page 1 of 12')
  // A folder of that name inside the project is one that keeps credentials.
  expect((await $.command.run({ command: 'cockpit-view', args: 'secrets/report.pdf', ...COMMAND })).text).toBe('not shown: it is in a folder that keeps credentials')
})

test("a subagent's plan notes, tool calls and turns change nothing of the main conversation's", async ($, on) => {
  const { w, clock } = engine(on, { files: { [PLAN_PATH]: { text: PLAN } }, rows: [{ role: 'user', text: 'go', toolUses: [], uuid: 'u1' }] })
  await start($, clock)
  await $.prompt.attachment({ ...(PLAN_NOTE as object), agentId: 'a1' } as never)
  await clock.settle()
  expect(w.opens).toEqual([])
  await $.prompt.attachment(PLAN_NOTE)
  await clock.settle()
  w.after = [{ role: 'assistant', text: 'The main answer.', toolUses: [] }]
  await turnOf($, clock, 't1', { reason: 'answer', answer: 'The main answer.' })
  // The subagent asks to leave plan mode, writes the plan file, and ends a turn of its own.
  w.exitPlan = Promise.resolve({ result: { plan: null, isAgent: true, filePath: PLAN_PATH }, text: 'ok' })
  await $.tool.call({ tool: 'ExitPlanMode', agentId: 'a1' } as never)
  w.files[PLAN_PATH] = { text: '# Written by a subagent\n', mtimeMs: 7000 }
  await $.tool.call({ tool: 'Write', file_path: PLAN_PATH, content: 'x', agentId: 'a1' } as never)
  w.after = [{ role: 'assistant', text: 'The subagent says.', toolUses: [] }]
  await turnOf($, clock, 't2', { reason: 'answer', answer: 'The subagent says.' }, 'a1')
  const ui = await mount($, clock, 'terminal')
  expect(await ui.find({ type: 'Text', text: /^being written$/ })).toBeDefined()
  await ui.press({ key: 'view-answer' })
  expect((await ui.find({ type: 'Markdown' }))?.props.text).toBe('The main answer.')
  await ui.unmount()
})

test('a yes stays a yes when plan mode ends, and a call that failed is no yes', async ($, on) => {
  const { w, clock } = engine(on, { files: { [PLAN_PATH]: { text: PLAN } } })
  await start($, clock)
  await $.prompt.attachment(PLAN_NOTE)
  w.exitPlan = Promise.resolve({ result: 'failed', text: 'failed', isError: true } as never)
  await $.tool.call({ tool: 'ExitPlanMode' } as never)
  await clock.settle()
  let ui = await mount($, clock, 'terminal')
  expect(await ui.find({ type: 'Text', text: /^not approved: still planning$/ })).toBeDefined()
  await ui.unmount()
  w.exitPlan = Promise.resolve({ result: { plan: null, isAgent: false, filePath: PLAN_PATH }, text: 'ok' })
  await $.tool.call({ tool: 'ExitPlanMode' } as never)
  await $.prompt.attachment({ type: 'plan_mode_exit', text: 'Exited plan mode.', origin: { kind: 'engine' }, detail: { planFilePath: PLAN_PATH, hasPlan: true } } as never)
  await clock.settle()
  ui = await mount($, clock, 'terminal')
  expect(await ui.find({ type: 'Text', text: /^approved$/ })).toBeDefined()
  await ui.unmount()
})

test('a plan coming out never pulls the person off a file they are reading, and a credential in a plan is covered', async ($, on) => {
  const { w, clock } = engine(on, { files: { [PLAN_PATH]: { text: `# Plan\n\nThe key is ${'ghp' + '_' + 'x'.repeat(36)} here.\n` }, '/work/notes.md': { text: '# Notes\n' } } })
  await start($, clock)
  await $.command.run({ command: 'cockpit-view', args: 'notes.md', ...COMMAND })
  await $.prompt.attachment(PLAN_NOTE)
  await clock.settle()
  let ui = await mount($, clock, 'terminal')
  expect(await ui.find({ type: 'Text', text: '● File' })).toBeDefined()
  await ui.press({ key: 'view-plan' })
  await ui.unmount()
  ui = await mount($, clock, 'terminal')
  expect((await ui.find({ type: 'Markdown' }))?.props.text).toContain('The key is … here.')
  expect(w.opens.length).toBe(1)
  await ui.unmount()
})

test('a long file says how much is left out, counted from the whole file', async ($, on) => {
  const big = 'A paragraph of words that goes on.\n\n'.repeat(28_000)
  const { clock } = engine(on, { files: { '/work/big.md': { text: big } } })
  await start($, clock)
  await $.command.run({ command: 'cockpit-view', args: 'big.md', ...COMMAND })
  const ui = await mount($, clock, 'terminal')
  const note = (await texts(ui)).find(t => /more characters not shown/.test(t ?? '')) ?? ''
  const shown = Number(/^([\d,]+)/.exec(note)?.[1]?.replace(/,/g, ''))
  expect(Math.abs(shown - (big.length - 90_000))).toBeLessThan(200)
  await ui.unmount()
})

test('a plan or a Markdown file over 2 MB is not read, and says so', async ($, on) => {
  const { clock } = engine(on, { files: { [PLAN_PATH]: { text: '# x', size: 3 * 1024 * 1024 }, '/work/huge.md': { text: '# x', size: 3 * 1024 * 1024 } } })
  await start($, clock)
  expect((await $.command.run({ command: 'cockpit-view', args: 'huge.md', ...COMMAND })).text).toBe('huge.md is 3.0 MB: Markdown files up to 2 MB are shown')
  await $.prompt.attachment(PLAN_NOTE)
  await clock.settle()
  const ui = await mount($, clock, 'terminal')
  expect(await ui.find({ type: 'Text', text: '✕ the plan file is 3.0 MB: plans up to 2 MB are shown' })).toBeDefined()
  await ui.unmount()
})

test("a plan file that can't be read says so, and a failure after a success shows over what was read", async ($, on) => {
  const { w, clock } = engine(on, { files: { [PLAN_PATH]: { text: PLAN } } })
  await start($, clock)
  await $.prompt.attachment(PLAN_NOTE)
  await clock.settle()
  w.files[PLAN_PATH] = { text: PLAN, mtimeMs: 3000, isUnreadable: true }
  await $.tool.call({ tool: 'Write', file_path: PLAN_PATH, content: 'x' } as never)
  await clock.settle()
  const ui = await mount($, clock, 'terminal')
  expect(await ui.find({ type: 'Text', text: /^couldn't read the plan file: .*EACCES.*; shown as read at \d\d:\d\d$/ })).toBeDefined()
  expect((await ui.find({ type: 'Markdown' }))?.props.text).toContain('## Build')
  await ui.unmount()
})

test("a link judged by where it lands, whatever its case, and one whose landing place can't be known isn't opened", async ($, on) => {
  const keyText = '[default]\naws_secret_access_key = abc'
  const { w, clock } = engine(on, {
    files: { '/work/setup.md': { text: keyText }, '/home/me/.AWS/credentials': { text: keyText }, '/work/notes.md': { text: 'DATABASE_PASSWORD=x' }, '/work/README.md': { text: 'not markdown really' } },
    links: { '/work/setup.md': '/home/me/.AWS/credentials', '/work/README.md': '/work/data.txt' },
    withheld: new Set(['/work/notes.md']),
  })
  w.files['/work/data.txt'] = { text: 'not markdown really' }
  await start($, clock)
  const say = async (args: string) => (await $.command.run({ command: 'cockpit-view', args, ...COMMAND })).text
  expect(await say('setup.md')).toMatch(/^not shown: it /)
  expect(await say('notes.md')).toBe("where notes.md leads can't be known, so it isn't opened")
  // A Markdown name that leads to a file of another name is that file.
  expect(await say('README.md')).toMatch(/^README.md is a text file/)
  expect(w.opens).toEqual([])
})

test("a Markdown file's links to files are text, their words and then their address; an answer's links stay links", async ($, on) => {
  const text = '# Read me\n\nRun [the setup](file:///work/setup.command) first, or see [the site](https://x.io).\n'
  const { clock } = engine(on, { files: { '/work/README.md': { text } }, rows: [{ role: 'user', text: 'go', toolUses: [], uuid: 'u1' }] })
  await start($, clock)
  await turnOf($, clock, 't1', { reason: 'answer', answer: text })
  await $.command.run({ command: 'cockpit-view', args: 'README.md', ...COMMAND })
  let ui = await mount($, clock, 'terminal')
  const md = await ui.find({ type: 'Markdown' })
  // Nothing of the file's can be pressed open: the link is gone from the text, not only answered when clicked.
  expect(md?.props.text).toContain('Run the setup (`f\u2060ile:///work/setup.command`) first')
  expect(md?.props.text).not.toContain('](file:')
  expect(md?.props.text).toContain('[the site](https://x.io)')
  expect(md?.props.onLinkPress).toBeUndefined()
  await ui.unmount()
  // Claude's own words are drawn as the chat draws them.
  await $.command.run({ command: 'cockpit-view', args: '', ...COMMAND })
  ui = await mount($, clock, 'terminal')
  expect((await ui.find({ type: 'Markdown' }))?.props.text).toContain('[the setup](file:///work/setup.command)')
  await ui.unmount()
})

test("a file's header says what became of its picture: ◆ for a missing tool, and no key to fit what isn't drawn", async ($, on) => {
  const jpeg = btoa(String.fromCharCode(0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 17, 8, 0, 100, 0, 100, 3, 0, 0, 0, 0, 0, 0, 0))
  const { clock } = engine(on, { files: { '/work/photo.jpg': { base64: jpeg } }, missing: new Set(['typst']) })
  await start($, clock)
  await $.command.run({ command: 'cockpit-view', args: 'photo.jpg', ...COMMAND })
  const ui = await mount($, clock, 'terminal')
  expect(await ui.find({ type: 'Text', text: '◆' })).toMatchObject({ props: { color: 'warning' } })
  expect(await ui.find({ type: 'Button', key: 'fit' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /typst isn't installed, and a JPEG picture is drawn through it: install typst to see it drawn/ })).toBeDefined()
  await ui.unmount()
})

test('a hostile SVG and a GIF with a giant frame are refused before typst reads them', async ($, on) => {
  let nested = '<rect id="l0" width="1" height="1"/>'
  for (let level = 1; level <= 6; level++) nested += `<g id="l${level}">${`<use href="#l${level - 1}"/>`.repeat(10)}</g>`
  const gif = btoa(String.fromCharCode(...[...'GIF89a'].map(c => c.charCodeAt(0)), 10, 0, 10, 0, 0, 0, 0, 0x2c, 0, 0, 0, 0, 0x60, 0xea, 0x60, 0xea, 0))
  const { w, clock } = engine(on, { files: { '/work/x.svg': { text: `<svg xmlns="http://www.w3.org/2000/svg"><defs>${nested}</defs><use href="#l6"/></svg>` }, '/work/x.gif': { base64: gif } } })
  await start($, clock)
  for (const name of ['x.svg', 'x.gif']) {
    await $.command.run({ command: 'cockpit-view', args: name, ...COMMAND })
    const ui = await mount($, clock, 'terminal')
    expect(await ui.find({ type: 'Text', text: name === 'x.svg' ? /more than 50,000 shapes/ : /first frame \(60000×60000\) is larger than its canvas/ })).toBeDefined()
    await ui.unmount()
  }
  expect(w.typsts).toEqual([])
})

test('a formula that spills onto a second page is typeset alone, and the others keep their own pictures', async ($, on) => {
  const { w, clock } = engine(on, { files: { [PLAN_PATH]: { text: '# P\n\n$$\\text{spill} + a$$\n\n$$a + b = c$$\n' } } })
  await start($, clock)
  await $.prompt.attachment(PLAN_NOTE)
  const ui = await mount($, clock, 'terminal')
  expect(w.documents.length).toBe(3)
  expect(await ui.find({ type: 'Text', text: /latex made 2 pages for 1 formula/ })).toBeDefined()
  expect((await ui.find({ type: 'Image' }))?.props.alt).toBe('a + b = c')
  await ui.unmount()
})

test("the folder for pictures waits for the first picture, and one that can't be closed to others isn't used", async ($, on) => {
  const { w, clock } = engine(on, { files: { [PLAN_PATH]: { text: PLAN } }, chmodFails: true })
  await start($, clock)
  expect(w.runs.some(r => r.argv[0] === 'mkdir' || r.argv[0] === 'chmod')).toBe(false)
  await $.prompt.attachment(PLAN_NOTE)
  const ui = await mount($, clock, 'terminal')
  expect(w.runs.find(r => r.argv[0] === 'chmod')?.argv.slice(0, 3)).toEqual(['chmod', '--', '700'])
  expect(await ui.find({ type: 'Text', text: /the folder for pictures couldn't be closed to others/ })).toBeDefined()
  expect(w.runs.some(r => r.argv[0] === 'latex' && r.argv[1] !== '--version')).toBe(false)
  await ui.unmount()
})

test('/clear ends the plan and the answer; a file shown stays', async ($, on) => {
  const { w, clock } = engine(on, { files: { [PLAN_PATH]: { text: PLAN }, '/work/notes.md': { text: '# Notes\n' } }, rows: [{ role: 'user', text: 'go', toolUses: [], uuid: 'u1' }] })
  await start($, clock)
  await $.prompt.attachment(PLAN_NOTE)
  w.after = [{ role: 'assistant', text: 'An answer.', toolUses: [] }]
  await turnOf($, clock, 't1', { reason: 'answer', answer: 'An answer.' })
  await $.command.run({ command: 'cockpit-view', args: 'notes.md', ...COMMAND })
  await $.session.end({ reason: 'clear', sessionId: 's1', resume: {} } as never)
  await clock.settle()
  const ui = await mount($, clock, 'terminal')
  expect(await ui.find({ type: 'Text', text: '● File' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '○ Plan' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '○ Answer' })).toBeDefined()
  await ui.unmount()
})

test('a tab at rest draws nothing again while Claude works on something else', async ($, on) => {
  const { w, clock } = engine(on, { rows: [{ role: 'user', text: 'go', toolUses: [], uuid: 'u1' }] })
  await start($, clock)
  w.after = [{ role: 'assistant', text: `## Long\n\n${'words '.repeat(2000)}`, toolUses: [] }]
  await turnOf($, clock, 't1', { reason: 'answer', answer: 'x' })
  await $.command.run({ command: 'cockpit-view', args: '', ...COMMAND })
  const ui = await mount($, clock, 'terminal')
  await $.turn.start({ text: 'next', turnId: 't2' } as never)
  await clock.settle()
  const before = w.cwdCalls
  for (let i = 0; i < 10; i++) await clock.advance(160)
  await clock.settle()
  expect(w.cwdCalls - before).toBeLessThan(2)
  await ui.unmount()
})

test('the keys: only those that do something, dim at an end, wrapped with no blank rows between', { timeoutMs: 20_000 }, async ($, on) => {
  const { clock } = engine(on, { files: { '/work/x.pdf': { base64: btoa('%PDF-1.7\n') }, [PLAN_PATH]: { text: '# P\n\n$$\\input{x}$$\n\n```mermaid\ngantt\n  title A\n```\n' } } })
  await start($, clock)
  await $.command.run({ command: 'cockpit-view', args: 'x.pdf', ...COMMAND })
  let ui = await mount($, clock, 'terminal', { columns: 48, rows: 30 })
  expect(await ui.find({ type: 'Button', key: 'prev-page' })).toMatchObject({ props: { dimColor: true } })
  expect(await ui.find({ type: 'Button', key: 'next-page' })).toMatchObject({ props: { dimColor: false } })
  const keys = await ui.find({ type: 'Box', key: 'keys' })
  expect(keys?.props.gap).toBeUndefined()
  // The page fits what is left once the keys' two rows are counted: 30 rows, less 3, 1 and 2.
  expect((await ui.find({ type: 'Image' }))?.props.rows).toBeLessThanOrEqual(24)
  await ui.unmount()
  // Nothing in this plan can be a picture: no key for sources.
  await $.prompt.attachment(PLAN_NOTE)
  ui = await mount($, clock, 'terminal')
  await ui.press({ key: 'view-plan' })
  expect(await ui.find({ type: 'Button', key: 'sources' })).toBeUndefined()
  await ui.unmount()
})

test('a Markdown file with formulas has the key for their sources', async ($, on) => {
  const { clock } = engine(on, { files: { '/work/m.md': { text: '# M\n\n$$x^2$$\n' } } })
  await start($, clock)
  await $.command.run({ command: 'cockpit-view', args: 'm.md', ...COMMAND })
  const ui = await mount($, clock, 'terminal')
  expect(await ui.find({ type: 'Button', key: 'sources' })).toBeDefined()
  await ui.unmount()
})

test("the header's glyph never gives way to a long title, and an empty widget says there is nothing yet", async ($, on) => {
  const { clock } = engine(on, { files: { [PLAN_PATH]: { text: `# ${'A plan with a long title that goes on and on 🚀 計画 '.repeat(3)}\n` } } })
  await start($, clock)
  const widget = tab('cockpit-view', { columns: 40, rows: 10 })
  const small = await $.ui.mount({ ...widget, props: { ...widget.props, placement: 'widget' }, surface: 'desktop' } as never)
  expect(await small.find({ type: 'Text', text: 'nothing to view yet' })).toBeDefined()
  await small.unmount()
  await $.prompt.attachment(PLAN_NOTE)
  const ui = await mount($, clock, 'terminal', { columns: 28, rows: 20 })
  const title = await ui.find({ type: 'Box', key: 'title' })
  const first = title?.children?.[0] as { type?: string; props?: { flexShrink?: number } } | undefined
  expect(first).toMatchObject({ type: 'Box', props: { flexShrink: 0 } })
  await ui.unmount()
})

test('a PDF with no pages says so, in words', async ($, on) => {
  const { clock } = engine(on, { files: { '/work/empty.pdf': { base64: btoa('%PDF-1.7\n') } } })
  await start($, clock)
  expect((await $.command.run({ command: 'cockpit-view', args: 'empty.pdf', ...COMMAND })).text).toBe('View tab: empty.pdf, it has no pages')
  const ui = await mount($, clock, 'terminal')
  expect(await ui.find({ type: 'Text', text: '✕ it has no pages' })).toBeDefined()
  await ui.unmount()
})

// ── found when the fixes were checked a second time: each failed before its fix, or no test held its rule ──

test('an answer read back from the transcript is covered as it is kept: its title shows no credential', async ($, on) => {
  const { w, clock } = engine(on)
  await start($, clock)
  w.rows = [
    { role: 'user', text: 'hi', toolUses: [] },
    { role: 'assistant', text: `Use ${'ghp' + '_' + 'x'.repeat(36)} for it.\n\nThen go on.`, toolUses: [] },
  ]
  await $.command.run({ command: 'cockpit-view', args: '', ...COMMAND })
  const ui = await mount($, clock, 'terminal')
  // The header's title is cut from the kept text, which no splitting covers.
  expect(await ui.find({ type: 'Text', text: 'Use … for it.' })).toBeDefined()
  expect((await texts(ui)).some(t => /ghp_/.test(t ?? ''))).toBe(false)
  expect((await ui.find({ type: 'Markdown' }))?.props.text).toBe('Use … for it.\n\nThen go on.')
  await ui.unmount()
})

test('the header of a read-back answer keeps its state and "time unknown" whole at 28 columns', async ($, on) => {
  const { w, clock } = engine(on)
  await start($, clock)
  w.rows = [
    { role: 'user', text: 'hi', toolUses: [] },
    { role: 'assistant', text: 'One.', toolUses: [] },
    { role: 'assistant', text: 'Two, the longer of them.', toolUses: [] },
  ]
  await $.command.run({ command: 'cockpit-view', args: '', ...COMMAND })
  const ui = await mount($, clock, 'terminal', { columns: 28, rows: 30 })
  const shown = await texts(ui)
  const at = shown.indexOf('read back')
  expect(at).toBeGreaterThanOrEqual(0)
  // The line is cut at its end, so what must stay comes first, and fits.
  const line = `read back${shown[at + 1]}`
  expect(line.startsWith('read back · time unknown')).toBe(true)
  expect('read back · time unknown'.length).toBeLessThanOrEqual(28)
  expect(line).toMatch(/text 2 of 2$/)
  await ui.unmount()
})

test("a plan's path that isn't a Markdown file is neither looked at nor read, and the tab says so", { timeoutMs: 20_000 }, async ($, on) => {
  const { w, clock } = engine(on, { files: { '/work/.env': { text: 'KEY=1\n' }, '/work/notes.txt': { text: 'x' }, '/work/.env.md': { text: 'KEY=2\n' } } })
  await start($, clock)
  const note = (planFilePath: string) => ({ type: 'plan_mode', text: 'Plan mode is on.', origin: { kind: 'engine' }, detail: { reminder: 'full', planFilePath, hasPlan: true } }) as never
  for (const [path, words] of [['/work/.env', "the plan's file isn't a Markdown file"], ['/work/.ENV', "the plan's file isn't a Markdown file"], ['/work/notes.txt', "the plan's file isn't a Markdown file"], ['/work/.env.md', /^✕ the plan's file is not read: it /]] as const) {
    await $.prompt.attachment(note(path))
    await clock.settle()
    // A write to it, the turn's end and the tab shown again read nothing either.
    await $.tool.call({ tool: 'Write', toolUseId: 'w1', file_path: path, content: 'x' } as never)
    await turnOf($, clock, `t-${path}`, { reason: 'answer', answer: 'ok' })
    await clock.advance(6000)
    const ui = await mount($, clock, 'terminal')
    expect(await ui.find({ type: 'Text', text: typeof words === 'string' ? `✕ ${words}` : words })).toBeDefined()
    // No state is claimed for a plan nobody has read: not "being written", and nothing turns.
    expect(await ui.find({ type: 'Text', text: 'not read' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: 'being written' })).toBeUndefined()
    await ui.press({ key: 'reread' })
    await clock.settle()
    await ui.unmount()
    expect([path, w.reads.filter(r => r.path.toLowerCase() === path.toLowerCase())]).toEqual([path, []])
    expect([path, w.stats.filter(p => p.toLowerCase() === path.toLowerCase())]).toEqual([path, []])
  }
  // It never opened the tab by itself.
  expect(w.opens).toEqual([])
  // A yes that names such a file reads nothing either.
  await $.session.end({ reason: 'clear', sessionId: 's1', resume: {} } as never)
  w.exitPlan = Promise.resolve({ result: { plan: null, isAgent: false, filePath: '/work/.env' }, text: 'approved' })
  await $.tool.call({ tool: 'ExitPlanMode', toolUseId: 'x1' } as never)
  await clock.settle()
  expect(w.reads.filter(r => r.path === '/work/.env')).toEqual([])
})

test("a plan's file is judged by where it lands too: a link called p.md that leads to a key is not read", async ($, on) => {
  const { w, clock } = engine(on, { files: { '/work/.env': { text: 'KEY=1\n' }, '/work/real.md': { text: '# The real plan\n' } }, links: { [PLAN_PATH]: '/work/.env' } })
  // The link itself is there, as a file system shows one.
  w.files[PLAN_PATH] = { text: '' }
  await start($, clock)
  await $.prompt.attachment(PLAN_NOTE)
  await clock.settle()
  let ui = await mount($, clock, 'terminal')
  expect(await ui.find({ type: 'Text', text: "✕ the plan's file isn't a Markdown file" })).toBeDefined()
  await ui.unmount()
  expect(w.reads).toEqual([])
  expect(w.opens).toEqual([])
  // One whose landing place can't be known is not read either.
  w.withheld.add(PLAN_PATH)
  await $.session.end({ reason: 'clear', sessionId: 's1', resume: {} } as never)
  await $.prompt.attachment(PLAN_NOTE)
  await clock.settle()
  ui = await mount($, clock, 'terminal')
  expect(await ui.find({ type: 'Text', text: "✕ where the plan's file leads can't be known, so it isn't read" })).toBeDefined()
  await ui.unmount()
  expect(w.reads).toEqual([])
  // A link to another Markdown file is read from where it lands.
  w.withheld.clear()
  w.links[PLAN_PATH] = '/work/real.md'
  await $.session.end({ reason: 'clear', sessionId: 's1', resume: {} } as never)
  await $.prompt.attachment(PLAN_NOTE)
  await clock.settle()
  ui = await mount($, clock, 'terminal')
  expect((await ui.find({ type: 'Markdown' }))?.props.text).toBe('# The real plan')
  expect(w.reads.map(r => r.path)).toEqual(['/work/real.md'])
  await ui.unmount()
})

test('a kept picture that grew past what one drawing holds is not read in: it is made again', async ($, on) => {
  let grown = 0
  const { w, clock } = engine(on, {
    files: { [PLAN_PATH]: { text: PLAN } },
    // Another program swells the kept file right after it was checked, once.
    onRename: (to, world) => {
      if (to.includes('/pictures/') && grown++ === 0) world.files[to] = { ...world.files[to]!, size: 3_000_000 }
    },
  })
  await start($, clock)
  await $.prompt.attachment(PLAN_NOTE)
  const ui = await mount($, clock, 'terminal')
  await until(clock, async () => (await ui.find({ type: 'Image' })) !== undefined)
  expect(grown).toBe(2)
  // The swollen file was looked at by its header at most, never read whole.
  expect(w.reads.filter(r => r.path.includes('/pictures/') && r.size > 1_500_000 && (r.length === undefined || r.length > 64))).toEqual([])
  expect(w.documents.length).toBe(2)
  expect((await ui.find({ type: 'Image' }))?.props.alt).toBe('E = mc^2')
  await ui.unmount()
})

test('an SVG is judged as it was copied: a file made harmless right after the copy is still refused', async ($, on) => {
  let nested = '<rect id="l0" width="1" height="1"/>'
  for (let level = 1; level <= 6; level++) nested += `<g id="l${level}">${`<use href="#l${level - 1}"/>`.repeat(10)}</g>`
  const hostile = `<svg xmlns="http://www.w3.org/2000/svg"><defs>${nested}</defs><use href="#l6"/></svg>`
  const harmless = '<svg xmlns="http://www.w3.org/2000/svg"><rect width="9" height="9"/></svg>'
  const { w, clock } = engine(on, {
    files: { '/work/x.svg': { text: hostile } },
    onCopy: (from, world) => {
      if (from === '/work/x.svg') world.files['/work/x.svg'] = { text: harmless }
    },
  })
  await start($, clock)
  await $.command.run({ command: 'cockpit-view', args: 'x.svg', ...COMMAND })
  const ui = await mount($, clock, 'terminal')
  expect(await ui.find({ type: 'Text', text: /more than 50,000 shapes/ })).toBeDefined()
  // What was copied is what would be drawn: the person's file is not read again in its place.
  expect(w.reads.filter(r => r.path === '/work/x.svg' && r.length === undefined)).toEqual([])
  expect(w.typsts).toEqual([])
  await ui.unmount()
})

test('what a diagram leaves out wraps under it at 28 columns, and its rows are kept', async ($, on) => {
  const { clock } = engine(on, { files: { '/work/d.md': { text: '```mermaid\nsequenceDiagram\n  A->>B: hi\n  what is this\n  box Blue\n  ??? again\n```\n' } } })
  await start($, clock)
  await $.command.run({ command: 'cockpit-view', args: 'd.md', ...COMMAND })
  const ui = await mount($, clock, 'terminal', { columns: 28, rows: 40 })
  await until(clock, async () => (await ui.find({ type: 'Image' })) !== undefined)
  const line = await ui.find({ type: 'Text', text: 'drawn without its boxes around participants; 2 lines could not be read' })
  expect(line?.props.wrap).toBe('wrap')
  await ui.unmount()
})
