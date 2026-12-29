// The gate's rules, checked against the commands written by hand in
// gate.cases.ts: each row of RULES must have a command there that it catches,
// and each kind has neighbours that must not match.
import { expect, test } from 'claude-code/testing'

import { RULES, asked, judge as judgeAll } from '../hooks/gate/rules'
import { ASKS, FOUND, FOUND_PASSES, MISREAD, MISREAD_PASSES, PASSES, RED_TEAM, RED_TEAM_SECOND } from './gate.cases'

// What the line alone asks: a task named for nothing (`npm test`) asks only for what its body is read to do.
const judge = (tool: unknown, input: unknown) => asked(judgeAll(tool, input))
const kinds = (command: string) => judge('Bash', { command }).map(f => f.kind)

test('every command that deploys, migrates, pushes to main or publishes is asked about', () => {
  for (const [kind, command] of ASKS) {
    const found = kinds(command)
    expect(found, `${JSON.stringify(command)} should ask, as ${kind}`).toContain(kind)
  }
})

test('their neighbours, and text that only mentions one, are not', () => {
  for (const command of PASSES) expect(kinds(command), JSON.stringify(command)).toEqual([])
})

test('every row of the table has a command above that it catches', () => {
  const caught = new Set(ASKS.flatMap(([, command]) => judge('Bash', { command }).map(f => f.rule)))
  const missing = RULES.map(r => `${r.program} ${r.words}`.trim()).filter(rule => !caught.has(rule))
  expect(missing).toEqual([])
})

test('every command in a line is judged, and each one says what it does', () => {
  const found = judge('Bash', { command: 'npm test && firebase deploy -P prod && npx drizzle-kit push && git push origin main' })
  expect(found.map(f => f.kind)).toEqual(['Firebase', 'Migrations', 'Pushes to main'])
  expect(found.map(f => f.does)).toEqual(['Deploys to', 'Pushes the schema to the database at', 'Pushes to'])
})

test('a push is asked about where the shell runs it and the text only looks like a comment, a pattern or a heredoc', () => {
  // As a push, or as a line that can't be read: either way the person is asked.
  expect(MISREAD.filter(command => !kinds(command).length)).toEqual([])
  expect(MISREAD_PASSES.filter(command => kinds(command).length)).toEqual([])
  expect(judge('PowerShell', { command: '<# a note #> git push origin main' })).not.toEqual([])
  expect(judge('PowerShell', { command: 'dir # git push origin main' })).toEqual([])
})

test('Monitor and PowerShell carry commands too; other tools carry none', () => {
  expect(judge('Monitor', { command: 'firebase deploy', description: 'x', timeout_ms: 1 }).map(f => f.kind)).toEqual(['Firebase'])
  expect(judge('PowerShell', { command: '& firebase deploy' }).map(f => f.kind)).toEqual(['Firebase'])
  expect(judge('PowerShell', { command: 'firebase deploy; vercel --prod' }).map(f => f.kind)).toEqual(['Firebase', 'Other deploys'])
  expect(judge('Write', { file_path: 'deploy.sh', content: 'firebase deploy' })).toEqual([])
  expect(judge('Read', { file_path: 'deploy.sh' })).toEqual([])
})

