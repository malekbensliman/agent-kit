// A small reader of shell text, of our own: it turns a command line into the
// simple commands the shell would run, with their words unquoted. The gate
// judges those, never the raw text, so `echo "firebase deploy"` runs echo and
// `fire"base" deploy` runs firebase.
//
// It knows quotes, escapes, comments, `;` `&&` `||` `|` `&`, newlines,
// subshells, `$(…)`, backticks, heredocs and here-strings, and the shell's
// keywords (`if`, `for`, `case`, …). It is no shell: where it can't be sure
// what runs (a quote that never closes, a bracket left open) it says so. The
// gate never trusts it alone: every mention of a deploy in the text must be
// accounted for by what this reader found (mentions.ts).
//
// No `$` here: everything is pure and tested by itself. It runs on every Bash
// call that mentions something the gate cares about, so it is linear and
// never throws.

/** One word as the shell would pass it, quotes removed. */
export type Word = {
  /** The word's text; an expansion the reader can't know stays as written (`$P`). */
  text: string
  /** An unquoted or double-quoted `$…` or backtick stood in it. */
  hasExpansion: boolean
  /** As it was written, for a word with an expansion: `$(which alembic)`, `<(echo …)`. */
  raw?: string
  /** Written with quotes, a backslash or a carriage return at its end: `"[["` is a word like any other, not the keyword. */
  isQuoted?: boolean
}

/** A heredoc's body, and whether its delimiter was quoted (then nothing in it runs). */
export type Heredoc = { body: string; isQuoted: boolean }

/** One simple command: what runs, the variables set for it, what it reads and writes. */
export type Simple = {
  words: Word[]
  /** `NAME=value` before the program, in order. */
  assigns: [string, Word][]
  /** Heredoc bodies and here-strings fed to it on stdin. */
  stdin: string[]
  /** Its heredocs, as written. */
  heredocs: Heredoc[]
  /** Files fed to it on stdin: `psql < migrate.sql`. */
  inputFiles: string[]
  /** Files its output goes to: `cat > deploy.sh`. */
  outputFiles: string[]
  /** What it prints goes to a file: `> x`, not `2> x`, which only takes its errors away. */
  isToFile?: boolean
  /** The command before it in a pipeline, which writes its stdin. */
  pipeFrom?: Simple
  /** It runs inside a `$(…)` or backticks, so its output is a word of another command. */
  isSubstituted?: boolean
}

/** What a script runs, in order; `open` and `close` bound a subshell or a `$(…)`. */
export type Item = { kind: 'simple'; simple: Simple } | { kind: 'open' } | { kind: 'close' }

export type Script = {
  items: Item[]
  /** Something could not be read with confidence: an open quote or bracket, a cut text. */
  isUnsure: boolean
  /** Its comments' text, which runs nothing. */
  comments: string[]
  /** Words it reads as data: `for` lists, `case` patterns, `[[ … ]]` tests, function names. */
  lists: string[]
  /** The functions it defines, by name. */
  functions: string[]
}

type Token =
  | { kind: 'word'; word: Word }
  | { kind: 'op'; op: string; heredoc?: Heredoc; fd?: string }

const OPS = ['&&', '||', ';;&', ';;', ';&', '|&', '&>>', '&>', '>>', '>|', '>&', '<<<', '<<-', '<<', '<&', '<>', '>', '<', '|', '&', ';', '(', ')']
const REDIRECTS = new Set(['&>>', '&>', '>>', '>|', '>&', '<<<', '<<-', '<<', '<&', '<>', '>', '<'])
const OUTPUTS = new Set(['&>>', '&>', '>>', '>|', '>'])
const SEPARATORS = new Set(['&&', '||', '|', '|&', '&', ';', ';;', ';&', ';;&', '\n'])
const LEADING_KEYWORDS = new Set(['!', 'if', 'then', 'else', 'elif', 'fi', 'do', 'done', 'while', 'until', '{', '}', 'esac', 'coproc'])
// What they open runs nothing itself: a test, a list of words, the patterns of a `case`.
const OPENS_DATA = new Set(['[[', 'for', 'select', 'case'])
const ENDS_WORD = new Set([' ', '\t', '\n', ';', '&', '|', '(', ')', '<', '>'])

