// What a task named for a deploy really runs, read from where it is written:
// a package.json script (with its pre and post scripts), a Makefile or
// justfile recipe, a mise or deno task, a shell script run by its path.
//
// The body speaks for the name. What it does is asked about as itself
// ("Runs npm run deploy, which deploys to Firebase project kiosk-prod"). A name
// that says "deploy" over a body that plainly runs only tools that stay on
// this machine is excused: that is the wolf the name alone cries. A body that
// can't be read whole, or that runs anything the reader can't follow (another
// script, an interpreter, a task runner, an expansion), leaves the name's own
// ask standing.
//
// Small limits: 64 KB a file, read as a range (a pipe or a device refuses),
// five levels of tasks inside tasks and forty files a check. A limit asks: a
// task past it is one the cockpit stopped following, never one it let through.
import type { EngineInterface } from 'claude-code'

import { parseJson } from '../shared/engine'
import { isMiseFile, readCalls, sqliteDots } from './calls'
import { defaultGoal, makeTarget } from './make'
import { isJudgedProgram, judgeShell } from './rules'
import type { Finding } from './rules'

const MOST = 64 * 1024
const DEPTH = 5

/**
 * What one reading of a task found on its way: made for each task and handed
 * down, never kept in the module, where two checks at once would share it.
 * `isLarge`: a file that was there is larger than the limit. A task kept in it
 * is not read, which is another thing than a task that isn't there, and the
 * search stops at it: the runner would use that file, not the next.
 */
type Note = { isLarge: boolean }

/** A file's text, or undefined when it is missing or larger than the limit (then the note says so). */
async function readSmall($: EngineInterface, path: string, note: Note): Promise<string | undefined> {
  const text = await $.fs.read(path, { length: MOST + 1 }).then(
    t => (typeof t === 'string' ? t : undefined),
    () => undefined,
  )
  if (text !== undefined && new TextEncoder().encode(text).length > MOST) {
    note.isLarge = true
    return undefined
  }
  return text
}

/** The nearest file of one of these names, from the folder up, at most a dozen levels. */
async function nearest($: EngineInterface, dir: string, names: readonly string[], note: Note, isUpward = true): Promise<{ dir: string; text: string } | undefined> {
  let at = dir
  for (let level = 0; level < 12 && at; level++) {
    for (const name of names) {
      const text = await readSmall($, `${at === '/' ? '' : at}/${name}`, note)
      if (note.isLarge) return undefined
      if (text !== undefined) return { dir: at, text }
    }
    if (!isUpward || at === '/') break
    at = at.slice(0, at.lastIndexOf('/')) || '/'
  }
  return undefined
}

const joinDir = (dir: string, to: string) => {
  if (to.startsWith('/')) return to
  const parts = dir.split('/').filter(Boolean)
  for (const part of to.split('/')) {
    if (part === '..') parts.pop()
    else if (part && part !== '.') parts.push(part)
  }
  return `/${parts.join('/')}`
}

// ── where each runner keeps its tasks ──

type Scripts = Record<string, unknown>

function packageScript(text: string, name: string, hooks?: readonly string[], args: readonly string[] = []): string | undefined {
  const scripts = (parseJson(text) as { scripts?: Scripts } | undefined)?.scripts
  if (!scripts || typeof scripts !== 'object') return undefined
  // A verb of npm's own (`npm version`) runs the scripts of its lifecycle, where the package has any.
  if (hooks) {
    const found = hooks.map(hook => scripts[hook]).filter((s): s is string => typeof s === 'string')
    return found.length ? found.join('\n') : undefined
  }
  const main = scripts[name]
  if (typeof main !== 'string') return undefined
  // npm runs `predeploy` and `postdeploy` around `deploy`; the words after the name go to `deploy` itself.
  return [scripts[`pre${name}`], withArgs(main, args), scripts[`post${name}`]].filter((s): s is string => typeof s === 'string').join('\n')
}

/**
 * A script with the words its runner hands it, behind its last command: with
 * `"fb": "firebase"`, `npm run fb -- deploy` runs `firebase deploy`. A word
 * the shell would fill in stays as written, so that the reader sees it can't
 * know it.
 */
