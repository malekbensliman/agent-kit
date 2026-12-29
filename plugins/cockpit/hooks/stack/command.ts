// Command lines and other free text from settings, as the Stack tab may show
// them. No `$` here.
//
// Every round of masking left something out, because a credential can look
// like anything, a word included. So nothing is shown unless it is known to
// be harmless, and `…` stands for the rest: the names of variables set in
// front, the program, its flags that are on its own list, one word after it
// (the script, module or package, or a verb the same for everyone) when all
// before that word is understood, and the host of an address. Lists only
// make a line more readable; a flag or a word they don't hold is never shown.
// Each argument is read by itself, never the joined line, and the length is
// limited before anything else is done with it, runs of spaces counted as
// one. Whatever is left unread is said with `…`.

import { plain } from '../model'
import { coverTokens } from '../shared/secrets'

// How much of a command is read at all: the rest is never looked at.
const LINE_MAX = 2_000
const ARGS_MAX = 60
const ARG_MAX = 400

// A setting whose name says it holds a secret is said to be set, never shown.
const SECRET_NAME = /(token|secret|passw(or)?d|api[-_]?key|apikey|credential|cookie|private[-_]?key|session[-_]?key|authorization|auth[-_]?(token|key|header)|^auth$)/i

export const isSecretName = (name: string) => SECRET_NAME.test(name.replace(/^-+|=$/g, ''))

/**
 * A URL's host as every client reads it (`new URL`), with no login, path or
 * query; '' when it can't be read. The whole address is parsed or none of it:
 * a piece of one can read as another host.
 */
export function hostOf(url: string): string {
  const text = typeof url === 'string' ? url.trim() : ''
  if (!text || text.length > LINE_MAX) return ''
  try {
    return hostText(new URL(text).hostname)
  } catch {
    return ''
  }
}

/**
 * A host with each label that looks random as `…`: a tunnel's or a function
 * URL's name can be the key to it (`….lambda-url.us-east-1.on.aws`).
 */
function hostText(host: string): string {
  if (/^\[[0-9a-f:.]{2,45}\]$/i.test(host)) return host
  const labels = host.split('.').map(l => (/^\d+$/.test(l) || isPlainWord(l) ? l : '…'))
  return plain(labels.filter((l, i) => l !== '…' || labels[i - 1] !== '…').join('.'), 80)
}

/**
 * The first `max` characters of a text, each run of white space read as one
 * space so that spaces can't use up what is read, and whether anything was
 * left unread. One pass, and it stops at `max`.
 */
export function headOf(text: string, max = LINE_MAX): { text: string; isCut: boolean } {
  let out = ''
  let isSpace = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!
    if (/\s/.test(c)) {
      isSpace = true
      continue
    }
    const gap = isSpace && out ? ' ' : ''
    if (out.length + gap.length + 1 > max) return { text: out, isCut: true }
    out += gap + c
    isSpace = false
  }
  return { text: out, isCut: false }
}

// ── what is known to be harmless ─────────────────────────────────────────────

/**
 * Whether a piece of a word looks random, as keys do: credential-shaped, long,
 * or letters and digits (or upper and lower case) mixed back and forth.
 */
export function isRandom(piece: string): boolean {
  if (!piece) return false
  if (piece.length >= 40 || coverTokens(piece) !== piece) return true
  let digitTurns = 0
  let caseTurns = 0
  for (let i = 1; i < piece.length; i++) {
    const a = piece[i - 1]!
    const b = piece[i]!
    if (/\d/.test(a) !== /\d/.test(b) && /[A-Za-z\d]/.test(a) && /[A-Za-z\d]/.test(b)) digitTurns += 1
    if (/[a-z]/.test(a) && /[A-Z]/.test(b)) caseTurns += 1
    if (/[A-Z]/.test(a) && /[a-z]/.test(b)) caseTurns += 1
  }
  return digitTurns >= 4 || caseTurns >= 6 || (piece.length >= 24 && /\d/.test(piece) && /[A-Za-z]/.test(piece))
}

// A word is harmless when it has no credential's shape and none of its pieces looks random.
const isPlainWord = (word: string) => word.length <= ARG_MAX && coverTokens(word) === word && word.split(/[-_./@:+]/).every(p => !isRandom(p))

