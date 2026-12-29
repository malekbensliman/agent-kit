// Which test runner a Bash command ran, and whether its exit status is the
// tests' own. Pure. A runner is known by where it stands, as the command a
// line runs, never by its name showing up somewhere (`grep pytest`,
// `pip install pytest`); and an exit status belongs to the tests only when the
// runner is what set it (`pytest | tail` reports tail's, `pytest || true`
// reports true's).
import { shellTokens } from './mask'
import type { Token } from './mask'

/**
 * `always`: the line's status is the runner's. `when-passed`: a status of 0
 * is the runner's, and any other may be a command's before it (`cd x && pytest`).
 * `never`: something after the runner, or around it, set the status.
 */
export type Ownership = 'always' | 'when-passed' | 'never'

export type TestRun = { runner: string; owns: Ownership }

type Word = Extract<Token, { kind: 'word' }>

// What runs a command without changing whose status it is.
const SILENT_WRAPPERS = new Set(['time', 'command', 'exec', 'nohup'])

// Options of `uv run` that take a value.
const UV_VALUED = new Set(['--with', '--with-requirements', '--with-editable', '--env-file', '-p', '--python', '--group', '--extra', '--package', '--directory', '--project', '--index', '--index-url', '-w'])

const SCRIPT_NAME = /^test(?:[:_-][A-Za-z0-9:_-]{1,40})?$/

// A package manager's options before its script, those that take a value
// among them: `npm --prefix web test`, `pnpm -C web test`, `pnpm --filter web test`.
const PM_VALUED = new Set(['--prefix', '-C', '--dir', '-w', '--workspace', '--filter', '-F', '--cwd', '--loglevel'])
// The runners a package manager can run by name: `pnpm vitest run`, `yarn jest`.
const RUNNERS = new Set(['vitest', 'jest', 'pytest', 'mocha', 'ava', 'playwright', 'cypress'])
// Asking a runner what it is or what it would run is no run of the tests.
// Nor is listing the tests, or only building them: `cargo test --no-run`.
const ASKS_ONLY = new Set(['--version', '-V', '--help', '-h', '--collect-only', '--co', '--list', '--listTests', '--showConfig', '--fixtures', '--markers', '--no-run', '--dry-run', '--setup-plan', '--setup-only'])
// `docker compose run` and `exec`'s options that take a value.
const COMPOSE_VALUED = new Set(['-e', '--env', '-u', '--user', '-w', '--workdir', '--name', '--entrypoint', '-p', '--publish', '-v', '--volume', '-l', '--label', '--index'])

/** The runner's own words once wrappers and options are read off, or undefined for any other command. */
function runnerOf(all: readonly string[]): string | undefined {
  const at = runnerAt(all)
  if (!at) return undefined
  // `pytest --version`, `vitest --help`, `pytest --collect-only`: no tests ran.
  const own = all.slice(at.next)
  if (own.some(word => ASKS_ONLY.has(word))) return undefined
  // `go test -list .` names the tests and `-c` only builds them; `vitest list` names them too.
  if (/(?:^| )go test$/.test(at.runner) && own.some(word => word === '-list' || word.startsWith('-list=') || word === '-c')) return undefined
  if (/(?:^| )vitest$/.test(at.runner) && own[0] === 'list') return undefined
  return at.runner
}

