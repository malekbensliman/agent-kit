// Reading the providers: which project and account, Google's REST APIs under
// the session record's own gcloud token, gh and vercel in the folder. Every
// request is made from an entry of sends.ts and checked against it again.
//
// The token is a secret: it lives in this file's memory only, goes nowhere
// but an `Authorization` header to `https://*.googleapis.com`, with redirects
// off, and is dropped when the tab hides or the record changes.
//
// Function declarations on purpose: `$` crosses an import only into one.
import type { EngineInterface, HttpInit, HttpResponse } from 'claude-code'

import type { ServiceId, ServiceItem, ServicesHeader } from '../../types'
import { firebaseProject, readRecord } from '../band/targets'
import { gcloudArgv, isSafeName, underRecord } from '../model'
import type { SessionRecord } from '../model'
import { parseJson, readText } from '../shared/engine'
import {
  FIREBASE_SIDE,
  LIMITS,
  SHAPE,
  actionItem,
  appHostingItem,
  field,
  functionItem,
  ghAccountOf,
  githubOf,
  googleFailure,
  hostingItems,
  indexJobs,
  isObj,
  isPastRun,
  lastPart,
  latestDeployments,
  latestRuns,
  list,
  managedBy,
  managerWords,
  runItem,
  runRegions,
  titleOf,
  vercelItem,
  words,
  hasManyNames,
  isVercelGone,
  VERCEL_GONE,
} from './model'
import type { BackendDetail, GoogleFailure, ReadResult } from './model'
import { COMMANDS, NAMES, VERCEL_ENV, googleSendOf, googleUrl, isAccount, isDeploymentId, isGitHubsOwn, isHealthUrl, isProjectId, isRegion, isRunId } from './sends'
import type { GoogleSendName } from './sends'
import { askTool, askToolJson } from './tools'

// ── which project, which account ─────────────────────────────────────────────

/** What the reads need to know, kept in memory: the record's own values are here, the token never. */
export type Ctx = {
  /** Which reading this is: a read for an older one is thrown away. */
  gen: number
  /** When gcloud last answered for it. */
  at: number
  cwd: string
  root: string
  /** The record and gcloud's reading of it, as text: a change means a new context. */
  key: string
  record?: SessionRecord
  header: ServicesHeader
  /** The sections this folder has, and the Google project each reads. */
  services: { id: ServiceId; project?: string }[]
  vercelDir?: string
  /** Where the runs are read: the folder's own GitHub and repository, or why that is unclear. */
  github?: { host: string; repo: string } | { why: string }
  /** Cancels this context's requests: aborted when its generation ends. */
  signal?: AbortSignal
}

const PROJECT_VARS = ['CLOUDSDK_CORE_PROJECT', 'GOOGLE_CLOUD_PROJECT', 'GCLOUD_PROJECT'] as const

const base = (path: string) => path.slice(path.lastIndexOf('/') + 1)
const str = (v: unknown) => (typeof v === 'string' ? v : '')

async function names($: EngineInterface, dir: string): Promise<string[]> {
  return $.fs.list(dir).then(
    entries => entries.map(e => e.name),
    () => [],
  )
}

async function linkedVercel($: EngineInterface, dirs: readonly string[]): Promise<string | undefined> {
  for (const dir of dirs) {
    const linked = parseJson(await readText($, `${dir}/.vercel/project.json`))
    if (isObj(linked) && typeof linked.projectId === 'string') return dir
  }
  return undefined
}

/**
 * The folder's context: the record's project and account as its own gcloud
 * reads them, the Firebase project, and which services show signs of use.
 * With no record, Google is not asked at all, whatever gcloud is set to; the
 * services the folder shows signs of are named, with why they weren't asked.
 *
 * `prev` is the folder's last whole context. A command that fails once (a
 * timeout on a busy machine) says nothing new about the folder: what `prev`
 * knew stays, and for gcloud the header says why, and since when.
 */
