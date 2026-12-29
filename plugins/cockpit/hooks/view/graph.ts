// Diagrams: mermaid and dot, read by the mod's own parsers, laid out by its own
// layered layout (`arrange.ts`; sequences are laid out here), then painted by
// typst. No `$`.
//
// Neither mmdc nor graphviz is needed: mmdc brings a whole browser along, and
// graphviz isn't on most machines. What is drawn here is the common part of
// both languages: flowcharts, state, sequence, class and entity diagrams.
// Anything else stays as source, with a line that says which tool would draw it.
import { FONT, LIMITS, LINE, MARGIN, arrowHead, layoutGraph } from './arrange'
import type { Pt, Scene, Shape } from './scene'
import { textWidth, wrap } from './scene'

// ── the graph both languages become ──────────────────────────────────────────

export type NodeShape =
  | 'rect' | 'round' | 'stadium' | 'circle' | 'diamond' | 'hexagon' | 'cylinder' | 'subroutine'
  | 'parallelogram' | 'trapezoid' | 'flag' | 'note' | 'plain' | 'start' | 'end' | 'bar' | 'table'

/** How a link ends. The last four are how many an entity diagram allows: one, one or none, one or more, any number. */
export type Head = 'arrow' | 'none' | 'circle' | 'cross' | 'open' | 'triangle' | 'diamond' | 'hollow' | 'one' | 'maybe' | 'many' | 'any'

/** `group` is the id of the frame it stands in; `table` is what a class or an entity lists under its name, in rows of cells. */
export type GNode = { id: string; label: string; shape: NodeShape; group?: string; table?: { kind: string; sections: string[][][] } }
/** A frame around nodes and other frames: a mermaid subgraph, a dot cluster, a state that holds others. A link can end at one. */
export type GGroup = { id: string; label: string; parent?: string; dir?: Direction }
/** `atFrom` and `atTo` are words at its two ends, as a class diagram's counts. */
export type GEdge = { from: string; to: string; label: string; line: 'solid' | 'dotted' | 'thick'; head: Head; tail: Head; atFrom?: string; atTo?: string }
export type Direction = 'TB' | 'BT' | 'LR' | 'RL'

export type Graph = { kind: 'graph'; dir: Direction; nodes: GNode[]; edges: GEdge[]; groups?: GGroup[]; title: string; skipped: string[] }

export type SeqActor = { id: string; label: string }
export type SeqRow =
  | { kind: 'message'; from: string; to: string; text: string; line: 'solid' | 'dotted'; head: Head; tail: Head }
  | { kind: 'note'; over: string[]; side: 'left' | 'right' | 'over'; text: string }
  | { kind: 'open'; label: string; text: string }
  | { kind: 'else'; label: string; text: string }
  | { kind: 'close' }

export type Sequence = { kind: 'sequence'; actors: SeqActor[]; rows: SeqRow[]; isNumbered: boolean; skipped: string[] }

/** What a diagram's source became: something to draw, or why not. */
export type Diagram = Graph | Sequence | { kind: 'other'; why: string; tool?: string }

/** The longest diagram source read: past it, it stays as source. */
export const MAX_SOURCE = 20_000

// Thrown while reading, the moment a limit is passed: nothing past it is built,
// so `a0 & … & a2999 --> b0 & … & b2999` costs a few names, not nine million links.
class TooMany extends Error {
  constructor(readonly why: string) {
    super(why)
  }
}
const atMost = (n: number, what: string) => new TooMany(`past ${n} ${what}: at most ${n} ${what} are drawn`)

function guarded(source: string, read: () => Diagram): Diagram {
  if (source.length > MAX_SOURCE) return { kind: 'other', why: `longer than ${MAX_SOURCE.toLocaleString('en-US')} characters: diagrams up to that are drawn` }
  try {
    return read()
  } catch (error) {
    if (error instanceof TooMany) return { kind: 'other', why: error.why }
    throw error
  }
}

const MERMAID_ONLY = 'mmdc (mermaid-cli)'

/** Which node stands in which frame, as the source opens and closes them. */
class Frames {
  readonly all: GGroup[] = []
  private readonly open: (string | undefined)[] = []

  constructor(private readonly nodes: Map<string, GNode>) {}

  get here(): GGroup | undefined {
    const id = this.open.at(-1)
    return id === undefined ? undefined : this.all.find(g => g.id === id)
  }

  enter(id: string, label: string) {
    if (this.all.length >= LIMITS.nodes) throw atMost(LIMITS.nodes, 'groups')
    if (!this.all.some(g => g.id === id)) this.all.push({ id, label, parent: this.here?.id })
    this.open.push(id)
  }

  /** Braces that frame nothing: what is in them stands where they do. */
  pass() {
    this.open.push(this.open.at(-1))
  }

  leave() {
    this.open.pop()
  }

  /** Named here, a node stands here, unless a frame that isn't around this one has it. */
  stand(ids: readonly string[]) {
    const here = this.here
    if (!here) return
    for (const id of ids) {
      const node = this.nodes.get(id)
      if (node && (node.group === undefined || this.isWithin(here, node.group))) node.group = here.id
    }
  }

  private isWithin(inner: GGroup, outer: string): boolean {
    for (let at: GGroup | undefined = inner; at; at = this.all.find(g => g.id === at?.parent)) if (at.id === outer) return true
    return false
  }

  /** Nodes and frames as they are drawn: an empty frame is a node of its own, and a node with a frame's name meant the frame. */
  settle(): { nodes: GNode[]; groups: GGroup[] } {
    const ids = new Set(this.all.map(g => g.id))
    const real = [...this.nodes.values()].filter(n => !ids.has(n.id))
    const kept: GGroup[] = []
    // A frame's own frames come after it: from the last on, each knows what it holds.
    for (const g of [...this.all].reverse()) {
      if (real.some(n => n.group === g.id) || kept.some(o => o.parent === g.id)) kept.unshift(g)
      else real.push({ id: g.id, label: g.label || g.id, shape: 'rect', group: g.parent })
    }
    if (real.length > LIMITS.nodes) throw atMost(LIMITS.nodes, 'nodes')
    return { nodes: real, groups: kept }
  }
}

