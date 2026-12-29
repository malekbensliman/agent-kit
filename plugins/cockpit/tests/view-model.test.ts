import { expect, test } from 'claude-code/testing'

import { CONVERT_TYP, TEX_ENV, dvipngArgv, latexArgv, mkdirArgv, pdfinfoArgv, pdfinfoPageArgv, pdftoppmArgv, typstArgv, versionArgv } from '../hooks/view/argv'
import { isotonic, layoutGraph } from '../hooks/view/arrange'
import { chartFromMermaid, chartFromRows, chartFromVegaLite, chartScene, describeChart, formatNumber, niceTicks, parseCsv, readDate, readNumber, tableAsksForChart, tableRows } from '../hooks/view/chart'
import type { Chart } from '../hooks/view/chart'
import { describeDiagram, layoutSequence, parseDot, parseMermaid } from '../hooks/view/graph'
import type { Graph } from '../hooks/view/graph'
import { layoutDoc, mathDpi, nearestFirst, pageItem, pictureKey, placeScene } from '../hooks/view/layout'
import type { Room } from '../hooks/view/layout'
import { ALLOWED, checkTex, displayBody, estimateEm, finalMath, texDocument, texError, toUnicode } from '../hooks/view/math'
import {
  PLAN_STATES,
  byteSize,
  cellAspect,
  chooseAnswer,
  fitCells,
  fromBase64,
  imageSize,
  isWholePng,
  pagePixels,
  parsePageSize,
  tooManyPixels,
  naturalCells,
  normalizePath,
  parsePathArg,
  parsePdfInfo,
  pngSize,
  pruneList,
  resolveFrom,
  secretWhy,
  shouldOpenPlan,
  sniff,
} from '../hooks/view/model'
import { PICTURE_LIMITS, estimateRows, hashOf, inlineEnd, isLocalPath, markdownSafe, splitDocument } from '../hooks/view/parts'
import type { PicturePart, TextPart } from '../hooks/view/parts'
import { checkTypst, inkFrame, textWidth, toTypst, wrap } from '../hooks/view/scene'
import type { Scene } from '../hooks/view/scene'

// ── formulas ──

