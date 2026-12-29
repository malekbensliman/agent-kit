// The secret redactor's rules: credentials in tool output are replaced before
// the model reads them, and every other byte is left as it was.
//
// Being wrong costs both ways. Claude edits files by quoting them back, so a
// line masked wrongly makes the next Edit fail, and a mask Claude copies into a
// file destroys the secret in it. So it masks only what it is sure of, and the
// mask says what it is: `[GitHub token hidden by the cockpit]`.
//
// Sure means: a credential's own shape, wherever `findTokens` sees one (the
// search the cockpit draws with too: a private key block, a key under a color,
// after a written-out `\n`, folded over lines); a password in a URL; and the
// value of a variable whose name says it's a secret, in `NAME=value`,
// `name: value`, TOML, JSON (inside JSON too), printed objects and tables. Google's
// `AIza…` keys are public by design (Firebase web keys), and a name with a
// public prefix (`NEXT_PUBLIC_…`) makes no secret of its value, though a token
// under it is still a token; placeholders and code that only names a secret
// are left alone.
//
// No `$` here. Linear in the text: a megabyte takes about a second.
import { isLocalHost } from '../model'
import { TOKEN_SHAPES, UNSEEN, findTokens } from '../shared/secrets'

export type Hit = { kind: string; name?: string }

type Span = { start: number; end: number; text: string; hit: Hit; rank: number }

export const MARK = 'hidden by the cockpit'
const masked = (what: string) => `[${what} ${MARK}]`
// The redactor's own notes, as Claude reads them back and shows them again: `-p[password hidden by the cockpit]`.
// Only what it prints itself: `[<a key> hidden by the cockpit]`, written by somebody else, is a key in brackets.
const NOTE = /\[([^[\]\n]{1,60}) hidden by the cockpit\]/g
const LABELS = new Set(['value', 'password', 'token', 'private key', ...TOKEN_SHAPES.map(shape => shape.kind)])
/** Where the redactor's own notes stand in a text. */
const notesIn = (text: string) => (text.includes(MARK) ? [...text.matchAll(NOTE)].filter(m => LABELS.has(m[1]!)).map(m => ({ from: m.index, to: m.index + m[0].length })) : [])
const hasNote = (text: string) => notesIn(text).length > 0

// A text without the blanks at its end. Counted and not matched: a pattern for blanks before an end
// (`[ \t]+$`) starts anew at every blank of a long run that stands in the middle, and takes the square of its length.
function withoutBlanksAtEnd(text: string): string {
  let end = text.length
  while (end > 0 && (text[end - 1] === ' ' || text[end - 1] === '\t')) end--
  return end === text.length ? text : text.slice(0, end)
}

// ── what is no secret ──

