// The Services tab mounted on each surface, against a world that answers as
// Google's APIs, gh and vercel do (shapes from their references), with the
// session record and gcloud's reading of it from the kit. Every credential
// here is made up and put together as the test runs.
import { expect, mock, test } from 'claude-code/testing'
import type { Engine, TestBody } from 'claude-code/testing'

import { commandOf, googleSendOf, isHealthUrl } from '../hooks/services/sends'
import { BAND, RECORD_PATH, SURFACES, gcloudConfig, isRecordedGcloud, ran, recordText, sidebar, tab, turnedTo } from './kit'

type On = Parameters<TestBody>[1]

const T0 = Date.parse('2026-12-24T18:30:00Z')
const at = (minutesAgo: number) => new Date(T0 - minutesAgo * 60_000).toISOString()
const P = 'kiosk-staging'
const BACKEND = `projects/${P}/locations/us-central1/backends/web`
const TOKEN = 'ya29' + '.' + 'c'.repeat(48)
const PANE = 'cockpit-services'

const RECORD = recordText({ CLOUDSDK_CORE_PROJECT: P, CLOUDSDK_CORE_ACCOUNT: 'me@kiosk.io' }, 'localhost', '/work/repo')

// ── what each provider answers ──

const GOOGLE: Record<string, unknown> = {
  [`/v1/projects/${P}/locations/-/backends`]: { backends: [{ name: BACKEND, uri: `https://web--${P}.us-central1.hosted.app` }] },
  [`/v1/${BACKEND}/rollouts`]: { rollouts: [{ name: `${BACKEND}/rollouts/r3`, state: 'PENDING_BUILD', build: `${BACKEND}/builds/b3`, createTime: at(2), updateTime: at(1) }] },
  [`/v1/${BACKEND}/builds/b3`]: { name: `${BACKEND}/builds/b3`, state: 'BUILDING', source: { codebase: { displayName: 'a1b2c3d4' } } },
  [`/v1/${BACKEND}/traffic`]: { current: { splits: [{ build: `${BACKEND}/builds/b2`, percent: 100 }] } },
  [`/apis/serving.knative.dev/v1/namespaces/${P}/services`]: { kind: 'ServiceList', items: [{ metadata: { name: 'api', labels: { 'cloud.googleapis.com/location': 'us-central1' } } }] },
  [`/v2/projects/${P}/locations/us-central1/services`]: {
    services: [
      {
        name: `projects/${P}/locations/us-central1/services/api`,
        uri: 'https://api-7hq2c5x3ka-uc.a.run.app',
        terminalCondition: { type: 'Ready', state: 'CONDITION_SUCCEEDED' },
        latestReadyRevision: `projects/${P}/locations/us-central1/services/api/revisions/api-00042-xyz`,
        updateTime: at(60),
      },
    ],
  },
  [`/v2/projects/${P}/locations/-/functions`]: {
    functions: [
      { name: `projects/${P}/locations/us-central1/functions/nightlyReport`, state: 'ACTIVE', updateTime: at(2000), serviceConfig: { uri: 'https://nightlyreport-7hq2c5x3ka-uc.a.run.app' } },
      {
        name: `projects/${P}/locations/us-central1/functions/onUserCreate`,
        state: 'FAILED',
        updateTime: at(12),
        eventTrigger: { eventType: 'google.cloud.firestore.document.v1.created' },
        stateMessages: [{ severity: 'ERROR', type: 'BuildFailed', message: 'Build failed: npm ERR! Missing script: "build"' }],
      },
    ],
  },
  [`/v1/projects/${P}/locations/us-central1/jobs`]: {
    jobs: [{ schedule: 'every day 02:00', state: 'ENABLED', scheduleTime: new Date(T0 + 7.5 * 3600_000).toISOString(), httpTarget: { uri: 'https://nightlyreport-7hq2c5x3ka-uc.a.run.app' }, status: {} }],
  },
  [`/v1beta1/projects/${P}/sites`]: { sites: [{ name: `projects/${P}/sites/${P}`, defaultUrl: `https://${P}.web.app` }] },
  [`/v1beta1/projects/${P}/sites/${P}/channels`]: {
    channels: [{ name: `projects/${P}/sites/${P}/channels/live`, url: `https://${P}.web.app`, release: { version: { name: `sites/${P}/versions/3f2a9c1b7d` }, type: 'DEPLOY', releaseTime: at(900) } }],
  },
}

const RUN = {
  attempt: 1,
  conclusion: 'failure',
  createdAt: at(30),
  databaseId: 51692668090,
  event: 'pull_request',
  headBranch: 'band',
  headSha: '0123456789abcdef0123456789abcdef01234567',
  name: 'CI',
  startedAt: at(30),
  status: 'completed',
  updatedAt: at(28),
  url: 'https://github.com/malekbensliman/agent-kit/actions/runs/51692668090',
  workflowName: 'CI',
  headRepository: 'stranger/agent-kit',
  repository: 'malekbensliman/agent-kit',
}

const JOBS = { jobs: [{ name: 'Validate and test', status: 'completed', conclusion: 'failure', steps: [{ name: 'Run the tests', status: 'completed', conclusion: 'failure' }] }] }

// The runs list, as the table runs it: GitHub's REST answer through gh api, for the folder's own repository.
const REPO = 'malekbensliman/agent-kit'
const isRunList = (argv: readonly string[]) => argv[0] === 'gh' && argv[1] === 'api' && argv.includes(`repos/${REPO}/actions/runs?per_page=30`)
const REMOTES = `origin\tgit@github.com:${REPO}.git (fetch)\norigin\tgit@github.com:${REPO}.git (push)\n`

const DISABLED = {
  status: 403,
  body: { error: { code: 403, status: 'PERMISSION_DENIED', message: 'API has not been used in project 123 before or it is disabled.', details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'SERVICE_DISABLED' }] } },
}

type Answer = { status: number; body: unknown }

type World = {
  record?: string
  dirs?: Record<string, string[]>
  files?: Record<string, string>
  google?: (path: string, headers: Record<string, string>) => Answer | undefined
  command?: (argv: readonly string[]) => ReturnType<typeof ran> | undefined | Promise<ReturnType<typeof ran>>
  /** How long gcloud takes to give a token, on the test's clock. */
  tokenDelayMs?: number
  isShown?: { value: boolean }
  /** The session's folder, which a test may move. */
  cwd?: { value: string }
  /** How long Google takes to answer, on the test's clock. */
  delayMs?: number
  /** Variables of the cockpit's own environment, beside HOME. */
  env?: Record<string, string>
}

// Only this area: a test that counts what goes out, or what is drawn again,
// would count the whole mod's once the other areas are merged beside it.
const ALONE = { band: false, agents: false, filesTab: false, viewTab: false, agentsTab: false, humanGate: false, secretRedactor: false, timelineTab: false, sessionTab: false, stackTab: false, cacheTab: false }
// A mounted test advances the clock through many ticks, and beside the other
// areas on a busy machine that has taken over the engine's five seconds.
const SLOW_MS = 20_000
const ALONE_SLOW = { options: ALONE, timeoutMs: SLOW_MS }

const DIRS: Record<string, string[]> = { '/work/repo': ['firebase.json', '.firebaserc', 'apphosting.yaml', '.github'], '/work/repo/.github/workflows': ['ci.yml'] }
const FILES = { '/work/repo/.firebaserc': JSON.stringify({ projects: { default: P } }) }

// Hooks that stand for the engine and the providers, recording what was sent.
function world(on: On, w: World = {}) {
  const sent = {
    fetches: [] as { url: string; method: string; headers: Record<string, string>; redirect?: string }[],
    argv: [] as string[][],
    envs: [] as { argv: string; env?: Record<string, string> }[],
    invalidates: 0,
    prompts: [] as string[],
    copies: [] as string[],
    writes: [] as string[],
    chimes: [] as string[],
    registered: [] as string[],
    panes: 0,
    answered: 0,
    cancelled: 0,
  }
  const reset = () => {
    for (const list of [sent.fetches, sent.argv, sent.prompts, sent.copies, sent.writes, sent.chimes, sent.registered] as unknown[][]) list.length = 0
    sent.panes = 0
  }
  const clock = mock.clock(on, { now: T0 })
  mock.env(on, { HOME: '/home/me', ...(w.env ?? {}) })
  const files: Record<string, string> = { ...(w.record === undefined ? {} : { [RECORD_PATH]: w.record }), ...(w.files ?? FILES) }
  const dirs = w.dirs ?? DIRS
  const isShown = w.isShown ?? { value: true }
  const cwd = w.cwd ?? { value: '/work/repo' }
  on('state.set', (($: unknown, e: unknown, next: (e: unknown) => unknown) => (sent.writes.push(JSON.stringify(e)), next(e))) as never)
  on('session.start', () => ({ cwd: '/work/repo' }))
  on('session.id', () => ({ value: 's1' }))
  on('session.cwd', () => ({ value: cwd.value }))
  on('command.register', ($, e) => (sent.registered.push(e.name), { value: { command: e.name } }))
  on('classic.CwdChanged', () => ({}) as never)
  on('ui.render', () => ({ type: 'Text', props: {}, children: ['engine'] }))
  on('ui.panes', () => (sent.panes++, { value: [sidebar(isShown.value)] }))
  turnedTo(on, 'services')
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.close', () => ({ value: undefined }))
  on('ui.copy', ($, e) => (sent.copies.push(e.text), { value: { isCopied: true } }))
  on('audio.play', ($, e) => (sent.chimes.push(JSON.stringify(e.clip)), { value: undefined }))
  on('prompt.submit', ($, e) => (sent.prompts.push(e.text), { text: e.text }))
  on('fs.read', ($, e) => (files[e.path] !== undefined ? { value: files[e.path]! } : { deny: 'ENOENT' }))
  on('fs.list', ($, e) => (dirs[e.path] ? { value: dirs[e.path]!.map(name => ({ name, kind: 'file' as const, size: 1, mtimeMs: 1, isLink: false })) } : { deny: 'ENOENT' }))
  on('session.end', ($, e) => ({ sessionId: e.sessionId }) as never)
  on('ui.invalidate', (($: unknown, e: unknown, next: (e: unknown) => unknown) => (sent.invalidates++, next(e))) as never)
  on('process.run', async ($, e) => {
    sent.argv.push([...e.argv])
    sent.envs.push({ argv: e.argv.join(' '), env: e.init?.env })
    const own = await w.command?.(e.argv)
    if (own) return own
    const cmd = e.argv.join(' ')
    if (cmd === 'git rev-parse --show-toplevel') return (e.init?.cwd ?? '').startsWith('/work/repo') ? ran('/work/repo\n') : ran('', 128, 'fatal: not a git repository')
    if (cmd === 'git remote -v') return ran(REMOTES)
    if (isRecordedGcloud(e.argv, 'config', 'list', '--format=json')) return gcloudConfig(e.argv)
    if (e.argv[0] === 'env' && e.argv.includes('print-access-token')) {
      if (w.tokenDelayMs) await clock.sleep(w.tokenDelayMs)
      return ran(`${TOKEN}\n`)
    }
    if (isRunList(e.argv)) return ran(JSON.stringify([RUN]))
    if (cmd.startsWith('gh run view')) return ran(JSON.stringify(JOBS))
    if (cmd.startsWith('gh auth status')) return ran(JSON.stringify({ hosts: { 'github.com': [{ active: true, login: 'malekbensliman', state: 'success' }] } }))
    return ran('', 1, `${e.argv[0]}: not here`)
  })
  // A request the mod cancels aborts this hook's dispatch: it is counted, and not answered.
  type Next = { signal?: AbortSignal }
  on('http.fetch', (async ($: unknown, e: { url: string; init?: { method?: string; headers?: Record<string, string>; redirect?: string } }, next?: Next) => {
    const headers = { ...(e.init?.headers ?? {}) }
    sent.fetches.push({ url: e.url, method: e.init?.method ?? 'GET', headers, redirect: e.init?.redirect })
    next?.signal?.addEventListener('abort', () => sent.cancelled++)
    if (w.delayMs) await clock.sleep(w.delayMs)
    if (next?.signal?.aborted) return { value: { status: 499, ok: false, headers: {}, text: '' } }
    sent.answered++
    const u = new URL(e.url)
    if (!u.hostname.endsWith('.googleapis.com')) return { value: { status: 204, ok: true, headers: {}, text: '' } }
    const answer = w.google?.(u.pathname, headers) ?? (GOOGLE[u.pathname] !== undefined ? { status: 200, body: GOOGLE[u.pathname] } : { status: 404, body: { error: { code: 404, message: 'Not found' } } })
    return { value: { status: answer.status, ok: answer.status < 300, headers: {}, text: JSON.stringify(answer.body) } }
  }) as never)
  const count = (path: string) => sent.fetches.filter(f => new URL(f.url).pathname === path).length
  return { clock, sent, count, isShown, cwd, files, reset }
}

