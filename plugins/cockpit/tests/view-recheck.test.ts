import { expect, test } from 'claude-code/testing'

import { TEX_ENV } from '../hooks/view/argv'
import { coverAll } from '../hooks/view/cover'
import { skippedRows } from '../hooks/view/layout'
import { TEX_LIMITS, checkTex, finalMath, texDocument } from '../hooks/view/math'
import { planFileWhy } from '../hooks/view/model'
import { MAX_DOC, breakFileAddresses, keptText, skippedWords, splitDocument } from '../hooks/view/parts'
import type { PicturePart, TextPart } from '../hooks/view/parts'
import { svgWhy } from '../hooks/view/svg'

// Found when the fixes were checked a second time, at c5cf6d0: each of these failed before its fix.

const textOf = (markdown: string, isStranger = false) =>
  splitDocument(markdown, { isStranger })
    .parts.filter((p): p is TextPart => p.kind === 'text')
    .map(p => p.text)
    .join('\n')
const pictureOf = (markdown: string) => splitDocument(markdown).parts.find((p): p is PicturePart => p.kind === 'picture')
const nest = (open: string, n: number) => `${open.repeat(n)}x${'}'.repeat(n)}`

test("an array's columns are letters only: a preamble that repeats or sets ink between columns never reaches latex", () => {
  // 327 characters that passed the list and TeX's measure, and came out of dvipng 21,040 pixels wide.
  const columns = 100
  const wide = `\\begin{array}{*{${columns}}{c@{${'\\!'.repeat(40)}}}} a${'&'.repeat(columns - 1)}a${'\\\\[60pt]'.repeat(13)} a \\end{array}`
  expect(wide.length).toBeLessThan(400)
  expect(checkTex(wide)).toMatchObject({ isOk: false, why: expect.stringMatching(/columns may only be l, c, r and \|/) })
  expect(finalMath({ tex: wide, isDisplay: true }).isOk).toBe(false)
  expect(() => texDocument([{ tex: wide, isDisplay: true }], 'any', 192)).toThrow(/not typeset/)
  // A repeat count that keeps latex busy until its time limit.
  expect(checkTex('\\begin{array}{*{99999999}{c}} a \\end{array}').isOk).toBe(false)
  for (const bad of ['{c@{\\!}c}', '{p{3cm}}', '{>{x}c}', ' c', '[x]{c}', '{}', `{${'c'.repeat(TEX_LIMITS.columns + 1)}}`, '\n\n{*{3}{c}}']) expect([bad, checkTex(`\\begin{array}${bad} a \\end{array}`).isOk]).toEqual([bad, false])
  for (const good of ['{l|c r}', '[t]{cc}', ' {c}', '\n{||l||}', `{${'c'.repeat(TEX_LIMITS.columns)}}`]) expect([good, checkTex(`\\begin{array}${good} a \\end{array}`)]).toEqual([good, { isOk: true }])
  // The other layouts that take an argument, and the rule that spans columns one at a time.
  expect(checkTex('\\begin{alignedat}{2} a &= b \\end{alignedat}')).toEqual({ isOk: true })
  expect(checkTex('\\begin{alignedat}{99999} a \\end{alignedat}').isOk).toBe(false)
  expect(checkTex('\\sum_{\\begin{subarray}{l} i \\\\ j \\end{subarray}} x')).toEqual({ isOk: true })
  expect(checkTex('\\begin{subarray}{*{9}{c}} i \\end{subarray}').isOk).toBe(false)
  expect(checkTex('\\begin{array}{cc} a & b \\\\ \\cline{1-2} c & d \\end{array}')).toEqual({ isOk: true })
  expect(checkTex('\\begin{array}{cc} a \\\\ \\cline{1-99999999} \\end{array}').isOk).toBe(false)
  // A layout the outer one is rewritten to is checked as sent.
  expect(finalMath({ tex: '\\begin{align} a &= b \\\\ c &= d \\end{align}', isDisplay: true }).isOk).toBe(true)
  // The lock behind the door: a box narrower than nothing holds ink pulled out of it, and stops latex.
  expect(texDocument([{ tex: 'a', isDisplay: true }], 'any', 192)).toContain('\\ifdim\\wd\\card<0pt \\errmessage{the formula is set outside its own box}\\fi')
})