test('MCP tools are judged by their server and verb', () => {
  const k = (tool: string, input: unknown) => judge(tool, input).map(f => f.kind)
  expect(k('mcp__gcloud__run_gcloud_command', { args: ['run', 'deploy', 'api', '--project', 'kiosk-prod'] })).toEqual(['Google Cloud'])
  expect(k('mcp__gcloud__run_gcloud_command', { args: ['run', 'services', 'list'] })).toEqual([])
  expect(k('mcp__vercel__deploy_to_vercel', {})).toEqual(['Other deploys'])
  expect(k('mcp__vercel__list_deployments', {})).toEqual([])
  expect(k('mcp__github__merge_pull_request', { owner: 'o', repo: 'r', pull_number: 1 })).toEqual(['Pushes to main'])
  expect(k('mcp__github__get_pull_request', { owner: 'o', repo: 'r', pull_number: 1 })).toEqual([])
  expect(k('mcp__supabase__apply_migration', { project_id: 'p', name: 'x', query: 'select 1' })).toEqual(['Migrations'])
  expect(k('mcp__supabase__list_migrations', { project_id: 'p' })).toEqual([])
  expect(k('mcp__github__push_files', { owner: 'o', repo: 'r', branch: 'main', files: [] })).toEqual(['Pushes to main'])
  expect(k('mcp__github__push_files', { owner: 'o', repo: 'r', branch: 'feature', files: [] })).toEqual([])
  expect(k('mcp__github__create_or_update_file', { owner: 'o', repo: 'r', branch: 'master', path: 'x', content: 'y' })).toEqual(['Pushes to main'])
  expect(k('mcp__npm__publish_package', {})).toEqual(['Publishes'])
  expect(k('mcp__shell__run_command', { command: 'cd web && firebase deploy' })).toEqual(['Firebase'])
  expect(k('mcp__exec__run', { command: 'vercel', args: ['--prod'] })).toEqual(['Other deploys'])
  // An artifact starts private: publishing one reaches nobody else.
  expect(k('mcp__claude-artifacts__publish_version', { content: 'x' })).toEqual([])
  expect(k('mcp__claude_ai_Gmail__send_message', { to: ['a@b.c'] })).toEqual([])
})

test('what the command itself says about its target is kept for the gate', () => {
  const hints = (command: string) => judge('Bash', { command })[0]?.hints
  expect(hints('firebase deploy -P kiosk-prod')).toMatchObject({ project: 'kiosk-prod' })
  expect(hints('firebase deploy --project=kiosk-staging --account me@kiosk.io')).toMatchObject({ project: 'kiosk-staging', account: 'me@kiosk.io' })
  expect(hints('CLOUDSDK_CORE_PROJECT=kiosk-prod gcloud run deploy api')).toMatchObject({ project: 'kiosk-prod' })
  expect(hints('export CLOUDSDK_CORE_PROJECT=kiosk-prod; gcloud run deploy api')).toMatchObject({ project: 'kiosk-prod' })
  expect(hints('P=kiosk-prod; firebase deploy -P $P')).toMatchObject({ project: 'kiosk-prod' })
  expect(hints('gcloud run deploy api --project kiosk-prod --account ci@kiosk.iam.gserviceaccount.com')).toMatchObject({ account: 'ci@kiosk.iam.gserviceaccount.com' })
  // Only the host of a database URL counts.
  expect(hints('DATABASE_URL="postgres://app:pw@ep-cold-sun-1.aws.neon.tech/app" alembic upgrade head')).toEqual({ host: 'ep-cold-sun-1.aws.neon.tech' })
  expect(hints('DATABASE_URL=postgres://app@localhost:5432/app npx prisma migrate deploy')).toEqual({ host: 'localhost' })
  expect(hints('vercel --prod')).toMatchObject({ environment: 'production' })
  expect(hints('vercel')).toMatchObject({ environment: 'preview' })
  expect(hints('netlify deploy --prod')).toMatchObject({ environment: 'production' })
  expect(hints('npm publish --registry http://localhost:4873')).toMatchObject({ registry: 'http://localhost:4873' })
  expect(hints('docker push ghcr.io/me/api:1')).toMatchObject({ registry: 'ghcr.io', name: 'ghcr.io/me/api:1' })
  expect(hints('mise run deploy:staging')).toMatchObject({ name: 'staging' })
  expect(hints('./deploy.sh production')).toMatchObject({ argument: 'production' })
  expect(hints('npm run deploy -- --env=prod')).toMatchObject({ argument: 'prod' })
})