async function open($: Engine, clock: ReturnType<typeof mock.clock>, surface: (typeof SURFACES)[number] = 'terminal', columns = 60) {
  await $.session.start({ surface, isInteractive: true, cwd: '/work/repo' })
  const ui = await $.ui.mount({ ...tab(PANE, { columns, rows: 80 }), surface })
  await clock.settle()
  return ui
}

type Mounted = Awaited<ReturnType<typeof open>>

// A line's text, and a run's: a line is one Text holding a Text for each run.
const textOf = async (ui: Mounted) => (await ui.findAll({ type: 'Text' })).map(t => t.text)
const colorOf = async (ui: Mounted, text: string) => (await ui.findAll({ type: 'Text', text })).map(t => t.props.color).find(Boolean)

// ── what it draws ──

test('each section reads its provider; what fails or builds comes first and is opened up', ALONE_SLOW, async ($, on) => {
  const { clock, reset } = world(on, { record: RECORD })
  for (const surface of SURFACES) {
    reset()
    const ui = await open($, clock, surface)
    const lines = await textOf(ui)
    const titles = lines.filter(t => /^(App Hosting|Cloud Run|Cloud Functions|Hosting|GitHub Actions) · /.test(t)).map(t => t.split(' · ')[0])
    expect([surface, titles]).toEqual([surface, ['Cloud Functions', 'GitHub Actions', 'App Hosting', 'Cloud Run', 'Hosting']])
    expect(lines).toContain(`GCP and Firebase ${P}`)
    expect(lines).toContain('as me@kiosk.io · in repo')
    expect(lines).toContain('✕ onUserCreate failed 12m ago')
    expect(lines).toContain('  Build failed: npm ERR! Missing script: "build"')
    expect(lines).toContain('◐ web building a1b2c3d4 2m ago · 2:00 so far')
    expect(lines).toContain('  still serving b2')
    expect(lines).toContain('  ◉ build  ○ deploy  ○ traffic')
    expect(lines).toContain('  failed at Validate and test › Run the tests')
    // A pull request's run says whose branch it built, and warns before Ask.
    expect(lines).toContain('  pull request from stranger/agent-kit · branch “band”')
    expect(lines).toContain("  ◆ run for a pull request: its log may hold anyone's words")
    // So does a function that failed: what it logs can be the words of whoever set it off.
    expect(lines).toContain("  ◆ a function that takes events: its log may be anyone's")
    expect(await colorOf(ui, '  ◆ ')).toBe('warning')
    expect(lines).toContain("as malekbensliman, gh's own sign-in · malekbensliman/agent-…")
    expect(lines).toContain('✓ nightlyReport active 33h ago')
    // A state in color says it in a glyph and a word too.
    expect(await colorOf(ui, ' failed')).toBe('error')
    expect(await colorOf(ui, ' building')).toBe('claude')
    expect(await colorOf(ui, P)).toBe('success')
    await ui.unmount()
  }
})

test('Ask Claude names the run by its id and repository, never its branch; Copy link copies its page', ALONE_SLOW, async ($, on) => {
  const { clock, sent, reset } = world(on, { record: RECORD })
  for (const surface of SURFACES) {
    reset()
    const ui = await open($, clock, surface)
    await ui.press({ key: 'ask-51692668090' })
    expect(sent.prompts).toHaveLength(1)
    expect(sent.prompts[0]).toContain('GitHub Actions run 51692668090 in malekbensliman/agent-kit failed')
    expect(sent.prompts[0]).not.toContain('band')
    await ui.press({ key: `ask-projects/${P}/locations/us-central1/functions/onUserCreate` })
    expect(sent.prompts[1]).toContain(`Cloud Function projects/${P}/locations/us-central1/functions/onUserCreate in Google Cloud project ${P} failed`)
    await ui.press({ key: 'copy-51692668090' })
    expect(sent.copies).toEqual([RUN.url])
    // The page is a link too, on its known host.
    expect((await ui.findAll({ type: 'Link' })).length).toBeGreaterThan(0)
    // A building thing has no Ask: only a failure starts Claude on it.
    expect(await ui.find({ type: 'Button', key: `ask-${BACKEND}` } as never)).toBeUndefined()
    await ui.unmount()
  }
})

test("what's healthy folds into a line that opens and closes", ALONE_SLOW, async ($, on) => {
  const functions = { functions: ['a', 'b', 'c'].map(n => ({ name: `projects/${P}/locations/us-central1/functions/${n}`, state: 'ACTIVE', updateTime: at(100) })) }
  const { clock, reset } = world(on, { record: RECORD, google: path => (path.endsWith('/functions') ? { status: 200, body: functions } : undefined) })
  for (const surface of SURFACES) {
    reset()
    const ui = await open($, clock, surface)
    expect(await textOf(ui)).not.toContain('✓ a active 1h ago')
    expect(await ui.find({ type: 'Button', text: /3 active: a, b, c/ })).toBeDefined()
    await ui.press({ key: 'fold-functions' })
    expect(await textOf(ui)).toContain('✓ a active 1h ago')
    await ui.press({ key: 'fold-functions' })
    expect(await textOf(ui)).not.toContain('✓ a active 1h ago')
    await ui.unmount()
  }
})

test('a session whose commands recorded nothing asks Google for nothing, and says so in red', ALONE_SLOW, async ($, on) => {
  const { clock, sent, reset } = world(on, {})
  for (const surface of SURFACES) {
    reset()
    const ui = await open($, clock, surface)
    expect(await colorOf(ui, '✕ env unrecorded')).toBe('error')
    expect(sent.fetches).toEqual([])
    expect(sent.argv.filter(a => a.includes('gcloud'))).toEqual([])
    // gh signs in by itself: CI is still read.
    expect(await textOf(ui)).toContain('✕ CI failed 0123456 30m ago · 2:00  pull request “band”')
    await ui.unmount()
  }
})

test('a folder with no sign of a service draws no section for it, and says why', ALONE_SLOW, async ($, on) => {
  const { clock, sent } = world(on, { record: recordText({}, ''), dirs: { '/work/repo': ['package.json'] }, files: {} })
  const ui = await open($, clock)
  expect(await textOf(ui)).toContain('Nothing to watch in repo: no firebase.json, apphosting.yaml,')
  expect(sent.fetches).toEqual([])
  expect(sent.argv.filter(a => a[0] === 'gh' || a[0] === 'vercel')).toEqual([])
  await ui.unmount()
})

test('a Vercel-linked folder reads vercel list there, as vercel signs in', ALONE_SLOW, async ($, on) => {
  const deployments = {
    contextName: 'malek',
    deployments: [{ id: 'dpl_' + 'a1B2c3D4e5F6', url: 'my-app-abc123.vercel.app', name: 'my-app', state: 'ERROR', target: 'production', createdAt: T0 - 600_000, buildingAt: T0 - 590_000, meta: { githubCommitSha: 'abcdef1234567' } }],
  }
  const { clock, sent } = world(on, {
    record: recordText({}, ''),
    dirs: { '/work/repo': ['.vercel'] },
    files: { '/work/repo/.vercel/project.json': JSON.stringify({ projectId: 'prj_1', orgId: 'team_1' }) },
    command: argv =>
      argv[0] === 'vercel' && argv[1] === 'list' ? ran(JSON.stringify(deployments))
      : argv[0] === 'vercel' && argv[1] === 'inspect' ? ran(JSON.stringify({ readyStateReason: 'Command "npm run build" exited with 1' }))
      : undefined,
  })
  const ui = await open($, clock)
  const lines = await textOf(ui)
  expect(lines).toContain("as malek, vercel's own sign-in")
  expect(lines).toContain('✕ production error prod abcdef1 10m ago')
  expect(await colorOf(ui, ' prod')).toBe('error')
  expect(lines).toContain('  Command "npm run build" exited with 1')
  expect(sent.argv.filter(a => a[0] === 'vercel').map(a => a.slice(0, 3).join(' '))).toEqual(['vercel list --json', 'vercel inspect dpl_' + 'a1B2c3D4e5F6'])
  await ui.unmount()
})