export function withArgs(script: string, args: readonly string[]): string {
  if (!args.length) return script
  const quoted = args.map(a => (/^[\w@%+=:,./-]+$/.test(a) || /[$`]/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`))
  return `${script.replace(/\s+$/, '')} ${quoted.join(' ')}`
}

/** A make target's recipe as make.ts reads it; undefined where the file has no rule for it. */
export function makeRecipe(text: string, name: string): string | undefined {
  const target = makeTarget(text, name)
  return target?.isWhole ? target.text : undefined
}

// What a reader answers when a limit of its own kept it from reading a task whole.
export const CUT = '\u0000cut'

/** A just recipe's body, its dependencies' first; `{{…}}` stands as an expansion. `CUT` when there are more than it follows. */
export function justRecipe(text: string, name: string): string | undefined {
  const lines = text.split(/\r?\n/)
  const recipes = new Map<string, { needs: string[]; lines: string[] }>()
  for (let i = 0; i < lines.length; i++) {
    const m = /^@?([A-Za-z_][\w-]*)(?:\s[^:]*)?:(?!=)(.*)$/.exec(lines[i]!)
    if (!m) continue
    const body: string[] = []
    let k = i + 1
    for (; k < lines.length && (/^[ \t]/.test(lines[k]!) || !lines[k]!.trim()); k++) if (lines[k]!.trim()) body.push(lines[k]!.trim().replace(/^[@-]+/, ''))
    if (!recipes.has(m[1]!)) recipes.set(m[1]!, { needs: m[2]!.split(/\s+/).filter(w => /^[A-Za-z_][\w-]*$/.test(w)), lines: body })
    i = k - 1
  }
  let isCut = false
  // `just` alone runs the file's first recipe.
  const own = name === '' ? [...recipes.values()][0] : recipes.get(name)
  // A shebang recipe is another language: not read.
  if (!own || own.lines[0]?.startsWith('#!')) return undefined
  // Its dependencies run first, and theirs before them.
  const before: string[] = []
  const seen = new Set<unknown>([own])
  const visit = (names: readonly string[]) => {
    for (const n of names) {
      const dep = recipes.get(n)
      // More recipes than are followed: not read whole, which the caller is told by no answer.
      if (dep && !seen.has(dep) && seen.size >= 400) isCut = true
      if (!dep || seen.has(dep) || isCut) continue
      seen.add(dep)
      visit(dep.needs)
      before.push(...dep.lines)
    }
  }
  visit(own.needs)
  if (isCut) return CUT
  return [...before, ...own.lines].join('\n').replace(/\{\{[^}]*\}\}/g, '$JUST_VALUE')
}

/** A TOML string or array of strings at the start of `text`: `"…"`, `'…'`, `"""…"""`, `'''…'''`, `[…]`. */
function tomlStrings(text: string): string[] | undefined {
  const t = text.trimStart()
  for (const q of ['"""', "'''"]) {
    if (t.startsWith(q)) {
      const end = t.indexOf(q, 3)
      return end < 0 ? undefined : [t.slice(3, end).replace(/^\r?\n/, '')]
    }
  }
  if (t[0] === '"') {
    const m = /^"((?:[^"\\\n]|\\.)*)"/.exec(t)
    return m ? [m[1]!.replace(/\\(["\\])/g, '$1').replace(/\\n/g, '\n').replace(/\\t/g, '\t')] : undefined
  }
  if (t[0] === "'") {
    const m = /^'([^'\n]*)'/.exec(t)
    return m ? [m[1]!] : undefined
  }
  if (t[0] === '[') {
    const out: string[] = []
    let rest = t.slice(1)
    for (let guard = 0; guard < 64; guard++) {
      rest = rest.replace(/^[\s,]+/, '')
      if (rest.startsWith(']')) return out
      const one = tomlStrings(rest)
      if (!one) return undefined
      out.push(...one)
      const m = /^("""[\s\S]*?"""|'''[\s\S]*?'''|"(?:[^"\\\n]|\\.)*"|'[^'\n]*')/.exec(rest)
      if (!m) return undefined
      rest = rest.slice(m[0].length)
    }
  }
  return undefined
}