export async function resolveContext($: EngineInterface, cwd: string, gen: number, prev?: Ctx): Promise<Ctx> {
  const inside = await askTool($, cwd, COMMANDS.repoRoot, 15_000)
  // Outside a repository git says so; any other failure is git not answering.
  const root = inside.isOk ? inside.stdout.trim() || cwd : prev?.cwd === cwd && !/not a git repository/i.test(inside.why) ? prev.root : cwd
  // The folder and its repository both count: a monorepo keeps firebase.json beside its app.
  const [top, here, workflows, firebase, record] = await Promise.all([
    names($, root),
    cwd === root ? Promise.resolve([]) : names($, cwd),
    names($, `${root}/.github/workflows`),
    firebaseProject($, cwd, root).catch(() => undefined),
    readRecord($).catch(() => undefined),
  ])
  const hasFirebase = [...top, ...here].some(n => n === 'firebase.json' || n === '.firebaserc' || /^apphosting(?:\.[A-Za-z0-9_-]+)?\.ya?ml$/.test(n))
  const hasWorkflows = workflows.some(n => /\.ya?ml$/.test(n))
  const vercelDir = await linkedVercel($, cwd === root ? [root] : [cwd, root])
  const header: ServicesHeader = { isReady: true, folder: base(root) || root, isRecorded: Boolean(record) }
  if (record?.dir && record.dir !== root && !record.dir.startsWith(`${root}/`)) header.recordedIn = base(record.dir)

  let gcp: string | undefined
  let account: string | undefined
  let impersonating: string | undefined
  if (record) {
    // gcloudCore's own argv, asked here so a failure keeps its reason.
    const core = await askToolJson($, root, gcloudArgv(record.vars), 15_000)
    if (!core.isOk) {
      const isSame = prev && !prev.header.why && prev.cwd === cwd && prev.root === root && JSON.stringify(prev.record?.vars ?? null) === JSON.stringify(record.vars)
      if (prev && isSame) return { ...prev, gen, header: { ...prev.header, stale: { why: core.why, at: prev.at } } }
      header.why = core.why
    } else {
      const project = str(field(field(core.value, 'core'), 'project'))
      const who = str(field(field(core.value, 'core'), 'account'))
      const as = str(field(field(core.value, 'auth'), 'impersonate_service_account'))
      if (isProjectId(project)) gcp = project
      if (isAccount(who)) account = who
      // Every request then goes as the service account: the header says so.
      if (as) impersonating = isAccount(as) ? as : 'a service account'
    }
  }
  const fb = firebase && isProjectId(firebase) ? firebase : undefined
  header.gcp = gcp
  header.firebase = fb
  header.account = account
  header.impersonating = impersonating
  header.isFirebaseUnknown = hasFirebase && !fb ? true : undefined

  // Google's sections need the record, and a sign the folder uses Google: a
  // Firebase file, or a project the folder's own config names. The providers
  // then say which are used. Signs with no record, or with gcloud silent, are
  // named with the reason they weren't asked: never "nothing to watch".
  const isNamed = Boolean(record && PROJECT_VARS.some(name => record.vars[name]))
  const firebaseSide = fb ?? gcp
  const signs: ServiceId[] = hasFirebase ? ['apphosting', 'run', 'functions', 'hosting'] : isNamed ? ['run', 'functions'] : []
  const services: Ctx['services'] = []
  if (record && !header.why) {
    if (hasFirebase && firebaseSide) services.push({ id: 'apphosting', project: firebaseSide })
    if (gcp && (hasFirebase || isNamed)) services.push({ id: 'run', project: gcp })
    if (hasFirebase && firebaseSide) services.push({ id: 'functions', project: firebaseSide })
    else if (gcp && isNamed) services.push({ id: 'functions', project: gcp })
    if (hasFirebase && firebaseSide) services.push({ id: 'hosting', project: firebaseSide })
  }
  const unasked = signs.filter(id => !services.some(s => s.id === id))
  if (unasked.length) header.unasked = [...new Set(unasked)]
  if (vercelDir) services.push({ id: 'vercel' })
  let github: Ctx['github']
  if (hasWorkflows) {
    services.push({ id: 'actions' })
    const remotes = await askTool($, root, COMMANDS.gitRemotes, 10_000)
    const known = prev?.root === root && prev.github && !('why' in prev.github) ? prev.github : undefined
    github = remotes.isOk ? githubOf(remotes.stdout) : (known ?? { why: `git gave no remotes: ${remotes.why}` })
  }
  return {
    gen,
    at: await $.clock.now(),
    cwd,
    root,
    key: JSON.stringify([root, record?.vars ?? null, gcp ?? '', account ?? '', impersonating ?? '', fb ?? '', vercelDir ?? '', hasWorkflows, hasFirebase, github ?? null]),
    record,
    header,
    services,
    vercelDir,
    github,
  }
}

// ── the token ────────────────────────────────────────────────────────────────

type Token = { isOk: true; value: string } | { isOk: false; why: string }

const TOKEN_MS = 45 * 60_000

const google: { token?: { value: string; at: number; key: string }; pending?: { key: string; answer: Promise<Token> }; quotaless: Set<string> } = {
  quotaless: new Set(),
}