test('a formula passes only when every command in it is on the list', () => {
  for (const ok of ['E = mc^2', '\\frac{a}{b} + \\sqrt[3]{x}', '\\begin{pmatrix}1&2\\\\3&4\\end{pmatrix}', '\\text{if } x \\geq 0', '\\operatorname*{arg\\,max}_x f(x)', '\\begin{align*} a &= b \\tag{1} \\end{align*}']) {
    expect(checkTex(ok)).toEqual({ isOk: true })
  }
  const refused: [string, RegExp][] = [
    ['\\input{/etc/passwd}', /\\input/],
    ['\\include{x}', /\\include/],
    ['\\openin1=x', /\\openin/],
    ['\\immediate\\write18{rm -rf}', /\\immediate/],
    ['\\catcode`\\@=11', /\\catcode/],
    ['\\csname input\\endcsname', /\\csname/],
    ['\\def\\x{\\x}\\x', /\\def/],
    ['\\newcommand\\x{1}', /\\newcommand/],
    ['\\expandafter\\x', /\\expandafter/],
    // `^^5c` is a backslash to TeX: it would walk past the list.
    ['^^5cinput{x}', /\^\^/],
    ['\\begin{verbatim}x\\end{verbatim}', /verbatim/],
    ['\\begin{}', /environment/],
    ['a # b', /#/],
    ['\\frac{$x$}{y}', /\$/],
    ['{a', /balance/],
    ['a}', /balance/],
    ['x'.repeat(5000), /longer/],
    ['', /empty/],
  ]
  for (const [tex, why] of refused) {
    const r = checkTex(tex)
    expect(r.isOk).toBe(false)
    if (!r.isOk) expect(r.why).toMatch(why)
  }
  // The list holds no command that reads, writes or defines.
  for (const name of ['input', 'include', 'openin', 'openout', 'read', 'write', 'immediate', 'def', 'edef', 'gdef', 'let', 'csname', 'catcode', 'special', 'usepackage', 'string', 'scantokens', 'lowercase', 'uppercase', 'jobname']) {
    expect(ALLOWED.has(name)).toBe(false)
  }
})

test('an inline formula is Unicode only where Unicode is faithful', () => {
  const cases: [string, string | undefined][] = [
    ['x^2 + y^2 = z^2', 'x² + y² = z²'],
    ['\\alpha \\leq \\beta', 'α ≤ β'],
    ['x_{max}', 'xₘₐₓ'],
    ['\\frac{1}{2}', '½'],
    ['\\frac{a+b}{c}', '(a + b)/c'],
    ['\\sqrt{x+1}', '√(x + 1)'],
    ['O(n \\log n)', 'O(n log n)'],
    ['\\mathbb{R}^n', 'ℝⁿ'],
    ['90^\\circ', '90°'],
    ['a - b', 'a − b'],
    ['-1', '−1'],
    ["f'(x)", 'f′(x)'],
    ['\\sum_{i=1}^n i', '∑ᵢ₌₁ⁿ i'],
    ['\\hat{x}', 'x̂'],
    ['a \\not= b', 'a ≠ b'],
    ['\\text{if } x > 0', 'if x > 0'],
    ['\\mathcal{O}(1)', '𝒪(1)'],
    ['X^\\top y', 'Xᵀy'],
    ['\\sin(x) + \\sin x', 'sin(x) + sin x'],
    // A slash and a root take in what stands right after them and no more: the rest needs brackets to say so.
    ['\\frac{1}{2x}', '1/(2x)'],
    ['\\sqrt{2\\pi}', '√(2π)'],
    ['\\frac{1}{\\sqrt{2\\pi}}', '1/√(2π)'],
    ['\\frac{\\sigma}{\\sqrt{n}}', 'σ/√n'],
    ['\\frac{d}{dx} f(x)', 'd/dx f(x)'],
    ['f(x \\mid \\mu, \\sigma)', 'f(x ∣ μ, σ)'],
    ['10,000', '10,000'],
    // No faithful Unicode: stays a picture.
    ['x_b', undefined],
    ['e^{i\\pi}', undefined],
    ['\\mathfrak{g}(1)', undefined],
    ['\\begin{matrix}1\\end{matrix}', undefined],
    ['\\input{x}', undefined],
  ]
  for (const [tex, text] of cases) expect(toUnicode(tex)).toBe(text)
})

test('where Unicode has no raised or lowered character, the script stands on the line', () => {
  const cases: [string, string | undefined][] = [
    ['\\frac{1}{\\sqrt{2\\pi}}e^{-x^2/2}', '1/√(2π) e^(−x²/2)'],
    ['e^{i\\pi}', 'e^(iπ)'],
    ['x_b', 'x_b'],
    ['2^{\\frac{n}{2}}', '2^(n/2)'],
    ['\\int_{-\\infty}^{\\infty} f', '∫_(−∞)^∞ f'],
    ['x^2', 'x²'],
    ['\\mathfrak{g}(1)', undefined],
    ['\\begin{matrix}1\\end{matrix}', undefined],
  ]
  for (const [tex, text] of cases) expect(toUnicode(tex, true)).toBe(text)
  // In a sentence it is read so, and the picture that has it right still stands below.
  const doc = splitDocument('The density is $\\frac{1}{\\sqrt{2\\pi}}e^{-x^2/2}$ here.')
  expect((doc.parts[0] as TextPart).text).toBe('The density is 1/√(2*π*) *e*^(−*x*²/2) here.')
  expect(doc.parts[1]).toMatchObject({ kind: 'picture', formulas: [{ tex: '\\frac{1}{\\sqrt{2\\pi}}e^{-x^2/2}' }] })
})

test('a formula goes to latex in one display layout, numbered nowhere', () => {
  // What is taken out leaves {} behind, so nothing on either side can close up.
  expect(displayBody('\\begin{align*} a &= b \\tag{1} \\\\ c &= d \\label{x} \\end{align*}')).toBe('\\begin{aligned} a &= b {} \\\\ c &= d {} \\end{aligned}')
  expect(displayBody('\\begin{gather} a \\\\ b \\end{gather}')).toBe('\\begin{gathered} a \\\\ b \\end{gathered}')
  expect(displayBody('a \\\\ b')).toBe('\\begin{gathered}a \\\\ b\\end{gathered}')
  expect(displayBody('\\begin{equation} E \\end{equation}')).toBe('E')
  const doc = texDocument([{ tex: 'E = mc^2', isDisplay: true }, { tex: 'x_b', isDisplay: false }], 'any', 192)
  // Each formula on lines of its own, so nothing in it can comment its closing away.
  expect(doc).toContain('\\sbox\\card{\\colorbox{paper}{\\color{ink}$\\displaystyle E = mc^2\n$}}%')
  expect(doc).toContain('$\\textstyle x_b\n$')
  expect(doc.match(/\\newpage/g)?.length).toBe(2)
  // The looks: a card on any theme; bare ink for one.
  expect(doc).toContain('\\definecolor{paper}')
  expect(texDocument([{ tex: 'x', isDisplay: true }], 'dark', 192)).not.toContain('paper')
  expect(texDocument([{ tex: 'x', isDisplay: true }], 'dark', 192)).toContain('{0.90,0.90,0.88}')
  expect(texError('This is pdfTeX\n! Undefined control sequence.\nl.7 \\foo')).toBe('Undefined control sequence')
  expect(texError('all fine')).toBe('')
})

test('a formula keeps its rows free before it is typeset, as tall as real renders', () => {
  // Measured with this mod's own document, latex and dvipng at 192 dpi: the rows each one came out.
  const measured: [string, number][] = [
    ['x', 1.1],
    ['E = mc^2', 1.54],
    ['\\frac{a}{b}', 2.48],
    ['\\frac{1}{2}', 2.7],
    ['x = \\frac{-b \\pm \\sqrt{b^2-4ac}}{2a}', 2.95],
    ['\\sum_{k=1}^{n} k = \\frac{n(n+1)}{2}', 3.61],
    ['\\sum_i x_i', 2.98],
    ['\\int_0^\\infty e^{-x}dx', 2.98],
    ['\\int f(x)\\,dx', 2.92],
    ['\\lim_{n \\to \\infty} a_n = L', 2.07],
    ['\\lim_{x\\to0}\\frac{\\sin x}x', 2.73],
    ['\\max_x f(x)', 2.13],
    ['\\begin{aligned} a &= b \\\\ c &= d \\\\ e &= f \\end{aligned}', 4.8],
    ['f(x) = \\begin{cases} 1 & x > 0 \\\\ 0 & x \\le 0 \\end{cases}', 3.67],
    ['\\begin{pmatrix}1&2\\\\3&4\\end{pmatrix}\\begin{pmatrix}5&6\\\\7&8\\end{pmatrix}=\\begin{pmatrix}19&22\\\\43&50\\end{pmatrix}', 3.11],
    ['\\begin{bmatrix} 1 & 0 & 0 \\\\ 0 & 1 & 0 \\\\ 0 & 0 & 1 \\end{bmatrix}', 4.3],
    ['\\left( \\frac{a}{b} \\right)^2', 2.7],
    ['\\sqrt{x^2 + y^2}', 1.91],
  ]
  for (const [tex, em] of measured) expect([tex, Math.round(estimateEm(tex))]).toEqual([tex, Math.round(em)])
  expect(estimateEm('x', false)).toBe(1.55)
})

// ── the splitter ──

const pictures = (md: string) => splitDocument(md).parts.filter((p): p is PicturePart => p.kind === 'picture')
const texts = (md: string) => splitDocument(md).parts.filter((p): p is TextPart => p.kind === 'text').map(p => p.text)

test('a price is not a formula', () => {
  for (const md of ['It costs $5 and $10.', 'Pay $5 and you get $20 back.', 'Between $1,000 and $2,000 a month', 'Set $HOME/$PATH and $USER.', 'A \\$5 fee and \\$10 more.', 'US$5 or 5$']) {
    expect(pictures(md)).toEqual([])
    expect(texts(md).join('')).not.toMatch(/[²√∑]/)
  }
  expect(inlineEnd('$5 and $10', 0)).toBe(-1)
  expect(inlineEnd('$x$ and', 0)).toBe(2)
  expect(inlineEnd('$ x$', 0)).toBe(-1)
  expect(inlineEnd('$x $', 0)).toBe(-1)
})

test('inline formulas read as text where they can; the rest go below their paragraph', () => {
  const doc = splitDocument('Let $x^2$ and $\\mathfrak{g}(n)$ and $e^{i\\pi}$ hold.\n\nNext.')
  expect(doc.parts.map(p => p.kind)).toEqual(['text', 'picture', 'text'])
  expect((doc.parts[0] as TextPart).text).toBe('Let *x*² and `\\mathfrak{g}(n)` and *e*^(*iπ*) hold.')
  const below = doc.parts[1] as PicturePart
  expect(below.formulas).toEqual([{ tex: '\\mathfrak{g}(n) \\qquad e^{i\\pi}', isDisplay: false }])
  expect(below.alt).toBe('\\mathfrak{g}(n) · e^{i\\pi}')
  // Markdown's own marks in a formula's text are escaped.
  expect(texts('So $a*b$ is it.')[0]).toBe('So *a*∗*b* is it.')
  expect(texts('Take $|x|$ now.')[0]).toBe('Take \\|*x*\\| now.')
  // Variables are slanted, as in a book; the words of a formula stand upright.
  expect(texts('Of $ax^2$, $\\log n$ and $\\text{loss}_i$.')[0]).toBe('Of *ax*², log *n* and lossᵢ.')
})

test('display formulas split the text; code keeps its dollars', () => {
  const doc = splitDocument('Before\n$$\nE = mc^2\n$$\nafter \\[ a \\leq b \\] and \\[link\\].')
  expect(doc.parts.map(p => (p.kind === 'text' ? p.text : `[${p.type}: ${p.formulas?.[0]?.tex}]`))).toEqual(['Before', '[math: E = mc^2]', 'after', '[math: a \\leq b]', 'and \\[link\\].'])
  expect(pictures('Use `$$x$$` and `$y$`.\n\n```python\nprint("$$")\nprice = "$5"\n```\n\nand ``$z$`` too')).toEqual([])
  // `$$` with a blank line inside is no formula.
  expect(pictures('$$a\n\nb$$')).toEqual([])
  expect(pictures('```math\na = \\$5\n```').map(p => p.formulas?.[0]?.tex)).toEqual(['a = \\$5'])
})

test('fences: inside a list, unclosed, longer, tilde, and a whole LaTeX document', () => {
  const inList = splitDocument('1. First\n2. Draw it:\n   ```mermaid\n   graph TD\n     A --> B\n   ```\n3. Third')
  expect(inList.parts.map(p => p.kind)).toEqual(['text', 'picture', 'text'])
  expect((inList.parts[1] as PicturePart).source).toBe('graph TD\n  A --> B')
  expect((inList.parts[2] as TextPart).text).toBe('3. Third')
  // An unclosed fence is code to the end: half a diagram is no picture.
  expect(pictures('Plan\n```mermaid\ngraph TD\n  A --> B\n')).toEqual([])
  expect(texts('Plan\n```mermaid\ngraph TD\n  A --> B\n')[0]).toContain('```mermaid')
  // A longer fence holds a shorter one as text.
  expect(pictures('````md\n```mermaid\ngraph TD\nA-->B\n```\n````')).toEqual([])
  expect(pictures('~~~math\n\\int_0^1 x\\,dx\n~~~').map(p => p.type)).toEqual(['math'])
  const latexDoc = pictures('```latex\n\\documentclass{article}\n\\begin{document}hi\\end{document}\n```')[0]
  expect(latexDoc?.why).toMatch(/only formulas/)
  expect(pictures('$$\\input{/etc/passwd}$$')[0]?.why).toBe('not typeset: \\input is not allowed')
})

test('diagrams, charts and local pictures become parts; remote pictures stay links', () => {
  const ps = pictures('```dot\ndigraph { a -> b }\n```\n\n```csv\nx,y\n1,2\n2,3\n3,5\n```\n\n```json\n{"$schema":"https://vega.github.io/schema/vega-lite/v5.json","mark":"bar","data":{"values":[{"a":"x","b":1},{"a":"y","b":2}]},"encoding":{"x":{"field":"a","type":"nominal"},"y":{"field":"b","type":"quantitative"}}}\n```\n\nSee ![plot](out/my%20plot.png) and ![web](https://x.io/a.png).')
  expect(ps.map(p => `${p.type}/${p.lang}`)).toEqual(['diagram/dot', 'chart/csv', 'chart/json', 'image/image'])
  expect(ps.every(p => p.type === 'image' || p.scene)).toBe(true)
  expect(ps[3]?.path).toBe('out/my plot.png')
  expect(texts('See ![web](https://x.io/a.png).')[0]).toContain('![web](https://x.io/a.png)')
  expect(isLocalPath('a.png') && isLocalPath('/a.png') && isLocalPath('file:///a.png')).toBe(true)
  expect(isLocalPath('https://x/a.png') || isLocalPath('data:image/png;base64,AA')).toBe(false)
  // A kind of mermaid this mod doesn't draw names the tool that would.
  expect(pictures('```mermaid\ngantt\n  title A\n```')[0]?.why).toBe("a mermaid gantt isn't drawn here; mmdc (mermaid-cli) would draw it")
  // These two are.
  for (const kind of ['classDiagram\n  A <|-- B', 'erDiagram\n  A ||--o{ B : has']) expect(pictures(`\`\`\`mermaid\n${kind}\n\`\`\``)[0]?.scene).toBeDefined()
})

test('a table of numbers that asks to be a chart gets one below it', () => {
  const md = '| Year | Users |\n|---|---|\n| 2020 | 10 |\n| 2021 | 25 |\n| 2022 | 40 |\n| 2023 | 80 |'
  const doc = splitDocument(`${md}\n\nThat grew.`)
  expect(doc.parts.map(p => (p.kind === 'picture' ? `${p.type}/${p.lang}` : 'text'))).toEqual(['text', 'chart/markdown', 'text'])
  // Words, or too few rows, stay a table.
  expect(pictures('| Name | Role |\n|---|---|\n| a | b |\n| c | d |\n| e | f |\n| g | h |')).toEqual([])
  expect(pictures('| Year | Users |\n|---|---|\n| 2020 | 10 |\n| 2021 | 25 |')).toEqual([])
})

test('limits: past them pictures stay as source, counted; long text is cut, counted', () => {
  const many = Array.from({ length: PICTURE_LIMITS.math + 5 }, (_, i) => `$$x_${i}$$`).join('\n\n')
  const doc = splitDocument(many)
  expect(doc.held).toEqual({ math: 5 })
  expect(doc.parts.filter(p => p.kind === 'picture' && p.isHeld).length).toBe(5)
  const long = splitDocument('word '.repeat(30_000))
  expect(long.cut).toBeGreaterThan(50_000)
  expect((long.parts[0] as TextPart).text.endsWith('…')).toBe(true)
})

test('text from outside is made safe to draw; ids are stable', () => {
  expect(markdownSafe('a\u001b[31mred\u0007\r\nb\u202e')).toBe('a[31mred\nb')
  expect(hashOf('x')).toBe(hashOf('x'))
  expect(hashOf('x')).not.toBe(hashOf('y'))
  expect(hashOf('x')).toMatch(/^[0-9a-f]{16}$/)
  expect(estimateRows('# Title\n\nA line that is long enough to wrap twice at twenty.\n\n```\ncode\n```', 20)).toBe(10)
})

// ── diagrams ──

test('mermaid flowcharts: shapes, links, labels, chains and groups', () => {
  const d = parseMermaid('flowchart LR\n  A[Start] --> B{Is it ok?}\n  B -->|yes| C([Done])\n  B -- no --> D((Retry))\n  D -.-> A\n  C ==> E[(Store)] & F>Flag]\n  classDef x fill:#f00\n  click A callback') as Graph
  expect(d.kind).toBe('graph')
  expect(d.dir).toBe('LR')
  expect(d.nodes.map(n => `${n.id}:${n.shape}:${n.label}`)).toEqual(['A:rect:Start', 'B:diamond:Is it ok?', 'C:stadium:Done', 'D:circle:Retry', 'E:cylinder:Store', 'F:flag:Flag'])
  expect(d.edges.map(e => `${e.from}>${e.to}:${e.line}:${e.head}:${e.label}`)).toEqual(['A>B:solid:arrow:', 'B>C:solid:arrow:yes', 'B>D:solid:arrow:no', 'D>A:dotted:arrow:', 'C>E:thick:arrow:', 'C>F:thick:arrow:'])
  const odd = parseMermaid('graph TD\n  a --o b\n  c --x d\n  e --- f\n  g <--> h\n  i["a [quoted] label"] --> j\n  k --> oB') as Graph
  expect(odd.edges.map(e => `${e.from}>${e.to}:${e.tail}-${e.head}`)).toEqual(['a>b:none-circle', 'c>d:none-cross', 'e>f:none-none', 'g>h:arrow-arrow', 'i>j:none-arrow', 'k>oB:none-arrow'])
  expect(odd.nodes.find(n => n.id === 'i')?.label).toBe('a [quoted] label')
  expect(parseMermaid('gantt\n  title x')).toMatchObject({ kind: 'other', tool: 'mmdc (mermaid-cli)' })
})

test('state and sequence diagrams', () => {
  const s = parseMermaid('stateDiagram-v2\n  [*] --> Idle\n  Idle --> Running : start\n  Running --> [*]\n  state Fork <<choice>>\n  Running --> Fork') as Graph
  expect(s.nodes.map(n => `${n.id}:${n.shape}`)).toEqual(['__start:start', 'Idle:round', 'Running:round', '__end:end', 'Fork:diamond'])
  expect(s.edges[1]).toMatchObject({ from: 'Idle', to: 'Running', label: 'start' })
  const q = parseMermaid('sequenceDiagram\n  autonumber\n  participant A as Alice\n  A->>B: Hello\n  B-->>A: Hi\n  loop every day\n    A-)B: ping\n  end\n  Note over A,B: done') as { kind: string; actors: { id: string; label: string }[]; rows: { kind: string }[]; isNumbered: boolean }
  expect(q.kind).toBe('sequence')
  expect(q.isNumbered).toBe(true)
  expect(q.actors).toEqual([{ id: 'A', label: 'Alice' }, { id: 'B', label: 'B' }])
  expect(q.rows.map(r => r.kind)).toEqual(['message', 'message', 'open', 'message', 'close', 'note'])
  const laid = layoutSequence(q as never)
  expect('why' in laid).toBe(false)
})

test('dot graphs: attributes, chains, defaults, records, quoted and HTML labels', () => {
  const d = parseDot('digraph G {\n  rankdir=LR; // left to right\n  node [shape=box];\n  a [label="Parse\\ninput"]; b; c [shape=diamond, label=<<b>bold</b>>];\n  a -> b -> c [label="go", style=dashed];\n  c -> a [dir=back];\n  r [shape=record, label="{x|y}"];\n  /* gone */ h [style=invis];\n}') as Graph
  expect(d.dir).toBe('LR')
  expect(d.nodes.map(n => `${n.id}:${n.shape}:${n.label.replace(/\n/g, '/')}`)).toEqual(['a:rect:Parse/input', 'b:rect:b', 'c:diamond:bold', 'r:rect:x/y', 'h:plain:h'])
  expect(d.edges.map(e => `${e.from}>${e.to}:${e.line}:${e.tail}-${e.head}:${e.label}`)).toEqual(['a>b:dotted:none-arrow:go', 'b>c:dotted:none-arrow:go', 'c>a:solid:arrow-none:'])
  expect(parseDot('graph { a -- b }')).toMatchObject({ edges: [{ head: 'none', tail: 'none' }] })
  expect(parseDot('not dot at all')).toMatchObject({ kind: 'other' })
})

// Every node apart from every other, every link through its waypoints.
function overlaps(scene: Scene): number {
  const boxes = scene.shapes.filter(s => s.kind === 'rect' || s.kind === 'ellipse') as { x: number; y: number; w: number; h: number }[]
  let n = 0
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i]!
      const b = boxes[j]!
      if (a.x < b.x + b.w - 0.5 && b.x < a.x + a.w - 0.5 && a.y < b.y + b.h - 0.5 && b.y < a.y + a.h - 0.5) n++
    }
  }
  return n
}

