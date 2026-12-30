// Formulas: what may be typeset, how an inline one reads as text, and the
// LaTeX document a batch of them becomes. No `$`: every rule here is tested.
//
// What is typeset was written by a model that may have read a hostile page,
// and LaTeX can read files and run programs. So a formula passes only when
// every command in it is on the list below; anything else stays as source.

// ── what may be typeset ───────────────────────────────────────────────────────

const GREEK = 'alpha beta gamma delta epsilon varepsilon zeta eta theta vartheta iota kappa varkappa lambda mu nu xi pi varpi rho varrho sigma varsigma tau upsilon phi varphi chi psi omega Gamma Delta Theta Lambda Xi Pi Sigma Upsilon Phi Psi Omega digamma'

const SYMBOLS =
  'times cdot pm mp div ast star circ bullet oplus ominus otimes oslash odot wedge vee land lor neg lnot cap cup sqcap sqcup setminus smallsetminus wr amalg dagger ddagger ' +
  'leq le geq ge neq ne approx equiv sim simeq cong propto ll gg prec succ preceq succeq subset subseteq supset supseteq subsetneq supsetneq sqsubset sqsubseteq sqsupset sqsupseteq in notin ni owns perp parallel mid nmid models vdash dashv asymp doteq bowtie smile frown lesssim gtrsim leqslant geqslant approxeq ' +
  'to gets rightarrow leftarrow leftrightarrow Rightarrow Leftarrow Leftrightarrow iff implies impliedby mapsto longmapsto longrightarrow longleftarrow longleftrightarrow Longrightarrow Longleftarrow Longleftrightarrow uparrow downarrow updownarrow Uparrow Downarrow Updownarrow nearrow searrow swarrow nwarrow hookrightarrow hookleftarrow rightharpoonup rightharpoondown leftharpoonup leftharpoondown rightleftharpoons leadsto ' +
  'infty partial nabla forall exists nexists emptyset varnothing aleph beth hbar hslash ell wp Re Im imath jmath prime backprime angle measuredangle triangle square blacksquare Box diamond lozenge top bot flat natural sharp clubsuit diamondsuit heartsuit spadesuit checkmark therefore because ' +
  'sum prod coprod int iint iiint oint bigcup bigcap bigsqcup bigvee bigwedge bigoplus bigotimes bigodot biguplus ' +
  'ldots cdots vdots ddots dots dotsc dotsb dotsm dotsi ' +
  'langle rangle lceil rceil lfloor rfloor lvert rvert lVert rVert vert Vert backslash uparrow lbrace rbrace lbrack rbrack ' +
  'sin cos tan cot sec csc arcsin arccos arctan sinh cosh tanh coth log ln lg exp lim limsup liminf max min sup inf det dim gcd ker deg arg Pr hom mod bmod pmod ' +
  'frac dfrac tfrac cfrac sqrt binom dbinom tbinom choose over atop substack ' +
  'left right middle big Big bigg Bigg bigl bigr Bigl Bigr biggl biggr Biggl Biggr ' +
  'mathbb mathcal mathfrak mathrm mathbf mathit mathsf mathtt mathnormal boldsymbol pmb text textrm textbf textit textsf texttt textnormal emph operatorname ' +
  'hat widehat bar overline underline vec overrightarrow overleftarrow dot ddot dddot tilde widetilde check breve acute grave mathring overbrace underbrace overset underset stackrel xrightarrow xleftarrow boxed ' +
  'quad qquad displaystyle textstyle scriptstyle scriptscriptstyle limits nolimits not phantom hphantom vphantom smash ' +
  'begin end hline cline tag notag nonumber label ' +
  'cdotp colon ldotp'

/** Every command a formula may use; anything else keeps it as source. */
export const ALLOWED = new Set([...GREEK.split(' '), ...SYMBOLS.split(/\s+/).filter(Boolean)])

/** The environments a formula may open: math layouts only. */
export const ENVIRONMENTS = new Set([
  'aligned', 'alignedat', 'gathered', 'split', 'cases', 'array', 'subarray',
  'matrix', 'pmatrix', 'bmatrix', 'Bmatrix', 'vmatrix', 'Vmatrix', 'smallmatrix',
  'align', 'align*', 'gather', 'gather*', 'equation', 'equation*', 'multline', 'multline*', 'eqnarray', 'eqnarray*', 'flalign', 'flalign*', 'displaymath',
])

// One-character commands: spacing, and the characters LaTeX reserves.
const SINGLES = new Set([',', ';', ':', '!', ' ', '\\', '{', '}', '%', '$', '&', '#', '_', '|', '>'])

export type Token = { kind: 'cmd'; name: string } | { kind: 'char'; ch: string }

export function tokenize(tex: string): Token[] {
  const out: Token[] = []
  for (let i = 0; i < tex.length; i++) {
    const ch = tex[i] as string
    if (ch !== '\\') {
      out.push({ kind: 'char', ch })
      continue
    }
    const rest = /^[A-Za-z]+\*?/.exec(tex.slice(i + 1))
    if (rest) {
      // A starred name (`\operatorname*`) is the command and its star.
      const name = rest[0].replace(/\*$/, '')
      out.push({ kind: 'cmd', name })
      if (rest[0].endsWith('*')) out.push({ kind: 'char', ch: '*' })
      i += rest[0].length
    } else if (i + 1 < tex.length) {
      out.push({ kind: 'cmd', name: tex[i + 1] as string })
      i += 1
    } else {
      out.push({ kind: 'cmd', name: '' })
    }
  }
  return out
}

export const MAX_TEX = 4000

// Commands that set their argument four times over, once for each math style (two for a symbol set over another):
// one inside another multiplies, so twelve deep is sixteen million settings and latex never ends.
const MANIFOLD = new Set(['phantom', 'hphantom', 'vphantom', 'smash', 'text', 'textrm', 'textbf', 'textit', 'textsf', 'texttt', 'textnormal', 'emph', 'boldsymbol', 'pmb', 'overset', 'underset', 'xrightarrow', 'xleftarrow', 'overrightarrow', 'overleftarrow'])

// Commands that set their argument once: each was timed here with real latex, twelve inside one another, and took no
// longer than one. Any other command that is followed by a group counts as one that multiplies: a name this list
// doesn't know falls to the safe side. (`\widehat` and `\widetilde` are quick at twelve and never end at 38.)
const SETS_ONCE = new Set(
  'frac dfrac tfrac cfrac sqrt binom dbinom tbinom mathbb mathcal mathfrak mathrm mathbf mathit mathsf mathtt mathnormal operatorname hat widehat bar overline underline vec dot ddot dddot tilde widetilde check breve acute grave mathring overbrace underbrace stackrel boxed substack pmod'.split(' '),
)

