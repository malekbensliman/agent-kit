// Secrets out of a shell command before it is drawn or written down. Pure, and
// one pass over the text for each rule, so a command of any length masks in
// linear time and a masked command masks to itself.
//
// The command is read as the shell reads it, quotes included, so `a=b` inside
// a commit message is text while `API_KEY="a b"` is an assignment. What a
// shell will run as a command (`bash -c "…"`, `ssh host …`, `$(…)`,
// backticks) is read as a command too, however deep it sits. What is masked
// becomes `…`; the rest of the command stays as it was written.
import { coverTokens } from '../shared/secrets'
import { visible } from './visible'

// ── the shell's words ─────────────────────────────────────────────────────────

export type Quote = '' | "'" | '"' | "$'"

/** One run of a word in one quoting: `"a b"` is a double-quoted piece, open when its quote never closes. */
export type Piece = { start: number; end: number; quote: Quote; isOpen?: true }

type Word = Extract<Token, { kind: 'word' }>

export type Token =
  | {
      kind: 'word'
      start: number
      end: number
      pieces: Piece[]
      /** The word as the shell hands it on: quotes gone, escapes applied. */
      text: string
      /** What `$(…)` and backticks in it hold, as commands of their own. */
      subs: [number, number][]
      /** The lines of the heredoc this word opens, when it names one that closes. */
      heredoc?: [number, number]
    }
  | { kind: 'op'; start: number; end: number; op: string }

const SPACE = new Set([' ', '\t', '\r'])
const CONTROL = new Set([';', '&', '|', '(', ')', '\n'])

// Redirections, longest first: `2>&1` is one, so its `&` sends nothing to the
// background.
const REDIRECT = /^(?:\d*(?:>>|>&|>\||<<<|<<|<&|<>|>|<)|&>>|&>)/

/** How many characters a line that goes on (`\` then a line end) takes at `i`, or 0. */
const continuation = (command: string, i: number) =>
  command[i] !== '\\' ? 0 : command[i + 1] === '\n' ? 2 : command[i + 1] === '\r' && command[i + 2] === '\n' ? 3 : 0

/** The end of the `$(…)` opening at `i`, its parentheses counted, or the end of the text. */
function substitutionEnd(command: string, i: number): number {
  let depth = 0
  for (let j = i + 1; j < command.length; j++) {
    if (command[j] === '(') depth += 1
    else if (command[j] === ')' && --depth === 0) return j
  }
  return command.length
}

/** Where the line at `i` ends: at its line end, or the end of the text. */
const lineEnd = (command: string, i: number) => {
  const end = command.indexOf('\n', i)
  return end < 0 ? command.length : end
}

/**
 * The command's words and operators, as a POSIX shell splits them. A quote
 * left open runs to the end; `$(…)` and backticks stay inside their word; a
 * line that goes on (`\` and a line end) joins the next. A heredoc's lines give
 * no words, so a quote in them opens nothing: they go with the word that
 * names their end.
 */
export function shellTokens(command: string): Token[] {
  const out: Token[] = []
  const n = command.length
  // The heredocs a line opens, whose lines start after it: `cat <<A <<-B`.
  let heredocs: { opener: Word; word: string; isTabbed: boolean }[] = []
  // One that never closes is read as shell, and after it no other is looked
  // for: each search runs to the end of the text.
  let canClose = true
  let i = 0
  while (i < n) {
    const c = command[i]!
    const joined = continuation(command, i)
    if (joined) {
      i += joined
      continue
    }
    if (SPACE.has(c)) {
      i += 1
      continue
    }
    if (c === '#' && (i === 0 || SPACE.has(command[i - 1]!) || command[i - 1] === '\n')) {
      // A comment runs to the end of its line.
      const end = command.indexOf('\n', i)
      i = end < 0 ? n : end
      continue
    }
    const redirect = REDIRECT.exec(command.slice(i, i + 5))
    if (redirect) {
      out.push({ kind: 'op', start: i, end: i + redirect[0].length, op: redirect[0] })
      i += redirect[0].length
      continue
    }
    if (CONTROL.has(c)) {
      const two = command.slice(i, i + 2)
      const op = two === '&&' || two === '||' || two === '|&' || two === ';;' ? two : c
      out.push({ kind: 'op', start: i, end: i + op.length, op })
      i += op.length
      if (c !== '\n' || !heredocs.length) continue
      for (const { opener, word, isTabbed } of canClose ? heredocs : []) {
        let line = i
        while (line < n && !opener.heredoc) {
          const end = lineEnd(command, line)
          const text = command.slice(isTabbed ? line + (/^\t*/.exec(command.slice(line, end))?.[0].length ?? 0) : line, end)
          if (text === word || text === `${word}\r`) opener.heredoc = [i, line]
          line = Math.min(n, end + 1)
        }
        canClose = opener.heredoc !== undefined
        if (!canClose) break
        i = line
      }
      heredocs = []
      continue
    }
    // A word: pieces until unquoted space or an operator.
    const start = i
    const pieces: Piece[] = []
    const subs: [number, number][] = []
    let text = ''
    let bare = -1
    const closeBare = (at: number) => {
      if (bare >= 0) pieces.push({ start: bare, end: at, quote: '' })
      bare = -1
    }
    while (i < n) {
      const ch = command[i]!
      const join = continuation(command, i)
      if (join) {
        i += join
        continue
      }
      if (SPACE.has(ch) || CONTROL.has(ch) || ch === '<' || ch === '>') break
      if (ch === "'" || ch === '"' || (ch === '$' && command[i + 1] === "'")) {
        closeBare(i)
        const quote: Quote = ch === '$' ? "$'" : ch
        const from = i
        i += quote.length
        const close = quote === '"' ? '"' : "'"
        const piece: Piece = { start: from, end: n, quote, isOpen: true }
        while (i < n && command[i] !== close) {
          const inner = quote === '"' ? continuation(command, i) : 0
          if (inner) i += inner
          else if (command[i] === '\\' && quote !== "'" && i + 1 < n) {
            text += command[i + 1]
            i += 2
          } else if (quote === '"' && command[i] === '$' && command[i + 1] === '(') {
            // A substitution in double quotes is a command of its own; a quote in it closes nothing.
            const end = substitutionEnd(command, i)
            subs.push([i + 2, end])
            text += command.slice(i, end + 1)
            i = Math.min(n, end + 1)
          } else if (quote === '"' && command[i] === '`') {
            const end = command.indexOf('`', i + 1)
            const to = end < 0 ? n : end
            subs.push([i + 1, to])
            text += command.slice(i, to + 1)
            i = Math.min(n, to + 1)
          } else {
            text += command[i]
            i += 1
          }
        }
        if (i < n) {
          delete piece.isOpen
          piece.end = i + 1
        }
        i = piece.end
        pieces.push(piece)
        continue
      }
      if (bare < 0) bare = i
      if (ch === '\\' && i + 1 < n) {
        text += command[i + 1]
        i += 2
      } else if (ch === '$' && command[i + 1] === '(') {
        // A command substitution is one part of its word, however it nests.
        const end = substitutionEnd(command, i)
        subs.push([i + 2, end])
        text += command.slice(i, end + 1)
        i = Math.min(n, end + 1)
      } else if (ch === '`') {
        const close = command.indexOf('`', i + 1)
        const to = close < 0 ? n : close
        subs.push([i + 1, to])
        text += command.slice(i, to + 1)
        i = Math.min(n, to + 1)
      } else {
        text += ch
        i += 1
      }
    }
    closeBare(i)
    const word: Word = { kind: 'word', start, end: i, pieces, text, subs }
    const before = out.at(-1)
    if (before?.kind === 'op' && /(?<!<)<<$/.test(before.op)) {
      const isTabbed = before.end === start && text.startsWith('-')
      heredocs.push({ opener: word, word: isTabbed ? text.slice(1) : text, isTabbed })
    }
    out.push(word)
  }
  return out
}

// ── names that hold secrets ─────────────────────────────────────────────────────

// The last part of a name says what it holds: `client_secret`, `--api-key`,
// `accessToken`, `X-Amz-Signature`. `max_tokens` holds a number.
const SECRET_PARTS = new Set([
  'password', 'passwd', 'pwd', 'pw', 'pass', 'passphrase', 'secret', 'token', 'key', 'apikey',
  'auth', 'authorization', 'credential', 'credentials', 'cookie', 'signature', 'sig', 'bearer',
])

