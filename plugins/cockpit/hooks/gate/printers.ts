// Output that is secret only because of its command: `op read …`,
// `printenv API_KEY`, `echo "$DB_PASSWORD"`. Nothing in the text says so, and the
// row the redactor screens holds the call's id and not its command. So the
// command is read as the call starts, and what it says is kept under that id.
//
// No `$` here.
import { printed, readCalls } from './calls'
import type { Call } from './calls'
import { isSecretName } from './redact'
import type { Told } from './redact'
import { bodiesIn } from './shell'

// Past this a command isn't read: thousands of variables take the shell reader seconds, before anything runs.
const LONGEST = 64 * 1024
// Looked for before the command is read: most commands hold none of these words.
const MIGHT = /secret|token|pass|pwd|credential|key|\bop\b|\bvault\b|\bssm\b/i

/** The value of a flag, written `--field x`, `--field=x` or `-field=x`. */
function flag(args: readonly string[], ...names: string[]): string | undefined {
  for (const [k, arg] of args.entries()) {
    const at = arg.indexOf('=')
    if (names.includes(at < 0 ? arg : arg.slice(0, at))) return at < 0 ? (args[k + 1] ?? '') : arg.slice(at + 1)
  }
  return undefined
}

const runs = (args: readonly string[], verbs: string) => ` ${args.filter(a => !a.startsWith('-')).join(' ')} `.includes(` ${verbs} `)
// A field of a login that is no secret: `op://vault/item/username`.
const isOpen = (fields: string) => fields.split(',').every(field => /(?:^|[/=])(?:user(?:name)?|e?-?mail|host(?:name)?|server|port|url|website|database|title|region)$/i.test(field))

const asksHelp = (args: readonly string[]) => args.some(a => a === '--help' || a === '-h')

/** The programs that print a secret and no name beside it, by the arguments that make them. */
const PRINTS: Record<string, (args: readonly string[]) => boolean> = {
  op: args =>
    (runs(args, 'read') && flag(args, '-o', '--out-file') === undefined && !args.some(a => a.startsWith('op://') && isOpen(a.replace(/\?.*$/, '')))) ||
    (runs(args, 'item get') && args.includes('--reveal') && !isOpen(flag(args, '--fields') ?? 'username')),
  printenv: args => args.some(isSecretName),
  gcloud: args => runs(args, 'secrets versions access') && flag(args, '--out-file') === undefined,
  firebase: args => args.some(a => /^(?:functions|apphosting):secrets:access$/.test(a)),
  security: args => args.some(a => /^find-(?:generic|internet)-password$/.test(a)) && args.includes('-w'),
  aws: args => (runs(args, 'secretsmanager get-secret-value') || (/\bssm get-parameter/.test(args.join(' ')) && args.includes('--with-decryption'))) && /Secret(?:String|Binary)|Value/.test(flag(args, '--query') ?? ''),
  kubectl: args => args.includes('get') && args.some(a => /^secrets?(?:\/|$)/.test(a)) && args.some(a => /(?:jsonpath|go-template)[\w-]*=.*\.(?:data|stringData)\b/.test(a)),
  vault: args => (runs(args, 'kv get') || runs(args, 'read')) && !isOpen(flag(args, '-field', '--field') ?? 'username'),
  doppler: args => runs(args, 'secrets get') && args.includes('--plain') && args.some(isSecretName),
}

// Of a command that wasn't read: it may print one. What looks made is hidden, and the rest stays.
const UNREAD: Told = { isAlone: false, known: [], leads: [] }

/** What a program prints: a secret, perhaps one, something else, or nothing. */
type Says = 'secret' | 'maybe' | 'other' | 'nothing'

// What hands on what it reads, whole, in part or written another way; and what only tells about it, or takes it away.
const HANDS_ON = new Set('cat tee tr head tail cut fold rev base64 xxd od hexdump sed awk jq grep sort uniq'.split(' '))
const TELLS_ABOUT = new Set('wc shasum sha1sum sha256sum sha512sum md5 md5sum cksum pbcopy'.split(' '))
// What prints nothing when it works.
const QUIET = new Set('mkdir touch rm cp mv chmod test [ true false : sleep wait trap set unset read exit return'.split(' '))
const ECHOES = new Set(['echo', 'printf', 'write-output', 'write-host'])