// ── what goes out ──

test('the token goes only to Google, only in its header, and is never kept in state', { options: { ...ALONE, band: false, servicesHealthChecks: true }, timeoutMs: SLOW_MS }, async ($, on) => {
  const { clock, sent } = world(on, { record: RECORD })
  const ui = await open($, clock)
  await clock.advance(120_000)
  const google = sent.fetches.filter(f => googleSendOf(f.url))
  const health = sent.fetches.filter(f => !googleSendOf(f.url))
  expect(google.length).toBeGreaterThan(0)
  expect(health.length).toBeGreaterThan(0)
  for (const f of google) expect(f.headers).toEqual({ Authorization: `Bearer ${TOKEN}`, Accept: 'application/json', 'x-goog-user-project': P })
  for (const f of health) expect(f.headers).toEqual({})
  expect(sent.writes.length).toBeGreaterThan(0)
  expect(sent.writes.some(w => w.includes(TOKEN.slice(0, 20)))).toBe(false)
  expect(JSON.stringify(await ui.drawn())).not.toContain(TOKEN.slice(0, 20))
  // One token for every read: asked again only when it is old.
  expect(sent.argv.filter(a => a.includes('print-access-token'))).toHaveLength(1)
  await ui.unmount()
})

test('a refused token is fetched again once; a project the account may not bill is asked without it', ALONE_SLOW, async ($, on) => {
  let isSpent = true
  const { clock, sent } = world(on, {
    record: RECORD,
    google: (path, headers) => {
      if (path.endsWith('/functions') && isSpent) {
        isSpent = false
        return { status: 401, body: { error: { code: 401, message: 'Request had invalid authentication credentials.' } } }
      }
      if (path.endsWith('/sites') && headers['x-goog-user-project']) {
        return { status: 403, body: { error: { code: 403, message: 'Caller does not have required permission to use project kiosk-staging.', details: [{ reason: 'USER_PROJECT_DENIED' }] } } }
      }
      return undefined
    },
  })
  const ui = await open($, clock)
  expect(sent.argv.filter(a => a.includes('print-access-token'))).toHaveLength(2)
  expect(await textOf(ui)).toContain('✕ onUserCreate failed 12m ago')
  const sites = sent.fetches.filter(f => f.url.includes('/sites?'))
  expect(sites.map(f => 'x-goog-user-project' in f.headers)).toEqual([true, false])
  expect(await textOf(ui)).toContain(`✓ ${P} live 3f2a9c1b 15h ago  ${P}.web.app`)
  await ui.unmount()
})

// ── when a provider says no ──

test('an API never turned on is a quiet line; a real refusal says so; an answer of an unknown shape says that', ALONE_SLOW, async ($, on) => {
  const { clock, reset } = world(on, {
    record: RECORD,
    google: path =>
      path.includes('serving.knative') || path.includes('/backends') ? DISABLED
      : path.endsWith('/sites') ? { status: 403, body: { error: { code: 403, message: "Permission 'firebasehosting.sites.list' denied" } } }
      : path.endsWith('/functions') ? { status: 200, body: { functions: 'not a list' } }
      : undefined,
  })
  for (const surface of SURFACES) {
    reset()
    const ui = await open($, clock, surface)
    const lines = await textOf(ui)
    expect(lines).toContain('not used here: App Hosting, Cloud Run')
    expect(lines).toContain("✕ no permission: Permission 'firebasehosting.sites.list'")
    expect(lines).toContain('  denied')
    expect(lines).toContain("✕ Google answered in a way the cockpit doesn't know")
    // None of them looks like an empty list, or a healthy one.
    expect(lines.filter(l => l.startsWith('✓'))).toEqual([])
    expect(lines).not.toContain('nothing listed')
    await ui.unmount()
  }
})

test('another API being off is a read that failed, named as Google names it; only the asked API being off is "not used here"', ALONE_SLOW, async ($, on) => {
  // App Hosting's own API is on; Google refuses because the API it bills through is off in the quota project.
  const off = (service: string) => ({
    status: 403,
    body: { error: { code: 403, status: 'PERMISSION_DENIED', message: 'It is disabled.', details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'SERVICE_DISABLED', metadata: { service, consumer: 'projects/123' } }] } },
  })
  const { clock } = world(on, {
    record: RECORD,
    google: path => (path.includes('/backends') ? off('cloudresourcemanager.googleapis.com') : path.includes('serving.knative') || path.includes('/services') ? off('run.googleapis.com') : undefined),
  })
  const ui = await open($, clock, 'terminal', 120)
  const lines = await textOf(ui)
  const said = lines.join(' ').replace(/\s+/g, ' ')
  expect(said).toContain('Google wants cloudresourcemanager.googleapis.com switched on in projects/123 before it answers')
  expect([...new Set(lines.filter(l => l.startsWith('not used here')))]).toEqual(['not used here: Cloud Run'])
  await ui.unmount()
})

test('a read that fails keeps its last answer, with its age and the reason, and waits longer each time', ALONE_SLOW, async ($, on) => {
  let isDown = false
  const { clock, count } = world(on, { record: RECORD, google: path => (isDown && path.endsWith('/functions') ? { status: 503, body: { error: { code: 503, message: 'The service is currently unavailable.' } } } : undefined) })
  const ui = await open($, clock)
  isDown = true
  await clock.advance(60_000)
  const lines = await textOf(ui)
  expect(lines).toContain('Cloud Functions · ✕ read failed 0s ago')
  expect(lines).toContain('✕ Google answered 503: The service is currently unavailable.')
  expect(lines).toContain('  below: what was read 1m ago')
  expect(lines).toContain('✕ onUserCreate failed 13m ago')
  const fns = `/v2/projects/${P}/locations/-/functions`
  expect(count(fns)).toBe(2)
  // After one failure it waits two minutes, then four.
  await clock.advance(110_000)
  expect(count(fns)).toBe(2)
  await clock.advance(10_000)
  expect(count(fns)).toBe(3)
  await clock.advance(230_000)
  expect(count(fns)).toBe(3)
  await clock.advance(10_000)
  expect(count(fns)).toBe(4)
  await ui.unmount()
})

// ── polling ──

test('a minute idle, 10 s for what builds and only that, never while hidden, again once drawn', ALONE_SLOW, async ($, on) => {
  const { clock, count, sent, isShown } = world(on, { record: RECORD })
  const ui = await open($, clock)
  const backends = `/v1/projects/${P}/locations/-/backends`
  const fns = `/v2/projects/${P}/locations/-/functions`
  expect([count(backends), count(fns)]).toEqual([1, 1])
  await clock.advance(10_000)
  expect([count(backends), count(fns)]).toEqual([2, 1])
  await clock.advance(50_000)
  expect([count(backends), count(fns)]).toEqual([7, 2])

  // Hidden: the next tick stops the timer, and nothing more is asked, even
  // as the drawing stays mounted and is drawn again.
  isShown.value = false
  await clock.advance(10_000)
  const before = { fetches: sent.fetches.length, argv: sent.argv.length, panes: sent.panes }
  await clock.advance(30 * 60_000)
  expect({ fetches: sent.fetches.length, argv: sent.argv.length, panes: sent.panes }).toEqual(before)
  await ui.unmount()

  // Shown and drawn again: it starts again, with a new token.
  isShown.value = true
  const again = await $.ui.mount({ ...tab(PANE, { columns: 60 }), surface: 'terminal' })
  await clock.settle()
  expect(count(fns)).toBe(3)
  expect(sent.argv.filter(a => a.includes('print-access-token'))).toHaveLength(2)
  await again.unmount()
})

test('a drawing made while the tab is hidden starts no timer', ALONE_SLOW, async ($, on) => {
  const { clock, sent } = world(on, { record: RECORD, isShown: { value: false } })
  const ui = await open($, clock)
  await clock.advance(30 * 60_000)
  expect(sent.fetches).toEqual([])
  expect(sent.panes).toBe(1)
  await ui.unmount()
})

test('Refresh reads every section now; a folder change forgets what was read and reads the new folder at once', ALONE_SLOW, async ($, on) => {
  const { clock, count, cwd } = world(on, { record: RECORD })
  const ui = await open($, clock)
  const fns = `/v2/projects/${P}/locations/-/functions`
  await clock.advance(5_000)
  expect(count(fns)).toBe(1)
  await ui.press({ key: 'refresh' })
  await clock.settle()
  expect(count(fns)).toBe(2)
  cwd.value = '/work/other'
  await $.classic.CwdChanged({ old_cwd: '/work/repo', new_cwd: '/work/other' } as never)
  await clock.settle()
  // At once, not at the next tick: the new folder is named and read. It has no
  // Firebase files, so only what the record's own project names is asked.
  const there = await textOf(ui)
  expect(there).toContain('as me@kiosk.io · in other · recorded in repo')
  expect(there).not.toContain('◐ reading the session record…')
  expect(there.some(t => t.startsWith('App Hosting') || t.startsWith('GitHub Actions'))).toBe(false)
  expect(there.some(t => t === 'in /')).toBe(false)
  expect(count(fns)).toBe(3)
  cwd.value = '/work/repo'
  await $.classic.CwdChanged({ old_cwd: '/work/other', new_cwd: '/work/repo' } as never)
  await clock.settle()
  expect((await textOf(ui)).some(t => t.startsWith('App Hosting'))).toBe(true)
  expect(count(fns)).toBe(4)
  await ui.unmount()
})

test('Check health asks each public address once a minute at most, with nothing sent along', ALONE_SLOW, async ($, on) => {
  const { clock, sent, reset } = world(on, { record: RECORD })
  for (const surface of SURFACES) {
    reset()
    const ui = await open($, clock, surface)
    const outside = () => sent.fetches.filter(f => !googleSendOf(f.url))
    // Off by default: a check wakes a service scaled to zero.
    await clock.advance(120_000)
    expect(outside()).toEqual([])
    await ui.press({ key: 'health' })
    const urls = outside().map(f => f.url)
    expect(urls).toContain('https://api-7hq2c5x3ka-uc.a.run.app')
    expect(urls).toContain(`https://${P}.web.app`)
    expect(new Set(urls).size).toBe(urls.length)
    expect(await colorOf(ui, ' health 204 in 0ms')).toBe('success')
    await ui.press({ key: 'health' })
    expect(outside().length).toBe(urls.length)
    await ui.unmount()
  }
})

