// The gate's first look: does the text mention anything it cares about? It reads
// the text loosely, on purpose: quotes and backslashes dropped, escapes decoded,
// continued lines joined, and the text of variables the command sets put where
// they are used. A watched program with its act within reach (`firebase …
// deploy`, `git … push`), an act behind any program (`$X deploy`, `make
// release`), or a program that acts alone (`vercel`) is a mention.
//
// No mention: the call passes at once, the short path for ordinary commands.
// Every mention must then be accounted for by what the reader found (rules.ts);
// one that can't be is asked about. So whatever the reader misreads asks.
//
// No `$` here.

/** A mention's key: `firebase deploy`, `git push`, `* deploy` for an act behind any program, `vercel ` alone. */
export type Mention = string

/** What the gate watches: each program with a test for its act words, and the programs that act alone. */
export type Watched = { acts: ReadonlyMap<string, (word: string) => boolean>; alone: ReadonlySet<string> }

const SEPARATOR = /^(?:;|&&|\|\||\||&|\n|\(|\)|\{|\})$/

// Acts that ask behind any program, as a word or a part of one: `deploy`,
// `deploy:prod`, `db:push`, `release-it`, `scripts/publish.py`. The task rules
// read a task's name with the same words (rules.ts, readTask).
export const TASK_ACTS = new Set(['deploy', 'deploys', 'deployment', 'deployments', 'release', 'publish', 'migrate', 'migration', 'migrations', 'rollout', 'promote', 'ship', 'push', 'upload'])
// With a database in the name, these change it too: `db:reset`, `schema:apply`.
export const TASK_DB = new Set(['db', 'database', 'schema'])
export const TASK_DB_ACTS = new Set(['upgrade', 'reset', 'drop', 'seed', 'apply', 'sync'])
// A word that also says it only checks, tests or builds is no act: `test_deploy.py`, `build:release`.
export const TASK_LOCAL = new Set(['check', 'checks', 'lint', 'test', 'tests', 'spec', 'specs', 'dry', 'dryrun', 'plan', 'diff', 'status', 'list', 'ls', 'generate', 'gen', 'build', 'create', 'new', 'make', 'docs', 'doc', 'help', 'info', 'show', 'history', 'current', 'verify', 'validate', 'format', 'fmt', 'typecheck', 'notes', 'changelog', 'log', 'logs', 'watch', 'pack', 'package'])
// A file of these kinds is a document or data, never a task: `deploy.md`, `release.yml`.
const DOCUMENTS = new Set(['md', 'txt', 'yml', 'yaml', 'json', 'toml', 'lock', 'png', 'svg', 'html', 'csv', 'log', 'pdf', 'rst', 'adoc'])

/** The parts of a task's or a file's name: `deploy:prod`, `db_migrate`, `release-web.sh`. */
export const nameParts = (name: string) =>
  name
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)

/** The act a name says it does, if any: none when it says it only checks or builds. */
export function actOfName(name: string): string | undefined {
  const parts = nameParts(name)
  if (parts.some(p => TASK_LOCAL.has(p))) return undefined
  const act = parts.find(p => TASK_ACTS.has(p))
  if (act) return act
  return parts.some(p => TASK_DB.has(p)) ? parts.find(p => TASK_DB_ACTS.has(p)) : undefined
}

const REACH = 12

// Package runners name a package, whose bin is the program: `firebase-tools@14` is firebase.
const BINS: Record<string, string> = { 'firebase-tools': 'firebase', 'netlify-cli': 'netlify', flyctl: 'fly', vc: 'vercel', mvnw: 'mvn', gradlew: 'gradle', '@vscode/vsce': 'vsce', '@railway/cli': 'railway', '@changesets/cli': 'changeset' }

/** A word as a program: its file's base name, lower case, a package's version dropped. */
export function asProgram(word: string): string {
  // `$firebase` in loose text, and `!firebase` where a git alias starts a shell line.
  const w = word.toLowerCase().replace(/^[$!]+/, '')
  const scoped = /^@[^/]+\/[^/@]+/.exec(w)?.[0]
  if (scoped && BINS[scoped]) return BINS[scoped]
  const tail = w.slice(Math.max(w.lastIndexOf('/'), w.lastIndexOf('\\')) + 1)
  const name = tail.replace(/@[^@]*$/, '').replace(/\.(exe|cmd|bat)$/, '')
  if (/^python\d*(\.\d+)?$/.test(name)) return 'python'
  return BINS[name] ?? name
}

/** The act word of a word, if it says it acts: none when it names a folder, a document, or only checks or builds. */
export function actsOf(word: string): string | undefined {
  if (word.endsWith('/')) return undefined
  const tail = word.slice(word.lastIndexOf('/') + 1)
  const extension = /\.([A-Za-z0-9]+)$/.exec(tail)?.[1]?.toLowerCase()
  if (extension && DOCUMENTS.has(extension)) return undefined
  // The name before its first dot: `deploy.sh` and `release.config.js` are
  // named for an act, `out.push` and `self.deploy` are a method of something.
  const stem = tail.replace(/^\.+/, '')
  return actOfName(stem.includes('.') ? stem.slice(0, stem.indexOf('.')) : stem)
}