test('every command with an argument counts when they stand inside one another, whatever its name', () => {
  // \overrightarrow sets its argument four times: nine deep took latex seven seconds here.
  expect(checkTex(nest('\\overrightarrow{', TEX_LIMITS.manifold + 1))).toMatchObject({ isOk: false, why: expect.stringMatching(/inside one another/) })
  expect(checkTex(nest('\\overleftarrow{', TEX_LIMITS.manifold + 1)).isOk).toBe(false)
  expect(checkTex(nest('\\overrightarrow{', TEX_LIMITS.manifold))).toEqual({ isOk: true })
  // A name no list has, with a group after it, counts as one that multiplies.
  expect(checkTex('\\alpha{\\beta{\\gamma{\\delta{\\epsilon{\\zeta{x}}}}}}').isOk).toBe(false)
  // Those seen to set their argument once may go deeper, but not without end: \widehat never ends at 38.
  expect(checkTex(nest('\\widehat{', TEX_LIMITS.nested))).toEqual({ isOk: true })
  expect(checkTex(nest('\\widehat{', TEX_LIMITS.nested + 1))).toMatchObject({ isOk: false, why: expect.stringMatching(/commands inside one another/) })
  expect(checkTex(nest('\\frac{1}{', TEX_LIMITS.nested + 1)).isOk).toBe(false)
  // What people write stays typeset.
  for (const fine of ['x \\in [0, 1]', '\\frac{\\partial}{\\partial x}\\left(\\frac{a}{\\sqrt{\\hat{\\mathbf{x}}_{\\text{a}}}}\\right)', '\\operatorname*{argmax}_{x} f(x)', '\\left\\{ \\begin{aligned} a \\\\ b \\end{aligned} \\right.', Array.from({ length: 30 }, () => '\\vec{a}').join(' + ')])
    expect([fine, checkTex(fine)]).toEqual([fine, { isOk: true }])
})

test('latex is told to build no font, whatever a formula names', () => {
  expect(TEX_ENV).toMatchObject({ MKTEXTFM: '0', MKTEXMF: '0', MKTEXPK: '0', MKTEXTEX: '0', openout_any: 'p' })
  for (const tex of ['\\font\\x=nobodyknows', '\\in^^70ut{x}', '\\makeatletter\\@@input{x}', '\\text{\\read16 to \\x}', '\\errorstopmode', '\\batchmode', '\\scrollmode', '\\nonstopmode']) expect([tex, checkTex(tex).isOk]).toEqual([tex, false])
})