test('the layered layout keeps nodes apart, in rank order, inside the page', () => {
  const g = parseMermaid('graph TD\n  A --> B & C & D\n  B --> E\n  C --> E\n  D --> F\n  E --> F\n  F --> A') as Graph
  const scene = layoutGraph(g)
  if ('why' in scene) throw new Error(scene.why)
  expect(overlaps(scene)).toBe(0)
  for (const s of scene.shapes) {
    if (s.kind === 'rect') {
      expect(s.x).toBeGreaterThanOrEqual(0)
      expect(s.x + s.w).toBeLessThanOrEqual(scene.width + 0.5)
      expect(s.y + s.h).toBeLessThanOrEqual(scene.height + 0.5)
    }
  }
  // A above its children, F below E: top to bottom follows the links (the cycle laid out reversed).
  const at = (label: string) => scene.shapes.find(s => s.kind === 'text' && s.lines[0] === label) as { y: number }
  expect(at('A').y).toBeLessThan(at('B').y)
  expect(at('E').y).toBeLessThan(at('F').y)
  // Wanted at 5, 1 and 9 with gaps of 10: all three move as one block, centred on what they wanted.
  expect(isotonic([5, 1, 9], [0, 10, 10])).toEqual([-5, 5, 15])
  expect(isotonic([0, 50, 100], [0, 10, 10])).toEqual([0, 50, 100])
  const big = { kind: 'graph', dir: 'TB', nodes: Array.from({ length: 90 }, (_, i) => ({ id: `n${i}`, label: '', shape: 'rect' })), edges: [], title: '', skipped: [] } as Graph
  expect(layoutGraph(big)).toEqual({ why: '90 nodes: at most 80 nodes are drawn' })
  expect(describeDiagram(g)).toBe('diagram of 6 nodes and 8 links: A, B, C, D, E, F')
})