test('with health checks on, each address is asked once a minute while the tab shows', { options: { ...ALONE, servicesHealthChecks: true }, timeoutMs: SLOW_MS }, async ($, on) => {
  const { clock, sent } = world(on, { record: RECORD })
  const ui = await open($, clock)
  await clock.advance(10_000)
  const api = () => sent.fetches.filter(f => f.url === 'https://api-7hq2c5x3ka-uc.a.run.app').length
  expect(api()).toBe(1)
  await clock.advance(40_000)
  expect(api()).toBe(1)
  await clock.advance(20_000)
  expect(api()).toBe(2)
  await ui.unmount()
})

// ── the band ──

test('the band says what fails or builds, and goes quiet once what it knows is two minutes old', { options: { ...ALONE, band: false }, timeoutMs: SLOW_MS }, async ($, on) => {
  const { clock, isShown, reset } = world(on, { record: RECORD })
  for (const surface of SURFACES) {
    reset()
    isShown.value = true
    const ui = await open($, clock, surface)
    await ui.unmount()
    const band = await $.ui.mount({ ...BAND, surface })
    expect(await band.find({ type: 'Box', key: 'segment-services' } as never)).toBeDefined()
    expect(await colorOf(band as never, '✕ function failing')).toBe('error')
    // The run is a stranger's pull request: the band names what it ran for, never its branch.
    expect((await band.findAll({ type: 'Text', text: '✕ CI failing on a pull request' })).length).toBeGreaterThan(0)
    expect((await band.findAll({ type: 'Text', text: '+1 more' })).length).toBeGreaterThan(0)
    isShown.value = false
    await clock.advance(10_000)
    await clock.advance(2 * 60_000)
    expect(await band.find({ type: 'Box', key: 'segment-services' } as never)).toBeUndefined()
    // With the sidebar closed, the way back to it stands there too.
    expect((await band.findAll({ type: 'Text' })).map(t => t.text).filter(t => t !== '☰')).toEqual(['engine'])
    await band.unmount()
  }
})

test('with the band note off the band hears nothing from this tab', { options: { ...ALONE, band: false, servicesBand: false }, timeoutMs: SLOW_MS }, async ($, on) => {
  const { clock } = world(on, { record: RECORD })
  const ui = await open($, clock)
  await ui.unmount()
  const band = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect((await band.findAll({ type: 'Text' })).map(t => t.text)).toEqual(['engine'])
  await band.unmount()
})

test('a new failure chimes, when sounds are on', { options: { ...ALONE, sounds: true }, timeoutMs: SLOW_MS }, async ($, on) => {
  let state = 'ACTIVE'
  const { clock, sent } = world(on, { record: RECORD, google: path => (path.endsWith('/functions') ? { status: 200, body: { functions: [{ name: `projects/${P}/locations/us-central1/functions/f`, state }] } } : undefined) })
  const ui = await open($, clock)
  const errors = () => sent.chimes.filter(c => c.includes('error')).length
  expect(errors()).toBe(0)
  state = 'FAILED'
  await clock.advance(60_000)
  expect(errors()).toBe(1)
  await clock.advance(60_000)
  expect(errors()).toBe(1)
  await ui.unmount()
})

// ── the command and the setting ──

test('the command opens the sidebar at the tab, and hides it when the tab is shown', ALONE_SLOW, async ($, on) => {
  const { clock, isShown } = world(on, { record: RECORD })
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work/repo' })
  await clock.settle()
  const run = () => $.command.run({ command: 'cockpit-services', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 160 } })
  expect(await run()).toMatchObject({ text: 'sidebar hidden; /cockpit shows it again' })
  isShown.value = false
  expect(await run()).toMatchObject({ text: 'Services tab open' })
})

test('with the tab off nothing is registered, drawn or asked', { options: { ...ALONE, servicesTab: false }, timeoutMs: SLOW_MS }, async ($, on) => {
  const { clock, sent } = world(on, { record: RECORD })
  const ui = await open($, clock)
  expect(sent.registered).not.toContain('services')
  expect((await ui.findAll({ type: 'Text' })).map(t => t.text)).toEqual(['engine'])
  expect(sent.fetches).toEqual([])
  await ui.unmount()
})

// ── faults found in review (commit 97e3109) ──

test("a fork's passing run on a branch called main does not hide a failed push to main", { options: { ...ALONE, band: false }, timeoutMs: SLOW_MS }, async ($, on) => {
  const push = { ...RUN, databaseId: 51692668100, event: 'push', headBranch: 'main', conclusion: 'failure', createdAt: at(30), headRepository: 'malekbensliman/agent-kit', url: 'https://github.com/malekbensliman/agent-kit/actions/runs/51692668100' }
  const fork = { ...RUN, databaseId: 51692668101, event: 'pull_request', headBranch: 'main', conclusion: 'success', createdAt: at(5), url: 'https://github.com/malekbensliman/agent-kit/actions/runs/51692668101' }
  const { clock } = world(on, { record: RECORD, command: argv => (isRunList(argv) ? ran(JSON.stringify([fork, push])) : undefined) })
  const ui = await open($, clock)
  const lines = await textOf(ui)
  expect(lines).toContain('✕ CI failed 0123456 30m ago · 2:00')
  expect(lines).toContain('  on main · push')
  await ui.unmount()
  const band = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect((await band.findAll({ type: 'Text', text: '✕ function failing' })).length).toBeGreaterThan(0)
  expect((await band.findAll({ type: 'Text', text: '✕ CI failing on main' })).length).toBeGreaterThan(0)
  await band.unmount()
})

test("the desktop app's small form of the pane is a glance: each section's things counted by state", ALONE_SLOW, async ($, on) => {
  const { clock } = world(on, { record: RECORD })
  await $.session.start({ surface: 'desktop', isInteractive: true, cwd: '/work/repo' })
  const pane = tab(PANE, { columns: 40 })
  const ui = await $.ui.mount({ ...pane, props: { ...pane.props, placement: 'widget' }, surface: 'desktop' })
  await clock.settle()
  const lines = (await ui.findAll({ type: 'Text' })).map(t => t.text)
  expect(lines).toContain(`GCP and Firebase ${P}`)
  expect(lines).toContain('✕ 1 ✓ 1 Cloud Functions')
  expect(lines).toContain('✕ 1 GitHub Actions')
  expect(lines).toContain('◐ 1 App Hosting')
  expect(await ui.find({ type: 'Button' })).toBeUndefined()
  await ui.unmount()
})

test('a request under way stops when the tab hides: it is never answered', ALONE_SLOW, async ($, on) => {
  const { clock, sent, isShown } = world(on, { record: RECORD, delayMs: 15_000 })
  const ui = await open($, clock)
  expect(sent.fetches.length).toBeGreaterThan(0)
  expect(sent.answered).toBe(0)
  const underWay = sent.fetches.length
  isShown.value = false
  await clock.advance(10_000)
  expect(sent.cancelled).toBe(underWay)
  await clock.advance(60_000)
  expect(sent.answered).toBe(0)
  expect(sent.fetches.length).toBe(underWay)
  expect(await textOf(ui)).not.toContain('✕ onUserCreate failed 12m ago')
  await ui.unmount()
})

// ── faults found in review (commit 458f191) ──

const lineOf = async (ui: Mounted, start: string) => (await textOf(ui)).find(t => t.startsWith(start))

test("a Firebase folder whose session recorded nothing names what it would read, and why it wasn't asked", ALONE_SLOW, async ($, on) => {
  const { clock, sent } = world(on, {})
  for (const surface of SURFACES) {
    const ui = await open($, clock, surface)
    const lines = await textOf(ui)
    expect(lines).toContain('not asked, env unrecorded: App Hosting, Cloud Run, Cloud')
    expect(lines.some(t => t.startsWith('Nothing to watch'))).toBe(false)
    expect(sent.fetches).toEqual([])
    await ui.unmount()
  }
})

test("when gcloud can't read the record, its ERROR line is the reason, and what wasn't asked is named", ALONE_SLOW, async ($, on) => {
  const stderr = 'WARNING: Could not open the configuration file.\nERROR: (gcloud.config.list) You do not currently have an active account selected.\nPlease run:\n'
  const { clock, sent } = world(on, { record: RECORD, command: argv => (isRecordedGcloud(argv, 'config', 'list', '--format=json') ? ran('', 1, stderr) : undefined) })
  const ui = await open($, clock, 'terminal', 100)
  const lines = await textOf(ui)
  expect(lines).toContain('✕ gcloud gave no answer: You do not currently have an active account selected.')
  expect(lines).toContain('not asked, gcloud gave no answer: App Hosting, Cloud Run, Cloud Functions, Hosting')
  expect(sent.fetches).toEqual([])
  await ui.unmount()
})

test('while the tab shows, firebase use and gcloud config set are read again within a minute', ALONE_SLOW, async ($, on) => {
  let account = 'me@kiosk.io'
  const RECORDED = recordText({ CLOUDSDK_ACTIVE_CONFIG_NAME: 'kiosk' }, '', '/work/repo')
  const { clock, sent, files, count } = world(on, {
    record: RECORDED,
    files: { '/work/repo/.firebaserc': JSON.stringify({ projects: { default: P, prod: 'kiosk-prod' } }) },
    command: argv => (isRecordedGcloud(argv, 'config', 'list', '--format=json') ? ran(JSON.stringify({ core: { project: P, account } })) : undefined),
  })
  const ui = await open($, clock, 'terminal', 80)
  expect(await textOf(ui)).toContain(`GCP and Firebase ${P}`)
  const tokens = () => sent.argv.filter(a => a.includes('print-access-token')).map(a => a.at(-1))
  expect(tokens()).toEqual(['me@kiosk.io'])
  // firebase use prod, and another account in the same configuration.
  files['/home/me/.config/configstore/firebase-tools.json'] = JSON.stringify({ activeProjects: { '/work/repo': 'prod' } })
  account = 'ops@kiosk.io'
  await clock.advance(70_000)
  const before = count(`/v1/projects/${P}/locations/-/backends`)
  const lines = await textOf(ui)
  expect(lines).toContain(`GCP ${P} · Firebase kiosk-prod prod`)
  expect(lines.some(t => t.startsWith('as ops@kiosk.io'))).toBe(true)
  // The token is asked again, for the account the header names, and staging's App Hosting no longer.
  expect(tokens()).toEqual(['me@kiosk.io', 'ops@kiosk.io'])
  expect(count('/v1/projects/kiosk-prod/locations/-/backends')).toBeGreaterThan(0)
  await clock.advance(60_000)
  expect(count(`/v1/projects/${P}/locations/-/backends`)).toBe(before)
  await ui.unmount()
})