// The program, or the script a runner runs: a bare name, a path, or a file.
const NAME = /^[A-Za-z0-9][\w.+-]{0,63}$/
const PATH = /^(?:~|\.{1,2})?\/[\w.@+\/-]{1,200}$|^[\w.@+-]{1,64}(?:\/[\w.@+-]{1,64}){1,8}$/
const FILE = /^[\w.@+-]{1,64}\.(?:js|mjs|cjs|ts|mts|tsx|jsx|py|sh|bash|zsh|rb|pl|php|jar|exe|ps1)$/
// A package as npm and PyPI name them: lower case, a scope, a version.
const PACKAGE = /^(?:@[a-z0-9][a-z0-9._-]{0,63}\/)?[a-z0-9][a-z0-9._-]{0,63}(?:@[\w.^~<>=*+-]{1,30})?$/
const VAR = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/

const isProgram = (w: string) => (NAME.test(w) || PATH.test(w)) && isPlainWord(w)
const isScript = (w: string) => (PATH.test(w) || FILE.test(w) || PACKAGE.test(w)) && isPlainWord(w)

// Programs whose one word after them is the script or package they run, by
// family: `python3.12` is `python`, `podman` is `docker`.
const RUNNERS = new Set(['node', 'deno', 'bun', 'bunx', 'npx', 'pnpx', 'pnpm', 'npm', 'yarn', 'uv', 'uvx', 'pipx', 'python', 'ruby', 'perl', 'php', 'bash', 'fish', 'pwsh', 'docker', 'java', 'go', 'tsx', 'ts-node', 'mise'])

function familyOf(program: string): string {
  const name = program.split('/').at(-1) ?? ''
  if (/^python\d*(\.\d+)*$/.test(name)) return 'python'
  const same: Record<string, string> = { nodejs: 'node', podman: 'docker', sh: 'bash', zsh: 'bash', dash: 'bash', ksh: 'bash', powershell: 'pwsh' }
  return same[name] ?? name
}

// The flags each program is known by, whole and in their exact case. Only
// these are drawn as themselves, and only past these is a line understood: a
// flag on no list is `-…` or `--…`, and after it no word is taken for the
// script. So a list only ever makes a line more readable; a gap in one can't
// show a secret. A flag whose value may be left out is on no list.
type FlagKind = 'alone' | 'value' | 'script' | 'code' | 'stdin'

// Stands alone: the word after it is not its value.
const ALONE: Record<string, readonly string[]> = {
  npx: ['-y', '-q', '--yes', '--quiet', '--no-install', '--ignore-existing', '--prefer-offline', '--prefer-online'],
  npm: ['-y', '-s', '-q', '-g', '--yes', '--silent', '--quiet', '--global', '--if-present', '--ws', '--workspaces', '--include-workspace-root', '--offline', '--prefer-offline', '--prefer-online'],
  pnpm: ['-r', '-s', '-w', '--recursive', '--silent', '--workspace-root', '--frozen-lockfile', '--offline', '--prefer-offline'],
  yarn: ['-s', '--silent', '--frozen-lockfile', '--immutable', '--offline'],
  bun: ['-i', '-b', '--bun', '--watch', '--hot', '--smol', '--silent', '--no-install', '--prefer-offline'],
  uv: ['-q', '-v', '--quiet', '--verbose', '--frozen', '--locked', '--no-sync', '--isolated', '--no-project', '--script', '--offline', '--no-cache', '--active', '--all-extras', '--no-dev', '--native-tls'],
  uvx: ['-q', '-v', '--quiet', '--verbose', '--isolated', '--offline', '--no-cache', '--native-tls'],
  pipx: ['-q', '-v', '--quiet', '--verbose', '--no-cache'],
  python: ['-u', '-B', '-O', '-OO', '-E', '-s', '-S', '-I', '-q', '-v', '-b', '-d', '-i', '-P', '-R'],
  node: ['-i', '--inspect', '--inspect-brk', '--enable-source-maps', '--trace-warnings', '--trace-uncaught', '--watch', '--expose-gc', '--preserve-symlinks', '--test', '--experimental-strip-types', '--experimental-vm-modules', '--no-warnings', '--no-deprecation'],
  deno: ['-A', '-q', '--quiet', '--allow-all', '--allow-net', '--allow-read', '--allow-write', '--allow-env', '--allow-run', '--allow-sys', '--allow-ffi', '--unstable', '--no-check', '--no-prompt', '--cached-only'],
  docker: ['-i', '-t', '-it', '-ti', '-d', '-q', '-P', '--rm', '--init', '--interactive', '--tty', '--detach', '--privileged', '--read-only', '--publish-all'],
  bash: ['-i', '-l', '-e', '-x', '-u', '-v', '-n', '--login', '--norc', '--noprofile', '--posix'],
  fish: ['-i', '-l', '-n', '-N', '--login', '--interactive', '--no-config', '--private'],
  pwsh: ['-NoProfile', '-NonInteractive', '-NoLogo', '-noprofile', '-noninteractive', '-nologo', '-nop', '-noni'],
  ruby: ['-w', '-W', '-v', '-d'],
  perl: ['-w', '-W', '-T'],
  php: ['-n', '-q'],
  go: ['-v', '-x', '-a', '-n', '-race', '-trimpath'],
  tsx: ['--watch'],
  'ts-node': ['-T', '--transpile-only', '--esm', '--swc'],
  mise: ['-y', '-q', '-v', '--yes', '--quiet', '--verbose', '--raw'],
  env: ['-i', '-0', '-v', '--ignore-environment', '--null', '--debug'],
  curl: ['-s', '-S', '-L', '-f', '-k', '-i', '-v', '-sS', '-sL', '-sSL', '-fsS', '-fsSL', '--silent', '--show-error', '--location', '--fail', '--insecure', '--include', '--verbose', '--compressed'],
}

