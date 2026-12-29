import { expect, test } from 'claude-code/testing'

import { coverAll, spellsToken } from '../hooks/view/cover'
import { cutText, headOf } from '../hooks/view/text'
import { describeChart, chartFromRows } from '../hooks/view/chart'
import type { Chart } from '../hooks/view/chart'
import { toUnicode } from '../hooks/view/math'
import { leadsToFile, splitDocument } from '../hooks/view/parts'
import type { PicturePart, TextPart } from '../hooks/view/parts'

// Found by review at a51cca4: each of these failed before its fix.

const pictures = (md: string) => splitDocument(md).parts.filter((p): p is PicturePart => p.kind === 'picture')
const texts = (md: string) => splitDocument(md).parts.filter((p): p is TextPart => p.kind === 'text').map(p => p.text)
const token = () => 'ghp' + '_' + 'A1b2'.repeat(10)

test('code is shown as written: no formula, picture or address is read inside it', () => {
  const code = [
    'The plot script:\n\n```python\nimport matplotlib.pyplot as plt\n\nplt.plot(t, y)\nplt.xlabel("$t$ (s)")\nplt.ylabel("$\\sigma^2$")\n```',
    '```js\nconst a = 1\n\nif (/^a$/.test(x)) y = /b$/.test(z)\n```',
    '~~~python\nprint("$x^2$")\n~~~',
    `\`\`\`python\n${'x = 1\n'.repeat(250)}print("$x^2$")\n\`\`\``,
    // An unclosed fence runs to the end, and an info string may hold dollars.
    '```bash\necho $$\n\nThen $x$ is the answer.',
    '``` $x$ is the slope',
    // Four spaces after a blank line: code, a fence in it included.
    'Example:\n\n    $$x$$\n    \\[y\\]',
    'Text\n\n    ```mermaid\n    graph TD\n    ```',
    // In a quote, and in a list.
    '> ```python\n> x = "$a$ ![p](p.png)"\n> ```',
    '- step:\n\n      $$x$$ is code here',
  ]
  for (const md of code) {
    expect(pictures(md)).toEqual([])
    expect(texts(md).join('\n')).toBe(md)
  }
  // An indented line that continues a paragraph is not code: its formula counts.
  expect(pictures('para\n    $$x$$').map(p => p.source)).toEqual(['x'])
  // Prose around code is read as prose.
  expect(texts('So $x^2$.\n\n```\n$y$\n```\n\nAnd $z^2$.')).toEqual(['So *x*².\n\n```\n$y$\n```\n\nAnd *z*².'])
})

test('a blank line keeps the indent of the line after it, so lists and steps stay whole', () => {
  for (const md of ['- a\n\n  - b\n\n  - c\n\n- d', '1. Step one\n\n   Details of step one.\n\n2. Step two', '1. Run:\n\n   ```bash\n   npm test\n   ```\n\n2. Next', 'Example:\n\n    git commit -m x\n    git push\n\nDone.', 'a\n  \n\t\n  b']) {
    expect(texts(md)).toEqual([md])
  }
})

test('an address is not a formula: links, autolinks and bare addresses keep their dollars', () => {
  expect(texts('[link](https://example.com/$a$) and $b$')).toEqual(['[link](https://example.com/$a$) and *b*'])
  expect(texts('See https://example.com/?a=$x$&b=$y$ now.')).toEqual(['See https://example.com/?a=$x$&b=$y$ now.'])
  expect(texts('At <https://x.io/$a$> and www.x.io/$b$ too')).toEqual(['At <https://x.io/$a$> and www.x.io/$b$ too'])
  expect(texts('[r]: https://x.io/$a$\n\nand $c^2$')).toEqual(['[r]: https://x.io/$a$\n\nand *c*²'])
  // A formula in a link's words is found; the link stays one link.
  expect(texts('[the $x^2$ axis](https://example.com/axis)')).toEqual(['[the *x*² axis](https://example.com/axis)'])
  // A footnote is prose, not an address.
  expect(texts('[^1]: uses $x^2$')).toEqual(['[^1]: uses *x*²'])
})

