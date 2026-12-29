// Laying out a graph and drawing it as a scene. No `$`.
//
// Nodes stand in layers: each one past everything that leads to it, ordered so
// that few links cross, as near its neighbours as the gaps allow. A group (a
// mermaid subgraph, a dot cluster, a state that holds others) is laid out by
// itself first and then stands in its parent's layers as one box, so nothing
// that isn't in it ever lands in its frame. A link that leaves a group gets a
// lane of its own through it, to a port on its border.
import type { Direction, GEdge, GGroup, GNode, Graph, Head, NodeShape } from './graph'
import type { Pt, Scene, Shape } from './scene'
import { alongFlow, textWidth, wrap } from './scene'

export const LIMITS = { nodes: 80, edges: 160, rows: 120, participants: 16 }

export const FONT = 9
export const LINE = 11.5
export const MARGIN = 10

/** Between a group's frame and what it holds, and the row its name takes. */
const PAD = 11
const NAME_ROW = 13

/** How far apart things in one layer stand: two boxes, a box and a passing line, two lines. */
const APART = { boxes: 22, lane: 12, lanes: 8 }

type Size = { w: number; h: number }

type Box = Size & { lines: string[]; shape: NodeShape | 'group'; table?: Table }

/** A class or an entity as it is drawn: a name, then sections of rows, their cells in columns. */
type Table = { kind: string; name: string; sections: string[][][]; columns: number[] }

const ROW = 11
const CELL_GAP = 9

function tableBox(n: GNode): Box {
  const sections = (n.table?.sections ?? []).map(rows => rows.map(cells => cells.map(c => wrap(c, FONT - 1, 170, 1)[0] ?? '')))
  const rows = sections.flat()
  const columns = Array.from({ length: Math.max(0, ...rows.map(r => r.length)) }, (_, c) => Math.max(0, ...rows.filter(r => r.length > 1 || c > 0 || rows.every(o => o.length === 1)).map(r => textWidth(r[c] ?? '', FONT - 1))))
  const name = wrap(n.label.replace(/\n/g, ' '), FONT, 200, 1)[0] ?? ''
  const kind = n.table?.kind ? `«${n.table.kind}»` : ''
  const w = Math.max(textWidth(name, FONT, true), textWidth(kind, FONT - 1.5), columns.reduce((s, c) => s + c + CELL_GAP, -CELL_GAP)) + 18
  const h = headRoom(kind) + sections.reduce((s, rows) => s + rows.length * ROW + 6, 0)
  return { w: Math.max(56, w), h, lines: [], shape: 'table', table: { kind, name, sections, columns } }
}

const headRoom = (kind: string) => (kind ? 27 : 18)

function nodeBox(n: GNode): Box {
  if (n.shape === 'table') return tableBox(n)
  const shape = n.shape
  if (shape === 'start') return { w: 12, h: 12, lines: [], shape }
  if (shape === 'end') return { w: 14, h: 14, lines: [], shape }
  if (shape === 'bar') return { w: 40, h: 6, lines: [], shape }
  const lines = n.label.split('\n').flatMap(l => wrap(l, FONT, 150, 3)).slice(0, 5)
  const text = Math.max(16, ...lines.map(l => textWidth(l, FONT)))
  const tall = lines.length * LINE
  if (shape === 'circle') {
    const d = Math.max(text + 14, tall + 14, 30)
    return { w: d, h: d, lines, shape }
  }
  if (shape === 'diamond') return { w: Math.max(text * 1.5 + 18, 44), h: Math.max(tall * 1.6 + 16, 34), lines, shape }
  const pad = shape === 'hexagon' || shape === 'parallelogram' || shape === 'trapezoid' || shape === 'flag' ? 28 : shape === 'stadium' ? 22 : 18
  return { w: Math.max(text + pad, shape === 'plain' ? 12 : 40), h: tall + (shape === 'cylinder' ? 22 : 12), lines, shape }
}

/** A box whose side is long enough for its links to stand apart there. */
function roomy(b: Box, links: number, isSideways: boolean): Box {
  if (b.shape === 'start' || b.shape === 'end' || links < 2) return b
  const isBent = b.shape === 'diamond' || b.shape === 'circle'
  const side = isSideways ? b.h : b.w
  // Heads are 6.4 wide: closer than that they would run into one another.
  if ((isBent ? (side - 18) * 0.75 : side - 10) >= (links - 1) * 6.5) return b
  const long = isBent ? ((links - 1) * 8) / 0.75 + 18 : (links - 1) * 8 + 10
  return b.shape === 'circle' ? { ...b, w: long, h: long } : isSideways ? { ...b, h: long } : { ...b, w: long }
}

// ── the levels ───────────────────────────────────────────────────────────────

/** One box of a level: a node, or a group with its inside laid out. */
type Item = Size & { id: string; inside?: Level }

/** A link as it crosses one level: between two of its items, or from one to a port on the border. */
type Tie = { link: number; a: number; b: number | 'out' | 'in'; label: string[]; isLed: boolean }

/** Where a level's boxes stand and its links run, from its top left corner; what is in its groups included. */
type Level = Size & {
  at: Map<string, Pt>
  /** Half the depth of the layer each box stands in: past it, a link is clear of the box's neighbours. */
  depths: Map<string, number>
  /** Each link's way through this level, in the order the layers run. */
  lanes: Map<number, Pt[]>
  names: { lines: string[]; x: number; y: number; w: number; h: number; align: 'left' | 'center' }[]
  /** Where links leave through the border: how far along the side. */
  ports: Map<number, number>
}

type Plan = {
  g: Graph
  boxes: Map<string, Box>
  /** The group each node and group stands in. */
  holder: Map<string, string | undefined>
  /** Links laid out against the way they point, since they close a circle. */
  isReversed: boolean[]
}

/** From an end of a link outward: itself, its group, that one's group. */
function outward(p: Plan, id: string): string[] {
  const out = [id]
  for (let at = p.holder.get(id); at !== undefined && out.length < 40; at = p.holder.get(at)) out.push(at)
  return out
}

/** The box of one level that is, or holds, one end of a link. */
const boxIn = (p: Plan, level: string | undefined, id: string) => outward(p, id).find(x => p.holder.has(x) && p.holder.get(x) === level)

/** The links two boxes of a level share: the innermost level that holds both ends in different boxes. */
function pairsIn(p: Plan, level: string | undefined): { link: number; from: string; to: string }[] {
  return p.g.edges.flatMap((e, link) => {
    const from = boxIn(p, level, e.from)
    const to = boxIn(p, level, e.to)
    return from !== undefined && to !== undefined && from !== to ? [{ link, from, to }] : []
  })
}