// Always takes a value, a word of its own, that is neither code nor the script.
const VALUE: Record<string, readonly string[]> = {
  npx: ['-p', '--package', '--registry', '--cache', '--userconfig'],
  npm: ['-w', '--workspace', '--prefix', '--registry', '--cache', '--userconfig'],
  pnpm: ['-C', '-F', '--dir', '--filter', '--registry'],
  yarn: ['--cwd', '--registry'],
  bun: ['-r', '--cwd', '--preload', '--tsconfig-override'],
  uv: ['-p', '--with', '--from', '--python', '--directory', '--project', '--env-file', '--extra', '--group', '--index', '--index-url', '--with-requirements'],
  uvx: ['-p', '--with', '--from', '--python', '--index', '--index-url', '--with-requirements'],
  pipx: ['--spec', '--python', '--index-url'],
  python: ['-W', '-X'],
  node: ['-r', '-C', '--require', '--import', '--loader', '--experimental-loader', '--env-file', '--title', '--conditions', '--inspect-port'],
  deno: ['-c', '--config', '--import-map', '--location', '--cert'],
  docker: ['-e', '-v', '-p', '-w', '-u', '-l', '-m', '-h', '--env', '--env-file', '--volume', '--publish', '--name', '--network', '--net', '--workdir', '--user', '--entrypoint', '--mount', '--platform', '--label', '--memory', '--cpus', '--add-host', '--hostname', '--pull', '--restart', '--cap-add', '--cap-drop', '--device', '--gpus', '--ulimit', '--tmpfs'],
  bash: ['-o', '-O', '--rcfile', '--init-file'],
  go: ['-o', '-C', '-tags', '-mod', '-ldflags', '-gcflags'],
  tsx: ['-r', '--require', '--import', '--tsconfig'],
  'ts-node': ['-P', '-C', '-O', '-r', '--project', '--compiler', '--compiler-options', '--require'],
  mise: ['-C', '-E', '-j', '--cd', '--env', '--jobs'],
  env: ['-C', '-P', '--chdir'],
  perl: ['-I'],
  ruby: ['-I', '-r'],
  php: ['-c', '-d'],
  pwsh: ['-ExecutionPolicy', '-executionpolicy', '-ep', '-ex', '-WorkingDirectory', '-workingdirectory', '-wd', '-InputFormat', '-OutputFormat', '-WindowStyle', '-w'],
  curl: ['-H', '-d', '-X', '-o', '-u', '-A', '-m', '-T', '-F', '-b', '-e', '--header', '--data', '--data-raw', '--data-binary', '--request', '--output', '--user', '--user-agent', '--max-time', '--upload-file', '--form', '--cookie', '--referer'],
}

// Its value names the script: `python -m server`, `java -jar x.jar`.
const SCRIPT: Record<string, readonly string[]> = { python: ['-m'], java: ['-jar'], pwsh: ['-File', '-file', '-f'], php: ['-f'] }