// ── charts ──

test('numbers and dates as people write them', () => {
  expect(readNumber('$1,200')).toEqual({ value: 1200, unit: '$' })
  expect(readNumber('12.5%')).toEqual({ value: 12.5, unit: '%' })
  expect(readNumber('−3')).toEqual({ value: -3, unit: '' })
  expect(readNumber('3.2 ms')).toEqual({ value: 3.2, unit: 'ms' })
  expect(readNumber('**42**')).toEqual({ value: 42, unit: '' })
  expect(readNumber('n/a') ?? readNumber('1,2,3') ?? readNumber('v1.2.3')).toBeUndefined()
  expect(readDate('2024')).toBe(Date.UTC(2024, 0, 1))
  expect(readDate('2024-03')).toBe(Date.UTC(2024, 2, 1))
  expect(readDate('Q2 2024')).toBe(Date.UTC(2024, 3, 1))
  expect(readDate('Mar 2024')).toBe(Date.UTC(2024, 2, 1))
  expect(readDate('42') ?? readDate('soon')).toBeUndefined()
})

test('CSV and tables become series; what is not a number is left out, said', () => {
  expect(parseCsv('a;b\n"x;y";2')).toEqual([['a', 'b'], ['x;y', '2']])
  const c = chartFromRows(parseCsv('month,revenue,note\n2024-01,10,ok\n2024-02,12,fine\n2024-03,9,meh')) as Chart
  expect(c.kind).toBe('line')
  expect(c.series.map(s => s.name)).toEqual(['revenue'])
  expect(c.positions?.length).toBe(3)
  const bars = chartFromRows(tableRows(['| Lang | ms |', '|---|---:|', '| Go | 12 |', '| Rust | 3 |'])) as Chart
  expect(bars.kind).toBe('bar')
  expect(bars.labels).toEqual(['Go', 'Rust'])
  expect(chartFromRows([['a', 'b'], ['x', 'y'], ['z', 'w']])).toEqual({ why: 'no column holds only numbers' })
  expect(chartFromRows([['a', 'b'], ['x', '1']])).toEqual({ why: 'fewer than two rows of numbers' })
  expect(tableAsksForChart(['| Step | Time |', '|---|---|', '| 1 | 3 |', '| 2 | 4 |', '| 3 | 8 |', '| 4 | 9 |'])).toBe(true)
  expect(describeChart(c)).toBe('line chart: 3 points from 2024-01 to 2024-03; revenue 9 to 12')
})

test('vega-lite: inline data only, aggregates, colors as series', () => {
  const spec = { mark: 'bar', data: { values: [{ k: 'a', v: 1, g: 'x' }, { k: 'a', v: 2, g: 'x' }, { k: 'b', v: 5, g: 'y' }] }, encoding: { x: { field: 'k', type: 'nominal' }, y: { field: 'v', type: 'quantitative' }, color: { field: 'g' } } }
  const c = chartFromVegaLite(JSON.stringify(spec)) as Chart
  expect(c.series).toEqual([{ name: 'x', values: [3, null] }, { name: 'y', values: [null, 5] }])
  expect(chartFromVegaLite(JSON.stringify({ ...spec, data: { url: 'https://evil.example/data.json' } }))).toEqual({ why: "data from a URL isn't fetched: only inline values are drawn" })
  expect(chartFromVegaLite('{nope')).toEqual({ why: "the vega-lite spec isn't valid JSON" })
  expect(chartFromVegaLite(JSON.stringify({ layer: [] }))).toMatchObject({ tool: 'vl-convert' })
  const pie = chartFromVegaLite(JSON.stringify({ mark: 'arc', data: { values: [{ c: 'a', n: 3 }, { c: 'b', n: 1 }] }, encoding: { theta: { field: 'n' }, color: { field: 'c' } } })) as Chart
  expect(describeChart(pie)).toBe('pie chart: a 75%, b 25%')
})

test("mermaid's pie and xychart are charts", () => {
  const pie = chartFromMermaid('pie title Time\n"Tests" : 3\n"Build" : 1') as Chart
  expect(pie.kind).toBe('pie')
  expect(pie.title).toBe('Time')
  const xy = chartFromMermaid('xychart-beta\n  title "Sales"\n  x-axis [jan, feb]\n  bar [1, 2]\n  line [2, 3]') as Chart
  expect(xy.series.map(s => s.kind)).toEqual(['bar', 'line'])
  expect(xy.labels).toEqual(['jan', 'feb'])
})

