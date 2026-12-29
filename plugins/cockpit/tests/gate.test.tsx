// The human gate as the engine runs it: what it answers at tool.check over
// every rule and every verdict beneath, the production step, who can be asked,
// what a failure does, and the dialogs it draws, on the terminal and desktop.
import { expect, mock, test } from 'claude-code/testing'
import type { Engine, TestBody } from 'claude-code/testing'

import { ASKS, ORDINARY, ORDINARY_SECOND, PASSES } from './gate.cases'
import { RECORD_PATH, SURFACES, gcloudConfig, isRecordedGcloud, ran, recordText } from './kit'

type On = Parameters<TestBody>[1]
type Verdict = { decision: 'allow' | 'ask' | 'deny'; reason?: string; rule?: string }

const RECORD = recordText({ CLOUDSDK_CORE_PROJECT: 'kiosk-prod', CLOUDSDK_CORE_ACCOUNT: 'me@kiosk.io' }, 'ep-cold-sun-1.us-east-2.aws.neon.tech')

const FILES: Record<string, string> = {
  [RECORD_PATH]: RECORD,
  '/work/repo/.firebaserc': JSON.stringify({ projects: { default: 'kiosk-prod', staging: 'kiosk-staging' } }),
  '/work/repo/package.json': JSON.stringify({ name: '@kiosk/sdk', version: '1.4.0' }),
}

// git on branch `feature`, pushing to origin/feature; origin's default is main.
const GIT: Record<string, string | null> = {
  'symbolic-ref --quiet --short HEAD': 'feature',
  'rev-parse --abbrev-ref --symbolic-full-name @{push}': 'origin/feature',
  'symbolic-ref --quiet --short refs/remotes/origin/HEAD': 'origin/main',
  'remote get-url origin': 'https://github.com/malekbensliman/kiosk.git',
  'config --get push.default': 'simple',
  'config --get-all remote.origin.push': null,
}

type World = {
  files?: Record<string, string | undefined>
  git?: Record<string, string | null>
  beneath?: Verdict | (() => Verdict)
  /** The answer to the production step: a label, typed text, or a dismissal. By itself the person goes on. */
  answer?: 'word' | 'dismiss' | string
  /** Or a person who answers in their own time: the step stays open until this resolves. */
  onAsk?: (question: string, go: string) => Promise<string>
  agents?: object[]
  /** Folders reached through a link, and where each really is. */
  links?: Record<string, string>
}

// The engine around the gate: a repo at /work/repo, the session s1 with its
// record, git and gcloud answering, and a person at the production step.
function world(on: On, w: World = {}) {
  const seen = { questions: [] as string[], options: [] as string[][], headers: [] as string[], git: [] as string[], plays: [] as string[], logs: [] as string[] }
  // Read as each command runs, so a test can change a file between calls.
  const fileOf = (path: string) => (w.files && path in w.files ? w.files[path] : FILES[path])
  // Read as each command runs, so a test can change what git says between calls.
  const gitSays = (key: string) => (w.git && key in w.git ? w.git[key] : GIT[key])
  mock.env(on, { HOME: '/home/me' })
  on('session.id', () => ({ value: 's1' }))
  on('session.cwd', () => ({ value: '/work/repo' }))
  on('agent.list', () => ({ value: (w.agents ?? []) as never }))
  on('fs.read', ($, e) => (fileOf(e.path) !== undefined ? { value: fileOf(e.path)! } : { deny: 'ENOENT' }))
  on('process.run', ($, e) => {
    if (isRecordedGcloud(e.argv, 'config', 'list', '--format=json')) return gcloudConfig(e.argv)
    if (e.argv[0] === 'git') {
      seen.git.push(e.argv.slice(1).join(' '))
      const answer = gitSays(e.argv.slice(3).join(' '))
      return answer === null || answer === undefined ? ran('', 1, 'fatal: no such ref') : ran(`${answer}\n`)
    }
    if (e.argv[0] === 'sh' && w.links) return ran(`${w.links[e.argv.at(-1)!] ?? e.argv.at(-1)}\n`)
    return ran('', 127, 'not found')
  })
  // The rules beneath judge the call under test; the production step's own question is the dialog itself.
  on('tool.check', ($, e) => (e.tool === 'AskUserQuestion' ? { decision: 'allow' } : typeof w.beneath === 'function' ? w.beneath() : (w.beneath ?? { decision: 'allow' })))
  on('tool.call', ($, e) => {
    if (e.tool !== 'AskUserQuestion') return { result: 'ok', text: 'ok' }
    const questions = (e as unknown as { questions: { question: string; header: string; options: { label: string }[] }[] }).questions
    seen.questions.push(questions[0]!.question)
    seen.headers.push(questions[0]!.header)
    seen.options.push(questions[0]!.options.map(o => o.label))
    if (w.answer === 'dismiss') return { deny: 'dismissed' }
    const go = questions[0]!.options.at(-1)!.label
    const reply = w.onAsk ? w.onAsk(questions[0]!.question, go) : Promise.resolve(w.answer ?? go)
    return reply.then(answer => ({ result: { answers: { [questions[0]!.question]: answer } }, text: 'answered' }) as never)
  })
  on('audio.play', ($, e) => (seen.plays.push(String((e.clip as { asset?: unknown }).asset)), { value: undefined }) as never)
  on('ui.log', ($, e) => (seen.logs.push(e.text), { value: undefined }) as never)
  return seen
}