// Words from a label, as plain text: HTML breaks are line breaks, other tags go.
function labelText(raw: string): string {
  return raw
    .replace(/^"([\s\S]*)"$/, '$1')
    .replace(/^`([\s\S]*)`$/, '$1')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/#quot;/g, '"')
    .replace(/#amp;/g, '&')
    .replace(/\*\*|__/g, '')
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g, ' ')
    .split('\n')
    .map(l => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join('\n')
}

// ── mermaid ──────────────────────────────────────────────────────────────────

/** A mermaid diagram's kind, from its first line, and the lines after it. */
export function mermaidKind(source: string): { kind: string; header: string; lines: string[] } {
  const lines = source
    .replace(/\r/g, '')
    .split('\n')
    .map(l => l.replace(/%%.*$/, '').trim())
    .filter(l => l && !l.startsWith('---') && !/^(title|accTitle|accDescr)\b/.test(l))
  // A front-matter block (`---` … `---`) holds config, not the diagram.
  const header = lines[0] ?? ''
  return { kind: (/^([A-Za-z][A-Za-z0-9-]*)/.exec(header)?.[1] ?? '').toLowerCase(), header, lines: lines.slice(1) }
}

export function parseMermaid(source: string): Diagram {
  return guarded(source, () => readMermaid(source))
}

function readMermaid(source: string): Diagram {
  const front = /^\s*---[\s\S]*?\n---\s*\n/.exec(source)
  const body = front ? source.slice(front[0].length) : source
  const titled = /^\s*title\s*:?\s*(.+)$/m.exec(front?.[0] ?? '')
  const { kind, header, lines } = mermaidKind(body)
  if (kind === 'graph' || kind === 'flowchart') return parseFlowchart(header, lines, titled?.[1] ?? '')
  if (kind === 'statediagram' || kind === 'statediagram-v2') return parseState(lines)
  if (kind === 'sequencediagram') return parseSequence(lines)
  if (kind === 'classdiagram' || kind === 'classdiagram-v2') return parseClasses(lines)
  if (kind === 'erdiagram') return parseEntities(lines)
  if (!kind) return { kind: 'other', why: 'an empty mermaid diagram' }
  return { kind: 'other', why: `a mermaid ${header.split(/\s/)[0]} isn't drawn here`, tool: MERMAID_ONLY }
}

const DIRECTIONS: Record<string, Direction> = { TB: 'TB', TD: 'TB', BT: 'BT', LR: 'LR', RL: 'RL' }

// The bracket pairs a flowchart node's text sits in, longest first.
const SHAPES: [open: string, close: string, shape: NodeShape][] = [
  ['(((', ')))', 'circle'],
  ['((', '))', 'circle'],
  ['([', '])', 'stadium'],
  ['[[', ']]', 'subroutine'],
  ['[(', ')]', 'cylinder'],
  ['{{', '}}', 'hexagon'],
  ['[/', '/]', 'parallelogram'],
  ['[\\', '\\]', 'parallelogram'],
  ['[/', '\\]', 'trapezoid'],
  ['[\\', '/]', 'trapezoid'],
  ['(', ')', 'round'],
  ['[', ']', 'rect'],
  ['{', '}', 'diamond'],
  ['>', ']', 'flag'],
]

type Scan = { text: string; at: number }

const ID = /^[\p{L}\p{N}_]+(?:[.-][\p{L}\p{N}_]+)*/u

function readNodeRef(s: Scan, nodes: Map<string, GNode>): string | undefined {
  const rest = s.text.slice(s.at)
  const id = ID.exec(rest)?.[0]
  if (!id) return undefined
  s.at += id.length
  if (!nodes.has(id) && nodes.size >= LIMITS.nodes) throw atMost(LIMITS.nodes, 'nodes')
  const node = nodes.get(id) ?? { id, label: id, shape: 'rect' as NodeShape }
  nodes.set(id, node)
  // The newer `A@{ shape: …, label: "…" }` form: its label only.
  if (s.text.startsWith('@{', s.at)) {
    const end = s.text.indexOf('}', s.at)
    const inner = s.text.slice(s.at + 2, end < 0 ? undefined : end)
    const label = /label\s*:\s*"([^"]*)"/.exec(inner)?.[1]
    if (label) node.label = labelText(label)
    s.at = end < 0 ? s.text.length : end + 1
    return id
  }
  for (const [open, close, shape] of SHAPES) {
    if (!s.text.startsWith(open, s.at)) continue
    const start = s.at + open.length
    let end: number
    if (s.text[start] === '"') {
      const q = s.text.indexOf('"', start + 1)
      end = q < 0 ? -1 : s.text.indexOf(close, q + 1)
    } else end = s.text.indexOf(close, start)
    if (end < 0) continue
    node.label = labelText(s.text.slice(start, end)) || id
    node.shape = shape
    s.at = end + close.length
    break
  }
  // A class attached with `:::name` changes nothing drawn here.
  const cls = /^:::[\w-]+/.exec(s.text.slice(s.at))
  if (cls) s.at += cls[0].length
  return id
}

type Link = { label: string; line: GEdge['line']; head: Head; tail: Head } | undefined

function headOf(ch: string | undefined): Head {
  return ch === '>' || ch === '<' ? 'arrow' : ch === 'o' ? 'circle' : ch === 'x' ? 'cross' : 'none'
}

function readLink(s: Scan): Link {
  const rest = s.text.slice(s.at)
  // `-- text -->`, `== text ==>`, `-. text .->`
  const labelled = /^\s*([<ox]?)(--|==|-\.)\s+(.+?)\s+(-{2,}|={2,}|\.+-)([>ox]?)(?=\s|[\p{L}\p{N}_]|$)/u.exec(rest)
  if (labelled && !/^[-=.>]/.test(labelled[3] ?? '')) {
    s.at += labelled[0].length
    const body = `${labelled[2]}${labelled[4]}`
    return { label: labelText(labelled[3] ?? ''), line: lineOf(body), head: headOf(labelled[5]), tail: headOf(labelled[1]) }
  }
  // `--o` and `--x` end a link only before a space or a `|`: in `--oB`, `oB` is a node.
  const plain = /^\s*([<ox]?)(-{2,}|={2,}|-\.+-|~{3,})(>|[ox](?=[\s|]|$))?(?:\s*\|([^|]*)\|)?/.exec(rest)
  if (!plain) return undefined
  s.at += plain[0].length
  const body = plain[2] ?? ''
  if (body.startsWith('~')) return { label: '', line: 'solid', head: 'none', tail: 'none' }
  return { label: labelText(plain[4] ?? ''), line: lineOf(body), head: headOf(plain[3]), tail: headOf(plain[1]) }
}

const lineOf = (body: string): GEdge['line'] => (body.includes('=') ? 'thick' : body.includes('.') ? 'dotted' : 'solid')