test('axes count in round steps; values read short', () => {
  expect(niceTicks(0, 97)).toEqual([0, 20, 40, 60, 80, 100])
  expect(niceTicks(0.1, 0.43)).toEqual([0.1, 0.2, 0.3, 0.4, 0.5])
  expect(niceTicks(5, 5).length).toBeGreaterThan(1)
  expect([formatNumber(1500), formatNumber(25_000), formatNumber(-3.14159, '%'), formatNumber(1200, '$'), formatNumber(2_400_000, 'ms')]).toEqual(['1500', '25k', '−3.14%', '$1200', '2.4M ms'])
  const scene = chartScene(chartFromRows(parseCsv('x,a,b\n1,1,2\n2,2,3\n3,3,5')) as Chart)
  expect(scene.width).toBe(400)
  // Two series: a legend names each, so color never says it alone.
  expect(scene.shapes.filter(s => s.kind === 'text' && (s.lines[0] === 'a' || s.lines[0] === 'b')).length).toBe(2)
})

// ── scenes and typst ──

test('typst gets quoted strings only, in the look asked for', () => {
  const scene: Scene = { width: 100, height: 40, shapes: [{ kind: 'text', x: 1, y: 2, w: 50, h: 12, lines: ['say "hi" \\ #import "@preview/x"', 'two'], size: 9, align: 'center' }] }
  const any = toTypst(scene, 'any')
  expect(any).toContain('("say \\"hi\\" \\\\ #import \\"@preview/x\\"", "two").join(linebreak())')
  expect(any).toContain('fill: rgb("#f7f5ee")')
  expect(toTypst(scene, 'dark')).toContain('fill: none')
  expect(any.split('\n').filter(l => l.startsWith('#import'))).toEqual([])
  expect(textWidth('漢字', 10)).toBe(20)
  expect(wrap('one two three four five six', 9, 40)).toEqual(['one two', 'three four', 'five six'])
})

// ── files, sizes, words ──

test('/view takes the rest of the line as one path', () => {
  expect(parsePathArg('', '/home/me', '/work')).toBeUndefined()
  expect(parsePathArg('docs/my report.pdf', '/home/me', '/work')).toBe('/work/docs/my report.pdf')
  expect(parsePathArg('"~/a b/c.png"', '/home/me', '/work')).toBe('/home/me/a b/c.png')
  expect(parsePathArg("'./x/../y.md'", '/home/me', '/work')).toBe('/work/y.md')
  expect(parsePathArg('my\\ file.png', '/home/me', '/work')).toBe('/work/my file.png')
  expect(parsePathArg('-rf.png', '/home/me', '/work')).toBe('/work/-rf.png')
  expect(parsePathArg('file:///tmp/a.pdf', '/home/me', '/work')).toBe('/tmp/a.pdf')
  expect(parsePathArg('~bob/x', '/home/me', '/work')).toEqual({ why: "another user's ~ isn't read: give the path in full" })
  expect(normalizePath('/a//b/./c/../d')).toBe('/a/b/d')
  expect(normalizePath('/../..')).toBe('/')
  expect(resolveFrom('img/p.png', '/plans', '/home/me')).toBe('/plans/img/p.png')
})

test('.env files, keys and credentials stay closed', () => {
  for (const p of ['/w/.env', '/w/.env.local', '/w/.ENV.production', '/h/.ssh/config', '/h/id_ed25519', '/w/server.pem', '/w/tls.key', '/w/credentials.json', '/w/service-account-prod.json', '/h/.aws/x.png', '/h/.netrc']) {
    expect(secretWhy(p, '/w')).toMatch(/^not shown: it (looks like|is in a folder)/)
  }
  for (const p of ['/w/plot.png', '/w/README.md', '/w/env.md', '/w/id_ed25519.pub']) expect(secretWhy(p, '/w')).toBeUndefined()
})

const bytes = (...b: (number | string)[]) => new Uint8Array(b.flatMap(x => (typeof x === 'string' ? [...x].map(c => c.charCodeAt(0)) : [x])))

test('a file is what its bytes say, not its name', () => {
  expect(sniff(bytes(0x89, 'PNG', 0x0d, 0x0a, 0x1a, 0x0a), 'notes.md')).toEqual({ kind: 'image', format: 'png' })
  expect(sniff(bytes(0xff, 0xd8, 0xff, 0xe0), 'a.png')).toEqual({ kind: 'image', format: 'jpeg' })
  expect(sniff(bytes('GIF89a'), 'x')).toEqual({ kind: 'image', format: 'gif' })
  expect(sniff(bytes('RIFF', 0, 0, 0, 0, 'WEBP'), 'x')).toEqual({ kind: 'image', format: 'webp' })
  expect(sniff(bytes('%PDF-1.7'), 'photo.png')).toEqual({ kind: 'pdf' })
  expect(sniff(bytes('<?xml version="1.0"?>\n<!-- c -->\n<svg xmlns="x">'), 'x')).toEqual({ kind: 'image', format: 'svg' })
  expect(sniff(bytes('# Title\n'), 'notes.md')).toEqual({ kind: 'markdown' })
  expect(sniff(bytes('# Title\n'), 'notes.txt')).toEqual({ kind: 'other', what: 'a text file' })
  expect(sniff(bytes(0, 1, 2), 'x.md')).toEqual({ kind: 'other', what: 'a binary file' })
  expect(sniff(bytes(0, 0, 0, 0x18, 'ftypheic'), 'x')).toEqual({ kind: 'other', what: 'a HEIC picture' })
  const header = bytes(0x89, 'PNG', 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 'IHDR', 0, 0, 2, 88, 0, 0, 1, 44)
  expect(pngSize(header)).toEqual({ width: 600, height: 300 })
  expect(pngSize(bytes('nope'))).toBeUndefined()
  expect(fromBase64(btoa('ab'))).toEqual(bytes('ab'))
  expect(parsePdfInfo('Pages:          12\nEncrypted:      yes\nPage size:      595.28 x 841.89 pts (A4)')).toEqual({ pages: 12, width: 595.28, height: 841.89, isEncrypted: true })
  expect(parsePdfInfo('Syntax Error')).toBeUndefined()
})

test('a picture keeps its shape and fits the pane', () => {
  expect(cellAspect(undefined)).toBe(2)
  expect(cellAspect({ width: 10, height: 25 })).toBe(2.5)
  expect(naturalCells(400, 100, 10, 2)).toEqual({ rows: 10, cols: 80 })
  expect(fitCells({ rows: 10, cols: 80 }, { rows: 30, cols: 40 })).toEqual({ rows: 5, cols: 40 })
  expect(fitCells({ rows: 100, cols: 20 }, { rows: 25, cols: 60 })).toEqual({ rows: 25, cols: 5 })
  expect(fitCells({ rows: 1, cols: 400 }, { rows: 30, cols: 300 })).toEqual({ rows: 1, cols: 255 })
  // A formula's em takes more than a row: 1.35 of 32 pixels, for a 12pt letter.
  expect(mathDpi(32)).toBe(260)
})

test('a diagram gets whole cells and exactly their pixels; bare ink is cut close, the card keeps its margin', () => {
  const scene: Scene = { width: 220, height: 80, shapes: [{ kind: 'rect', x: 10, y: 20, w: 200, h: 40, stroke: 'ink', thick: 1 }] }
  const room: Room = { ...ROOM, cols: 120, ink: 'dark' }
  // The outline's ink from 9.5 to 210.5, and half a point around it.
  expect(inkFrame(scene)).toEqual({ x: 9, y: 19, width: 202, height: 42 })
  for (const [ink, cols] of [['dark', 39], ['light', 39], ['any', 42]] as const) {
    const placed = placeScene(scene, { ...room, ink })
    expect([ink, placed.cells.cols, placed.scale]).toEqual([ink, cols, 1])
    // The frame at its resolution is the cells' pixels to the pixel, so the terminal stretches nothing.
    expect(Math.round((placed.frame.width * placed.ppi) / 72)).toBe(placed.cells.cols * 16)
    expect(Math.round((placed.frame.height * placed.ppi) / 72)).toBe(placed.cells.rows * 32)
    expect(placed.frame.x).toBe(ink === 'any' ? 0 : 9)
  }
  // Too wide, it is made smaller; never smaller than asked for its height's sake alone.
  expect(placeScene(scene, { ...room, cols: 20 }).cells.cols).toBeLessThanOrEqual(20)
  const tall: Scene = { width: 100, height: 1000, shapes: [{ kind: 'rect', x: 10, y: 10, w: 80, h: 980, fill: 'ink' }] }
  expect(placeScene(tall, room).cells.rows).toBeLessThanOrEqual(20)
  expect(placeScene(tall, { ...room, smallest: 0.6 }).cells.rows).toBe(56)
})