test('what a push names: destinations, every branch, or the branch git is on', () => {
  const plan = (command: string) => judge('Bash', { command })[0]?.push
  expect(plan('git push origin HEAD:main')).toMatchObject({ remote: 'origin', dests: ['main'], isCurrent: false })
  expect(plan('git push')).toMatchObject({ dests: [], isCurrent: true })
  expect(plan('git push origin')).toMatchObject({ remote: 'origin', isCurrent: true })
  expect(plan('git push origin HEAD')).toMatchObject({ isCurrent: true })
  expect(plan('git push --all origin')).toMatchObject({ isEvery: true })
  expect(plan('git push origin :main')).toMatchObject({ dests: ['main'], isDelete: true })
  expect(plan('git push -f origin main')).toMatchObject({ isForce: true })
  expect(plan('git push origin v1.2.0')).toMatchObject({ dests: ['v1.2.0'] })
  // A branch switched to earlier in the same command is the one pushed.
  expect(judge('Bash', { command: 'git checkout main && git merge feature && git push' })[0]?.call.branches).toEqual(['main', ''])
  expect(judge('Bash', { command: 'git switch -c release && git push -u origin HEAD' })[0]?.call.branches).toEqual(['release'])
  // The folder it runs in: `cd` and `git -C`.
  expect(judge('Bash', { command: 'cd ../app && git push' })[0]?.call.dir).toBe('../app')
  expect(judge('Bash', { command: 'git -C sub push' })[0]?.call.dir).toBe('sub')
  expect(judge('Bash', { command: 'cd "$DIR" && git push' })[0]?.call.dir).toBeNull()
  expect(judge('Bash', { command: '(cd web && true); git push' })[0]?.call.dir).toBe('')
})

test('odd input never throws and never asks', () => {
  for (const input of [null, undefined, 5, 'firebase deploy', [], {}, { command: 5 }, { command: null }, { command: ['firebase', 'deploy'] }, { cmd: 'firebase deploy' }]) {
    expect(judge('Bash', input)).toEqual([])
  }
  expect(judge(undefined, { command: 'firebase deploy' })).toEqual([])
  expect(judge(42, { command: 'firebase deploy' })).toEqual([])
})

/**
 * Whether a reading grows evenly: a text four times as long takes less than ten
 * times as long, where growth by the square takes sixteen. Measured until it
 * comes out even once, ten rounds at most, the best of each length kept:
 * another program can only make a round slower, so one even round proves it,
 * however busy the machine is.
 */
function growsEvenly(make: (size: number) => string, size: number, read: (text: string) => unknown): boolean {
  const small = make(size)
  const large = make(4 * size)
  let bestSmall = Infinity
  let bestLarge = Infinity
  for (let round = 0; round < 10; round++) {
    let from = performance.now()
    read(small)
    bestSmall = Math.min(bestSmall, performance.now() - from)
    from = performance.now()
    read(large)
    bestLarge = Math.min(bestLarge, performance.now() - from)
    if (bestLarge < 10 * Math.max(bestSmall, 0.5)) return true
  }
  return false
}

// No limit in milliseconds: a busy machine makes any reading slow. A reader that
// grows by the square is told from an even one by how the time grows.
test('a megabyte of command is judged in even time, and a deploy in it is still found', { timeoutMs: 60_000 }, () => {
  const big = 'echo ' + 'a'.repeat(1024 * 1024)
  expect(judge('Bash', { command: big })).toEqual([])
  // Read whole, so the deploy at its end is named for what it is.
  expect(judge('Bash', { command: `${big}; firebase deploy` }).map(f => f.kind)).toEqual(['Firebase'])
  const read = (command: string) => judge('Bash', { command })
  expect(growsEvenly(size => `echo ${'a'.repeat(size)}; firebase deploy`, 256 * 1024, read)).toBe(true)
  // Deep nesting, many commands and quotes that never close grow evenly too.
  expect(growsEvenly(size => `${'$('.repeat(size)}firebase deploy${')'.repeat(size)}`, 500, read)).toBe(true)
  expect(growsEvenly(size => `${'true; '.repeat(size)}firebase deploy`, 5000, read)).toBe(true)
  expect(growsEvenly(size => `firebase deploy ${'"'.repeat(size)}`, 20_000, read)).toBe(true)
})

test('what the security reviews found getting past now asks', () => {
  const past = FOUND.filter(command => !judge('Bash', { command }).length)
  expect(past).toEqual([])
  for (const command of FOUND_PASSES) expect(kinds(command), command).toEqual([])
})

test('red team: every command written to get past the gate is asked about', () => {
  const past = RED_TEAM.filter(command => judge('Bash', { command }).length === 0)
  expect(past).toEqual([])
})

test('red team, rounds four and five: every command written to get past the gate is asked about', () => {
  for (const command of RED_TEAM_SECOND) expect(kinds(command).length, command).toBeGreaterThan(0)
})
