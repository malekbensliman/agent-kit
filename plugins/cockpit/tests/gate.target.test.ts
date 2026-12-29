// Where a call lands and how hard to ask: names, sentences, the option to go on.
import { expect, test } from 'claude-code/testing'

import { STOP, STOP_AND_SAY, askerOf } from '../hooks/gate/check'
import { factsOf, footerOf, titleOf } from '../hooks/gate/draw'
import { folderOf, repoOfUrl } from '../hooks/gate/resolve'
import { destOf, hostOf, isProtected, judge, readTask } from '../hooks/gate/rules'
import { byHost, byName, goOn, isHard, questionOf, reasonOf, sentence } from '../hooks/gate/target'
import type { Judged } from '../hooks/gate/target'

const judged = (command: string, target: Judged['target']): Judged => ({ finding: judge('Bash', { command })[0]!, target })

test('a name is safe only when plainly a test one; a host when local', () => {
  expect(byName('kiosk-staging')).toEqual({ safety: 'safe', safeWord: 'test' })
  expect(byName('kiosk-prod')).toEqual({ safety: 'production' })
  expect(byName('kiosk')).toEqual({ safety: 'production' })
  expect(byName('preview')).toEqual({ safety: 'safe', safeWord: 'preview' })
  expect(byName(undefined)).toEqual({ safety: 'unknown' })
  expect(byHost('localhost')).toEqual({ safety: 'safe', safeWord: 'local' })
  expect(byHost('db')).toEqual({ safety: 'safe', safeWord: 'local' })
  expect(byHost('ep-cold-sun-1.aws.neon.tech')).toEqual({ safety: 'production' })
  expect(byHost('staging-db.internal.example.com')).toEqual({ safety: 'safe', safeWord: 'test' })
})

test('a test name says so in a part of its own, never inside a word', () => {
  for (const name of ['kiosk-staging', 'api-dev-2', 'kioskStaging', 'shop_stg2', 'web-qa', 'test.pypi.org', 'app-e2e', 'kiosk-sandbox'])
    expect(byName(name), name).toEqual({ safety: 'safe', safeWord: 'test' })
  // The shared isSafeName finds `dev`, `test` and `stage` inside these: the gate doesn't.
  for (const name of ['devops', 'contest-app', 'latest', 'devour-api', 'backstage', 'attestation', 'localize', 'kiosk-production-staging', 'shop-live-test'])
    expect(byName(name), name).toEqual({ safety: 'production' })
  expect(byHost('devdb.example.com')).toEqual({ safety: 'production' })
})

test('the sentence names what happens, where, as whom, and how it counts', () => {
  const prod = judged('gcloud run deploy api', { label: 'Google Cloud project kiosk-prod', name: 'kiosk-prod', account: 'me@kiosk.io', safety: 'production' })
  expect(sentence(prod)).toBe('Deploys Cloud Run service api to Google Cloud project kiosk-prod as me@kiosk.io (production)')
  const unknown = judged('firebase deploy', { label: "a Firebase project the cockpit couldn't work out", safety: 'unknown', why: 'no .firebaserc' })
  expect(sentence(unknown)).toBe("Deploys to a Firebase project the cockpit couldn't work out (no .firebaserc, so treated as production)")
  const preview = judged('vercel', { label: 'a Vercel preview', safety: 'safe', safeWord: 'preview' })
  expect(sentence(preview)).toBe('Deploys to a Vercel preview')
  expect(reasonOf([prod, unknown, preview, prod])).toBe(
    "Deploys Cloud Run service api to Google Cloud project kiosk-prod as me@kiosk.io (production); then deploys to a Firebase project the cockpit couldn't work out (no .firebaserc, so treated as production); then deploys Cloud Run service api to Google Cloud project kiosk-prod as me@kiosk.io (production), and 1 more",
  )
})

test('production and the unknown are hard; a test target and a dry run are not', () => {
  expect(isHard(judged('firebase deploy', { label: 'x', safety: 'production' }))).toBe(true)
  expect(isHard(judged('firebase deploy', { label: 'x', safety: 'unknown' }))).toBe(true)
  expect(isHard(judged('firebase deploy', { label: 'x', safety: 'safe' }))).toBe(false)
  expect(isHard(judged('firebase deploy --dry-run', { label: 'x', safety: 'production' }))).toBe(false)
})

