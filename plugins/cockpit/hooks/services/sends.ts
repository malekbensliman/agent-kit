// Everything the Services tab can send, in one table. Each entry is a GET to
// one of Google's APIs, a GET to a service's own public address, or a command
// that only lists. Nothing is built anywhere else: a request is made from an
// entry here and checked against it again before it goes, and a test raises
// every read and checks that nothing else went out.
//
// No `$` here, so the table and its checks are unit-tested by themselves.
import { TARGET_VARS } from '../model'

// ── what may stand in a path ─────────────────────────────────────────────────
// Ids and names come from the session record and from providers' answers, so
// each is held to the characters its provider allows before it joins a path.

/** A Google project id: `kiosk-staging`, or the older `domain.com:name`. */
export const isProjectId = (id: string) => /^(?:[a-z][a-z0-9.-]{0,62}:)?[a-z][a-z0-9-]{4,61}[a-z0-9]$/.test(id)
/** A Google region: `us-central1`, `europe-west4`. */
export const isRegion = (region: string) => /^[a-z]+(?:-[a-z]+)+[0-9]{1,2}$/.test(region)

const ID = '[a-z0-9][a-z0-9.:-]*[a-z0-9]'
const PART = '[A-Za-z0-9_.-]+'

/** A resource name a provider gave, held to its own shape. */
export const NAMES = {
  backend: new RegExp(`^projects/${ID}/locations/[a-z0-9-]+/backends/[a-z0-9-]+$`),
  build: new RegExp(`^projects/${ID}/locations/[a-z0-9-]+/backends/[a-z0-9-]+/builds/${PART}$`),
  rollout: new RegExp(`^projects/${ID}/locations/[a-z0-9-]+/backends/[a-z0-9-]+/rollouts/${PART}$`),
  site: new RegExp(`^projects/${ID}/sites/[a-z0-9-]+$`),
  service: new RegExp(`^projects/${ID}/locations/[a-z0-9-]+/services/[a-z0-9-]+$`),
  fn: new RegExp(`^projects/${ID}/locations/[a-z0-9-]+/functions/[A-Za-z0-9_-]+$`),
} as const

// ── Google ───────────────────────────────────────────────────────────────────

type GoogleSend = { host: string; path: RegExp; query: readonly string[] }

const PAGE = ['pageSize', 'pageToken'] as const

/** Every Google request the tab makes: GET, to this host and path, with only these query keys. */
export const GOOGLE = {
  appHostingBackends: { host: 'firebaseapphosting.googleapis.com', path: new RegExp(`^/v1/projects/${ID}/locations/-/backends$`), query: PAGE },
  appHostingRollouts: { host: 'firebaseapphosting.googleapis.com', path: new RegExp(`^/v1/projects/${ID}/locations/[a-z0-9-]+/backends/[a-z0-9-]+/rollouts$`), query: ['pageSize', 'orderBy'] },
  appHostingBuild: { host: 'firebaseapphosting.googleapis.com', path: new RegExp(`^/v1/projects/${ID}/locations/[a-z0-9-]+/backends/[a-z0-9-]+/builds/${PART}$`), query: [] },
  appHostingTraffic: { host: 'firebaseapphosting.googleapis.com', path: new RegExp(`^/v1/projects/${ID}/locations/[a-z0-9-]+/backends/[a-z0-9-]+/traffic$`), query: [] },
  // v2 lists one region at a time; the v1 list on the global endpoint names the regions in use.
  runRegions: { host: 'run.googleapis.com', path: new RegExp(`^/apis/serving\\.knative\\.dev/v1/namespaces/${ID}/services$`), query: ['limit', 'continue'] },
  runServices: { host: 'run.googleapis.com', path: new RegExp(`^/v2/projects/${ID}/locations/[a-z0-9-]+/services$`), query: PAGE },
  functions: { host: 'cloudfunctions.googleapis.com', path: new RegExp(`^/v2/projects/${ID}/locations/-/functions$`), query: PAGE },
  schedulerJobs: { host: 'cloudscheduler.googleapis.com', path: new RegExp(`^/v1/projects/${ID}/locations/[a-z0-9-]+/jobs$`), query: PAGE },
  hostingSites: { host: 'firebasehosting.googleapis.com', path: new RegExp(`^/v1beta1/projects/${ID}/sites$`), query: PAGE },
  hostingChannels: { host: 'firebasehosting.googleapis.com', path: new RegExp(`^/v1beta1/projects/${ID}/sites/[a-z0-9-]+/channels$`), query: PAGE },
} as const satisfies Record<string, GoogleSend>

export type GoogleSendName = keyof typeof GOOGLE