/** The runner, and where its own arguments start. */
function runnerAt(words: readonly string[]): { runner: string; next: number } | undefined {
  let i = 0
  const prefix: string[] = []
  // Assignments before the command: `CI=1 pytest`.
  while (i < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i]!)) i += 1
  for (let guard = 0; guard < 8 && i < words.length; guard++) {
    const w = words[i]!
    if (SILENT_WRAPPERS.has(w)) i += 1
    else if (w === 'env') {
      i += 1
      while (i < words.length && (words[i]!.startsWith('-') || /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i]!))) {
        i += words[i] === '-u' || words[i] === '--unset' || words[i] === '-C' ? 2 : 1
      }
    } else if (w === 'nice') {
      i += 1
      if (words[i] === '-n') i += 2
      else if (/^-\d+$/.test(words[i] ?? '')) i += 1
    } else if (w === 'timeout') {
      i += 1
      while (i < words.length && words[i]!.startsWith('-')) i += words[i] === '-s' || words[i] === '-k' ? 2 : 1
      i += 1 // the duration
    } else if (w === 'uv' && words[i + 1] === 'run') {
      i += 2
      while (i < words.length && words[i]!.startsWith('-')) {
        if (words[i] === '--') {
          i += 1
          break
        }
        i += UV_VALUED.has(words[i]!) ? 2 : 1
      }
      prefix.push('uv run')
    } else if (w === 'uvx' || w === 'npx' || w === 'bunx' || w === 'pnpx') {
      i += 1
      while (i < words.length && words[i]!.startsWith('-')) i += 1
      prefix.push(w)
    } else if ((w === 'pnpm' || w === 'yarn') && (words[i + 1] === 'exec' || words[i + 1] === 'dlx')) {
      prefix.push(`${w} ${words[i + 1]}`)
      i += 2
    } else if ((w === 'poetry' || w === 'pipenv' || w === 'hatch' || w === 'pdm') && words[i + 1] === 'run') {
      prefix.push(`${w} run`)
      i += 2
    } else if (w === 'mise' && (words[i + 1] === 'exec' || words[i + 1] === 'x')) {
      const dash = words.indexOf('--', i + 2)
      if (dash < 0) return undefined
      i = dash + 1
    } else if ((w === 'docker' || w === 'podman') && words[i + 1] === 'compose' && (words[i + 2] === 'run' || words[i + 2] === 'exec')) {
      // `docker compose run api pytest`: the service, then its command.
      prefix.push(`${w} compose ${words[i + 2]}`)
      i = skipOptions(words, i + 3, COMPOSE_VALUED) + 1
    } else if (w === 'docker-compose' && (words[i + 1] === 'run' || words[i + 1] === 'exec')) {
      prefix.push(`docker-compose ${words[i + 1]}`)
      i = skipOptions(words, i + 2, COMPOSE_VALUED) + 1
    } else break
  }
  const named = (runner: string, next: number) => ({ runner: [...prefix, runner].join(' '), next })
  const [a = ''] = [words[i]]
  // A package manager's options before its script: `npm --prefix web test`.
  const pm = a === 'npm' || a === 'pnpm' || a === 'yarn' || a === 'bun'
  let j = pm ? skipOptions(words, i + 1, PM_VALUED) : i + 1
  // `yarn workspace web test`: the workspace, then the script.
  if (a === 'yarn' && words[j] === 'workspace') j = skipOptions(words, j + 2, PM_VALUED)
  const [b = '', c = ''] = [words[j], words[j + 1]]
  if (a === 'pytest' || a === 'py.test') return named('pytest', i + 1)
  if (/^python[0-9.]*$/.test(a) && b === '-m' && c === 'pytest') return named(`${a} -m pytest`, j + 2)
  if (a === 'vitest' || a === 'jest') return named(a, i + 1)
  if (a === 'bun' && b === 'test') return named('bun test', j + 1)
  if ((a === 'npm' || a === 'pnpm' || a === 'yarn') && (b === 'test' || b === 't')) return named(`${a} test`, j + 1)
  if (pm && (b === 'run' || b === 'run-script') && SCRIPT_NAME.test(c)) return named(`${a} run ${c}`, j + 2)
  if (a === 'yarn' && SCRIPT_NAME.test(b) && b !== 'test') return named(`yarn ${b}`, j + 1)
  // `pnpm vitest run`, `yarn jest`: a runner by its name.
  if ((a === 'pnpm' || a === 'yarn') && RUNNERS.has(b)) return named(`${a} ${b}`, j + 1)
  if (a === 'make' && words.slice(i + 1).some(word => word === 'test')) return named('make test', i + 1)
  if (a === 'mise' && (b === 'run' || b === 'r') && SCRIPT_NAME.test(c)) return named(`mise run ${c}`, j + 2)
  if (a === 'go' && b === 'test') return named('go test', j + 1)
  if (a === 'cargo' && (b === 'test' || (b === 'nextest' && c === 'run'))) return named(b === 'test' ? 'cargo test' : 'cargo nextest run', j + (b === 'test' ? 1 : 2))
  if (a === 'claude' && b === 'plugin' && c === 'test') return named('claude plugin test', j + 2)
  if (a === 'deno' && b === 'test') return named('deno test', j + 1)
  return undefined
}