// Statements on a line, split at `;` outside brackets and quotes.
function statements(line: string): string[] {
  const out: string[] = []
  let depth = 0
  let isQuoted = false
  let start = 0
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (ch === '"') isQuoted = !isQuoted
    else if (!isQuoted && '[({'.includes(ch ?? '')) depth++
    else if (!isQuoted && '])}'.includes(ch ?? '')) depth = Math.max(0, depth - 1)
    else if (!isQuoted && depth === 0 && ch === ';') {
      out.push(line.slice(start, i))
      start = i + 1
    }
  }
  out.push(line.slice(start))
  return out.map(s => s.trim()).filter(Boolean)
}

function parseFlowchart(header: string, lines: string[], title: string): Diagram {
  const dir = DIRECTIONS[(/^\S+\s+(\w+)/.exec(header)?.[1] ?? 'TB').toUpperCase()] ?? 'TB'
  const nodes = new Map<string, GNode>()
  const edges: GEdge[] = []
  const frames = new Frames(nodes)
  const rest = /^\S+\s+\w+\s*;?\s*(.*)$/.exec(header)?.[1]
  for (const line of rest ? [rest, ...lines] : lines) {
    for (const stmt of statements(line)) {
      if (/^(classDef|class|style|linkStyle|click)\b/.test(stmt)) continue
      const direction = /^direction\s+(\w+)$/.exec(stmt)
      if (direction) {
        if (frames.here) frames.here.dir = DIRECTIONS[(direction[1] ?? '').toUpperCase()] ?? frames.here.dir
        continue
      }
      // `subgraph id [Name]`, `subgraph "Name"`, `subgraph Name`.
      const frame = /^subgraph\b\s*(?:([\p{L}\p{N}_.-]+)\s*\[(.*)\]|(.*))$/u.exec(stmt)
      if (frame) {
        const label = labelText(frame[2] ?? frame[3] ?? '')
        frames.enter(frame[1] ?? (label || `__frame${frames.all.length}`), label)
        continue
      }
      if (stmt === 'end') {
        frames.leave()
        continue
      }
      const s: Scan = { text: stmt, at: 0 }
      let left = readGroup(s, nodes)
      frames.stand(left)
      while (left.length) {
        const link = readLink(s)
        if (!link) break
        const right = readGroup(s, nodes)
        if (!right.length) break
        frames.stand(right)
        if (edges.length + left.length * right.length > LIMITS.edges) throw atMost(LIMITS.edges, 'links')
        for (const from of left) for (const to of right) edges.push({ from, to, ...link })
        left = right
      }
    }
  }
  const settled = frames.settle()
  if (!settled.nodes.length) return { kind: 'other', why: 'a flowchart with no nodes' }
  return { kind: 'graph', dir, ...settled, edges, title: labelText(title), skipped: [] }
}

// `A & B`: several nodes on one side of a link.
function readGroup(s: Scan, nodes: Map<string, GNode>): string[] {
  const out: string[] = []
  for (;;) {
    s.at += /^\s*/.exec(s.text.slice(s.at))?.[0].length ?? 0
    const id = readNodeRef(s, nodes)
    if (!id) break
    out.push(id)
    const amp = /^\s*&\s*/.exec(s.text.slice(s.at))
    if (!amp) break
    s.at += amp[0].length
  }
  return out
}

function parseState(lines: string[]): Diagram {
  const nodes = new Map<string, GNode>()
  const edges: GEdge[] = []
  const frames = new Frames(nodes)
  let dir: Direction = 'TB'
  /** A note being read, and what it is about. */
  let note: { of: string; lines: string[] } | undefined
  const node = (raw: string, isTarget: boolean): string => {
    const id = raw === '[*]' ? `${isTarget ? '__end' : '__start'}${frames.here?.id ?? ''}` : raw
    if (!nodes.has(id)) nodes.set(id, raw === '[*]' ? { id, label: '', shape: isTarget ? 'end' : 'start' } : { id, label: id, shape: 'round' })
    if (nodes.size > LIMITS.nodes) throw atMost(LIMITS.nodes, 'nodes')
    frames.stand([id])
    return id
  }
  // A note hangs on its state by a dashed line.
  const pin = (of: string, text: string) => {
    const id = `__note${nodes.size}`
    nodes.set(node(id, false), { id, label: labelText(text), shape: 'note', group: frames.here?.id })
    edges.push({ from: node(of, false), to: id, label: '', line: 'dotted', head: 'none', tail: 'none' })
  }
  for (const line of lines) {
    if (note) {
      if (/^end note$/i.test(line)) {
        pin(note.of, note.lines.join('\n'))
        note = undefined
      } else note.lines.push(line)
      continue
    }
    const noted = /^note\s+(?:left|right)\s+of\s+([\p{L}\p{N}_]+)\s*(?::\s*(.*))?$/iu.exec(line)
    if (noted) {
      if (noted[2]) pin(noted[1] ?? '', noted[2])
      else note = { of: noted[1] ?? '', lines: [] }
      continue
    }
    const direction = /^direction\s+(\w+)/.exec(line)
    if (direction) {
      const way = DIRECTIONS[(direction[1] ?? '').toUpperCase()]
      if (frames.here) frames.here.dir = way ?? frames.here.dir
      else dir = way ?? dir
      continue
    }
    if (line === '}') {
      frames.leave()
      continue
    }
    if (line === '--' || /^(classDef|class|style)\b/.test(line)) continue
    const composite = /^state\s+(?:"([^"]+)"\s+as\s+)?([\p{L}\p{N}_]+)\s*\{$/u.exec(line)
    if (composite) {
      const id = composite[2] ?? ''
      const named = nodes.get(id)?.label
      frames.enter(id, composite[1] ? labelText(composite[1]) : (named ?? id))
      continue
    }
    const named = /^state\s+"([^"]+)"\s+as\s+([\p{L}\p{N}_]+)$/u.exec(line)
    if (named) {
      ;(nodes.get(node(named[2] ?? '', false)) as GNode).label = labelText(named[1] ?? '')
      continue
    }
    const special = /^state\s+([\p{L}\p{N}_]+)\s+<<(choice|fork|join)>>$/u.exec(line)
    if (special) {
      const n = nodes.get(node(special[1] ?? '', false)) as GNode
      n.shape = special[2] === 'choice' ? 'diamond' : 'bar'
      n.label = ''
      continue
    }
    const edge = /^(\[\*\]|[\p{L}\p{N}_]+)\s*-->\s*(\[\*\]|[\p{L}\p{N}_]+)\s*(?::\s*(.*))?$/u.exec(line)
    if (edge) {
      edges.push({ from: node(edge[1] ?? '', false), to: node(edge[2] ?? '', true), label: labelText(edge[3] ?? ''), line: 'solid', head: 'arrow', tail: 'none' })
      if (edges.length > LIMITS.edges) throw atMost(LIMITS.edges, 'links')
      continue
    }
    const described = /^([\p{L}\p{N}_]+)\s*:\s*(.+)$/u.exec(line)
    if (described) {
      const n = nodes.get(node(described[1] ?? '', false)) as GNode
      n.label = n.label === n.id ? `${n.id}\n${labelText(described[2] ?? '')}` : `${n.label}\n${labelText(described[2] ?? '')}`
      continue
    }
    const lone = /^([\p{L}\p{N}_]+)$/u.exec(line)
    if (lone) node(lone[1] ?? '', false)
  }
  const settled = frames.settle()
  if (!settled.nodes.length) return { kind: 'other', why: 'a state diagram with no states' }
  return { kind: 'graph', dir, ...settled, edges, title: '', skipped: [] }
}