/** Forgets the token: the tab hid, the record changed, or Google said it was spent. */
export function dropToken() {
  google.token = undefined
  google.pending = undefined
}

// Requests under way stop with their context: the tab hid, another folder,
// another account, a new session. A context takes the signal current when it
// is made; stopping aborts that one and makes the next.
const reads = { stop: new AbortController() }

/** Cancels every request under way. */
export function stopReads() {
  reads.stop.abort()
  reads.stop = new AbortController()
}

/** The signal a context made now carries. */
export const readSignal = () => reads.stop.signal

/** A GET whose body is read as a stream, so that stopping cancels it mid-way. */
async function get($: EngineInterface, url: string, init: HttpInit, signal: AbortSignal): Promise<HttpResponse> {
  if (signal.aborted) throw new Error('stopped')
  const stream = $.http.stream(url, { ...init, method: 'GET' }, { signal })
  let text = ''
  for await (const piece of stream) text += piece.text ?? ''
  return { ...(await stream.result), text }
}

/** Forgets all a read keeps between reads: a new session or folder starts from nothing. */
export function forgetReads() {
  stopReads()
  dropToken()
  google.quotaless.clear()
  runRegionsSeen.key = ''
  accounts.gh = undefined
}

async function token($: EngineInterface, ctx: Ctx): Promise<Token> {
  if (!ctx.record) return { isOk: false, why: 'env unrecorded' }
  const account = ctx.header.account
  // The token is asked for the account the header names, never for whichever gcloud holds active.
  if (!account) return { isOk: false, why: "gcloud names no account under the record's values" }
  const now = await $.clock.now()
  const held = google.token
  if (held && held.key === ctx.key && now - held.at < TOKEN_MS) return { isOk: true, value: held.value }
  // Sections read at once share one ask.
  if (google.pending?.key === ctx.key) return google.pending.answer
  const answer = askTool($, ctx.root, underRecord(ctx.record.vars, COMMANDS.token(account)), 20_000).then((a): Token => {
    if (!a.isOk) return { isOk: false, why: `gcloud gave no token: ${a.why}` }
    const value = a.stdout.trim()
    return /^[\x21-\x7e]{20,4096}$/.test(value) ? { isOk: true, value } : { isOk: false, why: 'gcloud gave no token' }
  })
  google.pending = { key: ctx.key, answer }
  const got = await answer
  // Kept only if nothing dropped it meanwhile: a hidden tab, a changed record.
  if (google.pending?.answer === answer) {
    google.pending = undefined
    if (got.isOk) google.token = { value: got.value, at: now, key: ctx.key }
  }
  return got
}

// ── Google ───────────────────────────────────────────────────────────────────

type Got = { isOk: true; value: unknown } | { isOk: false; failure: GoogleFailure }

const STOPPED: Got = { isOk: false, failure: { kind: 'failed', why: 'stopped' } }

/**
 * One GET to Google, from an entry of the table: the token in its header, the
 * project billed for it named, redirects not followed. A spent token is
 * fetched again once; a project the account may not bill is asked once more
 * without naming it. Nothing goes out once the context has ended, even when
 * the token arrives after that.
 */
async function googleGet($: EngineInterface, ctx: Ctx, isLive: () => boolean, url: string | undefined, project: string): Promise<Got> {
  if (!url || !googleSendOf(url)) return { isOk: false, failure: { kind: 'failed', why: 'a request the cockpit does not make' } }
  const signal = ctx.signal ?? readSignal()
  for (let attempt = 0; attempt < 2; attempt++) {
    if (!isLive() || signal.aborted) return STOPPED
    const t = await token($, ctx)
    if (!isLive() || signal.aborted) return STOPPED
    if (!t.isOk) return { isOk: false, failure: { kind: 'failed', why: t.why } }
    const hasQuota = !google.quotaless.has(project)
    const headers: Record<string, string> = { Authorization: `Bearer ${t.value}`, Accept: 'application/json' }
    if (hasQuota) headers['x-goog-user-project'] = project
    let answer
    try {
      answer = await get($, url, { headers, redirect: 'manual', timeoutMs: 20_000 }, signal)
    } catch (error) {
      if (!isLive() || signal.aborted) return STOPPED
      return { isOk: false, failure: { kind: 'failed', why: `Google gave no answer: ${words(error instanceof Error ? error.message : String(error), 120) || 'no reason given'}` } }
    }
    if (answer.ok) {
      const value = parseJson(answer.text)
      return value === undefined ? { isOk: false, failure: { kind: 'failed', why: `Google ${SHAPE}` } } : { isOk: true, value }
    }
    const failure = googleFailure(answer.status, answer.text, hasQuota, project, new URL(url).hostname)
    if (failure.kind === 'signed-out' && attempt === 0) {
      dropToken()
      continue
    }
    if (failure.kind === 'quota-denied' && attempt === 0) {
      google.quotaless.add(project)
      continue
    }
    return { isOk: false, failure: failure.kind === 'quota-denied' ? { kind: 'failed', why: failure.why } : failure }
  }
  return { isOk: false, failure: { kind: 'failed', why: 'Google refused twice' } }
}

