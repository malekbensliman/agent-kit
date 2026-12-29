// What every area asks of the engine: commands, files, the session's folders.
//
// These are `function` declarations on purpose. The engine reads a mod's source
// to list what it does, and follows `$` across an import only into a
// declaration: an arrow constant that takes `$` refuses the whole mod.
import type { EngineInterface } from 'claude-code'

import { mask, plain } from '../model'
import { coverTokens, seen } from './secrets'

/** What a command answered, or why it didn't: an area shows `why`, never a blank. */
export type Answer = { isOk: true; stdout: string } | { isOk: false; why: string }

// The line that says why. Tools warn before they fail (`warning: …`, then `fatal: …`), so a line that
// names an error goes first, whoever wrote it and in whatever language: `ERROR: …`, `error: …`,
// `Syntax Error: …`, `psql: error: …`, `Fehler: …`, `npm ERR! …`, `src/a.ts(3,5): error TS2322: …`, `src/a.ts:3:5 - error TS2322: …`,
// `ValueError: …`.
// A line of code is none: Node shows the one that threw (`throw error`) above what was thrown.
const ERROR =
  /^(?!(?:throw|raise)\b)(?:(?:[\w/.-]+:? ){0,2}(?:(?:error|fatal|fatale|erreur|errore|erro|fehler|schwerwiegend)(?![a-z])|ERR!|エラー|致命的)|\S{0,200}[\d)](?::| -) (?:fatal )?error(?![a-z])|[\w.]*(?:Error|Exception)(?![a-z]))/i