/** The parts of a name: split at anything but a letter or digit, and at camelCase. */
export const nameParts = (name: string) =>
  name
    .split(/[^A-Za-z0-9]+/)
    .flatMap(part => part.split(/(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/))
    .filter(Boolean)
    .map(part => part.toLowerCase())

export function isSecretName(name: string): boolean {
  const parts = nameParts(name)
  const last = parts.at(-1)
  return last !== undefined && (SECRET_PARTS.has(last) || (parts.length > 1 && SECRET_PARTS.has(parts.slice(-2).join(''))))
}

/** A name for many secrets, `passwords` or `apiKeys`: its value is a list of them. */
const isSecretsName = (name: string) => /[a-z]s$/i.test(name) && isSecretName(name.slice(0, -1))

// ── what holds no secret ────────────────────────────────────────────────────────
// A value that only says where a secret is kept stays, as the gate's redactor
// leaves it: `$NAME`, `${NAME}`, a secret manager's reference, and Google's and
// AWS's names for a secret. It is the word that matters in "Permission denied
// on secret: projects/…".

const REFERENCES = [
  /^(?:op|vault|bws|doppler|infisical|sm|gcpsm|awssm|azkv|akv|secret|secrets):\/\/[\w.-][\w./#:-]*$/i,
  /^projects\/[\w-]+\/secrets\/[\w.-]+(?:\/versions\/[\w-]+)?$/,
  /^arn:aws[\w-]*:(?:secretsmanager|ssm|kms):[\w:/.+=@-]*$/,
]
// A variable the shell fills in. In single quotes, where it fills nothing in,
// the same characters are the value itself.
const VARIABLE = /^\$(?:[A-Z_][A-Z0-9_]*|[a-z_][a-z0-9_]*|\{[A-Za-z_][A-Za-z0-9_]*\})$/

// The words of an authorization scheme, which carry the credential after them.
const SCHEME_WORD = /^(?:Bearer|Basic|Digest|Token|token|bearer|basic)(?:\\?[ \t])*/
// A constant's name that itself says secret: where one is kept, as in
// "missing required secret: STRIPE_KEY", and not one.
const CONSTANT = /^[A-Z]+(?:_[A-Z]+)+$/
const PARSED = new Set(['punc', 'name', 'string', 'num', 'eof', 'keyword', 'operator'])

/** A value with its quotes and any scheme word taken off. */
function unwrapped(value: string): string {
  let v = value.trim()
  if (v.length >= 2 && (v[0] === '"' || v[0] === "'") && v.at(-1) === v[0]) v = v.slice(1, -1)
  else if (v[0] === '"' || v[0] === "'") v = v.slice(1)
  return v.replace(SCHEME_WORD, '').trim()
}

/** Puts `[from, to)` among the spans to mask, unless what it holds is nothing or only a reference. */
function pushValue(command: string, spans: Span[], from: number, to: number) {
  if (to <= from) return
  // A reference is short: a long value is not one, and isn't read again to say so.
  const value = to - from > 300 ? undefined : unwrapped(command.slice(from, to))
  if (value === undefined) spans.push([from, to])
  else if (value && !REFERENCES.some(shape => shape.test(value))) spans.push(VARIABLE.test(value) ? [from, to, true] : [from, to])
}

// ── masking ─────────────────────────────────────────────────────────────────

// What to mask. A value that is a variable is masked only where no shell
// fills it in, which is known once every command in the text is read.
type Span = [start: number, end: number, isVariable?: boolean]
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/
// Flags whose value is itself an assignment: `docker run -e`, `--build-arg`.
const ENV_FLAGS = new Set(['e', 'env', 'build-arg', 'set', 'set-string', 'var', 'define', 'secret-env', 'env-var', 'set-env-vars', 'update-env-vars', 'from-literal'])
// Flags whose value is `user:password`, unless it is an address.
const USER_FLAGS = new Set(['u', 'user', 'proxy-user'])
// Words after which a secret-named key takes its value as the next word:
// `git config user.password x`, `aws configure set aws_secret_access_key x`.
const CONFIG_WORDS = new Set(['set', 'setenv', 'config', 'configure', 'config:set'])
// Programs whose quoted arguments a shell runs as commands of their own.
const RUNS_ITS_ARGUMENTS = new Set(['eval', 'watch', 'ssh'])
// ssh's options that take a value, so its host can be told from them.
const SSH_VALUED = new Set(['-b', '-c', '-D', '-E', '-e', '-F', '-I', '-i', '-J', '-L', '-l', '-m', '-O', '-o', '-p', '-Q', '-R', '-S', '-W', '-w'])
// Programs whose password is joined to its flag: `mysql -pX`.
const JOINS_PASSWORD = /^(?:mysql|mysqldump|mysqladmin|mysqlimport|mysqlsh|mycli|mariadb|mariadb-dump|7z|7za|7zz|rar|unrar)$/
// Oracle's tools take `user/password@database` as one word.
const SLASH_PASSWORD = /^(?:sqlplus|sqlldr|sqlcl|rman|expdp|impdp)$/
// Where `-u` or `--user` can carry a password after a colon, and where it
// never does: a user and a group, a flag that takes no value at all.
const TAKES_USER_PASSWORD = /^(?:curl|wget|http|https|httpie|xh|hurl|hey|ab|etcdctl|mongosh|mongo|rabbitmqadmin|grpcurl)$/
// Tools whose `-u` is their own and takes no password. A runner or an
// interpreter runs anything, so none is here: what stays readable behind one
// is told by its value.
const NO_USER_PASSWORD = /^(?:git|sort|date|rsync|diff|cp|mv|ls|tar|zip|unzip|uniq|patch|touch|stat|install|ps|id|top|htop|pgrep|pkill|crontab|journalctl|systemctl|loginctl)$/
// Samba's tools write `user%password`.
const PERCENT_PASSWORD = /^(?:smbclient|rpcclient|smbget|smbcacls|net|winexe|mount\.cifs)$/
// Commands whose quoted arguments are assignments: `env 'A=b c' cmd`.
const ASSIGNS = new Set(['env', 'export', 'declare', 'typeset', 'local', 'readonly'])

/** A program's own short flags that carry a secret, by its first words once wrappers are read off. */
function programFlag(program: readonly string[], flag: string): boolean {
  const [a = '', b = '', c = ''] = program
  if (a === 'sshpass') return flag === '-p'
  if (a === 'redis-cli' || a === 'valkey-cli' || a === 'keydb-cli') return flag === '-a'
  if (/^(?:docker|podman|nerdctl|buildah|skopeo|oras|crane)$/.test(a) && (b === 'login' || (b === 'auth' && c === 'login'))) return flag === '-p'
  if (a === 'helm' && (b === 'login' || (b === 'registry' && c === 'login') || (b === 'repo' && c === 'add'))) return flag === '-p'
  if (a === 'gh' && b === 'secret' && c === 'set') return flag === '--body' || flag === '-b'
  // A cookie string, `curl -b "session=…"`.
  if (a === 'curl') return flag === '-b'
  if (a === 'az' && b === 'login') return flag === '-p'
  if (a === 'sqlcmd' || a === 'bcp' || a === 'zip' || a === 'unzip') return flag === '-P'
  if (/^ldap(?:search|add|modify|delete|passwd|compare|whoami|modrdn)$/.test(a)) return flag === '-w'
  if (a === 'security') return flag === '-w'
  if (a === 'mongosh' || a === 'mongo' || a === 'mongodump' || a === 'mongorestore' || a === 'mycli') return flag === '-p'
  if (a === 'keytool' || a === 'jarsigner') return /^-(?:src|dest|new)?(?:store|key)?pass$/.test(flag)
  if (a === 'openssl') return flag === '-passin' || flag === '-passout' || flag === '-k'
  if (a === 'ssh-keygen') return flag === '-N' || flag === '-P'
  if (/^mosquitto_(?:pub|sub|rr)$/.test(a) || a === 'ipmitool') return flag === '-P'
  if (/^snmp(?:get|getnext|walk|bulkwalk|bulkget|set|table|trap|inform|df|status)$/.test(a)) return flag === '-A' || flag === '-X'
  if (a === 'http' || a === 'https' || a === 'httpie' || a === 'xh') return flag === '-a'
  return false
}

// Every program a rule here knows by its name. One of them is a program
// wherever it stands in a command, whatever stands before it: a list of what
// may come before a program leaks at each runner left out.
const KNOWN_PROGRAM =
  /^(?:sshpass|ssh|redis-cli|valkey-cli|keydb-cli|docker|podman|nerdctl|buildah|skopeo|oras|crane|helm|gh|curl|wget|az|sqlcmd|bcp|zip|unzip|ldap(?:search|add|modify|delete|passwd|compare|whoami|modrdn)|security|mongosh|mongo|mongodump|mongorestore|keytool|jarsigner|openssl|ssh-keygen|mosquitto_(?:pub|sub|rr)|ipmitool|snmp[a-z]+|http|https|httpie|xh|hurl|hey|ab|etcdctl|rabbitmqadmin|grpcurl|lftp|htpasswd|pdftk|mysql|mysqldump|mysqladmin|mysqlimport|mysqlsh|mycli|mariadb|mariadb-dump|7z|7za|7zz|rar|unrar|sqlplus|sqlldr|sqlcl|rman|expdp|impdp|smbclient|rpcclient|smbget|smbcacls|net|winexe|mount\.cifs|eval|watch|env|export|declare|typeset|local|readonly)$/
// The ones that take a password in a way of their own. A quoted word that
// names one is read as a command too, whoever may run it: `rsync -e "sshpass
// -p x ssh"`. One prefix and one name: a long text is read once.
const NAMES_PASSWORD_PROGRAM =
  /(?:^|[\s;|&(/])(?:sshpass|redis-cli|valkey-cli|keydb-cli|mysql|mysqldump|mysqladmin|mysqlsh|mycli|mariadb|mongosh|mongo|sqlcmd|sqlplus|ssh-keygen|htpasswd|lftp|smbclient|ipmitool|7z|rar|unrar|docker login|podman login|helm registry login|az login)[ \t]/

// Words that run the command after them, and their options that take a value:
// in `sudo -u me sshpass -p x`, the program is sshpass.
const SUDO_VALUED = new Set(['-u', '-g', '-h', '-p', '-C', '-D', '-R', '-T', '-U', '--user', '--group', '--host', '--prompt', '--chdir', '--chroot'])
const ENV_VALUED = new Set(['-u', '--unset', '-C', '--chdir', '-S', '--split-string'])
const EXEC_VALUED = new Set(['-e', '--env', '--env-file', '-u', '--user', '-w', '--workdir', '--detach-keys', '--index'])
const TIME_VALUED = new Set(['-f', '--format', '-o', '--output'])
const NICE_VALUED = new Set(['-n', '--adjustment', '-c', '--class', '-p', '--pid'])
const TIMEOUT_VALUED = new Set(['-s', '--signal', '-k', '--kill-after'])
const XARGS_VALUED = new Set(['-I', '-n', '-P', '-L', '-s', '-d', '-E', '-a', '--max-args', '--max-procs', '--delimiter', '--arg-file'])
// sshpass's options that take a value: what follows them is the command it runs.
const SSHPASS_VALUED = new Set(['-p', '-f', '-d', '-P'])
const PLAIN_WRAPPERS = new Set(['time', 'nohup', 'exec', 'command', 'builtin', 'chronic', 'unbuffer', 'caffeinate', 'stdbuf', 'nice', 'ionice'])

/** The word after a run of options, those in `valued` taking the next word too. */
function afterOptions(words: readonly string[], from: number, valued: ReadonlySet<string>): number {
  let i = from
  while (i < words.length && words[i]!.startsWith('-') && words[i] !== '-') {
    if (words[i] === '--') return i + 1
    i += valued.has(words[i]!) ? 2 : 1
  }
  return i
}

const baseName = (word: string) => word.slice(word.lastIndexOf('/') + 1)

// A shell's own words, which stand before a command and are none.
const KEYWORDS = new Set(['do', 'then', 'else', 'elif', 'if', 'while', 'until', '!', '{'])

/** Where a program starts in a simple command; sure when the command itself, or a wrapper read off before it, names it. */
type Start = { at: number; isSure: boolean }

/**
 * Where each program in a simple command starts. Sure ones: the one it names
 * past a shell's keyword, then the one that one runs, and so on; in `sudo -u
 * me sshpass -p x ssh -p 22 box mysql -py` they are sudo, sshpass, ssh and
 * mysql, and each flag is its own program's: sshpass's `-p` is a password,
 * ssh's a port. And every other word that bears a known program's name,
 * whatever runs it: `mise exec -- mysql -px`, `docker run img mysql -px`.
 * Such a word may be an argument too (`redis-cli -h docker -a x`), so it
 * takes nothing from the programs before it: see programsAt().
 */
function programStarts(words: readonly string[]): Start[] {
  const sure = new Set<number>()
  let i = 0
  while (i < words.length && (KEYWORDS.has(words[i]!) || ASSIGNMENT.test(words[i]!))) i += 1
  // Each program read off moves on by a word at least, so this ends.
  while (i < words.length) {
    if (ASSIGNMENT.test(words[i]!)) i += 1
    else {
      sure.add(i)
      i = commandAfter(words, i)
    }
  }
  const starts: Start[] = []
  words.forEach((word, at) => {
    if (sure.has(at)) starts.push({ at, isSure: true })
    else if (!word.startsWith('-') && KNOWN_PROGRAM.test(baseName(word))) starts.push({ at, isSure: false })
  })
  return starts
}

/**
 * The programs a word at `w` may belong to, nearest first, each by its first
 * three words: back to the nearest sure one, and a few at most, so a long row
 * of names costs no more than a short one.
 */
function programsAt(words: readonly string[], starts: readonly Start[], nth: number, w: number): string[][] {
  const out: string[][] = []
  for (let k = nth; k >= 0 && out.length < 6; k--) {
    const { at, isSure } = starts[k]!
    if (at > w) continue
    out.push([baseName(words[at]!), ...words.slice(at + 1, at + 3)])
    if (isSure) break
  }
  return out
}

/** Where the command starts that the program at `i` runs, or the end of the words when it runs none. */
function commandAfter(words: readonly string[], i: number): number {
  const name = baseName(words[i]!)
  if (name === 'sudo' || name === 'doas') return afterOptions(words, i + 1, SUDO_VALUED)
  if (name === 'env') return afterOptions(words, i + 1, ENV_VALUED)
  if (PLAIN_WRAPPERS.has(name)) return afterOptions(words, i + 1, name === 'time' ? TIME_VALUED : NICE_VALUED)
  if (name === 'timeout') return afterOptions(words, i + 1, TIMEOUT_VALUED) + 1
  if (name === 'xargs') return afterOptions(words, i + 1, XARGS_VALUED)
  if (name === 'sshpass') return afterOptions(words, i + 1, SSHPASS_VALUED)
  // Past ssh's own options and its host, the other side runs the rest.
  if (name === 'ssh') return afterOptions(words, i + 1, SSH_VALUED) + 1
  if (/^(?:docker|podman|nerdctl)$/.test(name) && words[i + 1] === 'exec') return afterOptions(words, i + 2, EXEC_VALUED) + 1
  if (/^(?:docker|podman)$/.test(name) && words[i + 1] === 'compose' && words[i + 2] === 'exec') return afterOptions(words, i + 3, EXEC_VALUED) + 1
  if (name === 'docker-compose' && words[i + 1] === 'exec') return afterOptions(words, i + 2, EXEC_VALUED) + 1
  if ((name === 'kubectl' || name === 'oc') && words[i + 1] === 'exec') {
    const dash = words.indexOf('--', i + 2)
    if (dash >= 0) return dash + 1
  }
  return words.length
}

const isPlainLogin = (user: string) => /^[A-Za-z][A-Za-z0-9._-]{0,15}$/.test(user)

// What a value that a sign nobody sees has cut short goes on with: anything
// but a blank, a quote, or a sign that ends a command.
const RUNS_ON = /[^\s"'`;|&<>()\u0000]/

/** The command with every secret it carries replaced by `…`. */
export function maskCommand(command: string): string {
  if (!command) return ''
  try {
    // Every credential shape first, whole, in each way the shared code reads
    // a text: a rule below that covered part of one would leave the rest
    // without its shape (`ghp_…`).
    const text = coverTokens(command)
    // A terminal's code, a control character or a character that draws
    // nothing may hide a secret from one reading. So such a text is read
    // twice, each reading on its own: as plain() draws it, a gap where each
    // such sign stood; and with them gone, as a person reads two halves.
    // Both take the signs out with visible(), as plain() does. What either
    // reading finds is covered in the text as it was written.
    const apart = visible(text)
    if (apart === text) return splice(text, spansOf(text))
    const gone = visible(text, '\u0000')
    const spans = spansOf(apart, gone)
    const at: number[] = []
    let joined = ''
    for (let i = 0; i < text.length; i++) {
      if (gone[i] === '\u0000') continue
      joined += text[i]
      at.push(i)
    }
    for (const [a, b] of spansOf(joined)) if (b > a) spans.push([at[a]!, at[b - 1]! + 1])
    // A value that such a sign cut short goes on behind it, through every
    // further sign, to the next real blank: the gap is none that a shell or a
    // reader sees. Where each such run ends is read once, from the right.
    const n = text.length
    const runsTo = new Int32Array(n + 1)
    const signsFrom = new Int32Array(n + 1)
    runsTo[n] = n
    for (let i = n - 1; i >= 0; i--) runsTo[i] = gone[i] === '\u0000' || RUNS_ON.test(text[i]!) ? runsTo[i + 1]! : i
    for (let i = 0; i < n; i++) signsFrom[i + 1] = gone[i] === '\u0000' ? signsFrom[i]! : i + 1
    // A key covered up to such a sign goes on behind it too.
    for (let i = text.indexOf('…'); i >= 0; i = text.indexOf('…', i + 1)) spans.push([i, i + 1])
    for (const span of spans) {
      if (span[1] <= span[0]) continue
      // Such a sign beside what is covered goes with it, so that a second
      // masking finds the same edges.
      span[0] = signsFrom[span[0]]!
      if (gone[span[1]] === '\u0000') span[1] = runsTo[span[1]]!
    }
    return splice(text, spans)
  } catch {
    // A rule that fails shows nothing of the command, never all of it.
    return '…'
  }
}

/** What to mask in a text, by every rule that reads it. */
function spansOf(text: string, gone?: string): Span[] {
  const tokens = shellTokens(text)
  const { spans, keeps, literal } = wordSpans(text, tokens, 0)
  rawRules(text, tokens, spans, keeps, gone)
  const isLiteral = new Uint8Array(text.length + 1)
  for (const [from, to] of literal) isLiteral.fill(1, from, to)
  return spans.filter(([from, , isVariable]) => !isVariable || isLiteral[from])
}

type Found = {
  spans: Span[]
  /** The words where a commit id is one and no secret: a git command's. */
  keeps: Span[]
  /** Where `$` is a plain character: single quotes that no shell reads again. */
  literal: Span[]
}

// The rules that read words, at this level and in every command nested in it.
function wordSpans(command: string, tokens: readonly Token[], depth: number): Found {
  const found: Found = { spans: [], keeps: [], literal: [] }
  wordRules(command, tokens, found.spans, found.keeps)
  headerRule(command, tokens, found.spans)
  const nested = depth < 4 ? nestedCommands(command, tokens) : []
  const run = new Set(nested.filter(([, , , isGuess]) => !isGuess).map(([from]) => from))
  for (const token of tokens) {
    if (token.kind !== 'word') continue
    // A heredoc whose end is named in quotes is handed on as it is written.
    if (token.heredoc && token.pieces.some(piece => piece.quote)) found.literal.push(token.heredoc)
    for (const piece of token.pieces) {
      if ((piece.quote === "'" && !run.has(piece.start + 1)) || piece.quote === "$'") found.literal.push([piece.start, piece.end])
      // A quote that never closes may be no quote at all, an apostrophe in a
      // sentence or in a heredoc cut short: what follows it is read once more
      // as if it weren't there. Covering too much costs little.
      if (piece.isOpen && depth < 4) nested.push([piece.start + piece.quote.length, command.length, false])
    }
  }
  for (const [from, to, isEscaped] of nested) {
    // Inside double quotes the shell takes the escapes off first.
    const { text, at } = isEscaped ? unescaped(command, from, to) : { text: command.slice(from, to), at: undefined }
    const inner = wordSpans(text, shellTokens(text), depth + 1)
    const back = ([a, b, isVariable]: Span): Span => (at ? [at[a]!, b > a ? at[b - 1]! + 1 : at[a]!, isVariable] : [from + a, from + b, isVariable])
    for (const span of inner.spans) found.spans.push(back(span))
    for (const span of inner.keeps) found.keeps.push(back(span))
    for (const span of inner.literal) found.literal.push(back(span))
  }
  return found
}

// What a double-quoted command reads as, with where each character came from.
function unescaped(command: string, from: number, to: number): { text: string; at: number[] } {
  let text = ''
  const at: number[] = []
  for (let i = from; i < to; i++) {
    if (command[i] === '\\' && i + 1 < to && '"\\$`'.includes(command[i + 1]!)) i += 1
    text += command[i]
    at.push(i)
  }
  at.push(to)
  return { text, at }
}

/** A quoted piece without its quotes. */
const inside = (piece: Piece): [number, number] => [piece.start + piece.quote.length, piece.isOpen ? piece.end : piece.end - 1]

/** A stretch that is read as a command of its own: escaped when it stands in double quotes, a guess when no shell is known to run it. */
type Nested = [from: number, to: number, isEscaped: boolean, isGuess?: boolean]

// Where a shell will run text as a command: `$(…)` and backticks; the quoted
// argument after a `-c` (`bash -c`, `sh -lc`, `su -c`); what `eval`, `watch`
// and ssh, past its host, are given in quotes; and a heredoc's lines, which
// `bash <<E` runs and in which any other program's shell fills in `$(…)`.
function nestedCommands(command: string, tokens: readonly Token[]): Nested[] {
  const out: Nested[] = []
  const seen = new Set<number>()
  const quotedOf = (word: Word) => {
    for (const p of word.pieces) {
      if (p.quote !== '"' && p.quote !== "'") continue
      out.push([...inside(p), p.quote === '"'])
      seen.add(p.start + 1)
    }
  }
  for (const token of tokens) {
    if (token.kind !== 'word') continue
    for (const [a, b] of token.subs) out.push([a, b, false])
    if (token.heredoc) out.push([...token.heredoc, false])
  }
  for (const words of simpleCommands(tokens)) {
    const texts = words.map(w => w.text)
    words.forEach((w, i) => {
      if (i > 0 && /^-[A-Za-z]*c$/.test(texts[i - 1]!)) quotedOf(w)
    })
    // The first such program's words hold every later one's.
    const runner = programStarts(texts).find(({ at }) => RUNS_ITS_ARGUMENTS.has(baseName(texts[at]!)))?.at
    if (runner !== undefined) words.slice(baseName(texts[runner]!) === 'ssh' ? commandAfter(texts, runner) : runner + 1).forEach(quotedOf)
  }
  // A quoted word that names a program with a password of its own may be a
  // command for whoever is handed it. A guess: its `$` stays what it was.
  for (const token of tokens) {
    if (token.kind !== 'word') continue
    for (const p of token.pieces) {
      if ((p.quote !== '"' && p.quote !== "'") || seen.has(p.start + 1)) continue
      const [from, to] = inside(p)
      if (to - from < 200_000 && NAMES_PASSWORD_PROGRAM.test(command.slice(from, to))) out.push([from, to, p.quote === '"', true])
    }
  }
  return out
}

/**
 * The words of each simple command, split at the operators that end one. A
 * redirection and the word it takes are no part of what the command is
 * handed: in `sshpass 2>/dev/null -p x`, `-p` follows `sshpass`.
 */
function simpleCommands(tokens: readonly Token[]): Word[][] {
  const out: Word[][] = [[]]
  tokens.forEach((t, i) => {
    const before = tokens[i - 1]
    if (t.kind === 'op') {
      if (!REDIRECT.test(t.op)) out.push([])
    } else if (!(before?.kind === 'op' && REDIRECT.test(before.op))) out.at(-1)!.push(t)
  })
  return out.filter(c => c.length)
}

/** The sign after which a `-u` value holds a password, or '' where it holds none. */
function userSign(programs: readonly string[][], sure: string, value: string): '' | ':' | ',' | '%' {
  const names = programs.map(program => program[0] ?? '')
  if (value.includes('%') && names.some(name => PERCENT_PASSWORD.test(name))) return '%'
  if (value.includes(',') && names.includes('lftp')) return ','
  if (names.some(name => TAKES_USER_PASSWORD.test(name))) return ':'
  if (NO_USER_PASSWORD.test(sure)) return ''
  // A program nobody listed may take one, unless the value plainly is none:
  // a date's format, two numbers, a user and a group of one name
  // (`node:node`), a path on another machine.
  const [user, group, more] = value.split(':')
  return /^\+|^\d+:\d+$|@[^:@]*:[/~.]/.test(value) || (user !== '' && user === group && more === undefined) ? '' : ':'
}

// Assignments, and flags that carry a secret, by where they stand.
function wordRules(command: string, tokens: readonly Token[], spans: Span[], keeps: Span[]) {
  for (const words of simpleCommands(tokens)) {
    const texts = words.map(w => w.text)
    const starts = programStarts(texts)
    let nth = -1
    let sureAt = -1
    let isConfig = false
    // htpasswd -b takes the password as its last word.
    const htpasswd = texts.findIndex(text => baseName(text) === 'htpasswd')
    if (htpasswd >= 0 && texts.some((text, i) => i > htpasswd && /^-[A-Za-z]*b[A-Za-z]*$/.test(text))) {
      const given = words.filter((word, i) => i > htpasswd && !word.text.startsWith('-'))
      if (given.length >= 2) pushValue(command, spans, given.at(-1)!.start, given.at(-1)!.end)
    }
    words.forEach((word, w) => {
      let token = word
      // The flags are the program's own: the nearest one named before them,
      // behind `sudo`, `time`, `docker exec`, ssh's host, a path, or anything.
      while (nth + 1 < starts.length && starts[nth + 1]!.at <= w) {
        nth += 1
        if (starts[nth]!.isSure) sureAt = starts[nth]!.at
      }
      const programs = programsAt(texts, starts, nth, w)
      const sure = sureAt < 0 ? '' : baseName(texts[sureAt]!)
      const runs = (name: string | RegExp) => programs.some(program => (typeof name === 'string' ? program[0] === name : name.test(program[0] ?? '')))
      const isOwnFlag = (flag: string) => programs.some(program => programFlag(program, flag))
      if (sure === 'git') keeps.push([token.start, token.end])
      let first = token.pieces[0]
      if (!first) return
      const nextWord = words[w + 1]
      // `sqlplus user/password@database`, in quotes or out of them: from the
      // slash after the user to the last `@`, or to the next blank.
      if (runs(SLASH_PASSWORD) && starts[nth]?.at !== w && !/^[-@]/.test(token.text)) {
        const raw = command.slice(token.start, token.end)
        const lead = /^["']?/.exec(raw)![0].length
        const slash = raw.indexOf('/')
        if (slash > lead) {
          const at = raw.lastIndexOf('@')
          const blank = raw.slice(slash + 1).search(/[\s"']/)
          pushValue(command, spans, token.start + slash + 1, token.start + (at > slash ? at : blank < 0 ? raw.length : slash + 1 + blank))
          return
        }
      }
      if (first.quote === '"' || first.quote === "'") {
        // A quoted assignment, `env "API_TOKEN=a b"` or `-e "API_TOKEN=a b"`,
        // to its own closing quote. Anywhere else a quoted `a=b` is text.
        const flagBefore = words[w - 1]?.text.startsWith('-') ? words[w - 1]!.text.replace(/^-+/, '') : ''
        const isAssigned = programs.some(program => ASSIGNS.has(program[0] ?? '')) || ENV_FLAGS.has(flagBefore)
        const inner = isAssigned ? ASSIGNMENT.exec(command.slice(first.start + 1, first.end)) : null
        if (inner) {
          const from = first.start + 1 + inner[0].length
          const to = endOfValue(command, from, token.end)
          if (command[from] !== first.quote) pushValue(command, spans, from, to)
          return
        }
        // A flag wholly in quotes is still a flag: `'-pX'`, `"-Ume%X"`,
        // `"--token=X"`. A sentence that starts with a dash is none.
        const only = token.pieces.length === 1 && !first.isOpen ? command.slice(first.start + 1, first.end - 1) : ''
        if (only !== token.text || !(/^-{1,2}[^\s-][^\s]*$/.test(only) || /^-[A-Za-z][^\s-]/.test(only))) return
        first = { start: first.start + 1, end: first.end - 1, quote: '' }
        token = { ...token, start: first.start, end: first.end, pieces: [first] }
      }
      if (first.quote !== '') return
      const head = command.slice(first.start, first.end)
      // `torch==2.1` pins a version: no assignment.
      const assignment = head[ASSIGNMENT.exec(head)?.[0].length ?? 0] === '=' ? null : ASSIGNMENT.exec(head)
      if (assignment) {
        pushValue(command, spans, token.start + assignment[0].length, token.end)
        return
      }
      if (!head.startsWith('-') || /^-+$/.test(head)) {
        if (nextWord && isConfig && !nextWord.text.startsWith('-') && isSecretName(token.text)) pushValue(command, spans, nextWord.start, nextWord.end)
        if (CONFIG_WORDS.has(token.text)) isConfig = true
        // pdftk's passwords follow a word of its own: `input_pw x`.
        if (nextWord && runs('pdftk') && /^(?:input|owner|user)_pw$/.test(token.text)) pushValue(command, spans, nextWord.start, nextWord.end)
        return
      }
      // A flag is named by its bare head alone: in `-H"Authorization: x"` the
      // quoted part is the flag's value, not its name.
      const flagText = head.replace(/\\\r?\n/g, '')
      const at = flagText.indexOf('=')
      const rawAt = head.indexOf('=')
      const flag = at < 0 ? flagText : flagText.slice(0, at)
      const name = flag.replace(/^-+/, '')
      const lower = name.toLowerCase()
      // A program's password joined to its flag, quoted or not: `mysql -pX`,
      // `mysql -p'a b'`, `curl -uuser:X`, `curl -u'me:X'`. The word as the
      // shell hands it on says what it is.
      const joinedAt = !runs(JOINS_PASSWORD) ? 0 : /^-p./s.test(token.text) ? 2 : /^-hp./s.test(token.text) && runs(/^(?:rar|unrar)$/) ? 3 : 0
      if (joinedAt) {
        pushValue(command, spans, ...joinedValue(command, token, first.start + joinedAt))
        return
      }
      // A user and password joined to `-u` (`-ume:X`), to Samba's `-U`
      // (`-Ume%X`), to lftp's (`-ume,X`), or to the last of curl's joined
      // flags (`-fsSLume:X`). curl's `-U` is its proxy's login; psql's and
      // pip's take no password.
      const joinedUser = /^-[uU]([^=\s].*)$/s.exec(token.text) ?? (runs('curl') ? /^-[A-Za-z]*[uU]([^=:\s]*:.*)$/s.exec(token.text) : null)
      if (joinedUser && !token.text.includes('://')) {
        const value = joinedUser[1]!
        const sign = userSign(programs, sure, value)
        const isJoined = sign === ':' ? (token.text[1] !== 'U' || runs('curl')) && /^[^=:\s]*:/.test(value) : sign !== '' && value.includes(sign)
        if (isJoined) {
          maskAfterSign(command, first.start, token.end, sign, spans)
          return
        }
        // `-u1000:1000` and `-unode:node` are a user and a group, and nothing more.
        if (sign === '' && /^-u[^=:\s]+:/.test(token.text)) return
      }
      // A program's own secret flag with its value joined: `sshpass -p'X'`, `curl -b"session=X"`.
      if (/^-[A-Za-z]./s.test(token.text) && token.text[2] !== '=' && isOwnFlag(token.text.slice(0, 2))) {
        pushValue(command, spans, ...joinedValue(command, token, first.start + 2))
        return
      }
      if (at >= 0 && rawAt >= 0) {
        const valueStart = first.start + rawAt + 1
        if (isSecretName(name) || isOwnFlag(flag)) pushValue(command, spans, valueStart, token.end)
        else if (USER_FLAGS.has(lower) && !flagText.includes('://')) {
          const sign = userSign(programs, sure, token.text.slice(token.text.indexOf('=') + 1))
          if (sign) maskAfterSign(command, valueStart, token.end, sign, spans)
        } else if (ENV_FLAGS.has(lower)) {
          const inner = ASSIGNMENT.exec(command.slice(valueStart, token.end))
          if (inner) pushValue(command, spans, valueStart + inner[0].length, token.end)
        }
        return
      }
      // A flag after a flag is not its value: `--password-stdin`, `--token --verbose`.
      // Nor is the next word, where a cover is joined to the flag: its value is in it.
      if (!nextWord || nextWord.text.startsWith('--') || head.includes('…')) return
      // curl's cookies hold an `=`; without one the value is a file to read them from.
      if (runs('curl') && (flag === '-b' || flag === '--cookie') && !nextWord.text.includes('=')) return
      // curl's short flags join: in `-su me:x` the last one takes the value.
      const isUserCluster = runs('curl') && /^-[A-Za-z]+[uU]$/.test(flag)
      if (isSecretName(name) || isOwnFlag(flag)) pushValue(command, spans, nextWord.start, nextWord.end)
      else if ((USER_FLAGS.has(lower) || isUserCluster) && !nextWord.text.includes('://')) {
        const sign = userSign(programs, sure, nextWord.text)
        if (sign) maskAfterSign(command, nextWord.start, nextWord.end, sign, spans)
      }
    })
  }
}

/** The value joined to a flag at `from`: inside its quotes when it is one quoted piece, else to the word's end. */
function joinedValue(command: string, token: Word, from: number): [number, number] {
  const piece = token.pieces.find(p => p.start <= from && from < p.end)
  if (piece && piece.start === from && piece.quote && piece.end === token.end) return inside(piece)
  return [from, endOfValue(command, from, token.end)]
}

// The part of a `user:password` value after its colon, or the sign another
// program writes there, within the word.
function maskAfterSign(command: string, from: number, to: number, sign: string, spans: Span[]) {
  // Only the word is searched, so many such words cost no more than one.
  let colon = from
  while (colon < to && command[colon] !== sign) colon += 1
  if (colon < to - 1) pushValue(command, spans, colon + 1, endOfValue(command, colon + 1, to))
}

// A value that ends a word: its closing quote stays, so `"a:b"` reads `"a:…"`.
function endOfValue(command: string, from: number, to: number) {
  const last = command[to - 1]
  return to - 1 > from && (last === '"' || last === "'") ? to - 1 : to
}

// A header's value runs to its own closing quote, or the end of its word:
// `-H "Authorization: Bearer x"`, `-H X-Api-Key:x`.
const HEADER_NAME = /^\s*([A-Za-z][A-Za-z0-9-]*)\s*:/

function headerRule(command: string, tokens: readonly Token[], spans: Span[]) {
  for (const token of tokens) {
    if (token.kind !== 'word') continue
    for (const piece of token.pieces) {
      // A bare piece names a header only at its word's start.
      if (piece.quote === '' && piece.start !== token.start) continue
      const [innerStart, innerEnd] = piece.quote ? inside(piece) : [piece.start, piece.end]
      const header = HEADER_NAME.exec(command.slice(innerStart, Math.min(innerEnd, innerStart + 80)))
      if (!header || !isSecretName(header[1]!)) continue
      let valueStart = innerStart + header[0].length
      while (valueStart < innerEnd && (command[valueStart] === ' ' || command[valueStart] === '\t')) valueStart += 1
      if (piece.quote === '') {
        pushValue(command, spans, valueStart, token.end)
        continue
      }
      pushValue(command, spans, valueStart, innerEnd)
      // The word goes on after its quote ends, `"Authorization: Bearer "x`:
      // what follows is the header's value too.
      if (piece.end < token.end) pushValue(command, spans, piece.end, token.end)
    }
  }
}

// The rules that read the text itself, once, at the top: what they find in a
// nested command they find there too.
function rawRules(command: string, tokens: readonly Token[], spans: Span[], keeps: readonly Span[], gone?: string) {
  const closers = new Uint8Array(command.length + 1)
  for (const token of tokens) {
    if (token.kind !== 'word') continue
    for (const p of token.pieces) {
      // 1 where a quoted piece closes, 2 where one that closes opens.
      if (!p.quote || p.isOpen) continue
      closers[p.start] = 2
      closers[p.end - 1] = 1
    }
  }
  keyRule(command, spans, closers)
  urlRule(command, spans, gone)
  schemeRule(command, spans)
  powershellRule(command, spans)
  wordPasswordRule(command, spans)
  elementRule(command, spans)
  lookRule(command, spans, keeps)
}

// `<password>x</password>`: an element whose name says secret holds one, to
// the next tag. One prefix and two open runs that share no character.
const ELEMENT = /<([A-Za-z][A-Za-z0-9_.:-]{0,63})>([^<>\n]+)/g

function elementRule(command: string, spans: Span[]) {
  for (const m of command.matchAll(ELEMENT)) {
    const end = m.index + m[0].length
    if (command[end] === '<' && isSecretName(m[1]!)) pushValue(command, spans, end - m[2]!.length, end)
  }
}

// PowerShell's own assignment, `$env:API_KEY = "x"`: toolSummary masks its
// commands too. Every value, as a shell assignment's.
const POWERSHELL = /\$env:[A-Za-z_][A-Za-z0-9_]*\s*=\s*/gi
const POWERSHELL_END = new Set([' ', '\t', '\r', '\n', ';', '|', '&', ')'])

function powershellRule(command: string, spans: Span[]) {
  // A bare value ends at the same place for every match inside it: one read.
  let readTo = -1
  for (const m of command.matchAll(POWERSHELL)) {
    const start = m.index + m[0].length
    const quote = command[start]
    if (quote === '"' || quote === "'") {
      let end = start + 1
      while (end < command.length && command[end] !== quote) end += quote === '"' && command[end] === '`' ? 2 : 1
      spans.push([start + 1, Math.min(end, command.length)])
      continue
    }
    let end = start < readTo ? readTo : start
    while (end < command.length && !POWERSHELL_END.has(command[end]!)) end += 1
    readTo = end
    spans.push([start, end])
  }
}

const NAME_CHAR = /[A-Za-z0-9_.-]/
const VALUE_END = /[\s,;&}\])"'\\`]/
// After a colon no shell reads the value, so no `;`, `,` or `&` ends it: it
// goes on to the next space, less the marks of the sentence or the list it
// stands in. A header written out with its scheme goes on to the end of its
// line, or to the quote that holds it: one that ends a word, not one round a
// part of the value (`OAuth oauth_token="x"`).
const SAID_END = /[\s"'\\`]/
const SAID_TAIL = /[,;)}\]]/
const QUOTES = new Set(['"', "'"])
// After a colon, a word of a sentence is no value: a provider's "token: could
// not be minted" says what went wrong, and holds no secret.
const PROSE = new Set(['yes', 'mismatch', 'unexpected', 'a', 'an', 'the', 'is', 'was', 'are', 'were', 'be', 'been', 'has', 'have', 'had', 'does', 'did', 'do', 'can', 'cannot', 'could', 'would', 'should', 'will', 'may', 'must', 'not', 'no', 'none', 'missing', 'invalid', 'expired', 'required', 'unknown', 'null', 'empty', 'failed', 'denied', 'revoked', 'rejected', 'refused', 'malformed', 'undefined', 'unset', 'needed', 'wrong', 'bad', 'expected', 'found', 'too', 'already', 'still', 'for', 'of', 'in', 'on', 'to', 'from', 'with'])

/**
 * Where a JSON string inside a double-quoted shell word ends: `\"` is the
 * JSON's own quote, `\\\"` a quote escaped inside its value, and a bare `"`
 * ends the shell's word itself.
 */
function escapedStringEnd(command: string, from: number): number {
  const n = command.length
  let i = from
  while (i < n) {
    const c = command[i]
    if (c === '"') return i
    if (c !== '\\') {
      i += 1
      continue
    }
    let j = i
    while (j < n && command[j] === '\\') j += 1
    const run = j - i
    // The shell halves the backslashes; an odd run gives the JSON a quote,
    // its own when what is left before it is an even run.
    if (command[j] === '"' && (run % 2 === 0 || ((run - 1) / 2) % 2 === 0)) return i
    i = command[j] === '"' ? j + 1 : j
  }
  return n
}

/** Where a list that opens at `from` closes, its strings and inner lists read over. */
function listEnd(command: string, from: number): number {
  const n = command.length
  let depth = 0
  for (let i = from; i < n; i++) {
    const c = command[i]
    if (c === '"') {
      i += 1
      while (i < n && command[i] !== '"') i += command[i] === '\\' ? 2 : 1
    } else if (c === '[') depth += 1
    else if (c === ']' && --depth === 0) return i
  }
  return n
}

/**
 * Where the default written into `${NAME:-…}` ends: at the brace that closes
 * it, past any `${…}` nested in it and whatever is quoted or behind a
 * backslash; at the end of the text when none closes it.
 */
function defaultEnd(command: string, from: number): number {
  const n = command.length
  let depth = 0
  for (let i = from; i < n; i++) {
    const c = command[i]
    if (c === '\\') i += 1
    else if (c === '"' || c === "'") {
      const quote = c
      i += 1
      while (i < n && command[i] !== quote) i += quote === '"' && command[i] === '\\' ? 2 : 1
    } else if (c === '$' && command[i + 1] === '{') {
      depth += 1
      i += 1
    } else if (c === '}' && depth-- === 0) return i
  }
  return n
}

// `"password": "x"`, `{\"token\":\"x\"}`, `password=x&user=me`, `?access_token=x`,
// `password = x`, `:password => "x"`, `.password = "x"`: a secret's name, then
// `:`, `=` or `=>`, then one value, quoted or not; under `passwords`, the whole
// list. A quoted name is one wherever it stands, in a heredoc as in a quoted
// word. A quote that closes the shell's own string is no value (`rg 'api_key='`),
// and a value is never the word after an empty `=` (`API_KEY= npm start`).
function keyRule(command: string, spans: Span[], closers: Uint8Array) {
  const n = command.length
  // The last bare value read: a name inside it ends where it did.
  let bareFrom = -1
  let bareTo = -1
  let i = 0
  while (i < n) {
    if (!NAME_CHAR.test(command[i]!) || (i > 0 && NAME_CHAR.test(command[i - 1]!))) {
      i += 1
      continue
    }
    let j = i
    // In `${NAME-x}` the name ends where the shell's own sign begins.
    const isBraced = command[i - 1] === '{' && command[i - 2] === '$'
    while (j < n && NAME_CHAR.test(command[j]!) && !(isBraced && (command[j] === '-' || command[j] === '.'))) j += 1
    let name = command.slice(i, j)
    // A line break written out, `printf 'user=me\npassword=x'`, ends the line before the name.
    if (command[i - 1] === '\\' && /^[ntr]./.test(name) && !isSecretName(name)) name = name.slice(1)
    const before = command[i - 1] ?? ''
    // A query's value also ends at its fragment: `?token=x#top`.
    const isQuery = before === '?' || before === '&'
    // A URL's user part is the URL rule's: `https://x-access-token:…@host`.
    const isUserPart = command.slice(Math.max(0, i - 3), i) === '://'
    i = j
    if (isUserPart || name.length > 64) continue
    const isOne = isSecretName(name)
    const isMany = !isOne && isSecretsName(name)
    if (!isOne && !isMany) continue
    let k = j
    // `${NAME:-x}`, `${NAME-x}`, `:=`, `:+`, `:?`: what the shell puts in for
    // an unset name is written out, up to the brace.
    if (isBraced && isOne) {
      const sign = /^:?[-=+?]|^:(?!})/.exec(command.slice(j, j + 2))
      if (sign) {
        // What was read is passed over, so no character is read twice.
        const close = defaultEnd(command, j + sign[0].length)
        pushValue(command, spans, j + sign[0].length, close)
        i = Math.max(i, close)
        continue
      }
    }
    if (command[k] === '\\' && command[k + 1] === '"') k += 2
    // The quote that closes a quoted name, even where it closes a shell piece too.
    else if (QUOTES.has(command[k]!) && (closers[k] !== 1 || command[k] === before)) k += 1
    // A name that is a key into something: `$h{password} = x`, `config['api_key'] = x`, `${PWD}:/w`.
    if (command[k] === '}' || command[k] === ']') k += 1
    const blanksFrom = k
    while (k < n && (command[k] === ' ' || command[k] === '\t')) k += 1
    const hasBlanks = k > blanksFrom
    const mark = command[k]
    if (mark !== ':' && mark !== '=') continue
    if (mark === '=' && command[k + 1] === '=') continue
    k += 1
    if (mark === '=' && command[k] === '>') k += 1
    // `password = x` takes its value past the blanks; `API_KEY= npm start` has none.
    if (mark === ':' || hasBlanks || command[k - 1] === '>') while (k < n && (command[k] === ' ' || command[k] === '\t')) k += 1
    // A variable the shell fills in, then a colon and a path, parts two paths: `-v $PWD:/w`.
    if (mark === ':' && (before === '$' || isBraced) && /[/~.$]/.test(command[k] ?? '')) continue
    let start = k
    let end: number
    let isWhole = true
    if (command[k] === '[') {
      start = k + 1
      end = listEnd(command, k)
    } else if (isMany) {
      continue
    } else if (command[k] === '\\' && command[k + 1] === '"') {
      start = k + 2
      end = escapedStringEnd(command, start)
    } else if (QUOTES.has(command[k]!) && closers[k] === 1) {
      continue
    } else if (command[k] === '"') {
      // A JSON string runs past its escaped quotes.
      start = k + 1
      end = start
      while (end < n && command[end] !== '"') end += command[end] === '\\' ? 2 : 1
      end = Math.min(end, n)
    } else if (command[k] === "'") {
      // In a text that is no shell's, `\'` is a quote inside the value.
      start = k + 1
      end = start
      while (end < n && command[end] !== "'") end += command[end] === '\\' ? 2 : 1
      end = Math.min(end, n)
    } else if (command[k] === '$' && command[k + 1] === '{') {
      // `${NAME}` to its brace, so a reference is seen whole.
      const close = command.indexOf('}', k)
      end = close < 0 ? n : close + 1
    } else if (!isQuery && start >= bareFrom && start < bareTo) {
      end = bareTo
      isWhole = false
    } else {
      end = k
      if (mark === ':') {
        while (end < n && !SAID_END.test(command[end]!)) end += 1
        while (end > start && SAID_TAIL.test(command[end - 1]!)) end -= 1
      } else while (end < n && !VALUE_END.test(command[end]!) && !(isQuery && command[end] === '#')) end += 1
      if (!isQuery) [bareFrom, bareTo, isWhole] = [start, end, false]
      // An authorization scheme carries its credential after a space.
      if (/^(?:Bearer|Basic|Digest|Token|token|bearer|basic)$/.test(command.slice(start, end))) {
        let more = end
        while (more < n && (command[more] === ' ' || command[more] === '\t')) more += 1
        if (more > end) {
          end = more
          while (end < n && !VALUE_END.test(command[end]!)) end += 1
          isWhole = true
        }
      }
    }
    // A word is short: a long value is none, and isn't read again to say so.
    const said = mark === ':' && !QUOTES.has(command[k]!) ? command.slice(start, Math.min(end, start + 65)) : undefined
    // A parser's "Unexpected token: punc" names the kind of thing it read.
    const isParsed = said !== undefined && PARSED.has(said.toLowerCase()) && /unexpected token$/i.test(command.slice(Math.max(0, j - 16), j))
    const isProse = isParsed || (said !== undefined && (PROSE.has(said.toLowerCase()) || (CONSTANT.test(said) && isSecretName(said))))
    // After a name that ends in `authorization` the value is the rest of the
    // line, whatever scheme it starts with: `Authorization: ApiKey x`.
    if (said !== undefined && !isProse && k > j + 1 && nameParts(name).at(-1) === 'authorization') {
      // The quote that holds it closes a piece opened before it, or ends a word.
      for (let inner = 0; end < n && command[end] !== '\n' && command[end] !== '\r'; end++) {
        if (closers[end] === 2) inner += 1
        else if (closers[end] === 1 && inner > 0) inner -= 1
        else if (closers[end] === 1 || (inner === 0 && QUOTES.has(command[end]!) && (end + 1 >= n || /\s/.test(command[end + 1]!)))) break
      }
      if (command[end - 1] === '\\') end -= 1
      isWhole = true
    }
    if (!isProse) pushValue(command, spans, start, end)
    // A quoted value, a list or a query's value is passed over whole. A bare
    // value is read on from its name, so in `s/password: .*/password: x/` the
    // second name is found inside the first value.
    if (isWhole) i = Math.max(i, end)
  }
}

// Passwords that no sign follows: SQL's `PASSWORD 'x'` and `IDENTIFIED BY 'x'`,
// and a .netrc line's `password x`.
const SQL_PASSWORD = /\b(?:PASSWORD|IDENTIFIED[ \t]+BY)[ \t]+'([^'\n]*)/gi
const NETRC_LINE = /(?:^|\n)[ \t]*(?:machine[ \t]|default\b)[^\n]*/g
const NETRC_PASSWORD = /(?:^|[ \t])password[ \t]+([^\s'"]+)/g

function wordPasswordRule(command: string, spans: Span[]) {
  for (const m of command.matchAll(SQL_PASSWORD)) {
    const start = m.index + m[0].length - m[1]!.length
    pushValue(command, spans, start, start + m[1]!.length)
  }
  for (const line of command.matchAll(NETRC_LINE)) {
    for (const m of line[0].matchAll(NETRC_PASSWORD)) {
      const start = line.index + m.index + m[0].length - m[1]!.length
      pushValue(command, spans, start, start + m[1]!.length)
    }
  }
}

// ── the second net: a secret by its look ────────────────────────────────────────
// The rules above know a secret by the name before it. This one knows it by
// itself: twelve or more letters and digits that mix as no word, version,
// date or identifier does, at least two runs of each (`Zq7Lm2Rt9Xw4`, a hash).
// `Windows11Pro`, `base64encode`, `utf8`, `node20` and `getUser2` stay, and so
// does a UUID, by the parts before its last. A commit id in a git command stays.
const LOOK_RUN = /[A-Za-z0-9]{12,}/g
const UUID_HEAD = /(?:^|[^0-9A-Za-z])[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-$/i
const COMPACT_DATE = /^\d{8}T\d{4,6}(?:\d{3})?Z?$/

/** Whether a run of letters and digits looks made by a machine: two runs of digits and two of letters at least. */
export function looksMade(run: string): boolean {
  if (COMPACT_DATE.test(run)) return false
  let digits = 0
  let letters = 0
  let was = ''
  for (const c of run) {
    const kind = c >= '0' && c <= '9' ? 'd' : 'l'
    if (kind !== was) {
      if (kind === 'd') digits += 1
      else letters += 1
      was = kind
    }
    if (digits >= 2 && letters >= 2) return true
  }
  return false
}

// A made value that `-` or `_` break into short runs, `Zq7Lm-2Rt9X-w4Kp8-Aa11`:
// digits and both cases of letters, twelve of them at least, and two parts
// or more that each change between letters and digits twice. A file's name
// (`Report-Q3-2025_Final`), a UUID and a pod's name change less.
const JOINED_RUN = /[A-Za-z0-9_-]{14,}/g

function looksJoined(run: string): boolean {
  if (!/[0-9]/.test(run) || !/[a-z]/.test(run) || !/[A-Z]/.test(run)) return false
  let mixed = 0
  let signs = 0
  for (const part of run.split(/[-_]/)) {
    if (!part) return false
    signs += part.length
    let changes = 0
    for (let i = 1; i < part.length; i++) if (part[i]! >= '0' && part[i]! <= '9' !== (part[i - 1]! >= '0' && part[i - 1]! <= '9')) changes += 1
    if (changes >= 2) mixed += 1
  }
  return mixed >= 2 && signs >= 12
}

function lookRule(command: string, spans: Span[], keeps: readonly Span[]) {
  for (const m of command.matchAll(JOINED_RUN)) {
    if (!m[0].includes('-') && !m[0].includes('_')) continue
    // The marks at its ends are a flag's or a sentence's, not the value's.
    const lead = /^[-_]*/.exec(m[0])![0].length
    const run = m[0].slice(lead).replace(/[-_]+$/, '')
    if (looksJoined(run)) spans.push([m.index + lead, m.index + lead + run.length])
  }
  // The words a commit id may stand in, in order, read once from the left.
  const kept = [...keeps].sort((a, b) => a[0] - b[0])
  let at = 0
  for (const m of command.matchAll(LOOK_RUN)) {
    const run = m[0]
    if (!looksMade(run)) continue
    const from = m.index
    // The last part of a UUID, which names a session or a file and is no secret.
    if (run.length === 12 && UUID_HEAD.test(command.slice(Math.max(0, from - 24), from)) && /^[0-9a-f]+$/i.test(run)) continue
    if (/^[0-9a-f]{7,64}$/.test(run)) {
      while (at < kept.length && kept[at]![1] <= from) at += 1
      if (kept.slice(at, at + 8).some(([a, b]) => a <= from && from + run.length <= b)) continue
    }
    spans.push([from, from + run.length])
  }
}

// `scheme://user:password@host`, `://:password@host`, `https://<token>@host`:
// the user's part runs to the last `@` before the path. `gone` is the text
// with a NUL where a sign stood that nobody sees, when it holds any. A password with a `/`
// in it reads as a host and a port that isn't a number: that too runs to the
// last `@` in its word.
const AUTHORITY_END = /[/?#\s"'`\\]/

function urlRule(command: string, spans: Span[], gone?: string) {
  const n = command.length
  // The last `@` in each word, read right to left once.
  const lastAt = new Int32Array(n + 1).fill(-1)
  for (let i = n - 1, at = -1; i >= 0; i--) {
    const c = command[i]!
    if (SPACE.has(c) || c === '\n' || c === '"' || c === "'") at = -1
    else if (c === '@' && at < 0) at = i
    lastAt[i] = at
  }
  let from = 0
  for (;;) {
    const scheme = command.indexOf('://', from)
    if (scheme < 0) return
    const start = scheme + 3
    let end = start
    while (end < n && !AUTHORITY_END.test(command[end]!)) end += 1
    from = Math.max(start, end)
    // Only the authority is searched, so many URLs cost no more than one.
    const inside = command.slice(start, end).lastIndexOf('@')
    let at = inside < 0 ? -1 : start + inside
    if (at < 0) {
      // No `@` before the path: a password with a `/` in it, or no user at all.
      const colon = command.indexOf(':', start)
      const later = lastAt[start] ?? -1
      if (colon < 0 || colon >= end || /^\d*$/.test(command.slice(colon + 1, end))) continue
      // A password that a sign nobody sees cut off before its `@`: the rest
      // of it stands behind the sign, or went with a code that never closed.
      if (later < end && gone?.[end] === '\u0000') spans.push([colon + 1, end])
      if (later < end) continue
      at = later
      from = at + 1
    }
    const user = command.slice(start, at)
    const colon = user.indexOf(':')
    if (colon >= 0) {
      if (at > start + colon + 1) spans.push([start + colon + 1, at])
    } else if (user && !isPlainLogin(user)) spans.push([start, at])
  }
}

// `Bearer <credential>` and `Basic <credential>` wherever they stand. A word
// such as `Basic usage` is not a credential: one has a digit, a capital past
// its first letter, or base64's marks.
const SCHEME = /\b(Bearer|Basic)((?:\\?[ \t])+)([A-Za-z0-9._~+/=-]{8,})/g

function schemeRule(command: string, spans: Span[]) {
  for (const m of command.matchAll(SCHEME)) {
    const credential = m[3]!
    if (!/[0-9+/=]|.[A-Z]/.test(credential)) continue
    const start = m.index + m[1]!.length + m[2]!.length
    spans.push([start, start + credential.length])
  }
}

// Every span replaced by one `…`, overlapping spans as one.
function splice(text: string, spans: Span[]): string {
  if (!spans.length) return text
  spans.sort((a, b) => a[0] - b[0] || b[1] - a[1])
  let out = ''
  let at = 0
  let open: Span | undefined
  for (const span of spans) {
    if (span[1] <= span[0]) continue
    if (open && span[0] <= open[1]) {
      open[1] = Math.max(open[1], span[1])
      continue
    }
    if (open) {
      out += text.slice(at, open[0]) + '…'
      at = open[1]
    }
    open = [span[0], span[1]]
  }
  if (open) {
    out += text.slice(at, open[0]) + '…'
    at = open[1]
  }
  return out + text.slice(at)
}