type Listed = { isOk: true; items: unknown[]; isMore: boolean; isLooping: boolean; unreachable: string[] } | { isOk: false; failure: GoogleFailure }

/** A list, page by page up to LIMITS.pages: `isMore` says the limit left some unread. */
async function googleList(
  $: EngineInterface,
  ctx: Ctx,
  isLive: () => boolean,
  send: GoogleSendName,
  path: string,
  key: string,
  project: string,
  query: Record<string, string>,
): Promise<Listed> {
  const items: unknown[] = []
  const unreachable: string[] = []
  const tokens = new Set<string>()
  const names = new Set<string>()
  let pageToken = ''
  for (let page = 0; page < LIMITS.pages; page++) {
    const got = await googleGet($, ctx, isLive, googleUrl(send, path, pageToken ? { ...query, pageToken } : query), project)
    if (!got.isOk) return got
    // Every list page is an object; a list where it belongs is no empty project.
    if (!isObj(got.value)) return { isOk: false, failure: { kind: 'failed', why: `Google ${SHAPE}` } }
    const found = field(got.value, key)
    if (found !== undefined && !Array.isArray(found)) return { isOk: false, failure: { kind: 'failed', why: `Google ${SHAPE}` } }
    // A thing listed twice (a page given again) is kept once.
    for (const item of list(found)) {
      const name = str(field(item, 'name'))
      if (name && names.has(name)) continue
      if (name) names.add(name)
      items.push(item)
    }
    unreachable.push(...list(field(got.value, 'unreachable')).map(r => words(r, 40)).filter(Boolean))
    const next = field(got.value, 'nextPageToken')
    if (typeof next !== 'string' || !next) return { isOk: true, items, isMore: false, isLooping: false, unreachable }
    // A page that hands back a token already asked would list the same things again.
    if (tokens.has(next) || next === pageToken) return { isOk: true, items, isMore: true, isLooping: true, unreachable }
    tokens.add(next)
    pageToken = next
  }
  return { isOk: true, items, isMore: true, isLooping: false, unreachable }
}

const failed = (failure: GoogleFailure): ReadResult =>
  failure.kind === 'unused' ? { isOk: true, items: [], notes: [], unused: failure.why } : { isOk: false, why: failure.why }

const unreadable = (n: number) => (n ? [`${n} ${n === 1 ? 'entry' : 'entries'} ${SHAPE}`] : [])
const kept = <T>(xs: readonly (T | undefined)[]) => xs.filter((x): x is T => x !== undefined)

function notesOf(listed: { isMore: boolean; isLooping: boolean; unreachable: string[] }, items: number, nouns: string): string[] {
  const regions = [...new Set(listed.unreachable)]
  const noun = items === 1 ? nouns.replace(/^(\w+?)s\b/, '$1') : nouns
  return [
    ...(listed.isLooping ? [`${items} ${noun} read; Google gave the same page twice, so the rest were not read`] : listed.isMore ? [`first ${items} ${noun} read; more not read`] : []),
    ...(regions.length ? [`no answer from ${regions.slice(0, 4).join(', ')}${regions.length > 4 ? ` and ${regions.length - 4} more` : ''}`] : []),
  ]
}

// Nothing listed is "not used here" only where every region answered.
const unusedUnless = (listed: { unreachable: string[] }, items: number) => (items || listed.unreachable.length ? undefined : 'not used here')

// What a production project holds is marked so on its own line, not only in the header.
const prodMarked = (items: ServiceItem[], project: string) => (isSafeName(project) ? items : items.map(i => ({ ...i, isProd: true })))