// Its value is the script itself, as code (`bash -c '…'`, `node -e '…'`,
// `env -S '…'`); or the script comes from the standard input (`bash -s`).
// Either way it has no name, and every word after it is its argument.
const CODE: Record<string, readonly string[]> = {
  bash: ['-c'],
  fish: ['-c', '--command'],
  python: ['-c'],
  node: ['-e', '-p', '--eval', '--print'],
  bun: ['-e', '-p', '--eval', '--print'],
  tsx: ['-e', '-p', '--eval', '--print'],
  'ts-node': ['-e', '-p', '--eval', '--print'],
  perl: ['-e', '-E'],
  ruby: ['-e'],
  php: ['-r'],
  pwsh: ['-Command', '-command', '-c', '-CommandWithArgs', '-commandwithargs', '-cwa', '-EncodedCommand', '-encodedcommand', '-e', '-ec'],
  npx: ['-c', '--call'],
  npm: ['-c', '--call'],
  pnpm: ['-c', '--shell-mode'],
  env: ['-S', '--split-string'],
}
const STDIN: Record<string, readonly string[]> = { bash: ['-s'] }

// `bunx` and `pnpx` read the flags of `bun` and `pnpm`, and have no verb:
// the first word after them is always the package.
const FLAGS_OF: Record<string, string> = { bunx: 'bun', pnpx: 'pnpm' }

/** What a flag is for its program, from the lists alone; undefined when it is on none. */
function flagKind(program: string, flag: string): FlagKind | undefined {
  const family = FLAGS_OF[program] ?? program
  if (CODE[family]?.includes(flag)) return 'code'
  if (STDIN[family]?.includes(flag)) return 'stdin'
  if (SCRIPT[family]?.includes(flag)) return 'script'
  if (VALUE[family]?.includes(flag)) return 'value'
  if (ALONE[family]?.includes(flag)) return 'alone'
  return undefined
}

// A runner's own word that always comes before the name of what it runs
// (`uv run`, `npm exec`, `docker run`). `npm start` and `npm test` name the
// script themselves, so they are the one word and on no list here.
const RUNNER_VERBS: Record<string, readonly string[]> = {
  npm: ['run', 'exec', 'x'],
  pnpm: ['run', 'exec', 'dlx'],
  yarn: ['run', 'exec', 'dlx'],
  bun: ['run', 'x'],
  uv: ['run', 'tool'],
  deno: ['run', 'task', 'serve'],
  docker: ['run', 'exec'],
  mise: ['run', 'exec', 'x'],
  pipx: ['run'],
  go: ['run'],
}

// A runner's word after which comes code: `deno eval '…'`.
const CODE_VERBS: Record<string, readonly string[]> = { deno: ['eval'] }

// The one word of another program that may show: a verb that is the same for
// everyone, so no secret (`git push`, `gh api`).
const VERBS = new Set([
  'run', 'exec', 'start', 'stop', 'test', 'build', 'serve', 'dev', 'install', 'add', 'remove', 'ci', 'mcp', 'server',
  'stdio', 'sse', 'http', 'api', 'push', 'pull', 'fetch', 'status', 'log', 'diff', 'deploy', 'apply', 'get', 'list',
  'describe', 'logs', 'watch', 'check', 'lint', 'format', 'fmt', 'init', 'up', 'down', 'login', 'notify', 'sso',
])

// A glob or a dot with no letter or digit in it (`*`, `**/*`, `.`), or one
// digit: no secret has that shape.
const GLOB = /^[*.\/~]{1,8}$/
const isHarmless = (w: string) => GLOB.test(w) || /^\d$/.test(w)

// Separators between commands of one line, shown as they are.
const SEPARATORS = new Set(['|', '||', '&&', ';', '&'])

// A shell's operators of more than one character, the longest first. Each
// stands by itself however closely the line glues them.
const OPERATORS = ['<<<', '&>>', ';;&', '<<', '>>', '&&', '||', ';;', ';&', '|&', '<&', '>&', '<>', '>|', '&>', '<(', '>(']