/** The URL for an entry, or undefined when the path or a query key is not the entry's. */
export function googleUrl(name: GoogleSendName, path: string, query: Readonly<Record<string, string>> = {}): string | undefined {
  const send: GoogleSend = GOOGLE[name]
  if (!send.path.test(path) || Object.keys(query).some(key => !send.query.includes(key))) return undefined
  const search = new URLSearchParams(query).toString()
  return `https://${send.host}${path}${search ? `?${search}` : ''}`
}

function parsed(url: string): URL | undefined {
  try {
    return new URL(url)
  } catch {
    return undefined
  }
}

/** Which Google entry allows a GET of this URL; undefined for any other. */
export function googleSendOf(url: string): GoogleSendName | undefined {
  const u = parsed(url)
  if (!u || u.protocol !== 'https:' || u.username || u.password || u.port || u.hash) return undefined
  if (!u.hostname.endsWith('.googleapis.com')) return undefined
  const keys: string[] = []
  u.searchParams.forEach((_, key) => keys.push(key))
  return (Object.keys(GOOGLE) as GoogleSendName[]).find(name => {
    const send: GoogleSend = GOOGLE[name]
    return send.host === u.hostname && send.path.test(u.pathname) && keys.every(key => send.query.includes(key))
  })
}

// ── a service's own address ──────────────────────────────────────────────────

/** Hosts a provider serves a project's own app from: what a health check may ask. */
export const SERVING_HOSTS = ['.run.app', '.hosted.app', '.web.app', '.firebaseapp.com', '.cloudfunctions.net', '.vercel.app'] as const

/** Hosts whose pages the tab links to, beside the serving ones. */
export const PAGE_HOSTS = ['console.cloud.google.com', 'console.firebase.google.com', 'github.com', 'vercel.com'] as const

const isServing = (host: string) => SERVING_HOSTS.some(end => host.endsWith(end) && host.length > end.length)

// A URL is kept as the provider wrote it, so it is held to printable ASCII
// first: `new URL` drops a line break and hides a control byte, which would
// then reach a Text, or the clipboard by Copy link.
const isPrintable = (url: string) => /^[\x21-\x7e]{1,2048}$/.test(url)

/** An https address on a host a provider serves apps from, with nothing hidden in it. */
export function isHealthUrl(url: string): boolean {
  const u = isPrintable(url) ? parsed(url) : undefined
  return Boolean(u && u.protocol === 'https:' && !u.username && !u.password && !u.port && isServing(u.hostname))
}

/** An https page on a known host: a console, a CI run, a deployment; `own` is the folder's GitHub server. */
export function isPageUrl(url: string, own = 'github.com'): boolean {
  const u = isPrintable(url) ? parsed(url) : undefined
  if (!u || u.protocol !== 'https:' || u.username || u.password || u.port) return false
  return (PAGE_HOSTS as readonly string[]).includes(u.hostname) || u.hostname === own || isServing(u.hostname)
}

// ── commands ─────────────────────────────────────────────────────────────────

// The runs, from GitHub's REST answer through gh: unlike gh run list it names
// each run's head repository, which tells two forks' branches of one name
// apart. The host and the repository are named, never left to gh: its
// `{owner}/{repo}` comes from the folder's remote while its host stays
// github.com, which for a company's own GitHub server is a stranger's
// repository of the same name.
export const GH_RUNS_JQ =
  '[.workflow_runs[] | {databaseId: .id, workflowName: .name, event, status, conclusion, headBranch: .head_branch, headSha: .head_sha, ' +
  'createdAt: .created_at, startedAt: .run_started_at, updatedAt: .updated_at, url: .html_url, attempt: .run_attempt, ' +
  'headRepository: .head_repository.full_name, repository: .repository.full_name}]'

