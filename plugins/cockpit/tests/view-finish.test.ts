import { expect, test } from 'claude-code/testing'

import { TEX_LIMITS, checkTex, finalMath, stripComments, texDocument } from '../hooks/view/math'
import { splitDocument } from '../hooks/view/parts'
import type { PicturePart, TextPart } from '../hooks/view/parts'
import { secretWhy, sniff } from '../hooks/view/model'
import { svgWhy } from '../hooks/view/svg'
import { foldersUnder } from '../hooks/view/typeset'

// Found when the earlier fixes were checked again at 9f90b28: each of these failed before its fix.

const shape = '<rect width="1" height="1"/>'
const svg = (inside: string, ns = '') => `<svg xmlns="http://www.w3.org/2000/svg" ${ns}>${inside}</svg>`
// Eight levels of ten: a hundred million shapes once every copy is drawn.
const copies = (ref: (id: string) => string, ns = '') =>
  svg(`<defs><g id="a0">${shape.repeat(10)}</g>${Array.from({ length: 8 }, (_, i) => `<g id="a${i + 1}">${ref(`a${i}`).repeat(10)}</g>`).join('')}</defs>${ref('a8')}`, ns)
const masks = (attr: string, tag: string) =>
  svg(`<defs><${tag} id="a0">${shape.repeat(10)}</${tag}>${Array.from({ length: 8 }, (_, i) => `<${tag} id="a${i + 1}">${`<rect width="1" height="1" ${attr}="url(#a${i})"/>`.repeat(10)}</${tag}>`).join('')}</defs><rect width="9" height="9" ${attr}="url(#a8)"/>`)