// An address by its host alone: a login before it and what follows it can
// carry a key, so each is `…` where it was.
function addressText(word: string): string | undefined {
  if (!/^[a-z][a-z0-9+.-]{0,20}:\/\//i.test(word)) return undefined
  try {
    const u = new URL(word)
    const scheme = u.protocol.slice(0, -1)
    if (!u.hostname || !isPlainWord(scheme)) return undefined
    const login = u.username || u.password ? '…@' : ''
    const isMore = (u.pathname && u.pathname !== '/') || u.search || u.hash
    return `${scheme}://${login}${hostText(u.hostname)}${u.port ? `:${u.port}` : ''}${isMore ? '/…' : ''}`
  } catch {
    return undefined
  }
}

type Token = {
  text: string
  isSeparator: boolean
  /** An operator (`|`, `<`, `2>&`, `(`): shown as it is, since it holds no letter and one digit at most. */
  isOperator?: boolean
  /** A piece of a word: the end of a line, or an argument, that was cut. */
  isCut?: boolean
}

/**
 * A shell line as the words a shell would split it into, roughly: quotes
 * group, a backslash escapes, `|`, `&&`, `;` stand apart. Read once, left to
 * right, over the first LINE_MAX characters only.
 */
export function splitLine(line: string): Token[] {
  const text = line.slice(0, LINE_MAX)
  const out: Token[] = []
  let word = ''
  let isWord = false
  const end = () => {
    if (isWord) out.push({ text: word, isSeparator: false })
    word = ''
    isWord = false
  }
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!
    if (c === "'") {
      const close = text.indexOf("'", i + 1)
      const to = close < 0 ? text.length : close
      word += text.slice(i + 1, to)
      isWord = true
      i = to
    } else if (c === '"') {
      isWord = true
      let j = i + 1
      for (; j < text.length && text[j] !== '"'; j++) word += text[j] === '\\' && j + 1 < text.length ? text[++j] : text[j]
      i = j
    } else if (c === '\\') {
      word += text[i + 1] ?? ''
      isWord = true
      i += 1
    } else if (c === '`' || (c === '$' && text[i + 1] === '(')) {
      // A command's output, taken whole into the word: `$(…)`, `…`.
      let j = c === '`' ? text.indexOf('`', i + 1) : -1
      if (c === '$') {
        let depth = 0
        for (j = i + 1; j < text.length; j++) {
          if (text[j] === '(') depth += 1
          else if (text[j] === ')' && --depth === 0) break
        }
      }
      const to = j < 0 ? text.length : Math.min(j, text.length - 1)
      word += text.slice(i, to + 1)
      isWord = true
      i = to
    } else if (/\s/.test(c)) {
      end()
    } else if (/[|&;<>()]/.test(c)) {
      // A digit right before a redirect (`2>&1`) is its file descriptor, part
      // of the operator and no word of the command.
      const isFd = /[<>]/.test(c) && /^\d$/.test(word) && text[i - 1] === word && (i < 2 || /[\s|&;<>()]/.test(text[i - 2]!))
      const fd = isFd ? word : ''
      if (isFd) {
        word = ''
        isWord = false
      }
      end()
      // One operator as a shell reads it, the longest that fits, and no more:
      // in `)<<EOF` and `;<<EOF` the heredoc stands apart from what it is glued to.
      const op = OPERATORS.find(o => text.startsWith(o, i)) ?? c
      i += op.length - 1
      out.push({ text: fd + op, isSeparator: SEPARATORS.has(op), isOperator: true })
    } else {
      word += c
      isWord = true
    }
  }
  end()
  return out
}

/**
 * A command as the tab shows it: the line read word by word, then the
 * arguments given apart, each by itself. After the program only one bare
 * word is ever shown: the script, module or package (for a program with
 * verbs, the verb before it). It is shown only when all before it is
 * understood: flags on the program's list, and values of flags known always
 * to take one. Once it has been shown or hidden, every later bare word is
 * `…`. A flag on no list is `-…` or `--…`. Addresses show their host, globs
 * and digits as they are. When anything was left unread (a character, an
 * argument), the line ends with `…`. Cut to `max`.
 */
