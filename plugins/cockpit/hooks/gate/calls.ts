// From simple commands to the programs that really run. A command hides the
// program behind prefixes (`env`, `sudo`, `timeout 5`), runners (`npx`,
// `uv run`, `mise exec --`, `docker compose run`), nested shells (`bash -c`,
// `eval`, a heredoc fed to `sh`, `ssh host "…"`) and paths
// (`./node_modules/.bin/drizzle-kit`). This unwraps each one until the program
// itself stands first, and keeps what the command set along the way:
// variables, the folder (`cd`, `git -C`), a branch it may have switched to, and
// scripts it wrote with a heredoc and then runs.
//
// No `$` here.
import { AWKS, makeCommands, scriptRuns, SEDS } from './make'
import { ansiC, readScript } from './shell'
import type { Simple, Word } from './shell'

/** One program the command runs, as the gate judges it. */
export type Call = {
  /** The program's name as the rules know it: `firebase`, `drizzle-kit`, `deploy.sh`. */
  program: string
  /** Its arguments, quotes removed. */
  args: string[]
  /** Variables set for it, inline or exported earlier in the same command. */
  env: Record<string, string>
  /** The folder it runs in, relative to where the command starts ('' there); null when it can't be known. */
  dir: string | null
  /** The program's name came from an expansion the reader can't know (`$BIN deploy`). */
  isDynamic: boolean
  /** More arguments arrive as it runs (`xargs`, `find -exec`). */
  hasHiddenArgs: boolean
  /**
   * The branches it may be on, when an earlier part of the same command switched:
   * `git checkout X` is X if X is a branch, else where it was ('' for that); '?' is not known.
   */
  branches?: string[]
  /** What it reads on stdin: a heredoc's text, and a file it is fed (`psql < migrate.sql`). */
  input?: string
  inputFile?: string
  /** It runs inside a container, on a pod or another host, whose environment the session record doesn't describe. */
  isElsewhere?: boolean
  /** Where, in a few words: "inside a container", "on a Heroku dyno". */
  where?: string
  /** The platform's app or environment it runs in, where the command names it: `heroku run --app acme-staging`. */
  app?: { kind: string; name: string }
  /** It runs inside a `$(…)` or backticks: what it prints is a word of another command. */
  isSubstituted?: boolean
  /** A `$(…)` or backtick in its words, which runs. */
  hasSubstitution: boolean
  /** Its output is read by something that runs it, at any distance down the pipe: `printf … | cat | sh`. */
  isPipedToShell: boolean
  /** The simple command it stands in, as it was written: `$(which alembic) upgrade head`. */
  source?: string
  /** The program and arguments as one line, for the reason and the dialog. */
  line: string
  /** The words that stood before it and were taken by prefixes and runners: `uv run` of `uv run pytest`. */
  prefix?: string
  /**
   * Where else its environment comes from, which the reader can't see: a file
   * it loads (`.env.production`), a secret manager (`doppler (prd)`), a sourced
   * file. The session's record doesn't speak for a call that has any.
   */
  envFrom?: string[]
  /** Variables set for it in a way the reader can't read: from an expansion, without `export`, or unset. */
  unreadEnv?: string[]
  /**
   * Files an earlier part of the same command may have written, in lower case:
   * from where the command starts (`web/package.json`), `?/name` where the
   * folder isn't known, `*` for any file of the repository (a checkout), `**`
   * for files nobody can name (a glob copied in).
   */
  wrote?: string[]
  /** A project, account or configuration an earlier part of the same command switched to; `?` where it can't be read. */
  switched?: Switched
  /** An earlier part of the same command opens a tunnel or a proxy: `localhost` may be another machine. */
  hasTunnel?: boolean
  /** Something is piped into it: `cat migration.sql | psql`. */
  hasPipedInput?: boolean
  /** What it prints goes to a file: `op read … > key.txt`. */
  isToFile?: boolean
  /** A file it runs was written by an earlier part of the same command, with text the reader can't know. */
  isRewritten?: boolean
  /** A file it runs was fetched by an earlier part of the same command (`curl -o x.sh … && sh x.sh`): its name. */
  fetched?: string
  /** Its program is a file a shell was told to run (`bash go.txt`, `source go.py`): shell, whatever its ending or first line says. */
  isShellFile?: boolean
  /**
   * Where the shell itself went with `cd` before it, when it went anywhere;
   * null when that can't be known. A runner's own `--project` or `-C` moves the
   * program and not the shell, whose environment stays the session's.
   */
  shellDir?: string | null
}

export type Switched = { firebase?: string; gcloudProject?: string; gcloudAccount?: string; gcloudConfiguration?: string }

/** Text in a command that runs nothing: a heredoc into a file never run, or into a program that only reads it. */
export type Data = { text: string }

export type Calls = {
  calls: Call[]
  isUnsure: boolean
  /** The comments' text. */
  comments: string[]
  /** Heredocs that are data, not code. */
  data: Data[]
  /** Words read as data: `for` lists, `case` patterns, tests, function names. */
  lists: string[]
  /** The functions it defines, by name: a call of one runs its body, whatever program has that name. */
  functions: string[]
  /** The values variables are set to, which run nothing where they are set. */
  values: string[]
  /** Files its redirects name. */
  files: string[]
  /** The words prefixes and runners took for themselves: `sudo -u me`, `docker compose run --rm api`. */
  wrappers: string[]
  /** Code an interpreter reads from a heredoc: `python <<EOF`. */
  code: { program: string; text: string }[]
  /** Programs whose output is handed to a shell or an interpreter as it arrives: `curl … | sh`, `base64 -d … | sh`. */
  fetched: string[]
  /** Text the reader couldn't follow reaches something that runs it: what each is, in a few words. */
  blind: string[]
}

// Packages whose bin has another name: `npx firebase-tools deploy` runs firebase.
const PACKAGE_BINS: Record<string, string> = {
  'firebase-tools': 'firebase',
  'netlify-cli': 'netlify',
  '@vscode/vsce': 'vsce',
  '@railway/cli': 'railway',
  '@changesets/cli': 'changeset',
  '@prisma/cli': 'prisma',
  'drizzle-kit': 'drizzle-kit',
  flyctl: 'fly',
  'dotenv-cli': 'dotenv',
  '@dotenvx/dotenvx': 'dotenvx',
}

export const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish', 'pwsh', 'powershell'])
export const INTERPRETERS = new Set(['python', 'node', 'ruby', 'perl', 'php', 'deno', 'bun', 'osascript', 'rscript', 'lua'])

/** A program's name as the rules know it: its file's base name, lower case, no `.exe`. */
export function programName(word: string): string {
  const base = word.slice(Math.max(word.lastIndexOf('/'), word.lastIndexOf('\\')) + 1)
  const name = base.replace(/\.(exe|cmd|bat)$/i, '').toLowerCase()
  // Other names the same tools are installed under: Vercel's `vc`, the Maven and Gradle wrappers.
  const alias = ({ flyctl: 'fly', vc: 'vercel', mvnw: 'mvn', gradlew: 'gradle' } as Record<string, string>)[name]
  if (alias) return alias
  if (/^python\d*(\.\d+)?$/.test(name) || name === 'py') return 'python'
  if (name === 'nodejs') return 'node'
  return name
}

/** The bin a package runner starts for a package: `firebase-tools@14` is firebase. */
export function packageBin(spec: string): string {
  const at = spec.lastIndexOf('@')
  const name = at > 0 ? spec.slice(0, at) : spec
  return PACKAGE_BINS[name] ?? programName(name.startsWith('@') ? name.slice(name.indexOf('/') + 1) : name)
}

// Options of a prefix that take a value as the next word.
type Prefix = { values: string[]; then?: 'duration' }

const PREFIXES: Record<string, Prefix> = {
  sudo: { values: ['-u', '-g', '-h', '-p', '-C', '-D', '-r', '-t', '-U', '-T', '--user', '--group', '--host', '--prompt', '--chdir'] },
  doas: { values: ['-u', '-C'] },
  command: { values: [] },
  builtin: { values: [] },
  exec: { values: ['-a'] },
  time: { values: ['-f', '-o', '--format', '--output'] },
  nohup: { values: [] },
  nice: { values: ['-n', '--adjustment'] },
  ionice: { values: ['-c', '-n', '-p', '--class', '--classdata'] },
  caffeinate: { values: ['-t', '-w'] },
  stdbuf: { values: ['-i', '-o', '-e'] },
  chronic: { values: [] },
  unbuffer: { values: [] },
  noglob: { values: [] },
  timeout: { values: ['-k', '-s', '--kill-after', '--signal'], then: 'duration' },
  gtimeout: { values: ['-k', '-s', '--kill-after', '--signal'], then: 'duration' },
  'cross-env': { values: [] },
  'env-cmd': { values: ['-f', '--file', '-e', '--environments', '-r', '--rc-file'] },
  dotenv: { values: ['-e', '-c', '-v', '-p', '-f', '--file'] },
  flock: { values: ['-w', '--timeout', '-E', '--conflict-exit-code'] },
}

const isEnvAssignment = (word: string) => /^[A-Za-z_][A-Za-z0-9_]*=/.test(word)

type State = {
  env: Record<string, string>
  dir: string | null
  branches?: string[]
  isElsewhere?: boolean
  where?: string
  app?: Call['app']
  // What the command did to its own surroundings so far. Shared by the whole
  // line, subshells included: a reader that isn't sure errs to "changed".
  envFrom?: string[]
  unreadEnv?: Set<string>
  exported?: Set<string>
  isAllExported?: boolean
  // One list for the whole line, replaced at each write and never changed in
  // place: every call after it holds the same one, not a copy of its own.
  wrote?: { list: readonly string[] }
  switched?: Switched
  hasTunnel?: boolean
  /** The text is PowerShell's, where the command itself hands it to one: `pwsh -c '…'`. */
  isPs?: boolean
}

