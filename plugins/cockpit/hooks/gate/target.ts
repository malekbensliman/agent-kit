// Where a call lands, and how hard to ask about it (SPEC.md: every name that
// isn't plainly a test one is production). A target that can't be worked out
// is asked about as hard as production, and the reason says it isn't known.
//
// No `$` here: resolve.ts finds the names, this says what they mean.
import { isLocalHost, plain } from '../model'
import type { Finding } from './rules'

export type Safety = 'safe' | 'production' | 'unknown'

export type Target = {
  /** What the sentence names after what the call does: "Firebase project kiosk-prod". */
  label: string
  /** The name to type at the production step, when there is one. */
  name?: string
  /** The target's whole name, never cut, where `name` may be: what targets are told apart by. */
  key?: string
  account?: string
  safety: Safety
  /** Why it counts as safe: "test", "local", "preview". */
  safeWord?: string
  /** How production reads for this kind of target: "production", "public". */
  prodWord?: string
  /** What was missing, when it isn't known. */
  why?: string
  /** More to show in the dialog: the repository, the folder it came from. */
  detail?: string
  /** What goes out, where the sentence names it: "cockpit 0.1.0". */
  subject?: string
}

export type Judged = { finding: Finding; target: Target }

const SAFE_ENVIRONMENTS = new Set(['preview', 'draft', 'development', 'dev'])

// A name with one of these parts is production, whatever else it says:
// `devops-prod`, `shop-live-test`. The gate doesn't lean on isSafeName for it.
// A number after the word changes nothing, as it changes nothing for a test
// one: `qa-prod1` and `staging-live3` are production.
const PRODUCTION_PART = /^(prod|production|prd|live)\d*$/
const partsOf = (name: string) =>
  name
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
export const saysProduction = (name: string) => partsOf(name).some(p => PRODUCTION_PART.test(p))

// A test name says so in a part of its own: `kiosk-staging`, `api-dev-2`,
// `test.pypi.org`. A word that only holds one (`devops`, `contest`, `latest`)
// is no test name: the shared isSafeName matches inside words.
const TEST_PART = /^(staging|stage|stg|dev|develop|development|test|tests|testing|testpypi|sandbox|local|emulators?|qa|uat|preview|e2e)\d*$/
export const saysTest = (name: string) => !saysProduction(name) && partsOf(name).some(p => TEST_PART.test(p))

/** A project, app or environment name: safe only when plainly a test one. */
export function byName(name: string | undefined): Pick<Target, 'safety' | 'safeWord'> {
  if (!name) return { safety: 'unknown' }
  if (saysProduction(name)) return { safety: 'production' }
  if (SAFE_ENVIRONMENTS.has(name.toLowerCase())) return { safety: 'safe', safeWord: name.toLowerCase() === 'draft' ? 'draft' : 'preview' }
  return saysTest(name) ? { safety: 'safe', safeWord: 'test' } : { safety: 'production' }
}

// Endings under which anyone registers a name of their own, so that the name
// in front of them is the registered one: `acme.co.uk`, `shop-dev.web.app`.
const SHARED_ENDINGS = /\.(?:(?:co|com|org|net|ac|gov|edu)\.[a-z]{2}|web\.app|firebaseapp\.com|vercel\.app|netlify\.app|pages\.dev|workers\.dev|fly\.dev|herokuapp\.com|onrender\.com|run\.app|appspot\.com|github\.io)$/i

/**
 * The parts of an address in front of its registered name: `dev.db` of
 * `dev.db.acme.com`, nothing of `db.acme.dev`. The ending is one anyone can buy
 * (`.dev`, `.qa`, `.test.com`) and a provider's own name (`pkg.dev`) says
 * nothing about what is kept there, so neither is read. Under an ending people
 * share (`web.app`), the name they chose there counts.
 */
export function frontOf(host: string): string {
  const h = host.toLowerCase().replace(/\.$/, '')
  const shared = SHARED_ENDINGS.exec(h)
  if (shared) return h.slice(0, shared.index)
  const labels = h.split('.')
  return labels.slice(0, -2).join('.')
}