export function commandText(command: string, args: readonly unknown[] = [], max = 120): string {
  const line = headOf(typeof command === 'string' ? command : '')
  const tokens: Token[] = splitLine(line.text)
  // The last word of a cut line is a piece of one.
  const last = tokens.at(-1)
  if (line.isCut && last) tokens[tokens.length - 1] = { ...last, isCut: true }
  for (const a of args.slice(0, ARGS_MAX)) {
    const text = String(a ?? '')
    tokens.push({ text: text.slice(0, ARG_MAX), isSeparator: false, isCut: text.length > ARG_MAX })
  }
  let isLeftOut = line.isCut || args.length > ARGS_MAX || tokens.some(t => t.isCut)
  const shown: string[] = []
  const hide = () => {
    if (shown.at(-1) !== '…') shown.push('…')
  }
  // In front of the program: variables set (`NAME=…`), and `env` with its flags.
  let isFront = true
  let isEnv = false
  let family = ''
  let isRunner = false
  // The one bare word was shown or hidden; the verb was.
  let hasWord = false
  let hasVerb = false
  // All read since the program was understood.
  let isClear = true
  // After `--`, no word is a flag.
  let isPositional = false
  // What the next word is: a value (of a flag, or of a redirect), the script a
  // flag names (`-m`), or a variable's name (`env -u`).
  let next: 'value' | 'script' | 'name' | undefined
  const flag = (w: string) => {
    const eq = w.indexOf('=')
    const name = eq > 1 ? w.slice(0, eq) : w
    const kind = flagKind(family, name)
    if (!kind) {
      // On no list: not drawn as itself, and nothing after it is understood.
      shown.push(`${name.startsWith('--') ? '--' : '-'}…${eq > 1 ? '=…' : ''}`)
      isClear = false
      next = eq > 1 ? undefined : 'value'
      return
    }
    if (kind === 'code' || kind === 'stdin') hasWord = true
    if (eq > 1) {
      // Its value is in it: `--port=…`. A flag that stands alone has none to give.
      shown.push(`${name}=…`)
      if (kind === 'alone' || kind === 'stdin') isClear = false
      if (kind === 'script') hasWord = true
      next = undefined
      return
    }
    shown.push(w)
    next = kind === 'value' || kind === 'code' ? 'value' : kind === 'script' ? 'script' : undefined
  }
  for (const t of tokens) {
    const w = t.text
    if (t.isSeparator) {
      shown.push(w)
      isFront = true
      isEnv = isRunner = hasWord = hasVerb = isPositional = false
      isClear = true
      family = ''
      next = undefined
      continue
    }
    if (t.isOperator) {
      shown.push(w)
      // A heredoc: its body follows, to the end, and none of it is read.
      if (/^\d?<<(?!<)/.test(w)) {
        hide()
        isLeftOut = true
        break
      }
      if (/[<>]/.test(w)) next = 'value'
      continue
    }
    if (t.isCut) {
      hide()
      next = undefined
      continue
    }
    const isFlag = !isPositional && w.length > 1 && w.startsWith('-') && w !== '--'
    if (next === 'value') {
      next = undefined
      // A value: hidden, unless its shape holds nothing to hide. One that
      // looks like a flag may be one, missing the value: no longer understood.
      const address = addressText(w)
      if (address) shown.push(address)
      else if (isHarmless(w)) shown.push(w)
      else hide()
      if (isFlag) isClear = false
      continue
    }
    if (isFront) {
      const at = w.indexOf('=')
      if (next === 'name') {
        next = undefined
        if (VAR.test(w) && isPlainWord(w)) shown.push(w)
        else hide()
      } else if (at > 0 && VAR.test(w.slice(0, at)) && isPlainWord(w.slice(0, at))) {
        shown.push(`${w.slice(0, at)}=…`)
      } else if (w === 'env' && !isEnv) {
        isEnv = true
        family = 'env'
        shown.push(w)
      } else if (isEnv && isFlag) {
        if (w === '-u' || w === '--unset') {
          shown.push(w)
          next = 'name'
        } else {
          flag(w)
          // The program came in a value (`env -S`), or after a flag nobody
          // listed: what follows is no program to show.
          if (hasWord || !isClear) {
            isFront = false
            family = ''
            hasWord = true
          }
        }
      } else {
        isFront = false
        family = familyOf(w)
        isRunner = RUNNERS.has(family)
        if (isProgram(w)) shown.push(w)
        else hide()
      }
      continue
    }
    if (w === '--' && !isPositional) {
      shown.push(w)
      isPositional = true
      continue
    }
    if (isFlag) {
      flag(w)
      continue
    }
    // A bare word.
    const isNamed = next === 'script'
    next = undefined
    const address = addressText(w)
    if (address) {
      // Its host, wherever it stands; where the one word would be, it is that.
      shown.push(address)
      hasWord = true
      continue
    }
    if (isHarmless(w) && !isNamed) {
      // `.`, a glob or a digit where the one word would be is that word
      // (`go run . …`, `node . …`): what follows is its argument.
      shown.push(w)
      hasWord = true
      continue
    }
    if (hasWord || !isClear) {
      hide()
      hasWord = true
      continue
    }
    if (isNamed) {
      if (isScript(w)) shown.push(w)
      else hide()
      hasWord = true
    } else if (isRunner && w === '-') {
      // The script comes from the standard input.
      shown.push(w)
      hasWord = true
    } else if (isRunner && !hasVerb && RUNNER_VERBS[family]?.includes(w)) {
      shown.push(w)
      hasVerb = true
    } else if (isRunner && !hasVerb && CODE_VERBS[family]?.includes(w)) {
      shown.push(w)
      hasWord = true
      next = 'value'
    } else if (isRunner) {
      if (isScript(w.replace(/:\*$/, ''))) shown.push(w)
      else hide()
      hasWord = true
    } else {
      if (VERBS.has(w)) shown.push(w)
      else hide()
      hasWord = true
    }
  }
  // Said last, where the cut to `max` keeps it: it ends in `…` either way.
  if (isLeftOut) hide()
  return plain(shown.join(' '), max)
}