test('the option to go on names the target, else what the call does', () => {
  expect(goOn(judged('firebase deploy', { label: 'x', name: 'kiosk-prod', safety: 'production' }))).toBe('Go on: kiosk-prod')
  expect(goOn(judged('alembic upgrade head', { label: 'x', safety: 'unknown' }))).toBe('Go on: migrate')
  expect(goOn(judged('npm publish', { label: 'x', safety: 'production' }))).toBe('Go on: publish')
  expect(goOn(judged('mise run deploy', { label: 'x', safety: 'unknown' }))).toBe('Go on: deploy')
  expect(questionOf(judged('firebase deploy', { label: 'Firebase project p', name: 'p', safety: 'production' }))).toBe('Deploys to Firebase project p (production). This looks like production. Go on?')
})

test('who raised a check says whether an ask can reach a person', () => {
  expect(askerOf({ tool_use_id: 't' }, { plugin: 'engine' })).toBe('model')
  expect(askerOf({}, { plugin: 'other-mod' })).toBe('query')
  expect(askerOf({ tool_use_id: 't' }, { plugin: 'other-mod' })).toBe('unasked')
  expect(askerOf({}, { plugin: 'hook:PostToolUse' })).toBe('unasked')
  expect(askerOf({}, { plugin: 'engine' })).toBe('unasked')
})

test('refspecs, protected branches, hosts, folders and repositories', () => {
  expect(destOf('main')).toEqual({ dest: 'main', isDelete: false, isHead: false })
  expect(destOf('+HEAD:refs/heads/main')).toEqual({ dest: 'main', isDelete: false, isHead: false })
  expect(destOf(':main')).toEqual({ dest: 'main', isDelete: true, isHead: false })
  expect(destOf('HEAD')).toEqual({ dest: 'HEAD', isDelete: false, isHead: true })
  expect(destOf('refs/tags/v1')).toEqual({ dest: '', isDelete: false, isHead: false })
  expect(isProtected('main')).toBe(true)
  expect(isProtected('main-menu')).toBe(false)
  expect(isProtected('develop', 'develop')).toBe(true)
  expect(hostOf('postgresql://u:p@[::1]:5432/db')).toBe('::1')
  expect(hostOf('host=db.example.com user=app')).toBe('db.example.com')
  expect(hostOf('not a url')).toBe('')
  expect(folderOf('/work/repo', '/home/me', '')).toBe('/work/repo')
  expect(folderOf('/work/repo', '/home/me', '../x/./y')).toBe('/work/x/y')
  expect(folderOf('/work/repo', '/home/me', '~/src')).toBe('/home/me/src')
  expect(folderOf('/work/repo', '/home/me', null)).toBeNull()
  expect(repoOfUrl('git@github.com:malekbensliman/kiosk.git')).toBe('malekbensliman/kiosk')
  expect(repoOfUrl('https://x-access-token:secret@github.com/o/r')).toBe('o/r')
  expect(repoOfUrl('/local/path/remote.git')).toBe('path/remote')
})

test('a task is asked about by its name; one that only checks or builds is not', () => {
  expect(readTask('deploy')).toEqual({ isAsked: true, target: undefined })
  expect(readTask('migrate:prod')).toEqual({ isAsked: true, target: 'prod' })
  expect(readTask('deployStaging')).toEqual({ isAsked: true, target: 'staging' })
  expect(readTask('db:push')).toEqual({ isAsked: true, target: undefined })
  expect(readTask('db:reset')).toEqual({ isAsked: true, target: undefined })
  for (const name of ['test', 'build', 'deploy:check', 'build:release', 'migrate:create', 'release-notes', 'lint', 'dev', 'predeploy']) expect(readTask(name).isAsked, name).toBe(false)
})

test('the dialog’s words: title, facts and footer', () => {
  const line = { safety: 'production' as const, text: 't', target: 'x', account: 'me@x', change: 'only hosting', detail: 'alias prod', command: 'firebase deploy' }
  expect(factsOf(line)).toBe('only hosting · alias prod')
  expect(titleOf({ id: 'a', isHard: true, lines: [line] })).toBe('Production')
  expect(titleOf({ id: 'a', isHard: true, lines: [{ ...line, safety: 'unknown' }] })).toBe('Target not known')
  expect(footerOf({ id: 'a', isHard: true, lines: [line], isPassed: true })).toBe('You chose to go on. Allow only if you mean it.')
})
