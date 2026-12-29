import { expect, test } from 'claude-code/testing'

import { expectedCells, pictureKey, sceneFor } from '../hooks/view/layout'
import { maxFormulaPoints, texDocument, texPages } from '../hooks/view/math'
import { fitCells, frameWhy, imageSize, parsePdfInfo, secretWhy, sniff } from '../hooks/view/model'
import { splitDocument } from '../hooks/view/parts'
import type { PicturePart } from '../hooks/view/parts'
import { SVG_LIMITS, svgWhy } from '../hooks/view/svg'

// Found by review at a51cca4: each of these failed before its fix.

const bytes = (...list: (number | string)[]) => new Uint8Array(list.flatMap(x => (typeof x === 'string' ? [...x].map(c => c.charCodeAt(0)) : [x])))
const le16 = (n: number) => [n & 255, (n >> 8) & 255]
const le24 = (n: number) => [n & 255, (n >> 8) & 255, (n >> 16) & 255]
const le32 = (n: number) => [n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >>> 24) & 255]

// A GIF: its canvas, a global palette, a control extension, then its first frame's descriptor.
const gif = (canvas: [number, number], frame: [number, number], at: [number, number] = [0, 0]) =>
  bytes('GIF89a', ...le16(canvas[0]), ...le16(canvas[1]), 0x80, 0, 0, ...new Array(6).fill(0), 0x21, 0xf9, 4, 0, 0, 0, 0, 0, 0x2c, ...le16(at[0]), ...le16(at[1]), ...le16(frame[0]), ...le16(frame[1]), 0, 2, 2, 0x4c, 0x01, 0, 0x3b)

// A lossless WebP bitstream's header: its signature, then the size less one in fourteen bits each.
const vp8l = (w: number, h: number) => [0x2f, (w - 1) & 255, (((w - 1) >> 8) & 0x3f) | (((h - 1) & 3) << 6), ((h - 1) >> 2) & 255, ((h - 1) >> 10) & 15]

// An extended WebP: its canvas, then an animation frame holding a picture of its own size.
function webp(canvas: [number, number], frame: [number, number], picture = frame) {
  const vp8x = ['VP8X', ...le32(10), 0x02, 0, 0, 0, ...le24(canvas[0] - 1), ...le24(canvas[1] - 1)]
  const anim = ['ANIM', ...le32(6), 0, 0, 0, 0, 0, 0]
  const inner = ['VP8L', ...le32(5), ...vp8l(...picture), 0]
  const anmf = ['ANMF', ...le32(16 + 14), ...le24(0), ...le24(0), ...le24(frame[0] - 1), ...le24(frame[1] - 1), ...le24(100), 0, ...inner]
  return bytes('RIFF', ...le32(4 + 18 + 14 + 38), 'WEBP', ...vp8x, ...anim, ...anmf)
}

test("a GIF is sized by its first frame too: one larger than its canvas, or not found, is refused", () => {
  expect(frameWhy(gif([320, 240], [320, 240]), 'gif', { width: 320, height: 240 })).toBeUndefined()
  expect(frameWhy(gif([10, 10], [60_000, 60_000]), 'gif', { width: 10, height: 10 })).toBe("its first frame (60000×60000) is larger than its canvas (10×10), so it isn't drawn")
  expect(frameWhy(gif([10, 10], [8, 8], [5, 5]), 'gif', { width: 10, height: 10 })).toMatch(/larger than its canvas/)
  expect(frameWhy(bytes('GIF89a', ...le16(10), ...le16(10), 0, 0, 0), 'gif', { width: 10, height: 10 })).toMatch(/run past what was read/)
  expect(frameWhy(bytes('GIF89a', ...le16(10), ...le16(10), 0, 0, 0, 0x3b), 'gif', { width: 10, height: 10 })).toMatch(/holds no frame/)
})

test('an extended WebP is sized by its frames too, and the picture inside each', () => {
  expect(imageSize(webp([320, 240], [320, 240]), 'webp')).toEqual({ width: 320, height: 240 })
  expect(frameWhy(webp([320, 240], [320, 240]), 'webp', { width: 320, height: 240 })).toBeUndefined()
  expect(frameWhy(webp([16, 16], [16_000, 16_000]), 'webp', { width: 16, height: 16 })).toMatch(/16000×16000\) is larger than its canvas/)
  expect(frameWhy(webp([16, 16], [16, 16], [16_000, 16_000]), 'webp', { width: 16, height: 16 })).toMatch(/16000×16000\) is larger/)
  // A plain WebP is its bitstream, which is what the header gives: nothing more to ask.
  expect(frameWhy(bytes('RIFF', 0, 0, 0, 0, 'WEBPVP8L', ...le32(5), ...vp8l(10, 10)), 'webp', { width: 10, height: 10 })).toBeUndefined()
})

const svg = (inside: string) => `<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 10 10">${inside}</svg>`
const png = (w: number, h: number) =>
  btoa(String.fromCharCode(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, ...[w, h].flatMap(n => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]), 8, 6, 0, 0, 0))

