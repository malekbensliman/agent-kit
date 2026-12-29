// Where the session's commands go: read back from the session's own record and
// from the folder's .firebaserc. The Services tab takes its account from here,
// and the gate its idea of what a command targets.
//
// Nothing that failed may look like nothing there. Each reading says which of
// three it is: an answer, an answer that there is none, or no answer and why.
import type { EngineInterface } from 'claude-code'

import type { Segment } from '../../types'
import { gcloudArgv, mask, parseRecord, plain, segments } from '../model'
import type { Resolved, SessionRecord } from '../model'
import { ask, parseJson, stateHome } from '../shared/engine'

// What a command said on its way out, as one clean line.
const inWords = (text: string) => plain(mask(text.split('\n').find(line => line.trim()) ?? ''), 120)

/** A file's text; `null` when it isn't there; or why it couldn't be read. */
export type FileReading = { text: string } | null | { why: string }

const isMissing = (why: string) => /ENOENT|no such file|not found|does not exist/i.test(why)

/** A file that can't be read is not a file that isn't there: this tells the two apart. */
export async function readFile($: EngineInterface, path: string): Promise<FileReading> {
  try {
    return { text: String(await $.fs.read(path)) }
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error)
    if (isMissing(why)) return null
    // The error said neither: ask whether the file is there at all.
    const isThere = await $.fs.exists(path).catch(() => true)
    return isThere ? { why: `can't read ${plain(path.slice(path.lastIndexOf('/') + 1), 60)}: ${inWords(why) || 'no reason given'}` } : null
  }
}

const isPlainObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** An own string property, or undefined: no prototype's, no number, no object. */
const ownString = (record: Record<string, unknown>, key: string): string | undefined =>
  Object.hasOwn(record, key) && typeof record[key] === 'string' ? (record[key] as string) : undefined

// A project id is at most 30 characters; anything longer than this is not one.
const MAX_NAME = 128

/** Firebase's project for a folder: a name, none, or why it can't be known. */
export type FirebaseReading = { project: string } | null | { why: string }

/**
 * Firebase's project for a folder, as a bare `firebase deploy` there finds it
 * (firebase-tools' src/detectProjectRoot.ts, src/rc.ts and src/command.ts):
 * its project folder is the nearest one upward that holds a firebase.json,
 * else the folder itself, and the `.firebaserc` beside it is the one read,
 * never one nearer. Then firebase-tools' active project for that folder or
 * one above it, looked up among the aliases; with none active, a single alias,
 * else `default`. Only strings count: an array, a number or an object where a
 * name should be is a file that can't be read as firebase-tools writes it.
 * `bound` is no limit: firebase-tools looks up to the top, so this does too.
 */
export async function readFirebase($: EngineInterface, cwd: string, bound?: string): Promise<FirebaseReading> {
  void bound
  const here = cwd.replace(/\/+$/, '') || '/'
  const up = (dir: string) => dir.slice(0, dir.lastIndexOf('/')) || '/'
  const inside = (dir: string, name: string) => `${dir === '/' ? '' : dir}/${name}`
  let root = here
  for (let dir = here; ; dir = up(dir)) {
    // A firebase.json that can't be read is there all the same.
    if (await readFile($, inside(dir, 'firebase.json'))) {
      root = dir
      break
    }
    if (dir === '/') break
  }
  const file = await readFile($, inside(root, '.firebaserc'))
  if (file && 'why' in file) return file
  return firebaseFrom($, file?.text, root)
}