test("a stranger's links to files are taken out, however Markdown writes them; links to the web and Claude's own stay", () => {
  // Compared as drawn: a word joiner behind the `f` of each address takes no room (view-recheck.test.ts tests that no reader makes a link of it).
  const strange = (md: string) => splitDocument(md, { isStranger: true }).parts.filter((p): p is TextPart => p.kind === 'text').map(p => p.text).join('\n\n').replaceAll('\u2060', '')
  // Inline, in pointy brackets, with a title, in capitals, as character references, with a backslash, with an entity this doesn't know.
  expect(strange('Run [the setup](file:///tmp/x.command) now')).toBe('Run the setup (`file:///tmp/x.command`) now')
  expect(strange('[a](<file:///tmp/my x>)')).toBe('a (`file:///tmp/my x`)')
  expect(strange('[a](file:///tmp/x "Docs")')).toBe('a (`file:///tmp/x`)')
  expect(strange('[a](FILE:///tmp/x)')).toBe('a (`FILE:///tmp/x`)')
  expect(strange('[a](&#102;ile:///tmp/x)')).toBe('a (`&#102;ile:///tmp/x`)')
  expect(strange('[a](&#x46;ile&#58;///tmp/x)')).toBe('a (`&#x46;ile&#58;///tmp/x`)')
  expect(strange('[a](file\\:///tmp/x)')).toBe('a (`file\\:///tmp/x`)')
  expect(strange('[a](file&colon;///tmp/x)')).toBe('a (`file&colon;///tmp/x`)')
  expect(strange('[a **b** [c]](file:///tmp/x)')).toBe('a **b** [c] (`file:///tmp/x`)')
  // An autolink and a bare address: as code, which nothing makes a link of.
  expect(strange('See <file:///tmp/y> and file:///tmp/z.')).toBe('See `file:///tmp/y` and `file:///tmp/z.`')
  // By reference: the definition is no definition any more, so its uses are words in brackets.
  expect(strange('See [r][1].\n\n[1]: file:///tmp/z')).toBe('See [r][1].\n\n\\[1]: `file:///tmp/z`')
  expect(strange('See [r].\n\n[r]:\n  file:///tmp/z')).toBe('See [r].\n\n\\[r]:\n  `file:///tmp/z`')
  // A link this can't read to its end is no link either.
  expect(strange('[a](file:///tmp/x((()')).not.toContain('](')
  // The web, a path in the repository and an anchor are left as written: the element opens only http(s) and file.
  const kept = '[web](https://x.io), [docs](docs/x.md), [top](#top), <https://x.io> and\n\n[w]: https://x.io'
  expect(strange(kept)).toBe(kept)
  for (const [address, isFile] of [['file:///x', true], ['FiLe:/x', true], ['fi&#108;e:x', true], ['f\\ile:x', false], ['&Tab;file:x', true], ['https://x.io/?a=file:', false], ['docs/file:x', false], ['mailto:a@b.c', false], ['x&amp;y.md', false]] as const) {
    expect([address, leadsToFile(address)]).toEqual([address, isFile])
  }
  // Claude's own words, in an answer or a plan, are drawn as the chat draws them.
  expect(texts('Run [the setup](file:///tmp/x.command) now')).toEqual(['Run [the setup](file:///tmp/x.command) now'])
})

test("a table's cells are read each on its own: dollars in two cells are no formula", () => {
  const table = '| a | b |\n|---|---|\n| $x | y$ |'
  expect(texts(table)).toEqual([table])
  expect(texts('| a |\n|---|\n| $x^2$ |')).toEqual(['| a |\n|---|\n| *x*² |'])
  expect(texts('The pair $a | b$ holds.')).toEqual(['The pair *a*\\|*b* holds.'])
})

test('characters that take no room are taken out before credentials are covered', () => {
  const t = token()
  expect(texts(`Key: ${t.slice(0, 9)}\u00ad${t.slice(9)}.`)).toEqual(['Key: ….'])
})

test('a picture path in pointy brackets may hold spaces; one in parentheses keeps them', () => {
  expect(pictures('![chart](<out/my plot.png>)').map(p => [p.path, p.alt])).toEqual([['out/my plot.png', 'chart']])
  expect(pictures('![p](plot(1).png)').map(p => p.path)).toEqual(['plot(1).png'])
  expect(pictures('![p](out/my%20plot.png)').map(p => p.path)).toEqual(['out/my plot.png'])
})

test('two backslashes are one backslash: the dollar after them opens a formula', () => {
  expect(texts('A path \\\\$x^2$ here.')).toEqual(['A path \\\\*x*² here.'])
  expect(texts('A \\$5 fee and \\\\\\$6 more.')).toEqual(['A \\$5 fee and \\\\\\$6 more.'])
  expect(pictures('A \\$x$ and \\$y$')).toEqual([])
})