// A link back up the depth-first order is laid out reversed: what is left has no circles.
function turnBack(p: Plan, level: string | undefined, ids: readonly string[]) {
  const pairs = pairsIn(p, level)
  const out = new Map(ids.map(id => [id, [] as string[]]))
  for (const { from, to } of pairs) out.get(from)?.push(to)
  const state = new Map<string, 1 | 2>()
  const back = new Set<string>()
  const visit = (v: string) => {
    state.set(v, 1)
    for (const w of out.get(v) ?? []) {
      if (state.get(w) === 1) back.add(`${v}\n${w}`)
      else if (!state.has(w)) visit(w)
    }
    state.set(v, 2)
  }
  for (const id of ids) if (!state.has(id)) visit(id)
  for (const { link, from, to } of pairs) p.isReversed[link] = back.has(`${from}\n${to}`)
}

/** What one level holds, in the order the source first names it. */
function idsIn(p: Plan, level: string | undefined): string[] {
  const first = new Map<string, number>()
  p.g.nodes.forEach((n, i) => {
    const id = boxIn(p, level, n.id)
    if (id !== undefined && !first.has(id)) first.set(id, i)
  })
  return [...first.keys()]
}

function levelOf(p: Plan, level: string | undefined, dir: Direction): Level | { why: string } {
  const items: Item[] = []
  for (const id of idsIn(p, level)) {
    const group = p.g.groups?.find(o => o.id === id)
    if (!group) {
      items.push({ id, ...p.boxes.get(id)! })
      continue
    }
    // A way of its own holds only where no link leaves the group: as mermaid has it.
    const hasGuests = p.g.edges.some(e => outward(p, e.from).slice(1).includes(id) !== outward(p, e.to).slice(1).includes(id))
    const inside = levelOf(p, id, hasGuests ? dir : (group.dir ?? dir))
    if ('why' in inside) return inside
    const named = group.label ? textWidth(nameOf(group), FONT - 1, true) + 4 : 0
    const size = { w: Math.max(inside.w, named) + PAD * 2, h: inside.h + PAD * 2 + (group.label ? NAME_ROW - 3 : 0) }
    p.boxes.set(id, { ...size, lines: [], shape: 'group' })
    items.push({ id, ...size, inside })
  }
  const index = new Map(items.map((item, i) => [item.id, i]))
  const ties: Tie[] = []
  for (const { link, from, to } of pairsIn(p, level)) {
    const [a, b] = p.isReversed[link] ? [to, from] : [from, to]
    const edge = p.g.edges[link]!
    ties.push({ link, a: index.get(a)!, b: index.get(b)!, label: edge.label ? edge.label.split('\n').flatMap(l => wrap(l, FONT - 1, 120, 2)).slice(0, 3) : [], isLed: leadOf(edge, 'head') + leadOf(edge, 'tail') > 0 })
  }
  if (level !== undefined) {
    // Links with one end in here: out at the far side when this end comes first, in at the near one when it comes last.
    p.g.edges.forEach((e, link) => {
      const isFrom = outward(p, e.from).slice(1).includes(level)
      const isTo = outward(p, e.to).slice(1).includes(level)
      if (isFrom === isTo) return
      const item = index.get(boxIn(p, level, isFrom ? e.from : e.to) ?? '')
      // A link from a group to what is in it has nowhere to go.
      if (item === undefined || outward(p, isFrom ? e.from : e.to).includes(isFrom ? e.to : e.from)) return
      ties.push({ link, a: item, b: isFrom !== p.isReversed[link] ? 'out' : 'in', label: [], isLed: false })
    })
  }
  return layered(items, ties, dir, items.map(item => loopOf(p.g, item.id)))
}

const nameOf = (g: GGroup) => wrap(g.label.replace(/\n/g, ' '), FONT - 1, 200, 1)[0] ?? ''

// ── one level, in layers ─────────────────────────────────────────────────────

/** Two neighbours along a lane, in layers next to each other, and how far from the middle of each the lane runs. */
type Joint = { a: number; b: number; pa: number; pb: number }