test("a gcloud that impersonates a service account says so: the reads go as it", ALONE_SLOW, async ($, on) => {
  const { clock } = world(on, {
    record: RECORD,
    command: argv => (isRecordedGcloud(argv, 'config', 'list', '--format=json') ? ran(JSON.stringify({ core: { project: P, account: 'me@kiosk.io' }, auth: { impersonate_service_account: 'deployer@kiosk-staging.iam.gserviceaccount.com' } })) : undefined),
  })
  const ui = await open($, clock, 'terminal', 120)
  expect(await lineOf(ui, 'as me@kiosk.io')).toBe('as me@kiosk.io · impersonating deployer@kiosk-staging.iam.gserviceaccount.com · in repo')
  expect(await colorOf(ui, 'impersonating deployer@kiosk-staging.iam.gserviceaccount.com')).toBe('warning')
  await ui.unmount()
})

test('after /clear the shown tab reads on, under the new conversation', ALONE_SLOW, async ($, on) => {
  const { clock, count } = world(on, { record: RECORD })
  const ui = await open($, clock)
  const fns = `/v2/projects/${P}/locations/-/functions`
  await clock.advance(60_000)
  expect(count(fns)).toBe(2)
  await $.session.end({ reason: 'clear', sessionId: 's1' } as never)
  await clock.settle()
  await clock.advance(5 * 60_000)
  expect(count(fns)).toBeGreaterThan(5)
  expect(await lineOf(ui, 'Cloud Functions')).toBe('Cloud Functions · read 0s ago')
  // Any other end stops it for good.
  await $.session.end({ reason: 'prompt_input_exit', sessionId: 's1' } as never)
  const after = count(fns)
  await clock.advance(5 * 60_000)
  expect(count(fns)).toBe(after)
  await ui.unmount()
})

test('a token that arrives after the tab hid is never sent', ALONE_SLOW, async ($, on) => {
  const { clock, sent, isShown } = world(on, { record: RECORD, tokenDelayMs: 15_000 })
  const ui = await open($, clock)
  expect(sent.fetches.filter(f => googleSendOf(f.url))).toEqual([])
  isShown.value = false
  await clock.advance(10_000)
  await clock.advance(30_000)
  expect(sent.fetches.filter(f => f.headers.Authorization)).toEqual([])
  await ui.unmount()
})

test('every Button stays in the tree at any scroll, and the sections scroll under a header that stays', ALONE_SLOW, async ($, on) => {
  const { clock, sent } = world(on, { record: RECORD })
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work/repo' })
  for (const offset of [0, 1, 5, 40]) {
    const t = tab(PANE, { columns: 60, rows: 9 })
    const ui = await $.ui.mount({ ...t, props: { ...t.props, scroll: { offset, bodyRows: 9 } }, surface: 'terminal' })
    await clock.settle()
    await ui.press({ key: `ask-projects/${P}/locations/us-central1/functions/onUserCreate` })
    await ui.press({ key: 'refresh' })
    expect(await ui.find({ type: 'Box', key: 'sections' } as never)).toBeDefined()
    expect(JSON.stringify(await ui.drawn())).not.toMatch(/more (above|below)/)
    await ui.unmount()
  }
  expect(sent.prompts.length).toBe(4)
})

test('a tick moves the tab\u2019s ages and draws nothing else again', ALONE_SLOW, async ($, on) => {
  const { clock, sent } = world(on, { record: RECORD })
  const ui = await open($, clock)
  sent.invalidates = 0
  await clock.advance(50_000)
  expect(sent.invalidates).toBe(0)
  await ui.unmount()
})

test('vercel runs with its telemetry off: a poll is not a command the person typed', ALONE_SLOW, async ($, on) => {
  const { clock, sent } = world(on, {
    record: recordText({}, ''),
    dirs: { '/work/repo': ['.vercel'] },
    files: { '/work/repo/.vercel/project.json': JSON.stringify({ projectId: 'prj_1', orgId: 'team_1' }) },
    command: argv => (argv[0] === 'vercel' ? ran(JSON.stringify({ deployments: [] })) : undefined),
  })
  const ui = await open($, clock)
  const vercel = sent.envs.filter(e => e.argv.startsWith('vercel '))
  expect(vercel.length).toBeGreaterThan(0)
  for (const v of vercel) expect(v.env).toEqual({ VERCEL_TELEMETRY_DISABLED: '1' })
  expect(await lineOf(ui, 'no deployments yet')).toBe('no deployments yet: Vercel')
  await ui.unmount()
})

test('vercel signed out says why in its own words, from the JSON it prints, and keeps the last answer', ALONE_SLOW, async ($, on) => {
  let isOut = false
  const deployments = { contextName: 'malek', deployments: [{ id: 'dpl_' + 'a1B2c3D4e5F6', url: 'my-app-abc123.vercel.app', state: 'READY', target: 'production', createdAt: T0 - 600_000 }] }
  const { clock } = world(on, {
    record: recordText({}, ''),
    dirs: { '/work/repo': ['.vercel'] },
    files: { '/work/repo/.vercel/project.json': JSON.stringify({ projectId: 'prj_1', orgId: 'team_1' }) },
    command: argv =>
      argv[0] !== 'vercel' ? undefined
      : isOut ? ran(JSON.stringify({ status: 'error', reason: 'login_required', message: 'The saved login is not valid or has expired.' }), 1)
      : ran(JSON.stringify(deployments)),
  })
  const ui = await open($, clock, 'terminal', 90)
  isOut = true
  await clock.advance(60_000)
  const lines = await textOf(ui)
  expect(lines).toContain('✕ vercel gave no answer: The saved login is not valid or has expired.')
  expect(lines).toContain('  below: what was read 1m ago')
  expect(lines.some(t => t.startsWith('✓ production ready'))).toBe(true)
  await ui.unmount()
})

const WORKFLOWS_ONLY = { record: recordText({}, ''), dirs: { '/work/repo': ['.github'], '/work/repo/.github/workflows': ['ci.yml'] }, files: {} }
const remoteAt = (url: string) => `origin\t${url} (fetch)\norigin\t${url} (push)\n`
const isHostsList = (argv: readonly string[]) => argv.join(' ') === 'gh auth status --json hosts --active --no-refresh'
const signIns = (...hosts: string[]) => ran(JSON.stringify({ hosts: Object.fromEntries(hosts.map(h => [h, [{ active: true, host: h, login: 'octo', state: 'success' }]])) }))

test("the runs of a company's own GitHub are asked of that GitHub, by name, once gh is known to be signed in there", ALONE_SLOW, async ($, on) => {
  const { clock, sent } = world(on, {
    ...WORKFLOWS_ONLY,
    command: argv => (argv.join(' ') === 'git remote -v' ? ran(remoteAt('https://ghe.acme.example/acme/shop.git')) : isHostsList(argv) ? signIns('github.com', 'ghe.acme.example') : argv[1] === 'api' ? ran(JSON.stringify([{ ...RUN, conclusion: 'success', url: 'https://ghe.acme.example/acme/shop/actions/runs/51692668090' }])) : undefined),
  })
  const ui = await open($, clock, 'terminal', 100)
  const gh = sent.argv.filter(a => a[0] === 'gh')
  // First gh's own list of sign-ins, which names no host; only then the server.
  expect(gh[0]).toEqual(['gh', 'auth', 'status', '--json', 'hosts', '--active', '--no-refresh'])
  expect(gh[1]?.slice(0, 7)).toEqual(['gh', 'api', '--hostname', 'ghe.acme.example', '--method', 'GET', 'repos/acme/shop/actions/runs?per_page=30'])
  expect(gh.some(a => a.join(' ').includes('github.com'))).toBe(false)
  expect(gh.every(a => !a.join(' ').includes('{owner}'))).toBe(true)
  // The account comes from that list: the server is not asked who gh is.
  expect(gh.filter(a => a[1] === 'auth')).toHaveLength(1)
  expect(await lineOf(ui, 'as octo')).toBe("as octo, gh's own sign-in · acme/shop on ghe.acme.example")
  // The sign-in is not asked about again at every read.
  await clock.advance(3 * 60_000)
  expect(sent.argv.filter(isHostsList)).toHaveLength(1)
  expect(sent.argv.filter(a => a[1] === 'api').length).toBeGreaterThan(2)
  await ui.unmount()
})

test("a remote on a server gh isn't signed in to is sent nothing: gh would hand it the company's token", ALONE_SLOW, async ($, on) => {
  let url = ''
  const { clock, sent, reset } = world(on, { ...WORKFLOWS_ONLY, command: argv => (argv.join(' ') === 'git remote -v' ? ran(remoteAt(url)) : isHostsList(argv) ? signIns('github.com') : undefined) })
  for (const [remote, host] of [
    ['https://git.stranger.example/acme/shop.git', 'git.stranger.example'],
    ['https://' + 'tok' + 'en@evil.example/o/r.git', 'evil.example'],
    ['ssh://git@10.0.0.5:2222/o/r.git', '10.0.0.5'],
  ] as const) {
    url = remote
    reset()
    const ui = await open($, clock, 'terminal', 100)
    await clock.advance(2 * 60_000)
    const gh = sent.argv.filter(a => a[0] === 'gh')
    expect(gh.length).toBeGreaterThan(0)
    // Nothing but the list of sign-ins: no runs, no `gh run view`, no `gh auth status --hostname`.
    expect([host, gh.filter(a => !isHostsList(a))]).toEqual([host, []])
    expect([host, sent.argv.some(a => a[0] !== 'git' && a.join(' ').includes(host))]).toEqual([host, false])
    expect(await textOf(ui)).toContain(`✕ runs not read: gh isn't signed in to ${host}`)
    await ui.unmount()
  }
})

test('when gh cannot say where it is signed in, a company server is not asked', ALONE_SLOW, async ($, on) => {
  const remote = remoteAt('git@ghe.acme.example:acme/shop.git')
  const silent = world(on, { ...WORKFLOWS_ONLY, command: argv => (argv.join(' ') === 'git remote -v' ? ran(remote) : isHostsList(argv) ? ran('', 1, 'gh: could not read its configuration') : undefined) })
  const ui = await open($, silent.clock, 'terminal', 100)
  expect(silent.sent.argv.filter(a => a[0] === 'gh' && !isHostsList(a))).toEqual([])
  expect(await textOf(ui)).toContain('✕ runs not read: gh did not say where it is signed in: gh: could not read its configuration')
  await ui.unmount()
})