// Past this the reader stops. A megabyte is read whole, so that a megabyte of
// comment passes and a deploy at its end is named; the mentions in a longer
// text still need an account, which then can't be given: it asks.
export const MAX_SCRIPT = 4 * 1024 * 1024
const MAX_DEPTH = 6

// Ways to say "the branch I'm on": the word means HEAD.
const CURRENT_BRANCH = /^\s*git\s+(?:-C\s+\S+\s+)?(?:branch\s+--show-current|rev-parse\s+--abbrev-ref\s+HEAD|symbolic-ref\s+(?:(?:--short|-q|--quiet)\s+)+HEAD|name-rev\s+--name-only\s+HEAD)\s*$/

// What the shell takes for its own grammar: `"case"` and `\case` name a program.
const isKeyword = (w: Word | undefined, text: string) => w?.text === text && !w.isQuoted
const isLeading = (w: Word) => LEADING_KEYWORDS.has(w.text) && !w.isQuoted

const isNameStart = (c: string | undefined) => c !== undefined && /[A-Za-z_]/.test(c)
const isNameChar = (c: string | undefined) => c !== undefined && /[A-Za-z0-9_]/.test(c)

/** Where the bracket opened at `from` closes, quotes and nesting respected; -1 if never. */
function closing(text: string, from: number, open: string, close: string): number {
  let depth = 0
  for (let i = from; i < text.length; i++) {
    const c = text[i]
    if (c === '\\') i++
    else if (c === "'") {
      const end = text.indexOf("'", i + 1)
      if (end < 0) return -1
      i = end
    } else if (c === '"') {
      i = closingQuote(text, i + 1)
      if (i < 0) return -1
    } else if (c === '`') {
      const end = closingBacktick(text, i + 1)
      if (end < 0) return -1
      i = end
    } else if (c === open) depth++
    else if (c === close) {
      depth--
      if (depth === 0) return i
    }
  }
  return -1
}

/** The index of the `"` that closes a double-quoted run starting at `from`. */
function closingQuote(text: string, from: number): number {
  for (let i = from; i < text.length; i++) {
    const c = text[i]
    if (c === '\\') i++
    else if (c === '"') return i
    else if (c === '$' && text[i + 1] === '(') {
      const end = closing(text, i + 1, '(', ')')
      if (end < 0) return -1
      i = end
    } else if (c === '`') {
      const end = closingBacktick(text, i + 1)
      if (end < 0) return -1
      i = end
    }
  }
  return -1
}

function closingBacktick(text: string, from: number): number {
  for (let i = from; i < text.length; i++) {
    if (text[i] === '\\') i++
    else if (text[i] === '`') return i
  }
  return -1
}

/** The bodies of every `$(…)` and backtick in a text that expands: a heredoc's, a `${…}`'s. */
export function substitutionsIn(text: string): string[] {
  const out: string[] = []
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\\') i++
    else if (text[i] === '$' && text[i + 1] === '(' && text[i + 2] !== '(') {
      const end = closing(text, i + 1, '(', ')')
      out.push(text.slice(i + 2, end < 0 ? text.length : end))
      i = end < 0 ? text.length : end
    } else if (text[i] === '`') {
      const end = closingBacktick(text, i + 1)
      out.push(text.slice(i + 1, end < 0 ? text.length : end))
      i = end < 0 ? text.length : end
    }
  }
  return out
}

// $'…' as bash reads it, for the escapes a command would use.
export function ansiC(body: string): string {
  return body.replace(/\\(x[0-9A-Fa-f]{1,2}|[0-7]{1,3}|.)/g, (_, esc: string) => {
    if (esc[0] === 'x') return String.fromCharCode(parseInt(esc.slice(1), 16))
    if (/^[0-7]+$/.test(esc)) return String.fromCharCode(parseInt(esc, 8))
    return ({ n: '\n', t: '\t', r: '\r', a: '\x07', b: '\b', e: '\x1b', f: '\f', v: '\v' } as Record<string, string>)[esc] ?? esc
  })
}