function layered(items: readonly Item[], ties: readonly Tie[], dir: Direction, loops: readonly (Loop | undefined)[]): Level | { why: string } {
  const isSideways = dir === 'LR' || dir === 'RL'
  const isFlipped = dir === 'BT' || dir === 'RL'
  const inner = ties.filter((t): t is Tie & { b: number } => typeof t.b === 'number')

  // 1. Ranks: the longest path from a source; then sources sink toward what they feed.
  const preds = items.map(() => [] as number[])
  const succs = items.map(() => [] as number[])
  for (const t of inner) (preds[t.b]!.push(t.a), succs[t.a]!.push(t.b))
  const rank = items.map(() => 0)
  const order = topological(items.length, preds, succs)
  for (const v of order) for (const u of preds[v]!) rank[v] = Math.max(rank[v]!, rank[u]! + 1)
  for (const v of [...order].reverse()) if (!preds[v]!.length && succs[v]!.length) rank[v] = Math.min(...succs[v]!.map(w => rank[w]!)) - 1
  const size = items.map((b, i) => {
    // A link to itself takes room beside its node, on both sides so that the node stays in the middle.
    const own = loops[i] ? loopRoom(loops[i]!, isSideways) : { w: 0, h: 0 }
    return isSideways ? { along: Math.max(b.w, own.w * 2), across: b.h + own.h * 2 } : { along: Math.max(b.h, own.h * 2), across: b.w + own.w * 2 }
  })
  spreadLoners(rank, size, items.map((_, v) => !preds[v]!.length && !succs[v]!.length), isSideways)

  // 2. Lanes: a waypoint in every layer a link passes. Ranks are doubled: the odd ones between hold the links' names.
  // Counted before any is made: long links across many ranks would make the ordering slow.
  const ranks = rank.map(r => r * 2)
  const first = Math.min(...ranks)
  const last = Math.max(...ranks)
  const spanOf = (t: Tie) => (t.b === 'out' ? [ranks[t.a]!, last + 1] : t.b === 'in' ? [first - 1, ranks[t.a]!] : [ranks[t.a]!, ranks[t.b]!]) as [number, number]
  const waypoints = ties.reduce((sum, t) => sum + Math.max(0, spanOf(t)[1] - spanOf(t)[0] - 1), 0)
  if (waypoints > 3000) return { why: `links run across too many ranks to lay out (${waypoints} waypoints, at most 3000)` }
  const joints: Joint[] = []
  const chains: { tie: Tie; ids: number[]; named?: number }[] = []
  /** How far from the middle of its slot a line runs: beside its name, or through a group to the port there. */
  const offset = new Map<number, number>()
  const add = (r: number, along: number, across: number) => (size.push({ along, across }), ranks.push(r) - 1)
  for (const tie of ties) {
    const [from, to] = spanOf(tie)
    const middle = from + 2 * Math.floor((to - from) / 4) + 1
    const ids: number[] = []
    let named: number | undefined
    for (let r = tie.b === 'in' ? from : from + 1; r < to || (r === to && tie.b === 'out'); r++) {
      const isPort = (r === from && tie.b === 'in') || (r === to && tie.b === 'out')
      if (r === middle && tie.label.length && !isPort) {
        const w = Math.max(...tie.label.map(l => textWidth(l, FONT - 1))) + 4
        const h = tie.label.length * (LINE - 1)
        named = isSideways ? add(r, w + 6, h + 8) : add(r, h + 2, w + 10)
        // Its name stands above a line that runs sideways, and to the right of one that runs down.
        offset.set(named, isSideways ? (h + 8) / 2 - 2 : -(w + 10) / 2 + 2)
        ids.push(named)
      } else ids.push(add(r, 0, 2))
    }
    chains.push({ tie, ids, named })
    // A box that is a group is left where its own inside brings the link to its border.
    const portOf = (i: number) => {
      const inside = items[i]!.inside
      const port = inside?.ports.get(tie.link)
      return inside && port !== undefined ? port - (isSideways ? inside.h : inside.w) / 2 + (isSideways ? nameShift(items[i]!, inside) : 0) : 0
    }
    const path = tie.b === 'in' ? [...ids, tie.a] : tie.b === 'out' ? [tie.a, ...ids] : [tie.a, ...ids, tie.b]
    for (let k = 0; k + 1 < path.length; k++) {
      const [a, b] = [path[k]!, path[k + 1]!]
      joints.push({ a, b, pa: a < items.length ? portOf(a) : (offset.get(a) ?? 0), pb: b < items.length ? portOf(b) : (offset.get(b) ?? 0) })
    }
  }
  const total = ranks.length
  const least = Math.min(...ranks)
  const layers: number[][] = Array.from({ length: Math.max(...ranks) - least + 1 }, () => [])
  // First come, first placed: the source's own order is the first guess.
  for (let v = 0; v < total; v++) layers[ranks[v]! - least]!.push(v)
  const up = Array.from({ length: total }, () => [] as Joint[])
  const down = Array.from({ length: total }, () => [] as Joint[])
  for (const j of joints) (down[j.a]!.push(j), up[j.b]!.push(j))

  // 3. Order within layers: each near the middle of its neighbours, swept down and up, the fewest crossings kept.
  const best = orderLayers(layers, up, down, size)

  // 4. Positions across: as near the neighbours' middle as the gaps allow.
  const across = new Array<number>(total).fill(0)
  const isBox = (v: number) => v < items.length
  const apart = (a: number, b: number) => size[a]!.across / 2 + (isBox(a) && isBox(b) ? APART.boxes : isBox(a) || isBox(b) ? APART.lane : APART.lanes) + size[b]!.across / 2
  for (const layer of best) {
    let x = 0
    layer.forEach((v, i) => {
      if (i) x += apart(layer[i - 1]!, v)
      across[v] = x
    })
    for (const v of layer) across[v] = across[v]! - x / 2
  }
  for (let pass = 0; pass < 14; pass++) {
    const isDown = pass % 2 === 0
    for (const layer of isDown ? best : [...best].reverse()) {
      const want = layer.map(v => {
        const ups = up[v]!.map(j => across[j.a]! + j.pa - j.pb)
        const downs = down[v]!.map(j => across[j.b]! + j.pb - j.pa)
        const near = isDown ? ups : downs
        const all = near.length ? near : [...ups, ...downs]
        return all.length ? all.reduce((s, w) => s + w, 0) / all.length : across[v]!
      })
      const placed = isotonic(want, layer.map((v, i) => (i ? apart(layer[i - 1]!, v) : 0)))
      layer.forEach((v, i) => (across[v] = placed[i]!))
    }
  }

  // 5. Positions along: each layer as deep as its deepest member, layers further apart where links swing wide.
  const hasNames = best.map(layer => layer.some(v => !isBox(v) && size[v]!.along > 0))
  const hasBoxes = best.map(layer => layer.some(isBox))
  const swing = best.map(() => 0)
  for (const j of joints) {
    const r = ranks[j.b]! - least
    swing[r] = Math.max(swing[r]!, Math.abs(across[j.a]! + j.pa - across[j.b]! - j.pb))
  }
  const start: number[] = []
  const depth = best.map(layer => Math.max(0, ...layer.map(v => size[v]!.along)))
  // Ends that carry a sign or a count need a straight stretch of their own.
  const closest = ties.some(t => t.isLed) ? 21 : 11
  let cursor = 0
  best.forEach((_, r) => {
    if (r) {
      const isPort = !hasBoxes[r] && !hasNames[r] && (r === best.length - 1 || r === 0)
      cursor += isPort ? 6 : Math.max(closest, Math.min(26, 9 + swing[r]! * 0.13))
    }
    start.push(cursor)
    cursor += depth[r]!
  })
  const deep = cursor

  // 6. From layers to a page: the corner at nothing, the ways flipped as the direction asks.
  const low = Math.min(...across.map((x, v) => x - size[v]!.across / 2))
  const high = Math.max(...across.map((x, v) => x + size[v]!.across / 2))
  const point = (a: number, c: number): Pt => {
    const flowing = isFlipped ? deep - a : a
    return isSideways ? [flowing, c - low] : [c - low, flowing]
  }
  const level: Level = { w: isSideways ? deep : high - low, h: isSideways ? high - low : deep, at: new Map(), depths: new Map(), lanes: new Map(), names: [], ports: new Map() }
  const corner = items.map((item, v) => {
    const r = ranks[v]! - least
    const [x, y] = point(start[r]! + depth[r]! / 2, across[v]!)
    level.at.set(item.id, [x, y])
    level.depths.set(item.id, depth[r]! / 2)
    return [x - item.w / 2, y - item.h / 2] as Pt
  })
  items.forEach((item, v) => {
    const inside = item.inside
    if (!inside) return
    const [dx, dy] = [corner[v]![0] + (item.w - inside.w) / 2, corner[v]![1] + item.h - PAD - inside.h]
    for (const [id, [x, y]] of inside.at) level.at.set(id, [x + dx, y + dy])
    for (const [id, deep] of inside.depths) level.depths.set(id, deep)
    for (const [link, pts] of inside.lanes) level.lanes.set(link, pts.map(([x, y]) => [x + dx, y + dy] as Pt))
    for (const n of inside.names) level.names.push({ ...n, x: n.x + dx, y: n.y + dy })
  })
  for (const { tie, ids, named } of chains) {
    const pts: Pt[] = []
    for (const v of ids) {
      const r = ranks[v]! - least
      const line = across[v]! + (offset.get(v) ?? 0)
      // Straight past a layer's boxes, and beside a name; a waypoint between boxes with no name near it says nothing.
      if (hasBoxes[r] || hasNames[r]) pts.push(point(start[r]!, line), point(start[r]! + depth[r]!, line))
      else if (typeof tie.b !== 'number' && v === (tie.b === 'out' ? ids.at(-1) : ids[0])) pts.push(point(start[r]!, line))
    }
    if (typeof tie.b !== 'number') {
      const port = tie.b === 'out' ? ids.at(-1)! : ids[0]!
      level.ports.set(tie.link, across[port]! - low)
    }
    if (named !== undefined) {
      const r = ranks[named]! - least
      const s = size[named]!
      const [x, y] = point(start[r]! + depth[r]! / 2, across[named]! + offset.get(named)!)
      const h = tie.label.length * (LINE - 1)
      const w = isSideways ? s.along : s.across - 6
      level.names.push(isSideways ? { lines: tie.label, x: x - w / 2, y: y - 3 - h, w, h, align: 'center' } : { lines: tie.label, x: x + 5, y: y - h / 2, w, h, align: 'left' })
    }
    // What a link did inside the groups at its ends comes before and after its way through this level.
    const before = level.lanes.get(tie.link)
    if (before && typeof tie.b === 'number') {
      const isFirst = items[tie.a]!.inside?.lanes.has(tie.link)
      const other = items[isFirst ? tie.b : tie.a]!.inside?.lanes.get(tie.link)
      if (isFirst && other) {
        // Both ends lie in groups: the second one's lanes were set last, the first one's are read again from its inside.
        const a = shifted(items[tie.a]!, corner[tie.a]!, tie.link)
        const b = shifted(items[tie.b]!, corner[tie.b]!, tie.link)
        level.lanes.set(tie.link, [...a, ...pts, ...b])
      } else level.lanes.set(tie.link, isFirst ? [...before, ...pts] : [...pts, ...before])
    } else if (before) level.lanes.set(tie.link, tie.b === 'out' ? [...before, ...pts] : [...pts, ...before])
    else level.lanes.set(tie.link, pts)
  }
  return level
}

