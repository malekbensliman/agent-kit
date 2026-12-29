// The targets row fails closed: whatever went wrong reads as unknown, in red,
// and never as a row with nothing on it.
import { expect, test } from 'claude-code/testing'

import { askGcloud, askRecord, askRoot, computeTargets, firebaseProject, gcloudCore, readFile, readFirebase } from '../hooks/band/targets'
import { RECORD_PATH, assignments, ran, recordText, standIn } from './kit'

type Files = Record<string, string | Error>
type Run = (argv: readonly string[]) => ReturnType<typeof ran>['value'] | Error

// A stand-in for `$`: files by path (an Error is a file that can't be read),
// commands by argv, and the session s1 at /work/repo.
function engine(files: Files, run: Run = () => ran('', 1).value, env: Record<string, string> = {}) {
  return standIn({
    fs: {
      read: async (path: string) => {
        const file = files[path]
        if (file === undefined) throw new Error(`ENOENT: no such file or directory, open '${path}'`)
        if (file instanceof Error) throw file
        return file
      },
      exists: async (path: string) => files[path] !== undefined,
    },
    env: { get: async (name: string) => ({ HOME: '/home/me', ...env })[name] },
    session: { id: async () => 's1', cwd: async () => '/work/repo' },
    process: {
      run: async (argv: readonly string[]) => {
        const answer = run(argv)
        if (answer instanceof Error) throw answer
        return answer
      },
    },
  })
}

const STORE = '/home/me/.config/configstore/firebase-tools.json'
const RC = '/work/repo/.firebaserc'

test('a file that cannot be read is not a file that is not there', async () => {
  const $ = engine({ '/a': 'text', '/b': new Error('EACCES: permission denied'), '/c': new Error('EIO') })
  expect(await readFile($, '/a')).toEqual({ text: 'text' })
  expect(await readFile($, '/missing')).toBeNull()
  expect(await readFile($, '/b')).toEqual({ why: "can't read b: EACCES: permission denied" })
  // A reason that says neither: the file is there, so it couldn't be read.
  expect(await readFile($, '/c')).toEqual({ why: "can't read c: EIO" })
})

test('.firebaserc gives strings only; any other shape is a project not known', async () => {
  const cases: [string, unknown][] = [
    ['{"projects": {"default": "site-staging"}}', { project: 'site-staging' }],
    ['{"projects": {}}', null],
    ['{}', null],
    ['{"projects": {"default": ["a"]}}', { why: ".firebaserc's default project isn't a name" }],
    ['{"projects": {"default": 7}}', { why: ".firebaserc's default project isn't a name" }],
    ['{"projects": {"default": {"id": "x"}}}', { why: ".firebaserc's default project isn't a name" }],
    ['{"projects": {"default": null}}', { why: ".firebaserc's default project isn't a name" }],
    ['{"projects": "x"}', { why: '.firebaserc names its projects in a shape firebase-tools does not write' }],
    ['{"projects": ["x"]}', { why: '.firebaserc names its projects in a shape firebase-tools does not write' }],
    ['{"projects": null}', { why: '.firebaserc names its projects in a shape firebase-tools does not write' }],
    ['[1, 2]', { why: ".firebaserc isn't JSON firebase-tools could read" }],
    ['not json', { why: ".firebaserc isn't JSON firebase-tools could read" }],
    ['"just a string"', { why: ".firebaserc isn't JSON firebase-tools could read" }],
    // A prototype's key is never read as the file's own: here it is the only alias, and no name.
    ['{"projects": {"__proto__": {"default": "evil"}}}', { why: ".firebaserc's alias __proto__ isn't a name" }],
    // With no default and none active, the only alias is the project.
    ['{"projects": {"staging": "site-staging"}}', { project: 'site-staging' }],
    ['{"projects": {"staging": "site-staging", "prod": "site-live"}}', null],
    ['{"projects": {"prod": 7}}', { why: ".firebaserc's alias prod isn't a name" }],
    [`{"projects": {"default": "${'p'.repeat(200)}"}}`, { why: '.firebaserc names a project longer than any project name' }],
  ]
  for (const [rc, reading] of cases) {
    expect([rc.slice(0, 40), await readFirebase(engine({ [RC]: rc }), '/work/repo', '/work/repo')]).toEqual([rc.slice(0, 40), reading])
  }
})