// In an unquoted heredoc a line that ends in `\` is one with the next. Joined, a
// line may be the delimiter, or the line taken for it may be part of another.
function mayEndElsewhere(body: string, delim: string): boolean {
  if (!body.includes('\\\n')) return false
  const joined = body.replace(/\\([^])/g, (pair, c: string) => (c === '\n' ? '' : pair))
  return !joined.endsWith('\n') || joined.split('\n').includes(delim)
}

type Lexed = { tokens: Token[]; subs: string[]; comments: string[]; isUnsure: boolean }

/** What a script substitutes, as written: the bodies of its `$(…)` and backticks, none from a comment or single quotes. */
export const bodiesIn = (text: string, isPowerShell = false): string[] => lex(text, isPowerShell).subs

/**
 * The tokens of a script. `subs` gathers the bodies of `$(…)`, backticks and
 * process substitutions, which run too and are read on their own.
 */
function lex(text: string, isPowerShell: boolean): Lexed {
  const tokens: Token[] = []
  const subs: string[] = []
  const comments: string[] = []
  let isUnsure = false
  const pending: { token: Token & { kind: 'op' }; delim: string; strip: boolean; isQuoted: boolean; isClosed?: boolean }[] = []
  let i = 0
  const n = text.length
  // Just past a word or a `)`, where the shell may read on in the same word: `<(a)#b` is one, `(a)#b` isn't.
  let joint = -1
  // The number before a redirect: `2` of `2> errors.txt`.
  let fd: string | undefined

  const readHeredocs = () => {
    for (const h of pending.splice(0)) {
      let body = ''
      let at = i
      while (at < n) {
        const end = text.indexOf('\n', at)
        const line = text.slice(at, end < 0 ? n : end)
        at = end < 0 ? n : end + 1
        const stripped = h.strip ? line.replace(/^\t+/, '') : line
        if (stripped === h.delim) {
          h.isClosed = true
          break
        }
        body += stripped + '\n'
      }
      // Bash reads a heredoc that never ends to the end of the text, with a
      // warning; zsh refuses it. Either way it can't be read with confidence.
      if (!h.isClosed || (!h.isQuoted && mayEndElsewhere(body, h.delim))) isUnsure = true
      // Bash runs a heredoc that never ends up to the end of the text. An
      // unquoted one expands: what it substitutes runs.
      h.token.heredoc = { body, isQuoted: h.isQuoted }
      if (!h.isQuoted) subs.push(...substitutionsIn(body))
      i = at
    }
  }

  while (i < n) {
    const c = text[i]!
    if (c === ' ' || c === '\t' || c === '\r') {
      // Only at a line's end is it nothing to a shell: elsewhere it is part of a word, `\r#` too.
      if (c === '\r' && !isPowerShell && i + 1 < n && text[i + 1] !== '\n') isUnsure = true
      i++
      continue
    }
    if (c === '\\' && text[i + 1] === '\n') {
      if (joint === i) joint += 2
      i += 2
      continue
    }
    if (c === '\n') {
      tokens.push({ kind: 'op', op: '\n' })
      i++
      if (pending.length) readHeredocs()
      continue
    }
    if (c === '#') {
      if (joint === i) isUnsure = true
      const end = text.indexOf('\n', i)
      comments.push(text.slice(i + 1, end < 0 ? n : end))
      i = end < 0 ? n : end
      continue
    }
    // A process substitution runs its body: `diff <(firebase …) x`.
    if ((c === '<' || c === '>') && text[i + 1] === '(') {
      const before = tokens.at(-1)
      if (joint === i && before?.kind === 'word') before.word.isQuoted = true // `[[<(a)` is no `[[`
      const end = closing(text, i + 1, '(', ')')
      if (end < 0) {
        isUnsure = true
        subs.push(text.slice(i + 2))
        i = n
      } else {
        subs.push(text.slice(i + 2, end))
        tokens.push({ kind: 'word', word: { text: '<(…)', hasExpansion: true, raw: text.slice(i, end + 1) } })
        i = end + 1
        joint = i
      }
      continue
    }
    // PowerShell's `<# … #>` ends where it says, not with the line: what follows runs.
    if (isPowerShell && c === '<' && text[i + 1] === '#') isUnsure = true
    // PowerShell's call operator: `& firebase deploy` runs firebase.
    if (isPowerShell && c === '&' && text[i + 1] !== '&') {
      i++
      continue
    }
    const op = OPS.find(o => text.startsWith(o, i))
    if (op) {
      const token: Token & { kind: 'op' } = { kind: 'op', op, ...(fd ? { fd } : {}) }
      fd = undefined
      tokens.push(token)
      i += op.length
      if (op === ')') joint = i
      if (op === '<<' || op === '<<-') {
        // The delimiter is the next word, its quotes removed; quoted, nothing in the body runs.
        while (text[i] === ' ' || text[i] === '\t') i++
        const from = i
        const word = readWord()
        if (word) pending.push({ token, delim: word.text, strip: op === '<<-', isQuoted: /['"\\]/.test(text.slice(from, i)) })
        else isUnsure = true
      }
      continue
    }
    // A redirect's file descriptor: `2>&1`.
    fd = /^\d+(?=[<>])/.exec(text.slice(i, i + 4))?.[0]
    if (fd) {
      i += fd.length
      continue
    }
    const word = readWord()
    joint = i
    if (word) tokens.push({ kind: 'word', word })
    // Never stand still: a character no rule takes is passed over.
    else i++
  }
  if (pending.length) isUnsure = true
  return { tokens, subs, comments, isUnsure }

  function readWord(): Word | undefined {
    let out = ''
    let hasExpansion = false
    const start = i
    while (i < n) {
      const c = text[i]!
      if (ENDS_WORD.has(c) || c === '\r') break
      if (isPowerShell && c === '`') {
        out += text[i + 1] ?? ''
        i += 2
      } else if (c === '\\' && !isPowerShell) {
        if (text[i + 1] === '\n') i += 2
        else {
          out += text[i + 1] ?? ''
          i += 2
        }
      } else if (c === "'") {
        const end = text.indexOf("'", i + 1)
        if (end < 0) {
          isUnsure = true
          out += text.slice(i + 1)
          i = n
        } else {
          out += text.slice(i + 1, end)
          i = end + 1
        }
      } else if (c === '"') {
        const end = closingQuote(text, i + 1)
        const body = end < 0 ? text.slice(i + 1) : text.slice(i + 1, end)
        if (end < 0) isUnsure = true
        const read = doubleQuoted(body)
        out += read.text
        hasExpansion ||= read.hasExpansion
        i = end < 0 ? n : end + 1
      } else if (c === '$' && !isPowerShell && text[i + 1] === "'") {
        let end = i + 2
        while (end < n && text[end] !== "'") end += text[end] === '\\' ? 2 : 1
        if (end >= n) isUnsure = true
        out += ansiC(text.slice(i + 2, Math.min(end, n)))
        i = end + 1
      } else if (c === '$') {
        const read = dollar(text, i)
        out += read.text
        hasExpansion ||= read.isExpansion
        i = read.end
      } else if (c === '`' && !isPowerShell) {
        const end = closingBacktick(text, i + 1)
        const body = end < 0 ? text.slice(i + 1) : text.slice(i + 1, end)
        if (end < 0) isUnsure = true
        subs.push(body)
        i = end < 0 ? n : end + 1
        out += CURRENT_BRANCH.test(body) ? 'HEAD' : '`…`'
        hasExpansion = true
      } else {
        out += c
        i++
      }
    }
    if (i <= start) return undefined
    const written = text.slice(start, i)
    // A continued line is no quote: the shell joins it before it looks for keywords.
    const isQuoted = written.replaceAll('\\\n', '') !== out || (text[i] === '\r' && !isPowerShell)
    return { text: out, hasExpansion, ...(hasExpansion ? { raw: written } : {}), ...(isQuoted ? { isQuoted } : {}) }
  }

  // Inside double quotes: \ escapes only $ ` " \ and a newline.
  function doubleQuoted(body: string): { text: string; hasExpansion: boolean } {
    let out = ''
    let hasExpansion = false
    for (let j = 0; j < body.length; j++) {
      const c = body[j]!
      if (c === '\\' && !isPowerShell && '$`"\\\n'.includes(body[j + 1] ?? '')) {
        if (body[j + 1] !== '\n') out += body[j + 1]
        j++
      } else if (c === '`' && isPowerShell) {
        out += body[j + 1] ?? ''
        j++
      } else if (c === '$') {
        const read = dollar(body, j)
        out += read.text
        hasExpansion ||= read.isExpansion
        j = read.end - 1
      } else if (c === '`') {
        const end = closingBacktick(body, j + 1)
        const sub = body.slice(j + 1, end < 0 ? body.length : end)
        subs.push(sub)
        out += CURRENT_BRANCH.test(sub) ? 'HEAD' : '`…`'
        hasExpansion = true
        j = end < 0 ? body.length : end
      } else out += c
    }
    return { text: out, hasExpansion }
  }

  // $NAME, ${…}, $(…), $((…)): an expansion keeps its text; a substitution runs.
  function dollar(s: string, at: number): { text: string; isExpansion: boolean; end: number } {
    const next = s[at + 1]
    if (next === '(' && s[at + 2] === '(') {
      const end = closing(s, at + 1, '(', ')')
      return { text: s.slice(at, end < 0 ? s.length : end + 1), isExpansion: true, end: end < 0 ? s.length : end + 1 }
    }
    if (next === '(') {
      const end = closing(s, at + 1, '(', ')')
      if (end < 0) {
        isUnsure = true
        subs.push(s.slice(at + 2))
        return { text: '$(…)', isExpansion: true, end: s.length }
      }
      const body = s.slice(at + 2, end)
      subs.push(body)
      return { text: CURRENT_BRANCH.test(body) ? 'HEAD' : '$(…)', isExpansion: true, end: end + 1 }
    }
    if (next === '{') {
      const end = closing(s, at + 1, '{', '}')
      if (end < 0) isUnsure = true
      const whole = s.slice(at, end < 0 ? s.length : end + 1)
      // `${OUT:-$(firebase deploy)}`: what a default substitutes runs too.
      subs.push(...substitutionsIn(whole.slice(2, -1)))
      return { text: whole, isExpansion: true, end: end < 0 ? s.length : end + 1 }
    }
    if (isNameStart(next)) {
      let end = at + 1
      while (isNameChar(s[end])) end++
      return { text: s.slice(at, end), isExpansion: true, end }
    }
    if (next !== undefined && '@*#?$!0123456789-'.includes(next)) return { text: s.slice(at, at + 2), isExpansion: true, end: at + 2 }
    return { text: '$', isExpansion: false, end: at + 1 }
  }
}

const isAssignment = (w: Word) => /^[A-Za-z_][A-Za-z0-9_]*\+?=/.test(w.text)

// `$($($(x)))`: however deep, what the innermost prints is run by the one
// around it, and so on outward. For the reader that is `$(x)`, in one pass, so
// that twenty thousand of them are read and not given up on.
function collapsed(text: string): string {
  const t = text.trim()
  let lead = 0
  while (t.startsWith('$(', lead * 2) && t[lead * 2 + 2] !== '(') lead++
  if (lead < 2) return text
  let trail = 0
  while (trail < lead && t[t.length - 1 - trail] === ')') trail++
  const peel = Math.min(lead, trail) - 1
  if (peel < 1) return text
  const inner = t.slice(2 * peel, t.length - peel)
  // One whole substitution must be left: its bracket closes at its last character.
  return closing(inner, 1, '(', ')') === inner.length - 1 ? inner : text
}

/** The simple commands a script runs, in the order it runs them. */
export function readScript(given: string, isPowerShell = false, depth = 0): Script {
  if (typeof given !== 'string') return { items: [], isUnsure: true, comments: [], lists: [], functions: [] }
  const text = depth > 0 ? collapsed(given) : given
  if (text.length > MAX_SCRIPT || depth > MAX_DEPTH) return { items: [], isUnsure: true, comments: [], lists: [], functions: [] }
  const lexed = lex(text, isPowerShell)
  const items: Item[] = []
  const comments = [...lexed.comments]
  const lists: string[] = []
  const functions: string[] = []
  let isUnsure = lexed.isUnsure
  // A substitution's commands run before the command that holds it.
  for (const sub of lexed.subs) {
    const inner = readScript(sub, isPowerShell, depth + 1)
    for (const item of inner.items) if (item.kind === 'simple') item.simple.isSubstituted = true
    items.push({ kind: 'open' }, ...inner.items, { kind: 'close' })
    comments.push(...inner.comments)
    lists.push(...inner.lists)
    functions.push(...inner.functions)
    isUnsure ||= inner.isUnsure
  }

  let words: Word[] = []
  let io: IO = { stdin: [], heredocs: [], inputFiles: [], outputFiles: [] }
  let parens = 0
  let caseDepth = 0
  let isPattern = false
  let previous: Simple | undefined
  let isPiped = false

  // Only a plain `case word in` is read. With its `in` elsewhere, or an `esac`
  // before any pattern, where the `case` ends is anyone's guess.
  const opensCase = () => {
    const at = words.findIndex(w => !isLeading(w))
    if (!isKeyword(words[at], 'case')) return false
    if (!isKeyword(words[at + 2], 'in') || words.some(w => isKeyword(w, 'esac'))) isUnsure = true
    return true
  }
  const flush = (separator: string) => {
    const first = words.find(w => !isLeading(w) || w.text === 'esac')
    if (opensCase()) {
      caseDepth++
      isPattern = true
    } else if (isKeyword(first, 'esac') && caseDepth) {
      caseDepth--
      isPattern = false
    }
    const simple = toSimple(words, io, lists, functions)
    words = []
    io = { stdin: [], heredocs: [], inputFiles: [], outputFiles: [] }
    if (simple) {
      if (isPiped && previous) simple.pipeFrom = previous
      items.push({ kind: 'simple', simple })
      previous = simple
    }
    isPiped = separator === '|' || separator === '|&'
    if (separator === ';;' || separator === ';&' || separator === ';;&') isPattern = caseDepth > 0
  }

  const tokens = lexed.tokens
  // Inside `[[ … ]]` the signs `||`, `&&`, `(`, `<` and `>` belong to the test:
  // it compares, and starts nothing but its substitutions.
  let isTest = false
  // After a redirect or a `)`, `[[` and `case` may be plain words: `v=(1) [[ a || b` runs b.
  let isAfterOp = false
  // Only words that lead into a command so far: `if ! {`.
  let isAtStart = true
  for (let k = 0; k < tokens.length; k++) {
    const t = tokens[k]!
    if (t.kind === 'word') {
      if (!words.length) isAtStart = true
      if (isAtStart && isAfterOp && OPENS_DATA.has(t.word.text)) isUnsure = true
      if (isAtStart && isKeyword(t.word, '[[') && !(caseDepth && isPattern)) isTest = true
      else if (isKeyword(t.word, ']]')) isTest = false
      isAtStart &&= isLeading(t.word)
      words.push(t.word)
      continue
    }
    if (isTest && t.op !== ';' && t.op !== '\n') {
      words.push({ text: t.op, hasExpansion: false })
      continue
    }
    // A line or a `;` ended the test before its `]]` did. It may go on over the
    // next line, but zsh runs that line when the test is malformed.
    if (isTest) isUnsure = true
    isTest = false
    isAfterOp = REDIRECTS.has(t.op)
    if (REDIRECTS.has(t.op)) {
      const target = tokens[k + 1]
      if (t.op === '<<' || t.op === '<<-') {
        io.stdin.push(t.heredoc?.body ?? '')
        io.heredocs.push(t.heredoc ?? { body: '', isQuoted: false })
      }
      if (target?.kind === 'word') {
        if (t.op === '<<<') io.stdin.push(target.word.text)
        if (t.op === '<') io.inputFiles.push(target.word.text)
        if (OUTPUTS.has(t.op)) {
          io.outputFiles.push(target.word.text)
          if ((t.fd ?? '1') === '1' && !/^\/dev\/(?:std|tty|fd)/.test(target.word.text)) io.isToFile = true
        }
        // The heredoc's delimiter word was read as part of the op.
        if (t.op !== '<<' && t.op !== '<<-') k++
      }
      continue
    }
    if (t.op === '(') {
      // `name() {` defines a function: its body is read as commands below.
      if (tokens[k + 1]?.kind === 'op' && (tokens[k + 1] as { op: string }).op === ')' && words.length === 1) {
        lists.push(words[0]!.text)
        functions.push(words[0]!.text)
        words = []
        k++
        continue
      }
      flush(';')
      parens++
      items.push({ kind: 'open' })
      continue
    }
    if (t.op === ')') {
      // `case "$1" in "git push") …`: the first pattern stands in the same line as `case` itself.
      if (opensCase() && words.some(w => w.text === 'in')) {
        caseDepth++
        lists.push(words.map(w => w.text).join(' '))
        words = []
        isPattern = false
        continue
      }
      // In a `case`, `pattern)` ends a pattern, not a subshell.
      if (caseDepth && isPattern && !isKeyword(words[0], 'esac')) {
        lists.push(words.map(w => w.text).join(' '))
        words = []
        isPattern = false
        continue
      }
      flush(';')
      isAfterOp = true
      if (parens > 0) {
        parens--
        items.push({ kind: 'close' })
      } else isUnsure = true
      continue
    }
    if (SEPARATORS.has(t.op)) {
      if (t.op === '\n' && caseDepth && isPattern && !words.length) continue
      // In a `case` pattern, `a|b)` is two alternatives, not a pipe.
      if (t.op === '|' && caseDepth && isPattern && !isKeyword(words[0], 'esac')) {
        lists.push(words.map(w => w.text).join(' '))
        words = []
        continue
      }
      flush(t.op)
    }
  }
  flush(';')
  if (parens > 0 || caseDepth > 0 || isTest) isUnsure = true
  return { items, isUnsure, comments, lists, functions }
}

type IO = Pick<Simple, 'stdin' | 'heredocs' | 'inputFiles' | 'outputFiles' | 'isToFile'>

function toSimple(raw: Word[], io: IO, lists: string[], functions: string[]): Simple | undefined {
  let words = raw
  // Keywords that only lead into a command: `if firebase deploy; then …`.
  // Cut once, however many stand there: a megabyte of `{ ` is one cut, not one for each.
  const skipKeywords = () => {
    let k = 0
    while (k < words.length && isLeading(words[k]!)) k++
    if (k) words = words.slice(k)
  }
  skipKeywords()
  // `function name { … }`: the body is the command.
  if (isKeyword(words[0], 'function')) {
    if (words[1]) {
      lists.push(words[1].text)
      functions.push(words[1].text)
    }
    words = words.slice(2)
    skipKeywords()
  }
  // A test, or the word lists of `for`, `select` and `case`, run nothing.
  if (!words.length) return undefined
  if (OPENS_DATA.has(words[0]!.text) && !words[0]!.isQuoted) {
    lists.push(words.map(w => w.text).join(' '))
    return undefined
  }
  const assigns: [string, Word][] = []
  let at = 0
  while (at < words.length && isAssignment(words[at]!)) {
    const w = words[at]!
    const eq = w.text.indexOf('=')
    assigns.push([w.text.slice(0, eq).replace(/\+$/, ''), { text: w.text.slice(eq + 1), hasExpansion: w.hasExpansion }])
    at++
  }
  const rest = words.slice(at)
  if (!rest.length && !assigns.length) return undefined
  return { words: rest, assigns, ...io }
}