/** The room a group's name takes shifts its inside down from the middle. */
const nameShift = (item: Item, inside: Level) => item.h - PAD - inside.h / 2 - item.h / 2

function shifted(item: Item, corner: Pt, link: number): Pt[] {
  const inside = item.inside!
  const [dx, dy] = [corner[0] + (item.w - inside.w) / 2, corner[1] + item.h - PAD - inside.h]
  return (inside.lanes.get(link) ?? []).map(([x, y]) => [x + dx, y + dy] as Pt)
}

// Boxes that nothing links to fill rows instead of one long one.
function spreadLoners(rank: number[], size: readonly { along: number; across: number }[], isLoner: readonly boolean[], isSideways: boolean) {
  const loners = isLoner.flatMap((is, v) => (is ? [v] : []))
  if (loners.length < 2) return
  const most = isSideways ? 230 : 340
  if (loners.length === rank.length) {
    let row = 0
    let used = 0
    for (const v of loners) {
      if (used && used + size[v]!.across > most) (row++, (used = 0))
      rank[v] = row
      used += size[v]!.across + APART.boxes
    }
    return
  }
  const used = new Map<number, number>()
  rank.forEach((r, v) => !isLoner[v] && used.set(r, (used.get(r) ?? 0) + size[v]!.across + APART.boxes))
  for (const v of loners) {
    const [r] = [...used].reduce((a, b) => (b[1] < a[1] ? b : a))
    rank[v] = r
    used.set(r, used.get(r)! + size[v]!.across + APART.boxes)
  }
}

// Kahn's order; what a cycle would leave out comes last, in source order.
function topological(n: number, preds: readonly number[][], succs: readonly number[][]): number[] {
  const need = preds.map(p => p.length)
  const queue = need.flatMap((k, v) => (k === 0 ? [v] : []))
  const out: number[] = []
  for (let i = 0; i < queue.length; i++) {
    const v = queue[i]!
    out.push(v)
    for (const w of succs[v]!) if (--need[w]! === 0) queue.push(w)
  }
  for (let v = 0; v < n; v++) if (!out.includes(v)) out.push(v)
  return out
}

/** A joint's ends as places in their layers, a port counted by where on its box it lies. */
function crossings(layers: readonly number[][], down: readonly Joint[][], size: readonly { across: number }[]): number {
  let count = 0
  for (let r = 0; r + 1 < layers.length; r++) {
    const below = new Map(layers[r + 1]!.map((v, i) => [v, i]))
    const pairs = layers[r]!.flatMap((v, i) => down[v]!.map(j => [i + j.pa / (size[v]!.across + 1), (below.get(j.b) ?? 0) + j.pb / (size[j.b]!.across + 1)] as const))
    for (let a = 0; a < pairs.length; a++) {
      for (let b = a + 1; b < pairs.length; b++) {
        const [a1, a2] = pairs[a]!
        const [b1, b2] = pairs[b]!
        if ((a1 - b1) * (a2 - b2) < 0) count++
      }
    }
  }
  return count
}

function orderLayers(layers: readonly number[][], up: readonly Joint[][], down: readonly Joint[][], size: readonly { across: number }[]): number[][] {
  const current = layers.map(l => [...l])
  let best = current.map(l => [...l])
  let fewest = crossings(best, down, size)
  for (let pass = 0; pass < 10 && fewest > 0; pass++) {
    const isDown = pass % 2 === 0
    const range = isDown ? current.map((_, r) => r).slice(1) : current.map((_, r) => r).slice(0, -1).reverse()
    for (const r of range) {
      const place = new Map(current[isDown ? r - 1 : r + 1]!.map((v, i) => [v, i]))
      const keyed = current[r]!.map((v, i) => {
        const near = (isDown ? up[v]! : down[v]!).flatMap(j => {
          const w = isDown ? j.a : j.b
          const at = place.get(w)
          return at === undefined ? [] : [at + (isDown ? j.pa : j.pb) / (size[w]!.across + 1)]
        })
        return { v, key: near.length ? near.reduce((s, x) => s + x, 0) / near.length : i }
      })
      keyed.sort((a, b) => a.key - b.key)
      current[r] = keyed.map(k => k.v)
    }
    const count = crossings(current, down, size)
    if (count < fewest) {
      fewest = count
      best = current.map(l => [...l])
    }
  }
  return best
}

/**
 * Positions in order, each at least its gap after the one before, as near
 * the wanted ones as can be: pooled adjacent violators over the gaps.
 */
export function isotonic(want: readonly number[], seps: readonly number[]): number[] {
  const offset: number[] = []
  let sum = 0
  for (const s of seps) offset.push((sum += s))
  const target = want.map((w, i) => w - offset[i]!)
  const blocks: { value: number; weight: number; count: number }[] = []
  for (const t of target) {
    blocks.push({ value: t, weight: 1, count: 1 })
    while (blocks.length > 1 && blocks.at(-2)!.value > blocks.at(-1)!.value) {
      const b = blocks.pop()!
      const a = blocks.pop()!
      const weight = a.weight + b.weight
      blocks.push({ value: (a.value * a.weight + b.value * b.weight) / weight, weight, count: a.count + b.count })
    }
  }
  const out: number[] = []
  for (const b of blocks) for (let k = 0; k < b.count; k++) out.push(b.value + offset[out.length]!)
  return out
}

