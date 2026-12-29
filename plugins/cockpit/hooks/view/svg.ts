// An SVG read before typst draws it. An SVG has no pixels of its own, and a
// few kilobytes can ask for millions of shapes (each `<use>` draws again what
// it names), hold a picture of any size inside it, or load a file. So the text
// is read first, at most 2 MB of it: what it would draw, all copies counted,
// is held to a limit, and what it would load or hide is refused. No `$`.
import type { ImageFormat } from './model'
import { fromBase64, frameWhy, imageSize, tooManyPixels } from './model'

/** Shapes an SVG may come to once every `<use>` is drawn, and how deep its elements may nest. */
export const SVG_LIMITS = { shapes: 50_000, depth: 100, markerShapes: 20 }

type Node = { name: string; id?: string; hrefs: string[]; urls: string[]; children: number[] }

// A tag stops at the next `<`: XML allows none inside one, so a failed match costs no rescan of the rest.
const TAG = /<(\/?)([A-Za-z_][\w:.-]*)((?:[^>"'<]|"[^"<]*"|'[^'<]*')*?)(\/?)>/y
const ATTRIBUTE = /([A-Za-z_][\w:.-]*)\s*=\s*("[^"]*"|'[^']*')/g

// Elements that load, repeat or filter what the limit could not see.
const REFUSED: Record<string, string> = {
  pattern: 'patterns',
  filter: 'filters',
  feimage: 'filters',
  script: 'scripts',
  foreignobject: 'HTML inside it',
}

const localName = (name: string) => name.slice(name.lastIndexOf(':') + 1).toLowerCase()

// An attribute's value as XML reads it: `&#100;ata:` is `data:`.
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
function xmlValue(raw: string): string {
  return raw.replace(/&(#[0-9]{1,7}|#x[0-9a-f]{1,6}|[a-z]{2,6});/gi, (whole, body: string) => {
    if (body[0] !== '#') return ENTITIES[body.toLowerCase()] ?? whole
    const code = body[1] === 'x' || body[1] === 'X' ? Number.parseInt(body.slice(2), 16) : Number.parseInt(body.slice(1), 10)
    return code > 0 && code < 0x110000 ? String.fromCodePoint(code) : ''
  })
}

// A style sheet's text: why it stops the picture, or the ids it draws with (`mask:url(#a)`), which no one element owns.
function cssWhy(css: string, ids: string[]): string | undefined {
  // `\75rl(…)` is `url(…)` to CSS: a style that escapes can't be judged by its letters.
  if (css.includes('\\')) return "an SVG whose style holds a backslash isn't drawn"
  if (/@import|marker/i.test(css)) return "an SVG whose style loads files or sets markers isn't drawn"
  for (const u of css.matchAll(/url\(\s*['"]?([^'")]*)/gi)) {
    const target = (u[1] ?? '').trim()
    if (!target.startsWith('#')) return "an SVG whose style loads files or sets markers isn't drawn"
    ids.push(target.slice(1))
  }
  return undefined
}

/** Why an SVG isn't drawn, or undefined when it may be handed to typst. */
export function svgWhy(text: string): string | undefined {
  if (/<!ENTITY/i.test(text) || /<!DOCTYPE[^>]*\[/i.test(text)) return "an SVG that declares entities isn't drawn"
  const nodes: Node[] = [{ name: '#root', hrefs: [], urls: [], children: [] }]
  // What a style sheet draws with applies to any element: counted once for each.
  const styleIds: string[] = []
  const open: number[] = [0]
  const byId = new Map<string, number>()
  let images = 0
  let pixels = 0
  for (let i = text.indexOf('<'); i >= 0 && i < text.length; i = text.indexOf('<', i)) {
    // Comments, character data, instructions and declarations: each read to its end, once.
    const skipTo = (closer: string) => {
      const end = text.indexOf(closer, i)
      return end < 0 ? text.length : end + closer.length
    }
    if (text.startsWith('<!--', i)) {
      i = skipTo('-->')
      continue
    }
    if (text.startsWith('<![CDATA[', i)) {
      const end = skipTo(']]>')
      const why = cssWhy(text.slice(i, end), styleIds)
      if (why) return why
      i = end
      continue
    }
    if (text.startsWith('<?', i)) {
      i = skipTo('?>')
      continue
    }
    if (text.startsWith('<!', i)) {
      if (!/^<!DOCTYPE/i.test(text.slice(i, i + 9))) return "an SVG with declarations of its own isn't drawn"
      i = skipTo('>')
      continue
    }
    TAG.lastIndex = i
    const m = TAG.exec(text)
    // XML allows no `<` that opens no tag: a reader that stepped over it would step over an element typst reads.
    if (!m) return "an SVG with a < that opens no tag isn't drawn"

    const [whole, closing, rawName = '', attributes = '', selfClosing] = m
    const at = i
    i += whole.length
    const name = localName(rawName)
    if (closing) {
      // Closed up to the element it names: an SVG cut short still ends.
      let k = open.length - 1
      while (k > 0 && nodes[open[k] as number]?.name !== name) k--
      if (k > 0) open.length = k
      continue
    }
    if (REFUSED[name]) return `an SVG with ${REFUSED[name]} isn't drawn`
    const node: Node = { name, hrefs: [], urls: [], children: [] }
    for (const a of attributes.matchAll(ATTRIBUTE)) {
      const key = (a[1] ?? '').toLowerCase()
      const value = xmlValue((a[2] ?? '').slice(1, -1)).trim()
      if (key === 'id') node.id = value
      // Any prefix may stand for xlink's: `l:href` is an href too. An element may carry two, and each is counted.
      else if (key === 'href' || key.endsWith(':href')) node.hrefs.push(value)
      else if (/^on/.test(key)) return "an SVG with scripts isn't drawn"
      // `\75rl(…)` is `url(…)` to CSS: a value that escapes can't be judged by its letters.
      if (value.includes('\\') && (key === 'style' || value.includes('('))) return "an SVG whose style holds a backslash isn't drawn"
      for (const u of value.matchAll(/url\(\s*['"]?([^'")]*)/gi)) {
        const target = (u[1] ?? '').trim()
        if (!target.startsWith('#')) return "an SVG that loads files isn't drawn"
        node.urls.push(target.slice(1))
      }
      // Markers set at every point of a line multiply with its points.
      if (key === 'marker' || key === 'marker-mid' || /marker(-mid)?\s*:/i.test(key === 'style' ? value : '')) return "an SVG with markers at every point isn't drawn"
    }
    if (name === 'style') {
      // Its text follows the tag: read up to its end.
      const end = text.indexOf('</', at + whole.length)
      const why = cssWhy(xmlValue(text.slice(at + whole.length, end < 0 ? text.length : end)), styleIds)
      if (why) return why
    }
    if (name === 'image') {
      // Each address it carries is one it may draw from: all are held to the limits.
      for (const href of node.hrefs.length ? node.hrefs : ['']) {
        const why = embeddedWhy(href)
        if (why) return why
        pixels += embeddedPixels(href)
      }
      images++
      if (pixels > 40_000_000) return "the pictures inside the SVG come to more than 40 million pixels, so it isn't drawn"
    }
    if (name === 'use' && node.hrefs.some(href => !href.startsWith('#'))) return "an SVG that loads files isn't drawn"
    const index = nodes.push(node) - 1
    if (node.id !== undefined && !byId.has(node.id)) byId.set(node.id, index)
    nodes[open.at(-1) as number]!.children.push(index)
    if (!selfClosing) {
      open.push(index)
      if (open.length > SVG_LIMITS.depth) return `an SVG nested more than ${SVG_LIMITS.depth} deep isn't drawn`
    }
  }
  if (nodes.length === 1) return "no SVG elements were found in it"
  // Each element once, each `<use>` as all it draws, each marker as often as it is set.
  const cost = new Map<number, number>()
  const visiting = new Set<number>()
  let isLoop = false
  const costOf = (k: number, depth: number): number => {
    const had = cost.get(k)
    if (had !== undefined) return had
    if (visiting.has(k) || depth > 2 * SVG_LIMITS.depth) {
      isLoop = true
      return SVG_LIMITS.shapes + 1
    }
    visiting.add(k)
    const node = nodes[k] as Node
    let total = 1
    for (const c of node.children) total += costOf(c, depth + 1)
    if (node.name === 'use') {
      for (const href of node.hrefs) {
        const target = byId.get(href.slice(1))
        if (target !== undefined) total += costOf(target, depth + 1)
      }
    }
    // A mask, a clip or a marker is drawn again by each element that names it; a marker at both ends of a line.
    for (const id of node.urls) {
      const target = byId.get(id)
      if (target !== undefined) total += (nodes[target]?.name === 'marker' ? 2 : 1) * costOf(target, depth + 1)
    }
    visiting.delete(k)
    cost.set(k, Math.min(total, SVG_LIMITS.shapes + 1))
    return cost.get(k) as number
  }
  for (const [k, node] of nodes.entries()) {
    if (node.name === 'marker' && costOf(k, 0) > SVG_LIMITS.markerShapes) return `an SVG whose markers hold more than ${SVG_LIMITS.markerShapes} shapes isn't drawn`
  }
  let total = costOf(0, 0)
  for (const id of styleIds) {
    const target = byId.get(id)
    if (target === undefined) continue
    // Which elements a sheet's rule falls on isn't read here, and a mask whose own shapes are masked by the sheet again grows by a power.
    // So a sheet may paint with a gradient, which draws nothing by itself, and with nothing else.
    const name = nodes[target]?.name
    if (name !== 'lineargradient' && name !== 'radialgradient') return "an SVG whose style sheet masks, clips or marks isn't drawn"
    total += nodes.length * costOf(target, 0)
  }
  if (isLoop) return "an SVG whose copies loop, or nest too deep, isn't drawn"
  if (total > SVG_LIMITS.shapes) return `an SVG that comes to more than ${SVG_LIMITS.shapes.toLocaleString('en-US')} shapes once its copies are drawn isn't drawn`
  return images > 64 ? "an SVG with more than 64 pictures inside isn't drawn" : undefined
}

const DATA = /^data:image\/(png|jpeg|jpg|gif|webp);base64,/i

// Why a picture inside an SVG isn't drawn: only one written into it, and only one whose size its header gives.
function embeddedWhy(href: string): string | undefined {
  const data = DATA.exec(href)
  if (!data) return /^data:/i.test(href) ? "an SVG with a picture inside it that isn't PNG, JPEG, GIF or WebP isn't drawn" : "an SVG that loads files isn't drawn"
  const format = (data[1]?.toLowerCase() === 'jpg' ? 'jpeg' : data[1]?.toLowerCase()) as ImageFormat
  const head = headBytes(href.slice(data[0].length))
  const size = head && imageSize(head, format)
  if (!head || !size) return "a picture inside the SVG gives no size in its header, so it isn't drawn"
  const tooMany = tooManyPixels(size)
  if (tooMany) return `a picture inside the SVG is ${tooMany}`
  const frame = frameWhy(head, format, size)
  return frame ? `a picture inside the SVG: ${frame}` : undefined
}

function embeddedPixels(href: string): number {
  const data = DATA.exec(href)
  const format = (data?.[1]?.toLowerCase() === 'jpg' ? 'jpeg' : data?.[1]?.toLowerCase()) as ImageFormat
  const head = data ? headBytes(href.slice(data[0].length)) : undefined
  const size = head ? imageSize(head, format) : undefined
  return size ? size.width * size.height : 0
}

// The first bytes of base64 text, enough for any header the size is read from.
function headBytes(base64: string): Uint8Array | undefined {
  try {
    const clean = base64.slice(0, 360_000).replace(/\s+/g, '')
    return fromBase64(clean.slice(0, Math.floor(clean.length / 4) * 4))
  } catch {
    return undefined
  }
}