const SEQ_ARROWS: [token: string, line: 'solid' | 'dotted', head: Head, tail: Head][] = [
  ['<<-->>', 'dotted', 'arrow', 'arrow'],
  ['<<->>', 'solid', 'arrow', 'arrow'],
  ['-->>', 'dotted', 'arrow', 'none'],
  ['->>', 'solid', 'arrow', 'none'],
  ['--x', 'dotted', 'cross', 'none'],
  ['-x', 'solid', 'cross', 'none'],
  ['--)', 'dotted', 'open', 'none'],
  ['-)', 'solid', 'open', 'none'],
  ['-->', 'dotted', 'none', 'none'],
  ['->', 'solid', 'none', 'none'],
]

function parseSequence(lines: string[]): Diagram {
  const actors = new Map<string, SeqActor>()
  const rows: SeqRow[] = []
  const skipped = new Set<string>()
  let unread = 0
  let isNumbered = false
  const actor = (id: string) => {
    const key = id.trim()
    if (!actors.has(key)) actors.set(key, { id: key, label: key })
    if (actors.size > LIMITS.participants) throw atMost(LIMITS.participants, 'participants')
    return key
  }
  for (const line of lines) {
    if (rows.length > LIMITS.rows) throw atMost(LIMITS.rows, 'rows')
    if (line === 'autonumber' || line.startsWith('autonumber ')) {
      isNumbered = true
      continue
    }
    const who = /^(participant|actor)\s+(.+?)(?:\s+as\s+(.+))?$/.exec(line)
    if (who) {
      const id = actor((who[2] ?? '').replace(/^"|"$/g, ''))
      if (who[3]) (actors.get(id) as SeqActor).label = labelText(who[3])
      continue
    }
    const note = /^note\s+(left of|right of|over)\s+([^:]+):\s*(.*)$/i.exec(line)
    if (note) {
      const over = (note[2] ?? '').split(',').map(a => actor(a))
      rows.push({ kind: 'note', over, side: (note[1] ?? '').startsWith('left') ? 'left' : (note[1] ?? '').startsWith('right') ? 'right' : 'over', text: labelText(note[3] ?? '') })
      continue
    }
    const block = /^(loop|alt|opt|par|critical|break|rect)\b\s*(.*)$/.exec(line)
    if (block) {
      rows.push({ kind: 'open', label: block[1] === 'rect' ? '' : (block[1] ?? ''), text: block[1] === 'rect' ? '' : labelText(block[2] ?? '') })
      continue
    }
    const branch = /^(else|and|option)\b\s*(.*)$/.exec(line)
    if (branch) {
      rows.push({ kind: 'else', label: branch[1] ?? '', text: labelText(branch[2] ?? '') })
      continue
    }
    if (line === 'end') {
      rows.push({ kind: 'close' })
      continue
    }
    if (/^(activate|deactivate|destroy|create|box|links?|properties|details)\b/.test(line)) {
      if (/^box\b/.test(line)) skipped.add('boxes around participants')
      continue
    }
    const at = line.indexOf(':')
    const head = at < 0 ? line : line.slice(0, at)
    let matched = false
    for (const [token, kind, h, t] of SEQ_ARROWS) {
      const i = head.indexOf(token)
      if (i <= 0) continue
      const from = head.slice(0, i).trim()
      const to = head.slice(i + token.length).trim().replace(/^[+-]/, '').trim()
      if (!from || !to || /\s/.test(from)) continue
      rows.push({ kind: 'message', from: actor(from), to: actor(to), text: labelText(at < 0 ? '' : line.slice(at + 1)), line: kind, head: h, tail: t })
      matched = true
      break
    }
    if (!matched && line !== 'end') unread++
  }
  // Said with their number, as a sentence of its own.
  if (unread) skipped.add(`${unread} line${unread === 1 ? '' : 's'} could not be read`)
  if (!actors.size) return { kind: 'other', why: 'a sequence diagram with no participants' }
  return { kind: 'sequence', actors: [...actors.values()], rows, isNumbered, skipped: [...skipped] }
}

// ── dot ──────────────────────────────────────────────────────────────────────

type DotToken = { kind: 'id' | 'punct'; text: string; isQuoted?: boolean }

function dotTokens(source: string): DotToken[] {
  const out: DotToken[] = []
  let i = 0
  const s = source.replace(/\r/g, '')
  while (i < s.length) {
    const ch = s[i] as string
    if (/\s/.test(ch)) i++
    else if (s.startsWith('//', i) || (ch === '#' && (i === 0 || s[i - 1] === '\n'))) i = s.indexOf('\n', i) < 0 ? s.length : s.indexOf('\n', i)
    else if (s.startsWith('/*', i)) i = s.indexOf('*/', i) < 0 ? s.length : s.indexOf('*/', i) + 2
    else if (s.startsWith('->', i) || s.startsWith('--', i)) {
      out.push({ kind: 'punct', text: s.slice(i, i + 2) })
      i += 2
    } else if ('{}[]=;,:'.includes(ch)) {
      out.push({ kind: 'punct', text: ch })
      i++
    } else if (ch === '"') {
      let text = ''
      i++
      while (i < s.length && s[i] !== '"') {
        if (s[i] === '\\' && i + 1 < s.length) {
          const next = s[i + 1] as string
          text += next === 'n' || next === 'l' || next === 'r' ? '\n' : next === '"' ? '"' : `\\${next}`
          i += 2
        } else text += s[i++]
      }
      i++
      // `"a" + "b"` is one string.
      const last = out.at(-1)
      if (last?.kind === 'id' && last.isQuoted && out.at(-2)?.text === '+') {
        out.pop()
        ;(out.at(-1) as DotToken).text += text
      } else out.push({ kind: 'id', text, isQuoted: true })
    } else if (ch === '<') {
      let depth = 0
      const start = i
      for (; i < s.length; i++) {
        if (s[i] === '<') depth++
        else if (s[i] === '>' && --depth === 0) break
      }
      out.push({ kind: 'id', text: labelText(s.slice(start + 1, i)), isQuoted: true })
      i++
    } else if (ch === '+') {
      out.push({ kind: 'punct', text: '+' })
      i++
    } else {
      const word = /^[\p{L}\p{N}_.\-]+/u.exec(s.slice(i))?.[0]
      if (!word) {
        i++
        continue
      }
      out.push({ kind: 'id', text: word })
      i += word.length
    }
  }
  return out
}