test('GH_HOST naming the folder\u2019s server is the person\u2019s word: its runs are asked', ALONE_SLOW, async ($, on) => {
  const { clock, sent } = world(on, {
    ...WORKFLOWS_ONLY,
    env: { GH_HOST: 'ghe.acme.example' },
    command: argv => (argv.join(' ') === 'git remote -v' ? ran(remoteAt('git@ghe.acme.example:acme/shop.git')) : isHostsList(argv) ? signIns('github.com') : argv[1] === 'api' ? ran('[]') : undefined),
  })
  const ui = await open($, clock, 'terminal', 100)
  expect(sent.argv.filter(a => a[0] === 'gh')[0]?.slice(0, 4)).toEqual(['gh', 'api', '--hostname', 'ghe.acme.example'])
  await ui.unmount()
})

test("GitHub's own hosts are asked as before, with no list of sign-ins first", ALONE_SLOW, async ($, on) => {
  const { clock, sent } = world(on, { record: RECORD })
  const ui = await open($, clock)
  expect(sent.argv.filter(isHostsList)).toEqual([])
  expect(sent.argv.filter(a => a[0] === 'gh')[0]?.slice(0, 4)).toEqual(['gh', 'api', '--hostname', 'github.com'])
  await ui.unmount()
})

test('a folder whose remotes leave the repository unclear asks gh nothing, and says why', ALONE_SLOW, async ($, on) => {
  const remotes = 'a\tgit@github.com:me/shop.git (fetch)\nb\tgit@github.com:you/shop.git (fetch)\n'
  const { clock, sent } = world(on, { record: recordText({}, ''), dirs: { '/work/repo': ['.github'], '/work/repo/.github/workflows': ['ci.yml'] }, files: {}, command: argv => (argv.join(' ') === 'git remote -v' ? ran(remotes) : undefined) })
  const ui = await open($, clock, 'terminal', 100)
  expect(sent.argv.filter(a => a[0] === 'gh')).toEqual([])
  expect(await textOf(ui)).toContain('✕ runs not read: remotes a, b and no origin: which repository is unclear')
  await ui.unmount()
})

test('a section once not used here whose read now fails shows the failure, its age and what was last read', ALONE_SLOW, async ($, on) => {
  let isDown = false
  const { clock } = world(on, {
    record: RECORD,
    google: path => (path.includes('/backends') ? (isDown ? { status: 503, body: { error: { code: 503, message: 'The service is currently unavailable.' } } } : DISABLED) : undefined),
  })
  const ui = await open($, clock, 'terminal', 80)
  expect(await lineOf(ui, 'not used here')).toBe('not used here: App Hosting')
  isDown = true
  await clock.advance(60_000)
  const lines = await textOf(ui)
  expect(lines).toContain('App Hosting · ✕ read failed 0s ago')
  expect(lines).toContain('✕ Google answered 503: The service is currently unavailable.')
  expect(lines).toContain('  read 1m ago: not used here')
  expect(lines.some(t => t.startsWith('not used here'))).toBe(false)
  await ui.unmount()
})

test('a run held for a person is read at the idle pace, and its time does not count up', ALONE_SLOW, async ($, on) => {
  const held = { ...RUN, conclusion: 'action_required', event: 'push', headRepository: 'malekbensliman/agent-kit' }
  const { clock, sent } = world(on, { record: recordText({}, ''), dirs: { '/work/repo': ['.github'], '/work/repo/.github/workflows': ['ci.yml'] }, files: {}, command: argv => (isRunList(argv) ? ran(JSON.stringify([held])) : undefined) })
  const ui = await open($, clock)
  await clock.advance(10 * 60_000)
  expect(sent.argv.filter(isRunList).length).toBeLessThanOrEqual(11)
  expect(await lineOf(ui, '◆ CI needs action')).toBe('◆ CI needs action 0123456 40m ago · 2:00')
  expect(await textOf(ui)).toContain('  on band · push')
  await ui.unmount()
})

test("the band note fits a narrow band, and is cut, never wrapped", { options: { ...ALONE, band: false }, timeoutMs: SLOW_MS }, async ($, on) => {
  const { clock } = world(on, { record: RECORD })
  const ui = await open($, clock)
  await ui.unmount()
  for (const columns of [28, 48, 80]) {
    const band = await $.ui.mount({ ...BAND, props: { ...BAND.props, bodyColumns: columns }, surface: 'terminal' })
    const segment = await band.find({ type: 'Box', key: 'segment-services' } as never)
    const texts = segment ? (await band.findAll({ type: 'Text' })).filter(t => t.props.wrap === 'truncate').map(t => t.text) : []
    const used = texts.reduce((n, t, i) => n + [...t].length + (i ? 1 : 0), 0)
    expect([columns, used <= columns, texts.length > 0]).toEqual([columns, true, true])
    await band.unmount()
  }
})

test('a provider address holding a control byte blanks nothing: the tab is drawn, the address left out', ALONE_SLOW, async ($, on) => {
  const evil = 'https://api-7hq2c5x3ka-uc.a.run.app/\u001b]8;;https://evil.example/\u0007x\u001b]8;;\u0007'
  const { clock } = world(on, {
    record: RECORD,
    google: path => (path.endsWith('/us-central1/services') ? { status: 200, body: { services: [{ name: `projects/${P}/locations/us-central1/services/api`, uri: evil, terminalCondition: { state: 'CONDITION_SUCCEEDED' }, updateTime: at(60) }] } } : undefined),
  })
  for (const surface of SURFACES) {
    const ui = await open($, clock, surface)
    const lines = await textOf(ui)
    expect(lines.length).toBeGreaterThan(20)
    expect(JSON.stringify(await ui.drawn())).not.toContain('\u001b')
    await ui.unmount()
  }
})

test("with no Firebase project named, the header says so and each Firebase section names the project it reads", ALONE_SLOW, async ($, on) => {
  const { clock } = world(on, { record: RECORD, files: {} })
  const ui = await open($, clock, 'terminal', 80)
  const lines = await textOf(ui)
  expect(lines).toContain(`GCP ${P} · Firebase project unknown`)
  expect(lines.some(t => t.startsWith(`App Hosting in ${P}`))).toBe(true)
  await ui.unmount()
})

// What the tests at 458f191 left unproved (the review's mutations).

test('a new record is read at the next tick: another project, another token, nothing of the old', ALONE_SLOW, async ($, on) => {
  const { clock, sent, files } = world(on, { record: RECORD })
  const ui = await open($, clock, 'terminal', 80)
  expect(await textOf(ui)).toContain('✕ onUserCreate failed 12m ago')
  files[RECORD_PATH] = recordText({ CLOUDSDK_CORE_PROJECT: 'kiosk-test-2', CLOUDSDK_CORE_ACCOUNT: 'me@kiosk.io' }, '', '/work/repo')
  await clock.advance(10_000)
  const lines = await textOf(ui)
  expect(lines).toContain(`GCP kiosk-test-2 · Firebase ${P}`)
  expect(lines.some(t => t.startsWith('Cloud Run in kiosk-test-2'))).toBe(true)
  expect(lines.some(t => t.startsWith('✓ api ready'))).toBe(false)
  expect(sent.argv.filter(a => a.includes('print-access-token')).length).toBe(2)
  await ui.unmount()
})

test('Refresh reads the record again at once', ALONE_SLOW, async ($, on) => {
  const { clock, files } = world(on, { record: RECORD })
  const ui = await open($, clock, 'terminal', 80)
  files[RECORD_PATH] = recordText({ CLOUDSDK_CORE_PROJECT: 'kiosk-test-2', CLOUDSDK_CORE_ACCOUNT: 'me@kiosk.io' }, '', '/work/repo')
  await ui.press({ key: 'refresh' })
  await clock.settle()
  expect(await textOf(ui)).toContain(`GCP kiosk-test-2 · Firebase ${P}`)
  await ui.unmount()
})

test('the token is asked again once it is old', ALONE_SLOW, async ($, on) => {
  // Two sections only, so that 46 minutes on the clock stay quick.
  const { clock, sent } = world(on, { record: RECORD, dirs: { '/work/repo': ['package.json'] }, files: {} })
  const ui = await open($, clock)
  await clock.advance(44 * 60_000)
  expect(sent.argv.filter(a => a.includes('print-access-token')).length).toBe(1)
  await clock.advance(2 * 60_000)
  expect(sent.argv.filter(a => a.includes('print-access-token')).length).toBe(2)
  await ui.unmount()
})

test('one read of a section at a time: a slow one is not asked again while it runs', ALONE_SLOW, async ($, on) => {
  const { clock, count } = world(on, { record: RECORD, delayMs: 25_000 })
  const ui = await open($, clock)
  const backends = `/v1/projects/${P}/locations/-/backends`
  await clock.advance(20_000)
  expect(count(backends)).toBe(1)
  await ui.unmount()
})

for (const how of ['cwd', 'end'] as const) {
  test(`${how === 'cwd' ? 'a folder change' : 'the session ending'} cancels what is under way, and its answers are thrown away`, ALONE_SLOW, async ($, on) => {
    const { clock, sent } = world(on, { record: RECORD, delayMs: 15_000 })
    const ui = await open($, clock)
    const underWay = sent.fetches.length
    expect(underWay).toBeGreaterThan(0)
    sent.cancelled = 0
    if (how === 'cwd') await $.classic.CwdChanged({ old_cwd: '/work/repo', new_cwd: '/work/repo' } as never)
    else await $.session.end({ reason: 'prompt_input_exit', sessionId: 's1' } as never)
    expect([how, sent.cancelled >= underWay]).toEqual([how, true])
    await clock.advance(20_000)
    expect((await textOf(ui)).includes('✕ onUserCreate failed 12m ago') && how === 'end').toBe(false)
    await ui.unmount()
  })
}

test("a list past three pages is read no further, and says so", ALONE_SLOW, async ($, on) => {
  let page = 0
  const { clock, count } = world(on, {
    record: RECORD,
    google: path => (path.endsWith('/-/functions') ? { status: 200, body: { functions: [{ name: `projects/${P}/locations/us-central1/functions/f${page}`, state: 'ACTIVE' }], nextPageToken: `t${++page}` } } : undefined),
  })
  const ui = await open($, clock, 'terminal', 80)
  expect(count(`/v2/projects/${P}/locations/-/functions`)).toBe(3)
  expect(await textOf(ui)).toContain('first 3 functions read; more not read')
  await ui.unmount()
})

