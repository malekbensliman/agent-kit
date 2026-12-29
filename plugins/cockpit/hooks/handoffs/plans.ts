// Finding the plans: Markdown files called one, with boxes to tick. Git finds
// them wherever a repository keeps them, and leaves out what it ignores.
import type { EngineInterface } from 'claude-code'

import type { HandoffPlan } from '../../types'
import { ask } from '../shared/engine'
import { isPlan, readPlan, words } from './model'

const MOST_PLANS = 200
/** Plans are written seldom: git is asked for them this often at most. What is ticked is read at every look. */
const FIND_MS = 30_000

const FIND = [
  // Nothing the repository names is started to watch its files. And where git is set to go into
  // submodules, it refuses to look at new files unless told not to.
  ...['git', '-c', 'core.fsmonitor=false', 'grep', '--untracked', '--no-recurse-submodules', '--no-color', '-l', '-z', '-I'],
  ...['-E', '^[[:space:]]*([-*+]|[0-9]+[.)])[[:space:]]+\\[[ xX]\\][[:space:]]', '--'],
  ...['plan', 'todo', 'roadmap'].map(word => `:(icase)*${word}*.md`),
]

type Found = { names: string[]; why?: string }
const known: { root: string; at: number; found: Found } = { root: '', at: 0, found: { names: [] } }
// By the file's own time and size: a plan is read again only once it changed.
const plans = new Map<string, { stamp: string; plan: HandoffPlan }>()

async function find($: EngineInterface, root: string): Promise<Found> {
  const got = await ask($, root, FIND)
  if (got.isOk) {
    const names = got.stdout.split('\0').filter(isPlan)
    return { names: names.slice(0, MOST_PLANS), ...(names.length > MOST_PLANS ? { why: `Only ${MOST_PLANS} of ${names.length} plans are read.` } : {}) }
  }
  // With nothing found git exits with 1 and says nothing. Outside a repository there is nothing to find.
  return { names: [], ...(/^git exited with 1$|not a git repository/.test(got.why) ? {} : { why: `Plans could not be looked for: ${got.why}` }) }
}

async function readOne($: EngineInterface, root: string, name: string): Promise<HandoffPlan | undefined> {
  const path = `${root}/${name}`
  try {
    const { kind, size, mtimeMs } = await $.fs.stat(path)
    if (kind !== 'file') return undefined
    const stamp = `${mtimeMs}-${size}`
    const had = plans.get(path)
    if (had?.stamp === stamp) return had.plan
    const plan = { path, folder: root, where: words(name, 300), ...readPlan(name, String(await $.fs.read(path))), changedAt: mtimeMs }
    plans.set(path, { stamp, plan })
    return plan
  } catch {
    // Deleted since git found it.
    return undefined
  }
}

/** This checkout's plans, the one that changed last first. */
export async function readPlans($: EngineInterface): Promise<{ list: HandoffPlan[]; why?: string }> {
  const [root, now] = await Promise.all([$.session.root(), $.clock.now()])
  if (known.root !== root || now - known.at > FIND_MS || now < known.at) Object.assign(known, { found: await find($, root), root, at: now })
  const { names, why } = known.found
  const read = await Promise.all(names.map(name => readOne($, root, name)))
  // Boxes in a block of code alone are an example, not a plan's.
  const list = read.filter(plan => plan !== undefined && plan.total > 0) as HandoffPlan[]
  return { list: list.sort((a, b) => b.changedAt - a.changedAt), ...(why ? { why } : {}) }
}