async function readAppHosting($: EngineInterface, ctx: Ctx, isLive: () => boolean, project: string, now: number): Promise<ReadResult> {
  const listed = await googleList($, ctx, isLive, 'appHostingBackends', `/v1/projects/${project}/locations/-/backends`, 'backends', project, { pageSize: '100' })
  if (!listed.isOk) return failed(listed.failure)
  if (!listed.items.length) return { isOk: true, items: [], notes: notesOf(listed, 0, 'backends'), unused: unusedUnless(listed, 0) }
  const backends = listed.items.filter(b => NAMES.backend.test(str(field(b, 'name'))))
  const detailed = backends.slice(0, LIMITS.backends)
  const details = await Promise.all(
    detailed.map(async (b): Promise<[string, BackendDetail]> => {
      const name = str(field(b, 'name'))
      const [rollouts, traffic] = await Promise.all([
        googleGet($, ctx, isLive, googleUrl('appHostingRollouts', `/v1/${name}/rollouts`, { pageSize: '3', orderBy: 'createTime desc' }), project),
        googleGet($, ctx, isLive, googleUrl('appHostingTraffic', `/v1/${name}/traffic`), project),
      ])
      if (!rollouts.isOk) return [name, { why: rollouts.failure.why }]
      const found = field(rollouts.value, 'rollouts')
      if (found !== undefined && !Array.isArray(found)) return [name, { why: SHAPE }]
      const latest = [...list(found)].sort((a, b) => str(field(b, 'createTime')).localeCompare(str(field(a, 'createTime'))))[0]
      const buildName = str(field(latest, 'build'))
      const build = NAMES.build.test(buildName) ? await googleGet($, ctx, isLive, googleUrl('appHostingBuild', `/v1/${buildName}`), project) : undefined
      return [name, { rollout: latest, build: build?.isOk ? build.value : undefined, traffic: traffic.isOk ? traffic.value : undefined }]
    }),
  )
  const byName = new Map(details)
  const items = kept(backends.map(b => appHostingItem(b, byName.get(str(field(b, 'name'))), project, now)))
  return {
    isOk: true,
    items: prodMarked(items, project),
    notes: [
      ...notesOf(listed, listed.items.length, 'backends'),
      ...(backends.length > LIMITS.backends ? [`rollouts read for the first ${LIMITS.backends} backends`] : []),
      ...unreadable(listed.items.length - items.length),
    ],
  }
}

// The regions Cloud Run is used in change rarely: asked again every ten minutes.
const runRegionsSeen: { key: string; at: number; regions: string[] } = { key: '', at: 0, regions: [] }
const REGIONS_MS = 10 * 60_000

async function regionsOfRun($: EngineInterface, ctx: Ctx, isLive: () => boolean, project: string, now: number): Promise<{ isOk: true; regions: string[] } | { isOk: false; failure: GoogleFailure }> {
  const key = `${ctx.key}\u0000${project}`
  if (runRegionsSeen.key === key && now - runRegionsSeen.at < REGIONS_MS) return { isOk: true, regions: runRegionsSeen.regions }
  const regions = new Set<string>()
  const seen = new Set<string>()
  let next = ''
  for (let page = 0; page < LIMITS.pages; page++) {
    const got = await googleGet($, ctx, isLive, googleUrl('runRegions', `/apis/serving.knative.dev/v1/namespaces/${project}/services`, next ? { limit: '200', continue: next } : { limit: '200' }), project)
    if (!got.isOk) return got
    const found = runRegions(got.value)
    if (!found) return { isOk: false, failure: { kind: 'failed', why: `Google ${SHAPE}` } }
    found.forEach(r => regions.add(r))
    next = str(field(field(got.value, 'metadata'), 'continue'))
    if (!next || seen.has(next)) break
    seen.add(next)
  }
  runRegionsSeen.key = key
  runRegionsSeen.at = now
  runRegionsSeen.regions = [...regions].filter(isRegion).sort()
  return { isOk: true, regions: runRegionsSeen.regions }
}