// A value the reader can't know: an expansion left as it was written.
const UNREAD_VALUE = /\$[A-Za-z_{(@*#0-9]|`/

// Files sourced for the shell's own sake, which set no target, each by its own
// name: the shells' start-up files where the shells keep them, a virtualenv's
// `bin/activate`, the version managers' scripts, cargo's `env` and the Google
// SDK's `path` and `completion` files. Never by the folder they lie in:
// `~/.config/kiosk/prod.env` and a project's `env` or `profile` can hold the target.
const SOURCED_FOR_THE_SHELL = /^(?:(?:~|\$HOME|\$\{HOME\})\/\.(?:zshrc|zshenv|zprofile|zlogin|bashrc|bash_profile|bash_login|profile)|\/etc\/(?:profile|zshrc|zshenv|zprofile|bashrc|bash\.bashrc))$|(?:^|\/)bin\/activate(?:\.\w+)?$|(?:^|\/)(?:nvm|conda|sdkman-init|asdf)\.sh$|(?:^|\/)\.cargo\/env$|(?:^|\/)(?:path|completion)\.(?:zsh|bash)\.inc$/

// Programs that write the files they are given, by name: what was read from one before is stale.
const WRITERS = new Set(['cp', 'mv', 'ln', 'install', 'rsync', 'tee', 'curl', 'wget', 'patch', 'dd'])
// git's own verbs that change the files of the folder.
const GIT_REWRITES = new Set(['checkout', 'restore', 'switch', 'stash', 'pull', 'merge', 'rebase', 'reset', 'cherry-pick', 'revert', 'apply', 'am', 'clean', 'mv', 'rm', 'clone', 'bisect', 'worktree', 'submodule'])
// A manifest's own version, changed by the tool that publishes it.
const VERSION_FILES: Record<string, string> = { npm: 'package.json', pnpm: 'package.json', yarn: 'package.json', bun: 'package.json', uv: 'pyproject.toml', poetry: 'pyproject.toml', hatch: 'pyproject.toml', pdm: 'pyproject.toml', cargo: 'cargo.toml' }
// Programs that run the file they are handed: shells, interpreters and their kin.
const RUNS_FILES = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish', 'source', '.', 'python', 'node', 'bun', 'deno', 'tsx', 'ts-node', 'ruby', 'php', 'lua', 'rscript', 'zx'])
// Where each task runner keeps its tasks, in lower case.
const TASK_FILES_OF: Record<string, string[]> = {
  npm: ['package.json'],
  pnpm: ['package.json'],
  yarn: ['package.json'],
  bun: ['package.json'],
  make: ['makefile', 'gnumakefile'],
  gmake: ['makefile', 'gnumakefile'],
  just: ['justfile', '.justfile'],
  mise: ['mise.toml', '.mise.toml'],
  deno: ['deno.json', 'deno.jsonc'],
}
/**
 * Whether a written file, by its path in lower case as `wrote` keeps it, is one
 * mise reads its tasks from: `mise.toml` and its local and environments' forms
 * (`.mise.prod.local.toml`) in any folder, `config.toml` and its forms under
 * `.mise/`, `mise/` and `.config/mise/` or in a folder nobody can name, and a
 * file task under `.mise/tasks/` or `mise-tasks/`.
 */
export const isMiseFile = (path: string) => /(?:^|\/)\.?mise(?:\.[\w.-]+)?\.toml$|(?:^\?|(?:^|\/)\.?mise)\/config(?:\.[\w.-]+)?\.toml$|(?:^|\/)\.?mise[-/]tasks\//.test(path)
const isTaskFile = (program: string, path: string) => (TASK_FILES_OF[program]?.includes(base(path)) ?? false) || (program === 'mise' && isMiseFile(path))
// Programs that bring text from elsewhere.
const FETCHERS = new Set(['curl', 'wget', 'http', 'xh', 'nc', 'ncat', 'aria2c', 'fetch'])

const SQLITE_HARMLESS = new Set(['tables', 'schema', 'headers', 'header', 'mode', 'dump', 'indexes', 'indices', 'databases', 'quit', 'exit', 'help', 'show', 'timer', 'width', 'nullvalue', 'separator', 'read'])

/**
 * sqlite3's dot commands in a text: whatever line starts with a dot is one, its
 * name without the blanks and quotes sqlite3 lets stand around it (`. shell x`,
 * `."shell" x`), and by any shortening (`.sh`). `runs`: it hands the rest to a shell.
 */
export function sqliteDots(text: string): { name: string; rest: string; runs: boolean; isHarmless: boolean }[] {
  const out: { name: string; rest: string; runs: boolean; isHarmless: boolean }[] = []
  for (const line of text.split(/\n|;(?=\s*\.)/)) {
    const m = /^\s*\.\s*(["']?)([A-Za-z]+)\1\s*(.*)$/.exec(line)
    if (!m) continue
    const name = m[2]!.toLowerCase()
    const runs = name.length >= 2 && ('shell'.startsWith(name) || 'system'.startsWith(name))
    const full = ['read', 'output', 'once', 'shell', 'system'].find(known => name.length >= 2 && known.startsWith(name)) ?? name
    // `.output |cmd` and `.once |cmd` write into a program.
    out.push({ name: full, rest: m[3]!, runs, isHarmless: !runs && SQLITE_HARMLESS.has(full) && !m[3]!.trimStart().startsWith('|') })
  }
  return out
}

/** Whether a script's text is a shell's: by its first line, else by its name. */
function isShellText(text: string, path: string): boolean {
  const first = text.split('\n', 1)[0] ?? ''
  if (first.startsWith('#!')) return /\b(?:sh|bash|zsh|dash|ksh)\b/.test(first)
  return !/\.(?:py|js|mjs|cjs|ts|mts|tsx|jsx|rb|pl|php|lua|awk|sed|sql|json|toml|ya?ml)$/i.test(path)
}

// Programs that carry a port of another machine to this one.
const TUNNELS = new Set(['cloud-sql-proxy', 'cloud_sql_proxy', 'pscale', 'cloudflared', 'ngrok', 'socat', 'autossh'])

/** A written file as the list keeps it: from where the command starts, in lower case. */
function writtenAs(dir: string | null, file: string): string {
  if (file === '*' || file === '**') return file
  const at = file.startsWith('/') || file.startsWith('~') ? file : moved(dir, file)
  return (at === null ? `?/${file.slice(file.lastIndexOf('/') + 1)}` : at).toLowerCase()
}

// Past this many, what was written is "files nobody can name": the list stays short.
const MOST_WRITTEN = 40

function noteWrite(state: State, file: string, dir: string | null = state.dir) {
  const wrote = (state.wrote ??= { list: [] })
  const as = writtenAs(dir, file)
  if (wrote.list.includes(as) || wrote.list.includes('**')) return
  wrote.list = wrote.list.length >= MOST_WRITTEN ? ['**'] : [...wrote.list, as]
}

/**
 * Whether one of the files written is this one (as `writtenAs` spells it, or
 * absolute where the caller made both so). A file written in a folder the
 * reader lost track of is any file of that name. `*` counts only where the
 * caller asks for it.
 */
export function hasWritten(wrote: readonly string[] | undefined, file: string, isAnyEnough = false): boolean {
  if (!wrote?.length) return false
  const name = file.slice(file.lastIndexOf('/') + 1).toLowerCase()
  const whole = file.toLowerCase().replace(/^\.\//, '')
  return wrote.some(w => (w === '**' ? true : w === '*' ? isAnyEnough : w.startsWith('?/') ? w.slice(2) === name : w.replace(/^\.\//, '') === whole || (whole.startsWith('?/') && w.slice(w.lastIndexOf('/') + 1) === name)))
}

// The programs `after` looks at: the ones that write files, switch a project or open a tunnel.
const CHANGES_AROUND = new Set([...WRITERS, ...Object.keys(VERSION_FILES), ...TUNNELS, 'sed', 'gsed', 'perl', 'ruby', 'git', 'tar', 'unzip', 'gunzip', 'bunzip2', '7z', 'firebase', 'gcloud', 'ssh', 'kubectl', 'oc', 'fly'])

/** The files a program may write, as it names them: `*` for any file of the repository. */
function writesOf(program: string, args: readonly string[]): string[] {
  const paths = args.filter(a => !a.startsWith('-'))
  // A glob may have written anything: `cp /tmp/new/* .`.
  const isRecursive = (program === 'cp' || program === 'rsync') && args.some(a => /^-[a-zA-Z]*[rRa]/.test(a) || a === '--recursive' || a === '--archive')
  if (WRITERS.has(program) && program !== 'curl' && program !== 'wget' && (isRecursive || paths.slice(0, -1).some(a => /[*?[{]/.test(a)))) return ['**']
  if (program === 'curl' || program === 'wget') {
    // The output option itself, wherever it stands and however it is written:
    // `-o F`, `-oF`, `-sSLo F`, `-qO F`, `--output F`, `--output-document=F`; else
    // the address's last part (`-O`, and wget by itself).
    const out: string[] = []
    const addresses: string[] = []
    // curl writes a file only where it is told to; wget always does, under the address's last part.
    let isNamedByAddress = program === 'wget'
    // `wget -P scripts`, `curl --output-dir scripts`: the folder a file named by its address lands in.
    let folder = ''
    for (let k = 0; k < args.length; k++) {
      const a = args[k]!
      const long = /^--(?:output|output-document)(?:=(.*))?$/.exec(a)
      const into = /^--(?:output-dir|directory-prefix)(?:=(.*))?$/.exec(a)
      if (long) out.push(long[1] ?? args[++k] ?? '')
      else if (into) folder = into[1] ?? args[++k] ?? ''
      else if (program === 'wget' && /^-[a-zA-Z]*P$/.test(a)) folder = args[++k] ?? ''
      else if (a === '--remote-name' || a === '--remote-name-all') isNamedByAddress = true
      // The server names the file: nobody here can say what was written.
      else if (a === '--content-disposition' || a === '--remote-header-name' || (program === 'curl' && /^-[a-zA-Z]*J/.test(a)) || a === '--recursive' || a === '--mirror' || (program === 'wget' && /^-[a-zA-Z]*[rmi]/.test(a))) return ['**']
      else if (a === '--spider' && program === 'wget') return []
      else if (program === 'curl' && /^-[a-zA-Z]*o$/.test(a)) out.push(args[++k] ?? '')
      else if (program === 'curl' && /^-[a-zA-Z]*o./.test(a)) out.push(a.slice(a.indexOf('o') + 1))
      else if (program === 'curl' && /^-[a-zA-Z]*O/.test(a)) isNamedByAddress = true
      else if (program === 'wget' && /^-[a-zA-Z]*O$/.test(a)) out.push(args[++k] ?? '')
      else if (program === 'wget' && /^-[a-zA-Z]*O./.test(a)) out.push(a.slice(a.indexOf('O') + 1))
      else if (!a.startsWith('-')) addresses.push(a)
    }
    // Each output counts: `-o a.json <url> -O <url>/Makefile` writes both. `-` is stdout, where nothing is written.
    const named = isNamedByAddress && !(program === 'wget' && out.length) ? addresses.map(a => a.replace(/[?#].*$/, '')).map(a => a.slice(a.lastIndexOf('/') + 1) || '**') : []
    return [...out.filter(o => o && o !== '-'), ...named.map(n => (n === '**' || !folder ? n : `${folder.replace(/\/$/, '')}/${n}`))]
  }
  if (program === 'dd') return args.filter(a => a.startsWith('of=')).map(a => a.slice(3))
  if (WRITERS.has(program)) {
    // The last word may be a folder: then each file lands in it under its own name.
    const to = paths.at(-1) ?? ''
    const into = program === 'cp' || program === 'mv' || program === 'ln' || program === 'install' || program === 'rsync' ? paths.slice(0, -1).map(from => `${to.replace(/\/$/, '')}/${from.slice(from.lastIndexOf('/') + 1)}`) : []
    return [...(program === 'mv' || program === 'tee' || program === 'patch' ? paths : paths.slice(-1)), ...into].filter(Boolean)
  }
  if ((program === 'sed' || program === 'gsed' || program === 'perl' || program === 'ruby') && args.some(a => /^-[a-zA-Z]*i/.test(a) || a.startsWith('--in-place'))) return paths
  if (program === 'git') {
    const sub = args.findIndex(a => !a.startsWith('-'))
    if (sub < 0 || !GIT_REWRITES.has(args[sub]!)) return []
    // `git checkout other -- scripts/ok.sh` names what it rewrites.
    const dash = args.indexOf('--')
    return dash > sub && dash + 1 < args.length && (args[sub] === 'checkout' || args[sub] === 'restore') ? args.slice(dash + 1) : ['*']
  }
  if (program === 'tar' && args.some(a => /^-?[a-zA-Z]*x/.test(a) || a === '--extract')) return ['*']
  if (program === 'unzip' || program === 'gunzip' || program === 'bunzip2' || program === '7z') return ['*']
  const verb = args.find(a => !a.startsWith('-'))
  if (VERSION_FILES[program] && (verb === 'version' || verb === 'pkg' || (program === 'cargo' && (verb === 'set-version' || verb === 'release' || verb === 'bump')))) return [VERSION_FILES[program]!]
  return []
}

// `cd x` from `dir`: a known folder stays known, a dynamic one is unknown.
function moved(dir: string | null, to: string | undefined): string | null {
  if (dir === null || to === undefined) return to === undefined ? '~' : null
  if (to === '-' || to.includes('$') || to.includes('`')) return null
  if (to.startsWith('/') || to.startsWith('~')) return to
  const parts = (dir ? dir.split('/') : []).filter(Boolean)
  for (const part of to.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') {
      if (parts.length && parts.at(-1) !== '..') parts.pop()
      else parts.push('..')
    } else parts.push(part)
  }
  return (dir.startsWith('/') ? '/' : '') + parts.join('/')
}

// How much the reader may do for one command: text read again where a script
// or an `eval` runs it, and text grown by variables put in place. A long value
// used a thousand times, or a written script run a thousand times, would
// otherwise cost gigabytes for a few hundred characters. The command itself is
// read whole, whatever its length; this much more may come of it.
type Budget = { left: number }
const MOST_MORE = 1024 * 1024

// A word's text, with `$NAME` filled in from what the same command set.
function expand(word: Word, env: Readonly<Record<string, string>>, budget?: Budget): { text: string; isKnown: boolean } {
  if (!word.hasExpansion) return { text: word.text, isKnown: true }
  let isKnown = true
  const text = word.text.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g, (whole, a: string | undefined, b: string | undefined) => {
    const name = (a ?? b) as string
    const value = env[name]
    if (value !== undefined && (!budget || value.length <= budget.left)) {
      if (budget) budget.left -= value.length
      return value
    }
    isKnown = false
    return whole
  })
  if (/\$\(|`|\$\{|\$[A-Za-z_@*#?$!0-9]/.test(text)) isKnown = false
  return { text, isKnown }
}

// A file by its name alone, without case: this Mac's file system opens `X.sh` for `x.sh`.
const base = (path: string) => path.slice(path.lastIndexOf('/') + 1).toLowerCase()

// Programs that only read the words xargs hands them: `find … | xargs grep -n "firebase deploy"`.
const READS_WORDS = new Set('grep egrep fgrep rg ag ack cat bat head tail wc ls file stat du sort uniq echo printf rm mv cp chmod chown touch basename dirname realpath md5 md5sum shasum sha256sum sed awk jq prettier eslint ruff'.split(' '))

/** What `echo` or `printf` writes, as far as the words say: escapes decoded for printf and `echo -e`. */
export function printed(program: string, args: readonly string[]): string {
  if (program === 'printf') {
    const rest = args[0] === '--' ? args.slice(1) : [...args]
    const format = rest.shift() ?? ''
    const filled = format.replace(/%[-+ 0#]*\d*(?:\.\d+)?[sbdiqc]/g, () => rest.shift() ?? '').replace(/%%/g, '%')
    // Words left over go through the format again: one a line is close enough.
    return ansiC([filled, ...rest].join('\n'))
  }
  let k = 0
  let isDecoded = false
  while (k < args.length && /^-[neE]+$/.test(args[k]!)) {
    if (args[k]!.includes('e')) isDecoded = true
    k++
  }
  const text = args.slice(k).join(' ')
  return isDecoded ? ansiC(text) : text
}

// A crontab's lines without their schedules: what is left is run by a shell.
const cronCommands = (text: string) =>
  text
    .split('\n')
    .map(line => line.replace(/^\s*(?:@\w+|(?:\S+\s+){5})/, ''))
    .join('\n')

/** The programs a command line runs, unwrapped, with what it set for each. */
export function readCalls(command: string, isPowerShell = false): Calls {
  const calls: Call[] = []
  const comments: string[] = []
  const lists: string[] = []
  const functions: string[] = []
  const values: string[] = []
  const wrappers: string[] = []
  const files: string[] = []
  const code: Calls['code'] = []
  const blind: string[] = []
  const fetched: string[] = []
  // Files a download wrote in this command, by name alone.
  const downloads = new Set<string>()
  let isUnsure = false
  // Scripts a heredoc wrote in this command, by file name; and which of them ran.
  const written = new Map<string, string>()
  const ran = new Set<string>()
  const heredocs: { text: string; isQuoted: boolean; program: string; files: string[]; simple: Simple }[] = []
  const bySimple = new Map<Simple, Call[]>()
  // Commands whose stdin was read for what it runs: its heredoc is no data.
  const readStdin = new Set<Simple>()

  const budget: Budget = { left: (typeof command === 'string' ? command.length : 0) + MOST_MORE }
  const walk = (text: string, start: State, depth: number) => {
    budget.left -= text.length
    if (depth > 8 || budget.left < 0) {
      isUnsure = true
      return
    }
    const script = readScript(text, start.isPs ?? isPowerShell)
    isUnsure ||= script.isUnsure
    comments.push(...script.comments)
    lists.push(...script.lists)
    functions.push(...script.functions)
    const stack: State[] = []
    let state: State = { ...start, env: { ...start.env } }
    for (const item of script.items) {
      if (item.kind === 'open') {
        stack.push(state)
        state = { ...state, env: { ...state.env } }
      } else if (item.kind === 'close') state = stack.pop() ?? state
      else simple(item.simple, state, depth)
    }
  }

  const simple = (s: Simple, state: State, depth: number) => {
    const inline: Record<string, string> = {}
    const unreadInline: string[] = []
    for (const [name, value] of s.assigns) {
      const filled = expand(value, state.env, budget)
      inline[name] = filled.text
      if (!filled.isKnown || UNREAD_VALUE.test(filled.text)) unreadInline.push(name)
      // The name runs nothing either: `DEPLOY_ENV=staging`.
      values.push(value.text, name)
    }
    files.push(...s.inputFiles, ...s.outputFiles)
    // PowerShell sets a variable for what follows with `$env:NAME = "value"`.
    const isPs = state.isPs ?? isPowerShell
    const set = isPs ? /^\$env:([A-Za-z_][A-Za-z0-9_]*)(?:=(.*))?$/i.exec(s.words[0]?.text ?? '') : null
    if (set && (set[2] !== undefined || s.words[1]?.text === '=' || s.words[1]?.text.startsWith('='))) {
      const value = set[2] ?? s.words.slice(1).map(w => w.text).join(' ').replace(/^=\s*/, '')
      state.env[set[1]!] = value
      values.push(value)
      return
    }
    if (!s.words.length) {
      // `P=kiosk-prod` alone sets a shell variable for what follows: `$P` is
      // known from here on. A program started later sees it only where the
      // name was exported, which the reader knows of this command alone.
      Object.assign(state.env, inline)
      for (const name of Object.keys(inline)) {
        if (unreadInline.includes(name) || !(state.exported?.has(name) || state.isAllExported)) (state.unreadEnv ??= new Set()).add(name)
        else state.unreadEnv?.delete(name)
      }
      return
    }
    const words = s.words.map(w => expand(w, { ...state.env, ...inline }, budget))
    const env = { ...state.env, ...inline }
    const unreadEnv = new Set(state.unreadEnv)
    for (const name of Object.keys(inline)) {
      if (unreadInline.includes(name)) unreadEnv.add(name)
      else unreadEnv.delete(name)
    }
    // `$HOME/.local/bin/firebase` still names firebase: only its last part counts.
    const first = words[0]
    const isDynamic = first !== undefined && !first.isKnown && /[$`]/.test(first.text.slice(first.text.lastIndexOf('/') + 1))
    const hasSubstitution = s.words.some(w => w.hasExpansion && /\$\(|`/.test(w.text))
    // A heredoc into a file writes a script that a later part may run.
    const program = programName(words[0]?.text ?? '')
    for (const h of s.heredocs) {
      heredocs.push({ text: h.body, isQuoted: h.isQuoted, program, files: s.outputFiles.map(base), simple: s })
      if (s.outputFiles.length) for (const file of s.outputFiles) written.set(base(file), h.body)
      if (program === 'tee') for (const w of words.slice(1)) if (!w.text.startsWith('-')) written.set(base(w.text), h.body)
    }
    // `echo '…' > x.sh && sh x.sh`: what echo or printf writes into a file may run later.
    if ((program === 'echo' || program === 'printf') && s.outputFiles.length && !isDynamic) {
      const text = printed(program, words.slice(1).map(w => w.text))
      for (const file of s.outputFiles) written.set(base(file), [written.get(base(file)), text].filter(t => t !== undefined).join('\n'))
    }
    // What a redirect writes is no longer what was read before; only `echo`,
    // `printf` and a heredoc write text the reader knows.
    for (const file of s.outputFiles) {
      noteWrite(state, file)
      if (!s.heredocs.length && !((program === 'echo' || program === 'printf') && !isDynamic)) written.delete(base(file))
    }
    // PowerShell's `$x = "firebase deploy"` only keeps the words; `$x = firebase deploy` runs them.
    if (isPs && words.length >= 2 && /^\$[A-Za-z_][\w:]*$/.test(s.words[0]!.text) && s.words[1]!.text === '=') {
      const rest = words.slice(2).map(w => w.text)
      if (rest.length === 0 || (rest.length === 1 && /\s/.test(rest[0]!))) {
        values.push(rest[0] ?? '')
        // Known from here on, for an `iex $x` that runs it after all.
        state.env[s.words[0]!.text.slice(1)] = rest[0] ?? ''
      } else unwrap(rest, false, env, state, s, depth, hasSubstitution, unreadEnv)
      return
    }
    unwrap(words.map(w => w.text), isDynamic, env, state, s, depth, hasSubstitution, unreadEnv)
  }

  // `isShellRead`: its program is a file a shell was handed (`sh run`, also behind `find -exec`), never a name looked up in PATH.
  const emit = (argv: string[], isDynamic: boolean, env: Record<string, string>, state: State, hasHiddenArgs: boolean, s: Simple | undefined, hasSubstitution: boolean, depth: number, prefix = '', unreadEnv?: ReadonlySet<string>, live: State = state, isShellRead = false) => {
    const shellDir = live.dir
    const program = isDynamic ? '' : programName(argv[0] ?? '')
    const input = s?.stdin.length ? s.stdin.join('\n') : undefined
    const own = base(argv[0] ?? '')
    const wrote = state.wrote?.list.length ? (state.wrote.list as string[]) : undefined
    // The files it runs: its own where it is named with a path (a bare name is
    // looked up in PATH, never in the folder), the scripts an interpreter is
    // handed, and the file a task runner keeps its tasks in.
    let isRewritten = false
    let download: string | undefined
    if (wrote !== undefined && !isDynamic) {
      // An interpreter runs the first file it is handed; what follows are that script's own words.
      const first = RUNS_FILES.has(program) ? argv.slice(1).find(a => !a.startsWith('-') && a !== 'run') : undefined
      const handed = first !== undefined && /\.[A-Za-z0-9]+$/.test(first) ? [first] : []
      const isFile = (argv[0] ?? '').includes('/') || /\.(?:sh|bash|zsh|py|js|mjs|cjs|ts|mts|tsx|rb|pl|php|lua)$/i.test(argv[0] ?? '') || isShellRead
      const runs = [...(isFile ? [argv[0]!] : []), ...handed]
      for (const file of runs) {
        const name = base(file)
        const text = written.get(name)
        // Text the command itself wrote is known: a shell's is read where it runs
        // (below), and one in another language stays the data it was written as.
        if (text !== undefined) continue
        if (wrote.some(w => w === '**' || w.endsWith(name)) && hasWritten(wrote, writtenAs(state.dir, file))) {
          isRewritten = true
          if (downloads.has(name) || downloads.has('**')) download = file
        }
      }
      const tasks = TASK_FILES_OF[program]
      // A task file written with text the command holds runs no less: nothing reads that text as the
      // task's body, so a heredoc it was written with is no data, and an act in it asks.
      const swapped = tasks ? wrote.filter(w => w === '**' || isTaskFile(program, w)).map(base) : []
      if (tasks && swapped.length) {
        isRewritten = true
        for (const name of swapped) if (written.has(name)) ran.add(name)
        // `curl -o Makefile … && make build`: the tasks themselves were fetched, under any of the names it reads.
        // A file named for the tasks may hide behind `**`: `cp -r a b && curl -o Makefile … && make build`.
        const fetchedTasks = swapped.find(name => name !== '**' && downloads.has(name)) ?? [...downloads].find(name => isTaskFile(program, name)) ?? (downloads.has('**') ? tasks[0] : undefined)
        if (fetchedTasks !== undefined) download = fetchedTasks
      }
    }
    // What runs is then text the reader never saw: nothing in the command is excused for only printing.
    if (isRewritten) blind.push('a file this command writes first')
    const call: Call = {
      program,
      args: argv.slice(1),
      env,
      dir: state.dir,
      isDynamic,
      hasHiddenArgs,
      branches: state.branches,
      line: argv.join(' '),
      input,
      inputFile: s?.inputFiles[0],
      hasSubstitution,
      isPipedToShell: false,
      ...(s && s.words.some(w => w.raw !== undefined) ? { source: s.words.map(w => w.raw ?? w.text).join(' ') } : {}),
      ...(state.isElsewhere ? { isElsewhere: true, where: state.where } : {}),
      ...(state.app ? { app: state.app } : {}),
      ...(s?.isSubstituted ? { isSubstituted: true } : {}),
      ...(prefix ? { prefix } : {}),
      ...(state.envFrom?.length ? { envFrom: [...state.envFrom] } : {}),
      ...(unreadEnv?.size ? { unreadEnv: [...unreadEnv] } : {}),
      ...(wrote ? { wrote } : {}),
      ...(state.switched ? { switched: { ...state.switched } } : {}),
      ...(state.hasTunnel ? { hasTunnel: true } : {}),
      ...(s?.pipeFrom ? { hasPipedInput: true } : {}),
      ...(s?.isToFile ? { isToFile: true } : {}),
      ...(isRewritten ? { isRewritten: true } : {}),
      ...(download !== undefined ? { fetched: download } : {}),
      ...(isShellRead && !isDynamic ? { isShellFile: true } : {}),
      ...(shellDir !== '' && !state.isElsewhere ? { shellDir } : {}),
    }
    calls.push(call)
    // What this call does to the surroundings of the ones after it.
    if (!isDynamic) after(program, argv.slice(1), live, state.dir)
    if (s) bySimple.set(s, [...(bySimple.get(s) ?? []), call])
    // `bash d.sh`, `./d.sh`, `source d.sh`: a script written above runs here.
    const script = written.get(base(argv[0] ?? ''))
    if (script !== undefined && !isDynamic) {
      // A shell's text is read as commands. A script in another language is not
      // read, here as on disk: the words it holds are data to the reader.
      if (isShellRead || isShellText(script, argv[0] ?? '')) {
        ran.add(base(argv[0] ?? ''))
        walk(script, { ...state, env }, depth + 1)
      }
    }
    // `curl … | python3`: what arrives is run as it comes.
    if (s?.pipeFrom && INTERPRETERS.has(program) && !argv.slice(1).some(a => !a.startsWith('-') || a === '-c' || a === '-e')) noteFetched(s)
  }

  // The programs of a pipe before this step that fetch or decode what they hand on.
  const noteFetched = (s: Simple | undefined) => {
    for (let from = s?.pipeFrom, guard = 0; from && guard < 64; from = from.pipeFrom, guard++) {
      const name = programName(from.words[0]?.text ?? '')
      const decodes = (name === 'base64' || name === 'xxd' || name === 'openssl' || name === 'gpg') && from.words.some(w => /^-[a-zA-Z]*[dDr]|^--decode$|^dec$|^enc$|^--decrypt$/.test(w.text))
      if (FETCHERS.has(name) || decodes) fetched.push(name)
    }
  }

  // A project switched to, a file written, a tunnel opened: what later parts of the same command find changed.
  const after = (program: string, args: readonly string[], state: State, dir: string | null = state.dir) => {
    // Most programs change nothing the reader keeps track of: looked up once, by name.
    if (!CHANGES_AROUND.has(program)) return
    for (const file of writesOf(program, args)) {
      noteWrite(state, file, dir)
      // Files nobody can name were written: any text the command wrote before may have gone with them.
      if (file === '**') written.clear()
      else written.delete(base(file))
      // mise's files are told by their folders, any other by its name alone.
      if (program === 'curl' || program === 'wget') downloads.add(isMiseFile(file) ? file : base(file))
    }
    const positionals = args.filter(a => !a.startsWith('-'))
    const named = (word: string | undefined) => (word === undefined || UNREAD_VALUE.test(word) ? '?' : word)
    if (program === 'firebase' && positionals[0] === 'use') {
      // `firebase use prod` makes that project the active one; alone it only prints.
      const changes = args.some(a => a === '--add' || a === '--clear' || a === '--unalias')
      if (changes || positionals[1] !== undefined) state.switched = { ...state.switched, firebase: changes ? '?' : named(positionals[1]) }
    }
    if (program === 'gcloud') {
      const [group, verb, key, value] = positionals
      if (group === 'config' && (verb === 'set' || verb === 'unset')) {
        const property = (key ?? '').replace(/^core\//, '')
        const to = verb === 'set' ? named(value) : '?'
        if (property === 'project') state.switched = { ...state.switched, gcloudProject: to }
        if (property === 'account') state.switched = { ...state.switched, gcloudAccount: to }
      }
      if (group === 'config' && verb === 'configurations' && (key === 'activate' || key === 'create')) state.switched = { ...state.switched, gcloudConfiguration: named(value) }
      if (group === 'init') state.switched = { ...state.switched, gcloudProject: '?', gcloudAccount: '?' }
      if (group === 'auth' && verb !== undefined && !['list', 'print-access-token', 'print-identity-token', 'describe'].includes(verb)) {
        const project = args.find(a => a.startsWith('--project='))?.slice(10) ?? (args.includes('--project') ? args[args.indexOf('--project') + 1] : undefined)
        state.switched = { ...state.switched, gcloudAccount: '?', ...(project !== undefined ? { gcloudProject: named(project) } : {}) }
      }
    }
    const isForward = (program === 'ssh' || program === 'autossh') && args.some(a => /^-[a-zA-Z]*[LD]/.test(a))
    if (TUNNELS.has(program) || isForward || ((program === 'kubectl' || program === 'oc') && positionals[0] === 'port-forward') || (program === 'fly' && positionals[0] === 'proxy') || (program === 'gcloud' && positionals.includes('start-iap-tunnel'))) state.hasTunnel = true
  }

  // Strips one layer at a time; whatever stands first at the end is the program.
  const unwrap = (start: string[], isDynamic: boolean, inline: Record<string, string>, state: State, s: Simple | undefined, depth: number, hasSubstitution: boolean, unread?: ReadonlySet<string>) => {
    let argv = start
    const env = { ...inline }
    const unreadEnv = new Set(unread ?? state.unreadEnv)
    // What this call alone loads into its environment, beside what the line did before.
    let envFrom = state.envFrom
    const loads = (what: string) => {
      envFrom = [...(envFrom ?? []), what]
    }
    const taken: string[] = []
    let hasHiddenArgs = false
    // A shell was told to run the file that stands first: it is shell, whatever its name says.
    let isShellRead = false
    let dir = state.dir
    let isElsewhere = state.isElsewhere ?? false
    let where = state.where
    let app = state.app
    // What the command changed around itself is one list for the whole line, nested text included.
    const around = () => ({ envFrom, unreadEnv: (state.unreadEnv ??= new Set()), exported: state.exported, wrote: (state.wrote ??= { list: [] }), switched: state.switched, hasTunnel: state.hasTunnel })
    const isPs = state.isPs ?? isPowerShell
    const nested = (text: string, inPs = isPs) => walk(text, { env, dir, branches: state.branches, isElsewhere, where, app, isPs: inPs, ...around() }, depth + 1)
    // The words a prefix or runner takes for itself: the reader's own reading
    // accounts for them, as the program's call does for the rest.
    const consume = (words: readonly string[]) => {
      if (!words.length) return
      wrappers.push(words.join(' '))
      taken.push(...words)
    }
    // Every step of the pipe before this one writes what it reads: none of them only prints.
    const feeders = () => {
      for (let from = s?.pipeFrom, guard = 0; from && guard < 64; from = from.pipeFrom, guard++) for (const call of bySimple.get(from) ?? []) call.isPipedToShell = true
    }
    // What the pipe carries here, where the reader can follow it: `echo` and
    // `printf` through `cat` and `tee`, a heredoc through `cat`, a file `cat` reads.
    // Anything else on the way (`sed`, `tr`, `curl`) is text it can't follow.
    const piped = (change: (text: string) => string = t => t) => {
      let from = s?.pipeFrom
      if (!from) return
      feeders()
      for (let guard = 0; guard < 64 && from.pipeFrom; guard++) {
        const through = programName(from.words[0]?.text ?? '')
        const hasFile = from.words.slice(1).some(w => !w.text.startsWith('-'))
        if ((through === 'cat' && !hasFile && !from.stdin.length) || through === 'tee') from = from.pipeFrom
        else break
      }
      const first = programName(from.words[0]?.text ?? '')
      const rest = from.words.slice(1)
      if (from.pipeFrom || rest.some(w => w.hasExpansion)) {
        blind.push('a pipe')
        noteFetched(s)
      } else if (first === 'echo' || first === 'printf') nested(change(printed(first, rest.map(w => w.text))))
      else if (first === 'cat' && from.stdin.length) for (const body of from.stdin) nested(change(body))
      else if (first === 'cat' && rest.length && rest.every(w => !w.text.startsWith('-'))) {
        for (const file of rest) fromFile(file.text, change)
      } else {
        blind.push('a pipe')
        noteFetched(s)
      }
    }
    // A file a shell reads its commands from: one this command wrote, else a script by its path.
    const fromFile = (file: string, change: (text: string) => string = t => t) => {
      const body = written.get(base(file))
      if (body !== undefined) {
        ran.add(base(file))
        nested(change(body))
      } else unwrap([file], false, env, { ...state, dir }, undefined, depth + 1, false)
    }
    // Everything on its stdin is run: heredocs, here-strings, a file, the pipe.
    const stdinRuns = (change: (text: string) => string = t => t) => {
      if (s) readStdin.add(s)
      for (const body of s?.stdin ?? []) nested(change(body))
      for (const file of s?.inputFiles ?? []) fromFile(file, change)
      piped(change)
    }
    // What a `<(…)` or a `$(…)` prints, where its body is one `echo` or `printf` of plain words.
    const printedBy = (raw: string | undefined): string | undefined => {
      const body = /^"?(?:<\(|\$\()([\s\S]*)\)"?$/.exec(raw ?? '')?.[1] ?? /^"?`([^`]*)`"?$/.exec(raw ?? '')?.[1]
      if (body === undefined) return undefined
      const inner = readScript(body, isPs).items.filter(item => item.kind === 'simple')
      const only = inner.length === 1 && inner[0]!.kind === 'simple' ? inner[0]!.simple : undefined
      const first = programName(only?.words[0]?.text ?? '')
      return only && (first === 'echo' || first === 'printf') && !only.words.some(w => w.hasExpansion) ? printed(first, only.words.slice(1).map(w => w.text)) : undefined
    }
    // The body of a `<(…)` where a script's name would stand: what it prints is run.
    const substituted = (word: string | undefined): boolean => {
      if (word !== '<(…)') return false
      const text = printedBy(s?.words.find(w => w.raw?.startsWith('<('))?.raw)
      if (text !== undefined) nested(text)
      else blind.push('a process substitution')
      return true
    }
    for (let guard = 0; guard < 24 && argv.length; guard++) {
      const name = programName(argv[0]!)
      const args = argv.slice(1)
      if (isDynamic) break
      const before = argv
      // The new argv ends as the old one does, its first word maybe renamed
      // (`firebase-tools` to `firebase`): what stood before it was consumed.
      const next = (after: string[]) => {
        consume(before.slice(0, Math.max(0, before.length - after.length)))
        argv = after
      }

      // Shell state that later parts of the same command see.
      if (name === 'cd' || name === 'pushd') {
        // It only changes the folder: a word it is given (`cd deploy`) runs nothing.
        consume(argv)
        state.dir = moved(dir, args.find(a => !a.startsWith('-') || a === '-'))
        return
      }
      if (name === 'export' || name === 'declare' || name === 'typeset' || name === 'local' || name === 'readonly') {
        const isExport = name === 'export' || args.some(a => /^-[a-zA-Z]*x/.test(a))
        for (const a of args) {
          if (a.startsWith('-')) continue
          const key = isEnvAssignment(a) ? a.slice(0, a.indexOf('=')) : a
          // The name runs nothing: `export DEPLOY_ENV=staging`.
          values.push(key)
          if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
            // `export $(grep -v '^#' .env.production | xargs)`: names and values the reader never sees.
            if (isExport) state.envFrom = [...(state.envFrom ?? []), 'variables it exports from a command']
            continue
          }
          if (isExport) (state.exported ??= new Set()).add(key)
          if (!isEnvAssignment(a)) {
            // `export NAME` hands on the value the shell has, if the command set one.
            if (isExport && state.env[key] !== undefined && !UNREAD_VALUE.test(state.env[key]!)) state.unreadEnv?.delete(key)
            continue
          }
          const value = a.slice(a.indexOf('=') + 1)
          state.env[key] = value
          values.push(value)
          if (UNREAD_VALUE.test(value) || !(isExport || state.exported?.has(key))) (state.unreadEnv ??= new Set()).add(key)
          else state.unreadEnv?.delete(key)
        }
        return
      }
      if (name === 'unset') {
        // What was set is gone, and the program falls back on something the reader can't see.
        consume(argv)
        for (const a of args) {
          if (a.startsWith('-')) continue
          delete state.env[a]
          ;(state.unreadEnv ??= new Set()).add(a)
        }
        return
      }
      if (name === 'set' && args.some(a => /^[-+][a-zA-Z]*a/.test(a) || a === 'allexport')) {
        // `set -a; . ./.env.production; set +a`: every variable set from here on is exported.
        state.isAllExported = !args.some(a => /^\+[a-zA-Z]*a/.test(a) || (a === '+o' && args.includes('allexport')))
        consume(argv)
        return
      }
      if (name === 'git') {
        // `git -c alias.x='!firebase deploy' x`: an alias the command gives itself and then runs.
        const aliased = gitAlias(args)
        if (aliased?.shell !== undefined) {
          consume(argv)
          nested(aliased.shell)
          return
        }
        if (aliased?.argv) {
          next(['git', ...aliased.argv])
          continue
        }
        const sub = args.findIndex(a => !a.startsWith('-'))
        const rest = sub >= 0 ? args.slice(sub + 1) : []
        if (args[sub] === 'switch') {
          const made = rest.findIndex(a => a === '-c' || a === '-C' || a === '--create')
          const to = made >= 0 ? rest[made + 1] : rest.find(a => !a.startsWith('-'))
          // `git switch "$1"`, `-`: a branch the reader can't know.
          if (to) state.branches = [to === '-' || /[$`]/.test(to) ? '?' : to]
        } else if (args[sub] === 'branch' && rest.some(a => /^-[a-zA-Z]*[mM]/.test(a) || a === '--move')) {
          // `git branch -m main` renames the branch it is on; with two names, the first one.
          const named = rest.filter(a => !a.startsWith('-'))
          const to = named.at(-1)
          if (to) state.branches = /[$`]/.test(to) ? ['?'] : named.length === 1 ? [to] : [to, ...(state.branches ?? [''])]
        } else if (args[sub] === 'checkout' && !rest.includes('--')) {
          // `git checkout X` is a branch, or a file left where it was: judge both.
          const made = rest.findIndex(a => a === '-b' || a === '-B' || a === '--orphan')
          const named = rest.filter(a => !a.startsWith('-') || a === '-')
          if (made >= 0 && rest[made + 1]) state.branches = [/[$`]/.test(rest[made + 1]!) ? '?' : rest[made + 1]!]
          else if (named.length === 1) state.branches = named[0] === '-' || /[$`]/.test(named[0]!) ? ['?'] : [named[0]!, ...(state.branches ?? [''])]
        }
      }

      // Variables before the program, and prefixes that only change how it runs.
      if (name === 'env' || name === 'cross-env') {
        let k = 0
        while (k < args.length) {
          const a = args[k]!
          if (isEnvAssignment(a)) {
            env[a.slice(0, a.indexOf('='))] = a.slice(a.indexOf('=') + 1)
            if (UNREAD_VALUE.test(a.slice(a.indexOf('=') + 1))) unreadEnv.add(a.slice(0, a.indexOf('=')))
            else unreadEnv.delete(a.slice(0, a.indexOf('=')))
          } else if (a === '-i' || a === '-' || a === '--ignore-environment') {
            // An emptied environment: nothing the session set reaches the program.
            for (const key of Object.keys(env)) delete env[key]
            loads('an emptied environment')
          } else if (a === '-u' || a === '--unset') {
            delete env[args[k + 1] ?? '']
            unreadEnv.add(args[k + 1] ?? '')
            k++
          } else if (a === '-C' || a === '--chdir') {
            dir = moved(dir, args[k + 1])
            k++
          } else if (a.startsWith('--chdir=')) dir = moved(dir, a.slice(8))
          else if (a === '-S' || a === '--split-string') {
            // `env -S "firebase deploy"` splits one word into a command.
            consume([argv[0]!, ...args.slice(0, k + 1)])
            nested(args.slice(k + 1).join(' '))
            return
          } else if (a === '--') {
            k++
            break
          } else if (!a.startsWith('-')) break
          k++
        }
        next(args.slice(k))
        // `env "$TOOL" deploy`: the program is a variable the reader can't know.
        if (argv[0] !== undefined && /^\$|^\$\{|`/.test(argv[0])) isDynamic = true
        continue
      }
      if (name === 'script') {
        // util-linux: `script -c "command" [file]`, a shell string. BSD and macOS:
        // `script [flags] file command…`, the command after the file.
        const c = args.findIndex(a => /^-[a-zA-Z]*c$/.test(a) || a === '--command')
        const joined = args.find(a => a.startsWith('--command='))
        if ((c >= 0 && args[c + 1] !== undefined) || joined !== undefined) {
          consume(argv)
          nested(joined !== undefined ? joined.slice(10) : args[c + 1]!)
          return
        }
        let k = 0
        while (k < args.length && args[k]!.startsWith('-')) k += ['-t', '-F', '-T', '-I', '-O', '-B', '-E', '-m', '-o'].includes(args[k]!) ? 2 : 1
        if (k + 1 >= args.length) {
          consume(argv)
          return
        }
        next(args.slice(k + 1))
        continue
      }
      // `cmake -E env|time|chdir … <command>` starts the command; so does sqlite3's `.shell`.
      if (name === 'cmake' && args[0] === '-E' && ['env', 'time', 'chdir'].includes(args[1] ?? '')) {
        let k = 2
        if (args[1] === 'chdir') dir = moved(dir, args[k++])
        while (args[1] === 'env' && k < args.length && (isEnvAssignment(args[k]!) || args[k]!.startsWith('--'))) {
          const a = args[k++]!
          const gone = a.startsWith('--unset=') ? a.slice(8) : undefined
          if (gone !== undefined) {
            delete env[gone]
            unreadEnv.add(gone)
          } else if (isEnvAssignment(a)) {
            env[a.slice(0, a.indexOf('='))] = a.slice(a.indexOf('=') + 1)
            unreadEnv.delete(a.slice(0, a.indexOf('=')))
          }
        }
        next(args.slice(k))
        continue
      }
      if (name === 'sqlite3') {
        // Its dot commands, in its words, on its stdin, and in a file the same
        // command wrote and hands it (`< run.sql`, `.read run.sql`): `.shell` and
        // `.system` run what follows them.
        const texts = [...args, ...(s?.stdin ?? [])]
        const dots = texts.flatMap(sqliteDots)
        for (const file of [...(s?.inputFiles ?? []), ...dots.filter(d => d.name === 'read').map(d => d.rest.trim())]) {
          const text = written.get(base(file))
          if (text === undefined) continue
          ran.add(base(file))
          dots.push(...sqliteDots(text))
        }
        // What stands on its stdin is read by it, not kept as data; what a pipe hands it, the reader can't see.
        if (s && (s.pipeFrom || s.stdin.some(text => sqliteDots(text).some(d => !d.isHarmless)))) readStdin.add(s)
        if (s?.pipeFrom) piped(text => sqliteDots(text).filter(d => d.runs).map(d => d.rest).join('\n'))
        for (const dot of dots) if (dot.runs) nested(dot.rest)
      }
      if (name === 'cmd') {
        // `cmd /c "gcloud run deploy …"`: Windows' own shell runs the string.
        const c = args.findIndex(a => /^\/[ck]$/i.test(a))
        if (c >= 0 && c + 1 < args.length) {
          consume([argv[0]!, ...args.slice(0, c + 1)])
          nested(args.slice(c + 1).join(' '))
          return
        }
      }
      if (isPs && (name === 'start-process' || name === 'saps' || name === 'start')) {
        // `Start-Process firebase -ArgumentList "deploy" -Wait` runs the program with those words.
        let file: string | undefined
        const list: string[] = []
        const own = ['-workingdirectory', '-verb', '-windowstyle', '-credential', '-redirectstandardoutput', '-redirectstandarderror', '-redirectstandardinput']
        for (let k = 0; k < args.length; k++) {
          const a = args[k]!
          const lower = a.toLowerCase()
          if (lower === '-filepath') file = args[++k]
          else if (lower === '-argumentlist' || lower === '-args') while (args[k + 1] !== undefined && !args[k + 1]!.startsWith('-')) list.push(args[++k]!)
          else if (own.includes(lower)) k++
          else if (lower.startsWith('-')) continue
          else if (file === undefined) file = a
          else list.push(a)
        }
        if (file !== undefined) {
          consume([argv[0]!])
          // One string may hold several words, and a list is written with commas.
          argv = [file, ...list.flatMap(word => word.split(/[\s,]+/).filter(Boolean))]
          continue
        }
      }
      const prefix = PREFIXES[name]
      if (prefix) {
        // `command -v vercel` only looks the program up.
        if (name === 'command' && (args[0] === '-v' || args[0] === '-V')) {
          consume(argv)
          return
        }
        let k = 0
        while (k < args.length && args[k]!.startsWith('-')) {
          if (args[k] === '--') {
            k++
            break
          }
          if (prefix.values.includes(args[k]!)) k++
          k++
        }
        if (name === 'dotenv' || name === 'env-cmd') {
          // A file of variables the cockpit never reads: `.env` where none is named.
          const named = args.slice(0, k).flatMap((a, j) => (['-e', '-f', '--file', '-c', '-r', '--rc-file'].includes(a) && args[j + 1] !== undefined ? [args[j + 1]!] : /^(?:-e|-f|--file)=/.test(a) ? [a.slice(a.indexOf('=') + 1)] : []))
          loads(named.length ? named.join(' ') : '.env')
          // python-dotenv's own form: `dotenv -f .env.production run alembic upgrade head`.
          if (name === 'dotenv' && args[k] === 'run') k++
        }
        while (name === 'cross-env' && k < args.length && isEnvAssignment(args[k]!)) {
          env[args[k]!.slice(0, args[k]!.indexOf('='))] = args[k]!.slice(args[k]!.indexOf('=') + 1)
          k++
        }
        if (prefix.then === 'duration' && k < args.length) k++
        next(args.slice(k))
        if (argv[0] !== undefined && /^\$|^\$\{|`/.test(argv[0])) isDynamic = true
        continue
      }
      if (name === 'watch') {
        // watch runs its words, joined, through sh -c.
        let k = 0
        while (k < args.length && args[k]!.startsWith('-')) k += args[k] === '-n' || args[k] === '--interval' ? 2 : 1
        consume([argv[0]!, ...args.slice(0, k)])
        nested(args.slice(k).join(' '))
        return
      }
      if (name === 'xargs') {
        let k = 0
        const values = ['-I', '-L', '-n', '-P', '-s', '-d', '-E', '-a', '--max-args', '--max-procs', '--delimiter', '--arg-file', '--max-lines']
        while (k < args.length && args[k]!.startsWith('-')) k += values.includes(args[k]!) ? 2 : 1
        next(args.slice(k))
        hasHiddenArgs = true
        // What it reads on stdin becomes words of the command: `echo deploy | xargs firebase`.
        // A program that only reads those words (`xargs grep`) runs none of them.
        // One that can also run them (awk's `system("{}")`, sed's `e`) is judged by its script, below.
        if (!READS_WORDS.has(programName(argv[0] ?? ''))) feeders()
        if (argv[0] !== undefined && /^\$|^\{\}$/.test(argv[0])) isDynamic = true
        continue
      }
      if (name === 'find') {
        // Every -exec runs a command of its own.
        const runs: string[][] = []
        for (let k = 0; k < args.length; k++) {
          if (!['-exec', '-execdir', '-ok', '-okdir'].includes(args[k]!)) continue
          let end = k + 1
          while (end < args.length && args[end] !== ';' && args[end] !== '+') end++
          runs.push(args.slice(k + 1, end))
          k = end
        }
        if (!runs.length) break
        consume([argv[0]!, ...args.slice(0, args.findIndex(a => ['-exec', '-execdir', '-ok', '-okdir'].includes(a)))])
        for (const run of runs) unwrap(run, false, env, { ...state, dir }, undefined, depth + 1, hasSubstitution)
        return
      }
      if (name === 'concurrently' || name === 'parallel') {
        // Each argument is a shell command of its own.
        const values = ['-n', '--names', '-c', '--prefix-colors', '-p', '--prefix', '-s', '--success', '--restart-tries', '-m', '--max-processes', '-j', '--jobs']
        for (let k = 0; k < args.length; k++) {
          if (values.includes(args[k]!)) {
            consume([args[k]!, args[k + 1] ?? ''])
            k++
          }
          else if (!args[k]!.startsWith('-') && args[k] !== ':::') nested(args[k]!)
          else consume([args[k]!])
        }
        return
      }
      if (name === 'ssh') {
        // `ssh host "…"`: the command runs on another machine, as its shell reads it.
        const values = new Set('-b -c -D -E -e -F -I -i -J -L -l -m -O -o -p -Q -R -S -W -w -B'.split(' '))
        let k = 0
        while (k < args.length && args[k]!.startsWith('-')) k += values.has(args[k]!) ? 2 : 1
        const remote = args.slice(k + 1).join(' ')
        // `ssh -L 5432:prod-db:5432 bastion` carries another machine's port to this one.
        if (args.slice(0, k).some(a => /^-[a-zA-Z]*[LD]/.test(a))) state.hasTunnel = true
        consume([argv[0]!, ...args.slice(0, k + 1)])
        if (remote) walk(remote, { env: {}, dir: null, isElsewhere: true, where: 'on another machine' }, depth + 1)
        return
      }

      // Nested shells: the string they run is read as a command of its own.
      if (SHELLS.has(name)) {
        const c = args.findIndex(a => /^-[a-z]*c[a-z]*$/i.test(a) || a === '-Command' || a === '-command')
        if (c >= 0 && args[c + 1] !== undefined) {
          consume([argv[0]!, ...args.slice(0, c + 1), ...args.slice(c + 2)])
          // What `pwsh -c` is handed is PowerShell's own text, whatever shell hands it over.
          nested(args[c + 1]!, isPs || name === 'pwsh' || name === 'powershell')
          return
        }
        // `bash -n scripts/deploy.sh` only checks the syntax: nothing runs.
        const options = args.slice(0, Math.max(0, args.findIndex(a => !a.startsWith('-') && !a.startsWith('+'))) || (args.every(a => a.startsWith('-') || a.startsWith('+')) ? args.length : 0))
        if (options.some(a => /^-[a-zA-Z]*n[a-zA-Z]*$/.test(a) && !/c/.test(a)) && !isPs && name !== 'fish' && name !== 'pwsh' && name !== 'powershell') {
          consume(argv)
          return
        }
        // Options with a value of their own: `bash -o pipefail script.sh`.
        let k = 0
        while (k < args.length && (args[k]!.startsWith('-') || args[k]!.startsWith('+'))) k += ['-o', '+o', '-O', '+O', '--rcfile', '--init-file'].includes(args[k]!) ? 2 : 1
        const script = args[k]
        // `bash <(echo '…')` runs what the substitution prints.
        if (substituted(script)) {
          consume(argv)
          return
        }
        if (script !== undefined && script !== '/dev/stdin' && script !== '-') {
          // `bash scripts/deploy.sh`: the script is the program.
          isShellRead = true
          next(args.slice(k))
          continue
        }
        // A shell reading its stdin: a heredoc, a here-string, a file, or what's piped in.
        consume(argv)
        stdinRuns()
        return
      }
      if (name === 'eval' || (isPs && (name === 'iex' || name === 'invoke-expression'))) {
        consume([argv[0]!])
        // `eval "$(echo 'firebase deploy')"`: what the substitution prints, where its words say.
        const words = s && s.words.length === argv.length ? s.words.slice(1).map(w => printedBy(w.raw) ?? expand(w, env).text) : args
        const said = words.filter(a => !/^-command$/i.test(a))
        // PowerShell's `'firebase deploy' | iex` evaluates what the pipe hands it.
        if (said.length) nested(said.join(' '))
        else if (name !== 'eval') {
          const from = s?.pipeFrom
          if (from && !from.pipeFrom && from.words.length && !from.words.some(w => w.hasExpansion)) {
            feeders()
            const first = programName(from.words[0]!.text)
            nested((first === 'write-output' || first === 'echo' ? from.words.slice(1) : from.words).map(w => w.text).join(' '))
          } else piped()
        }
        return
      }
      if (name === 'source' || name === '.') {
        if (substituted(args[0])) {
          consume(argv)
          return
        }
        if (args[0] === '/dev/stdin') {
          consume(argv)
          stdinRuns()
          return
        }
        isShellRead = true
        // What it sets stays set for the rest of the line, and the cockpit reads no such file.
        if (args[0] !== undefined && !SOURCED_FOR_THE_SHELL.test(args[0])) {
          state.envFrom = [...(state.envFrom ?? []), args[0].slice(args[0].lastIndexOf('/') + 1)]
          envFrom = state.envFrom
        }
        next(args)
        continue
      }
      // Others that run what they read: `at` and `batch` later, `crontab -` on a
      // schedule, `make -f -` as a makefile.
      if (name === 'at' || name === 'batch') {
        consume(argv)
        stdinRuns()
        return
      }
      if (name === 'crontab' && (args.includes('-') || (!args.some(a => !a.startsWith('-')) && !args.some(a => /^-[lre]$/.test(a))))) {
        consume(argv)
        stdinRuns(cronCommands)
        return
      }
      if (name === 'make' || name === 'gmake') {
        const f = args.findIndex(a => a === '-f' || a === '--file' || a === '--makefile')
        const file = f >= 0 ? args[f + 1] : args.find(a => /^--(?:file|makefile)=/.test(a))?.replace(/^[^=]*=/, '') ?? args.find(a => /^-f.+/.test(a))?.slice(2)
        if (file === '-' || file === '/dev/stdin') {
          consume(argv)
          // Its comments run nothing; whatever else the reader leaves out of a
          // makefile is accounted for by no one, and asks if it names an act.
          stdinRuns(text => {
            const file = makeCommands(text)
            comments.push(...file.comments)
            return file.commands
          })
          return
        }
      }
      if (AWKS.has(name) || SEDS.has(name)) {
        // awk's `system()` and pipes, sed's `e`: the commands the script names are
        // read as commands; one it builds as it runs (`system($0)`, `sed e`) is
        // text the reader can't follow, and so is any script xargs fills in.
        const runs = scriptRuns(name, args, file => {
          // A script the same command wrote is read; it ran, so its heredoc is no data.
          const text = written.get(base(file))
          if (text !== undefined) ran.add(base(file))
          return text
        })
        if (runs) {
          if (!runs.isAll) feeders()
          if (!runs.isAll || hasHiddenArgs) blind.push(`${name}'s script`)
          for (const command of runs.commands) nested(command)
        }
        break
      }

      // Runners that start another program.
      const runner = runnerArgs(name, args)
      if (runner) {
        if (runner.loads) loads(runner.loads)
        if (runner.shell !== undefined) {
          if (runner.dir !== undefined) dir = moved(dir, runner.dir)
          if (runner.isElsewhere) walk(runner.shell, { env: {}, dir: null, isElsewhere: true, where: runner.where ?? 'elsewhere', app: runner.app }, depth + 1)
          else nested(runner.shell)
          return
        }
        if (runner.dir !== undefined) dir = moved(dir, runner.dir)
        // In a container, on a dyno or with a platform's variables, the ones set
        // in front of the runner are the runner's own: only what it passes in counts.
        if (runner.isElsewhere) for (const key of Object.keys(env)) delete env[key]
        if (runner.env) Object.assign(env, runner.env)
        if (runner.isElsewhere) {
          isElsewhere = true
          where = runner.where ?? 'elsewhere'
          app = runner.app
          dir = null
        }
        next(runner.argv)
        if (runner.took) taken.push(...runner.took)
        if (argv[0] !== undefined && /^\$|^\$\{|`/.test(argv[0])) isDynamic = true
        continue
      }
      if (name === 'git') {
        const c = gitDir(args, env)
        if (c !== undefined) dir = moved(dir, c)
      }
      break
    }
    if (argv.length) emit(argv, isDynamic, env, { ...state, dir, isElsewhere, where, app, envFrom }, hasHiddenArgs, s, hasSubstitution, depth, taken.join(' '), unreadEnv, state, isShellRead)
  }

  try {
    walk(typeof command === 'string' ? command : '', { env: {}, dir: '' }, 0)
  } catch {
    isUnsure = true
  }

  // A heredoc is data when nothing reads it as code: not a shell or an
  // interpreter, not piped into one, nothing in it substituted, and no file it
  // wrote run afterwards.
  const data: Data[] = []
  for (const h of heredocs) {
    if (SHELLS.has(h.program) || readStdin.has(h.simple)) continue
    if (INTERPRETERS.has(h.program)) {
      code.push({ program: h.program, text: h.text })
      continue
    }
    const isPiped = (bySimple.get(h.simple) ?? []).some(c => c.isPipedToShell)
    const isRun = h.files.some(file => ran.has(file))
    if (!isPiped && !isRun && (h.isQuoted || !/\$\(|`/.test(h.text))) data.push({ text: h.text })
  }
  return { calls, isUnsure, comments, data, code, lists, functions, values, files, wrappers, blind, fetched }
}

/**
 * The folder of the repository git works on, relative to where it started: its
 * `-C`s, then `--git-dir` (or `GIT_DIR=`), which is where git finds the
 * repository. `--work-tree` only says where its files are checked out.
 */
export function gitDir(args: readonly string[], env: Readonly<Record<string, string>> = {}): string | undefined {
  let dir: string | undefined
  let repo: string | undefined = env.GIT_DIR
  for (let k = 0; k < args.length; k++) {
    const a = args[k]!
    if (a === '-C') {
      dir = dir === undefined || (args[k + 1] ?? '').startsWith('/') ? args[k + 1] : `${dir}/${args[k + 1]}`
      k++
    } else if (a === '--git-dir') {
      repo = args[k + 1]
      k++
    } else if (a.startsWith('--git-dir=')) repo = a.slice(10)
    else if (a === '-c' || a === '--namespace' || a === '--work-tree' || a === '--exec-path' || a === '--config-env') k++
    else if (!a.startsWith('-')) break
  }
  if (repo) {
    // `../site/.git` is the repository in `../site`; a bare one is its own folder.
    const to = repo.replace(/(^|\/)\.git\/?$/, '') || '.'
    dir = dir === undefined || to.startsWith('/') || to.startsWith('~') ? to : `${dir}/${to}`
  }
  return dir
}

// `git -c alias.x=… x`: the alias the command sets and runs, as a shell line (`!…`) or as git's own words.
function gitAlias(args: readonly string[]): { shell?: string; argv?: string[] } | undefined {
  const aliases = new Map<string, string>()
  let k = 0
  for (; k < args.length; k++) {
    const a = args[k]!
    if (a === '-c') {
      const m = /^alias\.([^=]+)=([\s\S]*)$/i.exec(args[k + 1] ?? '')
      if (m) aliases.set(m[1]!.toLowerCase(), m[2]!)
      k++
    } else if (a === '-C' || a === '--git-dir' || a === '--work-tree' || a === '--namespace' || a === '--exec-path' || a === '--config-env') k++
    else if (!a.startsWith('-')) break
  }
  const value = aliases.get((args[k] ?? '').toLowerCase())
  if (value === undefined) return undefined
  if (value.startsWith('!')) return { shell: `${value.slice(1)} ${args.slice(k + 1).join(' ')}`.trim() }
  return { argv: [...args.slice(0, k), ...value.split(/\s+/).filter(Boolean), ...args.slice(k + 1)] }
}

type Runner = {
  argv: string[]
  shell?: string
  dir?: string
  env?: Record<string, string>
  isElsewhere?: boolean
  where?: string
  app?: Call['app']
  /** A file or a secret manager it fills the environment from: `.env.production`, `doppler (prd)`. */
  loads?: string
  /** Words of its own that don't stand at the front: the package of `yarn workspace web deploy`. */
  took?: string[]
}

// The values of a runner's own options that say which environment it loads.
function loaded(args: readonly string[], until: number, names: readonly string[]): string[] {
  const out: string[] = []
  for (let j = 0; j < until; j++) {
    const a = args[j]!
    if (names.includes(a) && args[j + 1] !== undefined) out.push(args[j + 1]!)
    else {
      const eq = names.find(n => a.startsWith(`${n}=`))
      if (eq) out.push(a.slice(eq.length + 1))
    }
  }
  return out
}

const NODE_RUNNERS = new Set(['npm', 'pnpm', 'yarn', 'bun'])

// The index of the first word that is not one of the runner's own options.
function afterOptions(args: readonly string[], values: readonly string[], from = 0): number {
  let k = from
  while (k < args.length && args[k]!.startsWith('-')) {
    if (args[k] === '--') return k + 1
    k += values.includes(args[k]!) && !args[k]!.includes('=') ? 2 : 1
  }
  return k
}

// What a runner starts: the program and its arguments, or a shell string.
// A package manager's own subcommands (`npm publish`) are not runners. Only
// the runner's options before the program are its own: `npx firebase deploy
// -c x.json` passes `-c` to firebase.
function runnerArgs(name: string, args: readonly string[]): Runner | undefined {
  const optionValue = (k: number, ...names: string[]) => {
    for (let j = 0; j < k; j++) {
      if (names.includes(args[j]!)) return args[j + 1]
      const eq = names.find(n => args[j]!.startsWith(`${n}=`))
      if (eq) return args[j]!.slice(eq.length + 1)
    }
    return undefined
  }
  if (name === 'npx' || name === 'bunx' || name === 'pnpx') {
    const k = afterOptions(args, ['-p', '--package', '-c', '--call'])
    const call = optionValue(k, '-c', '--call')
    if (call !== undefined) return { argv: [], shell: call }
    if (k >= args.length) return undefined
    const files = loaded(args, k, ['--env-file'])
    return { argv: [packageBin(args[k]!), ...args.slice(k + 1)], ...(files.length ? { loads: files.join(' ') } : {}) }
  }
  if (NODE_RUNNERS.has(name)) {
    const values = ['--filter', '-F', '--dir', '-C', '--prefix', '-w', '--workspace', '--cwd', '--registry', '--userconfig']
    const k = afterOptions(args, values)
    const sub = args[k]
    const dir = optionValue(k, '-C', '--dir', '--prefix', '--cwd')
    if (sub === 'exec' || sub === 'x' || sub === 'dlx') {
      const j = afterOptions(args, ['-p', '--package', '-c', '--call'], k + 1)
      const call = args.slice(k + 1, j).findIndex(a => a === '-c' || a === '--call')
      if (call >= 0 && args[k + 2 + call] !== undefined) return { argv: [], shell: args[k + 2 + call] }
      if (j >= args.length) return undefined
      return { argv: [packageBin(args[j]!), ...args.slice(j + 1)], dir }
    }
    if (name === 'yarn' && sub === 'workspace') return { argv: ['yarn', ...args.slice(k + 2)], dir, took: args.slice(k + 1, k + 2) }
    // `yarn workspaces foreach -A npm publish`: yarn runs the rest in every workspace.
    if (name === 'yarn' && sub === 'workspaces' && args[k + 1] === 'foreach') {
      const j = afterOptions(args, ['-j', '--jobs', '--include', '--exclude', '--from', '--since'], k + 2)
      return j < args.length ? { argv: ['yarn', ...args.slice(j)], dir } : undefined
    }
    if (name === 'yarn' && sub === 'npm') return { argv: ['yarn', ...args.slice(k + 1)], dir }
    return undefined
  }
  if (name === 'uv') {
    // `uv --directory api run …`: uv's own options may come before the subcommand.
    const k = afterOptions(args, ['--directory', '--project', '--config-file', '--cache-dir', '--color', '--python', '-p'])
    const dir = optionValue(k, '--directory') ?? optionValue(k, '--project')
    if (args[k] === 'run') {
      const j = afterOptions(args, ['--with', '--python', '-p', '--package', '--env-file', '--directory', '--project', '--group', '--extra', '--index', '--default-index', '--index-url', '--with-requirements', '--only-group', '--no-group'], k + 1)
      const inner = args.slice(k + 1, j)
      const innerDir = inner.includes('--directory') ? inner[inner.indexOf('--directory') + 1] : inner.includes('--project') ? inner[inner.indexOf('--project') + 1] : undefined
      const files = loaded(args, j, ['--env-file'])
      return j < args.length ? { argv: args.slice(j), dir: innerDir ?? dir, ...(files.length ? { loads: files.join(' ') } : {}) } : undefined
    }
    if (args[k] === 'tool' && args[k + 1] === 'run') return uvx(args.slice(k + 2))
    return undefined
  }
  // `deno run -A npm:drizzle-kit push` starts that package's program.
  if (name === 'deno' && (args[0] === 'run' || args[0] === 'x')) {
    const k = afterOptions(args, ['-c', '--config', '--import-map', '--lock', '-L', '--log-level'], 1)
    const spec = args[k]
    // In deno the file is glued on with `=`; a bare `--env-file` loads `.env`.
    const files = args.slice(1, k).flatMap(a => (a === '--env-file' ? ['.env'] : a.startsWith('--env-file=') ? [a.slice(11)] : []))
    return spec?.startsWith('npm:') ? { argv: [packageBin(spec.slice(4).replace(/^\/+/, '')), ...args.slice(k + 1)], ...(files.length ? { loads: files.join(' ') } : {}) } : undefined
  }
  if (name === 'uvx') return uvx(args)
  if (name === 'pipx' && args[0] === 'run') return uvx(args.slice(1))
  if (['poetry', 'pipenv', 'hatch', 'pdm', 'rye'].includes(name)) {
    // `poetry -C api run …`, `pdm -p api run …`.
    const k = afterOptions(args, ['-C', '--directory', '-P', '--project', '-p', '-e', '--env'])
    if (args[k] !== 'run') return undefined
    const j = afterOptions(args, ['-e', '--env'], k + 1)
    const dir = optionValue(k, '-C', '--directory', '-P', '--project', '-p')
    return j < args.length ? { argv: args.slice(j), dir } : undefined
  }
  if (name === 'python') {
    const m = args.indexOf('-m')
    const c = args.indexOf('-c')
    if (m >= 0 && (c < 0 || m < c) && args[m + 1]) return { argv: [args[m + 1]!, ...args.slice(m + 2)] }
    // `python manage.py migrate`: the script is the program.
    const k = afterOptions(args, ['-W', '-X'])
    if (c < 0 && k < args.length) return { argv: args.slice(k) }
    return undefined
  }
  if (name === 'mise') {
    // mise's own options may stand before the verb: `mise -E production exec -- alembic upgrade head`.
    const values = ['-C', '--cd', '-E', '--env', '-j', '--jobs', '-t', '--tool', '-P', '--profile', '--log-level']
    const k = afterOptions(args, values)
    if (args[k] !== 'exec' && args[k] !== 'x') return undefined
    const dash = args.indexOf('--', k)
    const j = dash >= 0 ? dash + 1 : afterOptions(args, [...values, '-c', '--command'], k + 1)
    // `-E production` loads another environment than the one the session's record was written from.
    const environments = loaded(args, dash >= 0 ? dash : j, ['-E', '--env'])
    const dir = optionValue(dash >= 0 ? dash : j, '-C', '--cd')
    const command = optionValue(dash >= 0 ? dash : j, '-c', '--command')
    const extra = { ...(dir !== undefined ? { dir } : {}), ...(environments.length || dir !== undefined ? { loads: `mise (${[...environments, ...(dir !== undefined ? [dir] : [])].join(' ')})` } : {}) }
    if (command !== undefined) return { argv: [], shell: command, ...extra }
    // A tool's own version before the command is no command: `mise x node@20 -- …` has its `--`.
    return j < args.length && (dash >= 0 || !/@/.test(args[j]!)) ? { argv: args.slice(j), ...extra } : undefined
  }
  if ((name === 'doppler' || name === 'op' || name === 'infisical' || name === 'aws-vault' || name === 'dotenvx' || name === 'teller' || name === 'chamber') && (args[0] === 'run' || args[0] === 'exec')) {
    // Each fills the environment from somewhere the cockpit doesn't read; what it was told to load says which.
    const dash = args.indexOf('--')
    const told = args.slice(1, dash >= 0 ? dash : args.length).filter(a => a.startsWith('-') ? a.includes('=') : true).map(a => a.slice(a.indexOf('=') + 1))
    const loads = `${name}${told.length ? ` (${told.slice(0, 4).join(' ')})` : ''}`
    if (dash >= 0) return { argv: args.slice(dash + 1), loads }
    const c = args.findIndex(a => a === '--command')
    if (c >= 0 && args[c + 1] !== undefined) return { argv: [], shell: args[c + 1], loads }
    // `dotenvx run -f .env cmd`: the first word that isn't one of its options.
    const k = afterOptions(args, ['-f', '--env-file', '-fk', '--env-keys-file', '-e', '--env', '--convention', '-p', '--project', '-c', '--config'], 1)
    return k < args.length ? { argv: args.slice(k), loads: `${name} (${loaded(args, k, ['-f', '--env-file', '-e', '--env', '-p', '--project', '-c', '--config']).join(' ') || '.env'})` } : undefined
  }
  if (name === 'direnv' && args[0] === 'exec') return { argv: args.slice(2), dir: args[1], loads: `direnv (${args[1] ?? ''})` }
  // `firebase emulators:exec "firebase deploy"` runs its script as a command, and only
  // what the emulators serve is local: a deploy in it is real.
  if (name === 'firebase') {
    const at = args.indexOf('emulators:exec')
    const script = at >= 0 ? args.slice(at + 1).find((a, j, rest) => !a.startsWith('-') && !['--only', '--project', '-P', '--import', '--export-on-exit', '--config', '-c'].includes(rest[j - 1] ?? '')) : undefined
    if (script !== undefined) return { argv: [], shell: script }
  }
  // `railway run alembic upgrade head`: runs here with the service's variables,
  // its database's among them; `heroku run …` runs on one of the app's dynos.
  // Either way the target is the platform's, which the command doesn't say.
  if (name === 'railway' && args[0] === 'run') {
    const k = afterOptions(args, ['-s', '--service', '-e', '--environment', '-p', '--project'], 1)
    const environment = optionValue(k, '-e', '--environment')
    return k < args.length ? { argv: args.slice(k), isElsewhere: true, where: "with a Railway service's variables", ...(environment && !/[$`]/.test(environment) ? { app: { kind: 'Railway environment', name: environment } } : {}) } : undefined
  }
  // `gcloud compute ssh vm --command "alembic upgrade head"` runs the string on that machine.
  if (name === 'gcloud' && args.includes('ssh')) {
    const command = optionValue(args.length, '--command')
    return command !== undefined ? { argv: [], shell: command, isElsewhere: true, where: 'on a Compute Engine machine' } : undefined
  }
  // `fly ssh console -C "alembic upgrade head"` runs the string on one of the app's machines.
  if (name === 'fly' && args[0] === 'ssh' && args[1] === 'console') {
    const command = optionValue(args.length, '-C', '--command')
    const named = optionValue(args.length, '-a', '--app')
    return command !== undefined ? { argv: [], shell: command, isElsewhere: true, where: 'on a Fly.io machine', ...(named && !/[$`]/.test(named) ? { app: { kind: 'Fly.io app', name: named } } : {}) } : undefined
  }
  if (name === 'heroku' && (args[0] === 'run' || args[0] === 'run:detached' || args[0] === 'run:inside')) {
    const k = afterOptions(args, ['-a', '--app', '-r', '--remote', '-s', '--size', '-e', '--env', '--type'], 1)
    const named = optionValue(k, '-a', '--app')
    return k < args.length ? { argv: args.slice(k), isElsewhere: true, where: 'on a Heroku dyno', ...(named && !/[$`]/.test(named) ? { app: { kind: 'Heroku app', name: named } } : {}) } : undefined
  }
  return containerArgs(name, args)
}

function uvx(args: readonly string[]): Runner | undefined {
  const k = afterOptions(args, ['--from', '--with', '--python', '-p', '--index', '--with-requirements'])
  if (k >= args.length) return undefined
  return { argv: [packageBin(args[k]!.replace(/[=<>~!].*$/, '')), ...args.slice(k + 1)] }
}

// Options of `docker run`, `docker exec` and `compose run` that take a value.
const CONTAINER_VALUES = new Set(
  '-e --env --env-file -w --workdir -u --user --name -v --volume -p --publish --network --net --entrypoint -l --label --platform --mount --cpus -m --memory --restart --hostname -h --add-host --dns --device --gpus --pull --log-driver --log-opt --ulimit --cap-add --cap-drop --security-opt --tmpfs --ipc --pid --shm-size --index -c --container -n --namespace --context -f --file --project-name --profile -H --host --config --log-level --kubeconfig --cluster --as --project-directory -s --server --token --request-timeout'.split(' '),
)

// A command run inside a container or on a pod: `docker compose run api
// alembic upgrade head`, `kubectl exec deploy/api -- npx prisma migrate deploy`.
// Its environment is the container's, which only its `-e` flags tell.
function containerArgs(name: string, args: readonly string[]): Runner | undefined {
  let rest = [...args]
  // The program's own options stand before the verb: `docker --context prod compose run …`,
  // `kubectl -n prod exec api -- …`.
  const skipOptions = () => {
    while (rest[0]?.startsWith('-') && rest[0] !== '--') rest = rest.slice(CONTAINER_VALUES.has(rest[0]) && !rest[0].includes('=') ? 2 : 1)
  }
  if (name === 'docker' || name === 'podman') {
    // `docker compose -f x.yml run …`: the compose file and project are options too.
    skipOptions()
    if (rest[0] === 'compose') rest = rest.slice(1)
    skipOptions()
  } else if (name !== 'docker-compose' && name !== 'kubectl' && name !== 'oc') return undefined
  else skipOptions()
  const verb = rest[0]
  if (verb !== 'run' && verb !== 'exec') return undefined
  const env: Record<string, string> = {}
  let k = 1
  while (k < rest.length && rest[k]!.startsWith('-')) {
    const a = rest[k]!
    if (a === '--') break
    const value = a.startsWith('--env=') ? a.slice(6) : a === '-e' || a === '--env' ? rest[k + 1] : undefined
    if (value && /^[A-Za-z_][A-Za-z0-9_]*=/.test(value)) env[value.slice(0, value.indexOf('='))] = value.slice(value.indexOf('=') + 1)
    k += CONTAINER_VALUES.has(a) ? 2 : 1
  }
  // kubectl's command comes after `--`; docker's after the image, service or container.
  if (name === 'kubectl' || name === 'oc') {
    const dash = rest.indexOf('--')
    return dash >= 0 && dash + 1 < rest.length ? { argv: rest.slice(dash + 1), env, isElsewhere: true, where: 'on a Kubernetes pod' } : undefined
  }
  if (rest[k] === '--') k++
  const command = rest.slice(k + 1)
  return command.length ? { argv: command, env, isElsewhere: true, where: 'inside a container' } : undefined
}