// The model's own call, with a person to answer: as a session raises it.
const check = ($: Engine, command: string, extra: object = {}) =>
  $.tool.check({ tool: 'Bash', input: { command }, tool_use_id: 'tu1', approver: 'person', ...extra } as never) as Promise<Verdict & { plugin?: string }>

// ── what it answers ──

test('a call no rule matches gets exactly what the chain beneath answered', { timeoutMs: 60_000 }, async ($, on) => {
  let beneath: Verdict = { decision: 'allow' }
  world(on, { beneath: () => beneath })
  for (const verdict of [{ decision: 'allow', rule: 'Bash(npm test:*)' }, { decision: 'ask', reason: 'the mode asks' }, { decision: 'deny', reason: 'a deny rule' }] as Verdict[]) {
    beneath = verdict
    for (const command of [...PASSES.slice(0, 40), 'git push origin feature', 'git push']) {
      expect(await check($, command), command).toEqual(verdict)
    }
  }
})

// One test per verdict beneath, so a slow machine fails one, and says which.
const VERDICTS: [string, Verdict][] = [
  ['an allow', { decision: 'allow', rule: 'Bash(*)' }],
  ['an ask', { decision: 'ask', reason: 'the mode asks' }],
  ['a deny', { decision: 'deny', reason: 'a deny rule' }],
]
for (const [said, verdict] of VERDICTS) {
  test(`over every rule, with ${said} beneath, a deny stays a deny and anything else becomes an ask`, { timeoutMs: 60_000 }, async ($, on) => {
    world(on, { beneath: () => verdict })
    for (const [kind, command] of ASKS) {
      const answer = await check($, command)
      if (verdict.decision === 'deny') expect(answer, command).toEqual(verdict)
      else {
        expect(answer.decision, `${kind}: ${command}: ${answer.reason}`).toBe('ask')
        expect(answer.reason?.length ?? 0, command).toBeGreaterThan(10)
        // The engine marks a hook's ask as the person's to settle.
        expect(answer.plugin).toBe('cockpit')
      }
    }
  })
}

test('the reason says what will happen and where, in one plain sentence', async ($, on) => {
  world(on)
  const reason = async (command: string) => (await check($, command)).reason
  expect(await reason('firebase deploy -P staging')).toBe('Deploys to Firebase project kiosk-staging (test)')
  expect(await reason('firebase deploy -P kiosk-prod')).toBe("Deploys to Firebase project kiosk-prod (production). The person chose to go on at the cockpit's check")
  expect(await reason('gcloud run deploy api --project kiosk-staging')).toBe('Deploys Cloud Run service api to Google Cloud project kiosk-staging as me@kiosk.io (test)')
  expect(await reason('DATABASE_URL=postgres://app:pw@localhost/app alembic upgrade head')).toBe('Runs alembic upgrade head on the database at localhost (local)')
  expect(await reason('vercel')).toBe('Deploys to a Vercel preview')
  expect(await reason('./deploy.sh staging')).toBe('Runs deploy.sh against staging, as its arguments say (test)')
  expect(await reason('drizzle-kit drop')).toBe('Deletes generated migration files (drizzle-kit drop), on this machine only')
  expect(await reason('npm publish --registry http://localhost:4873')).toBe('Publishes @kiosk/sdk 1.4.0 to http://localhost:4873 (local)')
  expect(await reason('firebase deploy -P staging && vercel')).toBe('Deploys to Firebase project kiosk-staging (test); then deploys to a Vercel preview')
})

test('the target is worked out from the command, then the session record and the folder', async ($, on) => {
  world(on)
  const reason = async (command: string) => (await check($, command)).reason ?? ''
  // .firebaserc's default, and an alias it maps.
  expect(await reason('firebase deploy')).toMatch(/^Deploys to Firebase project kiosk-prod \(production\)/)
  expect(await reason('firebase deploy -P staging')).toMatch(/kiosk-staging \(test\)/)
  // gcloud reads the session record's own variables; the command's own win.
  expect(await reason('gcloud run deploy api')).toMatch(/Google Cloud project kiosk-prod as me@kiosk\.io \(production\)/)
  expect(await reason('CLOUDSDK_CORE_PROJECT=kiosk-dev gcloud run deploy api')).toMatch(/kiosk-dev as me@kiosk\.io \(test\)/)
  // A migration's host: the command's DATABASE_URL, else the record's DB_HOST.
  expect(await reason('alembic upgrade head')).toMatch(/ep-cold-sun-1\.us-east-2\.aws\.neon\.tech \(production\)/)
  expect(await reason('DATABASE_URL=postgres://app:pw@ep-x.neon.tech/app alembic upgrade head')).toMatch(/at ep-x\.neon\.tech \(production\)/)
  // A registry: public by default, and the package's own name.
  expect(await reason('npm publish')).toMatch(/^Publishes @kiosk\/sdk 1\.4\.0 to the npm registry \(public\)/)
  // A test registry says so in a part of its own; "contest" holds the word, and isn't one.
  expect(await reason('twine upload -r testpypi dist/*')).toBe('Publishes to testpypi (test)')
  expect(await reason('npm publish --registry https://npm.contest.io')).toMatch(/^Publishes @kiosk\/sdk 1\.4\.0 to https:\/\/npm\.contest\.io \(public\)/)
})