async function readRun($: EngineInterface, ctx: Ctx, isLive: () => boolean, project: string, now: number): Promise<ReadResult> {
  const found = await regionsOfRun($, ctx, isLive, project, now)
  if (!found.isOk) return failed(found.failure)
  if (!found.regions.length) return { isOk: true, items: [], notes: [], unused: 'not used here' }
  const regions = found.regions.slice(0, LIMITS.regions)
  const lists = await Promise.all(
    regions.map(r => googleList($, ctx, isLive, 'runServices', `/v2/projects/${project}/locations/${r}/services`, 'services', project, { pageSize: '100' })),
  )
  const failure = lists.find(l => !l.isOk)
  if (failure && !failure.isOk && lists.every(l => !l.isOk)) return failed(failure.failure)
  const services = lists.flatMap(l => (l.isOk ? l.items : []))
  const managed = services.filter(s => managedBy(s))
  const own = services.filter(s => !managedBy(s))
  const items = kept(own.map(s => runItem(s, project, now)))
  const byWhom = [...new Set(managed.map(s => managerWords(managedBy(s))))]
  return {
    isOk: true,
    items: prodMarked(items, project),
    notes: [
      ...lists.flatMap((l, i) => (l.isOk ? notesOf(l, l.items.length, `services in ${regions[i]}`) : [`${regions[i]}: ${l.failure.why}`])),
      ...(found.regions.length > regions.length ? [`read in ${regions.length} of ${found.regions.length} regions`] : []),
      ...(managed.length ? [`${managed.length} more ${managed.length === 1 ? 'service' : 'services'} run by ${byWhom.join(', ')}, shown there`] : []),
      ...unreadable(own.length - items.length),
    ],
    unused: items.length || managed.length || lists.some(l => !l.isOk || l.unreachable.length) ? undefined : 'not used here',
  }
}