async function firebaseFrom($: EngineInterface, text: string | undefined, root: string): Promise<FirebaseReading> {
  let projects: Record<string, unknown> = {}
  if (text !== undefined) {
    const rc = parseJson(text)
    if (!isPlainObject(rc)) return { why: ".firebaserc isn't JSON firebase-tools could read" }
    const listed = Object.hasOwn(rc, 'projects') ? rc.projects : {}
    if (!isPlainObject(listed)) return { why: '.firebaserc names its projects in a shape firebase-tools does not write' }
    projects = listed
  }
  const home = (await $.env.get('XDG_CONFIG_HOME')) || `${await $.env.get('HOME')}/.config`
  const store = await readFile($, `${home}/configstore/firebase-tools.json`)
  if (store && 'why' in store) return { why: `firebase-tools' own settings: ${store.why}` }
  let active: string | undefined
  if (store) {
    const parsed = parseJson(store.text)
    if (!isPlainObject(parsed)) return { why: "firebase-tools' settings aren't JSON it could read" }
    // As firebase-tools reads it: none at all is none.
    const actives = Object.hasOwn(parsed, 'activeProjects') && parsed.activeProjects !== null ? parsed.activeProjects : {}
    if (!isPlainObject(actives)) return { why: "firebase-tools' settings hold active projects in a shape it does not write" }
    // From the project's folder upward, the first folder with an active name.
    for (let at = root; ; at = at.slice(0, at.lastIndexOf('/')) || '/') {
      if (Object.hasOwn(actives, at)) {
        const value = actives[at]
        if (typeof value !== 'string') return { why: "firebase-tools' active project for this folder isn't a name" }
        // An empty name is none: the default applies.
        if (value) {
          active = value
          break
        }
      }
      if (at === '/') break
    }
  }
  const aliases = Object.keys(projects)
  // An alias names a project; a name that is no alias is a project itself.
  // With none active, firebase-tools takes the only alias, else `default`.
  const key = active ?? (aliases.length === 1 ? aliases[0] : Object.hasOwn(projects, 'default') ? 'default' : undefined)
  if (key !== undefined && Object.hasOwn(projects, key) && ownString(projects, key) === undefined) {
    return { why: key === 'default' ? ".firebaserc's default project isn't a name" : `.firebaserc's alias ${key.slice(0, 40)} isn't a name` }
  }
  const name = key === undefined ? undefined : (ownString(projects, key) ?? active)
  if (name === undefined || name === '') return null
  if (name.length > MAX_NAME) return { why: '.firebaserc names a project longer than any project name' }
  return { project: name }
}

/** .firebaserc's project for the folder, or undefined when there is none or it can't be known. */
export async function firebaseProject($: EngineInterface, cwd: string, root: string): Promise<string | undefined> {
  const reading = await readFirebase($, cwd, root).catch(() => null)
  return reading && 'project' in reading ? reading.project : undefined
}

/** The session's record: what its Bash commands started with, none yet, or why it can't be read. */
export type RecordReading = { record: SessionRecord } | null | { why: string }

export async function askRecord($: EngineInterface): Promise<RecordReading> {
  // With no home folder known there is no record to read: a path built on
  // nothing would start at the root of the disk.
  const home = await stateHome($)
  if (!home) return null
  const file = await readFile($, `${home}/folder-env/sessions/${await $.session.id()}`)
  if (!file) return null
  if ('why' in file) return { why: `the session's record: ${file.why}` }
  if (!file.text) return null
  // folder-env.sh ends every record with its DB_HOST= and DIR= lines: one with
  // neither was cut short or written over, and says nothing for sure.
  if (!/^(?:DB_HOST|DIR)=/m.test(file.text)) return { why: "the session's record isn't one folder-env.sh wrote whole" }
  return { record: parseRecord(file.text) }
}

/** What the session's Bash commands started with, or undefined while none has recorded it (model.ts names the contract). */
export async function readRecord($: EngineInterface): Promise<SessionRecord | undefined> {
  const reading = await askRecord($).catch(() => null)
  return reading && 'record' in reading ? reading.record : undefined
}

/** gcloud's reading of the record: its project and account, or why there is none; `isMissing` when gcloud isn't installed. */
export type GcloudReading = { project?: string; account?: string } | { why: string; isMissing: boolean }

export async function askGcloud($: EngineInterface, cwd: string, record: SessionRecord): Promise<GcloudReading> {
  let r: Awaited<ReturnType<EngineInterface['process']['run']>>
  try {
    r = await $.process.run(gcloudArgv(record.vars), { cwd, timeoutMs: 15_000 })
  } catch (error) {
    // `env` couldn't start, or gcloud was still running at its limit.
    return { why: `gcloud gave no answer: ${inWords(error instanceof Error ? error.message : String(error)) || 'no reason given'}`, isMissing: false }
  }
  // `env` says 127 when the command it was to run isn't there.
  if (r.exitCode === 127) return { why: "gcloud isn't installed", isMissing: true }
  if (r.exitCode !== 0) return { why: `gcloud gave no answer: ${inWords(r.stderr) || `it exited with ${r.exitCode}`}`, isMissing: false }
  const listed = parseJson(r.stdout)
  if (!isPlainObject(listed)) return { why: "gcloud answered something that isn't its config", isMissing: false }
  const core = Object.hasOwn(listed, 'core') ? listed.core : {}
  if (!isPlainObject(core)) return { why: "gcloud's config has no core section it could read", isMissing: false }
  const project = Object.hasOwn(core, 'project') ? core.project : undefined
  const account = Object.hasOwn(core, 'account') ? core.account : undefined
  if ((project !== undefined && typeof project !== 'string') || (account !== undefined && typeof account !== 'string')) {
    return { why: "gcloud's project or account isn't a name", isMissing: false }
  }
  if ((project?.length ?? 0) > MAX_NAME || (account?.length ?? 0) > MAX_NAME) return { why: 'gcloud named a project longer than any project name', isMissing: false }
  return { ...(project ? { project } : {}), ...(account ? { account } : {}) }
}

