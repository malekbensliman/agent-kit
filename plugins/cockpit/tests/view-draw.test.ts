// What the View draws by itself: graphs laid out, functions and data as charts,
// and formulas read as text.
import { expect, test } from 'claude-code/testing'

import { layoutGraph } from '../hooks/view/arrange'
import { chartScene, dateNames, formatNumber, tickNames } from '../hooks/view/chart'
import type { Chart, ChartResult } from '../hooks/view/chart'
import { diagramScene, parseMermaid } from '../hooks/view/graph'
import type { GEdge, GGroup, GNode, Graph } from '../hooks/view/graph'
import { layoutDoc } from '../hooks/view/layout'
import type { Room } from '../hooks/view/layout'
import { toUnicode, uprightWords } from '../hooks/view/math'
import { splitDocument } from '../hooks/view/parts'
import { chartFromBlock, chartFromPlot, piTicks, prettyExpression, readExpression } from '../hooks/view/plot'
import { alongFlow, checkTypst, toTypst } from '../hooks/view/scene'
import type { Pt, Scene, Shape } from '../hooks/view/scene'

type Rect = Extract<Shape, { kind: 'rect' }>
type Line = Extract<Shape, { kind: 'line' }>
type Text = Extract<Shape, { kind: 'text' }>
const rects = (s: Scene) => s.shapes.filter((x): x is Rect => x.kind === 'rect')
const lines = (s: Scene) => s.shapes.filter((x): x is Line => x.kind === 'line')
const texts = (s: Scene) => s.shapes.filter((x): x is Text => x.kind === 'text')
const wordsOf = (s: Scene) => texts(s).map(t => t.lines.join(' '))

function drawn(source: string, lang: 'mermaid' | 'dot' = 'mermaid'): Scene {
  const made = diagramScene(lang, source)
  if ('why' in made) throw new Error(made.why)
  expect(checkTypst(toTypst(made.scene, 'dark'))).toEqual({ isOk: true })
  return made.scene
}

/** The box around the words given: the smallest rect with a stroke that holds them. */
function boxOf(s: Scene, words: string): Rect {
  const t = texts(s).find(x => x.lines.join(' ') === words)!
  const at: Pt = [t.x + t.w / 2, t.y + t.h / 2]
  return rects(s).filter(r => r.stroke && at[0] >= r.x - 1 && at[0] <= r.x + r.w + 1 && at[1] >= r.y - 1 && at[1] <= r.y + r.h + 1).sort((a, b) => a.w * a.h - b.w * b.h)[0]!
}

const holds = (outer: Rect, inner: Rect) => inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.w <= outer.x + outer.w && inner.y + inner.h <= outer.y + outer.h

// ── graphs ──

test('a group is a frame around what is in it, with its name; groups in groups too', () => {
  const s = drawn('flowchart TB\n  subgraph cloud [Google Cloud]\n    API --> DB\n    subgraph workers [Workers]\n      W1\n      W2\n    end\n    API --> W1\n    API --> W2\n  end\n  UI --> API')
  const [cloud, workers] = [boxOf(s, 'Google Cloud'), boxOf(s, 'Workers')]
  for (const id of ['API', 'DB', 'W1', 'W2']) expect([id, holds(cloud, boxOf(s, id))]).toEqual([id, true])
  expect(holds(cloud, workers)).toBe(true)
  for (const id of ['W1', 'W2']) expect(holds(workers, boxOf(s, id))).toBe(true)
  for (const id of ['API', 'DB']) expect(holds(workers, boxOf(s, id))).toBe(false)
  expect(holds(cloud, boxOf(s, 'UI'))).toBe(false)
})

test('states inside a state, their start and end, and a note', () => {
  const s = drawn('stateDiagram-v2\n  [*] --> Idle\n  Idle --> Active : start\n  state Active {\n    [*] --> Loading\n    Loading --> Ready\n  }\n  Active --> [*]\n  note right of Idle : waits for the person')
  for (const id of ['Loading', 'Ready']) expect(holds(boxOf(s, 'Active'), boxOf(s, id))).toBe(true)
  expect(wordsOf(s)).toContain('waits for the person')
  expect(wordsOf(s)).toContain('start')
})