test("firebase-tools' active alias wins, its own shape checked too", async () => {
  const rc = '{"projects": {"default": "site-staging", "prod": "site-live", "self": "self"}}'
  const store = (actives: unknown) => JSON.stringify({ activeProjects: actives })
  const at = async (files: Files, env?: Record<string, string>) => readFirebase(engine({ '/work/repo/firebase.json': '{}', [RC]: rc, ...files }, undefined, env), '/work/repo/apps/web')
  expect(await at({ [STORE]: store({ '/work/repo': 'prod' }) })).toEqual({ project: 'site-live' })
  // An alias that points at itself is a project of that name; no loop.
  expect(await at({ [STORE]: store({ '/work/repo': 'self' }) })).toEqual({ project: 'self' })
  // A name that is no alias is a project itself.
  expect(await at({ [STORE]: store({ '/work/repo': 'other-project' }) })).toEqual({ project: 'other-project' })
  expect(await at({ [STORE]: store({ '/elsewhere': 'prod' }) })).toEqual({ project: 'site-staging' })
  // Looked up from the project's folder upward, an empty name being none.
  expect(await at({ [STORE]: store({ '/work': 'prod' }) })).toEqual({ project: 'site-live' })
  expect(await at({ [STORE]: store({ '/work/repo': '', '/work': 'prod' }) })).toEqual({ project: 'site-live' })
  expect(await at({ [STORE]: store({ '/work/repo': '' }) })).toEqual({ project: 'site-staging' })
  expect(await at({ [STORE]: '{"activeProjects": null}' })).toEqual({ project: 'site-staging' })
  expect(await at({ [STORE]: store({ '/work/repo': 5 }) })).toEqual({ why: "firebase-tools' active project for this folder isn't a name" })
  expect(await at({ [STORE]: store('x') })).toEqual({ why: "firebase-tools' settings hold active projects in a shape it does not write" })
  expect(await at({ [STORE]: '{' })).toEqual({ why: "firebase-tools' settings aren't JSON it could read" })
  expect(await at({ [STORE]: new Error('EACCES') })).toEqual({ why: "firebase-tools' own settings: can't read firebase-tools.json: EACCES" })
  // XDG_CONFIG_HOME moves the store, as configstore reads it.
  expect(await at({ '/cfg/configstore/firebase-tools.json': store({ '/work/repo': 'prod' }) }, { XDG_CONFIG_HOME: '/cfg' })).toEqual({ project: 'site-live' })
  // An unreadable .firebaserc is not none.
  expect(await readFirebase(engine({ [RC]: new Error('EACCES') }), '/work/repo', '/work/repo')).toEqual({ why: "can't read .firebaserc: EACCES" })
})