test('a target that cannot be worked out is asked about as hard, and the reason says it is not known', async ($, on) => {
  const seen = world(on, { files: { [RECORD_PATH]: undefined, '/work/repo/.firebaserc': undefined } })
  const gcloud = await check($, 'gcloud run deploy api')
  expect(gcloud.decision).toBe('ask')
  expect(gcloud.reason).toMatch(/^Deploys Cloud Run service api to a Google Cloud project the cockpit couldn't work out \(no --project, and no session record to read it from, so treated as production\)/)
  const firebase = await check($, 'firebase deploy')
  expect(firebase.reason).toMatch(/a Firebase project the cockpit couldn't work out \(no -P or --project, and no \.firebaserc in repo, so treated as production\)/)
  const migration = await check($, 'alembic upgrade head')
  expect(migration.reason).toMatch(/on the database at a host the cockpit couldn't work out/)
  // Each was the production step first, with the word for what it does.
  expect(seen.options.map(o => o.at(-1))).toEqual(['Go on: deploy', 'Go on: deploy', 'Go on: migrate'])
})

// ── pushes, as git says ──

test('a push lands on main by its refspec, or by the branch git is on in the folder it runs in', async ($, on) => {
  const seen = world(on)
  const decision = async (command: string) => (await check($, command)).decision
  // On `feature`, pushing to origin/feature: nothing to say.
  expect(await decision('git push')).toBe('allow')
  expect(await decision('git push origin feature')).toBe('allow')
  expect(await decision('git push origin main-menu')).toBe('allow')
  expect(await decision('git push origin main:feature')).toBe('allow')
  expect(await decision('git push --delete origin feature')).toBe('allow')
  expect(await decision('git push origin v1.2.0')).toBe('allow')
  // A branch switched to earlier in the command is pushed.
  expect(await decision('git checkout main && git push')).toBe('ask')
  // git is asked in the folder the command runs in.
  seen.git.length = 0
  await check($, 'cd ../other && git push')
  expect(seen.git.every(line => line.startsWith('-C /work/other '))).toBe(true)
  seen.git.length = 0
  await check($, 'git -C sub push')
  expect(seen.git.every(line => line.startsWith('-C /work/repo/sub '))).toBe(true)
})

test('on main, to the default branch, or by a configured refspec, a push asks', async ($, on) => {
  const git: Record<string, string | null> = { 'symbolic-ref --quiet --short HEAD': 'main', 'rev-parse --abbrev-ref --symbolic-full-name @{push}': 'origin/main' }
  world(on, { git })
  expect((await check($, 'git push')).reason).toBe("Pushes to main on origin (malekbensliman/kiosk). The person chose to go on at the cockpit's check")
  for (const key of Object.keys(git)) delete git[key]
  git['symbolic-ref --quiet --short refs/remotes/origin/HEAD'] = 'origin/develop'
  expect((await check($, 'git push origin develop')).reason).toMatch(/^Pushes to develop on origin \(malekbensliman\/kiosk\) \(the default branch\)/)
  delete git['symbolic-ref --quiet --short refs/remotes/origin/HEAD']
  git['config --get push.default'] = 'matching'
  expect((await check($, 'git push')).reason).toMatch(/^Pushes to every branch on origin \(malekbensliman\/kiosk\)/)
  git['config --get push.default'] = 'simple'
  git['config --get-all remote.origin.push'] = 'refs/heads/feature:refs/heads/main'
  expect((await check($, 'git push')).decision).toBe('ask')
})

test('a push whose branch git cannot say is asked about as hard', async ($, on) => {
  const seen = world(on, { git: { 'symbolic-ref --quiet --short HEAD': null, 'rev-parse --abbrev-ref --symbolic-full-name @{push}': null } })
  expect((await check($, 'git push')).reason).toMatch(/^Pushes to a branch the cockpit couldn't work out \(git could not say which branch this is, so treated as production\)/)
  expect((await check($, 'cd "$DIR" && git push')).reason).toMatch(/folder it runs in can't be known/)
  expect((await check($, 'echo main | xargs git push origin')).decision).toBe('ask')
  expect(seen.questions.length).toBe(3)
  // The dialog's chip says why the step is there: not production, but not known.
  expect(seen.headers).toEqual(['Not known', 'Not known', 'Not known'])
})

// ── the production step ──

test('production is asked twice: the cockpit asks, then the engine asks as usual', async ($, on) => {
  const seen = world(on)
  const answer = await check($, 'firebase deploy -P kiosk-prod')
  expect(answer.decision).toBe('ask')
  expect(seen.questions).toEqual(['Deploys to Firebase project kiosk-prod (production). This looks like production. Go on?'])
  // Stop is where the dialog opens, so a stray Enter lets nothing through.
  expect(seen.options).toEqual([['Stop', 'Stop and say why', 'Go on: kiosk-prod']])
  expect(seen.headers).toEqual(['Production'])
})

test('only the option that names the target goes on; anything else denies', async ($, on) => {
  const person = { answer: '' }
  world(on, { onAsk: async () => person.answer })
  const decide = async (answer: string) => {
    person.answer = answer
    return check($, 'firebase deploy -P kiosk-prod')
  }
  expect((await decide('Go on: kiosk-prod')).decision).toBe('ask')
  expect(await decide('Go on: kiosk-staging')).toMatchObject({ decision: 'deny' })
  expect(await decide('')).toMatchObject({ decision: 'deny' })
  // What the person writes instead reaches Claude.
  expect(await decide('use staging')).toMatchObject({ decision: 'deny', reason: expect.stringMatching(/The person answered "use staging" at the cockpit's check, so nothing ran$/) })
  expect(await decide('Stop')).toMatchObject({ decision: 'deny', reason: expect.stringMatching(/stopped it at the cockpit's check, so nothing ran$/) })
  expect(await decide('Stop and say why')).toMatchObject({ decision: 'deny', reason: expect.stringMatching(/wants to know more: say what this would change, and where, before trying again$/) })
})

test('a step dismissed, or nobody to ask, is a deny with a reason', async ($, on) => {
  const seen = world(on, { answer: 'dismiss' })
  expect(await check($, 'firebase deploy -P kiosk-prod')).toMatchObject({ decision: 'deny', reason: expect.stringMatching(/dismissed or couldn't be shown, so nothing ran$/) })
  seen.questions.length = 0
  // A background agent's call, which nobody can be asked about.
  expect(await check($, 'firebase deploy -P kiosk-prod', { approver: undefined, agentId: 'a1' })).toMatchObject({ decision: 'deny', reason: expect.stringMatching(/nobody here can confirm it, so the cockpit refused it$/) })
  // A test target too: where nobody answers, an ask would be a deny anyway, and
  // a run that turns asks into allows would let it through.
  expect(await check($, 'firebase deploy -P staging', { approver: undefined, agentId: 'a1' })).toEqual({
    decision: 'deny',
    reason: 'Deploys to Firebase project kiosk-staging (test). Nobody here can be asked about it, so the cockpit refused it',
  })
  expect(seen.questions).toEqual([])
})

test('a test target, or a dry run, is one plain ask: no step', async ($, on) => {
  const seen = world(on)
  expect((await check($, 'firebase deploy -P staging')).decision).toBe('ask')
  expect((await check($, 'firebase deploy --dry-run')).reason).toBe('Dry-runs a deploy, which may still turn on APIs, on Firebase project kiosk-prod (production)')
  expect((await check($, 'gh release create v1 --draft')).decision).toBe('ask')
  expect(seen.questions).toEqual([])
})

test('two production targets are asked about one after the other', async ($, on) => {
  const seen = world(on)
  const answer = await check($, 'npm publish && git push origin main')
  expect(answer.decision).toBe('ask')
  expect(seen.options.map(o => o.at(-1))).toEqual(['Go on: @kiosk/sdk', 'Go on: kiosk'])
  expect(answer.reason).toMatch(/The person chose to go on at the cockpit's check$/)
})

// ── who asks ──

test('a call nobody can be asked about is refused, since an ask would let it run', async ($, on) => {
  const seen = world(on)
  // A settings hook's MCP call or a watch goes straight out, with no call id.
  expect(await $.tool.check({ tool: 'Bash', input: { command: 'firebase deploy -P staging' } })).toMatchObject({
    decision: 'deny',
    reason: 'Deploys to Firebase project kiosk-staging (test). Nobody can be asked about a call made this way, so the cockpit refused it',
  })
  expect(seen.questions).toEqual([])
})

test('a subagent working in a worktree is judged in its own folder', async ($, on) => {
  const seen = world(on, { agents: [{ id: 'a1', status: 'running', cwd: '/work/repo/.claude/worktrees/x', startTime: 0 }] })
  await check($, 'git push', { agentId: 'a1' })
  expect(seen.git[0]).toMatch(/^-C \/work\/repo\/\.claude\/worktrees\/x /)
})

test("a record from another folder names no target: the last command moved, or this is a subagent's own folder", async ($, on) => {
  // A safe folder's record, and the session has since moved to /work/repo.
  const files: Record<string, string | undefined> = { [RECORD_PATH]: recordText({ CLOUDSDK_CORE_PROJECT: 'kiosk-dev', AWS_PROFILE: 'dev' }, 'localhost', '/work/safe') }
  const links: Record<string, string> = {}
  world(on, { files, links, agents: [{ id: 'a1', status: 'running', cwd: '/work/repo/.claude/worktrees/x', startTime: 0 }] })
  const reason = async (command: string, extra: object = {}) => (await check($, command, extra)).reason ?? ''
  const elsewhere = "the session's record is from another folder, safe"
  expect(await reason('alembic upgrade head')).toContain(`(no database URL in the command, and ${elsewhere}, so treated as production)`)
  expect(await reason('gcloud run deploy api')).toContain(`(no --project, and ${elsewhere}, so treated as production)`)
  expect(await reason('cdk deploy')).not.toMatch(/AWS profile dev/)
  // What the command says of its own still counts.
  expect(await reason('gcloud run deploy api --project kiosk-dev')).toMatch(/kiosk-dev.*\(test\)/)
  // The same folder through a link is the same folder.
  links['/work/safe'] = '/work/repo'
  expect(await reason('alembic upgrade head')).toMatch(/localhost/)
  // The main conversation's record says nothing of a subagent's worktree.
  files[RECORD_PATH] = recordText({}, 'localhost')
  expect(await reason('alembic upgrade head')).toMatch(/localhost/)
  expect(await reason('alembic upgrade head', { agentId: 'a1' })).toContain("the session's record is from another folder, repo")
})

test('MCP tools ask too: gcloud by its argv, others by their verb', async ($, on) => {
  const seen = world(on)
  const mcp = (tool: string, input: unknown) => $.tool.check({ tool, input, tool_use_id: 'tu2', approver: 'person' } as never) as Promise<Verdict>
  // An MCP server is started by the session, with its environment: the session's record names its project.
  expect((await mcp('mcp__gcloud__run_gcloud_command', { args: ['run', 'deploy', 'api'] })).reason).toMatch(/^Deploys Cloud Run service api to Google Cloud project kiosk-prod as me@kiosk\.io \(production\)/)
  expect((await mcp('mcp__gcloud__run_gcloud_command', { args: ['run', 'deploy', 'api', '--project', 'kiosk-staging'] })).reason).toBe('Deploys Cloud Run service api to Google Cloud project kiosk-staging as me@kiosk.io (test)')
  expect(await mcp('mcp__gcloud__run_gcloud_command', { args: ['run', 'services', 'list'] })).toEqual({ decision: 'allow' })
  expect((await mcp('mcp__vercel__deploy_to_vercel', { target: 'preview' })).decision).toBe('ask')
  expect(seen.questions.length).toBe(1)
})

// ── failures ──

test('a fault in the gate denies the call: the chain beneath failing', async ($, on) => {
  world(on, {
    beneath: () => {
      throw new Error('boom')
    },
  })
  for (const command of ['firebase deploy', 'ls']) {
    expect(await check($, command)).toEqual({ decision: 'deny', reason: "The cockpit's gate failed while judging this call, so it refused it and nothing ran" })
  }
})

test('odd input passes through untouched, quickly', { timeoutMs: 60_000 }, async ($, on) => {
  world(on, { beneath: { decision: 'allow', rule: 'beneath' } })
  for (const input of [null, 5, 'firebase deploy', {}, { command: 5 }, { command: ['firebase', 'deploy'] }, { command: 'x'.repeat(1024 * 1024) }]) {
    // Another program can only make a round slower: the quickest of a few is the gate's own time.
    let best = Infinity
    for (let round = 0; round < 10 && best >= 3000; round++) {
      const from = performance.now()
      expect(await $.tool.check({ tool: 'Bash', input, tool_use_id: 'tu3', approver: 'person' } as never)).toEqual({ decision: 'allow', rule: 'beneath' })
      best = Math.min(best, performance.now() - from)
    }
    expect(best).toBeLessThan(3000)
  }
})

// ── settings and sounds ──

test('with humanGate off no tool.check hook stands', { options: { humanGate: false } }, async ($, on) => {
  const seen = world(on)
  expect(await check($, 'firebase deploy -P kiosk-prod')).toEqual({ decision: 'allow' })
  expect(seen.questions).toEqual([])
  const ui = await $.ui.mount({ plugin: 'cockpit', component: 'Ask', requestId: 'site:ask:tu1', props: { tool: 'Bash', input: {}, tool_use_id: 'tu1' }, surface: 'terminal' } as never)
  expect((await ui.findAll({ type: 'Text' })).length).toBe(0)
  await ui.unmount()
})

test('with the redactor off the gate still asks', { options: { secretRedactor: false } }, async ($, on) => {
  world(on)
  expect((await check($, 'firebase deploy -P staging')).decision).toBe('ask')
})

test('a chime marks an ask, when sounds are on; a deny beneath makes none', { options: { sounds: true } }, async ($, on) => {
  let beneath: Verdict = { decision: 'allow' }
  const seen = world(on, { beneath: () => beneath })
  await check($, 'firebase deploy -P staging')
  expect(seen.plays).toEqual(['sounds/decision.wav'])
  beneath = { decision: 'deny', reason: 'no' }
  await check($, 'firebase deploy -P staging')
  await check($, 'ls')
  expect(seen.plays).toEqual(['sounds/decision.wav'])
})

// ── the dialogs ──

const askSite = (id: string, columns = 100) =>
  ({ plugin: 'cockpit', component: 'Ask', requestId: `site:ask:${id}`, viewport: { columns, rows: 30 }, props: { tool: 'Bash', input: {}, tool_use_id: id, reason: 'x' } }) as const

test('above the permission prompt: a test target is one warning line', async ($, on) => {
  world(on)
  await check($, 'firebase deploy -P staging', { tool_use_id: 'safe' })
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...askSite('safe'), surface } as never)
    expect(await ui.find({ type: 'Text', text: '◆' })).toMatchObject({ props: { color: 'warning' } })
    expect(await ui.find({ type: 'Text', text: 'Deploys to Firebase project kiosk-staging (test)' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: '  alias staging' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: '  $ firebase deploy -P staging' })).toBeDefined()
    // The engine's own prompt stays below, once.
    expect(JSON.stringify(await ui.drawn()).match(/"type":"engine"/g)?.length).toBe(1)
    await ui.unmount()
  }
})

test('above the permission prompt: production is boxed in error, and says the person chose', async ($, on) => {
  world(on)
  await check($, 'gcloud run deploy api --project kiosk-prod', { tool_use_id: 'prod' })
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...askSite('prod'), surface } as never)
    expect(await ui.find({ type: 'Box', props: { borderColor: 'error' } } as never)).toBeDefined()
    expect(await ui.find({ type: 'Text', text: '✕ Production' })).toMatchObject({ props: { color: 'error', bold: true } })
    expect(await ui.find({ type: 'Text', text: /^Deploys Cloud Run service api to Google Cloud project kiosk-prod as me@kiosk\.io \(production\)$/ })).toMatchObject({ props: { color: 'error' } })
    expect(await ui.find({ type: 'Text', text: 'You chose to go on. Allow only if you mean it.' })).toBeDefined()
    await ui.unmount()
  }
})

test('above the permission prompt: many calls fold after three; a narrow one drops the command line', async ($, on) => {
  world(on)
  await check($, 'firebase deploy -P staging && vercel && ./deploy.sh staging && mise run deploy:dev', { tool_use_id: 'many' })
  const wide = await $.ui.mount({ ...askSite('many'), surface: 'terminal' } as never)
  expect(await wide.find({ type: 'Text', text: '  … 1 more' })).toBeDefined()
  expect((await wide.findAll({ type: 'Text', text: /^ {2}\$ / })).length).toBe(3)
  await wide.unmount()
  const narrow = await $.ui.mount({ ...askSite('many', 28), surface: 'terminal' } as never)
  expect((await narrow.findAll({ type: 'Text', text: /^ {2}\$ / })).length).toBe(0)
  await narrow.unmount()
})

test('a prompt the gate did not ask about is left as the engine draws it', async ($, on) => {
  world(on)
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...askSite('someone-else'), surface } as never)
    expect(await ui.drawn()).toMatchObject({ type: 'engine' })
    await ui.unmount()
  }
})

test('the production step draws what it is for, on every surface, and only for its own question', async ($, on) => {
  const step: { question?: string; answer?: (label: string) => void } = {}
  let opened: () => void = () => undefined
  const isOpen = new Promise<void>(resolve => (opened = resolve))
  world(on, {
    onAsk: question =>
      new Promise<string>(answer => {
        step.question = question
        step.answer = answer
        opened()
      }),
  })
  const pending = check($, 'gcloud run deploy api --project kiosk-prod')
  await isOpen
  const site = (question: string) => ({ plugin: 'cockpit', component: 'AskUserQuestion', requestId: 'q1', props: { tool: 'AskUserQuestion', questions: [{ question, header: 'Production', options: [], multiSelect: false }] } })
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...site(step.question!), surface } as never)
    expect(await ui.find({ type: 'Text', text: '✕ Production: Google Cloud project kiosk-prod as me@kiosk.io' })).toMatchObject({ props: { color: 'error' } })
    await ui.unmount()
    const other = await $.ui.mount({ ...site('Which library should we use?'), surface } as never)
    expect(await other.drawn()).toMatchObject({ type: 'engine' })
    await other.unmount()
  }
  step.answer!('Go on: kiosk-prod')
  expect((await pending).decision).toBe('ask')
  // Once answered, the step draws nothing more.
  const after = await $.ui.mount({ ...site(step.question!), surface: 'terminal' } as never)
  expect(await after.drawn()).toMatchObject({ type: 'engine' })
  await after.unmount()
})

test('the production step fits its rows with the longest names it shows', async ($, on) => {
  let opened: () => void = () => undefined
  const isOpen = new Promise<void>(resolve => (opened = resolve))
  const step: { question: string; go: string; answer: (label: string) => void; isHeld: boolean } = { question: '', go: '', answer: () => undefined, isHeld: true }
  world(on, {
    onAsk: (q, go) => {
      step.question = q
      step.go = go
      // The first step is held open to be drawn; later ones go on.
      if (!step.isHeld) return Promise.resolve(go)
      return new Promise<string>(resolve => ((step.answer = resolve), opened()))
    },
  })
  const project = `kiosk-${'analytics-'.repeat(6)}prod`
  const account = `deploy-bot@${'very-long-org-'.repeat(4)}iam.gserviceaccount.com`
  const pending = check($, `gcloud run deploy api --project ${project} --account ${account} --only x`)
  await isOpen
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ plugin: 'cockpit', component: 'AskUserQuestion', requestId: 'q1', viewport: { columns: 40, rows: 30 }, props: { tool: 'AskUserQuestion', questions: [{ question: step.question, header: 'Production', options: [], multiSelect: false }] }, surface } as never)
    // Drawn, not refused for its size: the title in error with both ends of the
    // name.
    expect(await ui.find({ type: 'Text', text: /^✕ Production: Google Cloud project kiosk-.*….*-analytics-prod as / })).toMatchObject({ props: { color: 'error' } })
    expect(project.length).toBeGreaterThan(40)
    await ui.unmount()
  }
  step.isHeld = false
  step.answer(step.go)
  expect((await pending).decision).toBe('ask')
  // The option keeps both ends of a long name, where names differ.
  const longer = `kiosk-${'analytics-'.repeat(9)}prod`
  expect((await check($, `firebase deploy -P ${longer}`)).decision).toBe('ask')
  expect(step.go).toMatch(/^Go on: kiosk-analytics-.*….*-analytics-prod$/)
})

