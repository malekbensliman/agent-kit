// /cockpit-handoff facts (carried over from the devbar): a note to resume from,
// written to ~/.claude/handoffs/ without Claude, for when it can't be asked. What
// goes in it comes from git, gh and this session's own record of its last test
// run; model.ts builds the note, and fences everything the repository wrote.
import type { EngineInterface } from 'claude-code'

import type { LastTest } from '../../types'
import { handoffNote, pad, plain, prOf } from '../model'
import type { PrReading, Reading } from '../model'
import { GIT_ENV, ask, parseJson } from '../shared/engine'

const read = (answer: Awaited<ReturnType<typeof ask>>): Reading => (answer.isOk ? { isKnown: true, text: answer.stdout } : { isKnown: false, why: answer.why })

// gh says so when the branch has no pull request; any other failure is no answer.
function prReading(answer: Awaited<ReturnType<typeof ask>>): PrReading {
  if (!answer.isOk) return /no (?:open )?pull requests? found/i.test(answer.why) ? { kind: 'none' } : { kind: 'unknown', why: answer.why }
  const pr = prOf(parseJson(answer.stdout))
  return pr ? { kind: 'pr', pr } : { kind: 'unknown', why: "gh answered something that isn't a pull request" }
}

const STATUS_NOT_READ = "Status not read: this repository's own settings name a program git would run."

// The scopes that are the person's own in any repository: the machine's,
// their account's, the command line. Every other is the repository's, also
// its worktree's own file and one git names in a word not known here.
const PERSON_SCOPES = new Set(['system', 'global', 'command'])

/**
 * Whether the repository `cwd` is in is the one the session started in, or a
 * worktree of it. The repository is compared, by the git folder its
 * worktrees share, and not the folder: another repository can name the
 * session's folder as its work tree. No answer is a no.
 */
async function isSessionsOwn($: EngineInterface, cwd: string): Promise<boolean> {
  const started = await Promise.resolve()
    .then(() => $.session.root())
    .catch(() => '')
  if (!started) return false
  if (started === cwd) return true
  const common = (at: string) => ask($, at, ['git', 'rev-parse', '--path-format=absolute', '--git-common-dir'])
  const [here, there] = await Promise.all([common(cwd), common(started)])
  return here.isOk && there.isOk && here.stdout.trim() !== '' && here.stdout.trim() === there.stdout.trim()
}

/**
 * Whether a setting of the repository's own names a filter, a program that
 * `git status` would start for each changed file, or an extension that
 * git-lfs would start for it. git lists every setting with where it stands.
 * git-lfs reads such a list line by line and folds letters in a way of its
 * own, so a value with a line break in it counts, whatever its key, and so
 * does a key of git-lfs's with a sign outside ASCII. No answer, a list cut
 * short and an answer that is no list count as yes.
 */
async function namesFilter($: EngineInterface, top: string): Promise<boolean> {
  try {
    const answer = await $.process.run(['git', 'config', '--show-scope', '-z', '--list'], { cwd: top, timeoutMs: 15_000, env: { ...GIT_ENV } })
    if (answer.exitCode !== 0 || answer.isStdoutTruncated) return true
    // `scope NUL key LF value NUL`, over and over.
    const fields = answer.stdout.split('\0')
    if (fields.length < 3) return true
    for (let i = 0; i + 1 < fields.length; i += 2) {
      if (PERSON_SCOPES.has(fields[i]!)) continue
      const [key = '', ...value] = fields[i + 1]!.split('\n')
      // eslint-disable-next-line no-control-regex
      if (/^(?:filter|lfs\.extension)\./i.test(key) || (/^lfs\./i.test(key) && /[^\u0000-\u007f]/.test(key)) || value.length > 1) return true
    }
    return false
  } catch {
    return true
  }
}

/** Writes the note and says where, or says why none was written. The engine puts `cockpit: ` in front. */
export async function writeHandoff($: EngineInterface, test: LastTest | null): Promise<string> {
  const cwd = await $.session.cwd()
  const git = (...args: string[]) => ask($, cwd, ['git', ...args])
  const top = await git('rev-parse', '--show-toplevel')
  if (!top.isOk) {
    return /not a git repository/i.test(top.why) ? 'no handoff note: this folder is not in a git repository' : `no handoff note: git gave no answer (${top.why})`
  }
  const root = top.stdout.trim()
  // The person trusted the folder the session started in. Claude's `cd` may
  // have led into another repository, one that was unpacked, whose own
  // settings name programs: there git is asked only what starts none.
  const isOwn = await isSessionsOwn($, cwd)
  // Untrimmed: the first column of `--short` means something. A program
  // named to watch the files is never started; elsewhere a filter's program
  // would be, so the status is left out where one is named, and submodules,
  // which have settings of their own, are not looked into. Both questions
  // are asked from the top folder git found, so they are about one repository.
  const askStatus = async (): Promise<Reading> => {
    if (isOwn) return read(await git('-c', 'core.fsmonitor=false', 'status', '--short'))
    if (await namesFilter($, root)) return { isKnown: false, why: STATUS_NOT_READ, isNotAsked: true }
    return read(await ask($, root, ['git', '-c', 'core.fsmonitor=false', 'status', '--short', '--ignore-submodules=all']))
  }
  const [branch, status, log, pr, plans] = await Promise.all([
    git('branch', '--show-current'),
    askStatus(),
    // A commit's signature is never checked: the program that would check it is the repository's to name.
    git('-c', 'log.showSignature=false', 'log', '--oneline', '-5'),
    ask($, cwd, ['gh', 'pr', 'view', '--json', 'number,title,url,state']),
    $.fs.list(`${root}/docs/superpowers/plans`).catch(() => []),
  ])
  // A repository with no commits yet has an empty log, not an unknown one.
  const logReading: Reading = !log.isOk && /does not have any commits|bad default revision/i.test(log.why) ? { isKnown: true, text: '' } : read(log)
  const plan = plans.filter(p => p.kind === 'file' && /\.md$/i.test(p.name)).sort((a, b) => b.mtimeMs - a.mtimeMs)[0]
  const d = new Date(await $.clock.now())
  const day = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`
  const time = `${pad(d.getHours())}${pad(d.getMinutes())}`
  const repo = root.slice(root.lastIndexOf('/') + 1).replace(/[^A-Za-z0-9._-]/g, '') || 'repo'
  const note = handoffNote({
    repo,
    branch: branch.isOk ? { isKnown: true, text: branch.stdout.trim() } : read(branch),
    status,
    log: logReading,
    pr: prReading(pr),
    plan: plan ? `docs/superpowers/plans/${plan.name}` : undefined,
    test: test ? { runner: test.runner, status: test.status } : null,
    when: `${day}-${time}`,
  })
  const dir = `${await $.env.get('HOME')}/.claude/handoffs`
  // An earlier note from the same minute stays: the next free name is taken.
  for (let n = 1; n <= 20; n++) {
    const path = `${dir}/${repo}-${day}-${time}${n > 1 ? `-${n}` : ''}.md`
    const written = await $.fs.write(path, note, { ifVersion: 0 })
    if (written.isSet) return `handoff note written to ${plain(path, 512)}`
  }
  return `no handoff note: twenty notes already have this minute's name in ${plain(dir, 512)}`
}
