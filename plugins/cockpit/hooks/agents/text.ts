// Words for the Agents tab: what agents and tools say, cleaned and masked
// before it is kept, and how wide it is once drawn. No `$`.
//
// An agent's text is a model's words and may carry what a web page said, so
// every text is covered for credentials first, then made plain: no escape,
// control, bidi or zero-width character reaches the terminal.
import { mask, pad, plain, toolSummary } from '../model'
import { coverTokens } from '../shared/secrets'

// ── cleaning ─────────────────────────────────────────────────────────────────

// Enough to cover a key block that starts on the lines shown; nothing past it
// is drawn.
const MOST_READ = 64 * 1024

// Markdown's marks that read as noise in a line of a card.
const unmark = (line: string) => line.replace(/^\s{0,3}(?:#{1,6}\s+|>\s?)/, '').replace(/\*\*|__|`/g, '')

// plain() cuts by UTF-16 units, which can split an emoji in two: the cut is
// made here instead, by characters, and plain() is given room to cut nothing.
const plainAll = (text: string) => plain(text, Number.MAX_SAFE_INTEGER)

// Half of a surrogate pair, which a cut by UTF-16 units leaves behind and a
// terminal draws as �.
const LONE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g

/** One line of outside text, covered and plain. */
export function cleanText(value: unknown, max = 80): string {
  return typeof value === 'string' ? cutChars(plainAll(coverTokens(value.slice(0, MOST_READ))).replace(LONE, ''), max) : ''
}

/** The first non-empty lines of outside text, covered and plain, each at most `max` long. */
export function cleanLines(value: unknown, most = 6, max = 240): string[] {
  if (typeof value !== 'string' || !value) return []
  const out: string[] = []
  for (const raw of coverTokens(value.slice(0, MOST_READ)).split(/\r?\n/)) {
    const line = cutChars(plainAll(unmark(raw)).replace(LONE, ''), max)
    if (line) out.push(line)
    if (out.length >= most) break
  }
  return out
}

// The fields toolSummary reads: covered before it cuts them, so no part of a
// credential is left standing past the cut.
const SUMMARY_KEYS = ['command', 'file_path', 'notebook_path', 'pattern', 'url', 'query', 'description'] as const

// ── commands ─────────────────────────────────────────────────────────────────
// A command is masked by the shared mask() first, whole, before anything here
// changes it: a rule that ate a quote first would leave mask() unable to tell
// where a value ends. The rules below then run on mask()'s answer, where they
// can only cover more. They cover what mask() in main still leaves standing:
// an Authorization, Cookie or token header to the end of the header, a bearer
// token, mysql's -p<password>, sshpass -p, and curl's -u user:password, each
// to the end of its shell word, quoted parts and all.
//
// They go once the Band's stricter mask() is in main, which covers all of
// these: one masker for the whole plugin is the aim. Add no rule here; a form
// that gets past mask() belongs in the Band's tests.

// Past this the command is not read: thousands of times what a card shows. A
// cut there can only leave a quote open, which runs to the end and so covers
// more, never less, of what is shown.
const MOST_COMMAND = 4096

type Quote = '' | "'" | '"' | "$'"
/** One run of a word in one quoting. */
type Piece = { start: number; end: number; quote: Quote }
/** A shell word: where it stands, what the shell hands on, and where each character of that came from. */
type Word = { start: number; end: number; text: string; at: number[]; pieces: Piece[] }

// Where the `$(…)` opening at `i` closes, its parentheses counted.
function closingParen(command: string, i: number): number {
  let depth = 0
  for (let j = i + 1; j < command.length; j++) {
    if (command[j] === '(') depth += 1
    else if (command[j] === ')' && --depth === 0) return j
  }
  return command.length - 1
}

const BREAKS = new Set([' ', '\t', '\r', '\n', ';', '&', '|', '(', ')', '<', '>'])
const ENDS = new Set(['\n', ';', '&', '|', '(', ')'])

/**
 * The command's simple commands, each as its words, split as a POSIX shell
 * splits them: a quoted part belongs to its word, with the spaces and `;`, `|`
 * and `&` inside it; a quote left open runs to the end; a redirection breaks a
 * word and ends no command.
 */
export function shellWords(command: string): Word[][] {
  const out: Word[][] = [[]]
  const n = command.length
  let i = 0
  while (i < n) {
    const c = command[i] ?? ''
    if (c === '\\' && command[i + 1] === '\n') {
      i += 2
      continue
    }
    if (c === '<' || c === '>' || (c === '&' && command[i + 1] === '>')) {
      // `2>&1`, `&>`, `>|`: one redirection, so its `&` ends nothing.
      i += 1
      while (i < n && '<>&|'.includes(command[i] ?? ' ')) i += 1
      continue
    }
    if (ENDS.has(c)) {
      if (out[out.length - 1]?.length) out.push([])
      i += 1
      continue
    }
    if (BREAKS.has(c)) {
      i += 1
      continue
    }
    const start = i
    const pieces: Piece[] = []
    const at: number[] = []
    let text = ''
    let bare = -1
    const take = (ch: string, from: number) => {
      text += ch
      at.push(from)
    }
    const closeBare = () => {
      if (bare >= 0) pieces.push({ start: bare, end: i, quote: '' })
      bare = -1
    }
    while (i < n) {
      const ch = command[i] ?? ''
      if (ch === '\\' && command[i + 1] === '\n') {
        i += 2
        continue
      }
      if (BREAKS.has(ch)) break
      if (ch === "'" || ch === '"' || (ch === '$' && command[i + 1] === "'")) {
        closeBare()
        const quote: Quote = ch === '$' ? "$'" : ch
        const from = i
        const closer = quote === '"' ? '"' : "'"
        i += quote.length
        while (i < n && command[i] !== closer) {
          if (command[i] === '\\' && quote !== "'" && i + 1 < n) {
            take(command[i + 1] ?? '', i + 1)
            i += 2
          } else {
            take(command[i] ?? '', i)
            i += 1
          }
        }
        i = Math.min(n, i + 1)
        pieces.push({ start: from, end: i, quote })
        continue
      }
      if (bare < 0) bare = i
      if (ch === '\\' && i + 1 < n) {
        take(command[i + 1] ?? '', i + 1)
        i += 2
      } else if ((ch === '$' && command[i + 1] === '(') || ch === '`') {
        // A substitution is one part of its word, however it nests.
        const end = ch === '`' ? command.indexOf('`', i + 1) : closingParen(command, i)
        const to = end < 0 ? n - 1 : end
        for (let j = i; j <= to && j < n; j++) take(command[j] ?? '', j)
        i = to + 1
      } else {
        take(ch, i)
        i += 1
      }
    }
    closeBare()
    out[out.length - 1]?.push({ start, end: i, text, at, pieces })
  }
  return out.filter(words => words.length > 0)
}

/** A stretch to cover with `…`, and what follows it to close a quote it opened into. */
type Cover = { start: number; end: number; close: string }

// A word covered from its `from`-th character to its end: a quote open there
// is closed again, so `'me:a b'` reads `'me:…'`.
function toEnd(word: Word, from: number): Cover | undefined {
  const start = word.at[from]
  if (start === undefined || start >= word.end) return undefined
  const piece = word.pieces.find(p => p.start <= start && start < p.end)
  const close = piece?.quote === '"' ? '"' : piece?.quote ? "'" : ''
  return { start, end: word.end, close }
}

const whole = (word: Word | undefined): Cover | undefined => (word ? { start: word.start, end: word.end, close: '' } : undefined)

// A program by its name alone, in any case: this Mac's file system finds
// /usr/bin/SSHPASS as it finds sshpass.
const programOf = (text: string) => text.slice(text.lastIndexOf('/') + 1).toLowerCase()

// A header whose value is a credential, whatever its scheme: everything after
// its colon is covered, to the end of the header.
const HEADER = /\b(?:(?:proxy-)?authorization|cookie|(?:x-)?(?:api-?key|auth-?token|access-?token|private-token|secret))\s*:[ \t]*/i
const MYSQL = /^(?:mysql|mysqldump|mysqladmin|mariadb|mariadb-dump)$/
// curl's -u, alone or last of short flags joined (`-su`), and its long forms.
const USER_FLAG = /^-[A-Za-z]*u$|^--(?:proxy-)?user$/
const USER_JOINED = /^(?:-u|--(?:proxy-)?user=)(?=.)/

// Where a user:password value's password starts, in the word, or none.
function afterColon(word: Word, from: number): Cover | undefined {
  const value = word.text.slice(from)
  if (value.includes('://')) return undefined
  const colon = value.indexOf(':')
  return colon >= 0 && colon < value.length - 1 ? toEnd(word, from + colon + 1) : undefined
}

function coversOf(words: readonly Word[]): Cover[] {
  const out: Cover[] = []
  const add = (cover: Cover | undefined) => void (cover && out.push(cover))
  // Every word that names the program: `env -u SSHPASS sshpass -p x` names it twice.
  const named = (pick: (word: Word) => boolean) => words.flatMap((word, i) => (pick(word) ? [i] : []))
  // A header to its end: the rest of its word, or, where the word ends at the
  // colon (`Authorization: Bearer x` in a heredoc), the rest of the command.
  words.forEach((word, i) => {
    const hit = HEADER.exec(word.text)
    if (!hit) return
    const from = hit.index + hit[0].length
    if (from < word.text.length) return add(toEnd(word, from))
    const colon = word.at[from - 1] ?? word.start
    const isBare = word.pieces.some(p => p.quote === '' && p.start <= colon && colon < p.end)
    const last = words[words.length - 1]
    if (isBare && last && i < words.length - 1) add({ start: words[i + 1]?.start ?? last.start, end: last.end, close: '' })
  })
  // sshpass -p, before the command it runs.
  for (const sshpass of named(w => programOf(w.text) === 'sshpass')) {
    for (let i = sshpass + 1; i < words.length; i++) {
      const text = words[i]?.text ?? ''
      if (text === '-p') {
        add(whole(words[i + 1]))
        break
      }
      if (text.startsWith('-p')) {
        add(toEnd(words[i] as Word, 2))
        break
      }
      if (['-f', '-d', '-P'].includes(text)) i += 1
      else if (!text.startsWith('-')) break
    }
  }
  // mysql's password joined to its -p: a -p alone asks for it.
  const mysql = named(w => MYSQL.test(programOf(w.text)))[0]
  if (mysql !== undefined) for (const word of words.slice(mysql + 1)) if (/^-p./.test(word.text)) add(toEnd(word, 2))
  // A user:password after -u, joined to it or the next word.
  words.forEach((word, i) => {
    if (USER_FLAG.test(word.text)) {
      const next = words[i + 1]
      if (next) add(afterColon(next, 0))
    } else {
      const joined = USER_JOINED.exec(word.text)
      if (joined) add(afterColon(word, joined[0].length))
    }
  })
  return out
}

// Every cover replaced by one `…`, overlapping ones as one.
function spliced(text: string, covers: Cover[]): string {
  if (!covers.length) return text
  const sorted = [...covers].sort((a, b) => a.start - b.start || b.end - a.end)
  let out = ''
  let from = 0
  let open: Cover | undefined
  const shut = () => {
    if (!open) return
    out += `${text.slice(from, open.start)}…${open.close}`
    from = open.end
  }
  for (const c of sorted) {
    if (open && c.start <= open.end) {
      // Every cover ends where a word does, so the quote to close is the one open where the first began.
      if (c.end > open.end) open = { ...open, end: c.end }
      continue
    }
    shut()
    open = { ...c }
  }
  shut()
  return out + text.slice(from)
}

/** A command as a card shows it: masked whole by the shared mask(), then covered by the rules above, then for credential shapes. */
export function coverCommand(command: string): string {
  const masked = mask(command.slice(0, MOST_COMMAND))
  let covered = masked
  try {
    covered = spliced(masked, shellWords(masked).flatMap(coversOf))
  } catch {
    // A rule that fails shows nothing of the command, never all of it.
    return '…'
  }
  return coverTokens(covered.replace(/\b(bearer\s+)[A-Za-z0-9._~+/=-]{6,}/gi, '$1…'))
}

/**
 * A tool call as a card names it: `Bash: npm test`, `Read: register.tsx`.
 * A command is masked by coverCommand, and again by toolSummary; an MCP tool
 * shows its server and name and none of its input, which can hold anything.
 */
export function toolText(tool: string, input: Readonly<Record<string, unknown>>): string {
  if (tool.startsWith('mcp__')) {
    const [, server = '', name = ''] = tool.split('__')
    return plain(`${server}: ${name}`, 48).replace(LONE, '') || 'MCP tool'
  }
  const covered: Record<string, unknown> = {}
  for (const key of SUMMARY_KEYS) {
    if (typeof input[key] !== 'string') continue
    const value = String(input[key])
    covered[key] = key === 'command' ? coverCommand(value) : coverTokens(value.slice(0, MOST_COMMAND))
  }
  return toolSummary(plain(tool, 40) || 'tool', covered).replace(LONE, '')
}

/** Why a call on `$` failed, in words: the engine's own prefix (`cockpit: $.ui.view: `) left off. */
export function reasonOf(error: unknown): string {
  const text = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  return cutChars(plainAll(text.replace(/^[\w-]+: \$\.[\w.]+: /, '')).replace(LONE, ''), 160) || 'no reason given'
}

/** A model's id as a person says it: `claude-opus-4-5-20251101` is `opus 4.5`. */
export function shortModel(model: string | undefined): string {
  const id = plain(model ?? '', 48)
  const hit = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?(\[1m\])?$/i.exec(id)
  if (!hit) return id
  return `${hit[1]} ${hit[2]}${hit[3] ? `.${hit[3]}` : ''}${hit[4] ? ' 1m' : ''}`
}

/** An effort as written: a level, or a thinking budget in tokens. */
export function effortText(effort: unknown): string | undefined {
  if (typeof effort === 'string') return plain(effort, 12) || undefined
  if (typeof effort === 'number' && Number.isFinite(effort) && effort > 0) return `${tokenCount(effort)} budget`
  return undefined
}

// ── numbers and times ────────────────────────────────────────────────────────

export const tokenCount = (n: number) =>
  n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 10_000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : `${Math.max(0, Math.round(n))}`

/** A time of day by the engine's clock, to the second. */
export function clockAt(ms: number): string {
  const d = new Date(ms)
  return isNaN(d.getTime()) ? '' : `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

/** A time of day to the minute. */
export function minuteAt(ms: number): string {
  const d = new Date(ms)
  return isNaN(d.getTime()) ? '' : `${pad(d.getHours())}:${pad(d.getMinutes())}`
}

// ── width ────────────────────────────────────────────────────────────────────

// Code points a terminal draws two cells wide: Unicode's East Asian Width
// classes W and F (Unicode 15.0), as pairs of first and last. That takes in
// the emoji agents write most (✅ ❌ ✨ ⚡ ⭐ ⏳ 🟢) as well as CJK.
const WIDE: readonly number[] = [
  0x1100, 0x115f, 0x231a, 0x231b, 0x2329, 0x232a, 0x23e9, 0x23ec, 0x23f0, 0x23f0, 0x23f3, 0x23f3,
  0x25fd, 0x25fe, 0x2614, 0x2615, 0x2648, 0x2653, 0x267f, 0x267f, 0x2693, 0x2693, 0x26a1, 0x26a1,
  0x26aa, 0x26ab, 0x26bd, 0x26be, 0x26c4, 0x26c5, 0x26ce, 0x26ce, 0x26d4, 0x26d4, 0x26ea, 0x26ea,
  0x26f2, 0x26f3, 0x26f5, 0x26f5, 0x26fa, 0x26fa, 0x26fd, 0x26fd, 0x2705, 0x2705, 0x270a, 0x270b,
  0x2728, 0x2728, 0x274c, 0x274c, 0x274e, 0x274e, 0x2753, 0x2755, 0x2757, 0x2757, 0x2795, 0x2797,
  0x27b0, 0x27b0, 0x27bf, 0x27bf, 0x2b1b, 0x2b1c, 0x2b50, 0x2b50, 0x2b55, 0x2b55, 0x2e80, 0x2e99,
  0x2e9b, 0x2ef3, 0x2f00, 0x2fd5, 0x2ff0, 0x2ffb, 0x3000, 0x303e, 0x3041, 0x3096, 0x3099, 0x30ff,
  0x3105, 0x312f, 0x3131, 0x318e, 0x3190, 0x31e3, 0x31f0, 0x321e, 0x3220, 0x3247, 0x3250, 0x4dbf,
  0x4e00, 0xa48c, 0xa490, 0xa4c6, 0xa960, 0xa97c, 0xac00, 0xd7a3, 0xf900, 0xfaff, 0xfe10, 0xfe19,
  0xfe30, 0xfe52, 0xfe54, 0xfe66, 0xfe68, 0xfe6b, 0xff01, 0xff60, 0xffe0, 0xffe6, 0x16fe0, 0x16fe4,
  0x16ff0, 0x16ff1, 0x17000, 0x187f7, 0x18800, 0x18cd5, 0x18d00, 0x18d08, 0x1aff0, 0x1aff3,
  0x1aff5, 0x1affb, 0x1affd, 0x1affe, 0x1b000, 0x1b122, 0x1b132, 0x1b132, 0x1b150, 0x1b152,
  0x1b155, 0x1b155, 0x1b164, 0x1b167, 0x1b170, 0x1b2fb, 0x1f004, 0x1f004, 0x1f0cf, 0x1f0cf,
  0x1f18e, 0x1f18e, 0x1f191, 0x1f19a, 0x1f200, 0x1f202, 0x1f210, 0x1f23b, 0x1f240, 0x1f248,
  0x1f250, 0x1f251, 0x1f260, 0x1f265, 0x1f300, 0x1f320, 0x1f32d, 0x1f335, 0x1f337, 0x1f37c,
  0x1f37e, 0x1f393, 0x1f3a0, 0x1f3ca, 0x1f3cf, 0x1f3d3, 0x1f3e0, 0x1f3f0, 0x1f3f4, 0x1f3f4,
  0x1f3f8, 0x1f43e, 0x1f440, 0x1f440, 0x1f442, 0x1f4fc, 0x1f4ff, 0x1f53d, 0x1f54b, 0x1f54e,
  0x1f550, 0x1f567, 0x1f57a, 0x1f57a, 0x1f595, 0x1f596, 0x1f5a4, 0x1f5a4, 0x1f5fb, 0x1f64f,
  0x1f680, 0x1f6c5, 0x1f6cc, 0x1f6cc, 0x1f6d0, 0x1f6d2, 0x1f6d5, 0x1f6d7, 0x1f6dc, 0x1f6df,
  0x1f6eb, 0x1f6ec, 0x1f6f4, 0x1f6fc, 0x1f7e0, 0x1f7eb, 0x1f7f0, 0x1f7f0, 0x1f90c, 0x1f93a,
  0x1f93c, 0x1f945, 0x1f947, 0x1f9ff, 0x1fa70, 0x1fa7c, 0x1fa80, 0x1fa88, 0x1fa90, 0x1fabd,
  0x1fabf, 0x1fac5, 0x1face, 0x1fadb, 0x1fae0, 0x1fae8, 0x1faf0, 0x1faf8, 0x20000, 0x2fffd,
  0x30000, 0x3fffd,
];

function isWide(code: number): boolean {
  // The pair whose first is the last at or below `code`.
  let lo = 0
  let hi = WIDE.length / 2 - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if ((WIDE[mid * 2] ?? 0) > code) hi = mid - 1
    else if ((WIDE[mid * 2 + 1] ?? 0) < code) lo = mid + 1
    else return true
  }
  return false
}

// Combining marks, variation selectors and skin tones join the character
// before them and take no cell of their own.
const isJoining = (code: number) =>
  (code >= 0x300 && code <= 0x36f) ||
  (code >= 0x1ab0 && code <= 0x1aff) ||
  (code >= 0x1dc0 && code <= 0x1dff) ||
  (code >= 0x20d0 && code <= 0x20ff) ||
  (code >= 0xfe00 && code <= 0xfe0f) ||
  (code >= 0xfe20 && code <= 0xfe2f) ||
  code === 0x3099 ||
  code === 0x309a ||
  (code >= 0x1f3fb && code <= 0x1f3ff) ||
  (code >= 0xe0100 && code <= 0xe01ef)

/**
 * The text as the pieces a terminal draws: a character with the marks that
 * join it, and how many cells it takes. A one-cell character asked to look like
 * an emoji (U+FE0F after it, as in ❤️) takes two.
 */
function piecesOf(text: string): { text: string; cells: number }[] {
  const out: { text: string; cells: number }[] = []
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0
    const last = out.at(-1)
    if (last && isJoining(code)) {
      last.text += ch
      if (code === 0xfe0f && last.cells === 1) last.cells = 2
      continue
    }
    out.push({ text: ch, cells: isJoining(code) ? 0 : isWide(code) ? 2 : 1 })
  }
  return out
}

// Most of what the tab measures is plain ASCII, one cell a character.
const ASCII = /^[\x20-\x7e]*$/

/** How many cells a text takes on a terminal: the sum of `piecesOf`, counted without making them. */
export function widthOf(text: string): number {
  if (ASCII.test(text)) return text.length
  let n = 0
  let last = 0
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0
    if (isJoining(code)) {
      if (code === 0xfe0f && last === 1) {
        n += 1
        last = 2
      }
      continue
    }
    last = isWide(code) ? 2 : 1
    n += last
  }
  return n
}

/** The text cut to at most `count` characters, an ellipsis last where it was cut, never through a character. */
export function cutChars(text: string, count: number): string {
  const chars = [...text]
  return chars.length > count ? `${chars.slice(0, Math.max(0, count - 1)).join('').trimEnd()}…` : text
}

/** The text cut to `width` cells, an ellipsis where it was cut; `isForced` cuts it even where it fits, for more that follows. */
export function cutTo(text: string, width: number, isForced = false): string {
  if (!isForced && widthOf(text) <= width) return text
  if (width <= 0) return ''
  let out = ''
  let n = 0
  for (const piece of piecesOf(text)) {
    if (n + piece.cells > width - 1) break
    out += piece.text
    n += piece.cells
  }
  return `${out.trimEnd()}…`
}

/**
 * A name cut to `width` cells: one that ends in the number telling it from
 * another of its name (`Explore #2`) keeps the number and gives up words
 * before it (`Expl… #2`), where that leaves room for a letter.
 */
export function cutName(name: string, width: number): string {
  if (widthOf(name) <= width) return name
  const number = / #\d+$/.exec(name)
  if (!number || width < widthOf(number[0]) + 2) return cutTo(name, width)
  return `${cutTo(name.slice(0, number.index), width - widthOf(number[0]), true)}${number[0]}`
}

// The first `width` cells of a text and the rest, the first never empty.
function splitCells(text: string, width: number): [string, string] {
  const pieces = piecesOf(text)
  let n = 0
  let at = 0
  while (at < pieces.length && (at === 0 || n + (pieces[at]?.cells ?? 0) <= width)) n += pieces[at++]?.cells ?? 0
  return [pieces.slice(0, at).map(p => p.text).join(''), pieces.slice(at).map(p => p.text).join('')]
}

/**
 * Words laid in rows `width` wide, at most `rows` of them, the last ending in
 * an ellipsis when more is left. A word wider than a row, as text with no
 * spaces is (Japanese, Chinese, a long path), is broken where the row ends and
 * carried on to the next.
 */
export function wrapWords(lines: readonly string[], width: number, rows: number): string[] {
  const out: string[] = []
  let hasMore = false
  const isFull = (row: string) => out.push(row) >= rows
  outer: for (let at = 0; at < lines.length; at++) {
    let row = ''
    for (let word of (lines[at] ?? '').split(' ')) {
      const next = row ? `${row} ${word}` : word
      if (widthOf(next) <= width) {
        row = next
        continue
      }
      if (row && isFull(row)) {
        hasMore = true
        break outer
      }
      while (widthOf(word) > width) {
        const [head, rest] = splitCells(word, width)
        if (isFull(head)) {
          hasMore = true
          break outer
        }
        word = rest
      }
      row = word
    }
    if (row && isFull(row)) {
      hasMore = at < lines.length - 1
      break
    }
  }
  const last = out.at(-1)
  if (hasMore && last !== undefined) out[out.length - 1] = widthOf(last) < width ? `${last}…` : cutTo(last, width, true)
  return out
}
