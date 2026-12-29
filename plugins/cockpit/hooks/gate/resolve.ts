// Where each finding lands, worked out in this order: the command's own flags
// and inline variables (rules.ts), then the session's record, the folder's
// files and what git or gcloud say. Each lookup has a short limit, and no answer
// is "not known", never a guess.
//
// Read-only: it reads files and runs git and gcloud's own readers, nothing else.
import type { EngineInterface } from 'claude-code'

import { readRecord } from '../band/targets'
import { plain, underRecord } from '../model'
import type { SessionRecord } from '../model'
import { ask, askJson, parseJson } from '../shared/engine'
import { withBodies } from './bodies'
import { hasWritten } from './calls'
import { destOf, isProtected, isUnreadWord } from './rules'
import type { Finding } from './rules'
import { byHost, byName, frontOf, saysProduction, saysTest } from './target'
import type { Judged, Target } from './target'

const GIT_MS = 3000
const GCLOUD_MS = 6000

type Context = {
  cwd: string
  home: string
  record: () => Promise<SessionRecord | { why: string }>
}

/** The folder a call runs in: its own `cd`s and `-C`s from where the command starts. */
export function folderOf(cwd: string, home: string, dir: string | null): string | null {
  if (dir === null) return null
  if (dir === '') return cwd
  if (dir === '~' || dir.startsWith('~/')) return home ? home + dir.slice(1) : null
  if (dir.startsWith('/')) return dir
  const parts = cwd.split('/').filter(Boolean)
  for (const part of dir.split('/')) {
    if (part === '..') parts.pop()
    else if (part && part !== '.') parts.push(part)
  }
  return `/${parts.join('/')}`
}