// $'…' and printf's escapes, as a shell or printf would turn them into text.
const decode = (text: string) =>
  text
    .replace(/\\x([0-9A-Fa-f]{1,2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\\u([0-9A-Fa-f]{4})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\\0?([0-7]{1,3})/g, (_, o: string) => String.fromCharCode(parseInt(o, 8)))
    .replace(/\\[nrt]/g, ' ')
    .replace(/%[sdqb]/g, ' ')

// Variables the text sets, with the text they hold: `CMD="firebase deploy"`.
const ASSIGNED = /(?:^|[\s;&|(`])(?:export\s+|local\s+|readonly\s+|declare\s+(?:-\w+\s+)*|alias\s+)?([A-Za-z_][A-Za-z0-9_]*)=(?:"((?:[^"\\]|\\.)*)"|'([^']*)'|((?:[^\s;&|)'"\\]|\\.)*))/g

/** Each variable the text sets, and its value. */
export function assignments(text: string): Map<string, string> {
  const out = new Map<string, string>()
  for (const m of text.matchAll(ASSIGNED)) out.set(m[1]!, m[2] ?? m[3] ?? m[4] ?? '')
  return out
}

/**
 * The words of a text as the gate scans it: continued lines joined, known
 * variables put in place, escapes decoded, quotes and backslashes dropped.
 * Separators stay as words of their own, so a reach never crosses a command.
 */
export function scanWords(text: string): string[] {
  // A backslash at a line's end joins the next line with nothing between: `firebase\⏎deploy` is one word.
  let t = text.replace(/\\\r?\n/g, '')
  const vars = assignments(t)
  if (vars.size) {
    // A long value used a thousand times would grow the text without end: past
    // this much more, the rest stay as they are written.
    let room = Math.max(64 * 1024, text.length)
    // Twice, for a variable set from another.
    for (let round = 0; round < 2; round++) {
      t = t.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?:[:#%/^,@-][^}]*)?\}|\$([A-Za-z_][A-Za-z0-9_]*)/g, (whole, a: string | undefined, b: string | undefined) => {
        const value = vars.get((a ?? b)!)
        if (value === undefined || value.length > room) return whole
        room -= value.length
        return value
      })
    }
  }
  t = decode(t)
    .replace(/\$(?=['"])/g, '')
    .replace(/["'`\\]/g, '')
  return t.split(/(\|\||&&|;|\||&|\n|\(|\)|\{|\})|[\s<>[\],=]+/).filter((w): w is string => Boolean(w))
}

/** The mentions in a list of words, one per program that names its act, and one per act word. */
export function mentionsIn(words: readonly string[], watched: Watched): Mention[] {
  const out: Mention[] = []
  for (let i = 0; i < words.length; i++) {
    const word = words[i]!
    if (SEPARATOR.test(word)) continue
    const program = asProgram(word)
    if (watched.alone.has(program)) out.push(`${program} `)
    const isAct = watched.acts.get(program)
    if (isAct) {
      for (let j = i + 1; j < Math.min(words.length, i + 1 + REACH); j++) {
        const next = words[j]!
        // A `#` starts a comment, which is read by itself: `sh -c 'npm test' # npm publish`.
        if (SEPARATOR.test(next) || next.startsWith('#')) break
        // `sed 's/.*/firebase deploy/e'`: the act may end where a script's own mark begins.
        const act = isAct(next) ? next : next.includes('/') && isAct(next.slice(0, next.indexOf('/'))) ? next.slice(0, next.indexOf('/')) : undefined
        if (act !== undefined) {
          out.push(`${program} ${act.toLowerCase()}`)
          break
        }
      }
    }
    const act = actsOf(word)
    if (act) out.push(`* ${act}`)
  }
  return out
}

/** The mentions in a text. */
export const mentionsOf = (text: string, watched: Watched): Mention[] => mentionsIn(scanWords(text), watched)

/** How often each mention stands: a text's, less what was accounted for. */
export function count(mentions: readonly Mention[]): Map<Mention, number> {
  const out = new Map<Mention, number>()
  for (const m of mentions) out.set(m, (out.get(m) ?? 0) + 1)
  return out
}

/** The mentions a text holds that its accounts don't cover, each once. */
export function unaccounted(need: ReadonlyMap<Mention, number>, have: ReadonlyMap<Mention, number>): Mention[] {
  return [...need].filter(([m, n]) => (have.get(m) ?? 0) < n).map(([m]) => m)
}

/** A mention as words: `firebase deploy`, `deploy`. */
export const spoken = (m: Mention) => (m.startsWith('* ') ? m.slice(2) : m.trim())