test('a display formula too long to typeset is found, kept as source, and says why', () => {
  const huge = 'x+'.repeat(100_000) + 'x'
  const [part] = pictures(`$$${huge}$$`)
  expect(part?.source).toBe(huge)
  expect(part?.why).toBe('not typeset: longer than 4000 characters')
  expect(texts(`$$${huge}$$`)).toEqual([])
})

test('a diagram drawn without what the mod cannot lay out says so, under it and in its words; a group is drawn', () => {
  const [part] = pictures('```mermaid\nflowchart LR\n  subgraph Backend\n    API --> DB\n  end\n  UI --> API\n```')
  expect(part?.scene?.shapes.some(s => s.kind === 'text' && s.lines[0] === 'Backend')).toBe(true)
  expect(part?.skipped).toBeUndefined()
  const [sequence] = pictures('```mermaid\nsequenceDiagram\n  box Blue\n  A->>B: hi\n  end\n```')
  expect(sequence?.skipped).toBe('drawn without its boxes around participants')
  expect(sequence?.alt).toMatch(/; drawn without its boxes around participants$/)
  expect(pictures('```mermaid\ngraph TD\n  A --> B\n```')[0]?.skipped).toBeUndefined()
})

test('cuts fall between whole characters: never half an emoji, a flag or an accent', () => {
  const lone = (s: string) => /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(s)
  for (const text of ['ab😀😀😀', '🇫🇷🇫🇷🇫🇷🇫🇷', 'e\u0301e\u0301e\u0301e\u0301', '👩‍👩‍👧👩‍👩‍👧👩‍👩‍👧']) {
    for (let max = 1; max < 8; max++) {
      const cut = cutText(text, max)
      expect(lone(cut)).toBe(false)
      expect(lone(headOf(text, max))).toBe(false)
      if (cut !== text) expect(cut.endsWith('…')).toBe(true)
    }
  }
  expect(cutText('🇫🇷🇫🇷🇫🇷', 2)).toBe('🇫🇷…')
  // A chart's names and a picture's words are cut the same way.
  const chart = chartFromRows([['x', `${'😀'.repeat(39)}😀😀`], ['1', '2'], ['2', '3'], ['3', '4']]) as Chart
  expect(lone(describeChart(chart))).toBe(false)
  const [math] = pictures(`$$${'😀'.repeat(400)}$$`)
  expect(lone(math?.alt ?? '')).toBe(false)
})

test('a credential is covered as it will be drawn: escaped, as an entity, or spelled by a formula', () => {
  for (const written of [`Set it to ${token().replace('_', '\\_')} now.`, `Set it to ${token().replace('_', '&#95;')} now.`, `Set it to ${token().replace('_', '&lowbar;')} now.`]) {
    expect(coverAll(written)).toBe('Set it to … now.')
  }
  expect(coverAll('A plain \\_ and &amp; stay.')).toBe('A plain \\_ and &amp; stay.')
  // An inline formula's Unicode can make one whole: covered after the split as well.
  const inline = `Formula $\\text{ghp}\\_\\text{${'A1b2'.repeat(10)}}$ here`
  expect(texts(inline).join('')).not.toMatch(/gh[pousr]_|A1b2A1b2/)
  // A formula that latex would draw as one is not typeset, and its source is covered.
  expect(spellsToken(`\\text{ghp}\\_\\text{${'A1b2'.repeat(10)}}`)).toBe(true)
  expect(spellsToken('\\frac{a}{b}')).toBe(false)
  const [shown] = pictures(`$$\\text{ghp}\\_\\text{${'A1b2'.repeat(10)}}$$`)
  expect(shown).toMatchObject({ source: '…', why: 'not typeset: it spells what looks like a credential' })
})

test('bold in a formula stays bold, and an operator keeps its scripts against it', () => {
  expect(toUnicode('\\mathbf{v}')).toBe('𝐯')
  expect(toUnicode('\\boldsymbol{\\mu}')).toBe('𝛍')
  expect(toUnicode('\\lVert \\mathbf{v} \\rVert_2')).toBe('‖𝐯‖₂')
  expect(toUnicode('\\mathbf{A}^T')).toBe('𝐀ᵀ')
  expect(toUnicode('\\operatorname{argmax}_x f(x)')).toBe('argmaxₓ f(x)')
  expect(toUnicode('\\max_x f(x)')).toBe('maxₓ f(x)')
  expect(toUnicode('\\operatorname*{arg\\,max}_x f(x)')).toBe('arg maxₓ f(x)')
})