// Commands whose group is a name, a number or a delimiter, not something set: they nest nothing.
const NO_ARGUMENT = new Set('begin end left right middle big Big bigg Bigg bigl bigr Bigl Bigr biggl biggr Biggl Biggr tag notag nonumber label cline hline displaystyle textstyle scriptstyle scriptscriptstyle quad qquad limits nolimits'.split(' '))

/**
 * How many commands that multiply may stand inside one another, and how many
 * commands with an argument of any kind; how many `\!` a formula may pull
 * back with; the widest gap after a line; and the most columns of an array.
 */
export const TEX_LIMITS = { manifold: 5, nested: 12, backspaces: 40, gapPoints: 60, columns: 30 }

const POINTS_PER: Record<string, number> = { pt: 1, bp: 1.004, mm: 2.85, cm: 28.5, em: 12, ex: 6 }

// The `[…]` after a line break, where there is one: its text, or undefined.
function gapAfter(tokens: readonly Token[], at: number): string | undefined {
  let i = at
  while (tokens[i]?.kind === 'char' && /[\s*]/.test((tokens[i] as { ch: string }).ch)) i++
  if ((tokens[i] as { ch?: string } | undefined)?.ch !== '[') return undefined
  let text = ''
  for (i += 1; i < tokens.length; i++) {
    const t = tokens[i] as Token
    if (t.kind === 'char' && t.ch === ']') return text
    text += t.kind === 'char' ? t.ch : `\\${t.name}`
  }
  return undefined
}

// A gap TeX would read as a length must be a small one, and never negative: a negative gap sets
// ink outside the box that is measured, and a large one asks for a picture of gigabytes.
function gapWhy(gap: string): string | undefined {
  const m = /^\s*\+?\s*(\d{1,3}(?:\.\d{1,3})?|\.\d{1,3})\s*(pt|bp|mm|cm|em|ex)\s*$/.exec(gap)
  if (m) return Number(m[1]) * (POINTS_PER[m[2] as string] as number) <= TEX_LIMITS.gapPoints ? undefined : `a gap of more than ${TEX_LIMITS.gapPoints}pt after a line is not allowed`
  return /[\d"'`]/.test(gap) || /^\s*[-+]/.test(gap) ? 'the gap after a line must be a small length, such as [6pt]' : undefined
}

export type Check = { isOk: true } | { isOk: false; why: string }

// The commands whose argument is words: a `$…$` inside them is a formula inside the words of a formula.
const WORDS = new Set(['text', 'textrm', 'textbf', 'textit', 'textsf', 'texttt', 'textnormal'])

const LOST_TO_COMMENT = 'a bare % starts a comment in TeX: write \\%'

/**
 * A formula without its comments, as TeX reads it: a bare `%` hides the rest
 * of its line, the line's end and the blanks that start the next, so
 * `\in%` and `put` on the next line are `\input` to TeX, and are here too
 * before anything is checked. What is sent to latex holds no `%` at all.
 * `isLost` where a comment runs to the formula's end and hides words: on one
 * line, `50% of x` would be drawn as 50 without a word.
 */
export function stripComments(tex: string): { text: string; isLost: boolean } {
  if (!tex.includes('%')) return { text: tex, isLost: false }
  let text = ''
  let isLost = false
  for (let i = 0; i < tex.length; ) {
    const ch = tex[i] as string
    if (ch === '\\') {
      const name = /^[A-Za-z]+/.exec(tex.slice(i + 1, i + 65))?.[0]
      const length = 1 + (name ? name.length : 1)
      text += tex.slice(i, i + length)
      i += length
      continue
    }
    if (ch !== '%') {
      text += ch
      i++
      continue
    }
    const end = tex.indexOf('\n', i)
    if (end < 0) {
      isLost ||= tex.slice(i + 1).trim() !== ''
      break
    }
    i = end + 1
    while (tex[i] === ' ' || tex[i] === '\t') i++
  }
  return { text, isLost }
}

/** Whether a formula may be typeset: every command and environment listed, nothing else. */
export function checkTex(tex: string): Check {
  if (!tex.trim()) return { isOk: false, why: 'empty formula' }
  if (tex.length > MAX_TEX) return { isOk: false, why: `longer than ${MAX_TEX} characters` }
  // `^^5c` is a backslash to TeX: it would walk past the list.
  if (tex.includes('^^')) return { isOk: false, why: '^^ is not allowed' }
  const read = stripComments(tex)
  if (read.isLost) return { isOk: false, why: LOST_TO_COMMENT }
  const tokens = tokenize(read.text)
  let depth = 0
  let backspaces = 0
  // For each open group, whether it holds words (`\text{…}`), and whether a formula is open in them.
  const words: { isWords: boolean; isInMath: boolean }[] = [{ isWords: false, isInMath: false }]
  let isWordsNext = false
  // For each open group, whether a command that sets its argument several times stands in it, and whether one with any argument does.
  const manifold: boolean[] = [false]
  const taking: boolean[] = [false]
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i] as Token
    const opensWords = isWordsNext
    if (t.kind !== 'char' || t.ch.trim()) isWordsNext = false
    if (t.kind === 'char') {
      if (t.ch === '{') {
        depth += 1
        manifold[depth] = false
        taking[depth] = false
        words[depth] = { isWords: opensWords, isInMath: false }
      } else if (t.ch === '}') {
        if (words[depth]?.isInMath) return { isOk: false, why: 'a $ inside a formula is not allowed' }
        depth -= 1
      } else if (t.ch === '#') return { isOk: false, why: '# is not allowed' }
      else if (t.ch === '$') {
        // Only in the words of a `\text{…}`, opened and closed there: anywhere else it would end the formula itself.
        const group = words[depth]
        if (depth === 0 || !group?.isWords) return { isOk: false, why: 'a $ inside a formula is not allowed' }
        group.isInMath = !group.isInMath
      }
      // eslint-disable-next-line no-control-regex
      else if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(t.ch)) return { isOk: false, why: 'a control character is not allowed' }
      if (depth < 0) return { isOk: false, why: "braces don't balance" }
      if (depth > 40) return { isOk: false, why: 'nested too deep' }
      continue
    }
    if (t.name.length === 1 && !/[A-Za-z]/.test(t.name)) {
      if (!SINGLES.has(t.name)) return { isOk: false, why: `\\${t.name} is not allowed` }
      // Each `\!` pulls what follows back over what came before: enough of them set ink far outside the box that is measured.
      if (t.name === '!' && ++backspaces > TEX_LIMITS.backspaces) return { isOk: false, why: `more than ${TEX_LIMITS.backspaces} \\! in one formula` }
      if (t.name === '\\') {
        const gap = gapAfter(tokens, i + 1)
        const why = gap === undefined ? undefined : gapWhy(gap)
        if (why) return { isOk: false, why }
      }
      continue
    }
    if (!ALLOWED.has(t.name)) return { isOk: false, why: `\\${t.name || ''} is not allowed` }
    isWordsNext = WORDS.has(t.name)
    const follows = nextInk(tokens, i + 1)
    const takesGroup = follows === '{' && !NO_ARGUMENT.has(t.name)
    // A root with an index sets its body in every style too; a plain root doesn't. So does any command with a
    // group after it that wasn't seen to set it once: the list of those that multiply is not the lock.
    if (MANIFOLD.has(t.name) || (t.name === 'sqrt' && follows === '[') || (takesGroup && !SETS_ONCE.has(t.name))) {
      manifold[depth] = true
      let nested = 0
      for (let d = 0; d <= depth; d++) if (manifold[d]) nested++
      if (nested > TEX_LIMITS.manifold) return { isOk: false, why: `more than ${TEX_LIMITS.manifold} of \\${t.name} and its like inside one another` }
    }
    if (takesGroup || MANIFOLD.has(t.name) || SETS_ONCE.has(t.name)) {
      taking[depth] = true
      let nested = 0
      for (let d = 0; d <= depth; d++) if (taking[d]) nested++
      if (nested > TEX_LIMITS.nested) return { isOk: false, why: `more than ${TEX_LIMITS.nested} commands inside one another` }
    }
    if (t.name === 'begin' || t.name === 'end') {
      const env = groupSpan(tokens, i + 1)
      if (!env?.text) return { isOk: false, why: `\\${t.name} needs an environment's name` }
      if (!ENVIRONMENTS.has(env.text)) return { isOk: false, why: `the ${env.text} environment is not allowed` }
      const why = t.name === 'begin' ? layoutWhy(env.text, tokens, env.end) : undefined
      if (why) return { isOk: false, why }
    }
    // `\cline{1-99999999}` spans that many columns, one at a time.
    if (t.name === 'cline' && !/^\d{1,2}-\d{1,2}$/.test(groupSpan(tokens, i + 1)?.text ?? '')) return { isOk: false, why: '\\cline needs two small column numbers, such as {1-2}' }
  }
  if (depth !== 0) return { isOk: false, why: "braces don't balance" }
  return { isOk: true }
}