/** A mise task's `run`, from `[tasks.name]`, `[tasks."name"]`, or `name = "…"` under `[tasks]`. */
export function miseTask(text: string, name: string): string | undefined {
  const quoted = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const header = new RegExp(`^\\[tasks\\.(?:"${quoted}"|'${quoted}'|${quoted})\\][ \\t]*$`, 'm')
  const h = header.exec(text)
  if (h) {
    const section = text.slice(h.index + h[0].length)
    const end = section.search(/^\[/m)
    const own = end < 0 ? section : section.slice(0, end)
    const run = /^[ \t]*run[ \t]*=([\s\S]*)/m.exec(own)
    const lines = run ? tomlStrings(run[1]!) : undefined
    // The tasks it depends on run too, each a task of its own to be read.
    const needs = [...own.matchAll(/^[ \t]*(?:depends|depends_post|wait_for)[ \t]*=([\s\S]*)/gm)].flatMap(m => tomlStrings(m[1]!) ?? ['?'])
    const before = needs.map(n => (/^[\w.:-]+$/.test(n) ? `mise run ${n}` : 'mise run "$UNREAD_TASK"'))
    return lines || before.length ? [...before, ...(lines ?? [])].join('\n') : undefined
  }
  const tasks = /^\[tasks\][ \t]*$/m.exec(text)
  if (!tasks) return undefined
  const section = text.slice(tasks.index + tasks[0].length)
  const end = section.search(/^\[/m)
  const own = end < 0 ? section : section.slice(0, end)
  const line = new RegExp(`^[ \\t]*(?:"${quoted}"|'${quoted}'|${quoted})[ \\t]*=([\\s\\S]*)`, 'm').exec(own)
  if (!line) return undefined
  const value = line[1]!.trimStart()
  // `name = { run = "…" }`
  if (value.startsWith('{')) {
    const run = /^\{[^}]*?\brun[ \t]*=([\s\S]*)/.exec(value)
    const lines = run ? tomlStrings(run[1]!) : undefined
    return lines ? lines.join('\n') : undefined
  }
  const lines = tomlStrings(value)
  return lines ? lines.join('\n') : undefined
}

function denoTask(text: string, name: string): string | undefined {
  // deno.jsonc may hold comments: only whole-line ones are dropped.
  const tasks = (parseJson(text.replace(/^\s*\/\/.*$/gm, '')) as { tasks?: Record<string, unknown> } | undefined)?.tasks
  const task = tasks?.[name]
  if (typeof task === 'string') return task
  if (task && typeof task === 'object' && typeof (task as { command?: unknown }).command === 'string') return (task as { command: string }).command
  return undefined
}

/** A shell script's text; one in another language is not read. */
function shellScript(text: string, path: string): string | undefined {
  const first = text.split('\n', 1)[0] ?? ''
  if (first.startsWith('#!')) return /\b(sh|bash|zsh|dash|ksh)\b/.test(first) ? text : undefined
  return /\.(sh|bash|zsh)$/.test(path) ? text : undefined
}

// ── where a runner's own options send it ──
// Each runner has a short list of options the reader knows: those that change
// nothing about which task runs (`-s`, `-j4`, `--if-present`), and those that
// name another folder, file or package, which it follows. Any other option
// means the task isn't read: the root's harmless task of the same name must
// never excuse the one that really runs.

const CHANGES_NOTHING: Record<string, RegExp> = {
  npm: /^(?:-s|--silent|-q|--quiet|--if-present|--no-color|--color|--foreground-scripts|-d|-dd|--verbose|--loglevel)$/,
  pnpm: /^(?:-s|--silent|--if-present|--no-color|--color|--stream|--reporter|--loglevel)$/,
  yarn: /^(?:-s|--silent|--verbose|--no-progress)$/,
  bun: /^(?:--silent|--bun|-b|--if-present|--no-install|--smol|--env-file|--elide-lines)$/,
  make: /^(?:-e|--environment-overrides|-s|--silent|--quiet|-j\d*|--jobs|-k|--keep-going|-B|--always-make|-w|--print-directory|--no-print-directory|-i|--ignore-errors|-O\w*|--output-sync|-r|-R|--warn-undefined-variables|-d|--debug|--trace)$/,
  just: /^(?:-q|--quiet|-v+|--verbose|--unstable|--no-dotenv|--color|--yes|--highlight|--no-highlight|--timestamp)$/,
  mise: /^(?:-q|--quiet|-v+|--verbose|-y|--yes|--no-timings|--timings|--raw|-j|--jobs|-E|--env)$/,
  deno: /^(?:-q|--quiet)$/,
}
// Of those, the ones that take the next word as their value.
const TAKES_VALUE = new Set(['--loglevel', '--reporter', '--env-file', '--elide-lines', '--jobs', '-j', '--debug', '-E', '--env', '--color'])
// Options that name another folder, a package of the workspace, or the file itself.
const MOVES: Record<string, { dir?: string[]; workspace?: string[]; file?: string[] }> = {
  npm: { dir: ['--prefix', '-C'], workspace: ['-w', '--workspace'] },
  pnpm: { dir: ['-C', '--dir'], workspace: ['--filter', '-F'] },
  yarn: { dir: ['--cwd'] },
  bun: { dir: ['--cwd'], workspace: ['--filter', '-F'] },
  make: { dir: ['-C', '--directory'], file: ['-f', '--file', '--makefile'] },
  just: { dir: ['-d', '--working-directory'], file: ['-f', '--justfile'] },
  mise: { dir: ['-C', '--cd'] },
  deno: { dir: ['--cwd'], file: ['-c', '--config'] },
}

type Place = { dir?: string; workspace?: string; file?: string }

/** Where the runner's options send it, or null where one of them is unknown to the reader, given twice or filled in as it runs. */
export function placeOf(runner: string, args: readonly string[], isLenient = false): Place | null {
  const quiet = CHANGES_NOTHING[runner]
  const moves = MOVES[runner] ?? {}
  const place: Place = {}
  const end = args.indexOf('--')
  const own = end < 0 ? args : args.slice(0, end)
  for (let k = 0; k < own.length; k++) {
    const a = own[k]!
    if (!a.startsWith('-') || a === '-') continue
    const eq = a.startsWith('--') ? a.indexOf('=') : -1
    const name = eq > 0 ? a.slice(0, eq) : a
    const kind = (['dir', 'workspace', 'file'] as const).find(key => moves[key]?.includes(name) || (!a.startsWith('--') && a.length > 2 && moves[key]?.includes(a.slice(0, 2))))
    if (kind) {
      // `-Cweb`, `--dir=web`, `-C web`.
      const glued = eq > 0 ? a.slice(eq + 1) : !a.startsWith('--') && a.length > 2 ? a.slice(2) : undefined
      const value = glued ?? own[++k]
      if (value === undefined || value === '' || /[$`*?{}!]/.test(value) || place[kind] !== undefined) return null
      place[kind] = value
      continue
    }
    if (!quiet?.test(name)) {
      // A verb of npm's own has options of its own (`npm version minor -m …`): only where it runs counts.
      if (isLenient) continue
      return null
    }
    if (eq < 0 && TAKES_VALUE.has(name)) k++
  }
  return place
}

/** The folder of a workspace's package, by its path or its name under the usual folders; undefined when none holds the script. */
async function workspaceScript($: EngineInterface, root: string, workspace: string, read: (text: string) => string | undefined, note: Note): Promise<{ text: string; dir: string; file: string } | undefined> {
  const name = workspace.replace(/^\.\//, '').replace(/\/$/, '')
  const short = name.startsWith('@') ? name.slice(name.indexOf('/') + 1) : name
  for (const folder of [name, `packages/${short}`, `apps/${short}`, short]) {
    const dir = joinDir(root, folder)
    const text = await readSmall($, `${dir}/package.json`, note)
    if (note.isLarge) return undefined
    const script = text === undefined ? undefined : read(text)
    if (script !== undefined) return { text: script, dir, file: `${dir}/package.json` }
  }
  return undefined
}

type Body = {
  text: string
  dir: string
  /** The file it was read from. */
  file: string
  isPartial?: boolean
  /** A limit of the reader's own was hit: more rules than it follows. Asked about, whatever the task is called. */
  isCut?: boolean
  /** A file it includes was too large to read: what was read is judged, and this is said beside it. */
  hasLargePart?: boolean
  /** Variables the runner hands on to what the task runs: mise's `-E prod` is `MISE_ENV=prod` there, for the tasks it depends on and a `mise run` in its body. */
  env?: Record<string, string>
  /** Why nothing it reaches can be called safe: the runner's environment can't be read (`mise -E $TARGET`). */
  unread?: string
}

/** What the task runs, and the folder it runs in; undefined when it can't be read whole. */
export async function bodyOf($: EngineInterface, dir: string, f: Finding, note: Note = { isLarge: false }): Promise<Body | undefined> {
  const task = f.task
  if (!task) return undefined
  const args = f.call.args
  const at = (text: string | undefined, where: string, file: string): Body | undefined => (text === undefined ? undefined : { text, dir: where, file })
  // pnpm, yarn, bun, deno and mise hand every word after the task's name to its
  // script; npm keeps its own options there, up to `--`.
  const named = args.indexOf(task.name)
  const hands = ['pnpm', 'yarn', 'bun', 'deno', 'mise', 'just'].includes(task.runner) && named >= 0
  const place = task.runner === 'script' ? {} : placeOf(task.runner, hands ? args.slice(0, named) : args, task.hooks !== undefined)
  if (place === null) return undefined
  const tail = named >= 0 ? args.slice(named + 1) : []
  const dash = tail.indexOf('--')
  const group = tail.includes(':::') ? tail.slice(0, tail.indexOf(':::')) : tail
  const handed = hands ? (group[0] === '--' ? group.slice(1) : group) : [...tail.slice(0, dash < 0 ? tail.length : dash).filter(a => !a.startsWith('-')), ...(dash < 0 ? [] : tail.slice(dash + 1))]
  const from = place.dir ? joinDir(dir, place.dir) : dir
  switch (task.runner) {
    case 'npm':
    case 'pnpm':
    case 'yarn':
    case 'bun': {
      // `yarn workspace web deploy`, `yarn workspaces foreach run deploy`: the runner's own words name the package.
      const through = /(?:^|\s)workspaces?\s+(\S+)/.exec(f.call.prefix ?? '')
      if (through && /^workspaces\b/.test(through[0].trim())) return undefined
      const workspace = place.workspace ?? through?.[1]
      const read = (text: string) => packageScript(text, task.name, task.hooks, handed)
      // A script runs in its package's folder.
      const file = await nearest($, from, ['package.json'], note)
      if (!file) return undefined
      if (workspace !== undefined) return workspaceScript($, file.dir, workspace, read, note)
      return at(read(file.text), file.dir, `${file.dir}/package.json`)
    }
    case 'make': {
      // A variable set on make's own command line goes before the file's, and so
      // does the environment's under `-e`: `make all WHAT=deploy`.
      const given: Record<string, string> = args.includes('-e') || args.includes('--environment-overrides') ? { ...f.call.env } : {}
      for (const a of args) {
        const set = /^([A-Za-z_][\w.-]*)(?::{0,3}|\?|\+)?=([\s\S]*)$/.exec(a)
        if (set) given[set[1]!] = set[2]!
      }
      const file = place.file !== undefined ? await readSmall($, joinDir(from, place.file), note).then(text => (text === undefined ? undefined : { dir: from, text, path: joinDir(from, place.file!) })) : await nearestMakefile($, from, note)
      if (!file) return undefined
      // What it includes is part of it: read where the line names plain files, one level.
      let text = file.text
      let isCut = false
      // An included file too large to read leaves what was read standing, and is said beside it.
      const included: Note = { isLarge: false }
      for (const m of file.text.matchAll(/^[ \t]*[-s]?include[ \t]+(.+)$/gm)) {
        for (const name of m[1]!.trim().split(/\s+/)) {
          const more = /[$*?%]/.test(name) ? undefined : await readSmall($, joinDir(file.dir, name), included)
          if (more === undefined) isCut = true
          else text += `\n${more}`
        }
      }
      // What the file runs as it is read (`$(shell …)`, `X != …`) runs for any
      // target, also one whose rule the reader didn't find.
      const target = makeTarget(text, task.name === '' ? (defaultGoal(text) ?? '') : task.name, given)
      return target ? { text: target.text, dir: file.dir, file: file.path, isPartial: !target.isWhole || isCut, isCut: target.isCut, hasLargePart: included.isLarge } : undefined
    }
    case 'just': {
      // `just web/deploy` is a recipe of a module in another file.
      if (task.name.includes('/') || task.name.includes('::')) return undefined
      const file = place.file !== undefined ? await readSmall($, joinDir(dir, place.file), note).then(text => (text === undefined ? undefined : { dir: place.dir ? from : joinDir(dir, place.file!).replace(/\/[^/]*$/, '') || '/', text, path: joinDir(dir, place.file!) })) : await nearestNamed($, from, ['justfile', 'Justfile', '.justfile'], note)
      // `import` and `mod` bring in recipes from files the reader doesn't open.
      if (!file || /^[ \t]*(?:import|mod)\??[ \t]/m.test(file.text)) return undefined
      const recipe = justRecipe(file.text, task.name)
      return recipe === CUT ? { text: '', dir: file.dir, file: file.path, isPartial: true, isCut: true } : at(recipe, file.dir, file.path)
    }
    case 'mise': {
      // `mise -E prod run x` reads that environment's files too. Only mise's own
      // options before the task's name select one: what stands behind it is the task's.
      const before = named >= 0 ? args.slice(0, named) : args
      const given = before.flatMap((a, k) => (a === '-E' || a === '--env' ? [args[k + 1] ?? ''] : a.startsWith('--env=') ? [a.slice(6)] : []))
      // `MISE_ENV` set in a way the reader can't read (`export MISE_ENV=$X`, or not exported) is no environment it knows.
      const isEnvUnread = !given.length && (f.call.unreadEnv?.includes('MISE_ENV') ?? false)
      const said = given.length ? given.join(',') : isEnvUnread ? undefined : f.call.env.MISE_ENV
      // Several may be given, by commas or one flag after another: a later one's files win.
      const environments = (said ?? '').split(',').filter(Boolean).reverse()
      // One the reader can't read (`-E $TARGET`): what the shared files say is judged, and is not the whole of it.
      const isUnread = isEnvUnread || environments.some(e => !/^[\w.-]+$/.test(e))
      // In mise's order, the first that wins: the environments' local files, the local files, the environments', the shared ones; a dotfile before its twin.
      const own = (layer: string) => (isUnread ? [] : environments.flatMap(e => [`.mise.${e}${layer}.toml`, `mise.${e}${layer}.toml`, `.config/mise/config.${e}${layer}.toml`]))
      const names = [...own('.local'), '.mise.local.toml', 'mise.local.toml', ...own(''), '.mise.toml', 'mise.toml', '.mise/config.toml', 'mise/config.toml', '.config/mise.toml', '.config/mise/config.toml']
      // mise hands the environments on to every task it runs for this one.
      // One it can't read leaves the shared files judged, not the whole of it, and no target they reach safe.
      const handsOn = (body: Body | undefined): Body | undefined => (body ? { ...body, ...(said ? { env: { MISE_ENV: said } } : {}), ...(isUnread ? { isPartial: true, unread: "mise's environment comes from a word the cockpit can't read" } : {}) } : body)
      // Each of the folder's files may hold the task: the first that does speaks.
      for (let level = 0, here = from; level < 12; level++) {
        for (const name of names) {
          const text = await readSmall($, `${here === '/' ? '' : here}/${name}`, note)
          if (note.isLarge) return undefined
          const run = text === undefined ? undefined : miseTask(text, task.name)
          if (run !== undefined) return handsOn(at(withArgs(run, handed), here, `${here === '/' ? '' : here}/${name}`))
        }
        if (here === '/') break
        here = here.slice(0, here.lastIndexOf('/')) || '/'
      }
      // A file task: `.mise/tasks/deploy`, `mise-tasks/deploy`.
      if (!/^[\w.:-]+$/.test(task.name)) return undefined
      const script = await nearestNamed($, from, [`.mise/tasks/${task.name}`, `mise-tasks/${task.name}`, `.mise-tasks/${task.name}`, `mise/tasks/${task.name}`, `.config/mise/tasks/${task.name}`], note)
      return script ? handsOn(at(shellScript(script.text, task.name), script.dir, script.path)) : undefined
    }
    case 'deno': {
      const file = place.file !== undefined ? await readSmall($, joinDir(from, place.file), note).then(text => (text === undefined ? undefined : { dir: from, text, path: joinDir(from, place.file!) })) : await nearestNamed($, from, ['deno.json', 'deno.jsonc'], note)
      const run = file ? denoTask(file.text, task.name) : undefined
      return file ? at(run === undefined ? undefined : withArgs(run, handed), file.dir, file.path) : undefined
    }
    case 'sqlite': {
      // What a file of SQL hands to a shell: its `.shell` and `.system` lines.
      const path = joinDir(dir, task.name)
      const text = await readSmall($, path, note)
      return at(text === undefined ? undefined : sqliteDots(text).filter(d => d.runs).map(d => d.rest).join('\n'), dir, path)
    }
    case 'script': {
      // A script in another language is not read: the words it holds are as often
      // data as code, and a reader that asked about them asked all day.
      // What a shell is told to run is shell, whatever its ending or its first line says.
      if (/[$`*?]/.test(task.name) || (!task.isShell && /\.(?:py|js|mjs|cjs|ts|mts|tsx|jsx|rb|pl|php|lua)$/i.test(task.name))) return undefined
      const path = joinDir(dir, task.name)
      const text = await readSmall($, path, note)
      return at(text === undefined ? undefined : task.isShell ? text : shellScript(text, task.name), dir, path)
    }
    default:
      return undefined
  }
}

/** The nearest of these files from the folder up, with its path. */
async function nearestNamed($: EngineInterface, dir: string, names: readonly string[], note: Note, isUpward = true): Promise<{ dir: string; text: string; path: string } | undefined> {
  let here = dir
  for (let level = 0; level < 12 && here; level++) {
    for (const name of names) {
      const path = `${here === '/' ? '' : here}/${name}`
      const text = await readSmall($, path, note)
      if (note.isLarge) return undefined
      if (text !== undefined) return { dir: here, text, path }
    }
    if (!isUpward || here === '/') break
    here = here.slice(0, here.lastIndexOf('/')) || '/'
  }
  return undefined
}

function nearestMakefile($: EngineInterface, dir: string, note: Note) {
  return nearestNamed($, dir, ['GNUmakefile', 'makefile', 'Makefile'], note, false)
}

// ── plainly local ──

// Tools that work on this machine's files and nothing else, whatever their words.
const LOCAL = new Set(
  [
    'echo printf cat ls cp mv rm mkdir rmdir touch ln chmod chown true false test [ sleep date pwd cd pushd popd export set unset exit wait',
    'tee head tail wc sort uniq cut tr sed awk grep egrep rg find tar zip unzip gzip gunzip basename dirname realpath which command type',
    'rimraf mkdirp shx cpy tsc vite vitest jest mocha ava eslint prettier biome oxlint stylelint next nuxt astro vitepress docusaurus',
    'webpack rollup esbuild tsup parcel babel postcss tailwindcss sass lessc svgo typedoc storybook build-storybook playwright cypress',
    'hugo jekyll mkdocs sphinx-build pytest ruff black isort mypy pyright cmake ninja rustc gcc clang javac react-scripts svelte-kit',
  ]
    .join(' ')
    .split(' '),
)
// A runner's own verbs that install or test, never a script of the project's.
const RUNNER_LOCAL: Record<string, Set<string>> = {
  npm: new Set(['ci', 'install', 'i']),
  pnpm: new Set(['install', 'i']),
  yarn: new Set(['install']),
  bun: new Set(['install', 'i']),
}

/** Every call is a tool that stays on this machine, or one the rules judged and found nothing in. */
export function isPlainlyLocal(body: string): boolean {
  const read = readCalls(body)
  // Text the reader couldn't follow to what runs it is not plainly anything.
  if (read.isUnsure || read.code.length || !read.calls.length || read.blind.length) return false
  return read.calls.every(c => {
    if (c.isDynamic || c.hasHiddenArgs || c.isElsewhere || c.isPipedToShell || c.input !== undefined) return false
    if (LOCAL.has(c.program) || isJudgedProgram(c.program)) return true
    const verb = c.args.find(a => !a.startsWith('-'))
    return c.program === 'yarn' && c.args.length === 0 ? true : Boolean(verb && RUNNER_LOCAL[c.program]?.has(verb))
  })
}

// ── reading them ──

const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1)

const baseName = (path: string) => path.slice(path.lastIndexOf('/') + 1).toLowerCase()
// The files each runner keeps its tasks in, in lower case.
const TASK_FILES: Record<string, string[]> = {
  npm: ['package.json'],
  pnpm: ['package.json'],
  yarn: ['package.json'],
  bun: ['package.json'],
  make: ['makefile', 'gnumakefile'],
  just: ['justfile', '.justfile'],
  // mise's are told by their paths: isMiseFile.
  mise: [],
  deno: ['deno.json', 'deno.jsonc'],
}

type Where = {
  folderOf: (dir: string | null) => string | null
  /** How many more files this check may open. */
  left: { reads: number }
}

/** A task the reader gave up on: asked about plainly, as one whose body nobody read. */
const unfollowed = (f: Finding, why: string): Finding => ({ ...f, kind: 'Unreadable', rule: 'task unread', does: `${f.does.replace(/ against$/, '')}, ${why}`, target: 'none', hints: {}, isMinor: true, isQuiet: false, task: undefined })

/**
 * The findings with each task's body read: what the body does in its place, nothing
 * for a body that plainly stays here, and the task's own ask where it can't be read.
 */
export async function withBodies($: EngineInterface, findings: readonly Finding[], where: Where, depth = 0): Promise<Finding[]> {
  const out: Finding[] = []
  for (const f of findings) {
    if (!f.task) {
      out.push(f)
      continue
    }
    // A limit asks, it never passes: a task named for a deploy keeps its own
    // ask, and one whose name says nothing is asked about as unread.
    if (depth >= DEPTH || where.left.reads <= 0) {
      out.push(f.isQuiet ? unfollowed(f, 'a task inside others that the cockpit stopped following') : f)
      continue
    }
    // `npm pkg set scripts.x='…' && npm run x`, `sed -i … Makefile && make all`:
    // the file read now is not the one that will run. By the file's name, in
    // whatever folder: the task may be found in any of them.
    const names = f.task.runner === 'script' ? [baseName(f.task.name)] : (TASK_FILES[f.task.runner] ?? [])
    // mise's by their paths, an environment's among them: `mise.prod.toml`, `.config/mise/config.local.toml`.
    const isMise = f.task.runner === 'mise'
    // Nothing is read from it then, and nothing asked for that alone: a task
    // named for a deploy keeps its own ask, and what the command says of an act
    // is asked about where it stands (rules.ts).
    if (f.call.wrote?.some(w => w === '**' || names.includes(baseName(w)) || (isMise && isMiseFile(w)))) {
      if (!f.isQuiet) out.push(f)
      continue
    }
    where.left.reads--
    const dir = where.folderOf(f.call.dir)
    const note: Note = { isLarge: false }
    const body = dir ? await bodyOf($, dir, f, note).catch(() => undefined) : undefined
    // A file too large to read, or more rules than are followed: a limit, and a limit asks.
    if (body?.isCut || note.isLarge) {
      out.push(f.isQuiet ? unfollowed(f, body?.isCut ? 'whose file has more rules than the cockpit follows' : 'whose file is too large for the cockpit to read') : f)
      continue
    }
    if (body === undefined) {
      if (!f.isQuiet) out.push(f)
      continue
    }
    // `npm version` writes the new version before `postversion` runs: what a publish in it names is not the one read now.
    const bumped = f.task.name === 'version' && f.task.hooks ? ['package.json'] : []
    const inner = judgeShell(body.text).findings.map(g => {
      // The body runs in the task's folder: its own `cd` moves from there.
      const d = g.call.dir
      const call = { ...g.call, dir: d === null ? null : d.startsWith('/') || d.startsWith('~') ? d : joinDir(body.dir, d) }
      // What the command set before the task holds inside it too, but for what the task's own line sets anew.
      return { ...g, call: { ...call, env: { ...f.call.env, ...body.env, ...call.env }, envFrom: mergedLists(f.call.envFrom, call.envFrom), unreadEnv: mergedLists(f.call.unreadEnv?.filter(name => body.env?.[name] === undefined), call.unreadEnv), wrote: mergedLists([...(f.call.wrote ?? []), ...bumped], call.wrote), switched: f.call.switched || call.switched ? { ...f.call.switched, ...call.switched } : undefined, hasTunnel: f.call.hasTunnel || call.hasTunnel || undefined } }
    })
    const expanded = await withBodies($, inner, where, depth + 1)
    // What was read is judged as it is; a part too large to read is said beside it, and asks where nothing else does.
    const partly = body.hasLargePart ? 'a file it includes was too large to read' : undefined
    if (!expanded.length && partly && f.isQuiet) {
      out.push(unfollowed(f, 'part of whose file is too large for the cockpit to read'))
      continue
    }
    if (expanded.length) {
      const how = f.does.replace(/ against$/, '')
      // A word of the task's own line that says production holds for what it runs.
      out.push(...expanded.map(g => ({ ...g, does: `${how}, which ${lowerFirst(g.does)}`, change: [g.change, partly].filter(Boolean).join(', ') || undefined, hints: { ...g.hints, ...(f.hints.says && !g.hints.says && !['none', 'local', 'git', 'github'].includes(g.target) ? { says: f.hints.says } : {}), ...(body.unread && !g.hints.aroundUnread ? { aroundUnread: body.unread } : {}) } })))
    } else if (!f.isQuiet && (body.isPartial || !isPlainlyLocal(body.text))) out.push(f)
  }
  return out
}

const mergedLists = (a: readonly string[] | undefined, b: readonly string[] | undefined) => (a?.length || b?.length ? [...new Set([...(a ?? []), ...(b ?? [])])] : undefined)