/** A database or registry host: safe when local, or plainly a test one by the parts in front of its registered name. */
export function byHost(host: string | undefined): Pick<Target, 'safety' | 'safeWord'> {
  if (!host) return { safety: 'unknown' }
  if (saysProduction(host)) return { safety: 'production' }
  if (isLocalHost(host)) return { safety: 'safe', safeWord: 'local' }
  // A bare address has no name to read.
  if (/^[\d.]+$|:/.test(host)) return { safety: 'production' }
  return saysTest(frontOf(host)) ? { safety: 'safe', safeWord: 'test' } : { safety: 'production' }
}

/** Whether the gate asks twice: a production target, or one it can't name. Never a dry run. */
export const isHard = (j: Judged) => !j.finding.isMinor && j.target.safety !== 'safe'

const fillName = (does: string, name: string | undefined) => does.replace(' {name}', name ? ` ${plain(name, 60)}` : '')

/** One call's sentence: "Deploys to Firebase project kiosk-prod (production)". */
export function sentence(j: Judged): string {
  const { finding, target } = j
  const does = fillName(finding.does, target.subject)
  if (finding.target === 'local') return `${does}, on this machine only`
  // Nothing to name: say which word looks like production, or nothing for a plain ask.
  if (finding.target === 'none') return finding.hints.name ? `${does} (${plain(finding.hints.name, 60)} looks like production)` : finding.isMinor ? does : `${does} (treated as production)`
  const as = target.account ? ` as ${plain(target.account, 60)}` : ''
  const label = target.label
  // The word in brackets is said once: "a Vercel preview", not "(preview)" again.
  const says = (word: string) => new RegExp(`\\b${word}\\b`, 'i').test(label)
  const safeWord = target.safeWord ?? 'test'
  const prodWord = target.prodWord ?? 'production'
  const suffix =
    target.safety === 'safe' ? (says(safeWord) ? '' : ` (${safeWord})`)
    : target.safety === 'production' ? (prodWord === '' || says(prodWord) ? '' : ` (${prodWord})`)
    : ` (${target.why ? `${target.why}, so ` : ''}treated as production)`
  return `${does} ${label}${as}${suffix}`
}

/**
 * The few calls that are named where there is room for no more: the ones asked
 * about as production go before the others, each kept in the order it runs. A
 * production target is never the one left under "and 22 more".
 */
export function foremost(judged: readonly Judged[], most = 3): Judged[] {
  const hard = judged.filter(isHard).slice(0, most)
  const rest = judged.filter(j => !isHard(j)).slice(0, most - hard.length)
  return judged.filter(j => hard.includes(j) || rest.includes(j))
}

/** The reason the gate gives: one plain sentence, or a few joined. */
export function reasonOf(judged: readonly Judged[]): string {
  const parts = foremost(judged).map(sentence)
  const more = judged.length > 3 ? `, and ${judged.length - 3} more` : ''
  const text = parts.length > 1 ? `${parts[0]}; then ${parts.slice(1).map(lowerFirst).join('; then ')}${more}` : `${parts[0] ?? ''}${more}`
  return plain(text, 600)
}

const lowerFirst = (s: string) => (s ? s[0]!.toLowerCase() + s.slice(1) : s)

/** What tells this target from every other: its whole name, else its place and the call it is for. */
export const keyOf = (j: Judged) => j.target.key ?? j.target.name ?? `${j.target.label}\n${j.finding.call.line}`

/** A long text by both its ends, where names differ: `kiosk-analyt…analytics-prod`. */
export function bothEnds(text: string, most: number): string {
  const t = plain(text, 400)
  if (t.length <= most) return t
  const tail = Math.floor((most - 1) / 2)
  return `${t.slice(0, most - 1 - tail)}…${t.slice(-tail)}`
}

/** The option that lets a hard call go on. It names the target, else what the call does: `Go on: kiosk-prod`. */
export const goOn = (j: Judged): string => `Go on: ${bothEnds(j.target.key ?? j.target.name ?? j.finding.word, 60)}`

/** The question of the production step: what the call does, and why it's asked. */
export function questionOf(j: Judged): string {
  const why = j.target.safety === 'unknown' ? "The cockpit couldn't tell where this lands." : 'This looks like production.'
  return `${plain(sentence(j), 300)}. ${why} Go on?`
}