// As firebase-tools finds it (src/detectProjectRoot.ts, src/rc.ts,
// src/command.ts): the .firebaserc beside the nearest firebase.json, or the
// folder's own where none is above; never a nearer one left in a subfolder.
test('.firebaserc is the one beside the nearest firebase.json, as a deploy reads it', async () => {
  const rc = (projects: Record<string, unknown>) => JSON.stringify({ projects })
  const active = (actives: Record<string, unknown>) => JSON.stringify({ activeProjects: actives })
  const PROD = rc({ default: 'acme-prod' })
  const STAGING = rc({ default: 'acme-staging' })
  const cases: [string, Files, string, string | null][] = [
    ['from the folder', { '/r/firebase.json': '{}', '/r/.firebaserc': PROD }, '/r', 'acme-prod'],
    ['from a subfolder', { '/r/firebase.json': '{}', '/r/.firebaserc': PROD }, '/r/web/src', 'acme-prod'],
    ['a .firebaserc left in a subfolder', { '/r/firebase.json': '{}', '/r/.firebaserc': PROD, '/r/web/.firebaserc': STAGING }, '/r/web', 'acme-prod'],
    ['a subfolder with both files', { '/r/firebase.json': '{}', '/r/.firebaserc': PROD, '/r/web/firebase.json': '{}', '/r/web/.firebaserc': STAGING }, '/r/web', 'acme-staging'],
    ['a firebase.json and no .firebaserc beside it', { '/r/firebase.json': '{}', '/r/.firebaserc': PROD, '/r/web/firebase.json': '{}' }, '/r/web', null],
    ['no firebase.json, a .firebaserc above', { '/r/.firebaserc': PROD }, '/r/web', null],
    ['no firebase.json, the folder its own', { '/r/web/.firebaserc': STAGING }, '/r/web', 'acme-staging'],
    ['one alias and no default', { '/r/firebase.json': '{}', '/r/.firebaserc': rc({ production: 'acme-prod' }) }, '/r', 'acme-prod'],
    ['two aliases and no default', { '/r/firebase.json': '{}', '/r/.firebaserc': rc({ a: 'acme-a', b: 'acme-b' }) }, '/r', null],
    ['an active alias, from a subfolder', { '/r/firebase.json': '{}', '/r/.firebaserc': rc({ staging: 'acme-staging', prod: 'acme-prod', default: 'acme-staging' }), [STORE]: active({ '/r': 'prod' }) }, '/r/web', 'acme-prod'],
    ['active for a folder above the project', { '/w/r/firebase.json': '{}', '/w/r/.firebaserc': STAGING, [STORE]: active({ '/w': 'acme-prod' }) }, '/w/r', 'acme-prod'],
    ['active for a subfolder that is not the project', { '/r/firebase.json': '{}', '/r/.firebaserc': PROD, [STORE]: active({ '/r/web': 'acme-staging' }) }, '/r/web', 'acme-prod'],
    ['active, and no .firebaserc at all', { '/r/firebase.json': '{}', [STORE]: active({ '/r': 'acme-prod' }) }, '/r', 'acme-prod'],
    ['a firebase.json that cannot be read is there', { '/r/firebase.json': new Error('EACCES'), '/r/.firebaserc': PROD, '/r/web/.firebaserc': STAGING }, '/r/web', 'acme-prod'],
  ]
  for (const [what, files, cwd, want] of cases) {
    const reading = await readFirebase(engine(files), cwd)
    expect([what, reading === null ? null : 'project' in reading ? reading.project : reading.why]).toEqual([what, want])
  }
  // The wrapper others call answers strings only.
  expect(await firebaseProject(engine({ [RC]: '{"projects": {"default": ["x"]}}' }), '/work/repo', '/work/repo')).toBeUndefined()
  expect(await firebaseProject(engine({ [RC]: '{"projects": {"default": "site-dev"}}' }), '/work/repo', '/work/repo')).toBe('site-dev')
})

test("the session's record: there, not there, or not readable", async () => {
  const text = recordText({ CLOUDSDK_CORE_PROJECT: 'kiosk-staging' }, 'localhost')
  expect(await askRecord(engine({ [RECORD_PATH]: text }))).toEqual({ record: { vars: { CLOUDSDK_CORE_PROJECT: 'kiosk-staging' }, dbHost: 'localhost', dir: '/work/repo' } })
  expect(await askRecord(engine({}))).toBeNull()
  expect(await askRecord(engine({ [RECORD_PATH]: new Error('EACCES') }))).toEqual({ why: "the session's record: can't read s1: EACCES" })
  // A record cut short or written over says nothing for sure.
  for (const text of ['CLOUDSDK_CORE_PROJECT=kiosk-st', '=\n==\n=x\n', '\u0000\u0001\n']) {
    expect(await askRecord(engine({ [RECORD_PATH]: text }))).toEqual({ why: "the session's record isn't one folder-env.sh wrote whole" })
  }
})

test('gcloud missing, slow, failing or odd is no answer, and says why', async () => {
  const record = { vars: { CLOUDSDK_CORE_PROJECT: 'kiosk-staging' }, dbHost: '', dir: '/work/repo' }
  const gcloud = (answer: ReturnType<Run>) => engine({}, () => answer)
  expect(await askGcloud(gcloud(ran('{"core": {"project": "kiosk-staging", "account": "me@kiosk.io"}}').value), '/work/repo', record)).toEqual({ project: 'kiosk-staging', account: 'me@kiosk.io' })
  expect(await askGcloud(gcloud(ran('', 127, 'env: gcloud: No such file or directory').value), '/work/repo', record)).toEqual({ why: "gcloud isn't installed", isMissing: true })
  expect(await askGcloud(gcloud(new Error('timed out after 15000 ms')), '/work/repo', record)).toEqual({ why: 'gcloud gave no answer: timed out after 15000 ms', isMissing: false })
  expect(await askGcloud(gcloud(ran('', 1, 'ERROR: (gcloud) bad config').value), '/work/repo', record)).toEqual({ why: 'gcloud gave no answer: ERROR: (gcloud) bad config', isMissing: false })
  expect(await askGcloud(gcloud(ran('Updates are available').value), '/work/repo', record)).toEqual({ why: "gcloud answered something that isn't its config", isMissing: false })
  expect(await askGcloud(gcloud(ran('{"core": {"project": ["x"]}}').value), '/work/repo', record)).toEqual({ why: "gcloud's project or account isn't a name", isMissing: false })
  expect(await askGcloud(gcloud(ran('{"core": "x"}').value), '/work/repo', record)).toEqual({ why: "gcloud's config has no core section it could read", isMissing: false })
  expect(await askGcloud(gcloud(ran('{"core": {}}').value), '/work/repo', record)).toEqual({})
  // The wrapper others call answers strings only, or nothing.
  expect(await gcloudCore(gcloud(ran('{"core": {"project": 5}}').value), '/work/repo', record)).toBeUndefined()
  // A reason never carries a secret the command printed.
  const leaky = await askGcloud(gcloud(ran('', 1, 'bad url https://me:hunter2@x.io').value), '/work/repo', record)
  expect('why' in leaky && leaky.why).toBe('gcloud gave no answer: bad url https://me:…@x.io')
})