// The first character after `at` that isn't a space, where a character comes first.
function nextInk(tokens: readonly Token[], at: number): string | undefined {
  for (let i = at; i < tokens.length; i++) {
    const t = tokens[i] as Token
    if (t.kind !== 'char') return undefined
    if (t.ch.trim()) return t.ch
  }
  return undefined
}

// The text of a `{…}` group of plain characters right after `at`, and where the group ends: none where it holds a command or another group.
function groupSpan(tokens: readonly Token[], at: number): { text: string; end: number } | undefined {
  let i = at
  while (tokens[i]?.kind === 'char' && (tokens[i] as { ch: string }).ch === ' ') i++
  if ((tokens[i] as { ch?: string } | undefined)?.ch !== '{') return undefined
  let text = ''
  for (i += 1; i < tokens.length; i++) {
    const t = tokens[i] as Token
    if (t.kind === 'char' && t.ch === '}') return { text, end: i + 1 }
    if (t.kind !== 'char' || t.ch === '{') return undefined
    text += t.ch
  }
  return undefined
}

/**
 * Why a layout's own argument is refused. An array's columns are a small
 * program to LaTeX: `*{100}{…}` writes its group a hundred times, and
 * `@{…}` sets anything between two columns, so forty `\!` there are four
 * thousand on the page and the ink lands far outside the box that is
 * measured; `*{99999999}{c}` never ends. So the columns are letters only,
 * and few. What this can't read to its end is refused.
 */
function layoutWhy(env: string, tokens: readonly Token[], at: number): string | undefined {
  const name = env.replace('*', '')
  if (name !== 'array' && name !== 'subarray' && name !== 'alignedat') return undefined
  let i = at
  const skipBlanks = () => {
    while (tokens[i]?.kind === 'char' && !(tokens[i] as { ch: string }).ch.trim()) i++
  }
  const charAt = (k: number) => (tokens[k]?.kind === 'char' ? (tokens[k] as { ch: string }).ch : undefined)
  skipBlanks()
  // Where it stands on its line: `[t]`, `[b]` or `[c]`.
  if (name === 'array' && charAt(i) === '[') {
    if (!/^[tbc]$/.test(charAt(i + 1) ?? '') || charAt(i + 2) !== ']') return 'an array may stand [t], [b] or [c], nothing else'
    i += 3
    skipBlanks()
  }
  const argument = groupSpan(tokens, i)?.text
  if (name === 'alignedat') return argument !== undefined && /^\s*\d{1,2}\s*$/.test(argument) ? undefined : 'alignedat needs a small number of columns, such as {2}'
  if (name === 'subarray') return argument !== undefined && /^\s*[lc]\s*$/.test(argument) ? undefined : 'a subarray needs {l} or {c}'
  if (argument === undefined || !/^[lcr|\s]*$/.test(argument) || !/[lcr]/.test(argument)) return "an array's columns may only be l, c, r and |, in braces"
  return (argument.match(/[lcr]/g) ?? []).length > TEX_LIMITS.columns || argument.length > 4 * TEX_LIMITS.columns ? `an array of more than ${TEX_LIMITS.columns} columns is not allowed` : undefined
}

// ── the LaTeX document ─────────────────────────────────────────────────────────

/** The look pictures are drawn in: a paper card that reads on any theme, or bare ink for one theme. */
export type Ink = 'any' | 'dark' | 'light'

export const INK_RGB: Record<Ink, { ink: string; paper?: string }> = {
  any: { ink: '0.12,0.12,0.12', paper: '0.97,0.96,0.93' },
  // Light ink with nothing behind it, for a dark theme.
  dark: { ink: '0.90,0.90,0.88' },
  light: { ink: '0.10,0.10,0.10' },
}

const OUTER = /^\s*\\begin\{(align\*?|flalign\*?|eqnarray\*?|split|gather\*?|multline\*?|equation\*?|displaymath)\}([\s\S]*)\\end\{\1\}\s*$/