async function readFunctions($: EngineInterface, ctx: Ctx, isLive: () => boolean, project: string, now: number): Promise<ReadResult> {
  const listed = await googleList($, ctx, isLive, 'functions', `/v2/projects/${project}/locations/-/functions`, 'functions', project, { pageSize: '200' })
  if (!listed.isOk) return failed(listed.failure)
  if (!listed.items.length) return { isOk: true, items: [], notes: notesOf(listed, 0, 'functions'), unused: unusedUnless(listed, 0) }
  // The schedules of scheduled functions, from Cloud Scheduler in their regions.
  const regions = [...new Set(listed.items.map(f => /\/locations\/([a-z0-9-]+)\//.exec(str(field(f, 'name')))?.[1] ?? ''))].filter(isRegion).slice(0, LIMITS.regions)
  const jobLists = await Promise.all(
    regions.map(r => googleList($, ctx, isLive, 'schedulerJobs', `/v1/projects/${project}/locations/${r}/jobs`, 'jobs', project, { pageSize: '100' })),
  )
  const jobs = indexJobs(jobLists.flatMap(l => (l.isOk ? l.items : [])))
  const jobFailure = jobLists.find(l => !l.isOk)
  const items = kept(listed.items.map(f => functionItem(f, jobs, project, now)))
  return {
    isOk: true,
    items: prodMarked(items, project),
    notes: [
      ...notesOf(listed, listed.items.length, 'functions'),
      ...(jobFailure && !jobFailure.isOk ? [`next runs unknown: Cloud Scheduler ${jobFailure.failure.kind === 'unused' ? 'not used here' : jobFailure.failure.why}`] : []),
      ...unreadable(listed.items.length - items.length),
    ],
  }
}

async function readHosting($: EngineInterface, ctx: Ctx, isLive: () => boolean, project: string, now: number, isProd: boolean): Promise<ReadResult> {
  const listed = await googleList($, ctx, isLive, 'hostingSites', `/v1beta1/projects/${project}/sites`, 'sites', project, { pageSize: '100' })
  if (!listed.isOk) return failed(listed.failure)
  const sites = listed.items.filter(s => NAMES.site.test(str(field(s, 'name')))).slice(0, LIMITS.sites)
  const channels = await Promise.all(
    sites.map(s => googleList($, ctx, isLive, 'hostingChannels', `/v1beta1/${str(field(s, 'name'))}/channels`, 'channels', project, { pageSize: '100' })),
  )
  const items = sites.flatMap((s, i) => {
    const l = channels[i]
    return l?.isOk ? hostingItems(s, l.items, project, now, isProd) : []
  })
  const why = channels.map((l, i) => (l.isOk ? '' : `${lastPart(str(field(sites[i], 'name')))}: ${l.failure.why}`)).filter(Boolean)
  if (!items.length && why.length === sites.length && why.length) return { isOk: false, why: why[0] as string }
  return {
    isOk: true,
    items,
    notes: [...notesOf(listed, listed.items.length, 'sites'), ...(listed.items.length > LIMITS.sites ? [`channels read for the first ${LIMITS.sites} sites`] : []), ...why],
    unused: items.length ? undefined : sites.length ? 'nothing released' : 'no sites',
  }
}

// ── GitHub Actions and Vercel: tools that sign in by themselves ──────────────

// gh's account, asked again now and then: `gh auth switch` changes it.
const ACCOUNT_MS = 5 * 60_000
const accounts: { gh?: { key: string; who: string; at: number } } = {}

const ghWho = (who: string | undefined) => (who ? `${who}, gh's own sign-in` : "gh's own sign-in")

/**
 * Whether gh is signed in to a host that isn't GitHub's own. gh sends
 * `GH_ENTERPRISE_TOKEN` to any such host it is asked about, so a folder whose
 * remote is on a stranger's server would be handed the company's token by a
 * tab that is only open. The answer comes from gh's own list of sign-ins,
 * which asks no host by name; `GH_HOST` naming the host is the person's word.
 */
async function signedIn($: EngineInterface, ctx: Ctx, host: string): Promise<{ isOk: true; who?: string } | { isOk: false; why: string }> {
  const named = await $.env.get('GH_HOST').catch(() => undefined)
  if (typeof named === 'string' && named.trim().toLowerCase() === host) return { isOk: true }
  const status = await askToolJson($, ctx.root, COMMANDS.ghHosts, 20_000)
  if (!status.isOk) return { isOk: false, why: `gh did not say where it is signed in: ${status.why}` }
  const hosts = field(status.value, 'hosts')
  if (!isObj(hosts)) return { isOk: false, why: `gh ${SHAPE}` }
  const listed = Object.hasOwn(hosts, host) ? list(hosts[host]) : []
  return listed.length ? { isOk: true, who: ghAccountOf(status.value, host) } : { isOk: false, why: `gh isn't signed in to ${host}` }
}

async function readActions($: EngineInterface, ctx: Ctx, isLive: () => boolean, now: number): Promise<ReadResult> {
  const github = ctx.github
  if (!github || 'why' in github) return { isOk: false, why: `runs not read: ${github?.why ?? 'no git remote'}` }
  const { host, repo } = github
  const isHeld = () => accounts.gh?.key === ctx.key && now - accounts.gh.at < ACCOUNT_MS
  // Nothing goes to a host that isn't GitHub's own before gh is known to be signed in there.
  if (!isGitHubsOwn(host) && !isHeld()) {
    const sign = await signedIn($, ctx, host)
    if (!sign.isOk) return { isOk: false, why: `runs not read: ${sign.why}` }
    if (!isLive()) return { isOk: false, why: 'stopped' }
    accounts.gh = { key: ctx.key, at: now, who: ghWho(sign.who) }
  }
  const runs = await askToolJson($, ctx.root, COMMANDS.ghRuns(host, repo), 20_000)
  if (!runs.isOk) return { isOk: false, why: `gh gave no answer: ${runs.why}` }
  if (!Array.isArray(runs.value)) return { isOk: false, why: `gh ${SHAPE}` }
  const latest = latestRuns(runs.value)
  // Jobs and steps for what failed or runs now, a few at a time; not for an outside run that failed long ago.
  const wanted = latest.filter(r => !isPastRun(r, now) && (str(field(r, 'status')) !== 'completed' || ['failure', 'timed_out', 'startup_failure'].includes(str(field(r, 'conclusion')))))
  const jobs = new Map<string, readonly unknown[]>()
  for (const run of wanted.slice(0, LIMITS.failedRuns)) {
    // The session ended, or the folder is another: nothing more is asked for it.
    if (!isLive()) break
    const id = String(field(run, 'databaseId'))
    if (!isRunId(id)) continue
    const viewed = await askToolJson($, ctx.root, COMMANDS.ghRunJobs(id, host, repo), 20_000)
    if (viewed.isOk && Array.isArray(field(viewed.value, 'jobs'))) jobs.set(id, list(field(viewed.value, 'jobs')))
  }
  if (isLive() && !isHeld()) {
    const status = await askToolJson($, ctx.root, COMMANDS.ghAccount(host), 20_000)
    accounts.gh = { key: ctx.key, at: now, who: ghWho(status.isOk ? ghAccountOf(status.value, host) : undefined) }
  }
  const items = kept(latest.map(r => actionItem(r, jobs.get(String(field(r, 'databaseId'))), now, host)))
  const failedUnread = items.filter(i => i.state === 'failed' && !i.isPast && !jobs.has(i.id)).length
  return {
    isOk: true,
    items,
    account: `${accounts.gh?.who ?? "gh's own sign-in"} · ${repo}${host === 'github.com' ? '' : ` on ${host}`}`,
    notes: [
      ...(runs.value.length >= 30 ? ['latest 30 runs read'] : []),
      ...(failedUnread ? [`steps read for the first ${LIMITS.failedRuns} failures and runs under way`] : []),
      ...unreadable(latest.length - items.length),
    ],
    unused: runs.value.length ? undefined : 'no runs yet',
  }
}

async function readVercel($: EngineInterface, ctx: Ctx, isLive: () => boolean, now: number): Promise<ReadResult> {
  const dir = ctx.vercelDir ?? ctx.root
  const answer = await askToolJson($, dir, COMMANDS.vercelList, 30_000, VERCEL_ENV)
  if (!answer.isOk) return { isOk: false, why: `vercel gave no answer: ${answer.why}` }
  const deployments = field(answer.value, 'deployments')
  if (!Array.isArray(deployments)) return { isOk: false, why: `vercel ${SHAPE}` }
  // When the linked project is gone, or not this account's to see, vercel
  // says so, exits with 0 and lists every project of the scope.
  if (isVercelGone(answer.stderr)) return { isOk: false, why: VERCEL_GONE }
  const latest = latestDeployments(deployments).slice(0, 8)
  const isNamed = hasManyNames(deployments)
  const reasons = new Map<string, string>()
  for (const d of latest.filter(d => ['ERROR', 'BLOCKED'].includes(str(field(d, 'state'))))) {
    if (!isLive() || reasons.size >= 2) break
    const id = str(field(d, 'id'))
    if (!isDeploymentId(id)) continue
    const inspected = await askToolJson($, dir, COMMANDS.vercelInspect(id), 30_000, VERCEL_ENV)
    if (inspected.isOk) reasons.set(id, words(field(inspected.value, 'readyStateReason'), 240) || words(field(inspected.value, 'errorMessage'), 240))
  }
  const context = words(field(answer.value, 'contextName'), 48)
  const items = kept(latest.map(d => vercelItem(d, reasons.get(str(field(d, 'id'))), now, isNamed)))
  return {
    isOk: true,
    items,
    account: context ? `${context}, vercel's own sign-in` : "vercel's own sign-in",
    notes: [...(deployments.length >= 20 ? ['latest 20 deployments read'] : []), ...unreadable(latest.length - items.length)],
    unused: deployments.length ? undefined : 'no deployments yet',
  }
}

// ── one section ──────────────────────────────────────────────────────────────

/** One read of one section. It never throws: a fault is a failed read, said in words. */
export async function readSection($: EngineInterface, ctx: Ctx, id: ServiceId, isLive: () => boolean): Promise<ReadResult> {
  try {
    const now = await $.clock.now()
    const project = ctx.services.find(s => s.id === id)?.project ?? ''
    if (id === 'actions') return await readActions($, ctx, isLive, now)
    if (id === 'vercel') return await readVercel($, ctx, isLive, now)
    if (!isProjectId(project)) return { isOk: false, why: `${titleOf(id)}: no Google project` }
    const isProd = !isSafeName(project)
    if (id === 'apphosting') return await readAppHosting($, ctx, isLive, project, now)
    if (id === 'run') return await readRun($, ctx, isLive, project, now)
    if (id === 'functions') return await readFunctions($, ctx, isLive, project, now)
    return await readHosting($, ctx, isLive, project, now, isProd)
  } catch (error) {
    return { isOk: false, why: `the read broke: ${words(error instanceof Error ? error.message : String(error), 120)}` }
  }
}

// ── health ───────────────────────────────────────────────────────────────────

export type Health = { status?: number; ms?: number; why?: string }

/** One GET to a service's own public address: nothing is sent with it, and a redirect is its answer. */
export async function checkHealth($: EngineInterface, url: string, signal: AbortSignal = readSignal()): Promise<Health> {
  if (!isHealthUrl(url)) return { why: 'not an address the cockpit checks' }
  const from = await $.clock.now()
  try {
    const answer = await get($, url, { redirect: 'manual', timeoutMs: 10_000 }, signal)
    return { status: answer.status, ms: Math.max(0, (await $.clock.now()) - from) }
  } catch (error) {
    return { why: words(error instanceof Error ? error.message : String(error), 80) || 'no answer' }
  }
}

/**
 * The items that have a public address to check. A Cloud Run service that a
 * function of the same project names as its own is a function too, whatever
 * its labels say: it is left out.
 */
export function checkable(sections: readonly { id: ServiceId; project?: string; items: readonly ServiceItem[] }[]): ServiceItem[] {
  const functionServices = new Set(sections.filter(s => s.id === 'functions').flatMap(s => s.items.map(i => (i.runService ? `${s.project}\u0000${i.runService}` : ''))))
  return sections.flatMap(s => s.items.filter(i => i.healthUrl && isHealthUrl(i.healthUrl) && !(s.id === 'run' && functionServices.has(`${s.project}\u0000${i.id}`))))
}