test("a class shows its parts, an entity its keys, and a link's ends their signs", () => {
  const classes = drawn('classDiagram\n  class Animal {\n    +name: string\n    +speak() void\n  }\n  Animal <|-- Dog\n  Dog "1" *-- "4" Leg : has')
  for (const word of ['Animal', '+name: string', '+speak() void', 'Dog', 'Leg', '1', '4', 'has']) expect(wordsOf(classes)).toContain(word)
  // The parent's triangle is hollow, the whole's diamond is full.
  const closed = lines(classes).filter(l => l.isClosed)
  expect(closed.map(l => [l.pts.length, l.fill === undefined]).sort()).toEqual([[3, true], [4, false]])
  const entities = drawn('erDiagram\n  CUSTOMER ||--o{ ORDER : places\n  ORDER {\n    int id PK\n    string status\n  }')
  for (const word of ['CUSTOMER', 'ORDER', 'PK', 'id', 'int', 'status', 'string', 'places']) expect(wordsOf(entities)).toContain(word)
  // One and only one: two bars. None or more: a ring and a foot.
  expect(entities.shapes.filter(x => x.kind === 'ellipse').length).toBe(1)
})

test("a box's links to itself are one loop, with every name", () => {
  for (const dir of ['TB', 'LR']) {
    const s = drawn(`flowchart ${dir}\n  A --> A\n  A -->|on change| A\n  A -->|on error| A\n  A --> B`)
    expect(lines(s).filter(l => l.isSmooth).length).toBe(1)
    expect(texts(s).find(t => t.lines.includes('on change'))?.lines).toEqual(['on change', 'on error'])
  }
  // Its ends keep their signs, on a wider loop.
  const s = drawn('erDiagram\n  EMPLOYEE ||--o{ EMPLOYEE : manages')
  expect(s.shapes.filter(x => x.kind === 'ellipse').length).toBe(1)
  expect(wordsOf(s)).toContain('manages')
})

test('links that meet one side of a box stand apart, in the order they come from', () => {
  const s = drawn('flowchart TB\n  A --> D\n  B --> D\n  C --> D')
  const ends = lines(s).filter(l => l.flow).map(l => l.pts.at(-1)![0])
  expect([...ends].sort((a, b) => a - b)).toEqual(ends)
  for (let i = 1; i < ends.length; i++) expect(ends[i]! - ends[i - 1]!).toBeGreaterThanOrEqual(9.9)
  // A link alone on its sides is straight.
  const [only] = lines(drawn('flowchart LR\n  Start --> A[A box with a long name]')).filter(l => l.flow)
  expect(Math.abs(only!.pts[0]![1] - only!.pts.at(-1)![1])).toBeLessThan(0.01)
})

// Random graphs, the same ones each time.
function graphs(count: number, seed: number): Graph[] {
  let s = seed
  const rnd = () => ((s = (s * 1103515245 + 12345) & 0x7fffffff), s / 0x7fffffff)
  const pick = <T>(l: readonly T[]) => l[Math.floor(rnd() * l.length)]!
  const names = ['Load balancer', 'API', 'Read from cache', 'DB', 'Queue', 'Write a log line', 'Done', 'A', 'Send it to the team', 'Check on held-out data']
  const edge = (from: string, to: string): GEdge => ({ from, to, label: rnd() < 0.3 ? pick(['yes', 'no', 'HTTPS request', 'on error']) : '', line: 'solid', head: 'arrow', tail: 'none' })
  return Array.from({ length: count }, () => {
    const n = 2 + Math.floor(rnd() * 11)
    const frames: GGroup[] = rnd() < 0.45 ? Array.from({ length: 1 + Math.floor(rnd() * 3) }, (_, i) => ({ id: `g${i}`, label: `Group ${i}`, ...(i && rnd() < 0.3 ? { parent: 'g0' } : {}) })) : []
    const nodes = Array.from({ length: n }, (_, i): GNode => ({ id: `n${i}`, label: pick(names), shape: rnd() < 0.7 ? 'rect' : pick(['diamond', 'stadium', 'circle', 'cylinder', 'hexagon', 'round'] as const), ...(frames.length && rnd() < 0.6 ? { group: pick(frames).id } : {}) }))
    const isUsed = (g: GGroup) => nodes.some(x => x.group === g.id)
    const edges: GEdge[] = []
    for (let i = 1; i < n; i++) if (rnd() < 0.85) edges.push(edge(`n${Math.floor(rnd() * i)}`, `n${i}`))
    for (let k = 0; k < rnd() * 5; k++) edges.push(edge(`n${Math.floor(rnd() * n)}`, `n${Math.floor(rnd() * n)}`))
    return { kind: 'graph', dir: pick(['TB', 'LR', 'BT', 'RL'] as const), nodes, edges, groups: frames.filter(g => isUsed(g) || frames.some(o => o.parent === g.id && isUsed(o))), title: '', skipped: [] }
  })
}