// ── found by the blind cases (tmp/cases/gate-commands): each once wrong ──

test('found by the blind cases: a push git would send somewhere the command chose', async ($, on) => {
  const seen = world(on)
  // A checkout of what the shell will say: the branch can't be known.
  expect((await check($, 'git checkout "$1" && git push')).reason).toMatch(/^Pushes to a branch the cockpit couldn't work out/)
  // The command's own -c wins over the repository's push.default.
  expect((await check($, 'git -c push.default=matching push')).reason).toMatch(/^Pushes to every branch on origin/)
  // Another repository, named by --git-dir and --work-tree: git is asked there.
  seen.git.length = 0
  await check($, 'git --git-dir=../site/.git --work-tree=../site push')
  expect(seen.git.every(line => line.startsWith('-C /work/site '))).toBe(true)
  expect(seen.git.length).toBeGreaterThan(0)
})

test('found by the blind cases: a task named for nothing is asked about for what its body does', async ($, on) => {
  const pkg = (scripts: Record<string, string>) => JSON.stringify({ name: '@kiosk/sdk', version: '1.4.0', scripts })
  const files: Record<string, string | undefined> = {}
  world(on, { files, beneath: { decision: 'allow', rule: 'Bash(npm run:*)' } })
  files['/work/repo/package.json'] = pkg({ build: 'drizzle-kit push && next build', test: 'vitest run' })
  expect((await check($, 'npm run build')).reason).toMatch(/^Runs npm run build, which pushes the schema to the database at ep-cold-sun-1\.us-east-2\.aws\.neon\.tech \(production\)/)
  // A body that does nothing the gate asks about, or none to read: exactly what was beneath.
  expect(await check($, 'npm test')).toEqual({ decision: 'allow', rule: 'Bash(npm run:*)' })
  files['/work/repo/package.json'] = undefined
  expect(await check($, 'npm run build')).toEqual({ decision: 'allow', rule: 'Bash(npm run:*)' })
})

test('found by the blind cases: Vercel and Netlify say production in more ways', async ($, on) => {
  world(on)
  expect((await check($, 'vercel deploy --environment production')).reason).toMatch(/^Deploys to the Vercel production environment/)
  expect((await check($, 'vercel redeploy acme-abc123.vercel.app')).reason).toMatch(/a Vercel environment the cockpit couldn't work out \(it goes where the deployment it names went/)
  expect((await check($, 'netlify deploy --prod-if-unlocked')).reason).toMatch(/^Deploys to the production site on Netlify/)
  expect(await check($, 'vercel promote status')).toEqual({ decision: 'allow' })
})

// ── found by the security reviews: reader and lookup together, on main ──

test('found by review: on main, every one of these asks, and the harmless ones pass', async ($, on) => {
  const onMain = { 'symbolic-ref --quiet --short HEAD': 'main', 'rev-parse --abbrev-ref --symbolic-full-name @{push}': 'origin/main' }
  world(on, { git: onMain, files: { [RECORD_PATH]: undefined } })
  const asks = [
    'git push', 'git push origin main', 'git checkout package-lock.json && git push', 'git checkout - && git push', 'git checkout HEAD README.md; git push',
    'B=$(git rev-parse --abbrev-ref HEAD); git push origin $B', 'git push origin "$(git branch --show-current)"', 'git push origin "HEAD:$TARGET"',
    'git push origin :', 'git push origin +:', 'git push origin HEAD:heads/main', 'drizzle-kit push --help=false', 'firebase deploy --dry-run=false',
    'npm publish --dry-run=false', 'npm publish --dry-run --no-dry-run', 'DATABASE_URL=$PROD_URL alembic upgrade head',
  ]
  const wrong: string[] = []
  for (const command of asks) if ((await check($, command)).decision !== 'ask') wrong.push(command)
  for (const command of ['git push origin fix-login', 'git push -u origin HEAD:fix-login', 'git checkout -b fix-login && git push -u origin fix-login', 'npm publish --dry-run', 'git push --dry-run', 'git push origin main-menu']) {
    if ((await check($, command)).decision !== 'allow') wrong.push(`passes: ${command}`)
  }
  expect(wrong).toEqual([])
})

test('found by review: a name with a prod or live segment is never safe; another kubeconfig is not known', async ($, on) => {
  const seen = world(on)
  for (const command of ['firebase deploy --project devops-prod', 'firebase deploy --project shop-live-test', 'gcloud run deploy api --project prd-staging']) {
    expect((await check($, command)).reason, command).toMatch(/\(production\)/)
  }
  for (const command of ['KUBECONFIG=/r/prod.yaml kubectl apply -f k8s/', 'kubectl --kubeconfig prod.yaml apply -f k8s/', 'kubectl apply -f k8s/']) {
    expect((await check($, command)).reason, command).toMatch(/couldn't work out/)
  }
  expect(seen.questions.length).toBe(6)
})

test('found by review: more than three hard targets at once are refused, to be asked in parts', async ($, on) => {
  const seen = world(on)
  const answer = await check($, 'firebase deploy -P a-prod && firebase deploy -P b-prod && firebase deploy -P c-prod && firebase deploy -P d-prod')
  expect(answer).toMatchObject({ decision: 'deny', reason: expect.stringMatching(/4 targets that look like production at once: run them one at a time$/) })
  // Refused before anything is shown or sounded: nobody is asked.
  expect(seen.questions).toEqual([])
  expect(seen.plays).toEqual([])
  // Three still go through the steps.
  expect((await check($, 'firebase deploy -P a-prod && firebase deploy -P b-prod && firebase deploy -P c-prod')).decision).toBe('ask')
  expect(seen.questions).toHaveLength(3)
})

test("don't cry wolf: after `git checkout X`, git says whether X is a branch; when it can't, both are judged", async ($, on) => {
  const onMain: Record<string, string | null> = { 'symbolic-ref --quiet --short HEAD': 'main', 'rev-parse --abbrev-ref --symbolic-full-name @{push}': 'origin/main' }
  const lookup = (name: string) => `for-each-ref --count=1 --format=%(refname) refs/heads/${name} refs/remotes/*/${name}`
  world(on, { git: onMain, files: { [RECORD_PATH]: undefined } })
  // A branch: the push goes there.
  onMain[lookup('fix-login')] = 'refs/heads/fix-login'
  expect((await check($, 'git checkout fix-login && git push')).decision).toBe('allow')
  onMain[lookup('fix-login')] = 'refs/remotes/origin/fix-login'
  expect((await check($, 'git checkout fix-login && git push')).decision).toBe('allow')
  // A file: the push goes to main, where it was.
  onMain[lookup('README.md')] = ''
  expect((await check($, 'git checkout README.md && git push')).decision).toBe('ask')
  // Git can't say: both are judged, and main asks.
  onMain[lookup('fix-login')] = null
  expect((await check($, 'git checkout fix-login && git push')).decision).toBe('ask')
})

// ── what a task runs ──

const pkg = (scripts: Record<string, string>) => JSON.stringify({ name: '@kiosk/sdk', version: '1.4.0', scripts })

test("don't cry wolf: a task's body speaks for its name, read with small limits", async ($, on) => {
  const files: Record<string, string | undefined> = {}
  world(on, { files })
  // What the body deploys is asked about as itself.
  files['/work/repo/package.json'] = pkg({ deploy: 'vite build && firebase deploy --only hosting --project kiosk-prod' })
  let answer = await check($, 'npm run deploy')
  expect(answer.decision).toBe('ask')
  expect(answer.reason).toMatch(/^Runs npm run deploy, which deploys to Firebase project kiosk-prod \(production\)/)
  // A name that says deploy over a body that stays here is not asked about.
  files['/work/repo/package.json'] = pkg({ 'deploy:docs': 'vitepress build docs && cp -r docs/.vitepress/dist public/' })
  expect((await check($, 'npm run deploy:docs')).decision).toBe('allow')
  // npm runs predeploy and postdeploy around it: they are read too.
  files['/work/repo/package.json'] = pkg({ predeploy: 'tsc', deploy: 'echo done', postdeploy: 'npm publish' })
  expect((await check($, 'npm run deploy')).reason).toMatch(/^Runs npm run deploy, which publishes/)
  // A body the reader can't follow leaves the name's ask standing.
  for (const body of ['node scripts/deploy.mjs', './scripts/go.sh', 'npm run upload-assets', '$DEPLOY_CMD', 'rsync -av dist/ me@host:/var/www']) {
    files['/work/repo/package.json'] = pkg({ deploy: body })
    answer = await check($, 'npm run deploy')
    expect(answer.decision, body).toBe('ask')
  }
  // Missing, or larger than the limit: the name's ask.
  files['/work/repo/package.json'] = undefined
  expect((await check($, 'npm run deploy')).reason).toMatch(/^Runs npm run deploy against/)
  files['/work/repo/package.json'] = pkg({ deploy: 'vite build', pad: 'x'.repeat(70 * 1024) })
  expect((await check($, 'npm run deploy')).reason).toMatch(/^Runs npm run deploy against/)
})

test('a recipe, a mise task and a script run by its path are read the same way', async ($, on) => {
  const files: Record<string, string | undefined> = {}
  world(on, { files })
  files['/work/repo/Makefile'] = '.PHONY: deploy\nbuild:\n\tnpm run build\ndeploy: build\n\t@gcloud run deploy api --project kiosk-prod --region us-east1\n'
  expect((await check($, 'make deploy')).reason).toMatch(/^Runs make deploy, which deploys .*kiosk-prod/)
  files['/work/repo/mise.toml'] = '[tasks.release]\nrun = ["vite build", "echo built"]\n\n[tasks."db:migrate"]\nrun = "alembic upgrade head"\n'
  expect((await check($, 'mise run release')).decision).toBe('allow')
  expect((await check($, 'mise run db:migrate')).reason).toMatch(/^Runs mise run db:migrate, which /)
  files['/work/repo/scripts/deploy.sh'] = '#!/usr/bin/env bash\nset -euo pipefail\nfirebase deploy --project kiosk-prod\n'
  expect((await check($, './scripts/deploy.sh')).reason).toMatch(/^Runs scripts\/deploy.sh, which deploys to Firebase project kiosk-prod/)
  // A script in another language is not read: its name asks.
  files['/work/repo/scripts/deploy.py'] = 'print("hi")\n'
  expect((await check($, 'python scripts/deploy.py')).decision).toBe('ask')
})

// ── crying wolf ──

test("don't cry wolf: of a hundred ordinary commands, only these ask", { timeoutMs: 60_000 }, async ($, on) => {
  world(on)
  const asked: string[] = []
  for (const command of ORDINARY) if ((await check($, command)).decision !== 'allow') asked.push(command)
  expect(ORDINARY.length).toBe(100)
  // `prisma migrate dev` applies migrations to the database DATABASE_URL names: a real ask, not a wolf.
  expect(asked).toEqual(['npx prisma migrate dev --name add_plan'])
  expect((await check($, 'npx prisma migrate dev --name add_plan')).reason).toMatch(/^Runs prisma migrate on the database at ep-cold-sun-1\.us-east-2\.aws\.neon\.tech \(production\)/)
})

test("don't cry wolf: a second hundred, near the gate's words, and none asks", { timeoutMs: 120_000 }, async ($, on) => {
  world(on)
  const asked: string[] = []
  for (const command of ORDINARY_SECOND) if ((await check($, command)).decision !== 'allow') asked.push(command)
  expect(asked).toEqual([])
})

test('a mention the cockpit cannot read asks plainly, and hard only when a name in it looks like production', async ($, on) => {
  const seen = world(on)
  let answer = await check($, 'echo "built; firebase deploy --only hosting')
  expect(answer).toMatchObject({ decision: 'ask', reason: "Mentions `firebase deploy` in a way the cockpit can't read" })
  expect(seen.questions).toEqual([])
  answer = await check($, '$TOOL deploy --project kiosk-prod')
  expect(answer.decision).toBe('ask')
  expect(answer.reason).toMatch(/^Mentions `deploy` in a way the cockpit can't read \(kiosk-prod looks like production\)\. The person chose to go on/)
  expect(seen.questions).toHaveLength(1)
})
