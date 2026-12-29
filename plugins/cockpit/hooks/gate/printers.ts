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
const isOpen = (field: string) => /(?:^|[/=])(?:user(?:name)?|e?-?mail|host(?:name)?|server|port|url|website|database|title|region)$/i.test(field)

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

// What hands on what it reads, whole, in part or written another way. `jq keys` and `awk '{print length}'` only tell about it.
const HANDS_ON = new Set('cat tee tr head tail cut fold rev base64 xxd od hexdump sed awk jq'.split(' '))
const handsOn = (call: Call) => HANDS_ON.has(call.program) && !call.args.some(a => /\b(?:keys|length|type|has)\b/.test(a))
// What prints nothing when it works.
const QUIET = new Set('mkdir touch rm cp mv chmod test [ true false : sleep wait trap set unset read exit return'.split(' '))
const isQuiet = (call: Call) => call.isToFile === true || QUIET.has(call.program) || /(?:^| )(?:source|\.)$/.test(call.prefix ?? '')

// `$API_KEY`, `${API_KEY}`, `${API_KEY:-none}`, and `$(…)`, as the reader leaves it. Never `${#API_KEY}` or `${API_KEY:+set}`, which only tell about it.
const EXPANSION = /\$\{([A-Za-z_]\w*)(?::?-([^{}]*))?\}|\$([A-Za-z_]\w*)|\$\(…\)/g

/**
 * Reads what `echo` and `printf` print: a line that stands in the command is
 * known, and what stands before a secret on its line leads to it. Answers
 * whether a secret is among it, and whether anything the reader can't know is.
 */
function echoed(call: Call, isHeldSecret: boolean, told: Told): { isSecret: boolean; isOther: boolean } {
  let isSecret = false
  let isOther = false
  for (const line of printed(call.program, call.args).split('\n')) {
    const found = [...line.matchAll(EXPANSION)].find(m => (m[1] ?? m[3]) === undefined ? isHeldSecret : isSecretName((m[1] ?? m[3])!))
    if (!found) {
      if (/[$`]/.test(line)) isOther = true
      else told.known.push(line.trim())
      continue
    }
    isSecret = true
    const lead = line.slice(0, found.index)
    if (/[$`]/.test(lead)) isOther = true
    // A sign alone (`- `) leads to other lines too.
    else if (/\w\w/.test(lead) && told.leads.length < 20) told.leads.push(lead)
    // Where the variable isn't set, this is all that is printed.
    told.known.push(lead.trim(), (lead + (found[2] ?? '')).trim())
  }
  return { isSecret, isOther }
}

/** What a command says about its output, if it prints a secret. */
export function secretsPrinted(command: string, isPowerShell = false): Told | undefined {
  if (!MIGHT.test(command)) return undefined
  const { calls, isUnsure } = readCalls(command, isPowerShell)
  const told: Told = { isAlone: !isUnsure, known: [], leads: [] }
  let hasSecret = false
  // What the next program of a pipe reads is a secret; and what the `$(…)`s so far hold.
  let isCarried = false
  let isHeld = false
  let isOtherHeld = false
  for (const [k, call] of calls.entries()) {
    const isEcho = call.program === 'echo' || call.program === 'printf'
    let isSecret: boolean = call.hasPipedInput && isCarried ? handsOn(call) : !asksHelp(call.args) && PRINTS[call.program]?.(call.args) === true
    let isOther: boolean = !isSecret && !isQuiet(call)
    if (isEcho) ({ isSecret, isOther } = echoed(call, isHeld && !isOtherHeld, told))
    // `printenv API_KEY HOME` prints both.
    if (call.program === 'printenv' && isSecret) isOther = !call.args.every(a => a.startsWith('-') || isSecretName(a))
    const next = calls[k + 1]
    const isFeeding = next?.hasPipedInput === true && next.isSubstituted === call.isSubstituted
    isCarried = isFeeding && isSecret
    if (isFeeding || call.isToFile) continue
    if (call.isSubstituted) {
      isHeld ||= isSecret
      isOtherHeld ||= !isSecret
      continue
    }
    hasSecret ||= isSecret
    if (isOther) told.isAlone = false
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
    // It may print one: what looks made is hidden, and the rest stays.
    told = { isAlone: false, known: [], leads: [] }
  }
  if (!told) return
  underWay.set(e.tool_use_id, told)
  if (underWay.size > 200) underWay.delete(underWay.keys().next().value as string)
}

/** What the command of a call said about its output, if it prints a secret. */
export const toldBy = (id: unknown): Told | undefined => (typeof id === 'string' ? underWay.get(id) : undefined)