// ── drawing ──────────────────────────────────────────────────────────────────

/** The graph laid out and drawn as a scene, or why it is too large to draw. */
export function layoutGraph(g: Graph): Scene | { why: string } {
  if (g.nodes.length > LIMITS.nodes) return { why: `${g.nodes.length} nodes: at most ${LIMITS.nodes} nodes are drawn` }
  if (g.edges.length > LIMITS.edges) return { why: `${g.edges.length} links: at most ${LIMITS.edges} links are drawn` }
  const plan: Plan = {
    g,
    boxes: new Map(g.nodes.map(n => [n.id, nodeBox(n)])),
    holder: new Map<string, string | undefined>([...(g.groups ?? []).map(o => [o.id, o.parent] as const), ...g.nodes.map(n => [n.id, n.group] as const)]),
    isReversed: g.edges.map(() => false),
  }
  // Which links run backwards is settled for every level first: a group's ports depend on it.
  for (const level of [undefined, ...(g.groups ?? []).map(o => o.id)]) turnBack(plan, level, idsIn(plan, level))
  for (const n of g.nodes) {
    // Links leave by the far side and come in by the near one; those laid out backwards the other way round.
    const first = g.edges.filter((e, link) => e.from !== e.to && (plan.isReversed[link] ? e.to : e.from) === n.id).length
    const last = g.edges.filter((e, link) => e.from !== e.to && (plan.isReversed[link] ? e.from : e.to) === n.id).length
    plan.boxes.set(n.id, roomy(plan.boxes.get(n.id)!, Math.max(first, last), isSidewaysIn(plan, n.id, n.id)))
  }
  const whole = levelOf(plan, undefined, g.dir)
  if ('why' in whole) return whole

  const titleRoom = g.title ? 20 : 0
  const move = ([x, y]: Pt): Pt => [x + MARGIN, y + MARGIN + titleRoom]
  const placed = (id: string): (Placed & { id: string }) | undefined => {
    const at = whole.at.get(id)
    const box = plan.boxes.get(id)
    if (!at || !box) return undefined
    const [x, y] = move(at)
    return { id, x, y, ...box }
  }
  const shapes: Shape[] = []
  // Frames first, the outer ones under the inner ones.
  for (const group of [...(g.groups ?? [])].sort((a, b) => outward(plan, a.id).length - outward(plan, b.id).length)) {
    const p = placed(group.id)
    if (!p) continue
    const [x, y] = [p.x - p.w / 2, p.y - p.h / 2]
    shapes.push({ kind: 'rect', x, y, w: p.w, h: p.h, r: 7, fill: 'faint', opacity: 0.22 })
    shapes.push({ kind: 'rect', x, y, w: p.w, h: p.h, r: 7, stroke: 'faint', thick: 0.9 })
    if (group.label) shapes.push({ kind: 'text', x: x + PAD - 2, y: y + 5, w: p.w - PAD, h: 11, lines: [nameOf(group)], size: FONT - 1, align: 'left', paint: 'muted', isBold: true })
  }
  const links: { e: GEdge; through: Pt[]; isSideways: boolean; ends: [End, End] }[] = []
  for (const id of new Set(g.edges.filter(e => e.from === e.to).map(e => e.from))) {
    const p = placed(id)
    if (p) shapes.push(...loopShapes(loopOf(g, id)!, p, isSidewaysIn(plan, id, id)))
  }
  g.edges.forEach((e, link) => {
    if (e.from === e.to) return
    const from = placed(e.from)
    const to = placed(e.to)
    if (!from || !to) return
    const isSideways = isSidewaysIn(plan, e.from, e.to)
    const lane = whole.lanes.get(link)
    if (!lane) return
    const through = (plan.isReversed[link] ? [...lane].reverse() : lane).map(move)
    links.push({ e, through, isSideways, ends: [endAt(e.from, from, through[0] ?? [to.x, to.y], isSideways, through.length > 0), endAt(e.to, to, through.at(-1) ?? [from.x, from.y], isSideways, through.length > 0)] })
  })
  settleEnds(links.map(l => l.ends))
  const boxes = g.nodes.flatMap(n => placed(n.id) ?? [])
  for (const { e, through, isSideways, ends } of links) {
    const [start, end] = [meet(ends[0]), meet(ends[1])]
    // Where a bend would brush past a wider neighbour, the line runs straight until it is clear of it.
    const way = alongFlow([start, ...through, end], isSideways ? 'x' : 'y')
    const isTouching = boxes.some(b => way.some(([x, y]) => Math.abs(x - b.x) < b.w / 2 + 2 && Math.abs(y - b.y) < b.h / 2 + 2 && b.id !== e.from && b.id !== e.to))
    const knees = ends.map(o => (isTouching ? kneeOf(o, whole.depths.get(o.box) ?? 0) : []))
    shapes.push(...linkShapes(e, start, end, [...knees[0]!, ...through, ...knees[1]!], isSideways))
  }
  for (const n of whole.names) {
    const [x, y] = move([n.x, n.y])
    shapes.push({ kind: 'text', x, y, w: n.w, h: n.h, lines: n.lines, size: FONT - 1, align: n.align, paint: 'muted' })
  }
  for (const n of g.nodes) {
    const p = placed(n.id)
    if (p) shapes.push(...nodeShapes(n.shape, p, p.x - p.w / 2, p.y - p.h / 2))
  }
  const width = whole.w + MARGIN * 2
  if (g.title) shapes.push({ kind: 'text', x: MARGIN, y: 5, w: Math.max(40, width - MARGIN), h: 14, lines: [wrap(g.title, FONT + 1, (width - MARGIN * 2) / 1.07, 1)[0] ?? ''], size: FONT + 1, align: 'left', isBold: true })
  return { width: Math.max(40, width), height: Math.max(24, whole.h + MARGIN * 2 + titleRoom), shapes }
}

type Placed = Box & { x: number; y: number }

/** Whether links between these run sideways: the way of the innermost group that holds them all, where it has its own. */
function isSidewaysIn(p: Plan, ...ids: string[]): boolean {
  const chains = ids.map(id => outward(p, id).slice(1))
  let dir = p.g.dir
  // From the outside in: a group with links out of it goes the way of what it stands in.
  for (const id of [...(chains[0] ?? [])].reverse()) {
    if (!chains.every(c => c.includes(id))) break
    const hasGuests = p.g.edges.some(e => outward(p, e.from).slice(1).includes(id) !== outward(p, e.to).slice(1).includes(id))
    if (!hasGuests) dir = p.g.groups?.find(o => o.id === id)?.dir ?? dir
  }
  return dir === 'LR' || dir === 'RL'
}