/** A GitHub host: `github.com`, or a company's own server, by its name. */
export const isGitHost = (host: string) => /^(?=.{4,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(host)
/**
 * A host gh keeps its everyday token for: github.com, a tenant of ghe.com,
 * github.localhost. To any other host gh sends `GH_ENTERPRISE_TOKEN` when it
 * is set (`gh help environment`), so such a host is asked only once gh is
 * known to be signed in there, or `GH_HOST` names it.
 */
export const isGitHubsOwn = (host: string) => host === 'github.com' || host === 'github.localhost' || (host.endsWith('.ghe.com') && host.length > 8)
/** owner/repo as GitHub names a repository. */
export const isRepoName = (repo: string) => /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/.test(repo) && !/\/\.\.?$/.test(repo)
/** An account as gcloud names one: an email, a service account's included. It joins an argv, so it never starts with a dash. */
export const isAccount = (account: string) => /^[A-Za-z0-9][A-Za-z0-9._%+-]{0,63}@[A-Za-z0-9.-]{1,190}\.[A-Za-z]{2,24}$/.test(account)

/** Every command the tab runs, argv for argv. The Google ones run under the record's own values. */
export const COMMANDS = {
  /** A token for the account the header names, held in memory and sent only to Google. */
  token: (account: string) => ['gcloud', 'auth', 'print-access-token', account],
  /** gcloud's reading of the record: the project and the account (band/targets.ts runs it). */
  gcloudConfig: ['gcloud', 'config', 'list', '--format=json'],
  repoRoot: ['git', 'rev-parse', '--show-toplevel'],
  /** The folder's remotes: which GitHub, which repository. */
  gitRemotes: ['git', 'remote', '-v'],
  ghRuns: (host: string, repo: string) => ['gh', 'api', '--hostname', host, '--method', 'GET', `repos/${repo}/actions/runs?per_page=30`, '--jq', GH_RUNS_JQ],
  ghRunJobs: (id: string, host: string, repo: string) => ['gh', 'run', 'view', id, '--repo', `${host}/${repo}`, '--json', 'jobs'],
  // --no-refresh: a refresh rotates the stored credential, and nothing here may change it.
  /** Every host gh is signed in to, asked of no host by name: what decides whether a company's server is asked at all. */
  ghHosts: ['gh', 'auth', 'status', '--json', 'hosts', '--active', '--no-refresh'],
  ghAccount: (host: string) => ['gh', 'auth', 'status', '--hostname', host, '--json', 'hosts', '--active', '--no-refresh'],
  vercelList: ['vercel', 'list', '--json', '--limit', '20', '--non-interactive', '--no-color'],
  vercelInspect: (id: string) => ['vercel', 'inspect', id, '--json', '--non-interactive', '--no-color'],
} as const

/** What vercel runs with: no telemetry sent for a poll the person didn't type. */
export const VERCEL_ENV: Readonly<Record<string, string>> = { VERCEL_TELEMETRY_DISABLED: '1' }

/** A CI run's id, or a Vercel deployment's: what may join a command. */
export const isRunId = (id: string) => /^[0-9]{1,20}$/.test(id)
export const isDeploymentId = (id: string) => /^dpl_[A-Za-z0-9]{8,40}$/.test(id)

const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i])

// `env -u NAME… NAME=value… <argv>`, as underRecord writes it: the argv it runs.
function unwrapped(argv: readonly string[]): readonly string[] | undefined {
  if (argv[0] !== 'env') return argv
  let i = 1
  while (argv[i] === '-u' && (TARGET_VARS as readonly string[]).includes(argv[i + 1] ?? '')) i += 2
  while (i < argv.length && /^[A-Z_][A-Z0-9_]*=/.test(argv[i] ?? '') && (TARGET_VARS as readonly string[]).includes((argv[i] ?? '').split('=')[0] ?? '')) i += 1
  return i < argv.length ? argv.slice(i) : undefined
}

/** Which command entry an argv is, or undefined for any other. */
export function commandOf(argv: readonly string[]): keyof typeof COMMANDS | undefined {
  const inner = unwrapped(argv)
  if (!inner) return undefined
  const isUnder = inner !== argv
  const account = inner[3] ?? ''
  if (isAccount(account) && same(inner, COMMANDS.token(account))) return isUnder ? 'token' : undefined
  if (same(inner, COMMANDS.gcloudConfig)) return isUnder ? 'gcloudConfig' : undefined
  if (isUnder) return undefined
  if (same(inner, COMMANDS.repoRoot)) return 'repoRoot'
  if (same(inner, COMMANDS.gitRemotes)) return 'gitRemotes'
  if (same(inner, COMMANDS.vercelList)) return 'vercelList'
  if (same(inner, COMMANDS.ghHosts)) return 'ghHosts'
  const host = inner[3] ?? ''
  const repo = /^repos\/(.+)\/actions\/runs\?per_page=30$/.exec(inner[6] ?? '')?.[1] ?? ''
  if (isGitHost(host) && isRepoName(repo) && same(inner, COMMANDS.ghRuns(host, repo))) return 'ghRuns'
  const statusHost = inner[4] ?? ''
  if (isGitHost(statusHost) && same(inner, COMMANDS.ghAccount(statusHost))) return 'ghAccount'
  const id = inner[3] ?? ''
  const [jobsHost = '', ...rest] = (inner[5] ?? '').split('/')
  const jobsRepo = rest.join('/')
  if (isRunId(id) && isGitHost(jobsHost) && isRepoName(jobsRepo) && same(inner, COMMANDS.ghRunJobs(id, jobsHost, jobsRepo))) return 'ghRunJobs'
  const dpl = inner[2] ?? ''
  if (isDeploymentId(dpl) && same(inner, COMMANDS.vercelInspect(dpl))) return 'vercelInspect'
  return undefined
}