test('an SVG is counted as typst draws it: every address an element carries, every mask and clip, and no < stepped over', () => {
  const X = 'xmlns:xlink="http://www.w3.org/1999/xlink"'
  // Two addresses on one element, the harmless one first or last: both are counted.
  expect(svgWhy(copies(id => `<use xlink:href="#${id}" href="#none"/>`, X))).toMatch(/more than 50,000 shapes/)
  expect(svgWhy(copies(id => `<use href="#none" xlink:href="#${id}"/>`, X))).toMatch(/more than 50,000 shapes/)
  expect(svgWhy(svg('<image href="data:image/png;base64,AAAA" xlink:href="/etc/hosts"/>', X))).toMatch(/isn't drawn/)
  // A `<` in a value is no XML: a reader that stepped over it stepped over the element.
  expect(svgWhy(copies(id => `<use data-x="<" href="#${id}"/>`))).toMatch(/a < that opens no tag/)
  // A mask or a clip draws what it names again, as an attribute or in a style.
  expect(svgWhy(masks('mask', 'mask'))).toMatch(/more than 50,000 shapes/)
  expect(svgWhy(masks('clip-path', 'clipPath'))).toMatch(/more than 50,000 shapes/)
  expect(svgWhy(masks('mask', 'mask').replace(/mask="url\((#a\d)\)"/g, 'style="mask:url($1)"'))).toMatch(/more than 50,000 shapes/)
  // A style sheet's mask applies to any element, and to the mask's own: refused, since it can't be counted here.
  expect(svgWhy(svg(`<style>rect{mask:url(#m)}</style><defs><mask id="m">${shape.repeat(300)}</mask></defs>${shape.repeat(300)}`))).toMatch(/style sheet masks, clips or marks/)
  // An escape in a style spells `url(` without its letters, and a character reference does in a style sheet's text.
  expect(svgWhy(svg('<style>rect{fill:\\75rl(http://x.y/z)}</style><rect/>'))).toMatch(/holds a backslash/)
  expect(svgWhy(svg('<rect style="fill:\\75rl(http://x.y/z)"/>'))).toMatch(/holds a backslash/)
  expect(svgWhy(svg('<style>rect{fill:&#117;rl(http://x.y/z)}</style><rect/>'))).toMatch(/loads files/)
  // The ordinary ones are still drawn.
  expect(svgWhy(svg(`<defs><clipPath id="c">${shape}</clipPath><linearGradient id="g"><stop offset="0"/></linearGradient></defs><rect clip-path="url(#c)" fill="url(#g)" width="9" height="9"/>`))).toBeUndefined()
  expect(svgWhy(svg(`<style>.a{fill:url(#g)}</style><defs><linearGradient id="g"><stop offset="0"/></linearGradient></defs>${shape.repeat(50)}`))).toBeUndefined()
  expect(svgWhy(svg('<title>Fish &amp; chips</title><text>1 &lt; 2</text>'))).toBeUndefined()
})

const nest = (open: string, n: number) => `${open.repeat(n)}x${'}'.repeat(n)}`

test('a formula that would never end, or set its ink outside what is measured, is refused before latex runs', () => {
  // Each of these sets its body in all four styles: twelve deep is sixteen million settings.
  expect(checkTex(nest('\\phantom{', 12))).toMatchObject({ isOk: false, why: expect.stringMatching(/inside one another/) })
  expect(checkTex(nest('\\sqrt[3]{', 12))).toMatchObject({ isOk: false })
  expect(checkTex(nest('\\sqrt[{3}]{\\text{', 4))).toMatchObject({ isOk: false })
  expect(checkTex(nest('\\phantom{', TEX_LIMITS.manifold))).toEqual({ isOk: true })
  // A plain root sets its body once, and side by side is not inside.
  expect(checkTex(nest('\\sqrt{', 12))).toEqual({ isOk: true })
  expect(checkTex(Array.from({ length: 30 }, () => '\\text{a}').join(' + '))).toEqual({ isOk: true })
  // A gap after a line: small and never negative, however TeX would read the number.
  for (const gap of ['[6pt]', '[1em]', '[ 0.5cm ]', '*[2ex]']) expect([gap, checkTex(`a \\\\${gap} b`).isOk]).toEqual([gap, true])
  for (const gap of ['[16000pt]', '[-8000pt]', '[-1pt]', ' [16000pt]', '["3E80pt]', "['37200pt]", '[1in]', '[3cm]', '[10pt plus 1fil]', '[999em]', '[.5\\textwidth]']) expect([gap, checkTex(`a \\\\${gap} b`).isOk]).toEqual([gap, false])
  // Brackets that hold no number are brackets.
  expect(checkTex('a \\\\ [x, y]')).toEqual({ isOk: true })
  // `\!` pulls back: a few are spacing, two thousand set ink far outside the box.
  expect(checkTex(`a${'\\!'.repeat(TEX_LIMITS.backspaces)}b`)).toEqual({ isOk: true })
  expect(checkTex(`a${'\\!'.repeat(TEX_LIMITS.backspaces + 1)}b`)).toMatchObject({ isOk: false })
  // A bare % on a formula's only line would hide what follows it without a word; `\%` is a percent sign.
  expect(checkTex('50% of x')).toMatchObject({ isOk: false, why: expect.stringMatching(/write \\%/) })
  expect(finalMath({ tex: '50% of x', isDisplay: true })).toMatchObject({ isOk: false })
  expect(checkTex('50\\% of x')).toEqual({ isOk: true })
  // Stacked limits are ordinary.
  expect(finalMath({ tex: '\\sum_{\\substack{0 \\le i < n \\\\ i \\ne j}} a_i', isDisplay: true }).isOk).toBe(true)
})

test('what latex measures is what dvipng draws: the resolution is given, and \\smash hides no height', () => {
  const doc = texDocument([{ tex: 'a + \\smash{b}', isDisplay: true }], 'any', 240)
  // Measured for the resolution it is drawn at: 3000 pixels at 240 dots an inch.
  expect(doc).toContain('>903pt')
  expect(doc).toContain('\\renewcommand\\smash[2][]{#2}')
  expect(doc.indexOf('\\renewcommand\\smash')).toBeLessThan(doc.indexOf('\\begin{document}'))
  // @ts-expect-error the resolution has no default: a measure for another one would let a larger picture through.
  expect(() => texDocument([{ tex: 'x', isDisplay: true }], 'any')).not.toThrow()
})

test('with no home folder known, no picture is kept anywhere, and each says so', () => {
  expect(foldersUnder('')).toEqual({ why: 'no home folder is known, so no picture can be kept or drawn' })
  expect(foldersUnder('/state')).toEqual({ root: '/state/cockpit/view', pictures: '/state/cockpit/view/pictures', work: '/state/cockpit/view/work' })
})

test("a private key is one under any name, and the project's folder is told to the list of closed files", () => {
  const head = (text: string) => new TextEncoder().encode(text)
  const key = `-----BEGIN OPENSSH ${'PRIVATE'} KEY-----\nb3BlbnNzaC1rZXk\n`
  expect(sniff(head(key), 'id_ed25519.md')).toEqual({ kind: 'other', what: 'a private key, which stays closed' })
  expect(sniff(head(`# Keys\n\nA key file starts with a line of dashes.\n`), 'keys.md')).toEqual({ kind: 'markdown' })
  // A project that is itself called `secrets` is not locked whole; a `secrets` folder above the project is.
  expect(secretWhy('/w/secrets/notes.txt', '/w/secrets')).toBeUndefined()
  expect(secretWhy('/w/secrets/notes.txt', '/w/secrets/app')).toMatch(/^not shown: it is in a folder/)
  // A relative path is placed in the project before it is judged.
  expect(secretWhy('../.aws/config', '/home/me/project')).toMatch(/^not shown: it /)
})

test('a comment is read as TeX reads it, before anything is checked: it hides its own line and joins the next', () => {
  // A comment in a formula of several lines hides the rest of its line and nothing else.
  expect(stripComments('x^2 % the square\n+ y^2 = r^2')).toEqual({ text: 'x^2 + y^2 = r^2', isLost: false })
  expect(finalMath({ tex: 'x^2 % the square\n+ y^2 = r^2', isDisplay: true })).toEqual({ isOk: true, body: '\\displaystyle x^2 + y^2 = r^2' })
  // To TeX `\in%` and `put` on the next line are one command: they are one here too, and it is refused.
  expect(stripComments('\\in%\n  put{/etc/hosts}').text).toBe('\\input{/etc/hosts}')
  expect(checkTex('\\in%\n  put{/etc/hosts}')).toEqual({ isOk: false, why: '\\input is not allowed' })
  expect(finalMath({ tex: 'x \\wr%\nite18{id}', isDisplay: true })).toMatchObject({ isOk: false })
  // `\%` is a percent sign, and after two backslashes a % is a comment again.
  expect(stripComments('5\\% of x').text).toBe('5\\% of x')
  expect(stripComments('a \\\\% note\nb').text).toBe('a \\\\b')
  // Nothing sent to latex holds a bare %: each formula stands on lines of its own all the same.
  const doc = texDocument([{ tex: 'x + 1 %', isDisplay: true }], 'any', 192)
  expect(doc).toContain('$\\displaystyle x + 1\n$')
  expect(doc.slice(doc.indexOf('\\begin{document}'))).not.toMatch(/[^\\]%./)
})

test('a formula inside the words of a formula is one; a dollar anywhere else would end the formula itself', () => {
  expect(checkTex('f(n) = \\begin{cases} n/2 & \\text{if $n$ is even} \\\\ 3n+1 & \\text{otherwise} \\end{cases}')).toEqual({ isOk: true })
  expect(checkTex('\\textbf {a $x_{1}$ and $y$}')).toEqual({ isOk: true })
  for (const tex of ['x $ y', '\\text{a $x$} $ y $', '\\text{a $x}', '\\text{a ${x$}}', '\\mathrm{$x$}', '\\frac{$a$}{b}', '\\text{$\\input{x}$}', '{$x$}']) expect([tex, checkTex(tex).isOk]).toEqual([tex, false])
})

test('a formula may have a suffix right after it; a shell variable is none; a path too long to be a file says so', () => {
  const text = (md: string) => splitDocument(md).parts.filter((p): p is TextPart => p.kind === 'text').map(p => p.text).join('|')
  expect(text('The $n$th term, $x$\'s value, and "$y$" in quotes.')).toBe('The *n*th term, *x*\'s value, and "*y*" in quotes.')
  expect(text('Add $HOME/bin:$PATH to it, or $FOO$BAR.')).toBe('Add $HOME/bin:$PATH to it, or $FOO$BAR.')
  expect(text('It costs $5 and $10.')).toBe('It costs $5 and $10.')
  // A picture named in the middle of a sentence leaves its words there; one on a line of its own leaves nothing.
  expect(text('See ![the loss](out/loss.png) for more.')).toBe('See the loss for more.')
  expect(text('Before.\n\n![the loss](out/loss.png)\n\nAfter.')).toBe('Before.|After.')
  const long = splitDocument(`![x](${'a/'.repeat(50_000)}p.png)`).parts.filter((p): p is PicturePart => p.kind === 'picture')
  expect(long.length).toBe(1)
  expect(long[0]).toMatchObject({ type: 'image', why: 'not drawn: its path is longer than any file can have' })
  expect(long[0]?.source.length).toBeLessThanOrEqual(200)
  expect(long[0]?.source.endsWith('…')).toBe(true)
})