test('an SVG is read before typst draws it: its copies are counted, and what it would load is refused', () => {
  // Ten copies of the group below at each of six levels: a million shapes from two kilobytes.
  let defs = '<rect id="l0" width="1" height="1"/>'
  for (let level = 1; level <= 6; level++) defs += `<g id="l${level}">${`<use xlink:href="#l${level - 1}"/>`.repeat(10)}</g>`
  const nested = svg(`<defs>${defs}</defs><use href="#l6"/>`)
  expect(nested.length).toBeLessThan(3000)
  expect(svgWhy(nested)).toBe(`an SVG that comes to more than ${SVG_LIMITS.shapes.toLocaleString('en-US')} shapes once its copies are drawn isn't drawn`)
  // Pictures inside it are held to the same limits as a picture of their own.
  expect(svgWhy(svg(`<image xlink:href="data:image/png;base64,${png(25_000, 2)}" width="10" height="10"/>`))).toMatch(/^a picture inside the SVG is too large to draw: 25000×2 pixels/)
  expect(svgWhy(svg(`<image href="data:image/png;base64,${png(400, 300)}" width="10" height="10"/>`))).toBeUndefined()
  expect(svgWhy(svg('<filter id="f"><feImage href="data:image/png;base64,AAAA"/></filter>'))).toBe("an SVG with filters isn't drawn")
  expect(svgWhy(svg('<image href="/etc/hosts.png" width="1" height="1"/>'))).toBe("an SVG that loads files isn't drawn")
  expect(svgWhy(svg('<use href="other.svg#a"/>'))).toBe("an SVG that loads files isn't drawn")
  expect(svgWhy(svg('<rect style="fill: url(https://x.io/a)" width="1" height="1"/>'))).toBe("an SVG that loads files isn't drawn")
  expect(svgWhy(svg('<style>@import url(https://x.io/a.css);</style>'))).toBe("an SVG whose style loads files or sets markers isn't drawn")
  expect(svgWhy(`<!DOCTYPE svg [<!ENTITY a "aaaaaaaaaa">]>${svg('<text>&a;</text>')}`)).toBe("an SVG that declares entities isn't drawn")
  expect(svgWhy(svg('<pattern id="p" width="0.001" height="0.001"><rect width="1" height="1"/></pattern>'))).toBe("an SVG with patterns isn't drawn")
  expect(svgWhy(svg('<g id="a"><use href="#b"/></g><g id="b"><use href="#a"/></g>'))).toBe("an SVG whose copies loop, or nest too deep, isn't drawn")
  expect(svgWhy(svg('<path marker-mid="url(#m)" d="M0 0 L1 1"/>'))).toBe("an SVG with markers at every point isn't drawn")
  // What a plot or a diagram is made of passes: glyphs drawn by `<use>`, gradients, a marker at each end.
  const glyphs = `<defs><path id="g0" d="M0 0 L1 1"/><marker id="m"><path d="M0 0 L2 1 L0 2 z"/></marker><linearGradient id="lg"><stop offset="0"/></linearGradient></defs>`
  const plot = svg(`${glyphs}${'<use xlink:href="#g0" x="1"/>'.repeat(300)}<path marker-end="url(#m)" fill="url(#lg)" d="M0 0 L5 5"/><!-- a comment <use href="x.svg#a"/> --><![CDATA[ plain ]]>`)
  expect(svgWhy(plot)).toBeUndefined()
  // Hostile shapes of text stay quick: an unclosed quote or comment is read once, not from each `<`.
  const from = performance.now()
  svgWhy(svg('<a b="'.repeat(200_000)))
  svgWhy(svg('<!--'.repeat(200_000)))
  expect(performance.now() - from).toBeLessThan(3000)
})

test('a formula is measured in TeX before dvipng draws it, and each formula is one page', () => {
  expect(maxFormulaPoints(192)).toBe(1129)
  const doc = texDocument([{ tex: 'x', isDisplay: true }], 'any', 192)
  expect(doc).toContain('\\ifdim\\wd\\card>1129pt \\errmessage{the formula is wider than a picture may be}\\fi')
  expect(doc).toContain('\\ifdim\\dimexpr\\ht\\card+\\dp\\card\\relax>1129pt \\errmessage{the formula is taller than a picture may be}\\fi')
  expect(doc).toContain('\\setlength\\textheight{16000pt}')
  expect(texDocument([{ tex: 'x', isDisplay: true }], 'any', 480)).toContain('>451pt')
  expect(texPages('Output written on f.dvi (3 pages, 1234 bytes).')).toBe(3)
  expect(texPages('Output written on f.dvi (1 page, 300 bytes).')).toBe(1)
  expect(texPages('No pages of output.')).toBeUndefined()
})