test('past twelve things that need a look, the rest are counted', ALONE_SLOW, async ($, on) => {
  const functions = { functions: Array.from({ length: 15 }, (_, i) => ({ name: `projects/${P}/locations/us-central1/functions/f${i}`, state: 'FAILED', updateTime: at(i) })) }
  const { clock } = world(on, { record: RECORD, google: path => (path.endsWith('/-/functions') ? { status: 200, body: functions } : undefined) })
  const ui = await open($, clock)
  expect(await textOf(ui)).toContain('… 3 more not shown')
  await ui.unmount()
})

test("Cloud Run's services that another product runs are left out, and counted", ALONE_SLOW, async ($, on) => {
  const managed = { name: `projects/${P}/locations/us-central1/services/ssrweb`, labels: { 'goog-managed-by': 'firebase-app-hosting' }, terminalCondition: { state: 'CONDITION_SUCCEEDED' } }
  const { clock } = world(on, {
    record: RECORD,
    google: path => (path.endsWith('/us-central1/services') ? { status: 200, body: { services: [...((GOOGLE[path] as { services: unknown[] }).services), managed] } } : undefined),
  })
  const ui = await open($, clock, 'terminal', 80)
  const lines = await textOf(ui)
  expect(lines).toContain('1 more service run by App Hosting, shown there')
  // Two healthy services would fold into one line that names both: it is named nowhere.
  expect(lines.filter(t => t.includes('ssrweb'))).toEqual([])
  expect(lines.some(t => t.startsWith('✓ api ready'))).toBe(true)
  await ui.unmount()
})

test("a Vercel preview that failed warns before Ask: it can be anyone's pull request", ALONE_SLOW, async ($, on) => {
  const deployments = { deployments: [{ id: 'dpl_' + 'a1B2c3D4e5F6', url: 'my-app-abc123.vercel.app', state: 'ERROR', target: null, createdAt: T0 - 600_000, meta: { githubCommitRef: 'patch-1', githubPrId: '7' } }] }
  const { clock } = world(on, {
    record: recordText({}, ''),
    dirs: { '/work/repo': ['.vercel'] },
    files: { '/work/repo/.vercel/project.json': JSON.stringify({ projectId: 'prj_1', orgId: 'team_1' }) },
    command: argv => (argv[0] === 'vercel' && argv[1] === 'list' ? ran(JSON.stringify(deployments)) : argv[0] === 'vercel' ? ran('{}') : undefined),
  })
  const ui = await open($, clock, 'terminal', 80)
  expect(await textOf(ui)).toContain("  ◆ a pull request: its log may hold anyone's words")
  await ui.unmount()
})

test('nothing goes out but GETs and commands the table holds, Vercel and health checks included', { options: { ...ALONE, servicesHealthChecks: true }, timeoutMs: SLOW_MS }, async ($, on) => {
  const deployments = { deployments: [{ id: 'dpl_' + 'a1B2c3D4e5F6', url: 'my-app-abc123.vercel.app', state: 'ERROR', target: 'production', createdAt: T0 - 600_000 }] }
  const { clock, sent } = world(on, {
    record: RECORD,
    dirs: { ...DIRS, '/work/repo': [...(DIRS['/work/repo'] as string[]), '.vercel'] },
    files: { ...FILES, '/work/repo/.vercel/project.json': JSON.stringify({ projectId: 'prj_1', orgId: 'team_1' }) },
    command: argv => (argv[0] === 'vercel' && argv[1] === 'list' ? ran(JSON.stringify(deployments)) : argv[0] === 'vercel' ? ran('{}') : undefined),
  })
  const ui = await open($, clock)
  await ui.press({ key: 'health' })
  await ui.press({ key: 'refresh' })
  await clock.advance(10 * 60_000)
  expect(sent.fetches.length).toBeGreaterThan(20)
  const vercel = sent.argv.filter(a => a[0] === 'vercel').map(a => a[1])
  expect([...new Set(vercel)].sort()).toEqual(['inspect', 'list'])
  for (const f of sent.fetches) expect([f.url, f.method, f.redirect, Boolean(googleSendOf(f.url) || isHealthUrl(f.url))]).toEqual([f.url, 'GET', 'manual', true])
  for (const argv of sent.argv) expect([argv.join(' '), commandOf(argv) !== undefined]).toEqual([argv.join(' '), true])
  await ui.unmount()
})

test('a build that finishes chimes done, when sounds are on', { options: { ...ALONE, sounds: true }, timeoutMs: SLOW_MS }, async ($, on) => {
  let state = 'DEPLOYING'
  const { clock, sent } = world(on, { record: RECORD, google: path => (path.endsWith('/-/functions') ? { status: 200, body: { functions: [{ name: `projects/${P}/locations/us-central1/functions/f`, state }] } } : undefined) })
  const ui = await open($, clock)
  state = 'ACTIVE'
  await clock.advance(10_000)
  expect(sent.chimes.filter(c => c.includes('done')).length).toBe(1)
  await ui.unmount()
})

test('a health check under way when the folder changes is thrown away', ALONE_SLOW, async ($, on) => {
  const { clock, cwd } = world(on, { record: RECORD, delayMs: 5_000 })
  const ui = await open($, clock)
  await clock.advance(20_000)
  void ui.press({ key: 'health' })
  await clock.settle()
  cwd.value = '/work/repo'
  await $.classic.CwdChanged({ old_cwd: '/work/repo', new_cwd: '/work/repo' } as never)
  await clock.advance(30_000)
  expect((await textOf(ui)).some(t => t.includes('health 204'))).toBe(false)
  await ui.unmount()
})

test('hidden mid-read, no section is left saying it reads', ALONE_SLOW, async ($, on) => {
  const { clock, isShown } = world(on, { record: RECORD, delayMs: 15_000 })
  const ui = await open($, clock)
  expect((await textOf(ui)).some(t => t.includes('reading…'))).toBe(true)
  isShown.value = false
  await clock.advance(10_000)
  expect((await textOf(ui)).some(t => t.includes('reading…'))).toBe(false)
  await ui.unmount()
})

test("an answer that isn't a list page, a region that gave no answer, and a page token handed back are each said, never an empty project", ALONE_SLOW, async ($, on) => {
  const { clock, count } = world(on, {
    record: RECORD,
    google: (path, headers) =>
      path.endsWith('/-/backends') ? { status: 200, body: [] }
      : path.endsWith('/-/functions') ? { status: 200, body: { unreachable: ['us-central1', 'europe-west4'] } }
      : path.endsWith('/sites') ? { status: 200, body: { sites: [{ name: `projects/${P}/sites/${P}` }], nextPageToken: 'same' } }
      : (void headers, undefined),
  })
  const ui = await open($, clock, 'terminal', 100)
  const lines = await textOf(ui)
  expect(lines).toContain("✕ Google answered in a way the cockpit doesn't know")
  expect(lines).toContain('no answer from us-central1, europe-west4')
  expect(lines).toContain('1 site read; Google gave the same page twice, so the rest were not read')
  expect(count(`/v1beta1/projects/${P}/sites`)).toBe(2)
  expect(lines.some(t => t.startsWith('not used here'))).toBe(false)
  await ui.unmount()
})

// ── found when the fixes were checked again ──

test("a credential that gh echoes in its error is never drawn, nor kept in state", { options: { ...ALONE, band: false }, timeoutMs: SLOW_MS }, async ($, on) => {
  const key = 'ghp' + '_' + 'a1B2c3D4e5F6'.repeat(3)
  const pw = 'hunter' + '2word'
  const { clock, sent } = world(on, { record: RECORD, command: argv => (isRunList(argv) ? ran('', 1, `gh: Bad credentials for ${key} db_password: ${pw}\n`) : undefined) })
  const ui = await open($, clock, 'terminal', 100)
  expect(await textOf(ui)).toContain('✕ gh gave no answer: gh: Bad credentials for … db_password: …')
  const all = JSON.stringify(await ui.drawn()) + sent.writes.join('')
  expect([all.includes(key.slice(0, 24)), all.includes(pw)]).toEqual([false, false])
  await ui.unmount()
})

test("gcloud failing once as the context is read again keeps the project and all that was read, and says why", ALONE_SLOW, async ($, on) => {
  let isDown = false
  const { clock, sent, count } = world(on, {
    record: RECORD,
    command: argv => (isDown && isRecordedGcloud(argv, 'config', 'list', '--format=json') ? ran('', 1, 'ERROR: (gcloud.config.list) timed out') : undefined),
  })
  const ui = await open($, clock, 'terminal', 100)
  const fns = `/v2/projects/${P}/locations/-/functions`
  expect(await textOf(ui)).toContain('✕ onUserCreate failed 12m ago')
  isDown = true
  await clock.advance(70_000)
  let lines = await textOf(ui)
  // The header keeps the project and says since when gcloud is silent; the sections stay, and are read on.
  expect(lines).toContain(`GCP and Firebase ${P}`)
  expect(lines).toContain('✕ project as read 1m ago')
  expect(lines).toContain('  gcloud gave no answer: timed out')
  expect(lines).toContain('✕ onUserCreate failed 13m ago')
  expect(lines.some(t => t.startsWith('◐ web building'))).toBe(true)
  expect(lines.some(t => t.startsWith('not asked'))).toBe(false)
  expect(count(fns)).toBe(2)
  await clock.advance(60_000)
  expect(await textOf(ui)).toContain('✕ project as read 2m ago')
  // gcloud answers again: the note goes, and nothing had to be asked anew: one token throughout.
  isDown = false
  await clock.advance(70_000)
  lines = await textOf(ui)
  expect(lines.some(t => t.includes('gcloud gave no answer'))).toBe(false)
  expect(lines).toContain(`GCP and Firebase ${P}`)
  expect(sent.argv.filter(a => a.includes('print-access-token'))).toHaveLength(1)
  await ui.unmount()
})

test("gcloud silent from the first reading is said as before: there is nothing older to keep", ALONE_SLOW, async ($, on) => {
  const { clock, sent } = world(on, { record: RECORD, command: argv => (isRecordedGcloud(argv, 'config', 'list', '--format=json') ? ran('', 1, 'ERROR: (gcloud.config.list) timed out') : undefined) })
  const ui = await open($, clock, 'terminal', 100)
  await clock.advance(70_000)
  const lines = await textOf(ui)
  expect(lines).toContain('✕ gcloud gave no answer: timed out')
  expect(lines).toContain('not asked, gcloud gave no answer: App Hosting, Cloud Run, Cloud Functions, Hosting')
  expect(sent.fetches).toEqual([])
  await ui.unmount()
})

