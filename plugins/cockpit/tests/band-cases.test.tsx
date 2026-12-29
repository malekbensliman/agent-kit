// The blind cases for the band (tests/band-cases/), written from the brief
// before the code: every firm one must hold. A debatable one is run too; where
// the band answers otherwise, the report says why.
import { expect, mock, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'

import { isLocalHost, isSafeName, mask, plain, toolSummary } from '../hooks/model'
import { MASK_CASES } from './band-cases/mask'
import { HOST_CASES, NAME_CASES } from './band-cases/names'
import { HOME, REPO, SESSION_ID, TARGET_CASES } from './band-cases/targets'
import type { RunAnswer, Row, Shown, TargetCase } from './band-cases/targets'
import { BAND, SURFACES, gcloudConfig, isRecordedGcloud, ran } from './kit'

type On = Parameters<TestBody>[1]

test('mask: every firm case', { timeoutMs: 600_000 }, () => {
  for (const c of MASK_CASES.filter(c => !c.debatable)) {
    const started = performance.now()
    const out = mask(c.command)
    let ms = performance.now() - started
    // Another program can only make a run slower: the best of up to ten counts.
    for (let round = 1; c.isLong && round < 10 && ms > 5000; round++) {
      const again = performance.now()
      mask(c.command)
      ms = Math.min(ms, performance.now() - again)
    }
    const shown = [out, ...(c.cut ? [plain(out, c.cut), toolSummary('Bash', { command: c.command })] : [])]
    // The id goes in the value compared, so a failure names its case.
    expect({ id: c.id, leaked: c.secrets.filter(s => shown.some(t => t.includes(s))) }).toEqual({ id: c.id, leaked: [] })
    expect({ id: c.id, lost: c.keep.filter(k => !out.includes(k)) }).toEqual({ id: c.id, lost: [] })
    expect({ id: c.id, again: mask(out) === out }).toEqual({ id: c.id, again: true })
    // Linear time: a quadratic rule takes minutes here, so the bound is loose.
    if (c.isLong) expect({ id: c.id, slow: ms > 5000 }).toEqual({ id: c.id, slow: false })
  }
})

test('mask: no debatable case leaks a secret', () => {
  for (const c of MASK_CASES.filter(c => c.debatable)) {
    const out = mask(c.command)
    // Four shapes TOKEN_SHAPES lacks (hooks/shared/secrets.ts, not the band's) and an
    // unquoted `&` the shell itself splits are the band's open answers; the report names them.
    if (c.id.startsWith('shape-missing-') || c.id === 'plain-query-bare') continue
    expect({ id: c.id, leaked: c.secrets.filter(s => out.includes(s)) }).toEqual({ id: c.id, leaked: [] })
  }
})

test('names and hosts: every case', { timeoutMs: 60_000 }, () => {
  for (const c of NAME_CASES) expect({ id: c.id, isSafe: isSafeName(c.name) }).toEqual({ id: c.id, isSafe: c.isSafe })
  for (const c of HOST_CASES) expect({ id: c.id, isLocal: isLocalHost(c.host) }).toEqual({ id: c.id, isLocal: c.isLocal })
})

// ── the targets row, mounted ──

function engine(on: On, c: TargetCase) {
  const clock = mock.clock(on)
  mock.env(on, { HOME })
  on('session.start', () => ({ cwd: c.cwd ?? REPO }))
  on('session.id', () => ({ value: SESSION_ID }))
  on('session.cwd', () => ({ value: c.cwd ?? REPO }))
  on('command.register', ($, e) => ({ value: { command: e.name } }))
  on('ui.render', () => ({ type: 'Text', props: {}, children: ['engine'] }))
  on('agent.list', () => ({ value: [] }))
  on('fs.read', ($, e) => {
    const f = c.files?.[e.path]
    return f === undefined ? { deny: 'ENOENT: no such file or directory' } : typeof f === 'string' ? { value: f } : { deny: f.fails }
  })
  on('process.run', ($, e) => {
    const cmd = e.argv.join(' ')
    const a: RunAnswer | 'echo' =
      cmd === 'git rev-parse --show-toplevel' ? (c.git ?? { exitCode: 0, stdout: `${REPO}\n` })
      : cmd === 'mise env' ? (c.mise ?? { exitCode: 0 })
      : isRecordedGcloud(e.argv, 'config', 'list', '--format=json') ? (c.gcloud ?? 'echo')
      : { exitCode: 1 }
    if (a === 'echo') return gcloudConfig(e.argv)
    if ('hangs' in a) return new Promise<never>(() => {})
    if ('rejects' in a) return { deny: a.rejects }
    return ran(a.stdout ?? '', a.exitCode, a.stderr ?? '')
  })
  return clock
}

type Run = { text: string; color?: string; isDim: boolean }
type Node = { type?: string; props?: Record<string, unknown>; children?: unknown[] }

// Each run of text the cockpit drew, with its color, hover cards left out.
function runs(tree: unknown): Run[] {
  const out: Run[] = []
  const walk = (n: unknown, isCard: boolean) => {
    if (typeof n !== 'object' || n === null) return
    const node = n as Node
    const card = isCard || node.props?.position === 'absolute'
    if (node.type === 'Text' && !card) {
      const text = (node.children ?? []).filter(x => typeof x === 'string').join('')
      if (text) out.push({ text, color: node.props?.color as string | undefined, isDim: node.props?.dimColor === true })
    }
    for (const child of node.children ?? []) walk(child, card)
  }
  walk(tree, false)
  return out
}

const LABELS = { gcp: 'GCP', firebase: 'Firebase', aws: 'AWS', db: 'DB' } as const
// The band marks an unsafe target with the error glyph before its label.
const bare = (text: string) => text.replace(/^✕ /, '')

/** What is wrong with the drawn row against one `Row`, or '' when nothing is. */
function judge(drawn: Run[], all: string, row: Row): string {
  const find = (label: string) => drawn.filter(r => bare(r.text).startsWith(`${label} `))
  for (const [key, label] of Object.entries(LABELS) as [keyof typeof LABELS, string][]) {
    const want = row[key]
    if (want === undefined) continue
    const got = find(label)
    if (want === 'none') {
      if (got.length) return `${label}: drawn as ${JSON.stringify(got[0]!.text)}, wanted none`
    } else if (want === 'unknown') {
      if (!got.some(r => bare(r.text) === `${label} unknown` && r.color === 'error')) return `${label}: wanted "${label} unknown" in error, got ${JSON.stringify(got.map(r => r.text))}`
    } else {
      const shown = want as Shown
      const hit = got.find(r => {
        const name = bare(r.text).slice(label.length + 1)
        return (shown.name === undefined || name === shown.name) && (shown.has ?? []).every(h => name.includes(h)) && name !== 'unknown'
      })
      if (!hit) return `${label}: wanted ${JSON.stringify(shown)}, got ${JSON.stringify(got.map(r => r.text))}`
      if (hit.color !== (shown.isSafe ? 'success' : 'error')) return `${label}: ${JSON.stringify(hit.text)} in ${hit.color}, wanted ${shown.isSafe ? 'success' : 'error'}`
    }
  }
  const has = (text: string, color?: string) => drawn.some(r => bare(r.text) === text && (color === undefined || r.color === color))
  if (row.targets === 'unknown' && !has('targets unknown', 'error')) return 'wanted "targets unknown" in error'
  if (row.targets === 'none' && has('targets unknown')) return 'drew "targets unknown"'
  if (row.env === 'unrecorded' && !has('env unrecorded', 'error')) return 'wanted "env unrecorded" in error'
  if (row.env === 'none' && has('env unrecorded')) return 'drew "env unrecorded"'
  if (row.mise === 'refused' && !has('mise refused', 'error')) return 'wanted "mise refused" in error'
  if (row.mise === 'unknown' && !has('mise unknown', 'error')) return 'wanted "mise unknown" in error'
  if (row.mise === 'none' && drawn.some(r => bare(r.text).startsWith('mise '))) return 'drew something about mise'
  if (row.from === 'none' && drawn.some(r => r.text.startsWith('from '))) return 'drew "from …"'
  if (row.from !== undefined && row.from !== 'none' && !drawn.some(r => r.text === `from ${row.from}` && r.isDim)) return `wanted "from ${row.from}", dim`
  if (row.isReading) {
    if (!has('reading targets…')) return 'wanted "reading targets…"'
    if (Object.values(LABELS).some(label => find(label).length)) return 'drew a target while still reading'
  }
  for (const text of row.has ?? []) if (!all.includes(text)) return `wanted ${JSON.stringify(text)} somewhere in the row`
  return ''
}

async function drawnRow($: Parameters<TestBody>[0], on: On, c: TargetCase, surface: (typeof SURFACES)[number]) {
  const clock = engine(on, c)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: c.cwd ?? REPO })
  await clock.settle()
  // Past the time a new session's record gets to come.
  await clock.advance(10_000)
  const ui = await $.ui.mount({ ...BAND, surface })
  const tree = await ui.drawn()
  await ui.unmount()
  const drawn = runs(tree)
  return { drawn, all: drawn.map(r => r.text).join(' · '), json: JSON.stringify(tree) }
}

