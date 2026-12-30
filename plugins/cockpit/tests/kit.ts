// What the areas' tests share: the surfaces to draw on, the band's and a tab's
// props, a command's answer, and the session record with gcloud's reading of it.
import type { EngineInterface } from 'claude-code'
import type { TestBody } from 'claude-code/testing'

import type { Tab } from '../types'

type On = Parameters<TestBody>[1]

/** The surfaces every drawing is tested on. */
export const SURFACES = ['terminal', 'desktop'] as const

/** A finished command as `$.process.run` resolves it, for a `process.run` hook to return. */
export const ran = (stdout: string, exitCode = 0, stderr = '') => ({
  value: { exitCode, stdout, stderr, isStdoutTruncated: false, isStderrTruncated: false },
})

/**
 * A stand-in for `$`, holding only the nouns a helper calls. A test's own `$`
 * raises events and mounts drawings; it has no `$.process` or `$.fs` to pass on.
 */
export const standIn = (nouns: object) => nouns as EngineInterface

/** What `$.ui.mount` needs to draw the band: `$.ui.mount({ ...BAND, surface })`. */
export const BAND = {
  plugin: 'cockpit',
  component: 'AbovePrompt',
  requestId: 'above-prompt',
  viewport: { columns: 140, rows: 30 },
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 8,
    bodyColumns: 135,
    scroll: { offset: 0, bodyRows: 6 },
    view: {},
  },
} as const

/** What `$.ui.mount` needs to draw a tab: `$.ui.mount({ ...tab('cockpit-files'), surface })`. */
export const tab = (id: string, { columns = 60, rows = 30, isFocused = false } = {}) =>
  ({
    plugin: 'cockpit',
    component: 'Pane',
    requestId: id,
    viewport: { columns: 160, rows: 45 },
    props: { title: id, isFocused, bodyColumns: columns, placement: 'dock', scroll: { offset: 0, bodyRows: rows }, view: {} },
  }) as const

/** The sidebar as `$.ui.panes()` lists it: the one pane that holds every tab. */
export const sidebar = (isShown = true) => ({ id: 'cockpit', title: 'Cockpit', isShown, isFocused: false, isPlaced: true })

/** The sidebar turned to a tab, for a test of one area, so that its tab is shown while the sidebar is. */
export function turnedTo(on: On, at: Tab) {
  on('state.get', { plugin: 'cockpit', key: 'sidebarTab' }, () => ({ value: { value: at, version: 1 } }) as never)
}

/** Whether the terminal draws pictures, settled before a test starts: else the pixel that asks stands above the prompt. */
export function picturesKnown(on: On, isDrawn = false) {
  on('state.get', { plugin: 'cockpit', key: 'picturesDrawn' }, () => ({ value: { value: { isDrawn }, version: 1 } }) as never)
}

/**
 * `$.state` as the engine keeps it: for one conversation. What this returns
 * starts it over, as a /clear, a resume, a branch or a fork does: nothing
 * written before reads as written.
 */
export function forgetful(on: On): () => void {
  let since: Set<string> | undefined
  const nameOf = (e: { key: string; id?: string }) => `${e.key} ${e.id ?? ''}`
  on('state.get', { plugin: 'cockpit' }, ($, e, next) => (since && !since.has(nameOf(e as never)) ? ({ value: { value: undefined, version: 0 } } as never) : next(e)))
  on('state.set', { plugin: 'cockpit' }, ($, e, next) => {
    if (!since || since.has(nameOf(e as never))) return next(e)
    since.add(nameOf(e as never))
    // The first write after it meets no version: the one beneath is the old conversation's.
    const { ifVersion, ...rest } = e as { ifVersion?: number }
    return next(rest as never)
  })
  return () => void (since = new Set())
}

// ── the session record (hooks/model.ts names the contract) ──

export const RECORD_PATH = '/home/me/.local/state/folder-env/sessions/s1'

/** The record file's text: the variables a session's commands started with, the database's host, the folder. */
export const recordText = (vars: Readonly<Record<string, string>>, dbHost = '', dir = '/work/repo') =>
  [...Object.entries(vars).map(([name, value]) => `${name}=${value}`), `DB_HOST=${dbHost}`, `DIR=${dir}`].join('\n') + '\n'

/** Whether an argv is `gcloud …` run under the record: `env -u NAME… NAME=value… gcloud …`. */
export const isRecordedGcloud = (argv: readonly string[], ...args: string[]) =>
  argv[0] === 'env' && argv.join(' ').endsWith(['gcloud', ...args].join(' '))

/** The variables such an argv sets, once it has dropped the ones it inherited. */
export function assignments(argv: readonly string[]): Record<string, string> {
  const set: Record<string, string> = {}
  for (let i = 1; i < argv.length; i++) {
    if (argv[i] === '-u') i += 1
    else {
      const at = argv[i]!.indexOf('=')
      if (at < 0) break
      set[argv[i]!.slice(0, at)] = argv[i]!.slice(at + 1)
    }
  }
  return set
}

/** `gcloud config list --format=json` for that argv: the project and account its assignments give. */
export function gcloudConfig(argv: readonly string[]) {
  const set = assignments(argv)
  return ran(JSON.stringify({ core: { project: set.CLOUDSDK_CORE_PROJECT, account: set.CLOUDSDK_CORE_ACCOUNT } }))
}