// A stand-in is a sign, a name for the thing, or words that tell the reader what
// to put there. Words alone: `q8w7e6-5r4t3y2-token` ends in one and is a value.
const PLACEHOLDER =
  /^(x+|\*+|\.{2,}|…+|-+|_+|#+|0+|<[^>\n]{0,80}>|\([^)\n]{0,80}\)|\[[^\]\n]{0,80}\]|\{\{[^}\n]{0,80}\}\}|\{[^}\n]{0,80}\}|%[A-Za-z_]+%|changeme|change[-_]?me|change[-_]?this|replace[-_]?me|todo|tbd|tba|none|null|nil|undefined|empty|example|placeholder|dummy|fake|redacted|masked|hidden|secret|secrets|password|passwd|pass|token|key|apikey|api[-_]key|string|str|number|boolean|bool|object|integer|int|any|unknown|sample[a-z]*|xxx[^A-Za-z]*|\d+ bytes)$/i
// Passwords everybody knows: a development default on this machine, and a real
// one anywhere else (`postgres://postgres:postgres@db.prod.acme.com`).
const WELL_KNOWN = /^(postgres|root|admin|guest|mysql|default|demo|test|testing)$/i
const WORDS = /^[A-Za-z]+(?:[-_ .][A-Za-z]+)*$/
const TELLING = /^(?:your|my|insert|enter|put|add|paste|sample|examples?|replace|change|generate|fill|set|use|dev|test|local|dummy|fake|insecure|xxx+)[-_ ]|[-_ ]here$|[-_](?:secret|token|key|password|pass|pwd|credentials?)$/i

// An elided example (`sk-...`, `ghp_xxxx`) is no key either.
// So is a known prefix filled with one character: `sk_test_XXXX…`, `npm_0000…`, `sk-ant-api03-XXXX…`.
const isFilled = (value: string) => /^(.)\1{7,}$/.test(value.replace(/^(?:[A-Za-z0-9]{1,8}[_-]){1,3}/, ''))
const isStandIn = (value: string) =>
  PLACEHOLDER.test(value) || (WORDS.test(value) && TELLING.test(value)) || /^(.)\1*$/.test(value) || /(\.\.\.|…)$/.test(value) || /^[A-Za-z]{1,12}[-_.]?(x{3,}|X{3,}|\*{3,})$/.test(value) || isFilled(value)
const isPlaceholder = (value: string) => isStandIn(value) || WELL_KNOWN.test(value)

// A name that says its value is made for the browser. It keeps the name from
// giving a value away, and excuses nothing with a credential's own shape: a
// service key pasted under `NEXT_PUBLIC_…` is the mistake most worth catching.
const PUBLIC_PREFIX = /^(NEXT_PUBLIC_|VITE_|REACT_APP_|EXPO_PUBLIC_|PUBLIC_|NUXT_PUBLIC_|GATSBY_|STORYBOOK_|VUE_APP_)/i

// A name's last part that says the value is about a secret, not the secret.
// LIMIT and BUDGET: a count of tokens (`TOKEN_LIMIT`), not one.
const META = new Set(
  'URL URI URLS ENDPOINT HOST HOSTS PORT FILE FILES PATH DIR NAME NAMES ID IDS TTL EXPIRY EXPIRES EXPIRATION EXPIRE LENGTH LEN MIN MAX TYPE HEADER PREFIX SUFFIX FORMAT ALGORITHM ALG MODE ENABLED DISABLED REQUIRED COUNT SIZE VERSION REF ARN HINT SOURCE PROVIDER LOCATION REGION KIND NAMESPACE SCOPE SCOPES AUDIENCE ISSUER FIELD ENV VAR VARIABLE LABEL ROTATION POLICY RULES STRENGTH TIMEOUT LIFETIME DURATION AGE SECONDS MINUTES HOURS DAYS MS COOKIE STORAGE PARAM QUERY HASH ENCODING CHARSET RESET RETRIES HELPER COMMAND CMD LIMIT LIMITS BUDGET USAGE USED EXPIRED INVALID MISSING MISMATCH ERROR MESSAGE MSG TITLE DESCRIPTION HELP PLACEHOLDER PROMPT TOOLTIP STATUS'.split(' '),
)
const SECRET_PARTS = ['SECRET', 'TOKEN', 'PASSWORD', 'PASSWD', 'PASSPHRASE', 'CREDENTIAL', 'APIKEY', 'PRIVATEKEY', 'ACCESSKEY']
// The owner of a key that is no secret: `CACHE_KEY`, `PUB_KEY`, a file's key (`OBJECT_KEY`).
const KEY_OWNERS_NOT_SECRET = new Set('PRIMARY SORT PARTITION CACHE FOREIGN PUBLIC PUBLISHABLE PUB SITE GPG SSH IDEMPOTENCY LOOKUP MAP OBJECT ROUTING SHARD TRANSLATION I18N HOT SHORTCUT MENU GROUP ROW RECORD DEDUP UNIQUE CONFIG REDIS FILE IMAGE ASSET'.split(' '))
// `S3_KEY` is an object's place in a bucket for some and their secret key for
// others: the name says secret, and the value decides (isStoragePath).
const STORAGE_OWNERS = new Set('S3 GCS R2 BUCKET BLOB STORAGE'.split(' '))
// A plural holds several or counts them: `SERVICE_TOKENS=a,b`, `MAX_TOKENS=4096`. The value decides (isCount).
const PLURALS = new Set('TOKENS SECRETS PASSWORDS CREDENTIALS APIKEYS'.split(' '))
// A word after `secret` that names what deals with secrets: `secretScan: "no known key found, 53 files"`.
const ABOUT_SECRETS = new Set('SCAN SCANS SCANNER SCANNED MANAGER STORE STORES LIST LISTS RULE CHECK CHECKS FINDINGS REPORT'.split(' '))
// A token that pages through a list and signs nobody in: `nextPageToken`, AWS's `NextToken`, `--page-token`.
// Claude has to copy it into the next call to read on. A field of an answer is written so; `SYNC_TOKEN=…` in
// capitals is somebody's variable, and a secret.
const PAGING_OWNERS = new Set('PAGE NEXT PREV PREVIOUS CONTINUATION CONTINUE SYNC CURSOR RESUME START STARTING PAGINATION'.split(' '))
const isPagingName = (parts: readonly string[]) => parts.at(-1) === 'TOKEN' && PAGING_OWNERS.has(parts.at(-2) ?? '')
// A part that holds a secret's word and names something else: a tokenizer, the `jsonwebtoken` and `tiktoken` packages.
const NOT_SECRET_PART = /^TOKENI[SZ]|^(?:JSONWEBTOKEN|TIKTOKEN)$/
// A part at the end that names an environment: `DOTENV_PRIVATE_KEY_PRODUCTION` is a key.
const ENV_PARTS = new Set('PRODUCTION PROD STAGING STAGE DEV DEVELOPMENT TEST TESTING LOCAL LIVE CI PREVIEW'.split(' '))

/** The parts of a name: `DB_PASSWORD`, `githubToken` and `api-key` split alike. */
export const nameParts = (name: string) =>
  name
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toUpperCase()
    .split(/[^A-Z0-9]+/)
    .filter(Boolean)

/** Whether a name leaves it to the value: a count under a plural, a file's place under a storage key. */
function isExcusedByName(name: string, value: string, sep = ''): boolean {
  const parts = nameParts(name)
  // Only a number is a count; in a log, others may follow it (`input_tokens=12, output_tokens=6`, `tokens=1000: {…}`).
  if (parts.some(p => PLURALS.has(p)) && /^[~≈]?\d[\d_,.]*(?:e[-+]?\d+)?[kKmMbB]?(?:$|[,;:]?(?:[ \t]|$))/.test(value)) return true
  // `pass` alone is what a test did, before a count or the test's file: `pass: 12 fail: 0`, `PASS: tests/unit.sh`.
  // After `=` it is a value, a number too.
  if (sep === ':' && parts.length === 1 && parts[0] === 'PASS' && (/^\d+(?:$|[\s,;])/.test(value) || isStoragePath(value))) return true
  // `PASS: test_login`, as a test runner shouts it.
  if (name === 'PASS' && sep === ':' && /^[A-Za-z_][\w./:-]*$/.test(value) && !isMadeWord(value)) return true
  // `secretScan: "no known key found, 53 files"`, `SECRET_STORE=vault`: what looks for secrets or keeps them says
  // so in plain words. A word that reads like chance under such a name is a secret all the same.
  if (ABOUT_SECRETS.has(parts.at(-1) ?? '') && /^SECRETS?$/.test(parts.at(-2) ?? '') && value.length <= 4096 && !value.split(/[\s,;/|"']+/).some(isMadeWord)) return true
  return parts.at(-1) === 'KEY' && STORAGE_OWNERS.has(parts.at(-2) ?? '') && isStoragePath(value)
}

// A part no person named: all three kinds of character, or a long run with no break.
const isMadePart = (p: string) => (p.length >= 6 && /[a-z]/.test(p) && /[A-Z]/.test(p) && /\d/.test(p)) || /[A-Za-z0-9]{24,}/.test(p)

/** A file's place in a bucket: `uploads/2026/report.pdf`, `avatars/me.png`. Never base64, which has slashes too. */
function isStoragePath(v: string): boolean {
  if (v.length > 1024 || !/^[\w.@=~ /-]+$/.test(v)) return false
  const parts = v.split('/')
  if (parts.some(isMadePart)) return false
  return parts.length > 1 || /\.[A-Za-z][A-Za-z0-9]{1,4}$/.test(v)
}

/** Whether a variable's name says its value is a secret. */
export function isSecretName(name: string): boolean {
  if (PUBLIC_PREFIX.test(name)) return false
  const all = nameParts(name)
  let cut = all.length
  while (cut > 1 && ENV_PARTS.has(all[cut - 1]!)) cut--
  const parts = all.slice(0, cut)
  const last = parts.at(-1)
  if (!last || META.has(last) || (isPagingName(parts) && !/^[A-Z][A-Z0-9_]*$/.test(name))) return false
  if (parts.some(p => !NOT_SECRET_PART.test(p) && SECRET_PARTS.some(s => p.includes(s)))) return true
  // `SMTP_PASS`, `DB_PWD`; never `PWD` alone, the working folder.
  if (parts.includes('PASS') || ((last === 'PWD' || last === 'PW') && parts.length > 1)) return true
  // A connection string's own spelling: `Uid=sa;Pwd=…`.
  if (name === 'Pwd') return true
  // `STRIPE_KEY`, `SUPABASE_SERVICE_ROLE_KEY`; not `CACHE_KEY`.
  if (last === 'KEY' && parts.length >= 2) return !KEY_OWNERS_NOT_SECRET.has(parts.at(-2)!)
  return false
}

// ── what a value is ──
// A value is excluded only when it is wholly one of these: a reference to a
// value kept elsewhere, code that computes it, a path, a placeholder.

// A part of a name in code: `user`, `apiKey`, `ApiKey`, `DEFAULTS`; never `kVnQ`.
const WORD_PART = /^(?:[a-z_][a-z0-9_]*|[a-z]+(?:[A-Z][a-z0-9]+)*(?:[A-Z]{2,}[0-9]*)?|[A-Z][a-z0-9]+(?:[A-Z][a-z0-9]+)*(?:[A-Z]{2,})?|[A-Z][A-Z0-9_]*)$/

/** A path, not a random value that starts with a slash: every part a file's name. */
function isPath(v: string): boolean {
  if (!/^(\/|\.\.?\/|~\/|file:)/.test(v)) return false
  const parts = v.replace(/^file:\/*/, '/').split('/').filter(Boolean)
  return parts.every(p => /^[A-Za-z0-9._@~-]+$/.test(p) && !(p.length >= 16 && /[a-z]/.test(p) && /[A-Z]/.test(p) && /\d/.test(p)))
}

// Letters and digits that take turns three times or more are no name: `k3f9x2q8`, never `oauth2Token` or `sha256`.
const isMixedRun = (p: string) => (p.match(/\d(?=[A-Za-z])|[A-Za-z](?=\d)/g)?.length ?? 0) >= 3

/** A value that is wholly a reference or code: `$NAME`, `${…}`, `name(…)`, `process.env.X`, a path, a YAML tag. */
export function isReference(v: string): boolean {
  return (
    // `$TOKEN`, `$db_pass`; not `$ecr3tPw9…`, a value that starts with a dollar.
    /^\$(?:[A-Z_][A-Z0-9_]*|[a-z_][a-z0-9_]*)$/.test(v) ||
    /^\$\{.*\}$/.test(v) ||
    /^\$\(.*\)$/.test(v) ||
    // A call or an index, to its end: `getToken()`, `os.environ["X"]`, `z.string().min(8)`.
    /^[A-Za-z_$][\w$]*(?:(?:\.|::)[A-Za-z_$][\w$]*)*\s*\(.*\)[!;]?$/.test(v) ||
    /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*(?:\[.*\]|<.*>)[!;]?$/.test(v) ||
    // A member of names: `process.env.TOKEN`, `user.password`, `var.db_password`.
    (v.includes('.') && v.replace(/!$/, '').split('.').every(p => WORD_PART.test(p) && !isMixedRun(p))) ||
    // A YAML tag: `!Ref DbPassword`, `!Sub '…'`.
    /^![A-Za-z]+(?:\s|$)/.test(v) ||
    // Where a secret manager keeps it: `op://vault/item/field`, `vault:secret/data/x#y`,
    // Google's `projects/1/secrets/x/versions/latest`, AWS's `arn:aws:secretsmanager:…`.
    /^(?:op|vault|bws|doppler|infisical|sm|gcpsm|awssm|azkv|akv|secret|secrets):\/?\/?[\w.-]/i.test(v) ||
    /^projects\/[\w-]+\/secrets\/[\w.-]+(?:\/versions\/[\w-]+)?$/.test(v) ||
    /^arn:aws[\w-]*:(?:secretsmanager|ssm|kms):/.test(v) ||
    isPath(v)
  )
}

// What a package is pinned to: `^9.0.2`, `>=0.19,<0.20`, `1.0.0-beta.2`, `workspace:*`, `latest`. A package
// can be called `js-tokens` or `password-validator`, and its version is no secret. A number alone is none: it can be a password.
const ONE_VERSION = String.raw`(?:[~^]|[<>=!~]=?[ \t]*)?v?\d+(?:\.(?:\d+|[xX*])){1,3}(?:[-+.][0-9A-Za-z.-]{1,24})?`
const VERSION = new RegExp(`^(?:${ONE_VERSION}(?:[ \\t]*(?:,|\\|\\||[ \\t])[ \\t]*${ONE_VERSION}){0,3}|latest|next|canary|workspace:[~^*]?[\\w.-]{0,24}|catalog:[\\w.-]{0,24})$`)
const isVersion = (v: string) => v.length <= 80 && VERSION.test(v)

// What Markdown sets as code after a colon and is no value: a flag (`--token`), a name without a digit
// (`coverTokens`, `GITHUB_TOKEN`), a file (`.env.local`, `src/a.ts`), a call (`plain()`).
// `Sup3r-Secret!` and `hunter2abc` are none of these.
const isCodeSpan = (v: string) =>
  /^--?[A-Za-z][\w-]*(?:[= ][\w<>.-]*)?$/.test(v) ||
  (/^[A-Za-z_$][A-Za-z_$]*$/.test(v) && !isMadeWord(v)) ||
  (/^[\w.*~/-]+$/.test(v) && !/\d[A-Za-z]|[A-Za-z]\d/.test(v) && (/^[.~/]/.test(v) || v.includes('/') || /\.[a-z]{1,5}$/.test(v))) ||
  /^[A-Za-z_$][\w$.]*\([^()]{0,80}\)$/.test(v)

// A pattern written out, as code holds one under any name: `const PUSH_KEY = /^(push|remote)\./i`, `{ token: /^#/ }`.
// Between its slashes stands a sign that base64 has none of, so a value made of slashes and letters is no pattern.
function isPattern(v: string): boolean {
  if (v[0] !== '/' || v[1] === '/' || v[1] === '*') return false
  const close = v.lastIndexOf('/')
  return close > 1 && /^[dgimsuvy]{0,7}[,;)]?$/.test(v.slice(close + 1)) && /[\\^$()[\]|*?#]/.test(v.slice(1, close))
}

/** Whether a value is a secret's value, and not a placeholder, a reference, a path or code. */
export function isSecretValue(value: string): boolean {
  const v = value.trim()
  if (v.length < 4 || (v.length <= 4096 && hasNote(v))) return false
  // Nothing that excuses a value is this long, but ciphertext.
  if (v.length > 4096) return !/^(?:encrypted:|ENC\[)/.test(v)
  if (isPlaceholder(v) || isReference(v) || isVersion(v) || isPattern(v)) return false
  // kubectl's own words for a value kept elsewhere: `<set to the key 'password' in secret 'db'>  Optional: false`.
  if (v.startsWith('<set to the key ')) return false
  // What a template fills in: Python's `%(token)s`, a route's `:token`.
  if (/^%\(|^%[sd]$|^:[A-Za-z_]\w*$/.test(v)) return false
  if (/^AIza[0-9A-Za-z_-]{30,}$/.test(v)) return false
  // Stripe's publishable keys are public by design, as Firebase's web keys are, and Supabase's anon key.
  if (/^pk_(?:live|test)_[A-Za-z0-9]+$/.test(v) || isAnonKey(v)) return false
  // Ciphertext needs its key to be read (dotenvx's `encrypted:…`, SOPS's `ENC[…]`),
  // and AWS's documented `…EXAMPLE…` keys are in every tutorial.
  if (/^(?:encrypted:|ENC\[)/.test(v) || /EXAMPLE/.test(v)) return false
  return !/^(true|false|null|none|nil|undefined|yes|no|on|off)$/i.test(v)
}

// A label written for people: "Forgot your password?", "API key". Only where
// labels are kept, in JSON and YAML, and never under a variable's name in
// capitals: `DB_PASSWORD="Correct Horse Battery"` is a passphrase.
// A sentence or two is a label as well: "Your session has expired. Sign in again."
const isLabel = (v: string) => v.length <= 240 && /^[A-Z][A-Za-z',]*(?: [A-Za-z',]+[.!?:]?){1,30}$/.test(v)
// Written bare, in small letters too: a docstring, a commit's title, a note (`password: see the vault`,
// `password: the password for the account, at least 8 chars`). Three words at least, and one of them a
// word that only a sentence has: `velvet harbor lantern quartz` is a passphrase.
const SENTENCE_WORD = /(?:^| |\()(?:the|a|an|of|to|for|see|at|is|are|in|and|or|used|use|you|your|this|that|with|from|by|on|be|must|should|not|if|when|as|it)(?:$|[ ,.;:!?)])/i
const isProse = (v: string) =>
  v.length <= 240 && /^[A-Za-z][A-Za-z']*[,.;:]?(?: (?:[A-Za-z][A-Za-z']*|\d{1,4}|\([a-z][a-z ]*\))[,.;:!?]?){2,40}$/.test(v) && (SENTENCE_WORD.test(v) || v.endsWith('.'))
// A sentence that goes on with something that is no word (`pass: the gate answers exactly what next(e) answered`,
// `info not held: .env (looks like a secret)`): three plain words or more open it, one of them a sentence's.
const OPENING_WORDS = /^(?:[A-Za-z][a-z']*[,;:]? ){3,}/
const opensAsProse = (v: string) => {
  const opening = OPENING_WORDS.exec(v.slice(0, 200))?.[0]
  return opening !== undefined && SENTENCE_WORD.test(opening.trimEnd())
}
// Under a name that says passphrase, words are the secret.
const saysPassphrase = (name: string) => nameParts(name).some(p => p.includes('PASSPHRASE'))
// One word of a language, as a file of translations has it under the key `password`: `Passwort`, `Contraseña`,
// `パスワード`. It starts with a capital or isn't English's letters; `sunshine` could be somebody's password.
// Only the key's own word, written out here: any other capitalized word (`Sunshine`, `Welcome`) can be the password.
const TRANSLATED = new Set(
  'passwort kennwort zugangstoken schlüssel geheimnis contraseña clave senha palavra-passe wachtwoord lösenord adgangskode passord salasana hasło heslo jelszó parola şifre пароль токен ключ κωδικός סיסמה パスワード トークン 密码 密碼 令牌 비밀번호 토큰 jeton secreto segredo geheim token password secret'.split(' '),
)
const isForeignWord = (v: string) => v.length <= 40 && TRANSLATED.has(v.toLowerCase())
// A word in one case under a name that says token, key or secret (`{ type: 'keyword', token: 'while' }`,
// `token = "IDENT"`): no token is a short word. Under a password's name a word can be the password.
const isPlainWord = (v: string) => /^(?:[a-z]{1,16}|[A-Z]{1,16}|[a-z]+(?:\.(?:[a-z]+|\d{1,4})){1,6})$/.test(v)
const saysPassword = (name: string) => nameParts(name).some(p => /PASS|PWD/.test(p))

/** Whether a word reads like a name somebody chose: half its letters or more stand in runs of three or more with a vowel among them. */
function readsLikeName(v: string): boolean {
  let letters = 0
  let inWords = 0
  for (const run of v.match(/[A-Z]?[a-z]+|[A-Z]+/g) ?? []) {
    letters += run.length
    if (run.length >= 3 && /[aeiouy]/i.test(run)) inWords += run.length
  }
  return letters < 4 || inWords * 2 >= letters
}

/**
 * A word nobody would write as a name or a word of prose: eight characters or
 * more, a digit or both cases among its letters, and not made of words
 * (`Zq7C6Qc2MmKq`, never `oauth2Client` or `sha256_hash`). It is a value wherever it stands.
 */
const isMadeWord = (v: string) =>
  v.length >= 8 && /^[\w+/=.~!@#%^*-]+$/.test(v) && /[A-Za-z]/.test(v) && (/\d/.test(v) || (/[a-z]/.test(v) && /[A-Z]/.test(v))) && !readsLikeName(v)
// What mixes letters and digits and is no secret: a pattern's range (`A-Za-z0-9`), a host in small letters
// (`sync-x7k2m9q4ba-uc.a.run.app`), an algorithm (`ssh-ed25519`).
const KNOWN_MIX = /[Aa]-[Zz]|0-9|^[a-z0-9-]*(?:\.[a-z0-9-]+)*\.[a-z]{2,10}$|^(?:sk-)?(?:ssh|ecdsa|rsa|dsa)-[a-z0-9-]+$/
// A word before it that says what it is: `commit 8d2c7b1a…`, `session 3f9a1c2e-…`, `request id: …`.
const NAMED_OTHERWISE = /(?:^|[^A-Za-z])(?:commit|session|sha\d*|id|uuid|run|job|build|request|digest|hash|checksum|version|revision|trace|span|container|image|object|branch|release)s?[ \t]*[:=#]?[ \t]*$/i
const isShouted = (name: string) => /^[A-Z][A-Z0-9_]*$/.test(name)

// Where the value is code (`password = secret`, `{ token: value }`), a bare
// name no longer than names are, an expression with spaces or quotes, or a number is code too.
// A bare name that reads like chance is no name: `password = Zq7C6Qc2MmKq` in an INI file is the password.
// Nor is a word with digits and capitals mixed (`Zebra9Lagoon`): people make passwords so.
const isCodeValue = (v: string) => (/^[A-Za-z_]\w{0,63}$/.test(v) && !isMadeWord(v) && !(/\d/.test(v) && /[A-Z]/.test(v) && /[a-z]/.test(v))) || /[\s"'`]/.test(v) || /^-?\d+(?:\.\d+)?$/.test(v)

// After a colon it may be a type: `SecretStr`, `string | null`.
// One capitalized word is a type only when it is a type's word: `Sunshine` and `Welcome` are passwords.
const TYPE_WORD = /^(?:String|Str|Text|Any|Bytes|Buffer|Secret|Token|Password|Key|Credentials?|Number|Int|Integer|Float|Boolean|Bool|Object|Unknown|Never|Void|Null|None|Nil|Undefined|Symbol|Date|Field|Column|Mapped|Optional|Required|Sensitive|Redacted)$/
// A type written out in TypeScript or Python: `readonly string[]`, `[string, Why][]`, `Token & { kind: 'op' }`,
// `Map<string, Secret>`. It is made of names and a type's own signs, and none of its names reads like chance.
const TYPE_SIGN = /\[\]|^readonly |^\[[A-Za-z_]|[A-Za-z_>\]}'"] [&|] [A-Za-z_{'"[]|<[A-Za-z_][^<>]{0,80}>/
function isTypeExpression(v: string): boolean {
  if (v.length > 240 || !/^[\w\s.[\]<>,|&{}:;?'"()-]+$/.test(v) || !TYPE_SIGN.test(v)) return false
  return !(v.match(/[A-Za-z0-9_]+/g) ?? []).some(word => isMadeWord(word) || isMixedRun(word))
}
const isTypeValue = (v: string) =>
  TYPE_WORD.test(v) ||
  isTypeExpression(v) ||
  /^(?:[A-Z][a-z]+){2,4}$/.test(v) ||
  (v.includes('|') && v.split('|').every(p => isPlaceholder(p.trim()) || /^[A-Z][A-Za-z0-9]*$/.test(p.trim()) || isReference(p.trim())))

// `api_key: Optional[str] = None`, `secret: string = ''`, `secrets: [string, Why][] = []`: the value follows the
// `=`. The first `=` is the only place it can stand, so it is looked up and not searched for from every blank.
const TYPE_NAMES = /^[A-Za-z_][\w.[\]<>,| ]*$/
function annotated(value: string): string | undefined {
  const at = value.indexOf('=')
  if (at < 1 || !/\s/.test(value[at - 1]!)) return undefined
  const type = value.slice(0, at).trimEnd()
  const rest = value.slice(at + 1).trimStart()
  return rest && (TYPE_NAMES.test(type) || isTypeExpression(type)) ? rest : undefined
}

// A value written bare in YAML or a log: only one that looks made, not a word.
const looksMade = (v: string) => /[^A-Za-z]/.test(v) || v.length >= 12 || (/[a-z]/.test(v) && /[A-Z]/.test(v))

// ── finding spans ──

// A shape filled in for show: `ghp_` and 36 x's, `xoxb-your-token`, AWS's
// documented key that ends in `EXAMPLE`. A real token is random, and holds none of these.
const isFiller = (token: string) => {
  const body = token.replace(/^[A-Za-z0-9]{1,6}[_-]/, '')
  return new Set(body.replace(/[-_.]/g, '')).size <= 2 || /your|example|placeholder|xxxx|\*\*\*/i.test(token)
}

const KEY_KIND = 'private key'
// What a tool that numbers its lines puts before each: `12→`, `    12\t`.
const NUMBERED = /^[ \t]*\d+(?:→|\t)/

// What has a credential's shape and is none: a shape filled in for show, and
// Supabase's public key. A key block is judged by its lines, never as filler.
const isNoCredential = (kind: string, token: string) => kind !== KEY_KIND && (isFiller(token) || isAnonKey(token))

// A credential's own shape, named by its place in the text as it is. The shared
// search reads the text in every way it can be drawn or taken, so a key under a
// color, after a written-out `\n`, folded over lines or cut off at either end
// is found here as it is on screen. It asks about each hit of each reading by
// itself: a real key with a color's end and the word `example` after it is an
// example only in the reading that runs the two together, and is hidden.
function shapes(text: string, out: Span[]) {
  for (const { kind, from, to } of findTokens(text, isNoCredential)) out.push({ start: from, end: to, text: masked(kind), hit: { kind }, rank: 0 })
}

const KEY_END = /-----END (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/g
// A short line reads like chance, and not like a word, by a digit beside a letter or a capital after a small one.
const BY_CHANCE = /\d[A-Za-z]|[A-Za-z]\d|[a-z][A-Z]/

// The very end of a key (`tail -2 server.key`): the shared search follows a
// key by its long lines, and a short last line alone above an END line is none
// to it. That line is the key's still, when it ends as base64 does or reads
// like chance; a word above an END line is a word. Lines of base64 above it go
// with it; where the search has taken them already, findSpans makes one of the two.
function keyTails(text: string, out: Span[]) {
  if (!text.includes('-----END ')) return
  for (const m of text.matchAll(KEY_END)) {
    // The END line stands alone on its line, after a line number at most.
    const head = text.slice(Math.max(0, m.index - 40), m.index)
    if (head.length === 40 && !head.includes('\n')) continue
    let lineStart = m.index - head.length + head.lastIndexOf('\n') + 1
    if (text.slice(lineStart, m.index).replace(NUMBERED, '').trim()) continue
    let start = m.index
    while (lineStart > 0) {
      const above = lineStart >= 2 ? text.lastIndexOf('\n', lineStart - 2) + 1 : 0
      if (lineStart - above > 400) break
      const line = text.slice(above, lineStart - 1)
      const lead = /^(?:[ \t]*\d+(?:→|\t))?[ \t]*/.exec(line)![0].length
      const body = line.slice(lead).replace(/[ \t\r]+$/, '')
      if (!/^[A-Za-z0-9+/]+={0,2}$/.test(body)) break
      // A key's lines are full but the last, and the last is no word.
      const isLast = start === m.index
      if (isLast ? body.length < 40 && !(body.endsWith('=') || (body.length >= 8 && BY_CHANCE.test(body))) : body.length < 40) break
      start = above + lead
      lineStart = above
    }
    if (start < m.index) out.push({ start, end: m.index + m[0].length, text: masked(KEY_KIND), hit: { kind: KEY_KIND }, rank: 0 })
  }
}

// `postgres://me:pw@db.example.com`: the password alone, to the last `@` before
// the host (`p@ss!w0rd` is one password), and with JSON's `:\/\/` too. A local
// one is a development default, and masking it would break edits of compose files.
const URL_PASSWORD = /\b[a-z][a-z0-9+.-]{1,20}:(?:\\?\/){2}[^\s:/?#@'"<>\\]*:([^\s/?#'"<>]+)@(\[[^\]\s]+\]|[^\s/?#:'"<>@\\]+)/gi
// Hosts kept for examples (RFC 2606): a well-known password there is the manual's.
const EXAMPLE_HOST = /(?:^|\.)example\.(?:com|org|net)$|\.(?:example|test|invalid)$/i

function urlPasswords(text: string, out: Span[]) {
  for (const m of text.matchAll(URL_PASSWORD)) {
    const password = m[1]!
    const host = m[2]!.replace(/^\[|\]$/g, '')
    if (isStandIn(password) || isReference(password) || hasNote(password) || isLocalHost(host)) continue
    // `postgres`, `admin`, `demo`: harmless on this machine only.
    if (WELL_KNOWN.test(password) && EXAMPLE_HOST.test(host)) continue
    const start = m.index + m[0].lastIndexOf(`:${password}@`) + 1
    out.push({ start, end: start + password.length, text: masked('password'), hit: { kind: 'password in a URL' }, rank: 1 })
  }
}

const AUTH = /\b(Bearer|Basic)[ \t]+([A-Za-z0-9._~+/-]{16,}=*)/g
// Where the header is named, written small too (git's `http.….extraheader=AUTHORIZATION: basic …`): the credential
// is the word after a scheme, or the first word where it is no scheme but a key (`Authorization: 9f8e… https://…`).
const AUTH_HEADER = /\bauthorization:[ \t]*/gi
const SCHEMES = new Set(
  'bearer basic token apikey api-key api_key key digest negotiate ntlm kerberos oauth oauth2 hawk mac signature hmac sharedkey sharedkeylite sharedaccesssignature aws aws4-hmac-sha256 aws4-ecdsa-p256-sha256 goog4-rsa-sha256 goog4-hmac-sha256 sso-key ssws dpop bot bearer: splunk geniekey klaviyo-api-key deepl-auth-key pveapitoken mediabrowser vapid mutual scram-sha-1 scram-sha-256 jwt pat private-token custom'.split(' '),
)
// A word that is a key and no scheme's name: a digit in it, or both cases and no reading as a name.
const isKeyWord = (word: string) => word.length >= 8 && (/\d/.test(word) || (/[a-z]/.test(word) && /[A-Z]/.test(word) && !readsLikeName(word)))
// A token is random: digits, or both cases; and nothing a template or a shell fills in (`Bearer ${apiToken}`, `Bearer {{token}}`, `Bearer $(…)`).
const isTokenWord = (value: string) => !isStandIn(value) && (/\d/.test(value) || (/[a-z]/.test(value) && /[A-Z]/.test(value))) && !/^(?:[$#][({]|\$[A-Za-z_]|\{\{|<|%)/.test(value)
const authKind = (scheme: string) => (scheme === 'basic' ? 'basic auth credential' : scheme === 'bearer' || scheme === 'token' ? 'bearer token' : 'authorization header')

function authHeaders(text: string, out: Span[]) {
  for (const m of text.matchAll(AUTH)) {
    const value = m[2]!.length <= 4096 ? withoutClosers(m[2]!) : m[2]!
    if (!isTokenWord(value)) continue
    const start = m.index + m[0].length - m[2]!.length
    out.push({ start, end: start + value.length, text: masked('token'), hit: { kind: authKind(m[1]!.toLowerCase()) }, rank: 2 })
  }
  // The end of the word at a place: the next blank, quote or backslash. One long word full of the header's
  // name is read once.
  let reach = -1
  const wordEnd = (at: number) => {
    if (at < reach) return reach
    reach = at
    while (reach < text.length && !/[\s"'\\]/.test(text[reach]!)) reach++
    return reach
  }
  const take = (start: number, end: number, scheme: string) => {
    // A word too long to judge is no scheme and no stand-in: it goes, and is not cut out to be looked at.
    const length = end - start <= 4096 ? withoutClosers(text.slice(start, end)).length : end - start
    if (length >= 8 && (length > 4096 || isTokenWord(text.slice(start, start + length)))) out.push({ start, end: start + length, text: masked('token'), hit: { kind: authKind(scheme) }, rank: 2 })
  }
  // Where the word that was judged last ends: a header's name inside it (`authorization:.authorization:.…`)
  // starts nothing new, or a long word would be judged once for every name in it.
  let judged = -1
  for (const m of text.matchAll(AUTH_HEADER)) {
    if (m.index < judged) continue
    const first = m.index + m[0].length
    const firstEnd = wordEnd(first)
    if (firstEnd === first) continue
    judged = firstEnd
    let second = firstEnd
    while (text[second] === ' ' || text[second] === '\t') second++
    const secondEnd = second > firstEnd ? wordEnd(second) : second
    const word = firstEnd - first <= 21 ? text.slice(first, firstEnd) : ''
    const isScheme = /^[A-Za-z][A-Za-z0-9_-]*$/.test(word) && (SCHEMES.has(word.toLowerCase()) || !isKeyWord(word))
    if (isScheme && secondEnd > second) take(second, secondEnd, word.toLowerCase())
    else {
      take(first, firstEnd, '')
      // After a key that might be a scheme nobody listed, a second key goes too; an address or a note doesn't.
      if (word && secondEnd - second <= 4096 && isKeyWord(text.slice(second, secondEnd)) && !/^(?:[a-z][a-z0-9+.-]*:\/\/|\()/i.test(text.slice(second, second + 30))) take(second, secondEnd, '')
    }
  }
}

// `Cookie: a=…; b=…` and `Set-Cookie: a=…; Path=/`, as curl, a log and a JSON or JavaScript list of headers print
// them, and as a name and a value: `{"name": "Cookie", "value": "a=…"}`. Each cookie is judged by itself: one that
// signs somebody in goes, and `theme=dark` and Google's `_ga` stay.
const COOKIE_HEADER =
  /\b(?:set-)?cookie(?:\\{0,8}["']?[ \t]*:[ \t]*(?:\[[ \t\r\n]*(?:\d+(?:→|\t)[ \t]*)?)?\\{0,8}["'`]?|\\{0,8}["'][ \t]*,[ \t\r\n]*(?:\d+(?:→|\t)[ \t]*)?(?:(?:\\{0,8}["'])?value(?:\\{0,8}["'])?[ \t]*:[ \t]*)?\\{0,8}["'])/gi
// A cookie or an attribute. A date has a comma inside, and another cookie may follow it: `Expires=Wed, 21 Oct …, b=…`.
// A comma inside a value belongs to it, unless a blank or another name comes next. A name has no bracket of a call
// and no value starts with `=`: `(auth=…` and `a===b` are code.
const COOKIE_PAIR = /expires=(?:[a-z]{3,9},[ \t])?[^;,"'\\\n]{0,40}|([^\s=;,"'`\\(){}]{1,256})(?:=(?!=)(?:\\{0,8}")?((?:[^\s;,"'`\\]|,(?![ \t]|[^\s=;,"'`\\]{1,256}=))*))?/iy
const COOKIE_NEXT = /\\{0,8}["'`][ \t]*,[ \t\r\n]*(?:\d+(?:→|\t)[ \t]*)?\\{0,8}["'`]|(?:\\{0,8}")?[ \t]*[;,][ \t]*/y
// The same with the value first: `{"value": "a=…", "name": "Cookie"}`.
const VALUE_KEY = /\bvalue(?:\\{0,8}["'])?[ \t]*:[ \t]*(?=\\{0,8}["'])/gi
const COOKIE_NAME_AFTER = /[ \t]*,[ \t\r\n]*(?:\d+(?:→|\t)[ \t]*)?(?:\\{0,8}["'])?name(?:\\{0,8}["'])?[ \t]*:[ \t]*\\{0,8}["'](?:set-)?cookie\\{0,8}["']/iy
const COOKIE_ATTRIBUTE = /^(?:max-age|domain|path|samesite|priority|version)$/i
const SIGNS_IN = /sess|sid$|auth(?!or)|token|jwt|csrf|xsrf|remember|login|secret|passw|credential/i

function isCookieSecret(name: string, value: string): boolean {
  if (value.length > 4096) return true
  // What a template or a shell fills in is no value, cut off at a quote too: `sid=${jar["sid"]}`.
  if (!isSecretValue(value) || /^(?:[$#]?[({]|%[({sd]|<)/.test(value)) return false
  // The last part of a name with colons names it; one before it counts under a digit only: `session:web=48213377`,
  // but not a default in minified code (`token:n=defaultFromSomewhere`).
  if (SIGNS_IN.test(name.slice(name.lastIndexOf(':') + 1))) return value.length >= 16 || /\d/.test(value) || (/[a-z]/.test(value) && /[A-Z]/.test(value))
  if (SIGNS_IN.test(name) && /\d/.test(value)) return true
  return value.split(',').some(part => isMadeWord(part) || /[A-Za-z0-9]{24,}/.test(part))
}

/**
 * Reads the cookies of every header of a text, each from its place on. A header's reading ends where the next
 * one starts, so no odd cookie hides the header after it; a header's name inside a value starts none.
 */
function cookiePairs(text: string, headers: readonly { at: number; from: number }[], out: Span[]) {
  const nextSemicolon = finder(text, ';')
  const lineEndFrom = finder(text, '\n')
  let h = 0
  const headerFrom = (at: number) => {
    while (h < headers.length && headers[h]!.at < at) h++
    return headers[h]?.at ?? Infinity
  }
  let read = -1
  // To the end of a line that holds a real header, the word `cookie` inside a value stops nothing: `prefs={"cookie":1}; sid=…`.
  let headerLine = -1
  for (const { at, from } of headers) {
    if (at < read) continue
    read = from
    let isHeader = from <= headerLine || /^(?:;|[^;\n(){}]{1,256}=(?![=>]))/.test(text.slice(read, read + 260))
    while (read < headerFrom(read)) {
      COOKIE_PAIR.lastIndex = read
      const pair = COOKIE_PAIR.exec(text)
      if (pair) {
        const [, name, value] = pair
        const end = pair.index + pair[0].length
        // A name that runs into the next header is a place in a file: `tmp/cookie:12:Cookie: a=…`.
        if (value === undefined && end > headerFrom(read)) break
        read = end
        if (value !== undefined) isHeader = true
        if (name && value && !COOKIE_ATTRIBUTE.test(name) && isCookieSecret(name, value)) {
          out.push({ start: read - value.length, end: read, text: masked('value'), hit: { kind: 'cookie', name }, rank: 3 })
        }
        COOKIE_NEXT.lastIndex = read
        const next = COOKIE_NEXT.exec(text)
        if (next) {
          read += next[0].length
          continue
        }
      }
      // A cookie written against the rules (`name=John Smith`, `prefs={"a":1}`) hides none of those after it.
      const semicolon = isHeader ? nextSemicolon(read) : -1
      const nl = lineEndFrom(read)
      if (semicolon < 0 || (nl >= 0 && semicolon > nl) || semicolon > headerFrom(read)) break
      read = semicolon + 1
      while (text[read] === ' ' || text[read] === '\t') read++
    }
    if (isHeader) {
      const nl = lineEndFrom(read)
      headerLine = nl < 0 ? text.length : nl
    }
  }
}

function cookies(text: string, out: Span[]) {
  if (!/cookie/i.test(text)) return
  cookiePairs(text, [...text.matchAll(COOKIE_HEADER)].map(m => ({ at: m.index, from: m.index + m[0].length })), out)
  const quoteAt = quoteReader(text)
  let read = 0
  for (const m of text.matchAll(VALUE_KEY)) {
    const quoted = m.index >= read ? quoteAt(m.index + m[0].length) : undefined
    if (!quoted) continue
    COOKIE_NAME_AFTER.lastIndex = quoted.close + 1
    if (!COOKIE_NAME_AFTER.test(text)) continue
    // What stands between the quotes and no more: the next header may follow on the same line.
    const inside: Span[] = []
    cookiePairs(text.slice(quoted.start, quoted.end), [{ at: -1, from: 0 }], inside)
    for (const span of inside) out.push({ ...span, start: span.start + quoted.start, end: span.end + quoted.start })
    read = quoted.close + 1
  }
}

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

/** What base64 holds, where that is plain letters; nothing where it is bytes. Reads at most `limit` characters. */
function plainOfBase64(value: string, limit = 400): string | undefined {
  let text = ''
  let bits = 0
  let held = 0
  for (const c of value.slice(0, limit)) {
    const n = BASE64.indexOf(c === '-' ? '+' : c === '_' ? '/' : c)
    if (n < 0) break
    held = ((held << 6) | n) & 0xffff
    bits += 6
    if (bits >= 8) {
      bits -= 8
      const code = (held >> bits) & 255
      if (code < 32 || code > 126) return undefined
      text += String.fromCharCode(code)
    }
  }
  return text
}

// Supabase's anon key is made for the browser, as Firebase's web key is. The
// token says so itself, and nothing around it does: its claims, read whole,
// have `role` `anon` and Supabase for `iss` at the top (`supabase-demo` is the
// local one). A nested claim, the word in another claim's text or another
// issuer says nothing, and what can't be read is no anon key.
const WEB_TOKEN = /^eyJ[\w-]+\.(eyJ[\w-]+)\.[\w-]+$/
const ANON_ISSUERS = new Set(['supabase', 'supabase-demo'])
const LONGEST_CLAIMS = 2048

/** Whether a value is wholly Supabase's public key, by its own claims. */
function isAnonKey(value: string): boolean {
  const part = WEB_TOKEN.exec(value)?.[1]
  if (!part || part.length > LONGEST_CLAIMS) return false
  try {
    const claims: unknown = JSON.parse(plainOfBase64(part, LONGEST_CLAIMS) ?? '')
    if (typeof claims !== 'object' || claims === null || Array.isArray(claims)) return false
    const { role, iss } = claims as { role?: unknown; iss?: unknown }
    return role === 'anon' && typeof iss === 'string' && ANON_ISSUERS.has(iss)
  } catch {
    return false
  }
}

/** Whether base64 holds `name:password` in plain letters, as a registry's login does. */
const isLoginInBase64 = (value: string) => /^[^:]+:.+$/.test(plainOfBase64(value) ?? '')

// Docker's `"auth": "…"` in ~/.docker/config.json: the name and password, in base64.
const DOCKER_AUTH = /"auth"[ \t]*:[ \t]*"([A-Za-z0-9+/]{12,}={0,2})"/g

function dockerLogins(text: string, out: Span[]) {
  for (const m of text.matchAll(DOCKER_AUTH)) {
    const value = m[1]!
    if (!isLoginInBase64(value)) continue
    const start = m.index + m[0].length - 1 - value.length
    out.push({ start, end: start + value.length, text: masked('value'), hit: { kind: 'basic auth credential' }, rank: 2 })
  }
}

// A key as JSON (a JWK): `d`, the primes and `k` are the private half, and
// their names give nothing away. They count only in an object that says `"kty"`.
const JWK = /"kty"[ \t]*:/g
const JWK_PRIVATE = /"(?:d|p|q|dp|dq|qi|k)"[ \t]*:[ \t]*"([A-Za-z0-9_-]{16,}={0,2})"/g
const JWK_REACH = 4096

function jwkParts(text: string, out: Span[]) {
  let covered = 0
  for (const m of text.matchAll(JWK)) {
    if (m.index < covered) continue
    // The object around it, as far as it reaches within a limit either way.
    const floor = Math.max(0, covered, m.index - JWK_REACH)
    const open = text.slice(floor, m.index).lastIndexOf('{')
    const from = open < 0 ? floor : floor + open
    const ahead = text.slice(m.index, m.index + JWK_REACH)
    const close = ahead.indexOf('}')
    const to = m.index + (close < 0 ? ahead.length : close)
    for (const part of text.slice(from, to).matchAll(JWK_PRIVATE)) {
      const value = part[1]!
      const start = from + part.index + part[0].length - 1 - value.length
      out.push({ start, end: start + value.length, text: masked('value'), hit: { kind: KEY_KIND }, rank: 2 })
    }
    covered = to
  }
}

// ── names and values ──
// `NAME=value` (printenv, .env, docker), `name = value` (TOML, INI, the AWS
// files), `name: value` (YAML), `{ name: 'value' }` (printed objects), and
// `"name": "value"` (JSON), JSON inside JSON included: a quote may come with
// backslashes before it, as many as the depth it is written at.
//
// No value is too long to hide: a kubeconfig in base64 is thousands of
// characters. A search for a word's or a bracket's end remembers its answer,
// so that a megabyte of openings with no end is still read once.
const PAIR = /(?:(?<![A-Za-z0-9_$.\\-])(?<!\$\{)|(?<=(?:^|[\n\t→[])-))((?:\\{0,8}["'])?)([A-Za-z_][A-Za-z0-9_.-]{0,80})\1([ \t]*)(:=|=>|=(?![=>~])|:(?![:/]))([ \t]*)/g
// What may stand before a name at the start of a line: a line number, a grep
// prefix, a diff or list mark, `export`.
// A prefix that names no file (`config:`, compose's `web-1  | `) can be a sentence's first word too (`fix: token: …`):
// there the value has to read like chance (LOOSE_PREFIX, below).
const PREFIX = /^[ \t]*(?:\d+(?:→|\t|:)[ \t]*|[^\s:]*[./][^\s:]*:(?:\d+:)?[ \t]*|[^\s:]+:\d+:[ \t]*)?(?:[-+><*][ \t]+|[-+])?(?:(?:export|declare[ \t]+-x|set|ENV|ARG|readonly|local|typeset|const|let|var|val)[ \t]+)?$/
const LOOSE_PREFIX = /^[ \t]*(?:[^\s:|]+:|[\w.-]+[ \t]+\|)[ \t]*(?:[-+><*][ \t]+|[-+])?(?:(?:export|declare[ \t]+-x|set|ENV|ARG|readonly|local|typeset|const|let|var|val)[ \t]+)?$/
// YAML's sign that the value is the indented lines below: `|`, `>`, `|-`, `>+`, `|2-`.
const BLOCK_SIGN = /^[|>](?:[+-][1-9]?|[1-9][+-]?)?$/

/** Where a character next stands, asked from growing places: each stretch of the text is searched once. */
function finder(text: string, needle: string) {
  let from = 0
  let found = -2
  return (at: number) => {
    if (found !== -2 && at >= from && (found < 0 || at <= found)) return found
    from = at
    found = text.indexOf(needle, at)
    return found
  }
}

type Quoted = { start: number; end: number; close: number; depth: number }

/**
 * Reads a quoted value: from the quote at a place to the same quote with as
 * many backslashes before it, wherever that is. Bash's `$'…'` is a quote too.
 * A search ends at the next opening of its kind at the latest, so a text full
 * of openings is still read once.
 */
function quoteReader(text: string) {
  const closeFrom = (from: number, q: string, depth: number, isAnsi: boolean) => {
    // A shell writes a quote inside single quotes as '\'': the value goes on.
    const isShellQuote = q === "'" && depth === 0 && !isAnsi
    let i = from
    for (;;) {
      const j = text.indexOf(q, i)
      if (j < 0) return -1
      if (isShellQuote && text.startsWith("'\\''", j)) {
        i = j + 4
        continue
      }
      let n = 0
      while (j - n - 1 >= i && text[j - n - 1] === '\\') n++
      if (isAnsi ? n % 2 === 0 : n === depth || (depth === 0 && n % 2 === 0)) return j
      i = j + 1
    }
  }
  return (at: number): Quoted | undefined => {
    let k = at
    const isAnsi = text[k] === '$' && text[k + 1] === "'"
    if (isAnsi) k++
    else while (text[k] === '\\' && k - at < 8) k++
    const q = text[k]
    if (q !== '"' && q !== "'" && q !== '`') return undefined
    const depth = k - at - (isAnsi ? 1 : 0)
    const close = closeFrom(k + 1, q, depth, isAnsi)
    return close < 0 ? undefined : { start: k + 1, end: close - depth, close, depth }
  }
}

/** Reads a bare value to the end of its word: the next space, quote or sign of the shell. */
function wordReader(text: string) {
  let end = -1
  const closeParen = finder(text, ')')
  const closeBrace = finder(text, '}')
  return (at: number, lineEnd: number) => {
    if (at < end) return end
    end = at
    while (end < lineEnd) {
      const c = text[end]!
      // `${NPM_TOKEN}`, `$(cat f)`: a reference is read whole, to its bracket.
      if (c === '$' && (text[end + 1] === '{' || text[end + 1] === '(')) {
        const close = (text[end + 1] === '{' ? closeBrace : closeParen)(end)
        if (close > 0 && close < lineEnd) {
          end = close + 1
          continue
        }
      }
      // `SecretStr('**********')`, as pydantic prints a value it keeps: a call is read to its bracket.
      if (c === '(' && end > at && end - at <= 80 && /^[A-Za-z_][\w.]*$/.test(text.slice(at, end))) {
        const close = closeParen(end)
        if (close > 0 && close < lineEnd) {
          end = close + 1
          continue
        }
      }
      // JSON's escaped `\n`, `\t` and `\"` end a value written inside a string.
      if (c === '\\' && /[nrt"]/.test(text[end + 1] ?? '')) break
      if (/[\s"'`;|&)},<>]/.test(c)) break
      end++
    }
    return end
  }
}

/**
 * Where `$(…)`, `${…}` or a call (`SecretStr('…')`) at a place ends on its
 * line: its own bracket, others inside counted. -1 where none starts or none closes.
 */
function fillEnd(text: string, at: number, lineEnd: number): number {
  let from = at + 1
  if (text[at] !== '$') {
    const call = /^[A-Za-z_][\w.]{0,80}\(/.exec(text.slice(at, at + 82))
    if (!call) return -1
    from = at + call[0].length - 1
  }
  const open = text[from]
  if (open !== '(' && open !== '{') return -1
  const close = open === '(' ? ')' : '}'
  let depth = 0
  for (let i = from; i < lineEnd && i - at <= 2048; i++) {
    if (text[i] === open) depth++
    else if (text[i] === close && --depth === 0) return i
  }
  return -1
}

/**
 * The lines of a YAML block below its key (`password: |`): every line indented
 * deeper than the key, blank ones between them included, from the first one's
 * first letter to the last one's end. Line numbers before the lines are read past.
 */
function blockBelow(text: string, lineStart: number, nameAt: number, lineEnd: number): { start: number; end: number; lines: number } | undefined {
  const number = NUMBERED.exec(text.slice(lineStart, Math.min(nameAt, lineStart + 40)))
  const keyColumn = nameAt - lineStart - (number ? number[0].length : 0)
  let start = -1
  let end = -1
  let lines = 0
  let at = lineEnd + 1
  while (at < text.length) {
    let next = text.indexOf('\n', at)
    if (next < 0) next = text.length
    let i = at
    if (number) {
      while (i < next && (text[i] === ' ' || text[i] === '\t')) i++
      const digits = i
      while (i < next && text[i]! >= '0' && text[i]! <= '9') i++
      if (i === digits || (text[i] !== '→' && text[i] !== '\t')) break
      i++
    }
    let c = i
    while (c < next && text[c] === ' ') c++
    const isBlank = c >= next || (text[c] === '\r' && c + 1 >= next)
    if (!isBlank) {
      if (c - i <= keyColumn) break
      if (start < 0) start = c
      end = text[next - 1] === '\r' ? next - 1 : next
      lines++
    }
    at = next + 1
  }
  return start < 0 ? undefined : { start, end, lines }
}

// A line of nothing but base64, as a long value wrapped over lines has them.
const DATA_LINE = /^[ \t]*[A-Za-z0-9+/_-]{16,}={0,2}[ \t\r]*$/

/** Where the lines of base64 below a line end: a quoted value cut off before its quote closed. */
function dataBelow(text: string, lineEnd: number): number {
  let end = lineEnd
  let at = lineEnd + 1
  while (at < text.length) {
    let next = text.indexOf('\n', at)
    if (next < 0) next = text.length
    if (next - at > 400 || !DATA_LINE.test(text.slice(at, next))) break
    end = next
    at = next + 1
  }
  return end
}

/** Where the `{` at a place closes on its line, others inside counted; -1 where it doesn't within a short reach. */
function braceEnd(text: string, at: number, lineEnd: number): number {
  let depth = 0
  for (let i = at; i < lineEnd && i - at <= 512; i++) {
    if (text[i] === '{') depth++
    else if (text[i] === '}' && --depth === 0) return i
  }
  return -1
}

// gcloud's `--set-secrets=DB_PASSWORD=db-password:latest,API_KEY=api-key:2`: each pair names a secret
// in Secret Manager and a version, and Claude needs the names to repeat or change the command.
const SECRET_REFS = /--(?:set|update)-secrets(?:=|[ \t]+)["']?[^\s"']*$/
// Firebase App Hosting's `secret: stripe-secret-key` under `variable: STRIPE_SECRET_KEY` names one too.
const VARIABLE_LINE = /(?:^|\n)[ \t]*(?:\d+(?:→|\t))?[ \t]*(?:-[ \t]+)?variable:[ \t]*\S+[ \t\r]*\n$/
const RESOURCE_NAME = /^[A-Za-z][\w-]{0,254}$/
// A file before a colon says where something stands: `secrets.ts: 412 lines`, `password_reset.py: E501 …`,
// `secrets.yaml:12: password: …`. What follows is judged by its own names. `auth.token: …` and `jwt.secret: …` are
// settings, and Kubernetes keeps whole files under their names (`credentials.json: eyJ0…`): there only a word that
// reads like chance is a value.
const CODE_FILE = /\.(?:[cm]?[jt]sx?|py|go|rs|rb|java|kt|swift|php|sh|zsh|bash|mdx?|sql|vue|svelte|tf|html?|css|log|lock)$/
const DATA_FILE = /\.(?:txt|ini|cfg|conf|ya?ml|json|toml|csv|xml)$/i
// What stands between two quoted words, the first of which ends in the colon: `"password:" must come before "end"`.
const isBetween = (text: string, start: number, end: number) => end - start > 2 && /[\s,.;)]/.test(text[start]!) && /[\s([]/.test(text[end - 1]!)

function pairs(text: string, out: Span[]) {
  let lineStart = 0
  let lineEnd = -1
  const quoteAt = quoteReader(text)
  const wordEnd = wordReader(text)
  const markFrom = finder(text, MARK)
  const hasSecretRefs = text.includes('-secrets')
  for (const m of text.matchAll(PAIR)) {
    const name = m[2]!
    if (!isSecretName(name)) continue
    const at = m.index + m[0].length
    const isDataFile = m[4] === ':' && DATA_FILE.test(name)
    if (m[4] === ':' && (CODE_FILE.test(name) || (isDataFile && /^\d{1,7}[:-]/.test(text.slice(at, at + 9))))) continue
    if (at > lineEnd) {
      lineStart = text.lastIndexOf('\n', m.index - 1) + 1
      const nl = text.indexOf('\n', at)
      lineEnd = nl < 0 ? text.length : nl
    }
    const sep = m[4]!
    if (hasSecretRefs && sep === '=' && SECRET_REFS.test(text.slice(Math.max(lineStart, m.index - 400), m.index))) continue
    // `"AWS_SECRET_ACCESS_KEY=" + value`: the string ends at the separator, and holds no value.
    const opener = text[m.index - 1]
    if (!m[1] && (opener === '"' || opener === "'") && text[at] === opener) continue
    const isSpaced = Boolean(m[3] || m[5]) || sep === ':='
    const lead = m.index - lineStart <= 160 ? text.slice(lineStart, m.index) : undefined
    const isFirm = lead !== undefined && PREFIX.test(lead)
    const isLoose = lead !== undefined && !isFirm && LOOSE_PREFIX.test(lead)
    const isLineStart = isFirm || isLoose
    let before = m.index - 1
    while (before > lineStart && before > m.index - 40 && /[ \t]/.test(text[before]!)) before--
    const isInside = /[{,(]/.test(text[before] ?? '')
    let start = at
    let end: number
    let form: 'literal' | 'code' | 'yaml'
    let isBlock = false
    // One word in a line can hold a thousand names, each with the rest of the word for its value.
    let isWord = false
    // A command, a message or an object, of which only a word that reads like chance is a value.
    let isMessage = false
    // `apiKey={apiKey}`, `secret={process.env.X}`: JSX hands over an expression, read to its brace. Only a
    // string written out in it is a value.
    const brace = sep === '=' && !isSpaced && text[at] === '{' ? braceEnd(text, at, lineEnd) : -1
    let inBrace = at
    if (brace > 0) {
      inBrace = at + 1
      while (inBrace < brace && (text[inBrace] === ' ' || text[inBrace] === '\t')) inBrace++
    }
    const quoted = quoteAt(inBrace)
    if (brace > 0 && !(quoted && quoted.depth === 0 && text.slice(quoted.close + 1, brace).trim() === '')) {
      // Only code is an excuse: a name, `a.b`, a call, an expression. A run that reads like chance, or a
      // word with digits and capitals mixed, is a value in braces: ODBC's `Pwd={…};`, `DB_PASSWORD={…}`.
      const inner = withoutBlanksAtEnd(text.slice(inBrace, brace))
      const isName = /^!?[A-Za-z_$][\w$]*$/.test(inner) && !(/\d/.test(inner) && /[A-Z]/.test(inner))
      // JSX hands over expressions; an environment's name or a connection string's field never does.
      const isExpression = !isShouted(name) && text[m.index - 1] !== ';' && (/[\s?:|&+*()[\]{}<>=,'"`]/.test(inner) || inner.startsWith('...'))
      if (isName || isExpression || isReference(inner) || !isSecretValue(inner)) continue
      out.push({ start: inBrace, end: inBrace + inner.length, text: masked('value'), hit: { kind: 'secret variable', name }, rank: 3 })
      continue
    }
    // A value in quotes can run over lines where a shell, a dotenv file or YAML
    // wrote it under a bare name; JSON's strings and escaped quotes end on their line.
    if (quoted && (quoted.close < lineEnd || (isLineStart && !m[1] && quoted.depth === 0))) {
      // A quoted value is a literal wherever it stands; a template that fills something in is code.
      ;({ start, end } = quoted)
      if (text[start - 1] === '`' && end - start <= 4096 && text.slice(start, end).includes('${')) continue
      if (!m[1] && start === at + 1 && isBetween(text, start, end)) continue
      // Markdown sets a name, a flag, a command or a message as code right after a colon (`Flags that carry a
      // secret: \`--token\``, `to get the token: \`gh auth token\``, `a bad token: \`{"error":…}\``).
      if (text[start - 1] === '`' && sep === ':' && !m[1]) {
        const span = end - start <= 4096 ? text.slice(start, end) : ''
        if (span.length <= 240 && isCodeSpan(span)) continue
        isMessage = /[\s"'{}[\]<>]/.test(span)
      }
      // A union of quoted words is a type: `token: "github_webhook" | "trigger_fire"`.
      if (sep === ':' && /^[ \t]*\|[ \t]*["'`]/.test(text.slice(quoted.close + 1, quoted.close + 12))) continue
      form = 'literal'
    } else if (sep === '=>') {
      // A Ruby or PHP hash holds a literal only in quotes; anything else is code
      // or an arrow function (`password => password.trim()`).
      continue
    } else if (isLineStart) {
      // `TOKEN=$(cat ~/.token) && curl …`: a reference is read to its bracket, and no further.
      let filled = fillEnd(text, at, lineEnd)
      const isGlued = filled > 0 && /[^\s;&|]/.test(text[filled + 1] ?? ' ')
      // A call that goes on is code to its line's end: `z.string().min(8)`.
      if (isGlued && text[at] !== '$') filled = -1
      if (isGlued && filled > 0) {
        // `PASSWORD=${X:-a}Fx7…`: something filled in and a value glued to it are one word, and a secret.
        end = wordEnd(filled + 1, lineEnd)
        form = 'literal'
      } else if (text[at] === '"' || text[at] === "'") {
        // `KEY="-----BEGIN …` whose quote never closes: the quote stays, and what
        // the value was wrapped into goes with its first line.
        start = at + 1
        end = dataBelow(text, lineEnd)
        while (end > start && /[ \t\r]/.test(text[end - 1]!)) end--
        form = 'literal'
      } else {
        let rest = filled > 0 ? text.slice(at, filled + 1) : text.slice(at, lineEnd)
        // A megabyte on one line has no comment worth the search.
        const comment = rest.length > 4096 ? -1 : rest.search(/[ \t]#/)
        if (comment >= 0) rest = rest.slice(0, comment)
        let cut = rest.length
        while (cut > 0 && /[ \t\r]/.test(rest[cut - 1]!)) cut--
        rest = rest.slice(0, cut)
        const block = sep === ':' && BLOCK_SIGN.test(rest) ? blockBelow(text, lineStart, m.index, lineEnd) : undefined
        if (block) {
          ;({ start, end } = block)
          isBlock = block.lines > 1
          form = 'literal'
        } else {
          const isCodeLike = /[,;]$/.test(rest)
          end = start + rest.length - (isCodeLike ? 1 : 0)
          form = isCodeLike ? 'code' : sep === ':' ? 'yaml' : isSpaced ? 'code' : 'literal'
          // `apiKey: { type: 'string', pattern: '…' }`: what is in it has names of its own.
          isMessage = sep === ':' && /^\{[ \t]*["']?[\w$-]{1,80}["']?[ \t]*:/.test(rest)
        }
      }
    } else if (isInside && sep === '=' && !isSpaced && (isShouted(name) || isMadeWord(text.slice(at, Math.min(wordEnd(at, lineEnd), at + 4097))))) {
      // `…}, DB_PASSWORD=Zq7… more words`: a name in capitals is an environment's, and a word that reads
      // like chance is nobody's variable. The value is the word, as after `-e`.
      end = wordEnd(at, lineEnd)
      form = /[,)]/.test(text[end] ?? '') && !isMadeWord(text.slice(at, Math.min(end, at + 4097))) ? 'code' : 'literal'
      isWord = true
    } else if (isInside) {
      // In an object or a call: to the `,` or the bracket that ends it.
      let depth = 0
      end = at
      const stop = Math.min(lineEnd, at + 256)
      while (end < stop) {
        const c = text[end]!
        if ('([{'.includes(c)) depth++
        else if (')]}'.includes(c)) {
          if (!depth) break
          depth--
        } else if (c === ',' && !depth) break
        end++
      }
      if (end >= stop && stop < lineEnd) {
        // No end in sight. One long word is a value, hidden to its end; anything else is code.
        end = wordEnd(at, lineEnd)
        if (end - at <= 256) continue
        isWord = true
      }
      while (end > at && /[ \t\r]/.test(text[end - 1]!)) end--
      form = 'code'
    } else if (sep === '=' && !isSpaced) {
      // `-e DB_PASSWORD=…`, `?token=…`: to the next space or quote.
      end = wordEnd(at, lineEnd)
      // git's word diff: `[-DB_PASSWORD=old-]{+DB_PASSWORD=new+}`. The mark that closes the word is no part of it.
      const mark = text[m.index - 1] === '-' && text[m.index - 2] === '[' ? '-]' : text[m.index - 1] === '+' && text[m.index - 2] === '{' ? '+}' : ''
      if (mark && end - at <= 4096) {
        const cut = text.slice(at, Math.min(lineEnd, end + 2)).indexOf(mark)
        if (cut >= 0) end = at + cut
      }
      form = /[,)]/.test(text[end] ?? '') ? 'code' : 'literal'
      isWord = true
    } else {
      // In the middle of a line, after a colon or a spaced `=`: a log's `… user=deploy password: Zq7…`.
      // Prose and code stand there too, so only a word that reads like chance is taken.
      // The name is a word of its own there: `arn:aws:…:secret:db-AbCdEf` names a secret and holds none.
      if (m.index > lineStart && !/[ \t]/.test(text[m.index - 1]!)) continue
      end = wordEnd(at, lineEnd)
      if (end - at > 4096) continue
      isWord = isMadeWord(text.slice(at, end))
      // `the password: it was Zq7… before`: the words behind a password's name, a short way on.
      isMessage = !isWord && sep === ':' && saysPassword(name)
      if (!isWord && !isMessage) continue
      if (isMessage) end = wordEnd(Math.min(lineEnd, at + 120), lineEnd)
      form = 'literal'
    }
    if (isWord && end - start > 4096) {
      // A long word is hidden without a look at each letter again: it is no name, no number and no label.
      const mark = markFrom(start)
      if ((mark < 0 || mark >= end) && !text.startsWith('encrypted:', start) && !text.startsWith('ENC[', start)) {
        out.push({ start, end, text: masked('value'), hit: { kind: 'secret variable', name }, rank: 3 })
      }
      continue
    }
    let value = text.slice(start, end)
    if (form !== 'literal' && sep === ':' && value.length <= 4096) {
      // `api_key: Optional[str] = None`: the value is what follows the type.
      const rest = annotated(value)
      if (rest !== undefined) {
        start = end - rest.length
        const whole = /^(["'`])(.*)\1$/.exec(rest)
        if (whole) {
          start += 1
          end -= 1
          value = whole[2]!
          form = 'literal'
        } else {
          value = rest
          form = 'code'
        }
      }
    }
    const isWords = !isShouted(name) && !saysPassphrase(name)
    // `secret: stripe-secret-key` under `variable:` names a secret kept in Secret Manager.
    // So does a name made of words (`secret: db-password-prod`, `secret: myApiKeySecret`), which no secret is.
    const namesSecret =
      form === 'yaml' &&
      name === 'secret' &&
      RESOURCE_NAME.test(value) &&
      (VARIABLE_LINE.test(text.slice(Math.max(0, lineStart - 200), lineStart)) || (/[-_]|[a-z][A-Z]/.test(value) && !/\d/.test(value) && readsLikeName(value)))
    if (isDataFile) isMessage = true
    const isExcused =
      isMessage ||
      // Lines of a block are a value whatever they hold; one line is judged as any value.
      (isBlock ? hasNote(value) : !isSecretValue(value)) ||
      isExcusedByName(name, value, sep) ||
      (sep === ':' && isWords && (isLabel(value) || isForeignWord(value) || isProse(value))) ||
      // Behind a prefix that names no file the line may be a sentence: only what reads like chance is a value there.
      (isLoose && form !== 'literal' && !BY_CHANCE.test(value)) ||
      (!isShouted(name) && !saysPassword(name) && isPlainWord(value)) ||
      (form === 'code' && (isCodeValue(value) || (sep === ':' && isTypeValue(value)))) ||
      (form === 'yaml' && (isTypeValue(value) || !looksMade(value) || (isWords && opensAsProse(value)))) ||
      namesSecret
    if (isExcused) {
      // A key with something after it (`api_token: Zq7… (rotate this)`, `secret = Zq7… || fallback`): the line
      // reads as a call or as code, and its first word is a key all the same. That word goes, alone.
      // The same in a sentence (`password: it is now Zq7…, please rotate`): each word that reads like chance goes,
      // without what closes or opens the words around it, and the sentence stays.
      if (!isBlock && !isWord && (isMessage || value.includes(' '))) {
        for (const word of value.slice(0, 4096).matchAll(/[^\s"'`()[\]{}<>]{8,256}/g)) {
          const made = word[0].replace(/[,;:.!?]+$/, '')
          if (!isMadeWord(made) || KNOWN_MIX.test(made) || NAMED_OTHERWISE.test(value.slice(Math.max(0, word.index - 24), word.index))) continue
          if (isSecretValue(made)) out.push({ start: start + word.index, end: start + word.index + made.length, text: masked('value'), hit: { kind: 'secret variable', name }, rank: 3 })
        }
      }
      continue
    }
    out.push({ start, end, text: masked('value'), hit: { kind: 'secret variable', name }, rank: 3 })
  }
}

// A file that holds one secret and nothing else, as grep and head name it before what is in it:
// `/run/secrets/db_password:Zq7…`, `config/password.txt:1:Zq7…`, `==> secrets/api_key <==` and the line below.
// The file's name says what it is, or its folder does; only a word that reads like chance is taken.
const ONE_BY_GREP = /^((?:[\w.@~-]{0,80}\/){0,16})([\w.-]{1,80}):(?:\d{1,7}:)?([^\s:]{8,256})[ \t\r]*$/gm
const ONE_BY_HEAD = /^==> ((?:[\w.@~-]{0,80}\/){0,16})([\w.-]{1,80}) <==\r?\n([^\s:]{8,256})[ \t\r]*$/gm

function filesOfOne(text: string, out: Span[]) {
  for (const pattern of [ONE_BY_GREP, ONE_BY_HEAD]) {
    for (const m of text.matchAll(pattern)) {
      const name = m[2]!.replace(DATA_FILE, '')
      const value = m[3]!
      // `db_password:Zq7…` with no folder and no ending is a pair, and read as one.
      if (CODE_FILE.test(name) || (!m[1] && name === m[2]) || !(isSecretName(name) || /(?:^|\/)secrets\/$/.test(m[1]!))) continue
      if (!isMadeWord(value) || KNOWN_MIX.test(value) || !isSecretValue(value)) continue
      const start = m.index + m[0].lastIndexOf(value)
      out.push({ start, end: start + value.length, text: masked('value'), hit: { kind: 'secret variable', name }, rank: 3 })
    }
  }
}

// `--password=…` or `--api-key …` in a listing of processes or a log.
const FLAG = /(?<![A-Za-z0-9_-])--?((?:[a-z0-9]+-)*(?:password|passwd|pass|token|secret|api-?key|access-?key|private-?key|client-secret|auth-token)(?:-[a-z0-9]+)*)(=|[ \t]+)(?=\S)/gi

/** A flag's value without what closes the words around the flag: `(--token=abc)`, `"--token=abc",`. */
// Read from the end by hand, and each sign looked up once: a value of four thousand brackets took the square of that.
function withoutClosers(value: string): string {
  const firstParen = value.indexOf('(')
  const first: Record<string, number> = { '"': value.indexOf('"'), "'": value.indexOf("'"), '`': value.indexOf('`') }
  let end = value.length
  for (;;) {
    let bare = end
    while (bare > 0 && ',;]}'.includes(value[bare - 1]!)) bare--
    const c = value[bare - 1] ?? ''
    const isLoneQuote = first[c] === bare - 1
    const isLoneParen = c === ')' && (firstParen < 0 || firstParen >= bare)
    if (!isLoneQuote && !isLoneParen) return end === value.length ? value : value.slice(0, end)
    end = bare - 1
    while (end > 0 && value[end - 1] === '\\') end--
  }
}

function flags(text: string, out: Span[]) {
  const quoteAt = quoteReader(text)
  const lineEndFrom = finder(text, '\n')
  let runEnd = -1
  for (const m of text.matchAll(FLAG)) {
    const name = m[1]!
    const parts = nameParts(name)
    const last = parts.at(-1)
    if ((last && META.has(last)) || isPagingName(parts)) continue
    const at = m.index + m[0].length
    // A value the shell expands is no literal (`--password=$(cat f)`), and the next flag is no value.
    if (text[at] === '-' || text[at] === '`' || (text[at] === '$' && (text[at + 1] === '(' || text[at + 1] === '{'))) continue
    let start = at
    let end: number
    const nl = lineEndFrom(at)
    // In quotes, JSON's `\"` too (`"uv publish --token \"$PYPI_TOKEN\""`): the value is what stands inside.
    const quoted = text[at] === '"' || text[at] === "'" || text[at] === '\\' ? quoteAt(at) : undefined
    if (quoted && quoted.close < (nl < 0 ? text.length : nl)) ({ start, end } = quoted)
    else {
      // To the next space, whatever stands inside: `--password=ab)cd`, `--password=ab"cd"`.
      if (at >= runEnd) {
        runEnd = at
        while (runEnd < text.length && !/\s/.test(text[runEnd]!)) runEnd++
      }
      end = runEnd
      // A limit may say "hide all of it", never "too long, so show it".
      if (end - at <= 4096) end = at + withoutClosers(text.slice(at, end)).length
    }
    if (end - start <= 4096) {
      const value = text.slice(start, end)
      if (!isSecretValue(value)) continue
      // After a space it may be prose ("--password then"): only a random-looking value counts.
      if (m[2] !== '=' && !(value.length >= 8 && (/\d/.test(value) || (/[a-z]/.test(value) && /[A-Z]/.test(value)) || /[^A-Za-z]/.test(value)))) continue
    }
    // gcloud's `--secret=db-url-prod` names a secret in Secret Manager; it holds none.
    if (/^secret$/i.test(name) && end - start <= 255 && RESOURCE_NAME.test(text.slice(start, end)) && /\bgcloud\b[^\n]*$/.test(text.slice(Math.max(0, m.index - 400), m.index))) continue
    out.push({ start, end, text: masked('value'), hit: { kind: 'secret flag', name: `--${name.toLowerCase()}` }, rank: 4 })
  }
}

// `mysql -u root -pS3cret app`: mysql's password glued to `-p`. A bare `-p`
// asks for it, and `-P` is the port.
const MYSQL = /\b(?:mysql|mysqldump|mysqladmin|mysqlimport|mysqlcheck|mariadb(?:-dump|-admin)?)\b[^\n]{0,200}?[ \t]-p(['"]?)([^\s'"]+)\1(?=[\s;|&)]|$)/g

// `curl -u admin:S3cret https://…` and `docker login -u me -p S3cret`: the password a command line carries.
const CURL = /\bcurl\b[^\n]{0,300}?[ \t](?:-u|--user)[ \t]+(['"]?)[^\s:'"]+:([^\s'"]+)\1(?=[\s;|&)]|$)/g
const DOCKER_LOGIN = /\bdocker[ \t]+login\b[^\n]{0,200}?[ \t]-p[ \t]+(['"]?)([^\s'"]+)\1(?=[\s;|&)]|$)/g

function commandPasswords(text: string, out: Span[]) {
  for (const [pattern, kind] of [[MYSQL, 'mysql password'], [CURL, 'password in a command'], [DOCKER_LOGIN, 'password in a command']] as const) {
    for (const m of text.matchAll(pattern)) {
      const value = m[2]!
      if (!isSecretValue(value) || /^(\$[({]|`)/.test(value)) continue
      const start = m.index + m[0].length - value.length - m[1]!.length
      out.push({ start, end: start + value.length, text: masked('password'), hit: { kind }, rank: 4 })
    }
  }
}

// `sshpass -p VALUE ssh …` and `redis-cli -h … -a VALUE`: an option that is a password behind these programs alone.
// sshpass's own options end where the command it runs begins, so ssh's `-p 2222` is no password (`sshpass -e ssh -p 2222`).
// Between two arguments stand blanks, over lines that end in a backslash too, or, in a list as code and compose
// files write one, a quote and a comma: `["redis-cli", "-a", "…"]`, on one line or several, inside a JSON string too.
const BLANK = String.raw`(?:[ \t]|\\\r?\n)`
const QUOTE = String.raw`\\{0,8}["']`
const LISTED = String.raw`${QUOTE},[ \t]*(?:\r?\n[ \t]*(?:\d+(?:→|\t)[ \t]*)?)?`
const ARG = `(?:${BLANK}+|${LISTED}${QUOTE})`
const SSHPASS_PROMPT = String.raw`P(?:${LISTED}${QUOTE}[^"'\\\n]{0,80}|${BLANK}*(?:\\{0,8}"[^"\n]{0,80}"|'[^'\n]{0,80}'|[^\s"']{1,80}))`
// One blank before `-a`, and not a run of them: read anew from each of the 200 places, a long run took seconds.
const OPTION_PASSWORD = new RegExp(
  String.raw`\bsshpass(?:${ARG}-(?:v{1,3}|${SSHPASS_PROMPT})){0,3}${ARG}-p(?:(${LISTED})|${BLANK}+)?` +
    String.raw`|\b(?:redis|valkey|keydb)-cli\b(?:[^\n|;&]|(?<=(?:\\|["'],)\r?)\n){0,200}?(?:${BLANK}|${LISTED}${QUOTE})-a(?:(${LISTED})|${BLANK}+)`,
  'g',
)
// What follows an option where somebody writes about it: `sshpass -p shows the password to anyone who …`. Only
// these words: a rule that asks whether a sentence follows takes `redis-cli -a foobared set a 1` for one.
const ABOUT_OPTION = /^(?:also|because|does|even|expects?|exposes?|flags?|from|gives?|instead|into|leaks?|makes?|means?|needs?|only|options?|passes|puts?|reads?|sends?|sets?|should|shows?|takes?|then|this|uses?|when|where|which|while|will|with|would)[,.;:]?$/

function optionPasswords(text: string, out: Span[]) {
  if (!text.includes('sshpass') && !text.includes('-cli')) return
  const quoteAt = quoteReader(text)
  const lineEndFrom = finder(text, '\n')
  for (const m of text.matchAll(OPTION_PASSWORD)) {
    const at = m.index + m[0].length
    const nl = lineEndFrom(at)
    const lineEnd = nl < 0 ? text.length : nl
    const quoted = quoteAt(at)
    let start = at
    let end = at
    // What stands between two strings of code is no value: `"sshpass -p " + password + " ssh"`.
    if (quoted && quoted.close < lineEnd) {
      if (isBetween(text, quoted.start, quoted.end)) continue
      ;({ start, end } = quoted)
    } else {
      // In a list a value with no quotes is a name in code, and a value the shell fills in is no literal.
      if (m[1] || m[2] || /^(?:[-`]|\$[({])/.test(text.slice(at, at + 2))) continue
      while (end < lineEnd && !/\s/.test(text[end]!)) end++
      if (end - at <= 4096) end = at + withoutClosers(text.slice(at, end)).length
      while (end > at && ';|&'.includes(text[end - 1]!)) end--
    }
    if (end - start <= 4096) {
      const value = text.slice(start, end)
      // A manual's word in capitals: `-p VALUE`.
      if (!isSecretValue(value) || /^[A-Z_]{1,24}$/.test(value)) continue
      if (!quoted && ABOUT_OPTION.test(value)) continue
    }
    out.push({ start, end, text: masked('password'), hit: { kind: 'password in a command' }, rank: 4 })
  }
}

// Kubernetes and Cloud Run write a variable as two lines: `- name: SESSION_SECRET`, then `value: …`.
// The name's line is found by a short pattern, and the value is read by hand from `value:` at the start of the
// line beside it, to its closing quote or the line's end. A pattern that held the value and the end of the
// line started anew at every `value:` of a long line, and took seconds where a hook has ten.
// What may stand before either at the start of its line: a line number, a diff's `+` or `-`, grep's
// `deploy.yaml-12-` or `deploy.yaml:12:`, blanks, a list's dash. A diff of a Kubernetes file is where this is read most.
const LEAD = String.raw`(?:[ \t]*\d+(?:→|\t))?(?:[+-]|[^\s:]{1,120}?[-:]\d{1,7}[-:])?[ \t]*(?:-[ \t]+)?`
const NAME_ABOVE = /\bname:[ \t]*["']?([A-Za-z_][A-Za-z0-9_.-]{0,80})["']?[ \t]*\r?\n/g
const VALUE_BELOW = new RegExp(`${LEAD}value:[ \\t]*`, 'y')
const VALUE_FIRST = VALUE_BELOW

/** A value that fills the rest of its line: in quotes, or bare with no quote in it, and four characters at least. */
function restOfLine(text: string, at: number, lineEnd: number): { start: number; end: number; isQuoted: boolean } | undefined {
  let end = lineEnd
  while (end > at && (text[end - 1] === ' ' || text[end - 1] === '\t' || text[end - 1] === '\r')) end--
  let start = at
  const quote = text[at]
  const isQuoted = (quote === '"' || quote === "'") && end - at >= 2 && text[end - 1] === quote
  if (isQuoted) {
    start++
    end--
  }
  if (end - start < 4) return undefined
  for (let i = start; i < end; i++) if (text[i] === '"' || text[i] === "'") return undefined
  return { start, end, isQuoted }
}
// The same with the value first, and as JSON, which `gcloud run services describe --format=json`, an ECS task
// definition and the GitHub and Vercel APIs print: `"name": "DB_PASSWORD", "value": "…"`, in either order, on
// one line or two, inside a JSON string too (`\"name\"`).
// The name's line is found first and the line above it is read only under a secret's name: a search
// that starts at every `value:` reads four thousand characters on for each.
const NAME_BELOW = new RegExp(`\\n${LEAD}name:[ \\t]*["']?([A-Za-z_][A-Za-z0-9_.-]{0,80})["']?[ \\t\\r]*(?=\\n|$)`, 'g')
const Q = String.raw`\\{0,8}"`
// Each run of blanks ends at a sign of its own, so that a long one is read once.
const BETWEEN = String.raw`[ \t]*(?:,[ \t]*)?(?:\r?\n[ \t]*)?(?:\d+(?:→|\t)[ \t]*)?`
const JSON_NAMED = String.raw`(?:name|key|variable)${Q}[ \t]*:[ \t]*${Q}([A-Za-z_][A-Za-z0-9_.-]{0,80})${Q}`
// Each is found up to the value's quote, and the value is read from there to the quote that closes it, at any length.
const JSON_NAME_THEN_VALUE = new RegExp(`"${JSON_NAMED}${BETWEEN}${Q}value${Q}[ \\t]*:[ \\t]*(?=\\\\{0,8}")`, 'g')
const JSON_VALUE_FIRST = /"value\\{0,8}"[ \t]*:[ \t]*(?=\\{0,8}")/g
const JSON_NAME_AFTER = new RegExp(`${BETWEEN}${Q}${JSON_NAMED}`, 'y')
// And as attributes, as .NET's and Spring's XML keep one: `<add key="Password" value="…"/>`.
const ATTRIBUTES = /\b(?:name|key)="([A-Za-z_][A-Za-z0-9_.:-]{0,80})"[ \t]+value="([^"\n]{4,})"/g
// A value between tags named for a secret, as Maven's settings.xml keeps one: `<password>…</password>`.
const ELEMENT = /<([A-Za-z][\w.-]{0,60})>([^<>\n]{4,})<\/\1>/g

function namedElsewhere(text: string, out: Span[]) {
  const beside = (name: string, at: number, lineEnd: number) => {
    const value = restOfLine(text, at, lineEnd)
    if (!value) return
    const held = value.end - value.start <= 4096 ? text.slice(value.start, value.end) : undefined
    // A value too long to judge is no word and no label: it goes.
    if (held !== undefined && (!isSecretValue(held) || isExcusedByName(name, held) || !(value.isQuoted || looksMade(held)))) return
    out.push({ start: value.start, end: value.end, text: masked('value'), hit: { kind: 'secret variable', name }, rank: 3 })
  }
  for (const m of text.matchAll(NAME_ABOVE)) {
    if (!isSecretName(m[1]!)) continue
    VALUE_BELOW.lastIndex = m.index + m[0].length
    const found = VALUE_BELOW.exec(text)
    if (!found) continue
    const at = found.index + found[0].length
    const nl = text.indexOf('\n', at)
    beside(m[1]!, at, nl < 0 ? text.length : nl)
  }
  if (text.includes('value')) {
    for (const m of text.matchAll(NAME_BELOW)) {
      const name = m[1]!
      if (!isSecretName(name)) continue
      const lineStart = text.lastIndexOf('\n', m.index - 1) + 1
      VALUE_FIRST.lastIndex = lineStart
      const found = VALUE_FIRST.exec(text)
      if (found && found.index + found[0].length <= m.index) beside(name, found.index + found[0].length, m.index)
    }
    const quoteAt = quoteReader(text)
    const lineEndFrom = finder(text, '\n')
    const take = (name: string, quoted: Quoted) => {
      const value = text.slice(quoted.start, quoted.end)
      if (!isSecretName(name) || !isSecretValue(value) || isExcusedByName(name, value)) return
      out.push({ start: quoted.start, end: quoted.end, text: masked('value'), hit: { kind: 'secret variable', name }, rank: 3 })
    }
    // A JSON string ends on its line.
    const onLine = (at: number) => {
      const quoted = quoteAt(at)
      const nl = lineEndFrom(at)
      return quoted && (nl < 0 || quoted.close < nl) ? quoted : undefined
    }
    for (const m of text.matchAll(JSON_NAME_THEN_VALUE)) {
      const quoted = onLine(m.index + m[0].length)
      if (quoted) take(m[1]!, quoted)
    }
    for (const m of text.matchAll(JSON_VALUE_FIRST)) {
      const quoted = onLine(m.index + m[0].length)
      if (!quoted) continue
      JSON_NAME_AFTER.lastIndex = quoted.close + 1
      const named = JSON_NAME_AFTER.exec(text)
      if (named) take(named[1]!, quoted)
    }
    for (const m of text.matchAll(ATTRIBUTES)) {
      const value = m[2]!
      if (!isSecretName(m[1]!) || !isSecretValue(value) || isExcusedByName(m[1]!, value)) continue
      const start = m.index + m[0].length - 1 - value.length
      out.push({ start, end: start + value.length, text: masked('value'), hit: { kind: 'secret variable', name: m[1]! }, rank: 3 })
    }
  }
  elements(text, out)
}

function elements(text: string, out: Span[]) {
  for (const m of text.matchAll(ELEMENT)) {
    const value = m[2]!.trim()
    // The engine tells Claude its own counts so: `<total_tokens>15000000 tokens left</total_tokens>`.
    if (!isSecretName(m[1]!) || !isSecretValue(value) || isExcusedByName(m[1]!, value) || !looksMade(value)) continue
    const start = m.index + m[1]!.length + 2 + m[2]!.indexOf(value)
    out.push({ start, end: start + value.length, text: masked('value'), hit: { kind: 'secret variable', name: m[1]! }, rank: 3 })
  }
}

// Forms that are fixed and have no false friends.
// ~/.netrc: `machine … login … password VALUE`, on one line or three.
const NETRC = /\b(?:machine[ \t]+\S{1,200}|default)[ \t]*\r?\n?[ \t]*login[ \t]+\S{1,200}[ \t]*\r?\n?[ \t]*password[ \t]+(\S{4,})/g
// .npmrc's `_auth=`: a name and password in base64.
const NPM_AUTH = /(?<![A-Za-z0-9])_auth[ \t]*=[ \t]*"?([A-Za-z0-9+/]{12,}={0,2})/g
// SQL that sets a password: `ALTER USER app WITH PASSWORD '…'`, `IDENTIFIED BY '…'`.
const SQL_PASSWORD = /\b(?:(?:WITH|ENCRYPTED|SET|USER|ROLE)[ \t]{1,8}(?:[\w"]{1,80}[ \t]{1,8}){0,2}?PASSWORD|IDENTIFIED[ \t]{1,8}(?:WITH[ \t]{1,8}\w{1,80}[ \t]{1,8})?BY(?:[ \t]{1,8}PASSWORD)?)[ \t]{1,8}'/gi
// A header a command line carries in quotes: `curl -H 'X-Api-Key: …'`, `--header="X-Auth-Token: …"`.
// Found up to the header's name; the value runs to the quote that opened the argument.
const HEADER_ARG = /(?:[ \t]-H|--header)(?:=|[ \t]+)(\\{0,8}["'])([A-Za-z][A-Za-z0-9_-]{0,60}):[ \t]*/g

/** Where a SQL string that opened before `at` closes on its line: at a quote that isn't doubled. -1 where it doesn't. */
function sqlClose(text: string, at: number): number {
  for (let i = at; ; ) {
    const j = text.indexOf("'", i)
    if (j < 0) return -1
    if (text[j + 1] !== "'") return text.slice(at, j).includes('\n') ? -1 : j
    i = j + 2
  }
}

function fixedForms(text: string, out: Span[]) {
  if (text.includes('login')) {
    for (const m of text.matchAll(NETRC)) {
      const value = m[1]!
      // A manual writes the form itself: `password VALUE`, a word in capitals, with what closes the words around it.
      if (/^[A-Z_]{1,24}[`'",.;)]{0,4}$/.test(value)) continue
      if (isSecretValue(value)) out.push({ start: m.index + m[0].length - value.length, end: m.index + m[0].length, text: masked('password'), hit: { kind: 'password in a netrc file' }, rank: 3 })
    }
  }
  for (const m of text.matchAll(NPM_AUTH)) {
    const value = m[1]!
    if (value.length > 400 || isLoginInBase64(value)) out.push({ start: m.index + m[0].length - value.length, end: m.index + m[0].length, text: masked('value'), hit: { kind: 'basic auth credential' }, rank: 2 })
  }
  for (const m of text.matchAll(SQL_PASSWORD)) {
    const start = m.index + m[0].length
    const end = sqlClose(text, start)
    if (end > start && isSecretValue(text.slice(start, end))) out.push({ start, end, text: masked('password'), hit: { kind: 'password in SQL' }, rank: 3 })
  }
  if (text.includes('-H') || text.includes('--header')) {
    const quoteAt = quoteReader(text)
    const lineEndFrom = finder(text, '\n')
    for (const m of text.matchAll(HEADER_ARG)) {
      const name = m[2]!
      // An Authorization header is read by its own rule, scheme and all.
      if (!isSecretName(name)) continue
      const start = m.index + m[0].length
      const quoted = quoteAt(start - m[0].length + m[0].indexOf(m[1]!))
      const nl = lineEndFrom(start)
      if (!quoted || quoted.end <= start || (nl >= 0 && quoted.close > nl)) continue
      const value = withoutBlanksAtEnd(text.slice(start, quoted.end))
      if (!isSecretValue(value) || isLabel(value) || isProse(value)) continue
      out.push({ start, end: start + value.length, text: masked('value'), hit: { kind: 'secret variable', name }, rank: 3 })
    }
  }
}

// ~/.pgpass: `host:port:database:user:VALUE`, a line of its own. A port has four digits or five and a database's name
// is no number, so `src/a.ts:12:5:error:…` is a place in a file. A colon inside a field has a backslash. A line that is
// commented out holds its password still.
const PGPASS_FIELD = String.raw`(?:[^\s:\\]|\\[\\:]){1,255}`
// No bracket and no quote stands in a host's name: `me@[IPv6:2001:…` is an address.
const PGPASS_HOST = String.raw`(?:[\w.*/@%-]|\\:){1,255}`
const PGPASS = new RegExp(String.raw`^(?:[ \t]*\d+(?:→|\t)|[+-]|([^\s:]{0,200}pgpass[^\s:]{0,20}:(?:\d{1,7}:)?))?[ \t]{0,40}(?:#[ \t]{0,40})?(${PGPASS_HOST}):(\d{4,5}|\*):(?!\d+:)${PGPASS_FIELD}:${PGPASS_FIELD}:([^\r\n]{4,})$`, 'gm')
// The rest of an IPv6 address, where the password would stand: `[IPv6:2001:1234:db8:85a3:0:0:8a2e:370]`.
const REST_OF_ADDRESS = /^[0-9a-f]{0,4}(?::[0-9a-f]{0,4})+(?:\/\d{1,3})?[^0-9a-z:]{0,8}$/i

function pgpassLines(text: string, out: Span[]) {
  for (const m of text.matchAll(PGPASS)) {
    const [, file, host, port] = m
    const value = withoutBlanksAtEnd(m[4]!)
    // The file is named, or the port is Postgres's own or any: then a host may end as a file does (`db.acme.sh`) and
    // the password may hold blanks. Else it can be a line of a file: `notes.md:1204:see:also:…`.
    const isPostgres = file !== undefined || port === '*' || /^[56]43\d$/.test(port!)
    if (!isPostgres && (/\s/.test(value) || CODE_FILE.test(host!) || DATA_FILE.test(host!))) continue
    if (REST_OF_ADDRESS.test(value)) continue
    if (value.length <= 4096 && (!isSecretValue(value) || /^[A-Z_]{1,24}$/.test(value))) continue
    const start = m.index + m[0].length - m[4]!.length
    out.push({ start, end: start + value.length, text: masked('password'), hit: { kind: 'password in a pgpass file' }, rank: 3 })
  }
}

// A default written into the shell or a compose file: `${DB_PASSWORD:-…}`, `:=`, `-`. It is judged like
// any value: `changeme` and `postgres` stay, and a real password kept as the fallback goes.
const DEFAULT = /\$\{([A-Za-z_][A-Za-z0-9_]{0,80}):?[-=]/g

function defaults(text: string, out: Span[]) {
  if (!text.includes('${')) return
  const wordEnd = wordReader(text)
  const lineEndFrom = finder(text, '\n')
  for (const m of text.matchAll(DEFAULT)) {
    const name = m[1]!
    if (!isSecretName(name)) continue
    const at = m.index + m[0].length
    const nl = lineEndFrom(at)
    const lineEnd = nl < 0 ? text.length : nl
    // To the brace that closes it; where none does nearby, to the end of the word.
    const close = braceEnd(text, m.index + 1, lineEnd)
    const end = close > 0 ? close : wordEnd(at, lineEnd)
    // A word with no end in sight is cut out once, not for every default that stands in it: it is no name and no number.
    if (end - at <= 4096) {
      const value = text.slice(at, end)
      if (!isSecretValue(value) || isExcusedByName(name, value)) continue
    } else if (text.startsWith('encrypted:', at) || text.startsWith('ENC[', at)) continue
    out.push({ start: at, end, text: masked('value'), hit: { kind: 'secret variable', name }, rank: 3 })
  }
}

// A table as a terminal, a database or Markdown draws one: cells between `|`, `│` or `║`, or two blanks or a tab
// apart. No sign ties a value to its name there, so the header is kept while the lines go by: `password` over a
// column, or `NAME` and `VALUE` over two. Under those a word with a digit is enough. With no header (`… | grep
// DB_PASSWORD`) only a word that reads like chance beside a secret's name goes.
const TABLE = /secret|token|passw|pwd|_pass|credential|key/i
const RULE_LINE = /^[\s|│┃║+=:_\-─━═┄┈┌┐└┘├┤┬┴┼╔╗╚╝╠╣╦╩╬╟╢╤╧╪╫╭╮╯╰┏┓┗┛┣┫┳┻╋]*$/
const EDGE = /^[ \t]*[|│┃║]/
// A bar parts cells anywhere in a line that starts with one; in any other only with blanks around it.
const BAR = /(?<!\\)[|│┃║]/g
const BAR_BETWEEN = /(?<=[ \t])[|│┃║](?=[ \t]|$)/g
const GAP = /[ \t]{2,}|\t/g
const VALUE_TITLE = /^(?:secret[ _-]?)?values?$/i
const NAME_TITLE = /^(?:(?:secret|env(?:ironment)?|config)[ _-]?)?(?:name|key|variable|secret|setting|parameter|property|field|option|config|env)$/i
const PASSWORD_TITLE = /passw|pwd|[_-]pass$/i
// A column that tells secrets apart and doesn't show them, as `fly secrets list` prints one.
const DIGEST_TITLE = /digest|hash|\bsha|commit|checksum|fingerprint|version|revision|\bid$/i
const TITLE = /^[A-Za-z][\w .()/-]{0,40}$/
const CELL_NAME = /^[A-Za-z_][\w.-]{0,80}$/
// A stored password: `$2b$10$…`, `$argon2id$v=19$…`.
const CRYPT = /^\$[a-z0-9-]{1,12}\$\S{8,}$/
// A heading of several words is about a secret unless it ends in one: `DB password`, never `Password reset fix`.
const isSecretTitle = (title: string) => isSecretName(title) && (!title.includes(' ') || /(?:secret|token|passw(?:or)?d|passphrase|credential|key|pwd)s?$/i.test(title))
// What stands in such a column and is none: another variable's name, an algorithm, a day, a color, a key shown in part.
const NO_CELL_SECRET = /^(?:.*(?:\*{3}|•{3}|\.{3}|…).*|[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+|(?:sha|md|[HREP]S|AES|aes|utf|UTF|SHA|MD)-?\d+|\d{4}-\d\d-\d\d.*|#[0-9A-Fa-f]{3,8})$/

type Cell = { start: number; text: string }
type Head = { cells: Cell[]; lineStart: number; isBarred: boolean; isTitled: boolean; isNumbered: boolean; isRuled: boolean; hasSecrets: boolean }

/** The cells of a line, empty ones too, without what a border leaves outside it at both ends. */
function cellsOf(text: string, from: number, to: number): { cells: Cell[]; isBarred: boolean } {
  const line = text.slice(from, to)
  const isEdged = EDGE.test(line)
  const cells: Cell[] = []
  let at = 0
  const take = (end: number) => {
    const raw = line.slice(at, end)
    const cell = raw.trim()
    cells.push({ start: from + at + (cell ? raw.indexOf(cell) : 0), text: cell })
  }
  let isBarred = false
  for (const bar of line.matchAll(isEdged ? BAR : BAR_BETWEEN)) {
    isBarred = true
    take(bar.index)
    at = bar.index + 1
  }
  if (!isBarred) {
    for (const gap of line.matchAll(GAP)) {
      if (gap.index > 0) take(gap.index)
      at = gap.index + gap[0].length
    }
  }
  take(line.length)
  if (isEdged) cells.shift()
  if ((isEdged || !isBarred) && !cells.at(-1)?.text) cells.pop()
  return { cells, isBarred }
}

/** A cell without the quotes, backticks or stars around it. */
function bareCell({ start, text }: Cell): Cell {
  const mark = /^(?:\*\*|["'`])+/.exec(text.slice(0, 8))?.[0]
  return mark && text.length > 2 * mark.length && text.endsWith(mark) ? { start: start + mark.length, text: text.slice(mark.length, -mark.length) } : { start, text }
}

function tables(text: string, out: Span[]) {
  if (!TABLE.test(text)) return
  let head: Head | undefined
  // The column hidden in the row above, and its name: a box wraps a long value over rows with nothing before it.
  let hidden = -1
  let hiddenName = ''
  const take = (name: string, start: number, length: number) =>
    out.push({ start, end: start + length, text: masked('value'), hit: { kind: 'secret variable', name: name.replace(/ /g, '_') }, rank: 3 })
  const hide = (name: string, cell: Cell, isSure: boolean): boolean => {
    const { start, text: value } = bareCell(cell)
    let isHidden = false
    for (const word of value.matchAll(/\S+/g)) {
      // Cut off to fit, as Vercel prints one: what is left of it is most of a password.
      const v = word[0].replace(/(?:…|\.{3})$/, '')
      if (!isSecretValue(v) || isExcusedByName(name, v) || (v.length <= 4096 && (KNOWN_MIX.test(v) || NO_CELL_SECRET.test(v)))) continue
      const isWhole = word[0].length === value.length
      const isLikely = isWhole && isSure && v.length >= 6 && /\d/.test(v) && /[A-Za-z]/.test(v)
      if (!isLikely && !(isWhole && CRYPT.test(v)) && !isMadeWord(v)) continue
      take(name, start + word.index, v.length)
      isHidden = true
    }
    return isHidden
  }
  const isRuleBelow = (at: number) => {
    const line = text.slice(at, at + 400).split('\n', 1)[0]!
    return line.trim() !== '' && RULE_LINE.test(line.replace(NUMBERED, ''))
  }
  let next = 0
  for (let from = 0; from < text.length; from = next) {
    const nl = text.indexOf('\n', from)
    const to = nl < 0 ? text.length : nl
    next = to + 1
    // Under a header with no line number, `1` and a tab are the first cell.
    const number = head && !head.isNumbered ? null : NUMBERED.exec(text.slice(from, Math.min(to, from + 40)))
    const lineStart = from + (number ? number[0].length : 0)
    const short = to - lineStart <= 4096 ? text.slice(lineStart, to) : undefined
    if (short !== undefined && RULE_LINE.test(short)) {
      if (!short.trim()) head = undefined
      else if (head) head.isRuled = true
      hidden = -1
      continue
    }
    const { cells, isBarred } = cellsOf(text, lineStart, to)
    const own = cells.map(bareCell)
    // One cell is a table's caption or no table, but for a row of this one that is empty elsewhere.
    if (cells.length < 2 || (cells.length !== head?.cells.length && own.filter(c => c.text).length < 2)) {
      head = undefined
      continue
    }
    const isTitled = own.every(c => !c.text || (TITLE.test(c.text) && !c.text.split(' ').some(isMadeWord)))
    // Whether it has a column of secrets is asked once, and not again for every row below a wide one.
    const asHead = (): Head => ({
      cells: own, lineStart, isBarred, isTitled, isNumbered: number !== null, isRuled: false,
      hasSecrets: isTitled && own.some(c => VALUE_TITLE.test(c.text) || isSecretTitle(c.text)),
    })
    if (!head || head.isBarred !== isBarred) {
      head = asHead()
      hidden = -1
      if (isTitled) continue
    }
    const above = head
    // Asked from left to right, so that a wide table's titles are walked once a row.
    let t = 0
    const titleOf = (c: number) => {
      if (!above.isTitled) return ''
      if (isBarred || cells.length === above.cells.length) return above.cells[c]?.text ?? ''
      // A cell left empty between blanks is no cell: the title is the one that stands above.
      const column = cells[c]!.start - lineStart
      while (t + 1 < above.cells.length && above.cells[t + 1]!.start - above.lineStart <= column) t++
      return above.cells[t]!.text
    }
    const rest = cells[hidden]
    if (isBarred && hidden > 0 && rest?.text && !/\s/.test(rest.text) && cells.findIndex(c => c.text) === hidden) {
      take(hiddenName, rest.start, rest.text.length)
      continue
    }
    hidden = -1
    let name = ''
    for (let c = 0; c < cells.length; c++) {
      const cell = cells[c]!
      if (!cell.text) continue
      const title = titleOf(c)
      const before = own[c - 1]?.text
      let isHidden = false
      const isValue = VALUE_TITLE.test(title)
      const isPassword = PASSWORD_TITLE.test(title)
      if (name && isValue) isHidden = hide(name, cell, true)
      else if (isSecretTitle(title)) isHidden = hide(title, cell, c > 0 && isPassword)
      else if (before && before === name && !name.includes('-') && !DIGEST_TITLE.test(title)) {
        // Two blanks part a branch and its commit too, a secret and its digest, a job and its id.
        if (isBarred || !/^(?:0x)?[0-9a-f-]+(?:\s|$)/i.test(cell.text)) isHidden = hide(name, cell, false)
      }
      if (isHidden) {
        hidden = c
        hiddenName = isSecretTitle(title) ? title : name
      }
      // A name is said aloud in the line about what was hidden, so a value is never taken for one.
      const word = own[c]!.text
      if (!isHidden && !isValue && !isPassword && CELL_NAME.test(word) && !CODE_FILE.test(word) && isSecretName(word)) name = word
    }
    // Words with wide gaps can stand right above a table that has no border. A row is its header all the same when
    // it says so, or when a line is drawn below it; but not a row that held a secret. A table can close with a line,
    // or draw one below every row: a header that has its line and a column of secrets is kept.
    if (hidden >= 0 || !isTitled || isBarred) continue
    const hasValues = own.some(c => VALUE_TITLE.test(c.text))
    const saysSo = hasValues && (!above.hasSecrets || own.some(c => NAME_TITLE.test(c.text)))
    if (saysSo || (!(above.isRuled && above.hasSecrets) && isRuleBelow(next))) head = asHead()
  }
}

// What a name, an address, a command or an END line gives away: everything but a credential's own shape.
function givenAway(text: string): Span[] {
  const all: Span[] = []
  keyTails(text, all)
  urlPasswords(text, all)
  authHeaders(text, all)
  cookies(text, all)
  dockerLogins(text, all)
  jwkParts(text, all)
  pairs(text, all)
  filesOfOne(text, all)
  defaults(text, all)
  namedElsewhere(text, all)
  fixedForms(text, all)
  pgpassLines(text, all)
  tables(text, all)
  flags(text, all)
  commandPasswords(text, all)
  optionPasswords(text, all)
  return all
}

/**
 * What a name gives away once the text's unseen parts are gone, named by its
 * place in the text as it is: `API_KEY=`, a color code and the value, or a
 * name with a color inside it. The shared search does this for a credential's
 * own shape; a value under a name has no shape, so the text is read a second
 * time without what isn't drawn.
 */
function givenAwayUnderColor(text: string): Span[] {
  const kept: string[] = []
  // From `at` on in the text without them, `gone` characters are missing before.
  const gaps: { at: number; gone: number }[] = []
  let next = 0
  let gone = 0
  for (const gap of text.matchAll(UNSEEN)) {
    kept.push(text.slice(next, gap.index))
    next = gap.index + gap[0].length
    gone += gap[0].length
    gaps.push({ at: next - gone, gone })
  }
  if (!gaps.length) return []
  const placed = (at: number) => {
    let low = 0
    let high = gaps.length
    while (low < high) {
      const mid = (low + high) >> 1
      if (gaps[mid]!.at <= at) low = mid + 1
      else high = mid
    }
    return at + (low ? gaps[low - 1]!.gone : 0)
  }
  return givenAway(kept.join('') + text.slice(next)).map(s => ({ ...s, start: placed(s.start), end: placed(s.end - 1) + 1 }))
}

/**
 * The spans without what starts inside a note of the redactor's own: a note is no value, whatever stands before
 * it. What goes on past the note starts after it. A credential's own shape is never dropped.
 */
function besideNotes(text: string, spans: Span[]): Span[] {
  const notes = notesIn(text)
  if (!notes.length) return spans
  const kept: Span[] = []
  let n = 0
  for (const span of spans) {
    while (n < notes.length && notes[n]!.to <= span.start) n++
    const note = notes[n]
    if (!note || span.start < note.from || span.rank === 0) kept.push(span)
    else if (span.end > note.to) kept.push({ ...span, start: note.to })
  }
  return kept
}

// ── what the command tells ──

/** What a command says about its output, where it prints a secret (printers.ts). */
export type Told = {
  /** Nothing else it runs prints, but for lines that stand in the command. */
  isAlone: boolean
  /** Those lines: `not set` of `|| echo "not set"`. */
  known: string[]
  /** What it prints before a secret on the same line, and whether the line starts with it: `key: ` of `echo "key: $API_KEY"`. */
  leads: { text: string; isStart: boolean }[]
}

// What a program, the shell or Claude Code says instead of a secret or after it, in a line of several words.
const NOTICE = /^\W*(?:error|warn(?:ing)?|fatal|usage|exit code|shell cwd was|this command modified)\b|\b(?:not found|no such|no output|denied|could not|couldn't|cannot|unable to|is not|isn't|not set|failed|timed out|in (?:the )?background)\b/i

/** What a command prints that is secret by the command alone. After an error, or beside others' output, only a word that stands alone on its line. */
function byCommand(text: string, told: Told, isError: boolean, out: Span[]) {
  const known = new Set(told.known)
  const hide = (from: number, to: number) => {
    const raw = text.slice(from, to)
    const start = to - raw.trimStart().length
    const end = from + raw.trimEnd().length
    if (end > start && isSecretValue(text.slice(start, end))) out.push({ start, end, text: masked('value'), hit: { kind: 'secret a command printed' }, rank: 5 })
  }
  // The lines under way that belong together: a key or a JSON file is one secret.
  let block = -1
  const close = (at: number) => {
    if (block >= 0) hide(block, at)
    block = -1
  }
  for (let at = 0; at <= text.length; ) {
    const newline = text.indexOf('\n', at)
    const end = newline < 0 ? text.length : newline
    const line = text.slice(at, end)
    const bare = line.trim()
    const isWord = bare !== '' && !/\s/.test(bare)
    let from = -1
    for (const { text: lead, isStart } of told.leads) {
      // In the middle of a line it could be anybody's: ` is ` of `echo "$NAME is $API_KEY"`.
      const found = isStart ? (line.startsWith(lead) ? 0 : -1) : told.isAlone ? line.indexOf(lead) : -1
      if (found >= 0) from = Math.max(from, found + lead.length)
    }
    if (known.has(bare) || (!isWord && NOTICE.test(bare))) close(at)
    else if (from >= 0) {
      close(at)
      // `echo "key: $(printenv API_KEY || echo "not set")"`
      if (!known.has(line.slice(from).trim())) hide(at + from, end)
    } else if (told.isAlone && (isWord || !isError)) {
      if (block < 0) block = at
    } else if (bare) {
      close(at)
      if (isWord && isMadeWord(bare) && !KNOWN_MIX.test(bare)) hide(at, end)
    }
    at = end + 1
  }
  close(text.length)
}

/**
 * Every span to replace, earliest first, none overlapping. Where two overlap,
 * both are hidden, to the end of the longer, under the label of the surer: a
 * token glued to more of a value hides the rest of the value too.
 */
export function findSpans(text: string, told?: Told, isError = false): Span[] {
  if (!text) return []
  const all = [...givenAway(text), ...givenAwayUnderColor(text)]
  if (told) byCommand(text, told, isError, all)
  shapes(text, all)
  let spans = all.filter(s => s.end > s.start)
  spans.sort((a, b) => a.start - b.start || a.rank - b.rank || b.end - a.end)
  if (text.includes(MARK)) spans = besideNotes(text, spans)
  const kept: Span[] = []
  for (const s of spans) {
    const last = kept.at(-1)
    if (last && s.start < last.end) {
      if (s.end > last.end) last.end = s.end
      if (s.rank < last.rank) Object.assign(last, { text: s.text, hit: s.hit, rank: s.rank })
      continue
    }
    kept.push({ ...s })
  }
  return kept
}

/** The text with every secret replaced, and what was found. The same string when nothing was. */
export function redactText(text: string, told?: Told, isError = false): { text: string; hits: Hit[] } {
  const spans = findSpans(text, told, isError)
  if (!spans.length) return { text, hits: [] }
  let out = ''
  let at = 0
  for (const s of spans) {
    out += text.slice(at, s.start) + s.text
    at = s.end
  }
  return { text: out + text.slice(at), hits: spans.map(s => s.hit) }
}

// ── rows ──

type Block = { type: string; [field: string]: unknown }

// Text blocks next to each other are read as one text, so a secret split
// between two of them is still found; each block keeps its own part.
function redactRun(texts: readonly string[], told?: Told, isError = false): { texts: string[]; hits: Hit[] } | undefined {
  const joined = texts.join('')
  const spans = findSpans(joined, told, isError)
  if (!spans.length) return undefined
  const out: string[] = []
  let offset = 0
  for (const t of texts) {
    const from = offset
    const to = offset + t.length
    let piece = ''
    let at = from
    for (const s of spans) {
      if (s.end <= from || s.start >= to) continue
      if (s.start >= from) {
        piece += joined.slice(at, s.start) + s.text
      } else piece += joined.slice(at, from)
      at = Math.min(s.end, to)
    }
    piece += joined.slice(at, to)
    out.push(piece)
    offset = to
  }
  return { texts: out, hits: spans.map(s => s.hit) }
}

/** What the command of a call said, by the call's id. */
type ToldBy = (id: unknown) => Told | undefined

function redactBlocks(blocks: readonly Block[], toldBy?: ToldBy, told?: Told, isError = false): { blocks: Block[]; hits: Hit[] } | undefined {
  const result = [...blocks]
  const hits: Hit[] = []
  let changed = false
  let k = 0
  while (k < blocks.length) {
    const b = blocks[k]!
    if (b.type === 'text' && typeof b.text === 'string') {
      let end = k
      while (end < blocks.length && blocks[end]!.type === 'text' && typeof blocks[end]!.text === 'string') end++
      const run = redactRun(blocks.slice(k, end).map(x => x.text as string), told, isError)
      if (run) {
        run.texts.forEach((text, j) => (result[k + j] = { ...blocks[k + j]!, text }))
        hits.push(...run.hits)
        changed = true
      }
      k = end
      continue
    }
    // A document whose source is plain text: a hook may drop a document and not change it, so one
    // that holds a secret goes on as a text block with the secret hidden.
    const source = b.type === 'document' ? (b.source as { type?: unknown; data?: unknown } | null | undefined) : undefined
    if (source && source.type === 'text' && typeof source.data === 'string') {
      const r = redactText(source.data)
      if (r.hits.length) {
        result[k] = { type: 'text', text: r.text }
        hits.push(...r.hits)
        changed = true
      }
    }
    // What an MCP server hands over as a resource: its text is read where it stands.
    const resource = b.type === 'resource' ? (b.resource as { text?: unknown } | null | undefined) : undefined
    if (resource && typeof resource.text === 'string') {
      const r = redactText(resource.text)
      if (r.hits.length) {
        result[k] = { ...b, resource: { ...resource, text: r.text } }
        hits.push(...r.hits)
        changed = true
      }
    }
    // A tool result's blocks, and a search result's or a document's inside it, are read at any depth.
    if (b.type === 'tool_result' || b.type === 'search_result' || (b.type === 'document' && source?.type === 'content')) {
      const content = b.type === 'document' ? (source as { content?: unknown }).content : b.content
      if (b.type === 'document') {
        const inner = Array.isArray(content) ? redactBlocks(content as Block[]) : typeof content === 'string' ? redactText(content) : undefined
        if (inner?.hits.length) {
          result[k] = { type: 'text', text: 'blocks' in inner ? inner.blocks.map(x => (typeof x.text === 'string' ? x.text : '')).join('\n') : inner.text }
          hits.push(...inner.hits)
          changed = true
        }
      } else if (typeof content === 'string') {
        const r = redactText(content, toldBy?.(b.tool_use_id), b.is_error === true)
        if (r.hits.length) {
          result[k] = { ...b, content: r.text }
          hits.push(...r.hits)
          changed = true
        }
      } else if (Array.isArray(content)) {
        const inner = redactBlocks(content as Block[], undefined, toldBy?.(b.tool_use_id), b.is_error === true)
        if (inner) {
          result[k] = { ...b, content: inner.blocks }
          hits.push(...inner.hits)
          changed = true
        }
      }
    }
    k++
  }
  return changed ? { blocks: result, hits } : undefined
}

/** A row with its secrets replaced, or the very same row when it has none. */
export function redactMessage<M extends { content: unknown }>(message: M, toldBy?: ToldBy): { message: M; hits: Hit[] } {
  // The Messages API lets content be one string as well as a list of blocks.
  if (typeof message.content === 'string') {
    const r = redactText(message.content)
    return r.hits.length ? { message: { ...message, content: r.text }, hits: r.hits } : { message, hits: [] }
  }
  if (!Array.isArray(message.content)) return { message, hits: [] }
  const r = redactBlocks(message.content as Block[], toldBy)
  return r ? { message: { ...message, content: r.blocks }, hits: r.hits } : { message, hits: [] }
}

export const HIDDEN = "[The cockpit couldn't check this output for credentials, so it hid all of it. Ask the person to look at it, or run the step again.]"

const PASSES_UNREAD = new Set(['image', 'tool_use', 'thinking', 'redacted_thinking'])

/** The row with every text in it hidden: what a failure of the redactor answers. Never throws. */
export function hiddenMessage<M extends { content: unknown }>(message: M): M {
  try {
    if (typeof message.content === 'string') return { ...message, content: HIDDEN }
    if (!Array.isArray(message.content)) return { ...message, content: [{ type: 'text', text: HIDDEN }] }
    // A picture passes, and what the record depends on stays in its place; anything else can hold text.
    const content = (message.content as Block[]).map(b =>
      b.type === 'tool_result' ? { ...b, content: HIDDEN } : PASSES_UNREAD.has(b.type) ? b : { type: 'text', text: HIDDEN },
    )
    return { ...message, content }
  } catch {
    return { ...message, content: [{ type: 'text', text: HIDDEN }] }
  }
}

// ── which rows ──
// Tool output reaches the model by more doors than tool results: a tool's
// handed-over rows, a file the engine attaches, a hook's added context, a
// command's output, a background task's or another session's message. The
// person's own words, the model's, the plugins' own notes, notices the model
// never reads and compaction summaries are left as they are.

type Row = { door: string; origin?: { kind?: string; tool?: unknown }; agentId?: string }

const SCREENED = new Set(['tool-result', 'tool-message', 'attachment', 'hook-context', 'command'])
const PEOPLE = new Set(['composer', 'bridge', 'sdk'])

export function isScreened(row: Row): boolean {
  if (SCREENED.has(row.door)) return true
  if (row.door === 'delivery' || row.door === 'prompt') return !PEOPLE.has(String(row.origin?.kind ?? 'composer'))
  return false
}

/** Where a row came from, in a few words: "in Bash output", "in a file shown to Claude". */
export function whereOf(row: Row): string {
  const tool = typeof row.origin?.tool === 'string' ? row.origin.tool.replace(/[^A-Za-z0-9_:.-]/g, '').slice(0, 40) : ''
  const whose = row.agentId !== undefined ? "a subagent's " : ''
  switch (row.door) {
    case 'tool-result':
      return tool && tool !== 'unknown' ? `in ${whose}${tool} output` : `in ${whose}tool output`
    case 'tool-message':
      return `in what ${tool || 'a tool'} handed over`
    case 'attachment':
      return 'in a file shown to Claude'
    case 'hook-context':
      return "in a hook's output"
    case 'command':
      return "in a command's output"
    default:
      return 'in a message delivered to Claude'
  }
}

/** What a failed redaction lets through: a screened row with all its text hidden, any other as it came. */
export function failedRow<E extends Row & { message: { content: unknown } }>(e: E): E {
  return isScreened(e) ? { ...e, message: hiddenMessage(e.message) } : e
}

// ── saying it happened ──

const plural = (kind: string, n: number) => {
  if (n === 1) return `1 ${kind}`
  if (kind === 'password in a URL') return `${n} passwords in URLs`
  if (kind === 'password in a command') return `${n} passwords in commands`
  if (kind === 'password in a netrc file') return `${n} passwords in netrc files`
  if (kind === 'password in a pgpass file') return `${n} passwords in pgpass files`
  if (kind === 'password in SQL') return `${n} passwords in SQL`
  if (kind === 'secret a command printed') return `${n} secrets a command printed`
  return `${n} ${kind}s`
}

/** What was hidden, in words, never the value: "2 GitHub tokens, the value of DB_PASSWORD". */
export function hitsInWords(hits: readonly Hit[]): string {
  const counts = new Map<string, number>()
  const names = new Map<string, string[]>()
  for (const h of hits) {
    if (h.name) {
      const list = names.get(h.kind) ?? []
      if (!list.includes(h.name)) list.push(h.name)
      names.set(h.kind, list)
    } else counts.set(h.kind, (counts.get(h.kind) ?? 0) + 1)
  }
  const parts = [...counts].map(([kind, n]) => plural(kind, n))
  for (const [kind, list] of names) {
    const shownNames = list.slice(0, 3).map(n => n.replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 40))
    parts.push(
      list.length > 3 ? `the values of ${list.length} ${kind}s`
      : list.length === 1 ? `the value of ${shownNames[0]}`
      : `the values of ${shownNames.slice(0, -1).join(', ')} and ${shownNames.at(-1)}`,
    )
  }
  return parts.join(', ')
}