test("git failing because this isn't a repository is an answer; failing any other way is not", async () => {
  expect(await askRoot(engine({}, () => ran('/work/repo\n').value), '/work/repo')).toEqual({ root: '/work/repo' })
  expect(await askRoot(engine({}, () => ran('', 128, 'fatal: not a git repository (or any of the parent directories): .git').value), '/tmp')).toEqual({ root: '' })
  expect(await askRoot(engine({}, () => new Error('spawn git ENOENT')), '/tmp')).toEqual({ why: 'git gave no answer: spawn git ENOENT' })
  expect(await askRoot(engine({}, () => ran('').value), '/tmp')).toEqual({ why: 'git gave no answer: an empty one' })
})

// A whole reading, each part answered as given.
type World = { git?: 'repo' | 'none' | 'broken'; gcloud?: 'ok' | 'missing' | 'fail'; mise?: 'ok' | 'refused' | 'missing' | 'slow'; files?: Files }
function world(w: World) {
  return engine(w.files ?? {}, argv => {
    const cmd = argv.join(' ')
    if (cmd === 'git rev-parse --show-toplevel') return w.git === 'none' ? ran('', 128, 'fatal: not a git repository').value : w.git === 'broken' ? new Error('spawn git EACCES') : ran('/work/repo\n').value
    if (argv[0] === 'sh') return w.mise === 'missing' ? ran('missing\n').value : w.mise === 'slow' ? new Error('timed out after 5000 ms') : ran('').value
    if (argv[0] === 'mise') return w.mise === 'refused' ? ran('', 1, 'mise ERROR not trusted').value : w.mise === 'missing' ? new Error('spawn mise ENOENT') : w.mise === 'slow' ? new Error('timed out after 10000 ms') : ran('').value
    if (argv[0] === 'env' && argv.includes('gcloud')) {
      if (w.gcloud === 'missing') return ran('', 127, 'env: gcloud: No such file or directory').value
      if (w.gcloud === 'fail') return ran('', 1, 'ERROR: no credentials').value
      const set = assignments(argv)
      return ran(JSON.stringify({ core: { project: set.CLOUDSDK_CORE_PROJECT, account: set.CLOUDSDK_CORE_ACCOUNT } })).value
    }
    return ran('', 1).value
  })
}
const RECORDED = { [RECORD_PATH]: recordText({ CLOUDSDK_CORE_PROJECT: 'kiosk-staging', AWS_PROFILE: 'acme-prod' }, 'localhost') }
const shown = (segs: { label: string; value: string; isSafe: boolean }[]) => segs.map(s => `${s.label} ${s.value}${s.isSafe ? '' : ' ✕'}`)