test('the answer is the last text, unless a longer write-up came before it', () => {
  expect(chooseAnswer([])).toBe(-1)
  expect(chooseAnswer(['Let me look.', 'Here is the whole answer.'])).toBe(1)
  expect(chooseAnswer(['Let me look.', 'x'.repeat(900), 'Saved it to notes.md.'])).toBe(1)
  expect(chooseAnswer(['x'.repeat(200), 'ok'])).toBe(1)
})

test('words: states, times, sizes; the cache keeps what is young and small', () => {
  expect(PLAN_STATES.waiting).toEqual({ look: 'waiting', words: 'waiting for your yes' })
  expect([byteSize(10), byteSize(2048), byteSize(3 * 1024 * 1024)]).toEqual(['10 B', '2 KB', '3.0 MB'])
  const day = 24 * 3600_000
  const entries = [
    { name: 'old', size: 10, mtimeMs: 0 },
    { name: 'a', size: 60, mtimeMs: 40 * day },
    { name: 'b', size: 60, mtimeMs: 41 * day },
    { name: 'c', size: 60, mtimeMs: 42 * day },
  ]
  expect(pruneList(entries, 42 * day, 30 * day, 130)).toEqual(['old', 'a'])
})

// ── the commands, as run ──

test('the command lines keep each tool in its box', () => {
  expect(latexArgv()).toEqual(['latex', '-no-shell-escape', '-halt-on-error', '-interaction=nonstopmode', 'f.tex'])
  expect(TEX_ENV).toEqual({ openin_any: 'p', openout_any: 'p', shell_escape: 'f', MKTEXTFM: '0', MKTEXMF: '0', MKTEXPK: '0', MKTEXTEX: '0' })
  expect(dvipngArgv(192)).toContain('--nogs')
  const t = typstArgv('/s/w', 216)
  expect(t.slice(0, 8)).toEqual(['typst', 'compile', '--root', '/s/w', '--package-path', '/s/w/no-packages', '--package-cache-path', '/s/w/no-packages'])
  expect(t).toContain('--ignore-system-fonts')
  expect(typstArgv('/s/w', 216, ['src=src.jpg'], true)).not.toContain('--ignore-system-fonts')
  expect(typstArgv('/s/w', 72, ['src=src.jpg'])).toContain('src=src.jpg')
  // A path from outside comes after `--`.
  const pdf = pdftoppmArgv('/x/-rf name.pdf', 3, 800, 1035, '/s/w/page')
  expect(pdf.slice(-7)).toEqual(['-scale-to-x', '800', '-scale-to-y', '1035', '--', '/x/-rf name.pdf', '/s/w/page'])
  expect(pdfinfoPageArgv('/x/a.pdf', 3)).toEqual(['pdfinfo', '-f', '3', '-l', '3', '--', '/x/a.pdf'])
  expect(pdfinfoArgv('-x.pdf')).toEqual(['pdfinfo', '--', '-x.pdf'])
  expect(mkdirArgv('/s')).toEqual(['mkdir', '-p', '-m', '700', '--', '/s'])
  expect(versionArgv('pdftoppm')).toEqual(['pdftoppm', '-v'])
  expect(CONVERT_TYP).not.toMatch(/read\(|#import/)
})

// ── the body at a size ──

const ROOM: Room = { cols: 60, rows: 20, aspect: 2, cellHeight: 32, ink: 'any', base: '/w', home: '/home/me', root: '/w' }
const OPTIONS = { hasPictures: true, allSources: false, sources: new Set<string>(), isInFlight: () => false }

test('each picture is source, waiting or ready, and only missing ones are made', () => {
  const doc = splitDocument('$$a$$\n\n$$b$$\n\n$$\\input{x}$$\n\n```mermaid\ngraph TD\nA-->B\n```')
  const [a, b, , diagram] = doc.parts.filter((p): p is PicturePart => p.kind === 'picture')
  const ready = { [pictureKey(a!, ROOM)]: { state: 'ready' as const, file: '/c/a.png', width: 120, height: 64, at: 0 }, [pictureKey(b!, ROOM)]: { state: 'failed' as const, why: 'latex: Missing $', at: 0 } }
  const { items, jobs } = layoutDoc(doc, ready, ROOM, OPTIONS)
  expect(items.filter(i => i.kind === 'picture').map(i => (i.kind === 'picture' ? `${i.state}:${i.why ?? ''}` : ''))).toEqual(['ready:', 'failed:latex: Missing $', 'source:not typeset: \\input is not allowed', 'pending:'])
  expect(jobs.map(j => j.kind)).toEqual(['scene'])
  expect(jobs[0]?.key).toBe(pictureKey(diagram!, ROOM))
  // Asked for, or pictures off: sources.
  expect(layoutDoc(doc, ready, ROOM, { ...OPTIONS, sources: new Set([a!.id]) }).items[0]).toMatchObject({ state: 'source', why: 'asked' })
  expect(layoutDoc(doc, ready, ROOM, { ...OPTIONS, hasPictures: false }).jobs).toEqual([])
  // Being made in this load: not made twice.
  expect(layoutDoc(doc, { [pictureKey(diagram!, ROOM)]: { state: 'working', at: 0 } }, ROOM, { ...OPTIONS, isInFlight: () => true }).jobs.map(j => j.kind)).toEqual(['math', 'math'])
})

test('pictures nearest the view are drawn first', () => {
  const items = [
    { kind: 'text' as const, text: 'x', rows: 30 },
    { kind: 'picture' as const, key: 'far', state: 'ready' as const, rows: 5, cells: { cols: 1, rows: 5 }, part: {} as PicturePart },
    { kind: 'text' as const, text: 'x', rows: 100 },
    { kind: 'picture' as const, key: 'farther', state: 'ready' as const, rows: 5, cells: { cols: 1, rows: 5 }, part: {} as PicturePart },
    { kind: 'picture' as const, key: 'near', state: 'ready' as const, rows: 5, cells: { cols: 1, rows: 5 }, part: {} as PicturePart },
  ]
  expect(nearestFirst(items, 140, 20)).toEqual(['farther', 'near', 'far'])
})

test("a PDF page keeps the page's shape before and after it is made", () => {
  const file = { path: '/d/r.pdf', mtimeMs: 5, page: 2, pageWidth: 612, pageHeight: 792 }
  const before = pageItem(file, {}, { ...ROOM, rows: 255 }, () => false)
  expect(before.item).toMatchObject({ state: 'pending', cells: { cols: 60, rows: 39 } })
  expect(before.jobs[0]).toMatchObject({ kind: 'pdf', page: 2, path: '/d/r.pdf' })
  const key = before.jobs[0]!.key
  const after = pageItem(file, { [key]: { state: 'ready', file: '/c/p.png', width: 1000, height: 1294, at: 0 } }, { ...ROOM, rows: 255 }, () => false)
  expect(after.item).toMatchObject({ state: 'ready', cells: { cols: 60, rows: 39 } })
  // Fitted to the view, it gets smaller, not another shape.
  expect(pageItem(file, {}, ROOM, () => false).item).toMatchObject({ cells: { rows: 20, cols: 31 } })
})

test('a plan opens the tab once, never again after the person closed it, never with the setting off', () => {
  expect(shouldOpenPlan('/p/a.md', '', '', true)).toBe(true)
  expect(shouldOpenPlan('/p/a.md', '/p/a.md', '', true)).toBe(false)
  expect(shouldOpenPlan('/p/a.md', '', '/p/a.md', true)).toBe(false)
  expect(shouldOpenPlan('/p/b.md', '/p/a.md', '/p/a.md', true)).toBe(true)
  expect(shouldOpenPlan('/p/a.md', '', '', false)).toBe(false)
})

test('a PNG is drawn only whole: a file cut short would refuse the whole drawing', () => {
  const be = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]
  const head = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, ...be(4), ...be(3), 8, 6, 0, 0, 0, 1, 2, 3, 4]
  const end = [0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]
  const pad = new Array(20).fill(9)
  const b64 = (list: number[]) => btoa(String.fromCharCode(...list))
  expect(isWholePng(b64([...head, ...pad, ...end]))).toBe(true)
  // Whatever the length, so wherever base64's groups of three fall.
  expect(isWholePng(b64([...head, ...pad, 1, ...end]))).toBe(true)
  expect(isWholePng(b64([...head, ...pad, 1, 2, ...end]))).toBe(true)
  expect(isWholePng(b64([...head, ...pad]))).toBe(false)
  expect(isWholePng(b64([0x47, 0x49, 0x46, ...pad, ...pad, ...end]))).toBe(false)
  expect(isWholePng('not base64 at all, really not, no, not ever, not one bit!')).toBe(false)
})