test('a picture that fills the width keeps its shape: of the rows either side, the truer one', () => {
  // A formula 604×114 pixels at 27 columns: three rows would stretch it by 15%.
  expect(fitCells({ rows: 4, cols: 42 }, { rows: 30, cols: 27 })).toEqual({ rows: 2, cols: 21 })
  expect(fitCells({ rows: 28, cols: 100 }, { rows: 35, cols: 57 })).toEqual({ rows: 16, cols: 57 })
  expect(fitCells({ rows: 10, cols: 80 }, { rows: 30, cols: 40 })).toEqual({ rows: 5, cols: 40 })
})

test('a secret path is judged without case, as this file system opens it', () => {
  for (const p of ['/home/me/.AWS/credentials', '/home/me/.Ssh/id_ED25519', '/w/.Env', '/w/Credentials.JSON', '/home/me/.aws/credentials', '/home/me/.config/gcloud/application_default_credentials.json']) {
    expect([p, secretWhy(p, '/w')?.startsWith('not shown: it ')]).toEqual([p, true])
  }
  for (const p of ['/w/plot.png', '/w/README.md', '/w/aws.md', '/w/id_ed25519.pub']) expect([p, secretWhy(p, '/w')]).toEqual([p, undefined])
})

test("a chart in a narrow pane is laid out at the pane's width, so its words stay near a row tall", () => {
  const csv = `\`\`\`csv\nmonth,users\n${Array.from({ length: 12 }, (_, i) => `2024-${String(i + 1).padStart(2, '0')},${(i + 1) * 10}`).join('\n')}\n\`\`\``
  const [part] = splitDocument(csv).parts.filter((p): p is PicturePart => p.kind === 'picture')
  // A 9pt label's height as a share of a row, at cells 16 by 32 pixels.
  const labelRow = (cols: number) => {
    const room = { cols, rows: 40, aspect: 2, cellHeight: 32, ink: 'any' as const, base: '/w', home: '/h', root: '/w' }
    const scene = sceneFor(part!, room)!
    const cells = fitCells(expectedCells(part!, room), room)
    return (9 * ((cells.cols * 16) / scene.width)) / 32
  }
  for (const cols of [47, 59]) expect(labelRow(cols)).toBeGreaterThan(0.7)
  // Each width its own picture; a wide pane keeps the chart as it was laid out.
  const room = (cols: number) => ({ cols, rows: 40, aspect: 2, cellHeight: 32, ink: 'any' as const, base: '/w', home: '/h', root: '/w' })
  expect(pictureKey(part!, room(47))).not.toBe(pictureKey(part!, room(117)))
  expect(sceneFor(part!, room(117))).toBe(part!.scene)
})

test('from the blind file set: every frame of a GIF, an SVG by any prefix or spelling, a PDF as it is turned', () => {
  // A whole 16 by 16 first frame, then one that says 60000 by 60000.
  const frame = (w: number, h: number) => [0x2c, ...le16(0), ...le16(0), ...le16(w), ...le16(h), 0, 2, 2, 0x4c, 0x01, 0]
  const two = bytes('GIF89a', ...le16(16), ...le16(16), 0, 0, 0, ...frame(16, 16), ...frame(60_000, 60_000), 0x3b)
  expect(frameWhy(two, 'gif', { width: 16, height: 16 })).toBe("a frame of it (60000×60000) is larger than its canvas (16×16), so it isn't drawn")
  expect(frameWhy(bytes('GIF89a', ...le16(16), ...le16(16), 0, 0, 0, ...frame(16, 16), ...frame(8, 8), 0x3b), 'gif', { width: 16, height: 16 })).toBeUndefined()
  expect(frameWhy(bytes('GIF89a', ...le16(16), ...le16(16), 0, 0, 0, ...frame(16, 16)), 'gif', { width: 16, height: 16 })).toMatch(/run past what was read/)
  // `<s:svg>` with `l:href`, and an href spelled in character references, are pictures inside it all the same.
  const head = (text: string) => new TextEncoder().encode(text)
  const prefixed = `<s:svg xmlns:s="http://www.w3.org/2000/svg" xmlns:l="http://www.w3.org/1999/xlink"><s:image l:href="data:image/png;base64,${png(100_000, 100_000)}"/></s:svg>`
  expect(sniff(head(prefixed), 'x.svg')).toEqual({ kind: 'image', format: 'svg' })
  expect(svgWhy(prefixed)).toMatch(/^a picture inside the SVG is too large to draw: 100000×100000/)
  expect(svgWhy(svg(`<image href="&#100;&#x61;ta:image/png;base64,${png(100_000, 100_000)}"/>`))).toMatch(/^a picture inside the SVG is too large/)
  const subset = '<?xml version="1.0"?>\n<!DOCTYPE svg [ <!ENTITY a "<b>"> ]>\n<svg xmlns="http://www.w3.org/2000/svg"><text>&a;</text></svg>'
  expect(sniff(head(subset), 'x.svg')).toEqual({ kind: 'image', format: 'svg' })
  expect(svgWhy(subset)).toBe("an SVG that declares entities isn't drawn")
  // An A4 page turned a quarter is wider than tall.
  expect(parsePdfInfo('Pages:           1\nPage size:       595 x 842 pts (A4)\nPage rot:        90\n')).toMatchObject({ width: 842, height: 595 })
})