// What a tool says before or beside the reason: a warning, a notice, a hint, and Node's and
// Python's own (`(node:42) [DEP0040] DeprecationWarning: …`, `a.py:3: UserWarning: …`).
const WARNING =
  /^(?:[\w/]+ ){0,2}(?:warn(?:ing)?|warnung|avertissement|advertencia|aviso|avviso|notice|hint|deprecat(?:ed|ion))(?![a-z])|^\((?:node|bun|deno):\d+\)|^\(Use `|^\S{1,200}:\d+: \w*Warning:|^\w*Warning:|^\[(?:warn(?:ing)?|notice|deprecat\w*)\]/i
// Python lists where it was before it says what went wrong. A group of exceptions is drawn as a
// tree, with `+` and `|` before each of its lines.
const TRACE = /^(?:Exception Group )?Traceback \(most recent call last\)/
const GUTTER = /^\s*[+|] /
// Below a line of source, where in it: Node's `^`, a compiler's `~~~`.
const POINTER = /^[\^~]+$/
// 120 characters are shown. A tool can write megabytes on one line, and nothing reads all of that.
const MOST_READ = 2000

/**
 * The line of a command's output that says why it failed, or '' when none does.
 * `named` takes only a line that names an error: on stdout the first line is as
 * likely a heading or a table. `said` takes any line but a warning, and `any` a
 * warning too, where there is nothing else.
 */
function reasonLine(text: string, want: 'named' | 'said' | 'any' = 'any'): string {
  let first = ''
  let other = ''
  let named = ''
  // Lines set in below a warning or below Python's heading belong to it.
  let isUnder = false
  // The first line that is not set in below Python's heading is the exception, whatever its name.
  let isTraced = false
  // Inside Python's tree of a group, where the first exception named is the group itself.
  let isGroup = false
  // What a runtime printed right below the line that threw and its pointer: the value that was
  // thrown, whatever it is (`HttpProblem: 403`, a bare string, an object over several lines). It
  // says more than any other line, and less than one that names an error.
  let thrown = ''
  let isFramed = false
  const rows = seen(text).split('\n')
  const read = (raw: string) => {
    // A progress bar writes over itself, and what stays is what came last.
    const row = raw.includes('\r') ? (raw.split('\r').filter(part => part.trim()).at(-1) ?? '') : raw
    return [row, row.slice(0, MOST_READ + 200).trim().slice(0, MOST_READ)] as const
  }
  const lineAt = (n: number) => (n < rows.length ? read(rows[n]!)[1] : '')
  for (let n = 0; n < rows.length; n++) {
    let [row, line] = read(rows[n]!)
    if (!line) continue
    first ||= line
    if (isGroup) {
      const gutter = GUTTER.exec(row)?.[0]
      // Below the group's own line stand the exceptions in it, each with a heading of its own.
      if (named && (gutter !== undefined || /^\s/.test(row))) continue
      isGroup = gutter !== undefined
      if (gutter !== undefined) [row, line] = [row.slice(gutter.length), row.slice(gutter.length).trim().slice(0, MOST_READ)]
    }
    if (isUnder && /^\s/.test(row)) continue
    isUnder = false
    if (isTraced) {
      // One exception raised while another was handled: the last is why the tool stopped.
      named = line
      isTraced = false
    } else if (TRACE.test(line)) isUnder = isTraced = true
    else if (TRACE.test(line.replace(GUTTER, ''))) isUnder = isTraced = isGroup = true
    // A line of source, shown with a pointer below it, says nothing by itself, whatever its words.
    else if (POINTER.test(line)) isFramed = isUnder = true
    else if (POINTER.test(lineAt(n + 1))) continue
    // A warning first: `warning: error reading the old config` is one.
    else if (WARNING.test(line)) isUnder = true
    else if (ERROR.test(line)) return named || line
    else if (isFramed) {
      // An object is printed with a line for each of its parts, down to the brace that closes it.
      const parts = [line]
      for (let m = n + 1; /^[{[]$/.test(line) && m < rows.length && m < n + 40; m++) {
        const [part, words] = read(rows[m]!)
        parts.push(words)
        if (!/^\s/.test(part)) break
      }
      thrown ||= parts.join(' ')
      isFramed = false
      isUnder = true
    } else other ||= line
  }
  return named || (want === 'named' ? '' : thrown || other || (want === 'any' ? first : ''))
}

// A value under a name that says what it is, which no shape knows: `db_password=hunter2`,
// `"password": "a b"`, and with the quotes escaped, as JSON inside JSON has them. After a colon a
// bare word is one only if it has a digit: in `invalid token: expected string` nothing is secret.
// After an option with a blank, `--password hunter2`, the same. The name may be two words:
// `secret key: …`, `api key = …`, `secret access key: …`.
// A bare value goes on to the next blank, whatever signs it holds, and ends sooner only where
// another entry begins: `,"limit":` in JSON, `&project=` in an address. The signs that close a quote
// or a bracket after it aren't part of it.
const BARE = String.raw`(?:(?!,\\*["'][\w.@$-]+\\*["'] ?:|&[\w.-]+=)\S)`
const NAME = String.raw`[\w-]*(?:passw(?:or)?d|passphrase|pwd|secret|token|api[-_ ]?key)[\w-]*`
const SURE = String.raw`(?=\\*["']|${BARE}*\d)`
const NAMED = new RegExp(
  String.raw`(?<![\w-])(${NAME}(?: (?:access )?(?:key|token|code))?(?:\\*["'])? {0,3}(?:= {0,3}|: {0,3}${SURE})|-${NAME} {1,3}${SURE})` +
    String.raw`(?:\\+(["'])[^]*?(?:\\+\2|$)|"(?:[^"\\]|\\.)*"?|'(?:[^'\\]|\\.)*'?|${BARE}*[^\s&;,'")}\]])`,
  'gi',
)
// A header that signs a request in: after `Basic` stand a name and a password, in base64 and no more hidden
// than that. A word alone is no value: `authorization: basic auth is off`.
const SIGNED = /(\bauthorization\\*["']? {0,3}[:=] {0,3}\\*["']?(?:basic|bearer|digest|negotiate|token) {1,3})(?=[A-Za-z]{0,40}[^A-Za-z\s"'\\,;]|[A-Za-z]{16})[^\s"'\\,;]+/gi
// Covered here before mask() sees it: a value in quotes is over at the second quote, and once
// mask() has taken its first word, nobody knows that anymore.
const inWords = (line: string) => plain(mask(coverTokens(line).replace(SIGNED, '$1…').replace(NAMED, '$1…')), 120)

/** What an error that was thrown says, in one line fit to be shown; '' when it says nothing. */
export const whyThrown = (error: unknown): string => inWords(reasonLine(error instanceof Error ? error.message : String(error)))

/**
 * What git is asked with, here and wherever an area starts it by itself: a
 * question changes nothing. Its words come in English, since areas tell its
 * answers apart by them. The index is not written back, which would lock out
 * a git command of Claude's. And nothing is fetched: for an object that a
 * partial clone left out, git runs what the repository's own config names,
 * and that config overrules `-c protocol.allow=never`, but no variable.
 */
export const GIT_ENV: Readonly<Record<string, string>> = { LC_ALL: 'C', GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: 'none' }

/** Runs a command and keeps why it failed. `stdout` is as it was written, untrimmed. */
export async function ask($: EngineInterface, cwd: string, argv: readonly string[], timeoutMs = 15_000): Promise<Answer> {
  try {
    const r = await $.process.run(argv, { cwd, timeoutMs, ...(argv[0] === 'git' ? { env: { ...GIT_ENV } } : {}) })
    // The engine keeps the first 4 MB. A list cut there would look like a whole one.
    if (r.exitCode === 0 && r.isStdoutTruncated) return { isOk: false, why: `${argv[0]} answered more than can be read here (4 MB)` }
    if (r.exitCode === 0) return { isOk: true, stdout: r.stdout }
    // Some tools say why on stdout: firebase, tsc. Stderr is then empty, or holds only what the
    // runtime warns of, and a warning is the reason only where nothing else is.
    const why = inWords(reasonLine(r.stderr, 'said')) || inWords(reasonLine(r.stdout, 'named')) || inWords(reasonLine(r.stderr))
    return { isOk: false, why: why || `${argv[0]} exited with ${r.exitCode}` }
  } catch (error) {
    // It never started (not installed, say), or was still running at its limit.
    return { isOk: false, why: whyThrown(error) || `${argv[0]} gave no answer` }
  }
}

export type JsonAnswer = { isOk: true; value: unknown } | { isOk: false; why: string }

/** `ask` for a command that prints JSON. The value is unchecked: test its shape before using it. */
export async function askJson($: EngineInterface, cwd: string, argv: readonly string[], timeoutMs = 15_000): Promise<JsonAnswer> {
  const answer = await ask($, cwd, argv, timeoutMs)
  if (!answer.isOk) return answer
  const value = parseJson(answer.stdout)
  return value === undefined ? { isOk: false, why: `${argv[0]} answered something that isn't JSON` } : { isOk: true, value }
}

/** Trimmed stdout, or '' on any failure: only where failing and being absent mean the same. */
export async function run($: EngineInterface, cwd: string, argv: readonly string[]): Promise<string> {
  const answer = await ask($, cwd, argv)
  return answer.isOk ? answer.stdout.trim() : ''
}

/** A file's text, or '' when it can't be read. */
export async function readText($: EngineInterface, path: string): Promise<string> {
  return $.fs.read(path).then(String, () => '')
}

/** The value, or undefined for text that isn't JSON. */
export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

/** The repository the folder is in, or '' outside one. */
export async function repoRoot($: EngineInterface, cwd: string): Promise<string> {
  return run($, cwd, ['git', 'rev-parse', '--show-toplevel'])
}

// A folder named by the environment, without a slash at its end, or undefined for a value
// that names none: unset, relative, with `..` in it, with a control character, or too long.
function folder(value: string | undefined): string | undefined {
  if (!value || value.length > 4096 || !value.startsWith('/')) return undefined
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(value) || value.split('/').includes('..')) return undefined
  let end = value.length
  while (end > 0 && value[end - 1] === '/') end -= 1
  return value.slice(0, end)
}

/**
 * `$XDG_STATE_HOME`, or `~/.local/state`. A relative one counts as none, as the
 * XDG rules say. With no home folder either, the answer is '': a path built on
 * a missing one would land in whatever folder Claude is in, which is the
 * repository. So test the answer before putting a store under it.
 */
export async function stateHome($: EngineInterface): Promise<string> {
  // The engine lists the variables a mod reads, so each is asked for by its name, written out.
  // `/` alone is no place for a store, and as a home it is root's.
  const set = folder(await $.env.get('XDG_STATE_HOME').catch(() => undefined))
  if (set) return set
  const home = folder(await $.env.get('HOME').catch(() => undefined))
  return home === undefined ? '' : `${home}/.local/state`
}