test('in 150 random graphs no box covers another, no line runs through a box or a name, and nothing leaves the page', { timeoutMs: 60_000 }, () => {
  const faults: string[] = []
  graphs(150, 7).forEach((g, k) => {
    const s = layoutGraph(g)
    if ('why' in s) return void faults.push(`${k}: ${s.why}`)
    const boxes = rects(s).filter(r => r.fill === 'tint')
    const isIn = (b: Rect, [x, y]: Pt) => {
      const r = Math.max(b.r ?? 0, 1)
      return Math.hypot(Math.max(b.x + r - x, 0, x - (b.x + b.w - r)), Math.max(b.y + r - y, 0, y - (b.y + b.h - r))) < r - 0.5
    }
    boxes.forEach((p, i) => boxes.slice(i + 1).forEach(q => p.x < q.x + q.w - 0.5 && q.x < p.x + p.w - 0.5 && p.y < q.y + q.h - 0.5 && q.y < p.y + p.h - 0.5 && faults.push(`${k}: two boxes at one place`)))
    const names = texts(s).filter(t => t.paint === 'muted' && !t.isBold)
    for (const l of lines(s)) {
      if (l.pts.some(([x, y]) => x < 0 || y < 0 || x > s.width || y > s.height)) faults.push(`${k}: a line leaves the page`)
      if (!l.flow) continue
      const way = alongFlow(l.pts, l.flow)
      if (boxes.some(b => way.some(p => isIn(b, p)))) faults.push(`${k}: a line through a box`)
      if (names.some(t => way.some(([x, y]) => x > t.x + 1 && x < t.x + t.w - 3 && y > t.y + 2.5 && y < t.y + t.h - 2.5))) faults.push(`${k}: a line through a name`)
    }
    for (const t of texts(s)) if (t.x < 0 || t.y < 0 || t.x + t.w > s.width + 0.5 || t.y + t.h > s.height + 0.5) faults.push(`${k}: words leave the page`)
    const tips = lines(s).filter(l => l.isClosed && l.pts.length === 3).map(l => l.pts[0]!)
    tips.forEach((p, i) => tips.slice(i + 1).forEach(q => Math.hypot(p[0] - q[0], p[1] - q[1]) < 3 && faults.push(`${k}: two heads at one place`)))
  })
  expect(faults).toEqual([])
})

test('a diagram too wide for its room is laid out the other way, where that makes it larger', () => {
  const room: Room = { cols: 70, rows: 60, aspect: 2, cellHeight: 32, ink: 'dark', base: '/w', home: '/home/me', root: '/w' }
  const options = { hasPictures: true, allSources: false, sources: new Set<string>(), isInFlight: () => false }
  const long = ['Read the prompt', 'Look for the files', 'Write the change', 'Run every test', 'Open a pull request', 'Wait for the checks']
  const chain = (n: number) => `\`\`\`mermaid\nflowchart LR\n${long.slice(0, n).map((l, i) => `  s${i}[${l}]${i ? `\n  s${i - 1} --> s${i}` : ''}`).join('\n')}\n\`\`\`\n`
  const sizeOf = (n: number) => {
    const { items } = layoutDoc(splitDocument(chain(n)), {}, room, options)
    const item = items[0]!
    if (item.kind !== 'picture') throw new Error(item.kind)
    return item.cells
  }
  // Two boxes fit side by side, as asked; six stand one under the other.
  expect(sizeOf(2).cols).toBeGreaterThan(sizeOf(2).rows * 4)
  expect(sizeOf(6).rows).toBeGreaterThan(12)
})

// ── functions ──

const at = (formula: string, x: number) => {
  const read = readExpression(formula, ['x'])
  return typeof read === 'function' ? read({ x }) : read.why
}

test('a formula is read as people write it', () => {
  for (const [formula, x, value] of [
    ['x^2', 3, 9], ['-x^2', 3, -9], ['2x', 4, 8], ['2(x + 1)', 4, 10], ['2^3^2', 0, 512], ['x**2 + 1', 2, 5], ['x² + 3 × x', 2, 10],
    ['sin(pi/2)', 0, 1], ['ln(e)', 0, 1], ['max(x, 2)', 1, 2], ['1e3 + x', 1, 1001], ['if(x > 0, 1, 0)', 1, 1],
    ['|x - 3|', 1, 2], ['2|x|', -4, 8], ['|x| + |x - 1|', -2, 5], ['||x| - 5|', -2, 3], ['|2(|x|)|', -3, 6],
    ['√x', 9, 3], ['2√(x + 7)', 9, 8], ['x > 0 ? 1 : 0', 1, 1], ['x < 0 ? 0 : x < 1 ? x : 1', 0.5, 0.5], ['x != 3', 3, 0],
  ] as const) expect([formula, at(formula, x)]).toEqual([formula, value])
  for (const [formula, x, value] of [['exp(-x^2/2)/sqrt(2*pi)', 0, 0.398942], ['normcdf(x)', 1.96, 0.975002], ['x!', 5, 120], ['erf(x)', 1, 0.842701], ['gamma(x)', 0.5, 1.772454]] as const) expect([formula, Math.abs(Number(at(formula, x)) - value) < 1e-6]).toEqual([formula, true])
})