/** The word after a run of options, those in `valued` taking the next word too. */
function skipOptions(words: readonly string[], from: number, valued: ReadonlySet<string>): number {
  let i = from
  while (i < words.length && words[i]!.startsWith('-') && words[i] !== '--') i += valued.has(words[i]!) ? 2 : 1
  return words[i] === '--' ? i + 1 : i
}

// The control operators that end one simple command and what each says
// about the status of the line.
const LIST = new Set(['&&', '||', ';', '\n', '&', ';;'])
const PIPE = new Set(['|', '|&'])

/** The last test runner the command runs, and how far its status is the runner's own; undefined when it runs none. */
export function testRunOf(command: string): TestRun | undefined {
  const tokens = shellTokens(command)
  type Simple = { words: string[]; before: string; after: string }
  const simple: Simple[] = []
  let words: string[] = []
  let before = ''
  let isGrouped = false
  for (let t = 0; t < tokens.length; t++) {
    const token = tokens[t]!
    if (token.kind === 'word') {
      words.push((token as Word).text)
      continue
    }
    if (token.op === '(' || token.op === ')') {
      isGrouped = true
      continue
    }
    if (!LIST.has(token.op) && !PIPE.has(token.op)) {
      // A redirection takes the word after it: `pytest > out.txt`.
      if (tokens[t + 1]?.kind === 'word') t += 1
      continue
    }
    if (words.length) simple.push({ words, before, after: token.op })
    else if (simple.length) simple.at(-1)!.after = token.op
    words = []
    before = token.op
  }
  if (words.length) simple.push({ words, before, after: '' })
  // A trailing `;` or newline ends the line and sets nothing.
  const last = simple.at(-1)
  if (last && (last.after === ';' || last.after === '\n')) last.after = ''

  for (let s = simple.length - 1; s >= 0; s--) {
    const at = simple[s]!
    const negated = at.words[0] === '!'
    const runner = runnerOf(negated ? at.words.slice(1) : at.words)
    if (!runner) continue
    // Last in the line, nothing after it, nothing around it.
    if (s !== simple.length - 1 || at.after !== '' || isGrouped || negated) return { runner, owns: 'never' }
    // At the end of a pipeline it sets the pipeline's status; what came
    // before the pipeline says whether that is the line's.
    let first = s
    while (first > 0 && PIPE.has(simple[first]!.before)) first -= 1
    const opener = simple[first]!.before
    return { runner, owns: opener === '||' ? 'never' : opener === '&&' ? 'when-passed' : 'always' }
  }
  return undefined
}

/** The status the note gives a run that exited with `code` (undefined: it gave none). */
export function testStatus(run: TestRun, code: number | undefined, isDenied: boolean): { status: string; isFailed: boolean } {
  if (isDenied) return { status: 'not run: the call was denied', isFailed: false }
  if (code === undefined) return { status: 'no exit status: the command was stopped, or failed to start', isFailed: true }
  const isFailed = code !== 0
  if (run.owns === 'never') return { status: 'exit status not known: another command in the line set it', isFailed: false }
  if (run.owns === 'when-passed' && isFailed) return { status: `exit ${code}, from the tests or a command before them`, isFailed }
  return { status: isFailed ? `exit ${code}, failed` : 'exit 0, passed', isFailed }
}