/** How far a shape's outline is from its middle, along the way a link runs, `off` to the side of the middle. */
function reach(p: Placed, off: number, isSideways: boolean, side: 1 | -1): number {
  const hw = p.w / 2
  const hh = p.h / 2
  const [far, wide] = isSideways ? [hw, hh] : [hh, hw]
  const o = Math.min(1, Math.abs(off) / wide)
  switch (p.shape) {
    case 'circle':
    case 'start':
    case 'end':
      return far * Math.sqrt(1 - o * o)
    case 'diamond':
      return far * (1 - o)
    case 'stadium': {
      const past = isSideways ? Math.abs(off) : Math.abs(off) - (hw - hh)
      const bend = Math.sqrt(Math.max(0, hh * hh - Math.max(0, past) ** 2))
      return isSideways ? hw - hh + bend : bend
    }
    case 'hexagon':
      return isSideways ? hw - 10 * o : hh
    case 'trapezoid':
      return isSideways ? hw - 10 * (0.5 - off / p.h) : hh
    case 'parallelogram':
      return isSideways ? hw - 10 * (0.5 + (side * off) / p.h) : hh
    case 'flag':
      return isSideways && side < 0 ? hw - 10 * (1 - o) : far
    default:
      return far
  }
}

/**
 * One end of a link: the box it meets and on which side of it, how far to the
 * side it comes from (`cross`), how far from the middle it meets (`off`, at `most`
 * so much), and whether it comes down a lane of its own or straight from a box.
 */
type End = { box: string; p: Placed; isSideways: boolean; side: 1 | -1; cross: number; off: number; most: number; hasLane: boolean }

/** A shape with a point on each side, where a link that comes alone is to meet it. */
const isPointed = (e: End) => e.p.shape === 'diamond' || e.p.shape === 'circle' || e.p.shape === 'start' || e.p.shape === 'end'

function endAt(box: string, p: Placed, toward: Pt, isSideways: boolean, hasLane: boolean): End {
  const [flow, cross] = isSideways ? [toward[0] - p.x, toward[1] - p.y] : [toward[1] - p.y, toward[0] - p.x]
  const half = (isSideways ? p.h : p.w) / 2
  const most = p.shape === 'start' || p.shape === 'end' ? 0 : p.shape === 'diamond' || p.shape === 'circle' ? Math.max(0, half - 9) * 0.75 : Math.max(0, half - (p.shape === 'group' ? 9 : 5))
  return { box, p, isSideways, side: flow < 0 ? -1 : 1, cross, off: 0, most, hasLane }
}

/**
 * Settles where links meet their boxes. From a lane a link goes straight in; from
 * box to box each end goes half the way, and the two halves make one straight line.
 * Those that meet one side of a box stand apart there, in the order they come from.
 */
function settleEnds(links: readonly (readonly [End, End])[]) {
  const sides = new Map<string, End[]>()
  const sideOf = (e: End) => `${e.isSideways ? 'x' : 'y'}${e.side} ${e.box}`
  for (const e of links.flat()) sides.set(sideOf(e), [...(sides.get(sideOf(e)) ?? []), e])
  const isAlone = (e: End) => sides.get(sideOf(e))!.length === 1
  const within = (e: End, off: number) => Math.max(-e.most, Math.min(e.most, off))
  for (const [a, b] of links) {
    for (const [e, other] of [[a, b], [b, a]] as const) {
      if (isPointed(e)) e.off = isAlone(e) ? 0 : within(e, e.cross / 2)
      else e.off = within(e, e.hasLane || e.p.shape === 'group' || (isPointed(other) && isAlone(other)) ? e.cross : e.cross / 2)
    }
  }
  for (const ends of sides.values()) {
    const most = ends[0]!.most
    // A group's links meet its border where its own inside brings them.
    if (ends.length < 2 || !most || ends[0]!.p.shape === 'group') continue
    ends.sort((a, b) => a.cross - b.cross)
    const gap = Math.min(10, (most * 2) / (ends.length - 1))
    const offs = isotonic(ends.map(e => e.off), ends.map((_, i) => (i ? gap : 0)))
    ends.forEach((e, i) => (e.off = Math.max(i * gap - most, Math.min(most - (ends.length - 1 - i) * gap, offs[i]!))))
  }
  // An end with a side to itself gives way, to keep a link from box to box straight.
  const middle = (e: End) => (e.isSideways ? e.p.y : e.p.x)
  for (const [a, b] of links) {
    if (a.hasLane) continue
    for (const [free, other] of [[b, a], [a, b]] as const) {
      const off = middle(other) + other.off - middle(free)
      if (isPointed(free) || !isAlone(free) || Math.abs(off) > free.most) continue
      free.off = off
      break
    }
  }
}

function meet(e: End): Pt {
  const far = e.side * reach(e.p, e.off, e.isSideways, e.side)
  return e.isSideways ? [e.p.x + far, e.p.y + e.off] : [e.p.x + e.off, e.p.y + far]
}

/** Where a link's end leaves the layer its box stands in, if the box isn't as deep as the layer. */
function kneeOf(e: End, deep: number): Pt[] {
  if (deep < reach(e.p, e.off, e.isSideways, e.side) + 3) return []
  return [e.isSideways ? [e.p.x + e.side * deep, e.p.y + e.off] : [e.p.x + e.off, e.p.y + e.side * deep]]
}

function linkShapes(e: GEdge, start: Pt, end: Pt, through: readonly Pt[], isSideways: boolean): Shape[] {
  const flow = isSideways ? 0 : 1
  const ways = (a: Pt, b: Pt) => (b[flow] >= a[flow] ? 1 : -1)
  const back = (tip: Pt, way: number, by: number): Pt => (isSideways ? [tip[0] - way * by, tip[1]] : [tip[0], tip[1] - way * by])
  const pts: Pt[] = [start, ...through, end]
  const last = ways(pts.at(-2)!, end)
  const first = ways(pts[1]!, start)
  // The line stops where a head begins, so its tip and not the line meets the outline.
  if (HEAD_ROOM[e.head]) pts[pts.length - 1] = back(end, last, HEAD_ROOM[e.head]!)
  if (HEAD_ROOM[e.tail]) pts[0] = back(start, first, HEAD_ROOM[e.tail]!)
  if (leadOf(e, 'head')) pts.splice(-1, 0, back(end, last, leadOf(e, 'head')))
  if (leadOf(e, 'tail')) pts.splice(1, 0, back(start, first, leadOf(e, 'tail')))
  const shapes: Shape[] = [{ kind: 'line', pts, stroke: 'muted', thick: e.line === 'thick' ? 2 : 1, dash: e.line === 'dotted' ? 'dashed' : undefined, flow: isSideways ? 'x' : 'y' }]
  if (e.head !== 'none') shapes.push(...arrowHead(e.head, end, back(end, last, 10)))
  if (e.tail !== 'none') shapes.push(...arrowHead(e.tail, start, back(start, first, 10)))
  for (const [words, at, way] of [[e.atTo, end, last], [e.atFrom, start, first]] as const) {
    if (!words) continue
    const w = textWidth(words, FONT - 1.5) + 2
    const [x, y] = back(at, way, 9)
    // Beside the line, clear of the head: to its right, or above a line that runs sideways.
    shapes.push({ kind: 'text', x: isSideways ? (way > 0 ? x - w : x) : x + 6, y: isSideways ? y - 13 : y - 5, w, h: 10, lines: [words], size: FONT - 1.5, align: 'left', paint: 'muted' })
  }
  return shapes
}