// The filters that only tell about a value, each whole: `keys[]`, `.pw | length`, `to_entries[].key`. Any other can print the value too, as `awk length` does.
const FIELD = String.raw`(?:\.[\w.[\]]*\s*\|\s*)?`
const TELLS_ONLY: Record<string, RegExp> = {
  jq: new RegExp(String.raw`^\s*${FIELD}(?:keys(?:\[\]|\s*\|\s*(?:\.\[\]|join\("[^"]*"\)))?|length|type|has\("[^"]*"\)|map_values\(type\)|to_entries\s*(?:\[\]|\|\s*\.\[\])\s*(?:\|\s*)?\.key)\s*$`),
  awk: /^\s*\{\s*print\s+length(?:\(\$\d+\))?\s*\}\s*$/,
}
// Beside the filter only how it prints may stand: `--arg type x` takes words of its own, and `-f keys` is a file.
const PLAIN_FLAG = /^(?:-[rcjMSC]+|--(?:raw|compact|join)-output)$/

/** What comes out of a pipe a secret goes into. Of a program it doesn't know, the reader can't say: `docker login --password-stdin`, `python3 -c …`. */
function handedOn({ program, args }: Call): Says {
  if (TELLS_ABOUT.has(program) || (program === 'grep' && args.some(a => /^-[a-zA-Z]*[cql]/.test(a)))) return 'other'
  const filters = args.filter(a => !PLAIN_FLAG.test(a))
  if (filters.length === 1 && TELLS_ONLY[program]?.test(filters[0]!)) return 'maybe'
  return HANDS_ON.has(program) ? 'secret' : 'maybe'
}

// `$API_KEY`, `${API_KEY}` and `${API_KEY:-none}`, PowerShell's `$env:API_KEY` too. `${#API_KEY}` only tells about it,
// and `${API_KEY:+set}` prints another word in its place, which can hold the variable again.
const EXPANSION = /\$\{(?:env:)?([A-Za-z_]\w*)(?![\w]|:?\+)([^{}]*)\}|\$(?:env:)?([A-Za-z_]\w*)/gi

/**
 * Reads what `echo` and `printf` print: a line that stands in the command is
 * known, and what stands before a secret on its line leads to it. `held`: what
 * the `$(…)`s print that stand in a text of their own (`bash -c '… $(op read …)'`).
 */
