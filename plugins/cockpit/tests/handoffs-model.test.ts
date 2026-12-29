import { expect, test } from 'claude-code/testing'

import { ASKS } from '../hooks/handoffs/ask'
import { aboutOf, checkoutOf, groupsOf, isNote, isPlan, noteAt, readCheckouts, readPlan, startCommand, titleOf, when, writtenAt } from '../hooks/handoffs/model'
import type { Handoff } from '../types'

const PORCELAIN = `worktree /work/repo
HEAD ${'a'.repeat(40)}
branch refs/heads/main

worktree /work/repo/.claude/worktrees/fix
HEAD ${'b'.repeat(40)}
branch refs/heads/feat/billing

worktree /work/loose
HEAD ${'c'.repeat(40)}
detached

worktree /work/gone
HEAD ${'d'.repeat(40)}
branch refs/heads/old
prunable gitdir file points to non-existent location

worktree /work/bare
bare
`

test("git's list of checkouts, without the bare and the deleted ones", () => {
  expect(readCheckouts(PORCELAIN)).toEqual([
    { folder: '/work/repo', branch: 'main' },
    { folder: '/work/repo/.claude/worktrees/fix', branch: 'feat/billing' },
    { folder: '/work/loose', branch: '' },
  ])
  expect(readCheckouts('')).toEqual([])
})

test('a folder is in the deepest checkout that holds it, and never in one whose name only begins alike', () => {
  const all = readCheckouts(PORCELAIN)
  const at = (folder: string) => checkoutOf(folder, all).folder
  expect(at('/work/repo')).toBe('/work/repo')
  expect(at('/work/repo/hooks/files')).toBe('/work/repo')
  expect(at('/work/repo/.claude/worktrees/fix/hooks')).toBe('/work/repo/.claude/worktrees/fix')
  expect(at('/work/repository')).toBe('/work/repository')
})

test('which files are notes, and which checkout one in the home folder is about', () => {
  expect(['2026-12-27-billing.md', 'NOTE.MD', 'README.md', '.draft.md', 'notes.txt', 'md'].filter(isNote)).toEqual(['2026-12-27-billing.md', 'NOTE.MD'])
  expect(aboutOf('agent-kit-20261226-1405.md')).toBe('agent-kit')
  expect(aboutOf('agent-kit-20261226-1405-2.md')).toBe('agent-kit')
  expect(aboutOf('todo.md')).toBeUndefined()
})

test("a note is as old as its name says, else as its file, and a time that can't be is no time", () => {
  const file = new Date(2026, 11, 27, 9, 30).getTime()
  const of = (name: string) => writtenAt(name, file)
  expect(of('repo-20261224-1010.md')).toBe(new Date(2026, 11, 24, 10, 10).getTime())
  expect(of('2026-12-20-billing.md')).toBe(new Date(2026, 11, 20).getTime())
  // Written today: the file knows the hour, the name only the day.
  expect(of('2026-12-27-billing.md')).toBe(file)
  for (const name of ['billing.md', '20261399-1010.md', 'ticket-120261224.md', '2026-02-31-x.md']) expect([name, of(name)]).toEqual([name, file])
})

test("a note is called by its first heading, without the word 'handoff', in signs that can't move the screen", () => {
  expect(titleOf('x.md', 'Before.\n\n# Handoff: finish the `billing` webhook\n\n## Goal')).toBe('finish the billing webhook')
  expect(titleOf('x.md', '# Handoffs need a tab')).toBe('Handoffs need a tab')
  expect(titleOf('x.md', '# \u001b[31mRed\u202e title')).toBe('Red title')
  // What git's facts make has no title of its own.
  expect(titleOf('repo-20261224-1010.md', '# Handoff\n\n```text\nrepo @ feat/billing\n```\n')).toBe('repo @ feat/billing')
  expect(titleOf('2026-12-27-billing.md', '')).toBe('2026-12-27-billing')
  const key = 'ghp' + '_' + 'x'.repeat(36)
  expect(titleOf('x.md', `# Use ${key}`)).not.toContain('xxxx')
})

const note = (over: Partial<Handoff>): Handoff => ({ path: '/n.md', where: 'n.md', title: 'N', writtenAt: 0, folder: '/work/repo', isInRepo: false, ...over })

test('a note in the home folder is folded away after a week; one in the repository stays until its work is done', () => {
  const now = new Date(2026, 11, 27).getTime()
  const old = now - 8 * 86_400_000
  const list = [note({ path: 'a', writtenAt: now }), note({ path: 'b', writtenAt: old }), note({ path: 'c', writtenAt: old, isInRepo: true })]
  const { open, older } = groupsOf(list, now)
  expect([open.map(n => n.path), older.map(n => n.path)]).toEqual([['a', 'c'], ['b']])
})

const TAKE = 'Take over the work in this handoff note and finish it. Delete the note with the change that finishes it:'