/** How far from the outline a line stops, for each head that needs the room. */
const HEAD_ROOM: Partial<Record<Head, number>> = { arrow: 5, triangle: 9, diamond: 11, hollow: 11, maybe: 12.4, any: 14.4 }

/** How far a link runs straight before it bends, where its end carries a sign or a count. */
const leadOf = (e: GEdge, end: 'head' | 'tail') => (['one', 'maybe', 'many', 'any', 'diamond', 'hollow', 'triangle'].includes(e[end]) || (end === 'head' ? e.atTo : e.atFrom) ? 15 : 0)

// ── links from a box to itself ───────────────────────────────────────────────

/** All links of one box to itself: one loop, with their names one above the other. */
type Loop = Size & { e: GEdge; names: string[]; isLed: boolean }

function loopOf(g: Graph, id: string): Loop | undefined {
  const own = g.edges.filter(e => e.from === id && e.to === id)
  const e = own[0]
  if (!e) return undefined
  const names = [...new Set(own.map(o => o.label.replace(/\n/g, ' ')).filter(Boolean))].flatMap(l => wrap(l, FONT - 1, 120, 2)).slice(0, 8)
  return { e, names, w: Math.max(0, ...names.map(l => textWidth(l, FONT - 1) + 4)), h: names.length * (LINE - 1), isLed: leadOf(e, 'head') + leadOf(e, 'tail') > 0 }
}

/** How far a loop reaches out of its side, and how far apart it leaves and comes back, each from the middle. */
const loopSize = (isLed: boolean) => (isLed ? { out: 27, half: 8 } : { out: 15, half: 5 })

/** The room a loop and its names take beside a box: above it where links run sideways, else at its right. */
function loopRoom(l: Loop, isSideways: boolean): Size {
  const { out, half } = loopSize(l.isLed)
  return isSideways ? { w: half + 9 + l.w, h: Math.max(out + 3, l.h + (l.isLed ? 14 : 4)) } : { w: out + 5 + l.w, h: Math.max(half + 12, l.h / 2) }
}

function loopShapes({ e, names, w, h, isLed }: Loop, p: Placed, isSideways: boolean): Shape[] {
  const { out, half: most } = loopSize(isLed)
  // A foot's toes stay on the side they stand on.
  const half = isLed ? Math.max(5, Math.min(most, (isSideways ? p.w : p.h) / 2 - 5)) : most
  // How far out from the box's side, and how far along that side.
  const at = (far: number, along: number): Pt => (isSideways ? [p.x + along, p.y - p.h / 2 - far] : [p.x + p.w / 2 + far, p.y + along])
  // Where the outline is there: further in than the side for a diamond or a circle.
  const foot = (along: number) => reach(p, along, !isSideways, isSideways ? -1 : 1) - (isSideways ? p.h : p.w) / 2
  const [start, end] = [at(foot(-half), -half), at(foot(half), half)]
  // Signs and counts stand on a straight stretch, an arrow comes back in on a curve.
  const pts = isLed
    ? [at(foot(-half) + (HEAD_ROOM[e.tail] ?? 0), -half), at(16, -half), at(out, 0), at(16, half), at(foot(half) + (HEAD_ROOM[e.head] ?? 0), half)]
    : [start, at(out, -half - 5), at(out, half + 5), at(foot(half) + 4, half + 1)]
  const shapes: Shape[] = [{ kind: 'line', pts, stroke: 'muted', thick: e.line === 'thick' ? 2 : 1, dash: e.line === 'dotted' ? 'dashed' : undefined, isSmooth: true }]
  if (e.head !== 'none') shapes.push(...arrowHead(e.head, end, isLed ? at(foot(half) + 10, half) : at(foot(half) + 6, half + 2)))
  if (e.tail !== 'none') shapes.push(...arrowHead(e.tail, start, isLed ? at(foot(-half) + 10, -half) : at(foot(-half) + 6, -half - 2)))
  const text = (lines: string[], size: number, x: number, y: number, wide: number, high: number) => shapes.push({ kind: 'text', x, y, w: wide, h: high, lines, size, align: 'left', paint: 'muted' })
  for (const [words, along] of [[e.atFrom, -half], [e.atTo, half]] as const) {
    if (!words) continue
    const wide = textWidth(words, FONT - 1.5) + 2
    const [x, y] = at(2, along)
    if (isSideways) text([words], FONT - 1.5, along < 0 ? x - 4 - wide : x + 5, y - 9, wide, 10)
    else text([words], FONT - 1.5, x + 1, along < 0 ? y - 13 : y + 3, wide, 10)
  }
  if (names.length) {
    const [x, y] = isSideways ? at(Math.max(out + 1, h + (isLed ? 12 : 2)), half + 9) : at(out + 5, -h / 2)
    text(names, FONT - 1, x, y, w, h)
  }
  return shapes
}