// Numbering has no place in a picture: \tag, \label and friends go.
// What is taken out leaves `{}` in its place: `\in\label{x}put` becomes
// `\in{}put`, never `\input`.
const unnumbered = (tex: string) => tex.replace(/\\(?:tag\*?|label)\s*\{[^{}]*\}/g, '{}').replace(/\\(?:notag|nonumber)(?![A-Za-z])/g, '{}')

/** A formula's body as it goes between `$…$` in display style: one outer layout at most. */
export function displayBody(tex: string): string {
  let body = unnumbered(tex)
  const outer = OUTER.exec(body)
  if (outer) {
    const name = (outer[1] ?? '').replace('*', '')
    const inner = outer[2] ?? ''
    const layout = name === 'gather' || name === 'multline' ? 'gathered' : name === 'equation' || name === 'displaymath' ? '' : 'aligned'
    body = layout ? `\\begin{${layout}}${inner}\\end{${layout}}` : inner
  }
  // Lines broken at the top level stack, centred.
  if (/\\\\/.test(stripGroups(body)) && !/\\begin\{/.test(body)) body = `\\begin{gathered}${body}\\end{gathered}`
  return body.trim()
}

// The text with every `{…}` and environment taken out, to see what is at the top level.
function stripGroups(tex: string): string {
  let out = ''
  let depth = 0
  for (const ch of tex) {
    if (ch === '{') depth++
    else if (ch === '}') depth = Math.max(0, depth - 1)
    else if (depth === 0) out += ch
  }
  return out.replace(/\\begin[\s\S]*?\\end/g, '')
}

export type Formula = { tex: string; isDisplay: boolean }

/**
 * The exact text a formula goes to latex as, between its `$…$`, checked
 * again as the last step: cleaning it may not make what the list refuses.
 */
export function finalMath(f: Formula): { isOk: true; body: string } | { isOk: false; why: string } {
  // Comments go first, as TeX would take them out: what is checked and sent holds none.
  const read = stripComments(f.tex)
  if (read.isLost) return { isOk: false, why: LOST_TO_COMMENT }
  const body = f.isDisplay ? `\\displaystyle ${displayBody(read.text)}` : `\\textstyle ${unnumbered(read.text).trim()}`
  const check = checkTex(body)
  return check.isOk ? { isOk: true, body } : check
}

/** The pixels a side of any formula picture: latex refuses a larger one before dvipng ever draws it. */
export const MAX_FORMULA_PIXELS = 3000

/** The points a formula's card may measure at `dpi` without passing the pixel limit. */
export const maxFormulaPoints = (dpi: number) => Math.floor((MAX_FORMULA_PIXELS * 72.27) / dpi)

/**
 * One page per formula, cropped to its ink by dvipng; it throws for a formula
 * `finalMath` refuses. Each card is measured in TeX before it is placed: one
 * wider or taller than the picture may be stops latex there, so dvipng never
 * draws a page that would take gigabytes. The page is taller than any card
 * that passes, so no card spills onto a second page and shifts the rest.
 * `dpi` is the resolution dvipng will draw at: the measure is in its pixels,
 * so it has to be given.
 */
export function texDocument(formulas: readonly Formula[], ink: Ink, dpi: number): string {
  const { ink: inkRgb, paper } = INK_RGB[ink]
  const most = maxFormulaPoints(dpi)
  const pages = formulas.map(f => {
    const final = finalMath(f)
    // Callers leave such a formula out first; this is the lock behind that door.
    if (!final.isOk) throw new Error(`not typeset: ${final.why}`)
    // The formula on lines of its own: nothing in it can comment the closing away.
    const body = `\\color{ink}$${final.body}\n$`
    return [
      `\\sbox\\card{${paper ? `\\colorbox{paper}{${body}}` : body}}%`,
      `\\ifdim\\wd\\card>${most}pt \\errmessage{the formula is wider than a picture may be}\\fi`,
      // A box narrower than nothing holds ink pulled back out of it: dvipng would draw all of that ink.
      '\\ifdim\\wd\\card<0pt \\errmessage{the formula is set outside its own box}\\fi',
      `\\ifdim\\dimexpr\\ht\\card+\\dp\\card\\relax>${most}pt \\errmessage{the formula is taller than a picture may be}\\fi`,
      '\\noindent\\usebox\\card\\newpage',
    ].join('\n')
  })
  return [
    '\\documentclass[12pt]{article}',
    '\\usepackage{amsmath,amssymb,xcolor}',
    '\\pagestyle{empty}',
    // Far taller than any card that passes the measure: each formula is one page.
    '\\setlength\\textheight{16000pt}',
    `\\definecolor{ink}{rgb}{${inkRgb}}`,
    ...(paper ? [`\\definecolor{paper}{rgb}{${paper}}`] : []),
    '\\setlength\\fboxsep{4pt}',
    '\\newsavebox\\card',
    // What is measured is what is drawn: \smash would say a formula has no height while its ink stands tall.
    '\\renewcommand\\smash[2][]{#2}',
    '\\begin{document}',
    ...pages,
    '\\end{document}',
    '',
  ].join('\n')
}

/** The pages latex says it wrote, or undefined where it didn't say. */
export function texPages(output: string): number | undefined {
  const m = /Output written on \S+ \((\d+) pages?/.exec(output)
  return m ? Number(m[1]) : undefined
}

/** LaTeX's own reason for stopping, from what it printed: its first `!` line. */
export function texError(output: string): string {
  const line = output.split('\n').find(l => l.startsWith('! '))
  return line ? line.slice(2).trim().replace(/\.$/, '') : ''
}

// ── how tall a formula comes out ───────────────────────────────────────────────

/**
 * The height of a display formula in ems, from its source, before it is
 * typeset: so its rows are kept free and the page does not jump when the
 * picture arrives. Each row is as tall as the tallest thing in it, and a
 * layout is as tall as its rows. Measured against real renders at 12pt with
 * the card's padding: a plain line 1.54 em, a single letter 1.1, `\frac{a}{b}`
 * 2.48, other fractions 2.7 to 3.07, limits above and below a sum 3.6, an
 * integral 3.0, two aligned lines 3.36, a two-row matrix 3.11, cases 3.67.
 */
export function estimateEm(tex: string, isDisplay = true): number {
  if (!isDisplay) return 1.55
  const tokens = tokenize(displayBody(tex))
  const r = { at: 0 }
  const rows = rowsOf(tokens, r)
  if (rows.length === 1 && isTiny(tokens)) return 1.2
  return rows.length === 1 ? (rows[0] as number) : layoutHeight('gathered', rows)
}

// A letter or two and nothing above or below them.
const isTiny = (tokens: readonly Token[]) => !tokens.some(t => t.kind === 'cmd' || '^_'.includes(t.ch)) && tokens.filter(t => t.kind === 'char' && t.ch.trim()).length <= 2

const BIG_OPERATORS = /^(sum|prod|coprod|bigcup|bigcap|bigsqcup|bigvee|bigwedge|bigoplus|bigotimes|bigodot|biguplus)$/
const INTEGRALS = /^(int|iint|iiint|oint)$/
const BELOW = /^(lim|limsup|liminf|max|min|sup|inf|det|Pr|gcd|argmax|argmin)$/
const ABOVE = /^(sqrt|hat|widehat|overline|bar|vec|tilde|widetilde|dot|ddot|overrightarrow|overbrace|underbrace|overset|underset|stackrel)$/

/** How tall a layout of rows is: each kind sets its rows apart by its own measure. */
function layoutHeight(env: string, rows: readonly number[]): number {
  const name = env.replace('*', '')
  if (name === 'cases') return 1 + rows.reduce((s, h) => s + Math.max(1.35, h - 0.2), 0)
  if (/matrix$|^array$/.test(name)) return 0.75 + rows.reduce((s, h) => s + Math.max(1.2, h - 0.35), 0)
  if (name === 'smallmatrix' || name === 'subarray') return 0.5 + 0.8 * rows.length
  return 0.6 + rows.reduce((s, h) => s + Math.max(1.4, h - 0.15), 0)
}

// The tokens of one argument after `r.at`: a group's insides, or one token.
function argumentOf(tokens: readonly Token[], r: { at: number }): Token[] {
  while ((tokens[r.at] as { ch?: string } | undefined)?.ch === ' ') r.at++
  const first = tokens[r.at]
  if (!first) return []
  r.at++
  if (first.kind !== 'char' || first.ch !== '{') return [first]
  const out: Token[] = []
  for (let depth = 0; r.at < tokens.length; r.at++) {
    const t = tokens[r.at] as Token
    if (t.kind === 'char' && t.ch === '{') depth++
    if (t.kind === 'char' && t.ch === '}' && depth-- === 0) {
      r.at++
      break
    }
    out.push(t)
  }
  return out
}

// A fraction's height: a letter over a letter sits low, anything with scripts, roots or more fractions stands tall.
function fractionHeight(top: readonly Token[], bottom: readonly Token[]): number {
  const isLow = (arg: readonly Token[]) => arg.length === 1 && arg[0]?.kind === 'char' && /^[A-Za-z]$/.test(arg[0].ch)
  const isTall = (arg: readonly Token[]) => arg.some(t => (t.kind === 'char' ? '^_'.includes(t.ch) : /^(sqrt|frac|dfrac|pm|mp|sum|int|binom)$/.test(t.name)))
  if (isLow(top) && isLow(bottom)) return 2.45
  return isTall(top) || isTall(bottom) ? 2.95 : 2.75
}

/** The rows of what follows `r.at`, each as tall as its tallest part, to the `\end` that closes it. */
function rowsOf(tokens: readonly Token[], r: { at: number }): number[] {
  const rows: number[] = []
  let row = 1.55
  // Delimiters stretched around a fraction stand taller than the fraction.
  let isStretched = false
  while (r.at < tokens.length) {
    const t = tokens[r.at] as Token
    r.at++
    if (t.kind === 'char') continue
    if (t.name === '\\') {
      rows.push(row)
      row = 1.55
      isStretched = false
      continue
    }
    if (t.name === 'left') isStretched = true
    if (t.name === 'end') {
      argumentOf(tokens, r)
      break
    }
    if (t.name === 'begin') {
      const env = argumentOf(tokens, r)
        .map(x => (x.kind === 'char' ? x.ch : ''))
        .join('')
      // An array's column spec is no row.
      if (env === 'array' || env === 'alignedat' || env === 'subarray') argumentOf(tokens, r)
      row = Math.max(row, layoutHeight(env, rowsOf(tokens, r)))
      continue
    }
    if (/^(d?frac|binom|dbinom|cfrac)$/.test(t.name)) row = Math.max(row, fractionHeight(argumentOf(tokens, r), argumentOf(tokens, r)), isStretched ? 2.75 : 0)
    else if (t.name === 'tfrac' || t.name === 'tbinom') row = Math.max(row, 1.9)
    else if (/^(over|choose|atop)$/.test(t.name)) row = Math.max(row, 2.75)
    else if (INTEGRALS.test(t.name)) row = Math.max(row, 3)
    else if (BIG_OPERATORS.test(t.name)) {
      // Limits above and below: each one adds to its height.
      let limits = 0
      for (let k = r.at; k < tokens.length && limits < 2; ) {
        const u = tokens[k] as Token
        if ((u.kind === 'char' && u.ch === ' ') || (u.kind === 'cmd' && /^(limits|nolimits)$/.test(u.name))) k++
        else if (u.kind === 'char' && (u.ch === '^' || u.ch === '_')) {
          const past = { at: k + 1 }
          argumentOf(tokens, past)
          k = past.at
          limits++
        } else break
      }
      row = Math.max(row, limits >= 2 ? 3.6 : limits === 1 ? 3 : 2.6)
    } else if (BELOW.test(t.name) && (tokens[r.at] as { ch?: string } | undefined)?.ch === '_') row = Math.max(row, 2.1)
    else if (ABOVE.test(t.name)) row = Math.max(row, 1.9)
  }
  rows.push(row)
  return rows
}

// ── inline formulas as text ─────────────────────────────────────────────────────
// An inline formula typeset as a picture per symbol would tear its line apart.
// So one that Unicode can write faithfully (Greek, operators, simple scripts
// and fractions) becomes text in the line; one it can't stays in the line as
// written, and is typeset below its paragraph.

const GREEK_CHARS: Record<string, string> = {
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ϵ', varepsilon: 'ε', zeta: 'ζ', eta: 'η', theta: 'θ', vartheta: 'ϑ', iota: 'ι', kappa: 'κ', varkappa: 'ϰ', lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', pi: 'π', varpi: 'ϖ', rho: 'ρ', varrho: 'ϱ', sigma: 'σ', varsigma: 'ς', tau: 'τ', upsilon: 'υ', phi: 'ϕ', varphi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω',
  Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π', Sigma: 'Σ', Upsilon: 'Υ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
}

const SYMBOL_CHARS: Record<string, string> = {
  times: '×', cdot: '·', pm: '±', mp: '∓', div: '÷', ast: '∗', star: '⋆', circ: '∘', bullet: '•', oplus: '⊕', otimes: '⊗', wedge: '∧', land: '∧', vee: '∨', lor: '∨', neg: '¬', lnot: '¬', cap: '∩', cup: '∪', setminus: '∖',
  leq: '≤', le: '≤', geq: '≥', ge: '≥', neq: '≠', ne: '≠', approx: '≈', equiv: '≡', sim: '∼', simeq: '≃', cong: '≅', propto: '∝', ll: '≪', gg: '≫', prec: '≺', succ: '≻', subset: '⊂', subseteq: '⊆', supset: '⊃', supseteq: '⊇', in: '∈', notin: '∉', ni: '∋', perp: '⊥', parallel: '∥', mid: '∣', models: '⊨', vdash: '⊢', leqslant: '⩽', geqslant: '⩾',
  to: '→', gets: '←', rightarrow: '→', leftarrow: '←', leftrightarrow: '↔', Rightarrow: '⇒', Leftarrow: '⇐', Leftrightarrow: '⇔', iff: '⟺', implies: '⟹', impliedby: '⟸', mapsto: '↦', longrightarrow: '⟶', longleftarrow: '⟵', uparrow: '↑', downarrow: '↓', Uparrow: '⇑', Downarrow: '⇓',
  infty: '∞', partial: '∂', nabla: '∇', forall: '∀', exists: '∃', nexists: '∄', emptyset: '∅', varnothing: '∅', aleph: 'ℵ', hbar: 'ℏ', ell: 'ℓ', Re: 'ℜ', Im: 'ℑ', prime: '′', angle: '∠', triangle: '△', top: '⊤', bot: '⊥', therefore: '∴', because: '∵',
  sum: '∑', prod: '∏', int: '∫', iint: '∬', iiint: '∭', oint: '∮', bigcup: '⋃', bigcap: '⋂',
  ldots: '…', cdots: '⋯', vdots: '⋮', ddots: '⋱', dots: '…', dotsc: '…', dotsb: '⋯',
  langle: '⟨', rangle: '⟩', lceil: '⌈', rceil: '⌉', lfloor: '⌊', rfloor: '⌋', lvert: '|', rvert: '|', vert: '|', lVert: '‖', rVert: '‖', Vert: '‖', backslash: '∖', lbrace: '{', rbrace: '}',
  ',': '\u2009', ';': ' ', ':': ' ', '!': '', ' ': ' ', quad: '\u2003', qquad: '\u2003\u2003', '%': '%', '&': '&', '#': '#', _: '_', '{': '{', '}': '}', '|': '‖',
  colon: ':', cdotp: '·',
}

const FUNCTIONS = new Set('sin cos tan cot sec csc arcsin arccos arctan sinh cosh tanh coth log ln lg exp lim limsup liminf max min sup inf det dim gcd ker deg arg Pr hom mod bmod'.split(' '))

/** The words a formula sets upright: its functions, and what stands in `\text{…}` and the like. Every other letter is a variable. */
export function uprightWords(tex: string): Set<string> {
  const words = new Set(['mod'])
  for (const m of tex.matchAll(/\\([A-Za-z]+)/g)) if (FUNCTIONS.has(m[1]!)) words.add(m[1]!)
  for (const m of tex.matchAll(/\\(?:text|textrm|textnormal|mathrm|operatorname|mathsf|mathtt)\s*\*?\s*\{([^{}]*)\}/g)) for (const w of m[1]!.match(/[A-Za-z]+/g) ?? []) words.add(w)
  return words
}

const SUPER: Record<string, string> = {
  '0': '⁰', '1': '¹', '2': '²', '3': '³', '4': '⁴', '5': '⁵', '6': '⁶', '7': '⁷', '8': '⁸', '9': '⁹', '+': '⁺', '-': '⁻', '−': '⁻', '=': '⁼', '(': '⁽', ')': '⁾',
  a: 'ᵃ', b: 'ᵇ', c: 'ᶜ', d: 'ᵈ', e: 'ᵉ', f: 'ᶠ', g: 'ᵍ', h: 'ʰ', i: 'ⁱ', j: 'ʲ', k: 'ᵏ', l: 'ˡ', m: 'ᵐ', n: 'ⁿ', o: 'ᵒ', p: 'ᵖ', r: 'ʳ', s: 'ˢ', t: 'ᵗ', u: 'ᵘ', v: 'ᵛ', w: 'ʷ', x: 'ˣ', y: 'ʸ', z: 'ᶻ',
  A: 'ᴬ', B: 'ᴮ', D: 'ᴰ', E: 'ᴱ', G: 'ᴳ', H: 'ᴴ', I: 'ᴵ', J: 'ᴶ', K: 'ᴷ', L: 'ᴸ', M: 'ᴹ', N: 'ᴺ', O: 'ᴼ', P: 'ᴾ', R: 'ᴿ', T: 'ᵀ', U: 'ᵁ', V: 'ⱽ', W: 'ᵂ',
  β: 'ᵝ', γ: 'ᵞ', δ: 'ᵟ', θ: 'ᶿ', φ: 'ᵠ', χ: 'ᵡ', '⊤': 'ᵀ', '†': '†', '′': '′', '*': '*', '∗': '*',
}
const SUB: Record<string, string> = {
  '0': '₀', '1': '₁', '2': '₂', '3': '₃', '4': '₄', '5': '₅', '6': '₆', '7': '₇', '8': '₈', '9': '₉', '+': '₊', '-': '₋', '−': '₋', '=': '₌', '(': '₍', ')': '₎',
  a: 'ₐ', e: 'ₑ', h: 'ₕ', i: 'ᵢ', j: 'ⱼ', k: 'ₖ', l: 'ₗ', m: 'ₘ', n: 'ₙ', o: 'ₒ', p: 'ₚ', r: 'ᵣ', s: 'ₛ', t: 'ₜ', u: 'ᵤ', v: 'ᵥ', x: 'ₓ',
  β: 'ᵦ', γ: 'ᵧ', ρ: 'ᵨ', φ: 'ᵩ', χ: 'ᵪ',
}
const CAPITALS = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ']
// Capitals in one of Unicode's mathematical alphabets, from where its A stands; those older than the alphabet stand elsewhere.
const capitals = (first: number, elsewhere: Record<string, string>): Record<string, string> => Object.fromEntries(CAPITALS.map((c, i) => [c, elsewhere[c] ?? String.fromCodePoint(first + i)]))
const DOUBLE_STRUCK = { ...capitals(0x1d538, { C: 'ℂ', H: 'ℍ', N: 'ℕ', P: 'ℙ', Q: 'ℚ', R: 'ℝ', Z: 'ℤ' }), '1': '𝟙' }
const SCRIPT_LETTERS = capitals(0x1d49c, { B: 'ℬ', E: 'ℰ', F: 'ℱ', H: 'ℋ', I: 'ℐ', L: 'ℒ', M: 'ℳ', R: 'ℛ' })
const ACCENTS: Record<string, string> = { hat: '\u0302', bar: '\u0304', overline: '\u0305', vec: '\u20d7', dot: '\u0307', ddot: '\u0308', tilde: '\u0303' }
const FRACTIONS: Record<string, string> = { '1/2': '½', '1/3': '⅓', '2/3': '⅔', '1/4': '¼', '3/4': '¾', '1/5': '⅕', '1/6': '⅙', '1/8': '⅛', '3/8': '⅜', '5/8': '⅝', '7/8': '⅞' }

class NotText extends Error {}

// A letter, digit or Greek letter in Unicode's mathematical bold; anything else as it is.
function bold(ch: string): string {
  const c = ch.codePointAt(0) ?? 0
  if (c >= 0x41 && c <= 0x5a) return String.fromCodePoint(0x1d400 + c - 0x41)
  if (c >= 0x61 && c <= 0x7a) return String.fromCodePoint(0x1d41a + c - 0x61)
  if (c >= 0x30 && c <= 0x39) return String.fromCodePoint(0x1d7ce + c - 0x30)
  if (c >= 0x391 && c <= 0x3a9 && c !== 0x3a2) return String.fromCodePoint(0x1d6a8 + c - 0x391)
  if (c >= 0x3b1 && c <= 0x3c9) return String.fromCodePoint(0x1d6c2 + c - 0x3b1)
  return ch
}

/**
 * An inline formula as plain text, or undefined when Unicode can't write it faithfully. `isLoose`: a script that
 * Unicode has no characters for is written on the line, `e^(iπ)` and `x_b`, which still reads better than LaTeX.
 */
export function toUnicode(tex: string, isLoose = false): string | undefined {
  if (!checkTex(tex).isOk || tex.length > 200) return undefined
  try {
    const tokens = tokenize(tex.trim())
    const reader = { tokens, at: 0, isLoose }
    const out = readSequence(reader, undefined)
    const text = out.replace(/ {2,}/g, ' ').trim()
    return text || undefined
  } catch {
    return undefined
  }
}

type Reader = { tokens: Token[]; at: number; isLoose: boolean }

function readSequence(r: Reader, until: string | undefined): string {
  let out = ''
  let isAfterFraction = false
  while (r.at < r.tokens.length) {
    const t = r.tokens[r.at] as Token
    if (t.kind === 'char' && until !== undefined && t.ch === until) {
      r.at++
      return out
    }
    const atom = readAtom(r, out)
    // What stands after a fraction isn't part of what it divides by: d/dx f(x).
    if (isAfterFraction && /^[\p{L}\p{N}√∑∏∫∂∇]/u.test(atom)) out += ' '
    out += atom
    if (atom) isAfterFraction = t.kind === 'cmd' && /^[dt]?frac$/.test(t.name) && atom.includes('/')
  }
  if (until !== undefined) throw new NotText()
  return out
}

// One group's text: `{…}` or a single token.
function readArgument(r: Reader): string {
  while ((r.tokens[r.at] as { ch?: string } | undefined)?.ch === ' ') r.at++
  const t = r.tokens[r.at]
  if (!t) throw new NotText()
  if (t.kind === 'char' && t.ch === '{') {
    r.at++
    return readSequence(r, '}')
  }
  return readAtom(r, '')
}

// Between a function's name and what it applies to: room, unless a bracket parts them already.
function roomAfter(r: Reader): string {
  let k = r.at
  const isSpace = (t: Token | undefined) => t?.kind === 'char' && t.ch === ' '
  while (isSpace(r.tokens[k])) k++
  const sized = r.tokens[k]
  if (sized?.kind === 'cmd' && /^(left|[bB]igg?l?)$/.test(sized.name)) k++
  const t = r.tokens[k]
  return t?.kind === 'char' && (t.ch === '(' || t.ch === '[') ? '' : ' '
}

// The scripts set under or over an operator's name (`\max_x`), right against it.
function scriptsAfter(r: Reader): string {
  let out = ''
  for (let n = 0; n < 2; n++) {
    const d = r.tokens[r.at]
    if (d?.kind === 'cmd' && (d.name === 'limits' || d.name === 'nolimits')) {
      r.at++
      n--
    } else if (d?.kind === 'char' && (d.ch === '_' || d.ch === '^')) out += readAtom(r, '')
    else break
  }
  return out
}

// A group's raw characters, for \text{…} and \operatorname{…}.
function readRaw(r: Reader): string {
  while ((r.tokens[r.at] as { ch?: string } | undefined)?.ch === ' ') r.at++
  const t = r.tokens[r.at]
  if (t?.kind !== 'char' || t.ch !== '{') throw new NotText()
  r.at++
  let out = ''
  let depth = 0
  while (r.at < r.tokens.length) {
    const u = r.tokens[r.at++] as Token
    if (u.kind === 'char' && u.ch === '{') depth++
    else if (u.kind === 'char' && u.ch === '}') {
      if (depth === 0) return out
      depth--
    } else if (u.kind === 'char') out += u.ch
    else if (u.name === ' ' || u.name === ',' || u.name === ';') out += ' '
    else if (u.name === '&' || u.name === '%' || u.name === '_' || u.name === '#') out += u.name
    else throw new NotText()
  }
  throw new NotText()
}

const isSimple = (text: string) => /^[∂∇√]?[\p{L}\p{M}\p{N}.′]+$/u.test(text)
// What a slash or a root's sign can stand before without brackets: a number, or one letter with its scripts. `1/2x` and `√2π` could be read two ways.
const SCRIPTS = '[\\p{M}\\p{Lm}\\p{No}ᵢᵣᵤᵥ₊₋⁺⁻′]*'
const isOneBelow = (text: string) => new RegExp(`^(\\d+(\\.\\d+)?|[d∂√]?\\p{L}${SCRIPTS}|√\\d+|√\\([^()]*\\))$`, 'u').test(text)
const isOneUnderRoot = (text: string) => /^(\d+|\p{L}[\p{M}₀-₉ₐ-ₜᵢᵣᵤᵥⱼ]*)$/u.test(text)

function script(text: string, table: Record<string, string>, sign?: string): string {
  let out = ''
  for (const ch of text.replace(/\s+/g, '')) {
    const mapped = table[ch]
    if (mapped === undefined) {
      if (sign === undefined) throw new NotText()
      const whole = text.trim()
      return `${sign}${/^.\p{M}*$/u.test(whole) ? whole : `(${whole})`}`
    }
    out += mapped
  }
  return out
}

function readAtom(r: Reader, before: string): string {
  const t = r.tokens[r.at++] as Token
  if (t.kind === 'char') {
    switch (t.ch) {
      case '{':
        return readSequence(r, '}')
      case ' ':
      case '\n':
      case '\t':
        // TeX sets no space it reads in math: spacing comes from the symbols.
        return ''
      case '}':
      case '&':
      case '$':
        throw new NotText()
      case '^': {
        const arg = readArgument(r)
        // `^\circ` is a degree sign; `^\prime` and `'` a prime.
        if (arg === '∘') return '°'
        return script(arg, SUPER, r.isLoose ? '^' : undefined)
      }
      case '_':
        return script(readArgument(r), SUB, r.isLoose ? '_' : undefined)
      case '-':
        return /[\p{L}\p{N})\]}′]\s*$/u.test(before) ? ' − ' : '−'
      case '*':
        return '∗'
      case "'":
        return '′'
      case '~':
        return ' '
      case ',':
      case ';':
      case ':':
        // Room after it, as TeX sets it; none within a number: 10,000.
        return /\d$/.test(before) && /\d/.test((r.tokens[r.at] as { ch?: string } | undefined)?.ch ?? '') ? t.ch : `${t.ch} `
      default:
        // Operators get room around them, as LaTeX sets them.
        if ('=<>'.includes(t.ch)) return ` ${t.ch === '<' ? '<' : t.ch === '>' ? '>' : '='} `
        if (t.ch === '+') return /[\p{L}\p{N})\]}′]\s*$/u.test(before) ? ' + ' : '+'
        return t.ch
    }
  }
  const name = t.name
  if (GREEK_CHARS[name] !== undefined) return GREEK_CHARS[name] as string
  if (/^(sum|prod|int|iint|iiint|oint|bigcup|bigcap)$/.test(name)) {
    // Its limits follow as scripts, then a space before what it applies to.
    let limits = ''
    for (let n = 0; n < 2; n++) {
      const d = r.tokens[r.at]
      if (d?.kind === 'char' && (d.ch === '_' || d.ch === '^')) limits += readAtom(r, '')
      else if (d?.kind === 'cmd' && (d.name === 'limits' || d.name === 'nolimits')) (r.at++, n--)
    }
    return `${SYMBOL_CHARS[name] as string}${limits} `
  }
  if (name in SYMBOL_CHARS) {
    const sym = SYMBOL_CHARS[name] as string
    return /^[≤≥≠≈≡∼≃≅∝≪≫∈∉⊂⊆⊃⊇→←↔⇒⇐⇔⟺⟹⟸↦⟶⟵×±∓÷⊕⊗∧∨∩∪∣]$/.test(sym) ? ` ${sym} ` : sym
  }
  if (FUNCTIONS.has(name)) return name === 'bmod' ? ' mod ' : `${/[\p{L}\p{N}]$/u.test(before) ? ' ' : ''}${name}${scriptsAfter(r)}${roomAfter(r)}`
  if (name === 'pmod') return ` (mod ${readArgument(r)})`
  if (/^(left|right|middle|big|Big|bigg|Bigg|bigl|bigr|Bigl|Bigr|biggl|biggr|Biggl|Biggr)$/.test(name)) {
    const d = r.tokens[r.at]
    if (d?.kind === 'char' && d.ch === '.') {
      r.at++
      return ''
    }
    return ''
  }
  if (/^(displaystyle|textstyle|limits|nolimits|scriptstyle)$/.test(name)) return ''
  if (name === 'frac' || name === 'dfrac' || name === 'tfrac') {
    const a = readArgument(r).trim()
    const b = readArgument(r).trim()
    if (FRACTIONS[`${a}/${b}`]) return FRACTIONS[`${a}/${b}`] as string
    return `${isSimple(a) ? a : `(${a})`}/${isOneBelow(b) ? b : `(${b})`}`
  }
  if (name === 'sqrt') {
    const d = r.tokens[r.at]
    if (d?.kind === 'char' && d.ch === '[') {
      r.at++
      const n = readSequence(r, ']').trim()
      const arg = readArgument(r).trim()
      const root = n === '3' ? '∛' : n === '4' ? '∜' : undefined
      if (!root) throw new NotText()
      return isOneUnderRoot(arg) ? `${root}${arg}` : `${root}(${arg})`
    }
    const arg = readArgument(r).trim()
    return isOneUnderRoot(arg) ? `√${arg}` : `√(${arg})`
  }
  if (name === 'mathbb') return script(readRaw(r), DOUBLE_STRUCK)
  if (name === 'mathcal') return script(readRaw(r), SCRIPT_LETTERS)
  if (/^(mathrm|text|textrm|textnormal|operatorname|mathit|mathbf|textbf|textit|mathsf|mathtt|mathnormal|boldsymbol|bm|emph)$/.test(name)) {
    if (name === 'operatorname' && (r.tokens[r.at] as { ch?: string } | undefined)?.ch === '*') r.at++
    const arg = name === 'mathbf' || name === 'mathit' || name === 'boldsymbol' || name === 'bm' ? readArgument(r) : readRaw(r)
    // Bold says something in a formula (a vector, a matrix): it is kept, in Unicode's bold letters.
    if (name === 'mathbf' || name === 'boldsymbol' || name === 'bm' || name === 'textbf') return [...arg].map(bold).join('')
    return name === 'operatorname' ? `${arg}${scriptsAfter(r)}${roomAfter(r)}` : arg
  }
  if (ACCENTS[name] !== undefined) {
    const arg = readArgument(r)
    if ([...arg].length !== 1) throw new NotText()
    return arg + ACCENTS[name]
  }
  if (name === 'not') {
    const next = readAtom(r, before).trim()
    const negated: Record<string, string> = { '=': '≠', '∈': '∉', '⊂': '⊄', '≡': '≢' }
    if (!negated[next]) throw new NotText()
    return ` ${negated[next]} `
  }
  throw new NotText()
}