// What a stranger's text looks like: the word joiner takes no room.
const drawn = (text: string) => textOf(text, true).replaceAll('\u2060', '')
// Whether a reader could still find an address of a file in it: read as the loosest reader would, with
// every character reference decoded, and every backslash, tab and line end gone. Written here on its own, so that
// it doesn't repeat the pattern it checks.
const NAMED: Record<string, string> = { colon: ':', Tab: '\t', NewLine: '\n', sol: '/' }
const isLive = (text: string) => {
  const read = text
    .replace(/&(?:#x([0-9a-f]{1,6})|#([0-9]{1,7})|([a-z]+));/gi, (all, hex: string, dec: string, name: string) => (name ? (NAMED[name] ?? all) : String.fromCodePoint(Math.min(0x10ffff, hex ? parseInt(hex, 16) : Number(dec)))))
    .replace(/[\\\t\r\n]/g, '')
  return [...read.matchAll(/file:(.?)/giu)].some(m => m[1] === '/' || (m[1] !== '' && m[1] !== ' ' && !/[\p{L}\p{N}]/u.test(read[m.index - 1] ?? '')))
}

test("a stranger's link definition defines nothing when it leads to a file, wherever on its line it stands", () => {
  // Behind a quote's or a list's marks, and with an escaped bracket in its label: Markdown finds all three.
  for (const [text, look] of [
    ['[x][r]\n\n> [r]: fi&#108;e:///etc/passwd', '[x][r]\n\n> \\[r]: `fi&#108;e:///etc/passwd`'],
    ['[x][r]\n\n- [r]: file&colon;///etc/passwd', '[x][r]\n\n- \\[r]: `file&colon;///etc/passwd`'],
    ['[x][a\\]b]\n\n[a\\]b]: fi&#108;e:///etc/passwd', '[x][a\\]b]\n\n\\[a\\]b]: `fi&#108;e:///etc/passwd`'],
    ['> - 1. [r]: FILE:///etc/passwd', '> - 1. \\[r]: `FILE:///etc/passwd`'],
    // One that isn't read to its end is none either, and the address behind it is no link.
    ['[x]: http://a.b file:///tmp/b', '\\[x]: http://a.b `file:///tmp/b`'],
    ['[x]:\n  file:///tmp/b', '\\[x]:\n  `file:///tmp/b`'],
    // A label goes on over the end of a line, and marks may go as deep as they like.
    ['[x][s 9]\n\n[s\n9]: fi&#108;e:///tmp/x', '[x][s 9]\n\n\\[s\n9]: `fi&#108;e:///tmp/x`'],
    [`[x][u 2]\n\n[u\n${' '.repeat(260)}2]: fi&#108;e:///tmp/x`, `[x][u 2]\n\n\\[u\n${' '.repeat(260)}2]: \`fi&#108;e:///tmp/x\``],
    [`[x][t1]\n\n${'> '.repeat(14)}[t1]: file&colon;///tmp/x`, `[x][t1]\n\n${'> '.repeat(14)}\\[t1]: \`file&colon;///tmp/x\``],
  ] as const) {
    expect(drawn(text)).toBe(look)
    expect([text, isLive(textOf(text, true))]).toEqual([text, false])
  }
  // A label too long to read defines nothing.
  expect(textOf(`[${'a'.repeat(1200)}]: fi&#108;e:///tmp/x`, true).startsWith('\\[aaa')).toBe(true)
  // A definition that leads to the web is kept as written, title and all.
  const kept = '[x][r] and [y][s]\n\n> [r]: https://a.b/c "title"\n\n- [s]: <https://a.b/d>\n\n[t\\]u]: https://a.b/e'
  expect(textOf(kept, true)).toBe(kept)
  // Claude's own words are drawn as the chat draws them.
  expect(textOf('[r]: file:///work/notes.md')).toBe('[r]: file:///work/notes.md')
})

test("no reader finds a file: address in a stranger's finished text, in code or out of it, and nothing changes on screen", () => {
  // Put together by an earlier step, in every spelling, and in what one reader takes for code and another doesn't.
  const [B, F] = ['`', 'file:///tmp/x']
  const spelled = [F, 'FILE:/tmp/x', 'fi&#108;e:///tmp/x', '&#102;&#x69;&#0108;&#X65;&#58;///tmp/x', 'file&colon;///tmp/x', 'f\\ile\\:///tmp/x', 'f&Tab;i&NewLine;le:///tmp/x', 'fi\tle:///tmp/x', 'file:x', 'file:&#47;tmp/x']
  const around = ['A', '<A>', '[x](A)', '[x](<A>)', '![A](a.png)', '[x][r]\n\n[r]: A', '[^1]: A', '`A`', '`[x](A)`', 'a `b\nA` c', '\\`[x](A)\\`', '- `a\n- [x](A) `', '| `a | [x](A) ` |\n|---|---|\n| 1 | 2 |', '<span title="`">[x](A)</span>`', '<!-->[x](A)-->', '- ```\n[x](A)', '```\nA\n```', '<div>\n```\n\n[x](A)\n\n```', '[a]: x "\n```\n"\n[x](A)\n```\n```', '    A', '# a \\` b\n[r\\`]: A\n\n[x][r\\`]']
  for (const address of spelled) {
    for (const place of around) {
      const text = place.replaceAll('A', () => address)
      expect([text, isLive(textOf(text, true))]).toEqual([text, false])
      expect([text, isLive(breakFileAddresses(text))]).toEqual([text, false])
      expect(breakFileAddresses(text).replaceAll('\u2060', '')).toBe(text)
    }
  }
  for (const made of ['fi![le:///tmp/x](a.png)', '![fi](a.png)le:///tmp/x', `${B}${B}${B}a\n${F}`]) expect([made, isLive(textOf(made, true))]).toEqual([made, false])
  // A word that only ends in "file", and the word in a sentence, are left alone.
  const asIs = 'see profile:settings, Dockerfile:12, this file: notes.md, a file:\nand https://a.b/?a=1'
  expect(breakFileAddresses(asIs)).toBe(asIs)
  expect(breakFileAddresses('file:x and FILE:///y')).toBe('f\u2060ile:x and F\u2060ILE:///y')
})

test("random texts put together from Markdown's own signs hold no file: address either", { timeoutMs: 60_000 }, () => {
  const pieces = ['`', '``', '```', '~~~', '[', ']', '(', ')', '](', ']: ', '[r]: ', '[x][r]', '<', '>', '<!--', '-->', '<b title="', '"', '- ', '> ', '| ', '|---|', '# ', '\n', '\n\n', '    ', '\\', ' ', 'a', '$x$', '![', '](a.png)', 'file:///x', 'FILE:/x', 'fi&#108;e:///x', 'file&colon;//x', 'f\\ile:x', '&#x66;ile:/x', 'fi', 'le:///x', 'https://a.b']
  // A row of numbers that looks like chance and is the same each time.
  let seed = 7
  const next = (n: number) => ((seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648), seed % n)
  for (let i = 0; i < 2500; i++) {
    const text = Array.from({ length: 3 + next(14) }, () => pieces[next(pieces.length)]).join('')
    if (isLive(textOf(text, true))) expect(text).toBe('a text with no address a reader could find')
  }
})

test('a link to a file reads as its words and its address, whatever backticks stand around it', () => {
  const [B, F] = ['`', 'file:///tmp/x']
  const [L, gone] = [`[x](${F})`, `x (${B}${F}${B})`]
  for (const [text, look] of [
    // An escaped backtick opens no code span.
    [`\\${B}${L}\\${B}`, `\\${B}${gone}\\${B}`],
    [`a \\${B} b ${L} c \\${B} d`, `a \\${B} b ${gone} c \\${B} d`],
    [`<!-->${L}-->`, `<!-->${gone}-->`],
    [`- ${B.repeat(3)}\n${L}`, `- ${B.repeat(3)}\n${gone}`],
    // Spans pair as Markdown pairs them, by runs of one length: over a line's end, and around a longer run.
    [`a ${B}b\nc${B} ${L} ${B}d${B}`, `a ${B}b\nc${B} ${gone} ${B}d${B}`],
    [`${B}a ${B}${B} b${B} ${L} ${B}c${B}`, `${B}a ${B}${B} b${B} ${gone} ${B}c${B}`],
    // What stands in a code span is code, and is drawn as written.
    [`${B}a ${L}${B}`, `${B}a ${L}${B}`],
  ] as const) {
    expect(drawn(text)).toBe(look)
    expect([text, isLive(textOf(text, true))]).toEqual([text, false])
  }
  // A harmless text with pipes, tags and dollars stays as it is.
  const code = `${B}a [x](https://a.b/c) $y$${B} and ${B}${B}b ${B} c${B}${B} and ${B}d ${B}${B} e${B}`
  expect(textOf(code, true)).toBe(code)
  const readme = `Use ${B}a | b${B} and ${B}$HOME${B}.\n\n| x | y |\n|---|---|\n| ${B}$A | $B${B} | 2 |\n\n<details><summary>More</summary>\n\n${B}code $x$${B}\n\n</details>`
  expect(textOf(readme, true)).toBe(readme)
  // The same pairing in Claude's own words: an escaped sign is itself, and a fence that its list item ends is over.
  expect(textOf(`${B}a ${B}${B} $x$ b${B} and $y$`)).toBe(`${B}a ${B}${B} $x$ b${B} and *y*`)
  expect(textOf(`${B}$x$${B}${B}b`)).toBe(`${B}*x*${B}${B}b`)
  expect(textOf(`\\${B}$x$\\${B} and \\*$y$\\*`)).toBe(`\\${B}*x*\\${B} and \\**y*\\*`)
  expect(textOf(`- ${B.repeat(3)}\n  code $a$\nafter $x$`)).toBe(`- ${B.repeat(3)}\n  code $a$\nafter *x*`)
})

test('a fence that opens on a list marker is code: nothing in it is read as a formula', () => {
  const code = '- ```python\n  a = "$x$"\n\n  b = "$y$"\n  ```'
  expect(textOf(`${code}\n`)).toBe(code)
  expect(textOf('1. - ```\n     $a$ and $b$\n\n     $c$\n     ```')).toBe('1. - ```\n     $a$ and $b$\n\n     $c$\n     ```')
  // Unclosed, it is code to its end; and a picture's fence there is a picture.
  expect(textOf('- item\n- ```\n  $a$\n\n  $b$')).toBe('- item\n- ```\n  $a$\n\n  $b$')
  expect(pictureOf('1. ```mermaid\n   graph TD\n     A --> B\n   ```\n2. next')?.type).toBe('diagram')
  // A list item that only looks near: a formula in it is still one.
  expect(textOf('- `x` and $y$')).toBe('- `x` and *y*')
})

test('what a diagram leaves out reads as a sentence for every kind, and wraps', () => {
  expect(skippedWords([])).toBeUndefined()
  expect(skippedWords(['subgraph boxes', 'notes'])).toBe('drawn without its subgraph boxes, notes')
  // States inside a state are drawn inside it: nothing is left out.
  const state = pictureOf('```mermaid\nstateDiagram-v2\n  [*] --> X\n  state X {\n    a --> b\n  }\n```')
  expect(state?.scene).toBeDefined()
  expect(state?.skipped).toBeUndefined()
  const sequence = pictureOf('```mermaid\nsequenceDiagram\n  A->>B: hi\n  what is this\n  box Blue\n  ??? again\n```')
  expect(sequence?.skipped).toBe('drawn without its boxes around participants; 2 lines could not be read')
  expect(sequence?.alt).toMatch(/; drawn without its boxes around participants; 2 lines could not be read$/)
  expect(pictureOf('```mermaid\nsequenceDiagram\n  A->>B: hi\n  what is this\n```')?.skipped).toBe('1 line could not be read')
  // Its rows are counted as it wraps: 70 characters take three rows of 28.
  expect(skippedRows(sequence as PicturePart, 28)).toBe(3)
  expect(skippedRows(sequence as PicturePart, 100)).toBe(1)
  expect(skippedRows({ ...(sequence as PicturePart), skipped: undefined }, 28)).toBe(0)
})

test("a plan's file is one only by a path that ends in .md and isn't closed", () => {
  expect(planFileWhy('/home/me/.claude/plans/a-b.md', '/work/repo')).toBeUndefined()
  expect(planFileWhy('/home/me/.claude/plans/A.MD', '/work/repo')).toBeUndefined()
  expect(planFileWhy('/work/repo/.env', '/work/repo')).toBe("the plan's file isn't a Markdown file")
  expect(planFileWhy('/work/repo/plan.txt', '/work/repo')).toBe("the plan's file isn't a Markdown file")
  expect(planFileWhy('/work/repo/.env.md', '/work/repo')).toMatch(/^the plan's file is not read: it /)
  expect(planFileWhy('/home/me/.ssh/id_rsa.md', '/work/repo')).toMatch(/^the plan's file is not read: it /)
})

test("a style sheet may paint with a gradient and nothing else: its masks would be drawn by a power", () => {
  const svg = (inside: string) => `<svg xmlns="http://www.w3.org/2000/svg">${inside}</svg>`
  const shape = '<rect width="1" height="1"/>'
  // Ten classes that point at one another: 110 elements, ten thousand million shapes.
  let chain = `<style>${Array.from({ length: 10 }, (_, i) => `.c${i}{mask:url(#m${i})}`).join('')}</style><defs>`
  for (let i = 0; i < 10; i++) chain += `<mask id="m${i}">${`<rect class="c${i + 1}" width="1" height="1"/>`.repeat(10)}</mask>`
  expect(svgWhy(svg(`${chain}</defs><rect class="c0" width="9" height="9"/>`))).toBe("an SVG whose style sheet masks, clips or marks isn't drawn")
  expect(svgWhy(svg(`<style>.a{clip-path:url(#c)}</style><defs><clipPath id="c">${shape}</clipPath></defs>${shape}`))).toMatch(/style sheet masks/)
  expect(svgWhy(svg(`<style>.a{fill:url(#g)}</style><defs><radialGradient id="g"><stop offset="0"/></radialGradient></defs>${shape.repeat(50)}`))).toBeUndefined()
  // Of two elements with one id, typst draws the first: that one is counted.
  const dear = `<g id="a">${shape.repeat(300)}</g>`
  const cheap = `<g id="a">${shape}</g>`
  const uses = '<use href="#a"/>'.repeat(300)
  expect(svgWhy(svg(`<defs>${cheap}${dear}</defs>${uses}`))).toBeUndefined()
  expect(svgWhy(svg(`<defs>${dear}${cheap}</defs>${uses}`))).toMatch(/more than 50,000 shapes/)
})

test('a text is cut with a margin before it is covered: a credential that straddles the cut is never left in halves', () => {
  const token = 'ghp' + '_' + 'x'.repeat(36)
  for (const at of [MAX_DOC - 20, MAX_DOC - 1, MAX_DOC + 8192 - 12]) {
    const kept = keptText(`${'a '.repeat(at / 2)}${at % 2 ? ' ' : ''}${token} tail`)
    expect([at, kept.text.length <= MAX_DOC, /ghp_|x{6}/.test(kept.text)]).toEqual([at, true, false])
    expect(kept.cut).toBeGreaterThanOrEqual(at < MAX_DOC - 10 ? 0 : 1)
  }
  expect(keptText('short')).toEqual({ text: 'short', cut: 0 })
})

test('a private key is covered whole as it will be drawn: written with entities, behind a backslash, or cut short', () => {
  const line = (n: number) => 'Ab3d'.repeat(n / 4)
  const dashes = '-'.repeat(5)
  const block = [`${dashes}BEGIN RSA PRIVATE KEY${dashes}`, line(64), line(64), `${dashes}END RSA PRIVATE KEY${dashes}`]
  for (const written of [block.join('\n'), block.join('\n').replace(/A/g, '&#x41;'), block.join('\n').replace(/b3/g, 'b&#x33;').replace(dashes, `\\${dashes}`), block.slice(0, 3).join('\n'), block.slice(0, 2).join('\n').replace(/A/g, '&#65;')]) {
    const covered = coverAll(`Here:\n\n${written}\n\nafter`)
    expect([written.slice(0, 50), /Ab3dAb3d|(A|&#x41;|&#65;)b(3|&#x33;)d/.test(covered)]).toEqual([written.slice(0, 50), false])
    expect(covered).toContain('…')
    expect(covered.startsWith('Here:')).toBe(true)
  }
})