const DOT_SHAPES: Record<string, NodeShape> = {
  box: 'rect', rect: 'rect', rectangle: 'rect', square: 'rect', record: 'rect', Mrecord: 'round', ellipse: 'stadium', oval: 'stadium',
  circle: 'circle', doublecircle: 'circle', point: 'start', diamond: 'diamond', hexagon: 'hexagon', cylinder: 'cylinder', note: 'note',
  plaintext: 'plain', plain: 'plain', none: 'plain', parallelogram: 'parallelogram', trapezium: 'trapezoid', invtrapezium: 'trapezoid',
  house: 'rect', invhouse: 'rect', component: 'subroutine', tab: 'rect', folder: 'rect', box3d: 'rect', octagon: 'hexagon', egg: 'stadium',
}

export function parseDot(source: string): Diagram {
  return guarded(source, () => readDot(source))
}

function readDot(source: string): Diagram {
  const t = dotTokens(source)
  let i = 0
  if (t[i]?.text.toLowerCase() === 'strict') i++
  const kind = t[i]?.text.toLowerCase()
  if (kind !== 'graph' && kind !== 'digraph') return { kind: 'other', why: 'dot source that is neither a graph nor a digraph', tool: 'graphviz (dot)' }
  const isDirected = kind === 'digraph'
  i++
  let title = ''
  if (t[i]?.kind === 'id') title = t[i++]?.text ?? ''
  if (t[i]?.text !== '{') return { kind: 'other', why: 'dot source with no { … } body', tool: 'graphviz (dot)' }
  const nodes = new Map<string, GNode>()
  const edges: GEdge[] = []
  const frames = new Frames(nodes)
  let dir: Direction = 'TB'
  let nodeDefaults: Record<string, string> = {}
  let edgeDefaults: Record<string, string> = {}

  const attrs = (): Record<string, string> => {
    const out: Record<string, string> = {}
    while (t[i]?.text === '[') {
      i++
      while (i < t.length && t[i]?.text !== ']') {
        const key = t[i]?.text ?? ''
        if (t[i + 1]?.text === '=') {
          out[key] = t[i + 2]?.text ?? ''
          i += 3
        } else i++
        if (t[i]?.text === ',' || t[i]?.text === ';') i++
      }
      i++
    }
    return out
  }
  const ensure = (id: string, given: Record<string, string> = {}) => {
    const had = nodes.get(id)
    if (!had && nodes.size >= LIMITS.nodes) throw atMost(LIMITS.nodes, 'nodes')
    // Defaults dress a node once, when it is first named; later mentions change only what they say.
    const a = had ? given : { ...nodeDefaults, ...given }
    const label = a.label !== undefined ? labelText(a.label.replace(/\\N/g, id)) : had?.label ?? id
    const shape = a.shape ? (DOT_SHAPES[a.shape] ?? 'rect') : had?.shape ?? 'stadium'
    const style = a.style ?? ''
    nodes.set(id, { id, label: shape === 'start' ? '' : recordLabel(label, a.shape), shape: style.includes('invis') ? 'plain' : shape, group: had?.group })
    frames.stand([id])
    return id
  }
  // A list of node ids: one id, or a `{ … }` group of them.
  const operand = (): string[] => {
    let name = ''
    if (t[i]?.text === 'subgraph') {
      i++
      if (t[i]?.kind === 'id') name = t[i++]?.text ?? ''
    }
    if (t[i]?.text === '{') {
      i++
      // Graphviz frames only what is called a cluster.
      if (/^cluster/i.test(name)) frames.enter(name, '')
      else frames.pass()
      const members = block()
      frames.leave()
      return members
    }
    if (t[i]?.kind !== 'id') return []
    const id = t[i++]?.text ?? ''
    if (t[i]?.text === ':') i += t[i + 2]?.text === ':' ? 4 : 2
    return [ensure(id)]
  }
  let depth = 0
  // A block's name: its cluster's, or at the outermost the graph's.
  const named = (raw: string) => {
    if (frames.here) frames.here.label = labelText(raw)
    else if (depth === 1) title = labelText(raw)
  }
  const block = (): string[] => {
    // Braces in braces, each a call: past 64 the reading ends, not the session.
    if (++depth > 64) throw new TooMany('braces nested past 64 levels')
    const members: string[] = []
    // What a block sets for its nodes and links holds in that block only.
    const defaults = [nodeDefaults, edgeDefaults] as const
    while (i < t.length && t[i]?.text !== '}') {
      const word = t[i]?.text ?? ''
      if (t[i]?.text === ';' || t[i]?.text === ',') {
        i++
        continue
      }
      if ((word === 'graph' || word === 'node' || word === 'edge') && t[i + 1]?.text === '[') {
        i++
        const a = attrs()
        if (word === 'node') nodeDefaults = { ...nodeDefaults, ...a }
        else if (word === 'edge') edgeDefaults = { ...edgeDefaults, ...a }
        else {
          if (a.rankdir) dir = DIRECTIONS[a.rankdir.toUpperCase()] ?? dir
          if (a.label !== undefined) named(a.label)
        }
        continue
      }
      if (t[i]?.kind === 'id' && t[i + 1]?.text === '=') {
        if (word === 'rankdir') dir = DIRECTIONS[(t[i + 2]?.text ?? '').toUpperCase()] ?? dir
        else if (word === 'label') named(t[i + 2]?.text ?? '')
        i += 3
        continue
      }
      let left = operand()
      if (!left.length) {
        i++
        continue
      }
      members.push(...left)
      const chain: string[][] = [left]
      while (t[i]?.text === '->' || t[i]?.text === '--') {
        i++
        const right = operand()
        members.push(...right)
        chain.push(right)
        left = right
      }
      const a = { ...edgeDefaults, ...attrs() }
      if (chain.length === 1) {
        if (Object.keys(a).length) for (const id of left) ensure(id, a)
        continue
      }
      const style = a.style ?? ''
      if (style.includes('invis')) continue
      const forward: Head = a.arrowhead === 'none' ? 'none' : a.arrowhead === 'dot' || a.arrowhead === 'odot' ? 'circle' : a.arrowhead === 'vee' || a.arrowhead === 'open' ? 'open' : 'arrow'
      const both = a.dir === 'both'
      const back = a.dir === 'back'
      const none = a.dir === 'none' || !isDirected
      const links = chain.slice(1).reduce((sum, right, k) => sum + right.length * (chain[k]?.length ?? 0), 0)
      if (edges.length + links > LIMITS.edges) throw atMost(LIMITS.edges, 'links')
      for (let k = 0; k + 1 < chain.length; k++) {
        for (const from of chain[k] ?? []) {
          for (const to of chain[k + 1] ?? []) {
            edges.push({
              from,
              to,
              label: labelText(a.label ?? a.xlabel ?? ''),
              line: style.includes('dotted') || style.includes('dashed') ? 'dotted' : style.includes('bold') ? 'thick' : 'solid',
              head: none || back ? 'none' : forward,
              tail: both || back ? 'arrow' : 'none',
            })
          }
        }
      }
    }
    i++
    depth--
    ;[nodeDefaults, edgeDefaults] = defaults
    return members
  }
  i++
  block()
  const settled = frames.settle()
  if (!settled.nodes.length) return { kind: 'other', why: 'a dot graph with no nodes' }
  return { kind: 'graph', dir, ...settled, edges, title: labelText(title.replace(/^(G|graph)$/i, '')), skipped: [] }
}