test('a pressed picture shows the other way from the rest', () => {
  const doc = splitDocument('$$a$$\n\n$$b$$')
  const [a] = doc.parts.filter((p): p is PicturePart => p.kind === 'picture')
  const states = (allSources: boolean, pressed: string[]) => layoutDoc(doc, {}, ROOM, { ...OPTIONS, allSources, sources: new Set(pressed) }).items.map(i => (i.kind === 'picture' ? i.state : 'text'))
  expect(states(false, [a!.id])).toEqual(['source', 'pending'])
  expect(states(true, [])).toEqual(['source', 'source'])
  expect(states(true, [a!.id])).toEqual(['pending', 'source'])
})

// ── found by review: each test failed before its fix ──

test('a formula is checked as it is sent: nothing taken out of it can close up into a command', () => {
  const dangerous = ['input', 'include', 'openin', 'openout', 'read', 'write', 'immediate', 'special', 'csname', 'def', 'let', 'catcode', 'newcommand', 'expandafter', 'includegraphics', 'newwrite', 'uppercase', 'lowercase']
  let through = 0
  for (const word of dangerous) {
    for (let cut = 1; cut < word.length; cut++) {
      if (!ALLOWED.has(word.slice(0, cut))) continue
      for (const glue of ['\\label{x}', '\\tag{x}', '\\tag*{x}', '\\notag ', '\\nonumber ']) {
        const tex = `\\${word.slice(0, cut)}${glue}${word.slice(cut)}{x}`
        for (const isDisplay of [true, false]) {
          let made = ''
          try {
            made = texDocument([{ tex, isDisplay }], 'any', 192)
          } catch {
            continue
          }
          if (new RegExp(`\\\\${word}(?![A-Za-z])`).test(made.slice(made.indexOf('\\begin{document}')))) through++
        }
      }
    }
  }
  expect(through).toBe(0)
  // What a cleaned formula became is checked again before it is written.
  expect(texDocument([{ tex: 'a \\tag{1} = b', isDisplay: true }], 'any', 192)).toContain('a {} = b')
})

test('an axis ends for every range, however large or narrow', () => {
  for (const [lo, hi] of [[0, 1], [1e15, 1e15 + 1], [1e17, 1e17 + 16], [1e300, 1.0000000000000002e300], [0, 5e-324], [-1e308, 1e308], [Number.NaN, 1], [3, Number.POSITIVE_INFINITY]] as const) {
    const ticks = niceTicks(lo, hi)
    expect(ticks.length).toBeGreaterThan(1)
    expect(ticks.length).toBeLessThan(110)
    expect(ticks.every(Number.isFinite)).toBe(true)
  }
})

// One run of something, timed in milliseconds each time it is called.
const best = (fn: () => unknown) => () => {
  const from = performance.now()
  fn()
  return performance.now() - from
}

// Growth, not wall time: four times the input may take a few times as long, never sixteen. Measured until it
// comes out even once, ten rounds at most, keeping the best of each length: another program can only make a
// run slower, so one even round proves it, and growth by the square fails all ten.
function growsEvenly(small: () => number, large: () => number) {
  let [least, most] = [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY]
  for (let round = 0; round < 10; round++) {
    for (let i = 0; i < 3; i++) [least, most] = [Math.min(least, small()), Math.min(most, large())]
    if (most < 10 * least + 25) return
  }
  expect(`${Math.round(most)} ms for four times the text that took ${Math.round(least)} ms`).toBe('less than ten times as long')
}

test("a diagram's limits stop the reading, not the drawing", { timeoutMs: 60_000 }, () => {
  const side = (p: string, n: number) => Array.from({ length: n }, (_, i) => p + i)
  const flowOf = (n: number) => `flowchart LR\n${side('a', n).join(' & ')} --> ${side('b', n).join(' & ')}`
  const dotOf = (n: number) => `digraph { {${side('a', n).join(' ')}} -> {${side('b', n).join(' ')}} }`
  growsEvenly(best(() => parseMermaid(flowOf(150))), best(() => parseMermaid(flowOf(600))))
  growsEvenly(best(() => parseDot(dotOf(150))), best(() => parseDot(dotOf(600))))
  const flow = parseMermaid(flowOf(300))
  const dot = parseDot(dotOf(300))
  expect(flow).toMatchObject({ kind: 'other' })
  expect(dot).toMatchObject({ kind: 'other' })
  expect((flow as { why: string }).why).toMatch(/at most 160 links|at most 80 nodes/)
  // A source past the length limit isn't read at all.
  expect(parseMermaid(`graph TD\n${'A --> B\n'.repeat(5000)}`)).toMatchObject({ kind: 'other' })
  // Braces nested past reason end the reading, not the session.
  expect(parseDot(`digraph { ${'{'.repeat(5000)} a ${'}'.repeat(5000)} }`)).toMatchObject({ kind: 'other' })
})

test("a PDF page's own size, turned as shown, bounds both sides of its picture", () => {
  expect(parsePageSize('Pages: 2\nPage    2 size:  200 x 9000 pts\nPage    2 rot:   0\n', 2)).toEqual({ width: 200, height: 9000 })
  expect(parsePageSize('Page    3 size:  612 x 792 pts (letter)\nPage    3 rot:   90\n', 3)).toEqual({ width: 792, height: 612 })
  expect(parsePageSize('Page    1 size:  612 x 792 pts\n', 2)).toBeUndefined()
  expect(parsePageSize('Page    1 size:  0 x 792 pts\n', 1)).toBeUndefined()
  expect(pagePixels(612, 792, 1200, 3000)).toEqual({ width: 1200, height: 1553 })
  expect(pagePixels(612, 61200, 1200, 3000)).toEqual({ width: 30, height: 3000 })
  expect(pagePixels(61200, 612, 1200, 3000)).toEqual({ width: 1200, height: 12 })
  expect(pagePixels(1, 1e9, 1200, 3000)).toEqual({ width: 1, height: 3000 })
})