test('a formula that could mean two things, or is none, says why; nothing in it runs', () => {
  for (const [formula, why] of [
    ['1/2x', /^a\/bc can mean two things/], ['√x^2', /can mean two things/], ['sin x', /^sin needs its brackets/], ['x +', /ends too early/], ['', /empty/],
    ['foo(x)', /^foo has no value here/], ['constructor', /^constructor has no value/], ['__proto__', /has no value/], ['x; y', /can't be read/], ['x.y', /can't be read/], ['`x`', /can't be read/],
    ['|x', /bar is not closed/], ['x > 0 ? 1', /both its sides/], [`${'x+'.repeat(300)}x`, /longer than 500/], [`${'('.repeat(60)}x${')'.repeat(60)}`, /nested more than 40/], ['max()', /number/],
  ] as const) expect([formula.slice(0, 20), at(formula, 1)]).toEqual([formula.slice(0, 20), expect.stringMatching(why)])
})

const good = (r: ChartResult): Chart => {
  if ('why' in r) throw new Error(r.why)
  return r
}

test('a plot: its curves, its range, what is filled and marked, and its names', () => {
  const c = good(chartFromPlot('title: Normal distribution, mu = 0\nx: -4..4\nmu = 0\ny: exp(-(x - mu)^2/2)/sqrt(2*pi) "density"\nfill: -1..1 "68%"\nmark: 1.96 "95%"'))
  expect(c).toMatchObject({ kind: 'line', isFunction: true, title: 'Normal distribution, μ = 0' })
  expect(c.series.map(s => s.name)).toEqual(['density'])
  expect([c.positions?.[0], c.positions?.at(-1)]).toEqual([-4, 4])
  expect(Math.max(...c.series[0]!.values.map(v => v ?? 0)).toFixed(5)).toBe('0.39894')
  expect(wordsOf(chartScene(c))).toEqual(expect.arrayContaining(['Normal distribution, μ = 0', '68%', '95%']))
  // A curve with poles is cut there, not joined across; its axis isn't stretched to them.
  const tan = good(chartFromPlot('y = tan(x)\nx: -pi..pi'))
  expect(tan.series[0]!.values.some(v => v === null) || tan.yRange !== undefined).toBe(true)
  expect(Math.max(...(tan.yRange ?? [0]).map(Math.abs))).toBeLessThan(50)
  // A range written with pi gets its ticks in pi.
  expect(tan.xTicks?.map(t => t.name)).toEqual(['−π', '−3π/4', '−π/2', '−π/4', '0', 'π/4', 'π/2', '3π/4', 'π'])
  expect(piTicks(0, 8 * Math.PI).map(t => t.name)).toEqual(['0', 'π', '2π', '3π', '4π', '5π', '6π', '7π', '8π'])
  for (const [text, why] of [['title: x', /no function/], ['y = a*x', /^a has no value here/], [Array.from({ length: 7 }, (_, i) => `y = x + ${i}`).join('\n'), /more than 6 curves/]] as const) expect(chartFromPlot(text)).toEqual({ why: expect.stringMatching(why) })
})

test('formulas in names are written as people do', () => {
  expect(prettyExpression('exp(-x^2/2)/sqrt(2*pi)')).toBe('exp(−x²/2)/√(2·π)')
  expect(prettyExpression('2*x + 1')).toBe('2·x + 1')
})

// ── data ──

test('a chart block: its kind, its names, its unit, and rows as CSV or as a table', () => {
  const bars = good(chartFromBlock('type: bar\ntitle: Sales\nunit: $\nquarter,2024,2025\nQ1,10,12\nQ2,14,15'))
  // Years over the columns are names, not a row of numbers.
  expect(bars).toMatchObject({ kind: 'bar', title: 'Sales', unit: '$', xTitle: 'quarter' })
  expect(bars.series).toEqual([{ name: '2024', values: [10, 14] }, { name: '2025', values: [12, 15] }])
  expect(good(chartFromBlock('type: line\n| month | users |\n|---|---|\n| Jan | 1,200 |\n| Feb | 1,500 |')).series).toEqual([{ name: 'users', values: [1200, 1500] }])
  for (const [text, why] of [['type: radar\na,b\n1,2', /^a radar chart is not drawn here/], ['type: bar', /no rows/], ['type: bar\na,b\nx,y', /fewer than two rows of numbers/]] as const) expect(chartFromBlock(text)).toEqual({ why: expect.stringMatching(why) })
})

test('bars with long names lie on their side, each name whole', () => {
  const names = ['Reading the files of the project', 'Writing the change', 'Running every test there is', 'Waiting for the checks on GitHub']
  const s = chartScene(good(chartFromBlock(`type: bar\ntitle: Where the time goes\nunit: %\nstep,share\n${names.map((n, i) => `${n},${40 - i * 9}`).join('\n')}`)))
  const bars = rects(s).filter(r => r.fill === 'c0')
  expect(bars.length).toBe(4)
  // One under the other, all from one edge, each as long as its number.
  expect(new Set(bars.map(b => Math.round(b.x))).size).toBe(1)
  expect(bars.map(b => b.w)).toEqual([...bars.map(b => b.w)].sort((a, b) => b - a))
  for (const n of names) expect(wordsOf(s).join('|').replaceAll('|', ' ')).toContain(n.split(' ')[0]!)
})

test('an axis is named in one unit, with the decimals its steps need', () => {
  expect(tickNames([0, 0.05, 0.1])).toEqual(['0', '0.05', '0.10'])
  expect(tickNames([0, 5000, 10000], '$')).toEqual(['$0', '$5k', '$10k'])
  expect(tickNames([0, 500000, 1000000])).toEqual(['0', '0.5M', '1M'])
  expect(tickNames([-20000, 0, 20000], '€')).toEqual(['−€20k', '€0', '€20k'])
  expect(tickNames([0, 25, 50], '%')).toEqual(['0%', '25%', '50%'])
  expect(tickNames([12000, 12100, 12200])).toEqual(['12k', '12.1k', '12.2k'])
  // A unit that is a scale stands close to its number, and gets no second one.
  expect(tickNames([0, 5, 10], 'k')).toEqual(['0', '5k', '10k'])
  expect(tickNames([-10000, 0, 10000], '$M')).toEqual(['−$10000M', '$0', '$10000M'])
  expect(tickNames([0, 10], 'ms')).toEqual(['0 ms', '10 ms'])
  expect([formatNumber(12.5, 'k'), formatNumber(-3, '$M'), formatNumber(21, '°'), formatNumber(1200000, '€'), formatNumber(7, 'km')]).toEqual(['12.5k', '−$3M', '21°', '€1.2M', '7 km'])
  // Steps too fine for a unit are written out.
  expect(tickNames([1200001, 1200002])).toEqual(['1200001', '1200002'])
})

test('dates are named once: the year where it begins', () => {
  expect(dateNames(['2025-01', '2025-02', '2026-01'])).toEqual(['Jan 2025', 'Feb', 'Jan 2026'])
  expect(dateNames(['2025-01-05', '2025-01-12', '2025-02-02'])).toEqual(['Jan 5, 2025', 'Jan 12', 'Feb 2'])
  expect(dateNames(['a', 'b'])).toBeUndefined()
})

// ── formulas as text ──

test('which words of a formula stand upright', () => {
  expect([...uprightWords('\\text{loss}_i + \\sin(ax) + \\operatorname{softmax}(z) \\bmod n')].sort()).toEqual(['bmod', 'loss', 'mod', 'sin', 'softmax'])
  // Two letters side by side are two variables.
  expect([...uprightWords('ax + by')]).toEqual(['mod'])
})

test('a formula with no faithful form in characters has none', () => {
  // There is no lowered b and no raised π.
  for (const [tex, text] of [['x_b', undefined], ['e^{i\\pi}', undefined], ['\\int_0^1 f', '∫₀¹ f'], ['\\sum_{i=1}^n x_i', '∑ᵢ₌₁ⁿ xᵢ']] as const) expect([tex, toUnicode(tex)]).toEqual([tex, text])
})

test('kinds of diagram that are not drawn here are left to their tool', () => {
  for (const kind of ['gantt', 'mindmap', 'gitGraph', 'journey', 'timeline']) expect(parseMermaid(`${kind}\n  a`)).toMatchObject({ kind: 'other', why: expect.stringContaining(kind) })
})