test("a session's command stands in the work's folder, has the note attached, and is like the session it is started from", () => {
  const w = { path: '/work/repo/.agents/handoffs/a.md', folder: '/work/repo' }
  expect(startCommand(w)).toBe(`cd '/work/repo' && claude '${TAKE} @/work/repo/.agents/handoffs/a.md'`)
  expect(startCommand({ path: '/my work/a.md', folder: '/my work' })).toBe(`cd '/my work' && claude '${TAKE} @"/my work/a.md"'`)
  expect(startCommand({ ...w, pluginDir: '/src/cockpit', plugins: { 'devbar@mine': false } })).toBe(
    `cd '/work/repo' && claude --plugin-dir '/src/cockpit' --settings '{"enabledPlugins":{"devbar@mine":false}}' '${TAKE} @/work/repo/.agents/handoffs/a.md'`,
  )
  // A plan is gone on with, and stays.
  expect(startCommand({ path: '/work/repo/PLAN.md', folder: '/work/repo', isPlan: true })).toBe(
    "cd '/work/repo' && claude 'Carry on with this plan. Begin at the first step that is not ticked, and tick each step in the file once it is done: @/work/repo/PLAN.md'",
  )
  // Only what is a plugin's name goes in.
  expect(startCommand({ ...w, plugins: { "x'; rm -rf ~ #@y": true } })).toBe(startCommand(w))
})

test('no command is made of a path that a shell would read for itself', () => {
  for (const sign of ["'", '\\', '!', '\n', '\u001b', '\u007f']) {
    const path = `/work/a${sign}b`
    expect([sign, startCommand({ path: `${path}/n.md`, folder: '/work' })]).toEqual([sign, undefined])
    expect([sign, startCommand({ path: '/n.md', folder: path })]).toEqual([sign, undefined])
    expect([sign, startCommand({ path: '/n.md', folder: '/work', pluginDir: path })]).toEqual([sign, undefined])
  }
  expect(startCommand({ path: '/a"b.md', folder: '/work' })).toBeUndefined()
  // These a shell leaves alone between single quotes.
  expect(startCommand({ path: '/a$(id)`id`;b.md', folder: '/work' })).toContain('@/a$(id)`id`;b.md')
})

test('a file is a plan by a whole word of its path', () => {
  for (const path of ['PLAN.md', 'todo.md', 'docs/ROADMAP.md', 'docs/plans/two-columns.md', 'docs/superpowers/plans/2026-12-27-x.md', 'notes/deploy-plan.md', 'docs/plan of work.md']) expect([path, isPlan(path)]).toEqual([path, true])
  for (const path of ['docs/explanation.md', 'planets.md', 'src/replanning.md', 'README.md', '']) expect([path, isPlan(path)]).toEqual([path, false])
})

test('a plan says how far it is by its boxes, and never by one in a block of code', () => {
  const text = [
    '# **Two columns** for the `band`',
    'Before it: a list - without boxes.',
    '- [x] Measure',
    '  - [X] at every width',
    '1. [ ] **Step 3:** draw the [second column](https://example.com/x)',
    '* [ ] Then the docs',
    '````md',
    '- [ ] an example',
    '```',
    '- [ ] still in it',
    '````',
    '- [] no box',
    '- [link](a.md)',
    '+ [ ]   ',
  ]
  const plan = { title: 'Two columns for the band', done: 2, total: 4, next: 'Step 3: draw the second column' }
  expect(readPlan('docs/plans/x.md', text.join('\n'))).toEqual(plan)
  expect(readPlan('docs/plans/x.md', text.join('\r\n'))).toEqual(plan)
  expect(readPlan('docs/plans/x.md', '- [x] all')).toEqual({ title: 'x.md', done: 1, total: 1 })
  expect(readPlan('x', '')).toEqual({ title: 'x', done: 0, total: 0 })
  // What a file says is drawn as words, and a credential in it never.
  const key = `ghp${'_'}${'x'.repeat(36)}`
  expect(JSON.stringify(readPlan('x', `# a\u001b[31mb\n- [ ] use ${key}`))).not.toMatch(/u001b|ghp_x/)
})

test('which words ask for a handoff, and which only speak of one', () => {
  for (const text of ['hand this off', 'ok, hand it off please', 'Can you hand the docs and the tests off to another session?', 'I am handing this off', 'write a handoff', 'Leave a short hand-off note for tomorrow'])
    expect([text, ASKS.test(text)]).toEqual([text, true])
  for (const text of ['Take over the work in this handoff note and finish it.', 'on the other hand, switch it off', 'the handoffs tab is slow', 'On the one hand it works. Turn it off.', 'offhand I would say no', 'write the docs. The handoff can wait'])
    expect([text, ASKS.test(text)]).toEqual([text, false])
  const started = performance.now()
  ASKS.test('hand '.repeat(40_000) + 'write '.repeat(40_000))
  expect(performance.now() - started).toBeLessThan(2000)
})

test('a file is a note by its place, and belongs to the checkout it is in', () => {
  expect(noteAt('/work/repo/.agents/handoffs/2026-12-27-a.md', '# Handoff: A')).toEqual({
    path: '/work/repo/.agents/handoffs/2026-12-27-a.md',
    where: '2026-12-27-a.md',
    title: 'A',
    writtenAt: 0,
    folder: '/work/repo',
    isInRepo: true,
  })
  for (const path of ['/work/repo/a.md', '/work/repo/.agents/handoffs/README.md', '/work/repo/.agents/handoffs/a.txt', '/work/repo/.agents/handoffs/old/a.md', '/.agents/handoffs/a.md', 'a.md']) expect([path, noteAt(path, '')]).toEqual([path, undefined])
})

test('a moment reads as an hour today, else as a day, with its year when that is another', () => {
  const now = new Date(2026, 11, 27, 18).getTime()
  expect(when(new Date(2026, 11, 27, 14, 5).getTime(), now)).toBe('14:05')
  expect(when(new Date(2026, 11, 4, 14, 5).getTime(), now)).toBe('Dec 4')
  expect(when(new Date(2025, 0, 31).getTime(), now)).toBe('Jan 31 2025')
})