/** `owner/repo` from a remote's URL, its credentials never read. */
export function repoOfUrl(url: string): string | undefined {
  const m = /[/:]([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(url.trim())
  return m ? `${m[1]}/${m[2]}` : undefined
}

async function git($: EngineInterface, dir: string, args: readonly string[]): Promise<string | undefined> {
  const answer = await ask($, dir, ['git', '-C', dir, ...args], GIT_MS)
  return answer.isOk ? answer.stdout.trim() : undefined
}

/** A file's text, or why there is none: missing is one thing, there but unreadable another. */
// The files that name a target are small. The limit is asked for before the
// read, and one that is larger is there but not read: not known, never cut.
const MOST_FILE = 256 * 1024
async function readFile($: EngineInterface, path: string): Promise<{ text: string } | 'missing' | 'unreadable'> {
  try {
    const text = await $.fs.read(path, { length: MOST_FILE + 1 })
    return typeof text === 'string' && text.length <= MOST_FILE ? { text } : 'unreadable'
  } catch (error) {
    return /ENOENT/.test(error instanceof Error ? error.message : String(error)) ? 'missing' : 'unreadable'
  }
}

/** A small file's text, or '' where it is missing, can't be read or is too large to be one of these. */
async function readText($: EngineInterface, path: string): Promise<string> {
  const file = await readFile($, path)
  return typeof file === 'string' ? '' : file.text
}

const parentOf = (dir: string) => dir.slice(0, dir.lastIndexOf('/')) || '/'

/** A name and its whole self: the label may cut it, what targets are told apart by never is. */
const named = (raw: string) => ({ name: plain(raw, 80), key: plain(raw, 400) })

// The nearest file of that name, from the folder up, at most a dozen levels.
async function nearest($: EngineInterface, dir: string, name: string): Promise<{ dir: string; text: string } | undefined> {
  let at = dir
  for (let level = 0; level < 12 && at; level++) {
    const text = await readText($, `${at === '/' ? '' : at}/${name}`)
    if (text) return { dir: at, text }
    if (at === '/') break
    at = at.slice(0, at.lastIndexOf('/')) || '/'
  }
  return undefined
}

const str = (value: unknown) => (typeof value === 'string' && value ? value : undefined)

/** Where a folder really is, links followed; undefined when nobody could say. */
async function realPath($: EngineInterface, dir: string): Promise<string | undefined> {
  const r = await $.process.run(['sh', '-c', 'cd -- "$1" && pwd -P', 'sh', dir], { cwd: '/', timeoutMs: GIT_MS }).catch(() => undefined)
  return r?.exitCode === 0 ? str(r.stdout.replace(/\n$/, '')) : undefined
}

/**
 * The session's record, where it speaks for a command that starts in `cwd`. It
 * holds what the last command started with: after a `cd` in that one, or beside
 * a subagent in a worktree of its own, the next command starts in another
 * folder, with that folder's environment, which nothing has recorded yet.
 */
async function recordHere($: EngineInterface, cwd: string): Promise<SessionRecord | { why: string }> {
  const record = await readRecord($).catch(() => undefined)
  if (!record) return { why: 'no session record' }
  if (record.dir === cwd) return record
  // The same folder may be spelled two ways, through a link.
  const [from, here] = record.dir && cwd ? await Promise.all([realPath($, record.dir), realPath($, cwd)]) : []
  if (from !== undefined && from === here) return record
  return { why: record.dir ? `the session's record is from another folder, ${folderName(record.dir)}` : "the session's record doesn't say which folder it is from" }
}

/** Every finding with its target; a push that turns out not to touch main is dropped. */
export async function resolveAll($: EngineInterface, findings: readonly Finding[], agentId: string | undefined): Promise<Judged[]> {
  const home = (await $.env.get('HOME').catch(() => undefined)) ?? ''
  let cwd = await $.session.cwd().catch(() => '')
  // A subagent may work in a worktree of its own.
  if (agentId !== undefined) {
    const agents = (await $.agent.list().catch(() => [])) as unknown as { id: string; cwd?: unknown }[]
    cwd = str(agents.find(a => a.id === agentId)?.cwd) ?? cwd
  }
  let recorded: Promise<SessionRecord | { why: string }> | undefined
  const context: Context = { cwd, home, record: () => (recorded ??= recordHere($, cwd)) }
  // A task named for a deploy is read: its body speaks for its name (bodies.ts).
  // A quiet task the bodies couldn't speak for asks nothing.
  const read = (await withBodies($, findings, { folderOf: dir => folderOf(cwd, home, dir), left: { reads: MOST_BODIES } }).catch(() => findings.filter(f => !f.isQuiet))).filter(f => !f.isQuiet)
  const judged = await Promise.all(read.map(f => resolveOne($, context, f).then(j => j && spoken(j), () => unknownTarget(f, 'the cockpit could not look it up'))))
  return judged.filter((j): j is Judged => j !== undefined)
}

// How many task files and scripts one check opens: tasks that run tasks fan out.
const MOST_BODIES = 40

/**
 * A word of the command that says production outweighs a target that reads as
 * a test one: `fly deploy -a acme-dev -c fly.production.toml`, `kubectl apply
 * --context staging -n production`, `./deploy.sh staging prod`.
 */
function spoken(j: Judged): Judged {
  // A task run under an environment the cockpit can't read reaches a target nobody here can call safe.
  const around = j.finding.hints.aroundUnread
  if (around && j.target.safety === 'safe' && j.finding.target !== 'local') return { ...j, target: { ...j.target, safety: 'unknown', safeWord: undefined, why: plain(around, 80) } }
  const says = j.finding.hints.says
  if (!says || j.target.safety !== 'safe' || j.finding.target === 'local') return j
  return { ...j, target: { ...j.target, safety: 'production', safeWord: undefined, detail: [j.target.detail, `${plain(says, 40)} says production`].filter(Boolean).join(' · ') } }
}

/**
 * Whether the shell is still where the session's record was written when the
 * call runs: this folder or one beneath it. A `cd` to another folder may load
 * that folder's own environment (mise does, at each change of folder).
 */
function isHere(c: Context, f: Finding): boolean {
  const moved = f.call.shellDir
  if (moved === undefined) return true
  const dir = folderOf(c.cwd, c.home, moved)
  return dir !== null && (dir === c.cwd || dir.startsWith(`${c.cwd === '/' ? '' : c.cwd}/`))
}
const shellFolder = (c: Context, f: Finding) => folderOf(c.cwd, c.home, f.call.shellDir ?? '')
const folderName = (dir: string | null) => (dir ? plain(dir.slice(dir.lastIndexOf('/') + 1) || '/', 40) : 'a folder the cockpit lost track of')

/**
 * Whether an earlier part of the same command may have written a file the
 * target is read from: by its name (`cp .firebaserc.prod .firebaserc`), or as
 * one of the repository's files (`git checkout main`).
 */
function changedFirst(c: Context, f: Finding, path: string): 'named' | 'any' | undefined {
  const wrote = f.call.wrote
  if (!wrote?.length) return undefined
  const absolute = wrote.map(w => (w === '*' || w === '**' || w.startsWith('?/') ? w : (folderOf(c.cwd, c.home, w) ?? `?/${w.slice(w.lastIndexOf('/') + 1)}`).toLowerCase()))
  if (hasWritten(absolute, path.toLowerCase())) return 'named'
  return absolute.includes('*') ? 'any' : undefined
}

/** A target read from files the same command changes first: not known where it names the file, no longer plainly a test one where it may. */
function staleBy(j: Judged, changed: 'named' | 'any' | undefined, file: string): Judged {
  if (!changed) return j
  if (changed === 'named') return { finding: j.finding, target: { ...unknownTarget(j.finding, `the same command writes ${plain(file, 40)} first`).target, account: j.target.account } }
  if (j.target.safety !== 'safe') return j
  return { ...j, target: { ...j.target, safety: 'unknown', safeWord: undefined, why: `the same command changes the folder's files first, and ${plain(file, 40)} may be among them` } }
}

function unknownTarget(finding: Finding, why: string): Judged {
  return { finding, target: { label: UNKNOWN_LABEL[finding.target] ?? 'a target the cockpit couldn\'t work out', safety: 'unknown', why } }
}

const UNKNOWN_LABEL: Partial<Record<Finding['target'], string>> = {
  firebase: "a Firebase project the cockpit couldn't work out",
  gcloud: "a Google Cloud project the cockpit couldn't work out",
  db: "a host the cockpit couldn't work out",
  git: "a branch the cockpit couldn't work out",
  github: "a GitHub repository the cockpit couldn't work out",
  task: "a target its name doesn't say",
  none: 'a target it can\'t name',
  host: "a target the cockpit couldn't work out",
  aws: "an AWS account the cockpit couldn't work out",
}

async function resolveOne($: EngineInterface, c: Context, f: Finding): Promise<Judged | undefined> {
  const dir = folderOf(c.cwd, c.home, f.call.dir)
  switch (f.target) {
    case 'firebase':
      return firebaseTarget($, c, f, dir)
    case 'gcloud':
      return gcloudTarget($, c, f, dir)
    case 'db':
      return databaseTarget(c, f)
    case 'git':
      return pushTarget($, f, dir)
    case 'github':
      return githubTarget($, f, dir)
    case 'registry':
      return registryTarget($, c, f, dir)
    case 'host':
      return hostTarget($, c, f, dir)
    case 'task': {
      // What the task's own name says, else what its arguments say: `deploy.sh production`.
      const name = f.hints.name ?? f.hints.argument
      const from = f.hints.name ? 'as its name says' : 'as its arguments say'
      return name ? { finding: f, target: { label: `${plain(name, 40)}, ${from}`, name: f.word, ...byName(name) } } : unknownTarget(f, '')
    }
    case 'aws':
      return f.hints.unread && !f.hints.name ? unknownTarget(f, f.hints.unread) : awsTarget(c, f)
    case 'local':
      return { finding: f, target: { label: 'this machine', safety: 'safe', safeWord: 'local' } }
    default:
      return unknownTarget(f, '')
  }
}

// ── Firebase ──

// A project's id or an alias, as firebase-tools would take it: no space, no control character.
const isName = (value: unknown): value is string => typeof value === 'string' && /^[\w.:-]{1,200}$/.test(value)

/**
 * The project a firebase command goes to, by firebase-tools' own steps
 * (src/detectProjectRoot.ts, src/rc.ts, src/command.ts): the root is the folder
 * of `--config`, else the nearest folder upward with a `firebase.json`;
 * `.firebaserc` is read beside it, or in the folder itself where there is no
 * root, and nowhere else. Then `-P`, else the project active for the root or a
 * folder above it (configstore, an empty name being none), looked up among the
 * aliases; with nothing active a single alias, else `default`. A file on the
 * way that can't be read, or holds something that isn't a name: not known.
 */
async function firebaseTarget($: EngineInterface, c: Context, f: Finding, dir: string | null): Promise<Judged> {
  if (!dir) return unknownTarget(f, "the folder it runs in can't be known")
  const unknown = (why: string) => unknownTarget(f, why)
  let root: string | undefined
  if (f.hints.config) {
    if (isUnreadWord(f.hints.config) || /[$`]/.test(f.hints.config)) return unknown("its --config can't be read")
    root = parentOf(folderOf(dir, c.home, f.hints.config) ?? '')
    if (!root) return unknown("its --config can't be read")
  } else {
    for (let at = dir, level = 0; level < 40; level++, at = parentOf(at)) {
      // There but unreadable is still there: firebase-tools only asks whether it exists.
      if ((await readFile($, `${at === '/' ? '' : at}/firebase.json`)) !== 'missing') {
        root = at
        break
      }
      if (at === '/') break
    }
  }
  const home = root ?? dir
  const rcPath = `${home === '/' ? '' : home}/.firebaserc`
  // `cp .firebaserc.prod .firebaserc && firebase deploy`: the file read now is not the one the deploy reads.
  const changed = changedFirst(c, f, rcPath) === 'named' ? 'named' : (changedFirst(c, f, `${home === '/' ? '' : home}/firebase.json`) ?? changedFirst(c, f, rcPath))
  if (changed === 'named' && !f.hints.project) return unknown('the same command writes .firebaserc or firebase.json first')
  const rcFile = await readFile($, rcPath)
  if (rcFile === 'unreadable') return unknown("its .firebaserc can't be read")
  let aliases: Record<string, unknown> = {}
  if (rcFile !== 'missing') {
    const rc = parseJson(rcFile.text) as { projects?: unknown } | undefined
    if (rc === undefined || rc === null || typeof rc !== 'object') return unknown("its .firebaserc can't be read")
    if (rc.projects !== undefined && (rc.projects === null || typeof rc.projects !== 'object' || Array.isArray(rc.projects))) return unknown("its .firebaserc holds something that isn't a list of projects")
    aliases = (rc.projects ?? {}) as Record<string, unknown>
  }
  // A name is an alias where the .firebaserc has it, else a project of its own.
  const lookedUp = (given: string) => (Object.hasOwn(aliases, given) ? aliases[given] : given)
  let project: unknown
  let detail: string | undefined
  // `firebase use prod && firebase deploy`: the project the command itself made active.
  const used = f.hints.project ? undefined : f.call.switched?.firebase
  if (used === '?') return unknown('an earlier part of the command changes the active project in a way the cockpit can\'t read')
  if (f.hints.project) {
    // Named by what stands there, so that two such projects are told apart.
    if (isUnreadWord(f.hints.project)) return { finding: f, target: { ...unknown("its project comes from an expansion the cockpit can't read").target, ...named(f.hints.project) } }
    project = lookedUp(f.hints.project)
    if (project !== f.hints.project) detail = `alias ${plain(f.hints.project, 40)}`
  } else if (used !== undefined) {
    project = lookedUp(used)
    detail = project !== used ? `alias ${plain(used, 40)}, made active by firebase use in the same command` : 'made active by firebase use in the same command'
  } else {
    let active: unknown
    if (root) {
      const config = (await $.env.get('XDG_CONFIG_HOME').catch(() => undefined)) || (c.home ? `${c.home}/.config` : '')
      const store = config ? await readFile($, `${config}/configstore/firebase-tools.json`) : 'missing'
      if (store === 'unreadable') return unknown("firebase's list of active projects can't be read")
      if (store !== 'missing') {
        const parsed = parseJson(store.text) as { activeProjects?: unknown } | undefined
        if (parsed === undefined || parsed === null || typeof parsed !== 'object') return unknown("firebase's list of active projects can't be read")
        const actives = parsed.activeProjects
        if (actives !== undefined && (actives === null || typeof actives !== 'object')) return unknown("firebase's list of active projects can't be read")
        for (let at = root, level = 0; level < 40 && actives; level++, at = parentOf(at)) {
          const value = (actives as Record<string, unknown>)[at]
          if (value !== undefined && value !== '') {
            active = value
            detail = `active in ${plain(at.slice(at.lastIndexOf('/') + 1) || '/', 40)}`
            break
          }
          if (at === '/') break
        }
      }
    }
    if (active !== undefined) {
      if (!isName(active)) return unknown("firebase's active project isn't a name")
      project = lookedUp(active)
    } else {
      const keys = Object.keys(aliases)
      const alias = keys.length === 1 ? keys[0]! : Object.hasOwn(aliases, 'default') ? 'default' : undefined
      if (alias === undefined) return unknown(rcFile === 'missing' ? `no -P or --project, and no .firebaserc in ${plain(home.slice(home.lastIndexOf('/') + 1) || '/', 40)}` : 'no -P or --project, and no default in .firebaserc')
      project = aliases[alias]
      detail = alias === 'default' ? 'the default in .firebaserc' : `the only alias in .firebaserc, ${plain(alias, 40)}`
    }
  }
  if (!isName(project)) return unknown("its .firebaserc holds something that isn't a project's name")
  const found: Judged = { finding: f, target: { label: `Firebase project ${plain(project, 80)}`, ...named(project), account: f.hints.account, detail, ...byName(project) } }
  // A project named outright, and not through an alias, needs no file.
  if (f.hints.project && project === f.hints.project) return found
  // A file sourced first runs in the same shell: it can move firebase's own setup (`XDG_CONFIG_HOME`), the folder, the program.
  if (!f.hints.project && f.call.envFrom?.length && found.target.safety === 'safe') {
    return { ...found, target: { ...found.target, safety: 'unknown', safeWord: undefined, why: `it takes its environment from ${plain(f.call.envFrom[0]!, 60)}, which the cockpit doesn't read` } }
  }
  return staleBy(found, changed, '.firebaserc')
}

// ── Google Cloud ──

async function gcloudTarget($: EngineInterface, c: Context, f: Finding, dir: string | null): Promise<Judged> {
  let project = f.hints.project
  let account = f.hints.account
  let why = ''
  let detail: string | undefined
  const switched = f.call.switched ?? {}
  // An MCP server is started by this session and with its environment, so the
  // session's record speaks for its gcloud too, and the dialog says where the name is from.
  if (!project && f.hints.unread) why = f.hints.unread
  else if (!project && !f.hints.isMcp && !f.call.isElsewhere && !isHere(c, f)) why = `no --project, and the command moves to ${folderName(shellFolder(c, f))} first, whose environment the session's record doesn't describe`
  else if ((!project || !account) && !f.call.isElsewhere) {
    const record = await c.record()
    if ('why' in record) why = `no --project, and ${record.why === 'no session record' ? 'no session record to read it from' : record.why}`
    else {
      const vars = { ...record.vars }
      for (const name of ['CLOUDSDK_CORE_PROJECT', 'CLOUDSDK_CORE_ACCOUNT', 'CLOUDSDK_ACTIVE_CONFIG_NAME', 'CLOUDSDK_CONFIG']) if (f.call.env[name] && !f.call.unreadEnv?.includes(name)) vars[name] = f.call.env[name]!
      // What the command itself switched to before the deploy: gcloud lets a
      // variable win over its own setup, so a switch counts only where none is set.
      const activated = f.hints.configuration ?? (vars.CLOUDSDK_ACTIVE_CONFIG_NAME ? undefined : switched.gcloudConfiguration)
      const setProject = vars.CLOUDSDK_CORE_PROJECT ? undefined : switched.gcloudProject
      const setAccount = vars.CLOUDSDK_CORE_ACCOUNT ? undefined : switched.gcloudAccount
      const argv = underRecord(vars, ['gcloud', 'config', 'list', '--format=json', ...(activated && activated !== '?' ? ['--configuration', activated] : [])])
      const listed = activated === '?' ? { isOk: false as const, why: '' } : await askJson($, dir ?? c.cwd, argv, GCLOUD_MS)
      if (!project && (activated === '?' || setProject === '?')) why = "an earlier part of the command changes gcloud's project in a way the cockpit can't read"
      else if (!project && setProject) {
        project = setProject
        detail = 'set by gcloud config set in the same command'
      } else if (listed.isOk) {
        const core = (listed.value as { core?: { project?: unknown; account?: unknown } } | undefined)?.core
        if (!project && str(core?.project) && f.hints.isMcp) detail = "from the session record; the MCP server's own setup may differ"
        else if (!project && str(core?.project) && activated && !f.hints.configuration) detail = `configuration ${plain(activated, 40)}, made active in the same command`
        project ??= str(core?.project)
        if (!project) why = 'gcloud has no project set for this session'
      } else if (!project) why = `gcloud gave no answer: ${listed.why}`
      if (!account && setAccount !== '?') account = setAccount ?? (listed.isOk ? str((listed.value as { core?: { account?: unknown } } | undefined)?.core?.account) : undefined)
    }
  } else if (!project) why = `no --project, and it runs ${f.call.where ?? 'elsewhere'}, whose gcloud setup can't be read`
  if (!project) return { ...unknownTarget(f, why), target: { ...unknownTarget(f, why).target, account } }
  if (isUnreadWord(project)) return { finding: f, target: { ...unknownTarget(f, "its project comes from an expansion the cockpit can't read").target, ...named(project), account: account ? plain(account, 60) : undefined } }
  return { finding: f, target: { label: `Google Cloud project ${plain(project, 80)}`, ...named(project), account: account ? plain(account, 60) : undefined, detail, ...byName(project) } }
}

// ── databases ──

// The gate's own reading of "local": this machine by name or address, or a
// one-word name as a compose file gives its services. A cluster's own service
// (`postgres.default.svc.cluster.local`) is no machine of the person's.
const isClusterHost = (host: string) => /\.(?:svc|cluster\.local|internal)$|\.svc\./i.test(host)

async function databaseTarget(c: Context, f: Finding): Promise<Judged> {
  let host = f.hints.host
  let detail: string | undefined
  if (!host) {
    // What the command says of its own goes before the record: a variable or an
    // address it can't read, a file its environment is loaded from.
    if (f.hints.unread) return unknownTarget(f, f.hints.unread)
    if (!f.call.isElsewhere && !isHere(c, f)) return unknownTarget(f, `no database URL in the command, and it moves to ${folderName(shellFolder(c, f))} first, whose environment the session's record doesn't describe`)
    // Inside a container, on a dyno, with a platform's variables: the database is
    // theirs, and only the command's own flags say which.
    const record = f.call.isElsewhere ? undefined : await c.record()
    host = record && 'dbHost' in record ? record.dbHost || undefined : undefined
    // A word of the command that says production (`-n production`, `--config
    // drizzle.prod.config.ts`, `ENV=prod`) points it somewhere the record doesn't know.
    if (host && f.hints.says) return unknownTarget(f, `${plain(f.hints.says, 40)} in the command says production, and only the session's record names a host, ${plain(host, 60)}`)
    if (host) detail = 'from the session record'
    else if (f.call.isElsewhere && f.call.app) {
      // The app the command names is whose database it is: its name says what it is for.
      const { kind, name } = f.call.app
      return { finding: f, target: { label: `${kind} ${plain(name, 60)}`, ...named(name), ...byName(name) } }
    } else {
      const why = f.call.isElsewhere ? `it runs ${f.call.where ?? 'elsewhere'}, whose database the command doesn't name` : `no database URL in the command, and ${record && 'why' in record ? record.why : 'the session record has none'}`
      return unknownTarget(f, why)
    }
  }
  const safety = isClusterHost(host) ? { safety: 'production' as const } : byHost(host)
  // Every address the command sets is named: the target, and the others beside it.
  if (f.hints.alsoHosts?.length) detail = [detail, `also set: ${f.hints.alsoHosts.join(', ')}`].filter(Boolean).join(' · ')
  // `cloud-sql-proxy prod:db & alembic upgrade head`: this machine's port is another machine's database.
  if (safety.safeWord === 'local' && f.call.hasTunnel) return { finding: f, target: { label: plain(host, 80), ...named(host), detail, safety: 'unknown', why: 'the same command opens a tunnel or a proxy, and this address may be another machine' } }
  return { finding: f, target: { label: plain(host, 80), ...named(host), detail, ...safety } }
}

// ── pushes ──

async function pushTarget($: EngineInterface, f: Finding, dir: string | null): Promise<Judged | undefined> {
  const plan = f.push
  if (!plan) return unknownTarget(f, '')
  // Where the push may land: the refspecs' destinations, and for no refspec (or
  // HEAD) the branch it is on, which may be one a checkout above switched to.
  let candidates = plan.isCurrent ? (f.call.branches ?? ['']) : []
  // `git checkout X && git push`: X is a branch, or a file and the push goes
  // where it was. Git says which; when it can't, both are judged. Only for one
  // checkout: a branch made earlier in the same command doesn't exist yet.
  if (dir && candidates.length === 2 && candidates[1] === '' && candidates[0] !== '?' && candidates[0] !== 'HEAD') {
    const name = candidates[0]!
    const refs = await git($, dir, ['for-each-ref', '--count=1', '--format=%(refname)', `refs/heads/${name}`, `refs/remotes/*/${name}`])
    // `git checkout -- name` aside, a name git can't look up is judged both ways.
    if (refs !== undefined) candidates = refs ? [name] : ['']
  }
  const needsCurrent = candidates.includes('')
  const namedDests = plan.dests.filter(d => isProtected(d))
  if (!namedDests.length && !plan.isEvery && dir === null && (needsCurrent || plan.dests.length)) return unknownTarget(f, "the folder it runs in can't be known")
  // A key that says where the push goes, set from a variable: `--config-env=remote.origin.push=X`.
  if (plan.hasUnreadConfig && plan.isCurrent) return unknownTarget(f, "its push configuration comes from a variable the cockpit can't read")
  // Git answers with the command's own `-c` pairs for `push.*`, `remote.*` and
  // `branch.*` in hand, and no other key: they decide where a bare push goes.
  const own = plan.config ?? []
  const pairs = own.flatMap(([key, value]) => ['-c', `${key}=${value}`])
  const lookup = (...args: string[]) => (dir ? git($, dir, [...pairs, ...args]) : Promise.resolve(undefined))
  // A section and a variable ignore case, the name between them doesn't: `Remote.origin.PUSH`.
  const keyed = (key: string) => {
    const first = key.indexOf('.')
    const last = key.lastIndexOf('.')
    return first === last ? key.toLowerCase() : `${key.slice(0, first).toLowerCase()}${key.slice(first, last)}${key.slice(last).toLowerCase()}`
  }
  const ownAll = (key: string) => own.filter(([k]) => keyed(k) === keyed(key)).map(([, value]) => value)
  const [pushTo, current] = await Promise.all([
    needsCurrent ? lookup('rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{push}') : Promise.resolve(undefined),
    needsCurrent ? lookup('symbolic-ref', '--quiet', '--short', 'HEAD') : Promise.resolve(undefined),
  ])
  const on = candidates.find(c => c !== '' && c !== '?') ?? current
  const ownRemote = on ? (ownAll(`branch.${on}.pushRemote`).at(-1) ?? ownAll('remote.pushDefault').at(-1) ?? ownAll(`branch.${on}.remote`).at(-1)) : ownAll('remote.pushDefault').at(-1)
  const remote = plan.remote ?? ownRemote ?? (pushTo?.includes('/') ? pushTo.slice(0, pushTo.indexOf('/')) : 'origin')
  const [defaultRef, configured, mode, url, upstream] = await Promise.all([
    lookup('symbolic-ref', '--quiet', '--short', `refs/remotes/${remote}/HEAD`),
    plan.isCurrent ? lookup('config', '--get-all', `remote.${remote}.push`) : Promise.resolve(undefined),
    plan.isCurrent ? lookup('config', '--get', 'push.default') : Promise.resolve(undefined),
    lookup('remote', 'get-url', remote),
    needsCurrent ? lookup('rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}') : Promise.resolve(undefined),
  ])
  const defaultBranch = defaultRef?.startsWith(`${remote}/`) ? defaultRef.slice(remote.length + 1) : undefined
  const dests = [...plan.dests]
  let isEvery = plan.isEvery || dests.includes('*')
  if (plan.isCurrent) {
    // The command's own pairs are read here as well as by git, which may be
    // older, or not there at all: either saying main is enough to ask.
    const specs = [...new Set([...(configured ? configured.split('\n') : []), ...ownAll(`remote.${remote}.push`)])].filter(Boolean)
    const default_ = (ownAll('push.default').at(-1) ?? mode ?? '').toLowerCase()
    // Where the branch it is on goes: by `@{push}`, else to its own name.
    const here = (candidate: string) => (candidate === '' ? ((pushTo && pushTo.startsWith(`${remote}/`) ? pushTo.slice(remote.length + 1) : current) ?? '?') : candidate)
    if (specs.length) {
      for (const spec of specs) {
        const to = destOf(spec)
        if (to.dest.includes('*')) isEvery = true
        else if (to.isHead) for (const candidate of candidates) dests.push(here(candidate))
        else if (to.dest) dests.push(to.dest)
      }
    } else if (default_ === 'matching') isEvery = true
    else if (default_ === 'upstream' || default_ === 'tracking') {
      // To the branch it follows: what git says with the command's pairs in hand,
      // and the command's own `branch.<name>.merge` beside it. Git keeps the
      // repository's value where both name one (tried: `-c branch.fix.merge=…`
      // over a branch that follows main still pushes to main), so either saying
      // main is enough to ask.
      for (const candidate of candidates) {
        const name = candidate === '' ? current : candidate
        const merges = name ? ownAll(`branch.${name}.merge`) : []
        const said = candidate === '' && upstream?.includes('/') ? [upstream.slice(upstream.indexOf('/') + 1)] : []
        const followed = [...said, ...merges].map(m => m.replace(/^refs\/heads\//, ''))
        if (followed.length) dests.push(...followed)
        else dests.push('?')
      }
    } else if (default_ === 'current') {
      // To a branch of its own name, whatever it follows.
      for (const candidate of candidates) dests.push(candidate === '' ? (current ?? '?') : candidate)
    } else {
      for (const candidate of candidates) dests.push(here(candidate))
    }
  }
  const hits = isEvery ? ['every branch'] : dests.filter(d => d !== '?' && isProtected(d, defaultBranch))
  if (!hits.length && (dests.includes('?') || f.call.hasHiddenArgs)) {
    const why = dests.includes('?') ? (needsCurrent && !current && !pushTo ? 'git could not say which branch this is' : 'its branch comes from an expansion the cockpit can\'t read') : 'its branches arrive as it runs'
    return withRepo(unknownTarget(f, why), url)
  }
  if (!hits.length) return undefined
  const repo = url ? repoOfUrl(url) : undefined
  // `--all` already says "every branch"; git's own `matching` mode doesn't.
  const where = plan.isEvery ? plain(remote, 40) : isEvery ? `every branch on ${plain(remote, 40)}` : `${plain(hits[0]!, 40)} on ${plain(remote, 40)}`
  return {
    finding: f,
    target: {
      label: `${where}${repo ? ` (${plain(repo, 80)})` : ''}`,
      // The repository's name, else the remote's for every branch, else the branch's.
      name: repo ? plain(repo.slice(repo.indexOf('/') + 1), 60) : plain(isEvery ? remote : hits[0]!, 40),
      safety: 'production',
      prodWord: hits.some(h => h === defaultBranch && !['main', 'master'].includes(h)) ? 'the default branch' : '',
      detail: plan.isForce ? 'forced' : undefined,
    },
  }
}

function withRepo(j: Judged, url: string | undefined): Judged {
  const repo = url ? repoOfUrl(url) : undefined
  return repo ? { ...j, target: { ...j.target, detail: plain(repo, 80) } } : j
}

// ── GitHub ──

async function githubTarget($: EngineInterface, f: Finding, dir: string | null): Promise<Judged> {
  const url = !f.hints.repo && dir ? await git($, dir, ['remote', 'get-url', 'origin']) : undefined
  const repo = f.hints.repo ?? (url ? repoOfUrl(url) : undefined)
  if (!repo) return unknownTarget(f, dir ? 'no -R, and the folder has no origin remote' : "the folder it runs in can't be known")
  const number = /pull request (\d+)/.exec(f.does)?.[1]
  const name = number ?? plain(repo.slice(repo.indexOf('/') + 1), 60)
  return { finding: f, target: { label: plain(repo, 80), name, safety: 'production', prodWord: '' } }
}

// ── registries ──

// A package's name from its own manifest, as the tool that publishes it reads it.
async function packageName($: EngineInterface, c: Context, f: Finding, dir: string): Promise<string | undefined> {
  const program = f.call.program
  // `npm version patch && npm publish`: the version read now is the one before the bump.
  const isBumped = (file: string) => changedFirst(c, f, `${dir === '/' ? '' : dir}/${file}`) !== undefined
  const json = async (file: string) => parseJson(await readText($, `${dir}/${file}`)) as { name?: unknown; version?: unknown } | undefined
  const toml = async (file: string, table: RegExp) => {
    const text = await readText($, `${dir}/${file}`)
    let isIn = false
    for (const line of text.split('\n')) {
      if (/^\s*\[/.test(line)) isIn = table.test(line)
      else if (isIn) {
        const m = /^\s*name\s*=\s*["']([^"']+)["']/.exec(line)
        if (m) return m[1]
      }
    }
    return undefined
  }
  const named = (p: { name?: unknown; version?: unknown } | undefined, file: string) => (str(p?.name) ? `${str(p?.name)}${str(p?.version) && !isBumped(file) ? ` ${str(p?.version)}` : ''}` : undefined)
  if (['npm', 'pnpm', 'yarn', 'bun', 'vsce', 'ovsx', 'np'].includes(program)) return named(await json('package.json'), 'package.json')
  if (['deno', 'jsr'].includes(program)) return named((await json('jsr.json')) ?? (await json('deno.json')), 'jsr.json')
  if (['uv', 'poetry', 'twine', 'hatch', 'flit', 'pdm'].includes(program)) return toml('pyproject.toml', /^\s*\[(project|tool\.poetry)\]/)
  if (program === 'cargo') return toml('Cargo.toml', /^\s*\[package\]/)
  if (program === 'claude') return named(await json('.claude-plugin/plugin.json'), '.claude-plugin/plugin.json')
  return undefined
}

async function registryTarget($: EngineInterface, c: Context, f: Finding, dir: string | null): Promise<Judged> {
  const where = f.hints.registry ?? 'a public registry'
  const name = f.hints.name ?? (dir ? await packageName($, c, f, dir).catch(() => undefined) : undefined)
  const isUrl = /^[a-z]+:\/\//i.test(where)
  const urlHost = isUrl ? (/^[a-z]+:\/\/(?:[^@/]*@)?(\[[^\]]+\]|[^:/]+)/i.exec(where)?.[1] ?? '') : where
  const isLocal = /^(localhost|127\.0\.0\.1|::1)$/.test(urlHost) || urlHost.startsWith('localhost:')
  const isImage = ['docker', 'podman', 'buildah'].includes(f.call.program)
  // An image is judged by its project and path too: `us-docker.pkg.dev/kiosk-prod/web/api`.
  // The first part of the path is the project or the owner; `prod` anywhere in it is production.
  const path = isImage && name ? (name.includes('/') && name.startsWith(`${urlHost}/`) ? name.slice(urlHost.length + 1) : name).replace(/[:@][^/]*$/, '') : ''
  // A registry is a test one only when its name says so: an address by the parts in
  // front of its registered name (`test.pypi.org`), a bare name by itself (`testpypi`).
  const isTestHost = isUrl || urlHost.includes('.') ? byHost(urlHost.replace(/:\d+$/, '')).safety === 'safe' : saysTest(urlHost)
  const isTest = !saysProduction(path) && !saysProduction(urlHost) && (isTestHost || (isImage && urlHost !== 'Docker Hub' && saysTest(path.split('/')[0] ?? '')))
  const safety = isLocal ? { safety: 'safe' as const, safeWord: 'local' } : isTest ? { safety: 'safe' as const, safeWord: 'test' } : { safety: 'production' as const }
  const subject = name ? plain(name, 60) : undefined
  // The word to type is the package's name: `cockpit 0.1.0` is `cockpit`, and image `ghcr.io/me/api:1.2` is `api`.
  const first = subject?.split(' ')[0]
  const bare = isImage ? first?.split('/').at(-1)?.replace(/:[^:]*$/, '') : first
  return { finding: f, target: { label: plain(where, 80), name: bare || undefined, subject, prodWord: 'public', ...safety } }
}

// ── hosting services ──

const HOST_NOUNS: Record<string, string> = {
  railway: 'Railway environment',
  heroku: 'Heroku app',
  cdk: 'CDK stack',
  sam: 'SAM environment',
  serverless: 'Serverless stage',
  sls: 'Serverless stage',
  pulumi: 'Pulumi stack',
  eas: 'EAS channel',
  supabase: 'Supabase project',
}

async function hostTarget($: EngineInterface, c: Context, f: Finding, dir: string | null): Promise<Judged> {
  const found = await hostNamed($, c, f, dir)
  // The files a name was read from, where the command names none of its own.
  const files: Record<string, string> = { vercel: '.vercel/project.json', fly: f.hints.file ?? 'fly.toml', wrangler: f.hints.file ?? 'wrangler.toml' }
  const from = files[f.call.program]
  if (!from || !dir || (f.hints.name && f.call.program !== 'vercel')) return found
  return staleBy(found, changedFirst(c, f, folderOf(dir, c.home, from) ?? ''), from)
}

async function hostNamed($: EngineInterface, c: Context, f: Finding, dir: string | null): Promise<Judged> {
  const program = f.call.program
  const env = f.hints.environment
  const file = async (name: string) => (dir ? readText($, folderOf(dir, c.home, name) ?? '') : '')
  // `fly deploy -c fly.production.toml`: the file the command names, never the folder's default beside it.
  const given = f.hints.file
  if (given !== undefined && !f.hints.name && (program === 'fly' || program === 'wrangler')) {
    const text = isUnreadWord(given) || /[$`]/.test(given) ? '' : await file(given)
    const key = program === 'fly' ? 'app' : 'name'
    const value = new RegExp(`^\\s*${key}\\s*=\\s*["']([^"']+)["']`, 'm').exec(text)?.[1] ?? (given.endsWith('.json') || given.endsWith('.jsonc') ? str((parseJson(text) as { name?: unknown } | undefined)?.name) : undefined)
    if (!value) return { finding: f, target: { label: program === 'fly' ? "a Fly.io app the cockpit couldn't work out" : "a Cloudflare worker the cockpit couldn't work out", safety: 'unknown', why: `${plain(given, 40)}, the file it names, can't be read or names none` } }
    const label = program === 'fly' ? `Fly.io app ${plain(value, 40)}` : `Cloudflare ${plain(value, 40)}${env ? `, environment ${plain(env, 30)}` : ''}`
    return { finding: f, target: { label, name: plain(value, 60), detail: `from ${plain(given, 40)}`, ...byName(program === 'wrangler' ? (env ?? value) : value) } }
  }
  const tomlValue = (text: string, key: string) => new RegExp(`^\\s*${key}\\s*=\\s*["']([^"']+)["']`, 'm').exec(text)?.[1]
  let label: string
  let name: string | undefined = f.hints.name
  let safety: Pick<Target, 'safety' | 'safeWord'>
  switch (program) {
    case 'vercel': {
      const linked = parseJson(await file('.vercel/project.json')) as { projectName?: unknown } | undefined
      const project = str(linked?.projectName)
      const of = project ? ` of ${plain(project, 40)}` : name ? ` of team ${plain(name, 40)}` : ''
      label = env === 'production' ? `the Vercel production environment${of}` : env ? `a Vercel ${plain(env, 30)}${of}` : `a Vercel environment the cockpit couldn't work out${of}`
      if (!env) return { finding: f, target: { label, safety: 'unknown', why: "it goes where the deployment it names went, which the command doesn't say" } }
      name = project ?? (env === 'production' ? 'production' : undefined)
      safety = byName(env)
      break
    }
    case 'netlify':
      label = `${env === 'production' ? 'the production site' : `a ${plain(env ?? 'draft', 30)} deploy`} on Netlify${name ? ` (${plain(name, 40)})` : ''}`
      safety = byName(env === 'production' ? 'production' : (env ?? 'draft'))
      break
    case 'fly':
      name ??= tomlValue(await file('fly.toml'), 'app')
      label = name ? `Fly.io app ${plain(name, 40)}` : "a Fly.io app the cockpit couldn't work out"
      safety = byName(name)
      break
    case 'wrangler': {
      name ??= tomlValue(await file('wrangler.toml'), 'name') ?? str((parseJson(await file('wrangler.json')) as { name?: unknown } | undefined)?.name)
      label = `Cloudflare ${name ? plain(name, 40) : "worker the cockpit couldn't work out"}${env ? `, environment ${plain(env, 30)}` : ''}`
      safety = byName(env ?? name)
      break
    }
    case 'terraform':
    case 'tofu': {
      // The workspace the command sets, alone: the shell may set TF_WORKSPACE,
      // which the cockpit can't see, over the folder's own.
      label = name ? `workspace ${plain(name, 40)}` : "a workspace the cockpit couldn't work out"
      if (!name) return { finding: f, target: { label, safety: 'unknown', why: 'no TF_WORKSPACE in the command, and the shell may set its own' } }
      safety = byName(name)
      break
    }
    case 'kubectl':
    case 'helm': {
      // Only a context the command names: the cluster otherwise comes from a
      // kubeconfig the shell picks (KUBECONFIG, mise), which the cockpit can't see.
      label = name ? `Kubernetes context ${plain(name, 60)}` : "a Kubernetes cluster the cockpit couldn't work out"
      if (!name) return { finding: f, target: { label, safety: 'unknown', why: 'no --context, and the kubeconfig the shell uses can\'t be read from here' } }
      safety = byName(name)
      break
    }
    default: {
      // An MCP tool's program is its own name, which has no noun here.
      const noun = HOST_NOUNS[program]
      const named = env ?? name
      label = named ? `${noun ? `${noun} ` : ''}${plain(named, 60)}` : noun ? `a ${noun} the cockpit couldn't work out` : UNKNOWN_LABEL.host!
      name = name ?? env
      safety = byName(named)
    }
  }
  if (safety.safety === 'unknown') return { finding: f, target: { label, safety: 'unknown', why: 'its flags and files don\'t name one' } }
  return { finding: f, target: { label, name: name ? plain(name, 60) : undefined, ...safety } }
}

// ── AWS ──

async function awsTarget(c: Context, f: Finding): Promise<Judged> {
  const record = f.call.isElsewhere || !isHere(c, f) ? undefined : await c.record()
  const fromRecord = record && 'vars' in record ? record.vars.AWS_PROFILE : undefined
  const profile = f.hints.name ?? fromRecord
  if (!profile) return unknownTarget(f, record && 'why' in record && record.why !== 'no session record' ? `no --profile, and ${record.why}` : 'no --profile, and no AWS_PROFILE recorded for this session')
  const name = plain(profile, 60)
  return { finding: f, target: { label: `AWS profile ${name}`, name, detail: f.hints.name ? undefined : 'from the session record', ...byName(name) } }
}