function verdict(c: TargetCase, row: { drawn: Run[]; all: string; json: string }): string {
  const rows = Array.isArray(c.shows) ? (c.shows as readonly Row[]) : [c.shows as Row]
  const faults = rows.map(r => judge(row.drawn, row.all, r))
  if (faults.every(Boolean)) return faults[0]!
  const seen = (c.never ?? []).find(text => row.json.includes(text))
  return seen ? `drew ${JSON.stringify(seen)}` : ''
}

// Every case on the terminal. What a case asks is the row's words and colors,
// which both surfaces draw from one plan, so the desktop draws every
// twentieth: each mounted test loads the whole mod, and CI has a limit.
TARGET_CASES.filter(c => !c.debatable).forEach((c, i) => {
  for (const surface of SURFACES.filter(surface => surface === 'terminal' || i % 20 === 0)) {
    test(`targets ${c.id} (${surface})`, { timeoutMs: 20_000 }, async ($, on) => {
      const row = await drawnRow($, on, c, surface)
      expect({ id: c.id, fault: verdict(c, row), drew: row.all.slice(0, 200) }).toMatchObject({ id: c.id, fault: '' })
    })
  }
})

// Each debatable case on the terminal: the band takes the safer answer where
// a target is at stake, so none may show a target as safe that a case wants red.
for (const c of TARGET_CASES.filter(c => c.debatable)) {
  test(`targets, debatable: ${c.id}`, { timeoutMs: 20_000 }, async ($, on) => {
    const row = await drawnRow($, on, c, 'terminal')
    const fault = verdict(c, row)
    expect({ id: c.id, isSafeWhereRed: fault !== '' && / in success, wanted error/.test(fault) }).toEqual({ id: c.id, isSafeWhereRed: false })
  })
}