/** A link's end: its tip where it meets the outline, coming from `from`. */
export function arrowHead(kind: Head, tip: Pt, from: Pt): Shape[] {
  const paint = 'muted' as const
  const dx = tip[0] - from[0]
  const dy = tip[1] - from[1]
  const len = Math.hypot(dx, dy) || 1
  const ux = dx / len
  const uy = dy / len
  const back = (d: number, side: number): Pt => [tip[0] - ux * d - uy * side, tip[1] - uy * d + ux * side]
  if (kind === 'arrow') return [{ kind: 'line', pts: [tip, back(7, 3.2), back(7, -3.2)], isClosed: true, fill: paint, stroke: paint, thick: 0.4 }]
  const line = (...pts: Pt[]): Shape => ({ kind: 'line', pts, stroke: paint, thick: 1 })
  if (kind === 'triangle') return [{ ...line(tip, back(9, 5), back(9, -5)), isClosed: true } as Shape]
  if (kind === 'diamond' || kind === 'hollow') return [{ ...line(tip, back(5.5, 3.4), back(11, 0), back(5.5, -3.4)), isClosed: true, fill: kind === 'diamond' ? paint : undefined } as Shape]
  // One is a bar, none a ring, many a foot with three toes: two of them say the least and the most.
  const bar = (d: number) => line(back(d, 4), back(d, -4))
  const ring = (d: number): Shape => ({ kind: 'ellipse', x: back(d, 0)[0] - 2.7, y: back(d, 0)[1] - 2.7, w: 5.4, h: 5.4, stroke: paint, thick: 1 })
  const foot = line(back(0, 4.5), back(9, 0), back(0, -4.5))
  if (kind === 'one') return [bar(4.5), bar(7.5)]
  if (kind === 'maybe') return [bar(4.5), ring(9.7), line(tip, back(7, 0))]
  if (kind === 'many') return [foot, bar(11.5)]
  if (kind === 'any') return [foot, ring(11.7), line(tip, back(9, 0))]
  if (kind === 'open') return [{ kind: 'line', pts: [back(7, 3.4), tip, back(7, -3.4)], stroke: paint, thick: 1 }]
  if (kind === 'circle') {
    const c = back(3, 0)
    return [{ kind: 'ellipse', x: c[0] - 3, y: c[1] - 3, w: 6, h: 6, fill: paint }]
  }
  if (kind === 'cross') {
    const c = back(4, 0)
    const a: Pt = [c[0] - 3.2 * (ux - uy), c[1] - 3.2 * (uy + ux)]
    const b: Pt = [c[0] + 3.2 * (ux - uy), c[1] + 3.2 * (uy + ux)]
    const e: Pt = [c[0] - 3.2 * (ux + uy), c[1] - 3.2 * (uy - ux)]
    const f: Pt = [c[0] + 3.2 * (ux + uy), c[1] + 3.2 * (uy - ux)]
    return [
      { kind: 'line', pts: [a, b], stroke: paint, thick: 1 },
      { kind: 'line', pts: [e, f], stroke: paint, thick: 1 },
    ]
  }
  return []
}

/** Half an oval, as points: a cylinder's rims. `way` is -1 for its upper half and 1 for its lower. */
const rim = (cx: number, cy: number, rx: number, ry: number, way: 1 | -1): Pt[] =>
  Array.from({ length: 17 }, (_, k) => [cx - rx * Math.cos((k * Math.PI) / 16), cy + way * ry * Math.sin((k * Math.PI) / 16)] as Pt)

function nodeShapes(shape: NodeShape, b: Box, x: number, y: number): Shape[] {
  const edge = { stroke: 'c0', thick: 0.9 } as const
  const look = { fill: 'tint', ...edge } as const
  const text: Shape = { kind: 'text', x: x + 2, y, w: b.w - 4, h: b.h, lines: b.lines, size: FONT, align: 'center' }
  const box = (r: number): Shape => ({ kind: 'rect', x, y, w: b.w, h: b.h, r, ...look })
  const poly = (pts: Pt[]): Shape => ({ kind: 'line', pts, isClosed: true, ...look })
  switch (shape) {
    case 'start':
      return [{ kind: 'ellipse', x, y, w: b.w, h: b.h, fill: 'ink' }]
    case 'end':
      return [
        { kind: 'ellipse', x, y, w: b.w, h: b.h, stroke: 'ink' },
        { kind: 'ellipse', x: x + 3, y: y + 3, w: b.w - 6, h: b.h - 6, fill: 'ink' },
      ]
    case 'bar':
      return [{ kind: 'rect', x, y, w: b.w, h: b.h, r: 2, fill: 'ink' }]
    case 'plain':
      return [text]
    case 'round':
      return [box(9), text]
    case 'stadium':
      return [box(b.h / 2), text]
    case 'circle':
      return [{ kind: 'ellipse', x, y, w: b.w, h: b.h, ...look }, text]
    case 'diamond':
      return [poly([[x + b.w / 2, y], [x + b.w, y + b.h / 2], [x + b.w / 2, y + b.h], [x, y + b.h / 2]]), text]
    case 'hexagon':
      return [poly([[x + 10, y], [x + b.w - 10, y], [x + b.w, y + b.h / 2], [x + b.w - 10, y + b.h], [x + 10, y + b.h], [x, y + b.h / 2]]), text]
    case 'parallelogram':
      return [poly([[x + 10, y], [x + b.w, y], [x + b.w - 10, y + b.h], [x, y + b.h]]), text]
    case 'trapezoid':
      return [poly([[x + 10, y], [x + b.w - 10, y], [x + b.w, y + b.h], [x, y + b.h]]), text]
    case 'flag':
      // Mermaid's asymmetric shape: a notch cut into its left side.
      return [poly([[x, y], [x + b.w, y], [x + b.w, y + b.h], [x, y + b.h], [x + 10, y + b.h / 2]]), text]
    case 'cylinder': {
      const [cx, rx, ry] = [x + b.w / 2, b.w / 2, 5]
      return [
        poly([...rim(cx, y + ry, rx, ry, -1), ...rim(cx, y + b.h - ry, rx, ry, 1).reverse()]),
        { kind: 'line', pts: rim(cx, y + ry, rx, ry, 1), ...edge },
        { ...text, y: y + ry },
      ]
    }
    case 'subroutine':
      return [box(2), { kind: 'line', pts: [[x + 5, y], [x + 5, y + b.h]], ...edge }, { kind: 'line', pts: [[x + b.w - 5, y], [x + b.w - 5, y + b.h]], ...edge }, text]
    case 'table': {
      const t = b.table!
      const top = headRoom(t.kind)
      const shapes: Shape[] = [box(5)]
      if (t.kind) shapes.push({ kind: 'text', x, y: y + 4, w: b.w, h: 9, lines: [t.kind], size: FONT - 1.5, align: 'center', paint: 'muted' })
      shapes.push({ kind: 'text', x, y: y + (t.kind ? 12 : 1), w: b.w, h: t.kind ? 13 : 16, lines: [t.name], size: FONT, align: 'center', isBold: true })
      let at = y + top
      for (const rows of t.sections) {
        shapes.push({ kind: 'line', pts: [[x, at], [x + b.w, at]], ...edge, thick: 0.6 })
        rows.forEach((cells, r) => {
          let left = x + 9
          cells.forEach((words, c) => {
            // A name stands out from its key and its type.
            const isName = cells.length === 1 || c === cells.length - 2
            if (words) shapes.push({ kind: 'text', x: left, y: at + 3 + r * ROW, w: Math.max(textWidth(words, FONT - 1), t.columns[c] ?? 0) + 6, h: ROW, lines: [words], size: FONT - 1, align: 'left', paint: isName ? undefined : 'muted' })
            left += (t.columns[c] ?? 0) + CELL_GAP
          })
        })
        at += rows.length * ROW + 6
      }
      return shapes
    }
    case 'note':
      return [poly([[x, y], [x + b.w - 8, y], [x + b.w, y + 8], [x + b.w, y + b.h], [x, y + b.h]]), text]
    default:
      return [box(5), text]
  }
}