test("every picture format's size is read from its header, and too many pixels are refused", () => {
  const b = (...list: number[]) => new Uint8Array(list)
  const head = (s: string) => [...s].map(c => c.charCodeAt(0))
  expect(imageSize(b(...head('GIF89a'), 0x40, 0x01, 0xf0, 0x00), 'gif')).toEqual({ width: 320, height: 240 })
  // A JPEG: start, an APP0 segment to step over, then the frame header.
  expect(imageSize(b(0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 17, 8, 0x01, 0xe0, 0x02, 0x80, 3, 0, 0), 'jpeg')).toEqual({ width: 640, height: 480 })
  expect(imageSize(b(0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc2, 0, 17, 8, 0xea, 0x60, 0xea, 0x60, 3), 'jpeg')).toEqual({ width: 60000, height: 60000 })
  const webp = (chunk: string, rest: number[]) => b(...head('RIFF'), 0, 0, 0, 0, ...head('WEBP'), ...head(chunk), ...rest)
  expect(imageSize(webp('VP8X', [10, 0, 0, 0, 0, 0, 0, 0, 0x3f, 0x01, 0x00, 0xef, 0x00, 0x00]), 'webp')).toEqual({ width: 320, height: 240 })
  expect(imageSize(webp('VP8 ', [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x40, 0x01, 0xf0, 0x00]), 'webp')).toEqual({ width: 320, height: 240 })
  expect(imageSize(webp('VP8L', [0, 0, 0, 0, 0x2f, 0x3f, 0xc1, 0x3b, 0x00]), 'webp')).toEqual({ width: 320, height: 240 })
  expect(imageSize(b(0xff, 0xd8, 0xff), 'jpeg')).toBeUndefined()
  expect(imageSize(b(1, 2, 3), 'svg')).toBeUndefined()
  expect(tooManyPixels({ width: 4000, height: 3000 })).toBeUndefined()
  expect(tooManyPixels({ width: 100_000, height: 100_000 })).toBe('too large to draw: 100000×100000 pixels (at most 40 million, 20,000 a side)')
  expect(tooManyPixels({ width: 30_000, height: 10 })).toMatch(/too large/)
})

test('typst is handed only what this mod writes, checked in the form it is sent', () => {
  const hostile = '"); read("/etc/passwd"); #import "@preview/x": * //'
  const scene: Scene = { width: 50, height: 20, shapes: [{ kind: 'text', x: 0, y: 0, w: 50, h: 20, lines: [hostile, 'a\\"b'], size: 9, align: 'left' }] }
  expect(checkTypst(toTypst(scene, 'any'))).toEqual({ isOk: true })
  const chart = chartFromRows([['x', hostile], ['1', '2'], ['2', '3'], ['3', '4']], hostile) as Chart
  expect(checkTypst(toTypst(chartScene(chart), 'dark'))).toEqual({ isOk: true })
  expect(checkTypst('#read("/etc/passwd")')).toEqual({ isOk: false, why: 'the typst source holds "read"' })
  expect(checkTypst('#place(image("x.png"))')).toEqual({ isOk: false, why: 'the typst source holds "image"' })
  expect(checkTypst('#set page(width: "unclosed)')).toMatchObject({ isOk: false })
  expect(checkTypst('#place(dx: NaNpt, rect())')).toMatchObject({ isOk: false })
  expect(finalMath({ tex: '\\in\\label{x}put{y}', isDisplay: true })).toEqual({ isOk: true, body: '\\displaystyle \\in{}put{y}' })
})

test('a label of any length is cut quickly, and names and titles keep to their room', { timeoutMs: 60_000 }, () => {
  const chartOf = (n: number) => {
    const long = 'x'.repeat(n)
    return chartScene(chartFromRows([['x', long], ['1', '2'], ['2', '3'], ['3', '4']], long) as Chart)
  }
  growsEvenly(best(() => wrap('x'.repeat(50_000), 9, 150, 3)), best(() => wrap('x'.repeat(200_000), 9, 150, 3)))
  growsEvenly(best(() => chartOf(50_000)), best(() => chartOf(200_000)))
  const long = 'x'.repeat(100_000)
  expect(wrap(long, 9, 150, 3)[0]?.endsWith('…')).toBe(true)
  const chart = chartFromRows([['x', long], ['1', '2'], ['2', '3'], ['3', '4']], long) as Chart
  expect(describeChart(chart).length).toBeLessThan(300)
  expect(chartScene(chart).shapes.some(s => s.kind === 'text' && s.lines.some(l => l.length > 120))).toBe(false)
})

// Each awkward shape, a long text of it and one four times as long: the splitter grows with the text, not its square.
const AWKWARD = ['$$ ', '\\[ ', '$', '$x ', '![', '`a ', '{', '"', '$a', '\\( ', '](', '<!-- ', '``` ', '\\\\$', '```\n', '    $x$\n', '- ```a\n', '> ~~~\n']
for (let n = 0; n < AWKWARD.length / 3; n++) {
  const shapes = AWKWARD.slice(3 * n, 3 * n + 3)
  test(`the splitter stays even on long, awkward text: ${shapes.map(u => JSON.stringify(u)).join(' ')}`, { timeoutMs: 60_000 }, () => {
    for (const unit of shapes) {
      const text = (chars: number) => 'run ' + unit.repeat(Math.ceil(chars / unit.length))
      const small = text(8_000)
      const large = text(32_000)
      growsEvenly(best(() => splitDocument(small)), best(() => splitDocument(large)))
    }
  })
}

test('a flood of inline dollars as long as a plan may be is split in well under the time a drawing has', () => {
  // Each `$` once looked 200 characters on: two hundred thousand of them took twenty seconds.
  const from = performance.now()
  splitDocument('$a'.repeat(100_000))
  expect(performance.now() - from).toBeLessThan(3000)
})

test("a stranger's text is looked over in even time too: definitions, marks and addresses by the thousand", { timeoutMs: 60_000 }, () => {
  // The last five once copied the whole text built so far for each link, to read its last character.
  for (const unit of ['[a]: x\n', '> - [x\n', '> > > - - 1. ', 'file:/a ', '`file: ', '[a\\]\\]', 'fi![le:](a) ', '` ](file:x) ', '`<file:x> ', '` file:/x', '``a` ', '`a `` ', '<b `']) {
    const text = (n: number) => unit.repeat(Math.ceil(n / unit.length))
    // Both below the length the tab cuts at, which costs a step of its own.
    growsEvenly(best(() => splitDocument(text(15_000), { isStranger: true })), best(() => splitDocument(text(60_000), { isStranger: true })))
  }
})

test('a long run of backticks and thousands of addresses neither freeze the tab nor blow the text up', () => {
  // Each address was once fenced with a run longer than any in the text: 76 KB took 8 to 42 seconds and 160 MB.
  const text = `a ${'`'.repeat(20_000)}${' file:///tmp/x'.repeat(4000)}`
  const from = performance.now()
  const doc = splitDocument(text, { isStranger: true })
  expect(performance.now() - from).toBeLessThan(3000)
  expect(JSON.stringify(doc.parts).length).toBeLessThan(2 * text.length)
})

test('the helpers of the splitter stay even on long text', { timeoutMs: 60_000 }, () => {
  const text = (n: number) => 'run ' + '$x '.repeat(n)
  growsEvenly(best(() => estimateEm(text(1000).slice(0, 4000))), best(() => estimateEm(text(4000).slice(0, 4000))))
  growsEvenly(best(() => parseCsv(`x,y\n${text(10_000)}`)), best(() => parseCsv(`x,y\n${text(40_000)}`)))
  // A CSV of a hundred thousand rows: no spread over all of them.
  const rows = Array.from({ length: 100_000 }, (_, i) => [String(i), String(i * 2)])
  expect(chartFromRows([['x', 'y'], ...rows])).toMatchObject({ kind: 'line', dropped: ['99500 rows past the first 500'] })
})