// A record's fields `a|b|{c|d}` read as lines.
function recordLabel(label: string, shape: string | undefined): string {
  if (shape !== 'record' && shape !== 'Mrecord') return label
  return label.replace(/<[^>]*>/g, '').replace(/[{}]/g, '').split('|').map(f => f.trim()).filter(Boolean).join('\n')
}

// ── mermaid's classes and entities: boxes that list what they hold ───────────

/** The most lines a class or an entity shows; the last says how many more there are. */
const TABLE_ROWS = 24

function capped(rows: string[][]): string[][] {
  return rows.length > TABLE_ROWS ? [...rows.slice(0, TABLE_ROWS - 1), [`… ${rows.length - TABLE_ROWS + 1} more`]] : rows
}

const THING = '(?:[\\p{L}\\p{N}_][\\p{L}\\p{N}_.-]*(?:~[^~]+~)?|`[^`]+`|"[^"]+")'
const thingName = (raw: string) => labelText(raw.replace(/^[`"]|[`"]$/g, '').replace(/~([^~]*)~/g, '‹$1›'))

const CLASS_ENDS: Record<string, Head> = { '<|': 'triangle', '|>': 'triangle', '*': 'diamond', o: 'hollow', '<': 'arrow', '>': 'arrow' }
const CLASS_LINK = new RegExp(`^(${THING})\\s*(?:"([^"]*)")?\\s*(<\\||\\*|o(?=[-.])|<)?(--|\\.\\.)(\\|>|\\*|o(?=[\\s"])|>)?\\s*(?:"([^"]*)")?\\s*(${THING})\\s*(?::\\s*(.*))?$`, 'u')

function parseClasses(lines: string[]): Diagram {
  const nodes = new Map<string, GNode>()
  const edges: GEdge[] = []
  const frames = new Frames(nodes)
  const members = new Map<string, { kind: string; fields: string[]; methods: string[] }>()
  let dir: Direction = 'TB'
  let open: string | undefined
  const thing = (raw: string): string => {
    const id = thingName(raw)
    if (!nodes.has(id)) nodes.set(id, { id, label: id, shape: 'table' })
    if (nodes.size > LIMITS.nodes) throw atMost(LIMITS.nodes, 'nodes')
    if (!members.has(id)) members.set(id, { kind: '', fields: [], methods: [] })
    frames.stand([id])
    return id
  }
  const hold = (id: string, raw: string) => {
    const kind = /^<<(.+)>>$/.exec(raw)
    const m = members.get(id)!
    // `*` and `$` at the end say abstract and static: marks of the source, not of the name.
    if (kind) m.kind = labelText(kind[1] ?? '')
    else (raw.includes('(') ? m.methods : m.fields).push(thingName(raw.replace(/[*$]$/, '')))
  }
  for (const line of lines) {
    if (open !== undefined) {
      if (line === '}') open = undefined
      else hold(open, line)
      continue
    }
    const direction = /^direction\s+(\w+)$/.exec(line)
    if (direction) dir = DIRECTIONS[(direction[1] ?? '').toUpperCase()] ?? dir
    if (direction || /^(classDef|cssClass|style|click|link|callback|note)\b/.test(line)) continue
    const space = /^namespace\s+(\S+)\s*\{$/.exec(line)
    if (space) {
      frames.enter(space[1]!, labelText(space[1]!))
      continue
    }
    if (line === '}') {
      frames.leave()
      continue
    }
    const named = new RegExp(`^class\\s+(${THING})(?:\\["([^"]*)"\\])?(?::::\\w+)?\\s*(\\{)?\\s*(\\})?$`, 'u').exec(line)
    if (named) {
      const id = thing(named[1]!)
      if (named[2]) nodes.get(id)!.label = labelText(named[2])
      if (named[3] && !named[4]) open = id
      continue
    }
    const link = CLASS_LINK.exec(line)
    if (link) {
      const from = thing(link[1]!)
      edges.push({ from, to: thing(link[7]!), label: labelText(link[8] ?? ''), line: link[4] === '..' ? 'dotted' : 'solid', tail: CLASS_ENDS[link[3] ?? ''] ?? 'none', head: CLASS_ENDS[link[5] ?? ''] ?? 'none', atFrom: labelText(link[2] ?? '') || undefined, atTo: labelText(link[6] ?? '') || undefined })
      if (edges.length > LIMITS.edges) throw atMost(LIMITS.edges, 'links')
      continue
    }
    const said = new RegExp(`^(${THING})\\s*:\\s*(.+)$`, 'u').exec(line)
    if (said) hold(thing(said[1]!), said[2]!)
    const marked = new RegExp(`^(<<.+>>)\\s+(${THING})$`, 'u').exec(line)
    if (marked) hold(thing(marked[2]!), marked[1]!)
  }
  for (const [id, m] of members) {
    const node = nodes.get(id)!
    node.table = { kind: m.kind, sections: [m.fields, m.methods].filter(s => s.length).map(s => capped(s.map(row => [row]))) }
  }
  const settled = frames.settle()
  if (!settled.nodes.length) return { kind: 'other', why: 'a class diagram with no classes' }
  return { kind: 'graph', dir, ...settled, edges, title: '', skipped: lines.some(l => /^note\b/.test(l)) ? ['notes'] : [] }
}

const ENTITY_ENDS: Record<string, Head> = { '|o': 'maybe', 'o|': 'maybe', '||': 'one', '}o': 'any', 'o{': 'any', '}|': 'many', '|{': 'many' }
const ENTITY = `(${THING})(?:\\[(?:"([^"]*)"|([^\\]]*))\\])?`
const ENTITY_LINK = new RegExp(`^${ENTITY}\\s*(\\|o|\\|\\||\\}o|\\}\\|)(--|\\.\\.)(o\\||\\|\\||o\\{|\\|\\{)\\s*${ENTITY}\\s*(?::\\s*(.*))?$`, 'u')

function parseEntities(lines: string[]): Diagram {
  const nodes = new Map<string, GNode>()
  const edges: GEdge[] = []
  const rows = new Map<string, string[][]>()
  let dir: Direction = 'TB'
  let open: string | undefined
  const thing = (raw: string, alias?: string): string => {
    const id = thingName(raw)
    const node = nodes.get(id) ?? { id, label: id, shape: 'table' as const }
    if (alias) node.label = labelText(alias)
    nodes.set(id, node)
    if (nodes.size > LIMITS.nodes) throw atMost(LIMITS.nodes, 'nodes')
    if (!rows.has(id)) rows.set(id, [])
    return id
  }
  // `string name PK "what it is"`: its keys first, then the name, then the type. The words in quotes explain, they aren't drawn.
  const hold = (id: string, raw: string) => {
    const m = /^(\S+)\s+(\S+)((?:\s*,?\s*(?:PK|FK|UK))*)\s*(?:"[^"]*")?$/.exec(raw)
    if (m) rows.get(id)!.push([(m[3] ?? '').match(/PK|FK|UK/g)?.join(' ') ?? '', labelText(m[2]!), labelText(m[1]!)])
  }
  for (const line of lines) {
    if (open !== undefined) {
      if (line === '}') open = undefined
      else hold(open, line)
      continue
    }
    const direction = /^direction\s+(\w+)$/.exec(line)
    if (direction) dir = DIRECTIONS[(direction[1] ?? '').toUpperCase()] ?? dir
    if (direction || /^(classDef|class|style)\b/.test(line)) continue
    const link = ENTITY_LINK.exec(line)
    if (link) {
      const from = thing(link[1]!, link[2] ?? link[3])
      edges.push({ from, to: thing(link[7]!, link[8] ?? link[9]), label: labelText(link[10] ?? ''), line: link[5] === '..' ? 'dotted' : 'solid', tail: ENTITY_ENDS[link[4]!]!, head: ENTITY_ENDS[link[6]!]! })
      if (edges.length > LIMITS.edges) throw atMost(LIMITS.edges, 'links')
      continue
    }
    const named = new RegExp(`^${ENTITY}\\s*(\\{)?\\s*(\\})?$`, 'u').exec(line)
    if (!named) continue
    const id = thing(named[1]!, named[2] ?? named[3])
    if (named[4] && !named[5]) open = id
  }
  if (!nodes.size) return { kind: 'other', why: 'an entity diagram with no entities' }
  for (const [id, list] of rows) {
    // No keys in the whole table: no column kept free for them.
    const hasKeys = list.some(r => r[0])
    nodes.get(id)!.table = { kind: '', sections: list.length ? [capped(hasKeys ? list : list.map(r => r.slice(1)))] : [] }
  }
  return { kind: 'graph', dir, nodes: [...nodes.values()], edges, title: '', skipped: [] }
}

// ── describing a diagram in words, for where pictures can't be ───────────────

export function describeDiagram(d: Diagram): string {
  if (d.kind === 'other') return d.why
  if (d.kind === 'sequence') {
    const messages = d.rows.filter(r => r.kind === 'message').length
    return `sequence diagram: ${d.actors.map(a => a.label).join(', ')}; ${messages} message${messages === 1 ? '' : 's'}`
  }
  const named = d.nodes.filter(n => n.label).map(n => n.label.replace(/\n/g, ' '))
  const shown = named.slice(0, 6).join(', ')
  return `${d.title ? `${d.title}: ` : ''}diagram of ${d.nodes.length} node${d.nodes.length === 1 ? '' : 's'} and ${d.edges.length} link${d.edges.length === 1 ? '' : 's'}: ${shown}${named.length > 6 ? ', …' : ''}`
}

// ── laying out a sequence diagram ────────────────────────────────────────────

export function layoutSequence(s: Sequence): Scene | { why: string } {
  if (s.rows.length > LIMITS.rows) return { why: `${s.rows.length} rows: at most ${LIMITS.rows} are drawn` }
  if (s.actors.length > 16) return { why: `${s.actors.length} participants: at most 16 are drawn` }
  const col = new Map(s.actors.map((a, i) => [a.id, i]))
  const headW = s.actors.map(a => Math.max(60, textWidth(a.label, FONT) + 18))
  const gaps = s.actors.map((_, i) => (i + 1 < s.actors.length ? (headW[i]! + headW[i + 1]!) / 2 + 24 : 0))
  let selfRoom = 0
  let number = 0
  const texts = s.rows.map(r => (r.kind === 'message' ? `${s.isNumbered ? `${++number}. ` : ''}${r.text}` : ''))
  s.rows.forEach((r, k) => {
    if (r.kind !== 'message') return
    const a = col.get(r.from)!
    const b = col.get(r.to)!
    const w = Math.min(220, textWidth(texts[k]!, FONT - 1)) + 24
    if (a === b) {
      if (a === s.actors.length - 1) selfRoom = Math.max(selfRoom, w)
      else gaps[a] = Math.max(gaps[a]!, w + 20)
      return
    }
    const lo = Math.min(a, b)
    const hi = Math.max(a, b)
    const span = gaps.slice(lo, hi).reduce((x, y) => x + y, 0)
    if (span < w) gaps[hi - 1] = gaps[hi - 1]! + (w - span)
  })
  const centre: number[] = []
  let x = MARGIN + headW[0]! / 2 + 6
  s.actors.forEach((_, i) => {
    centre.push(x)
    x += gaps[i]!
  })
  const width = Math.max(...centre.map((c, i) => c + headW[i]! / 2)) + MARGIN + selfRoom + 6
  const shapes: Shape[] = []
  const headH = 22
  let y = MARGIN + headH + 14
  const frames: { label: string; text: string; top: number; seps: { y: number; label: string; text: string }[]; depth: number }[] = []
  const done: typeof frames = []
  s.rows.forEach((r, k) => {
    if (r.kind === 'message') {
      const a = centre[col.get(r.from)!]!
      const b = centre[col.get(r.to)!]!
      const label = wrap(texts[k]!, FONT - 1, 220, 2)
      const lh = label.length * (LINE - 1)
      if (a === b) {
        shapes.push({ kind: 'text', x: a + 8, y, w: Math.min(230, textWidth(texts[k]!, FONT - 1) + 8), h: lh, lines: label, size: FONT - 1, align: 'left' })
        const top = y + lh + 2
        const pts: Pt[] = [[a, top], [a + 26, top], [a + 26, top + 14], [a + 5, top + 14]]
        shapes.push({ kind: 'line', pts, stroke: 'muted', thick: 1, dash: r.line === 'dotted' ? 'dashed' : undefined })
        shapes.push(...arrowHead(r.head === 'none' ? 'none' : r.head, [a, top + 14], [a + 10, top + 14]))
        y = top + 26
        return
      }
      shapes.push({ kind: 'text', x: Math.min(a, b), y, w: Math.abs(b - a), h: lh, lines: label, size: FONT - 1, align: 'center' })
      const ly = y + lh + 3
      const dirn = b > a ? 1 : -1
      const pts: Pt[] = [[a + (r.tail !== 'none' ? 5 * dirn : 0), ly], [b - (r.head === 'arrow' ? 5 * dirn : 0), ly]]
      shapes.push({ kind: 'line', pts, stroke: 'muted', thick: 1, dash: r.line === 'dotted' ? 'dashed' : undefined })
      shapes.push(...arrowHead(r.head, [b, ly], [a, ly]))
      shapes.push(...arrowHead(r.tail, [a, ly], [b, ly]))
      y = ly + 14
    } else if (r.kind === 'note') {
      const cols = r.over.map(o => centre[col.get(o)!]!)
      const lines = wrap(r.text, FONT - 1, 170, 4)
      const w = Math.max(...lines.map(l => textWidth(l, FONT - 1))) + 14
      const h = lines.length * (LINE - 1) + 8
      const left = r.side === 'left' ? Math.min(...cols) - w - 8 : r.side === 'right' ? Math.max(...cols) + 8 : Math.min(...cols) - Math.max(w, Math.max(...cols) - Math.min(...cols) + 30) / 2 + (Math.max(...cols) - Math.min(...cols)) / 2
      const boxW = r.side === 'over' ? Math.max(w, Math.max(...cols) - Math.min(...cols) + 30) : w
      shapes.push({ kind: 'line', pts: [[left, y], [left + boxW - 7, y], [left + boxW, y + 7], [left + boxW, y + h], [left, y + h]], isClosed: true, stroke: 'muted', thick: 0.7 })
      shapes.push({ kind: 'text', x: left + 4, y, w: boxW - 8, h, lines, size: FONT - 1, align: 'left' })
      y += h + 10
    } else if (r.kind === 'open') {
      frames.push({ label: r.label, text: r.text, top: y, seps: [], depth: frames.length })
      y += 20
    } else if (r.kind === 'else') {
      frames.at(-1)?.seps.push({ y, label: r.label, text: r.text })
      y += 18
    } else {
      const f = frames.pop()
      if (f) done.push({ ...f, seps: [...f.seps, { y: y + 2, label: '', text: '' }] })
      y += 10
    }
  })
  // A block left open at the end is closed there.
  while (frames.length) {
    const f = frames.pop()!
    done.push({ ...f, seps: [...f.seps, { y: y + 2, label: '', text: '' }] })
    y += 10
  }
  const left = MARGIN
  const right = width - MARGIN
  for (const f of done) {
    const inset = f.depth * 5
    const bottom = f.seps.at(-1)!.y
    shapes.push({ kind: 'rect', x: left + inset, y: f.top, w: right - left - inset * 2, h: bottom - f.top, stroke: 'muted', thick: 0.7 })
    const tag = f.label || ' '
    const tagW = textWidth(tag, FONT - 1) + 10
    shapes.push({ kind: 'line', pts: [[left + inset, f.top + 13], [left + inset + tagW, f.top + 13], [left + inset + tagW + 5, f.top + 8], [left + inset + tagW + 5, f.top]], stroke: 'muted', thick: 0.7 })
    shapes.push({ kind: 'text', x: left + inset + 3, y: f.top, w: tagW, h: 13, lines: [tag], size: FONT - 1, align: 'left', isBold: true })
    if (f.text) shapes.push({ kind: 'text', x: left + inset + tagW + 10, y: f.top, w: right - left - inset * 2 - tagW - 14, h: 13, lines: [`[${f.text}]`], size: FONT - 1, align: 'left', paint: 'muted' })
    for (const sep of f.seps.slice(0, -1)) {
      shapes.push({ kind: 'line', pts: [[left + inset, sep.y], [right - inset, sep.y]], stroke: 'muted', thick: 0.6, dash: 'dashed' })
      if (sep.text) shapes.push({ kind: 'text', x: left + inset + 6, y: sep.y + 1, w: right - left - inset * 2 - 12, h: 13, lines: [`[${sep.text}]`], size: FONT - 1, align: 'left', paint: 'muted' })
    }
  }
  const bottom = y + 4
  s.actors.forEach((a, i) => {
    const c = centre[i]!
    const w = headW[i]!
    shapes.unshift({ kind: 'line', pts: [[c, MARGIN + headH], [c, bottom]], stroke: 'faint', thick: 0.8, dash: 'dashed' })
    shapes.push({ kind: 'rect', x: c - w / 2, y: MARGIN, w, h: headH, r: 5, fill: 'tint', stroke: 'c0', thick: 0.9 })
    shapes.push({ kind: 'text', x: c - w / 2 + 2, y: MARGIN, w: w - 4, h: headH, lines: [wrap(a.label, FONT, w - 8, 1)[0] ?? ''], size: FONT, align: 'center' })
  })
  return { width, height: bottom + MARGIN, shapes }
}

/** A diagram's source as a scene, or why it stays source. */
export function diagramScene(lang: 'mermaid' | 'dot', source: string): { scene: Scene; diagram: Diagram } | { why: string; tool?: string; diagram?: Diagram } {
  const diagram = lang === 'mermaid' ? parseMermaid(source) : parseDot(source)
  if (diagram.kind === 'other') return { why: diagram.why, tool: diagram.tool, diagram }
  const laid = diagram.kind === 'sequence' ? layoutSequence(diagram) : layoutGraph(diagram)
  if ('why' in laid) return { why: laid.why, diagram }
  return { scene: laid, diagram }
}