/**
 * A permission rule as the tab shows it: the tool's name, and what it covers
 * read the way a command line is (Bash), or a path or a domain when it has
 * that shape, else `…`. A rule too long to read whole shows its tool alone.
 */
export function ruleText(rule: string, max = 80): string {
  const { text, isCut } = headOf(typeof rule === 'string' ? rule : '')
  if (isCut) {
    const tool = /^([A-Za-z][\w-]{0,80})\(/.exec(text)?.[1]
    return tool && isPlainWord(tool) ? plain(`${tool}(…)`, max) : '…'
  }
  const m = /^([A-Za-z][\w-]{0,80})(?:\((.*)\))?$/s.exec(text)
  if (!m) return '…'
  const tool = isPlainWord(m[1]!) ? m[1]! : '…'
  if (m[2] === undefined) return plain(tool, max)
  const inner = m[2]
  const isCommand = /^(Bash|PowerShell)$/.test(m[1]!)
  const suffix = isCommand && inner.endsWith(':*') ? ':*' : ''
  const body = isCommand ? commandText(suffix ? inner.slice(0, -2) : inner, [], max) + suffix : pathText(inner)
  return plain(`${tool}(${body})`, max)
}

// A path, a glob or `domain:host` is shown when every piece of it is plain.
function pathText(text: string): string {
  if (!/^[\w.*~\/@:?{},\[\]!+-]{1,200}$/.test(text)) return '…'
  return text.split(/[/:,{}\[\]]/).every(isPlainWord) ? text : '…'
}

// The most words of free text read.
const WORDS_MAX = 40

/**
 * Free text from settings, word by word: a word is shown when it is plain
 * (no credential shape, nothing random), else `…`; and `…` at the end when
 * some was left unread.
 */
export function plainWords(text: string, max = 80): string {
  const { text: head, isCut } = headOf(typeof text === 'string' ? text : '')
  const words = head.split(' ').filter(Boolean)
  const out: string[] = []
  const hide = () => {
    if (out.at(-1) !== '…') out.push('…')
  }
  for (const [i, w] of words.slice(0, WORDS_MAX).entries()) {
    // The last word of a cut text is a piece of one.
    const isPiece = isCut && i === words.length - 1
    // An address shows its host alone, as a command's does: its login can be a password made of plain words.
    const host = w.includes('://') || w.includes('@') ? hostOf(w) : ''
    if (isPiece) hide()
    else if (host) out.push(host)
    else if (!w.includes('://') && !/:[^@]*@/.test(w) && /^[\w.:\/\[\]()@+,|*-]{1,80}$/.test(w) && isPlainWord(w.replace(/[\[\]()|*,]/g, '-'))) out.push(w)
    else hide()
  }
  if (isCut || words.length > WORDS_MAX) hide()
  return plain(out.join(' '), max)
}