/** The project and account gcloud reads from the record's own values; strings only, undefined when gcloud gave no answer. */
export async function gcloudCore($: EngineInterface, cwd: string, record: SessionRecord): Promise<{ project?: string; account?: string } | undefined> {
  const reading = await askGcloud($, cwd, record)
  return 'why' in reading ? undefined : reading
}

const GCP_VARS = ['CLOUDSDK_CORE_PROJECT', 'GOOGLE_CLOUD_PROJECT', 'GCLOUD_PROJECT'] as const

/** Whether the record says a GCP target is in play: any of its variables, a config's name or an account. */
const hasGcp = (record: SessionRecord) => Object.keys(record.vars).some(name => name.startsWith('CLOUDSDK_') || (GCP_VARS as readonly string[]).includes(name))

// mise refuses an untrusted config without failing the line before each
// command, so ask it plainly in the recorded folder. No mise is no refusal;
// a timeout is no answer at all.
async function askMise($: EngineInterface, dir: string): Promise<{ isOk: boolean } | { why: string }> {
  try {
    const r = await $.process.run(['mise', 'env'], { cwd: dir, timeoutMs: 10_000 })
    return { isOk: r.exitCode === 0 || r.exitCode === 127 }
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error)
    if (/ENOENT|not found|No such file/i.test(why)) return { isOk: true }
    return { why: `mise gave no answer: ${inWords(why) || 'no reason given'}` }
  }
}

// Whether mise is installed, asked of the shell: mise itself might read a config
// or look for updates. Only the word counts: a command that failed is no proof
// that mise is missing, so then the row goes on saying in red that the record is.
async function hasMise($: EngineInterface): Promise<boolean> {
  const r = await $.process.run(['sh', '-c', 'command -v mise >/dev/null || echo missing'], { cwd: '/', timeoutMs: 5_000 }).catch(() => undefined)
  return r?.stdout.trim() !== 'missing'
}

/** Where the folder's repository starts; '' outside one; or why git couldn't say. */
export async function askRoot($: EngineInterface, cwd: string): Promise<{ root: string } | { why: string }> {
  const answer = await ask($, cwd, ['git', 'rev-parse', '--show-toplevel'])
  if (answer.isOk) return answer.stdout.trim() ? { root: answer.stdout.trim() } : { why: 'git gave no answer: an empty one' }
  // Not being in a repository is an answer.
  if (/not a git repository/i.test(answer.why)) return { root: '' }
  return { why: `git gave no answer: ${answer.why}` }
}

// The targets row from the session's own record: what its commands started
// with, read back through gcloud with exactly those values. Outside a
// repository the record still holds the session's targets.
export async function computeTargets($: EngineInterface, cwd: string): Promise<Segment[]> {
  // Firebase's own folder rule needs no repository: firebase-tools never asks git.
  const [rooted, firebase, recording] = await Promise.all([askRoot($, cwd), readFirebase($, cwd), askRecord($)])
  // The repository says only whether the record came from a folder elsewhere;
  // with git failing that is judged from the folder itself.
  const root = 'root' in rooted ? rooted.root : ''
  const firebaseWhy = firebase && 'why' in firebase ? firebase.why : undefined
  const site = firebase && 'project' in firebase ? firebase.project : undefined
  const base = root || cwd
  if (recording && 'why' in recording) return segments({ recordWhy: recording.why, firebaseWhy }, site, base)
  if (!recording) return segments({ recorded: false, hasMise: await hasMise($), firebaseWhy }, site, base)
  const record = recording.record
  const [mise, gcloud] = await Promise.all([record.dir ? askMise($, record.dir) : { isOk: true }, askGcloud($, base, record)])
  const resolved: Resolved = {
    recorded: true,
    awsProfile: record.vars.AWS_PROFILE,
    dbHost: record.dbHost,
    dir: record.dir,
    firebaseWhy,
    ...('isOk' in mise ? { miseOk: mise.isOk } : { miseWhy: mise.why }),
  }
  if (!('why' in gcloud)) return segments({ ...resolved, gcpProject: gcloud.project, gcpAccount: gcloud.account }, site, base)
  // gcloud isn't installed: the record's own project is still what the
  // commands started with.
  const own = GCP_VARS.map(name => record.vars[name]).find(Boolean)
  if (gcloud.isMissing && own) return segments({ ...resolved, gcpProject: own, gcpWhy: "from the session's record: gcloud isn't installed to read it" }, site, base)
  if (gcloud.isMissing && !hasGcp(record)) return segments(resolved, site, base)
  return segments({ ...resolved, gcpWhy: gcloud.why }, site, base)
}