function echoed(call: Call, told: Told, held: Says): Says[] {
  return printed(call.program, call.args).split('\n').map(line => {
    const found = [...line.matchAll(EXPANSION)].find(m => isSecretName((m[1] ?? m[3])!))
    if (!found) {
      if (/[$`]/.test(line)) return /\$\(|`/.test(line) ? held : 'other'
      told.known.push(line.trim())
      return 'nothing'
    }
    const before = line.slice(0, found.index)
    // After another expansion (`at $(…) key $API_KEY`) only what stands between the two is known.
    const isStart = !/[$`]/.test(before)
    const lead = isStart ? before : (/[^$`})\w][^$`})]*$/.exec(before)?.[0] ?? '')
    // A sign alone (`- `) leads to other lines too.
    if (/\w\w/.test(lead) && told.leads.length < 20) told.leads.push({ text: lead, isStart })
    // Where the variable isn't set, this is all that is printed.
    told.known.push(before.trim(), (before + (/^:?[-=](.*)$/.exec(found[2] ?? '')?.[1] ?? '')).trim())
    return 'secret'
  })
}

// Stands for a `$(…)` that prints a secret: a name that says so, which the shell reader then follows like any other.
const HELD = '$COCKPIT_HELD_SECRET'

/** The command with `$(op read …)` and `` `op read …` `` written as a secret's variable, wherever they stand. */
function withHeld(command: string, isPowerShell: boolean, told: Told, depth: number): string {
  let text = command
  for (const body of new Set(bodiesIn(command, isPowerShell))) {
    const inner = secretsPrinted(body, isPowerShell, depth + 1)
    if (!inner) continue
    told.known.push(...inner.known)
    text = text.replaceAll(`$(${body})`, HELD).replaceAll(`\`${body}\``, HELD)
  }
  return text
}

/** What a command says about its output, if it prints a secret. */
export function secretsPrinted(command: string, isPowerShell = false, depth = 0): Told | undefined {
  if (!MIGHT.test(command)) return undefined
  if (depth > 4 || command.length > LONGEST) return UNREAD
  const told: Told = { isAlone: true, known: [], leads: [] }
  const { calls, isUnsure } = readCalls(withHeld(command, isPowerShell, told, depth), isPowerShell)
  if (isUnsure) told.isAlone = false
  let hasSecret = false
  // One that prints a secret makes the others uncertain: which of them a word holds isn't known.
  let held: Says = 'nothing'
  // What the next program of a pipe reads.
  let carried: Says = 'nothing'
  for (const [k, call] of calls.entries()) {
    const isFed = call.hasPipedInput === true && (carried === 'secret' || carried === 'maybe')
    let says: Says[]
    if (isFed && (call.hasHiddenArgs || !ECHOES.has(call.program))) {
      // `xargs echo` prints the words it is handed.
      const out = call.hasHiddenArgs && ECHOES.has(call.program) ? 'secret' : handedOn(call)
      says = [out === 'secret' ? carried : out]
    } else if (ECHOES.has(call.program)) says = echoed(call, told, held === 'nothing' ? 'other' : held)
    else if (!asksHelp(call.args) && PRINTS[call.program]?.(call.args)) says = ['secret']
    else if (isPowerShell && /^\$env:\w+$/i.test(call.line)) says = [isSecretName(call.line.slice(5)) ? 'secret' : 'other']
    else says = [call.isToFile || QUIET.has(call.program) || /(?:^| )(?:source|\.)$/.test(call.prefix ?? '') ? 'nothing' : 'other']
    // `printenv API_KEY HOME` prints both.
    if (call.program === 'printenv' && !call.args.every(a => a.startsWith('-') || isSecretName(a))) says.push('other')

    const next = calls[k + 1]
    const isFeeding = next?.hasPipedInput === true && next.isSubstituted === call.isSubstituted
    carried = !isFeeding ? 'nothing' : says.includes('secret') ? 'secret' : says.includes('maybe') ? 'maybe' : 'nothing'
    // What a `$(…)` prints is a word of another command, and no output.
    if (isFeeding || call.isToFile) continue
    const isSecret = says.includes('secret') || says.includes('maybe')
    if (call.isSubstituted) {
      const says: Says = isSecret ? 'secret' : 'other'
      held = held === 'nothing' || held === says ? says : 'maybe'
      continue
    }
    hasSecret ||= isSecret
    if (says.includes('other') || says.includes('maybe')) told.isAlone = false
  }
  return hasSecret ? told : undefined
}

// ── by the call's id ──

// The commands under way that print a secret. A result is stored once, and a call that is refused leaves its own behind.
const underWay = new Map<string, Told>()

/** Keeps what a command says about its output until its result comes. Never throws. */
export function noteCommand(e: { tool?: unknown; tool_use_id?: unknown; command?: unknown; run_in_background?: unknown }): void {
  // In the background it answers with a task's id, and prints into a file.
  if (typeof e.tool_use_id !== 'string' || typeof e.command !== 'string' || e.run_in_background === true) return
  let told: Told | undefined
  try {
    told = secretsPrinted(e.command, e.tool === 'PowerShell')
  } catch {
    told = UNREAD
  }
  if (!told) return
  underWay.set(e.tool_use_id, told)
  if (underWay.size > 200) underWay.delete(underWay.keys().next().value as string)
}

/** What the command of a call said about its output, if it prints a secret. */
export const toldBy = (id: unknown): Told | undefined => (typeof id === 'string' ? underWay.get(id) : undefined)