test('the targets row, as each reading goes', async () => {
  expect(shown(await computeTargets(world({ files: RECORDED }), '/work/repo'))).toEqual(['GCP kiosk-staging', 'AWS acme-prod ✕', 'DB localhost'])
  // Outside a repository the session still has a record.
  expect(shown(await computeTargets(world({ git: 'none', files: RECORDED }), '/tmp/scratch'))).toEqual(['GCP kiosk-staging', 'AWS acme-prod ✕', 'DB localhost', 'from repo'])
  // git failing another way: the record's targets show, and Firebase needs no git.
  expect(shown(await computeTargets(world({ git: 'broken', files: { ...RECORDED, [RC]: '{"projects": {"default": "site-dev"}}' } }), '/work/repo'))).toEqual(['GCP kiosk-staging', 'Firebase site-dev', 'AWS acme-prod ✕', 'DB localhost'])
  expect(shown(await computeTargets(world({ files: { ...RECORDED, [RC]: '{"projects": [1]}' } }), '/work/repo'))).toContain('Firebase unknown ✕')
  expect(shown(await computeTargets(world({ files: { ...RECORDED, [RC]: new Error('EACCES') } }), '/work/repo'))).toContain('Firebase unknown ✕')
  expect(shown(await computeTargets(world({ gcloud: 'fail', files: RECORDED }), '/work/repo'))[0]).toBe('GCP unknown ✕')
  expect(shown(await computeTargets(world({ mise: 'refused', files: RECORDED }), '/work/repo'))[0]).toBe('mise refused ✕')
  expect(shown(await computeTargets(world({ mise: 'slow', files: RECORDED }), '/work/repo'))[0]).toBe('mise unknown ✕')
  expect(shown(await computeTargets(world({ mise: 'missing', files: RECORDED }), '/work/repo'))[0]).toBe('GCP kiosk-staging')
  expect(shown(await computeTargets(world({}), '/work/repo'))).toEqual(['env unrecorded ✕'])
  // Without mise nothing records, and that is no fault: a note, not a warning. No answer about mise is no proof.
  expect(await computeTargets(world({ mise: 'missing' }), '/work/repo')).toEqual([
    { label: 'env', value: 'unrecorded', isSafe: true, isNote: true, why: "nothing records what commands start with: that takes mise, which isn't installed" },
  ])
  expect(shown(await computeTargets(world({ mise: 'slow' }), '/work/repo'))).toEqual(['env unrecorded ✕'])
  // A record that can't be read stays a warning, mise or not.
  expect(shown(await computeTargets(world({ mise: 'missing', files: { [RECORD_PATH]: new Error('EACCES') } }), '/work/repo'))).toEqual(['targets unknown ✕'])
  expect(shown(await computeTargets(world({ files: { [RECORD_PATH]: new Error('EACCES') } }), '/work/repo'))).toEqual(['targets unknown ✕'])
})

test("with gcloud missing, the record's own project is still what the commands started with", async () => {
  const segs = await computeTargets(world({ gcloud: 'missing', files: RECORDED }), '/work/repo')
  expect(segs[0]).toEqual({ label: 'GCP', value: 'kiosk-staging', isSafe: true, why: "from the session's record: gcloud isn't installed to read it" })
  // A config's name alone can't be read without gcloud.
  const named = { [RECORD_PATH]: recordText({ CLOUDSDK_ACTIVE_CONFIG_NAME: 'work' }, '') }
  expect(shown(await computeTargets(world({ gcloud: 'missing', files: named }), '/work/repo'))).toEqual(['GCP unknown ✕'])
  // Nothing about GCP in the record, and no gcloud: no GCP target at all.
  const none = { [RECORD_PATH]: recordText({ AWS_PROFILE: 'dev' }, '') }
  expect(shown(await computeTargets(world({ gcloud: 'missing', files: none }), '/work/repo'))).toEqual(['AWS dev'])
})

test('with no state home nothing is read for the record, and the row says env unrecorded', async () => {
  const read: string[] = []
  const files = new Proxy({ '/folder-env/sessions/s1': recordText({ CLOUDSDK_CORE_PROJECT: 'kiosk-prod' }, 'prod-db') } as Files, {
    get: (target, path: string) => (read.push(path), target[path]),
  })
  const run = (argv: readonly string[]) => (argv.join(' ') === 'git rev-parse --show-toplevel' ? ran('/work/repo\n').value : ran('').value)
  // No HOME and no XDG_STATE_HOME: the shared stateHome() answers ''.
  for (const env of [{ HOME: undefined }, { HOME: '', XDG_STATE_HOME: '' }, { HOME: 'relative/home', XDG_STATE_HOME: '../state' }]) {
    read.length = 0
    const $ = engine(files, run, env as Record<string, string>)
    expect(await askRecord($)).toBeNull()
    expect(shown(await computeTargets($, '/work/repo'))).toEqual(['env unrecorded ✕'])
    expect(read.filter(path => path.includes('folder-env'))).toEqual([])
  }
})