test('git not answering once keeps the repository the runs are read from', ALONE_SLOW, async ($, on) => {
  let isDown = false
  const { clock, sent } = world(on, { record: RECORD, command: argv => (isDown && argv[0] === 'git' ? ran('', 124, 'git: timed out') : undefined) })
  const ui = await open($, clock)
  isDown = true
  sent.argv.length = 0
  await clock.advance(70_000)
  const lines = await textOf(ui)
  expect(lines.some(t => t.includes('runs not read'))).toBe(false)
  expect(lines).toContain(`GCP and Firebase ${P}`)
  expect(lines.some(t => t.startsWith('GitHub Actions · read'))).toBe(true)
  expect(sent.argv.filter(a => a.includes('print-access-token'))).toEqual([])
  await ui.unmount()
})

test('a health check leaves Cloud Run alone until the functions are read: a service there may be a function', ALONE_SLOW, async ($, on) => {
  let isDown = true
  const SERVICE = `projects/${P}/locations/us-central1/services/nightlyreport`
  const asFunction = { name: SERVICE, uri: 'https://nightlyreport-7hq2c5x3ka-uc.a.run.app', terminalCondition: { state: 'CONDITION_SUCCEEDED' } }
  const { clock, sent } = world(on, {
    record: RECORD,
    google: path =>
      path.endsWith('/us-central1/services') ? { status: 200, body: { services: [...(GOOGLE[path] as { services: unknown[] }).services, asFunction] } }
      : path.endsWith('/-/functions') && isDown ? { status: 503, body: { error: { code: 503, message: 'unavailable' } } }
      : path.endsWith('/-/functions') ? { status: 200, body: { functions: [{ name: `projects/${P}/locations/us-central1/functions/nightlyReport`, state: 'ACTIVE', serviceConfig: { service: SERVICE, uri: asFunction.uri } }] } }
      : undefined,
  })
  const ui = await open($, clock)
  const outside = () => sent.fetches.filter(f => !googleSendOf(f.url)).map(f => f.url)
  await ui.press({ key: 'health' })
  // Hosting is checked; nothing in Cloud Run is, while what is a function there is unknown.
  expect(outside()).toContain(`https://${P}.web.app`)
  expect(outside().filter(u => u.includes('.run.app'))).toEqual([])
  // Once the functions are read, the service that is none is checked, and the function never.
  isDown = false
  await clock.advance(130_000)
  await ui.press({ key: 'health' })
  expect(outside()).toContain('https://api-7hq2c5x3ka-uc.a.run.app')
  expect(outside().filter(u => u.includes('nightlyreport'))).toEqual([])
  await ui.unmount()
})

test('a tab hidden between two gh calls asks nothing more: the read under way stops where it is', ALONE_SLOW, async ($, on) => {
  const second = { ...RUN, databaseId: 51692668091, workflowName: 'Deploy', url: 'https://github.com/malekbensliman/agent-kit/actions/runs/51692668091' }
  let sleep: (ms: number) => Promise<void> = async () => undefined
  const made = world(on, {
    record: recordText({}, ''),
    dirs: { '/work/repo': ['.github'], '/work/repo/.github/workflows': ['ci.yml'] },
    files: {},
    command: argv => (isRunList(argv) ? ran(JSON.stringify([RUN, second])) : argv.join(' ').startsWith('gh run view') ? sleep(15_000).then(() => ran(JSON.stringify(JOBS))) : undefined),
  })
  const { clock, sent, isShown } = made
  sleep = ms => clock.sleep(ms)
  const ui = await open($, clock)
  const views = () => sent.argv.filter(a => a.join(' ').startsWith('gh run view')).length
  // Two runs failed: the first is being read, the second waits its turn.
  expect(views()).toBe(1)
  isShown.value = false
  await clock.advance(60_000)
  expect(views()).toBe(1)
  expect(sent.argv.filter(a => a.join(' ').startsWith('gh auth')).length).toBe(0)
  await ui.unmount()
})

// ── a drawing that fails ──

test('a drawing that fails says so in the pane, in one line, and a press that fails rejects nothing', ALONE_SLOW, async ($, on) => {
  const refusal = { why: '' }
  // The world's clock, refused while a reason is set: an event takes one hook, so this one wraps the mock's.
  const refusing = ((event: string, ...rest: unknown[]) => {
    if (event !== 'clock.now') return (on as unknown as (...all: unknown[]) => unknown)(event, ...rest)
    const answer = rest[rest.length - 1] as (...all: unknown[]) => unknown
    return (on as unknown as (...all: unknown[]) => unknown)('clock.now', (...all: unknown[]) => {
      if (refusal.why) throw new Error(refusal.why)
      return answer(...all)
    })
  }) as unknown as On
  const { clock, sent, reset } = world(refusing, { record: RECORD })
  for (const surface of SURFACES) {
    reset()
    const ui = await open($, clock, surface)
    expect((await textOf(ui)).join('\n')).not.toContain('could not draw')
    // A press whose work is refused: nothing rejects into the engine.
    refusal.why = 'no clock'
    await ui.press({ key: 'health' })
    await ui.press({ key: 'refresh' })
    await clock.settle()
    await ui.unmount()
    // A test's hook that throws is skipped, so the mod hears the engine's own words: nothing answers the clock.
    const failed = await $.ui.mount({ ...tab(PANE, { columns: 60, rows: 80 }), surface })
    const lines = await failed.findAll({ type: 'Text' })
    const said = lines.map(t => t.text).join('\n')
    expect(lines.length).toBe(1)
    expect(lines[0]!.props.color).toBe('error')
    expect(said.startsWith('The Services tab could not draw: ')).toBe(true)
    expect(said).toContain('clock.now')
    expect(said).not.toContain('\n')
    expect(said.length <= 160).toBe(true)
    await failed.unmount()
    // Once the clock answers again, so does the tab.
    refusal.why = ''
    const again = await $.ui.mount({ ...tab(PANE, { columns: 60, rows: 80 }), surface })
    await clock.settle()
    expect((await textOf(again)).join('\n')).not.toContain('could not draw')
    await again.unmount()
    await $.session.end({ reason: 'prompt_input_exit', sessionId: 's1' } as never)
    await clock.settle()
  }
  expect(sent.prompts.length).toBe(0)
})

test('git is asked in English, with no lock taken and nothing fetched; no other tool gets those variables', ALONE_SLOW, async ($, on) => {
  // In a French terminal git says "fatal : ni ceci ni aucun de ses répertoires parents n'est un dépôt git".
  const { clock, sent } = world(on, { record: RECORD })
  const ui = await open($, clock)
  const gits = sent.envs.filter(e => e.argv.startsWith('git '))
  expect([...new Set(gits.map(e => e.argv))].sort()).toEqual(['git remote -v', 'git rev-parse --show-toplevel'])
  for (const git of gits) expect([git.argv, git.env]).toEqual([git.argv, { LC_ALL: 'C', GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: 'none' }])
  const others = sent.envs.filter(e => !e.argv.startsWith('git '))
  expect(others.length > 0).toBe(true)
  for (const other of others) expect([other.argv.slice(0, 20), Object.keys(other.env ?? {}).some(name => name.startsWith('GIT_') || name === 'LC_ALL')]).toEqual([other.argv.slice(0, 20), false])
  await ui.unmount()
})

test('when vercel says the linked project is gone, nothing it lists is drawn; a renamed project is drawn, each row with its own name', ALONE_SLOW, async ($, on) => {
  const made = (name: string, state: string, minutesAgo: number, branch = 'main') => ({
    id: 'dpl_' + (name + branch).replace(/\W/g, '').padEnd(12, 'x'),
    url: `${name}-${branch}-acme.vercel.app`,
    name,
    state,
    target: branch === 'main' ? 'production' : null,
    createdAt: T0 - minutesAgo * 60_000,
    meta: { githubCommitRef: branch },
  })
  const GONE = 'Your Project was either deleted, transferred to a new Team, or you don’t have access to it anymore.\n'
  const FOUND = "the Vercel project this folder is linked to wasn't found (deleted, moved, or not yours to see)"
  const stages: { link: object; stderr: string; list: object[]; isFound: boolean; shows: string[] }[] = [
    // As vercel says it, exit code 0.
    { link: { projectId: 'prj_1', orgId: 'team_1' }, stderr: GONE, list: [made('blog', 'READY', 10), made('docs', 'ERROR', 10, 'fix')], isFound: false, shows: [] },
    // Renamed in Vercel's dashboard: the deployments hold both names, the link file the old one.
    { link: { projectId: 'prj_1', orgId: 'team_1', projectName: 'shop' }, stderr: '', list: [made('shop-web', 'READY', 5), made('shop', 'READY', 60), made('shop', 'READY', 90, 'fix')], isFound: true, shows: ['shop-web-main', 'shop-fix'] },
  ]
  let stage = stages[0]!
  const { clock, sent, files } = world(on, {
    record: recordText({}, ''),
    dirs: { '/work/repo': ['.vercel'] },
    files: { '/work/repo/.vercel/project.json': JSON.stringify(stage.link) },
    command: argv => (argv[0] === 'vercel' && argv[1] === 'list' ? ran(JSON.stringify({ contextName: 'acme', deployments: stage.list }), 0, stage.stderr) : undefined),
  })
  const ui = await open($, clock)
  for (const [n, next] of stages.entries()) {
    stage = next
    files['/work/repo/.vercel/project.json'] = JSON.stringify(stage.link)
    await ui.press({ key: 'refresh' })
    await clock.settle()
    // Deployments that are all well are folded to a line.
    if (stage.isFound) await ui.press({ key: 'fold-vercel' })
    const drawn = JSON.stringify(await ui.drawn())
    expect([n, ['blog-main', 'docs-fix', 'shop-web-main', 'shop-main', 'shop-fix'].filter(url => drawn.includes(url))]).toEqual([n, stage.shows])
    const said = (await textOf(ui)).join(' ').replace(/\s+/g, ' ')
    expect([n, said.includes(FOUND)]).toEqual([n, !stage.isFound])
    expect(said).not.toContain('no deployments yet')
    if (stage.isFound) {
      expect(said).toContain('deployed as shop-web')
      expect(said).toContain('deployed as shop ')
    }
  }
  // No deployment of a project that is gone is inspected.
  expect(sent.argv.filter(a => a[0] === 'vercel' && a[1] === 'inspect')).toEqual([])
  await ui.unmount()
})
