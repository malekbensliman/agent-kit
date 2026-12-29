// The Stack tab's pure logic: no `$`, so every rule here is unit-tested.
//
// What the engine says is live comes first: its plugin and server lists, the
// context breakdown (skills, agents, memory, MCP tools), its commands, and
// the settings as each source loads them. Files on disk come second, and only
// to show what the engine passed over (a second agent of the same name at
// another scope) and where a thing is defined. Where a state can't be told,
// the row says so.
//
// Secrets: environment values and header values are never kept, only their
// names. Command lines, rules and settings' strings show only what is known to
// be harmless (`./command`); descriptions and paths pass `coverTokens`.

import type { StackFilter, StackItem, StackKind, StackNote, StackPlugin, StackSnapshot, StackState } from '../../types'
import { mask, plain, tokens } from '../model'
import { coverTokens } from '../shared/secrets'
import { commandText, hostOf, isSecretName, plainWords, ruleText } from './command'

// ── what the loader reads ────────────────────────────────────────────────────

/** A part of the read: its value, or why it couldn't be had. */
export type Part<T> = { isOk: true; value: T } | { isOk: false; why: string }

/** A definition found on disk: an agent, a skill, a command or an output style file. */
export type DiskDef = { scope: 'user' | 'project'; name: string; description: string; path: string }

/** A server as `.mcp.json` defines it, before masking; names past the first 30 are counted. */
export type ServerDef = { name: string; command?: string; args: string[]; url?: string; envNames: string[]; envCount: number; headerNames: string[]; headerCount: number }

export const SOURCES = ['user', 'project', 'local', 'flag', 'policy'] as const
export type Source = (typeof SOURCES)[number]

export type StackRaw = {
  root: string
  home: string
  /** The engine's lists; undefined where the host serves none. */
  plugins?: readonly { name: string; scope: string; state: string }[]
  /** The permission mode and the rules in force, each with where it came from. */
  mode?: string
  rules?: { rules: readonly { behavior: string; rule: string; source: string }[]; directories: readonly { path: string; source: string }[] }
  servers?: readonly { name: string; scope: string; state: string }[]
  breakdown: Part<{
    skills?: { totalSkills: number; includedSkills: number; tokens: number; skillFrontmatter: readonly { name: string; source: string; pluginName?: string; tokens: number }[] }
    agents: readonly { agentType: string; source: string; tokens: number }[]
    memoryFiles: readonly { path: string; type: string; tokens: number }[]
    mcpTools: readonly { name: string; serverName: string; tokens: number; isLoaded: boolean }[]
    slashCommands?: { totalCommands: number; includedCommands: number; tokens: number }
  }>
  commands: Part<readonly { name: string; description: string; source: string; plugin?: string }[]>
  /** Each source's settings as loaded, lowest precedence first. */
  layers: readonly { source: Source; settings: Part<Readonly<Record<string, unknown>>> }[]
  merged: Part<Readonly<Record<string, unknown>>>
  /** The `/config` menu's output style row, where it has one. */
  styleRow?: { value: unknown; isLocked: boolean }
  files: { agents: readonly DiskDef[]; skills: readonly DiskDef[]; commands: readonly DiskDef[]; styles: readonly DiskDef[] }
  /** Entries of those folders past what is read of each, by kind. */
  unread?: { agents: number; skills: number; commands: number; styles: number }
  /** The project's `.mcp.json`: absent when there is none. */
  mcpJson?: Part<readonly ServerDef[]>
}

// ── words ────────────────────────────────────────────────────────────────────

export const KINDS: readonly { kind: StackKind; title: string }[] = [
  { kind: 'plugins', title: 'Plugins' },
  { kind: 'servers', title: 'MCP servers' },
  { kind: 'skills', title: 'Skills' },
  { kind: 'agents', title: 'Agents' },
  { kind: 'commands', title: 'Commands' },
  { kind: 'hooks', title: 'Hooks' },
  { kind: 'memory', title: 'Memory' },
  { kind: 'styles', title: 'Output style' },
  { kind: 'settings', title: 'Settings' },
]

// The engine's words for where a thing comes from, as the tab says them.
const SCOPES: Record<string, string> = {
  policy: 'managed',
  policySettings: 'managed',
  managed: 'managed',
  Managed: 'managed',
  flag: 'flag',
  flagSettings: 'flag',
  cli: 'flag',
  local: 'local',
  localSettings: 'local',
  Local: 'local',
  project: 'project',
  projectSettings: 'project',
  Project: 'project',
  user: 'user',
  userSettings: 'user',
  User: 'user',
  plugin: 'plugin',
  builtin: 'built in',
  'built-in': 'built in',
  session: 'session',
  synced: 'synced',
  syncedSkills: 'synced',
  mcp: 'mcp',
  AutoMem: 'auto memory',
}

export const scopeOf = (word: string) => SCOPES[word] ?? (plain(word, 20) || 'unknown')

// Highest precedence first: the order rows of one state are listed in.
const SCOPE_ORDER = ['managed', 'flag', 'local', 'project', 'user or project', 'user', 'auto memory', 'plugin', 'session', 'synced', 'mcp', 'built in']

const scopeRank = (scope: string) => {
  const at = SCOPE_ORDER.indexOf(scope)
  return at < 0 ? SCOPE_ORDER.length : at
}

// Rows that need attention first.
const STATE_ORDER: readonly StackState[] = ['failed', 'auth', 'unknown', 'shadowed', 'pending', 'active', 'off']

/** A state that asks for a look: it failed, waits on a sign-in, can't be told, or was passed over. */
export const isProblem = (state: StackState) => state === 'failed' || state === 'auth' || state === 'unknown' || state === 'shadowed'

/** Where a file is, as the person reads it: under the project, under home, or whole. */
export function shortPath(path: string, home: string, root: string): string {
  const p = path.replace(/\/+$/, '')
  if (root && p.startsWith(`${root}/`)) return plain(p.slice(root.length + 1), 160)
  if (home && p.startsWith(`${home}/`)) return plain(`~/${p.slice(home.length + 1)}`, 160)
  return plain(p, 160)
}

// A URL's password, whatever it looks like: `scheme://user:…@host`. A password
// may hold an `@` itself, so it runs to the last one before the path. Each run
// is bounded, so a long text is read once.
const URL_PASSWORD = /(\b[a-z][a-z0-9+.-]{0,30}:\/\/[^\s/:@]{0,200}):[^\s/]{1,400}@/gi
// A color code, or a character nobody sees. A text that holds them can be read
// with each as a gap and with each gone (a key in two colors, a zero-width
// space inside one): each reading is covered by itself, so what either finds
// is hidden.
// eslint-disable-next-line no-control-regex
const UNSEEN = /\u001b\[[0-9;?]*[ -/]*[@-~]|[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g
// Stands for each while they are gaps: white space to every rule, and told from the text's own.
const GAP = '\u2029'
// The cockpit's order everywhere: a command's secrets by where they stand (`API_KEY=…`, `--password …`), then
// credentials by their shape. The address goes first, so that no half of a password is left for them to pass.
const coverOnce = (text: string) => coverTokens(mask(text.replace(URL_PASSWORD, '$1:…@')))

// How much of a text is read at all: what is drawn of it is never longer, and
// covering a whole page would take a hook's seconds.
const READ_CHARS = 8000

// The start of a long text, ended where a word ends: a key cut in two has no
// shape any more, and its first half would show.
function readPart(text: string): string {
  if (text.length <= READ_CHARS) return text
  let end = READ_CHARS
  while (end > 0 && !/\s/.test(text[end - 1] ?? '') && !/\s/.test(text[end] ?? '')) end -= 1
  return text.slice(0, end)
}

/** Text from a file, a provider or a setting, safe to draw: credentials covered, controls gone. */
export function safe(text: unknown, max = 120): string {
  if (typeof text !== 'string') return ''
  const asGaps = coverOnce(readPart(text).replace(UNSEEN, GAP))
  return plain(asGaps.includes(GAP) ? coverOnce(asGaps.split(GAP).join('')) : asGaps, max)
}

/** What the pane says when its drawing fails: why, covered and cleaned, on one line of 160 at most. */
export const drawFailure = (error: unknown) => plain(`The Stack tab could not draw: ${safe(error instanceof Error ? error.message : String(error), 160) || 'no reason given'}`, 160)

// Command lines, rules and free text are read in `./command`: only what is
// known to be harmless is shown.
export { commandText, hostOf, isSecretName, plainWords, ruleText } from './command'

// ── frontmatter ──────────────────────────────────────────────────────────────

/**
 * `name:` and `description:` from a markdown file's leading `---` block,
 * unquoted. When only the head of the file was read (`isCut`) and the block
 * doesn't close in it, its last line may be a piece: it is left out.
 */
export function frontmatter(text: string, isCut = false): { name?: string; description?: string } {
  const all = text.replace(/^\uFEFF/, '').split(/\r?\n/)
  if (all[0]?.trim() !== '---') return {}
  const isClosed = all.slice(1).some(line => line.trim() === '---')
  const lines = isCut && !isClosed ? all.slice(0, -1) : all
  const out: { name?: string; description?: string } = {}
  for (const line of lines.slice(1, 80)) {
    if (line.trim() === '---') break
    const m = /^(name|description)\s*:\s*(.*)$/.exec(line)
    if (!m) continue
    const raw = (m[2] ?? '').trim()
    const value = raw.replace(/^(['"])(.*)\1$/, '$2')
    if (m[1] === 'name') out.name = value
    else out.description = value
  }
  return out
}

/** A JSON `.mcp.json` as the server definitions it holds: names of env and headers, never their values. */
export function parseMcpJson(value: unknown): ServerDef[] {
  const servers = (value as { mcpServers?: unknown } | null)?.mcpServers
  if (!servers || typeof servers !== 'object') return []
  // Every server is kept, so that a section's cut can say how many it left out;
  // arguments past what a command line shows are kept for it to say so too.
  return Object.entries(servers as Record<string, unknown>).map(([name, def]) => {
    const d = (def ?? {}) as Record<string, unknown>
    const str = (v: unknown) => (typeof v === 'string' ? v : undefined)
    const keys = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.keys(v as object) : [])
    const env = keys(d.env)
    const headers = keys(d.headers)
    return {
      name,
      command: str(d.command),
      args: Array.isArray(d.args) ? d.args.slice(0, 200).map(a => String(a)) : [],
      url: str(d.url),
      envNames: env.slice(0, 30),
      envCount: env.length,
      headerNames: headers.slice(0, 30),
      headerCount: headers.length,
    }
  })
}

// ── settings values ──────────────────────────────────────────────────────────

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

// Settings whose string is a choice from a list, a name or a path, never a key:
// shown, word by word. Any other string is said to be set.
const PLAIN_KEYS = new Set([
  'model', 'theme', 'language', 'defaultMode', 'forceLoginMethod', 'autoUpdatesChannel', 'preferredNotifChannel',
  'editorMode', 'defaultShell', 'plansDirectory', 'outputStyle', 'teammateMode', 'spinnerVerbs', 'effortLevel',
])

// Settings whose string is a command line, read as one.
const COMMAND_KEYS = new Set(['awsAuthRefresh', 'otelHeadersHelper', 'gcpAuthRefresh'])

/** A setting's value as one safe line: secrets said to be set, env by name, lists and objects counted. */
export function valueText(key: string, value: unknown): string {
  if (isSecretName(key)) return value === undefined || value === null || value === '' ? 'not set' : 'set (hidden)'
  if (key === 'env' && value && typeof value === 'object') {
    const names = Object.keys(value as object)
    return names.length ? `${count(names.length, 'variable')}: ${plain(names.join(', '), 80)}` : 'no variables'
  }
  if (key === 'permissions' && value && typeof value === 'object') {
    const p = value as Record<string, unknown>
    const parts = (['allow', 'ask', 'deny'] as const).filter(k => Array.isArray(p[k]) && (p[k] as unknown[]).length).map(k => `${k} ${(p[k] as unknown[]).length}`)
    if (typeof p.defaultMode === 'string') parts.push(`mode ${plain(p.defaultMode, 20)}`)
    if (Array.isArray(p.additionalDirectories) && p.additionalDirectories.length) parts.push(count(p.additionalDirectories.length, 'more folder'))
    return parts.join(' · ') || 'no rules'
  }
  if (key === 'enabledPlugins' && value && typeof value === 'object') {
    const v = Object.values(value as object)
    return `${v.filter(x => x === true).length} on · ${v.filter(x => x === false).length} off`
  }
  if (key === 'statusLine' && value && typeof value === 'object') {
    const c = (value as { command?: unknown }).command
    return typeof c === 'string' ? commandText(c, [], 80) : 'set'
  }
  if (typeof value === 'string') {
    if (!value) return '""'
    if (COMMAND_KEYS.has(key)) return commandText(value, [], 80)
    return PLAIN_KEYS.has(key) ? plainWords(value, 80) : 'set (not shown)'
  }
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (value === null || value === undefined) return 'none'
  if (Array.isArray(value)) return count(value.length, 'item')
  if (typeof value === 'object') return count(Object.keys(value).length, 'key')
  return 'set'
}

function same(a: unknown, b: unknown): boolean {
  if (a === b) return true
  try {
    return JSON.stringify(a) === JSON.stringify(b)
  } catch {
    return false
  }
}

/** Which source a merged value counts from, and the sources it overrides or joins. */
export function winnerOf(key: string, merged: unknown, layers: readonly { source: Source; settings: Readonly<Record<string, unknown>> }[]): { scope: string; others: Source[]; isJoined: boolean } {
  const having = layers.filter(l => Object.prototype.hasOwnProperty.call(l.settings, key))
  if (!having.length) return { scope: 'plugin', others: [], isJoined: false }
  const top = [...having].reverse().find(l => same(l.settings[key], merged))
  if (top) return { scope: scopeOf(top.source), others: having.filter(l => l !== top).map(l => l.source), isJoined: false }
  // A value no source holds: joined from several (an object), or from
  // somewhere the cockpit doesn't read (a hook, another mod), which it can't say.
  const isJoinable = typeof merged === 'object' && merged !== null
  // Joined from several files, the scope says so, as the rules' does.
  return { scope: isJoinable ? 'several' : 'unknown', others: having.map(l => l.source), isJoined: isJoinable }
}

/** The highest source that sets `key[id]` to `value`, by its scope; undefined when none does. */
export function setterOf(key: string, id: string, value: unknown, layers: readonly { source: Source; settings: Readonly<Record<string, unknown>> }[]): string | undefined {
  const top = [...layers].reverse().find(l => {
    const map = l.settings[key]
    return map !== null && typeof map === 'object' && Object.prototype.hasOwnProperty.call(map, id) && (map as Record<string, unknown>)[id] === value
  })
  return top ? scopeOf(top.source) : undefined
}

// ── building the snapshot ────────────────────────────────────────────────────

type Draft = Omit<StackItem, 'id' | 'more'> & { more?: string[] }

const MAX_PER_KIND = 300

/** The first MAX_PER_KIND of a list, and a note on its section when more were left out. */
function capped<T>(list: readonly T[], kind: StackKind, notes: StackNote[], noun: string): T[] {
  const left = list.length - MAX_PER_KIND
  if (left > 0) notes.push({ kind, text: `${left.toLocaleString('en-US')} more ${noun} not listed: the tab keeps the first ${MAX_PER_KIND}.`, isProblem: false })
  return list.slice(0, MAX_PER_KIND)
}

// Lines a pressed row shows; past them, how many more.
const MORE_LINES = 14

function item(d: Draft): StackItem {
  const more = (d.more ?? []).map(line => plain(line, 240)).filter(Boolean)
  return {
    ...d,
    id: `${d.kind}:${d.scope}:${d.name}`,
    name: plain(d.name, 120) || '(unnamed)',
    detail: plain(d.detail, 160),
    stateText: d.stateText ? plain(d.stateText, 60) : undefined,
    more: more.length > MORE_LINES ? [...more.slice(0, MORE_LINES - 1), `and ${more.length - MORE_LINES + 1} more lines`] : more,
  }
}

/** Items in the order a section lists them: the engine's own rows pinned first, then those that need a look, then by scope and name. */
export function ordered(items: readonly StackItem[]): StackItem[] {
  return [...items].sort(
    (a, b) =>
      (a.pin ?? 99) - (b.pin ?? 99) ||
      STATE_ORDER.indexOf(a.state) - STATE_ORDER.indexOf(b.state) || scopeRank(a.scope) - scopeRank(b.scope) || a.name.localeCompare(b.name, 'en', { numeric: true, sensitivity: 'base' }),
  )
}

// The first dozen names, and how many more of `all` there are.
const list = (label: string, names: readonly string[], all = names.length) =>
  names.length ? `${label}: ${names.slice(0, 12).join(', ')}${all > Math.min(12, names.length) ? `, and ${all - Math.min(12, names.length)} more` : ''}` : ''

// How many of a part a plugin brought: what it said, though its list keeps fewer.
const howMany = (reg: StackPlugin, part: keyof NonNullable<StackPlugin['counts']>) => Math.max(reg.counts?.[part] ?? 0, reg[part].length)

function partsOf(reg: StackPlugin): string {
  const n = (part: keyof NonNullable<StackPlugin['counts']>) => howMany(reg, part)
  const parts = [
    n('skills') && count(n('skills'), 'skill'),
    n('commands') && count(n('commands'), 'command'),
    n('agents') && count(n('agents'), 'agent'),
    n('servers') && count(n('servers'), 'server'),
    n('hooks') && count(n('hooks'), 'hook'),
    n('modules') && (n('modules') === 1 ? 'hooks module' : count(n('modules'), 'hooks module')),
    n('styles') && count(n('styles'), 'output style'),
  ].filter(Boolean)
  return parts.join(' · ') || 'settings only'
}

// This plugin's own name.
const OWN = 'cockpit'

function pluginItems(raw: StackRaw, regs: readonly StackPlugin[], notes: StackNote[]): StackItem[] {
  const out: StackItem[] = []
  if (!raw.plugins) {
    notes.push({ kind: 'plugins', text: 'The engine serves no plugin list here: it may be kept on another machine.', isProblem: true })
  }
  const loaded = new Set((raw.plugins ?? []).map(p => p.name))
  for (const p of raw.plugins ?? []) {
    const reg = regs.find(r => r.name === p.name)
    const state: StackState = p.state === 'enabled' ? 'active' : p.state === 'failed' ? 'failed' : p.state === 'disabled' ? 'off' : 'unknown'
    out.push(
      item({
        kind: 'plugins',
        name: p.name,
        state,
        stateText: state === 'failed' ? 'failed to load' : state === 'off' ? 'off' : state === 'unknown' ? plain(p.state, 20) : undefined,
        scope: scopeOf(p.scope),
        detail: reg ? partsOf(reg) : p.name === OWN ? "what you're looking at" : "what it brings wasn't heard",
        more: reg
          ? [
              `Defined in: ${shortPath(reg.root, raw.home, raw.root)}`,
              reg.version ? `Version ${reg.version}` : '',
              `From: ${reg.provenance}`,
              list('Skills', reg.skills, howMany(reg, 'skills')),
              list('Commands', reg.commands, howMany(reg, 'commands')),
              list('Agents', reg.agents, howMany(reg, 'agents')),
              list('Hooks', reg.hooks.map(h => h.name), howMany(reg, 'hooks')),
              list('Hooks modules', reg.modules, howMany(reg, 'modules')),
              list('Servers', reg.servers.map(s => s.name), howMany(reg, 'servers')),
              list('Output styles', reg.styles, howMany(reg, 'styles')),
            ]
          : [p.name === OWN ? 'It hears what the other plugins bring as they load, and nothing about itself.' : "What it brings wasn't heard: the cockpit hears a plugin's parts only as it loads."],
      }),
    )
  }
  // Plugins the settings turn on that the engine never loaded.
  const merged = raw.merged.isOk ? raw.merged.value : {}
  const enabled = merged.enabledPlugins
  if (raw.plugins && enabled && typeof enabled === 'object') {
    for (const [id, isOn] of Object.entries(enabled as Record<string, unknown>).slice(0, 100)) {
      const name = id.split('@')[0] ?? id
      if (isOn !== true || loaded.has(name)) continue
      // The highest source that sets this one on, not the merged map as a whole.
      const from = setterOf('enabledPlugins', id, true, okLayers(raw)) ?? 'unknown'
      out.push(
        item({
          kind: 'plugins',
          name,
          state: 'unknown',
          stateText: 'not loaded',
          scope: from,
          detail: 'set on in settings, but the engine lists no such plugin',
          more: [`Settings name it: ${plain(id, 120)}`, 'Its files may be missing, or a plugin.register hook refused it.'],
        }),
      )
    }
  }
  return out
}

const okLayers = (raw: StackRaw) =>
  raw.layers.flatMap(l => (l.settings.isOk ? [{ source: l.source, settings: l.settings.value }] : []))

function serverItems(raw: StackRaw, regs: readonly StackPlugin[], hasMcpCommand: boolean, notes: StackNote[]): StackItem[] {
  const out: StackItem[] = []
  if (!raw.servers) notes.push({ kind: 'servers', text: 'The engine serves no server list here: it may be kept on another machine.', isProblem: true })
  const tools = raw.breakdown.isOk ? raw.breakdown.value.mcpTools : []
  const defs = raw.mcpJson?.isOk ? capped(raw.mcpJson.value, 'servers', notes, 'servers of .mcp.json') : []
  if (raw.mcpJson && !raw.mcpJson.isOk) notes.push({ kind: 'servers', text: `.mcp.json couldn't be read: ${raw.mcpJson.why}`, isProblem: true })
  const listed = new Set((raw.servers ?? []).map(s => s.name))
  for (const s of raw.servers ?? []) {
    const mine = tools.filter(t => t.serverName === s.name)
    const cost = mine.reduce((sum, t) => sum + t.tokens, 0)
    const deferred = mine.filter(t => !t.isLoaded).length
    const state: StackState =
      s.state === 'connected' ? 'active'
      : s.state === 'failed' ? 'failed'
      : s.state === 'needs-auth' ? 'auth'
      : s.state === 'pending' ? 'pending'
      : s.state === 'disabled' ? 'off'
      : 'unknown'
    const scope = scopeOf(s.scope)
    const def = scope === 'project' ? defs.find(d => d.name === s.name) : undefined
    const reg = scope === 'plugin' ? regs.find(r => r.servers.some(x => x.name === s.name || s.name.endsWith(x.name))) : undefined
    const via = reg?.servers.find(x => x.name === s.name || s.name.endsWith(x.name))
    out.push(
      item({
        kind: 'servers',
        name: s.name,
        state,
        stateText: { failed: 'failed to connect', auth: 'needs sign-in', pending: 'connecting', off: 'off', unknown: plain(s.state, 20), active: '', shadowed: '' }[state] || undefined,
        scope,
        plugin: reg?.name,
        detail: mine.length ? `${count(mine.length, 'tool')}${deferred ? `, ${deferred} loaded on demand` : ''}` : state === 'active' ? 'no tools counted' : '',
        tokens: cost || undefined,
        more: [
          ...(def ? serverLines(def) : scope === 'plugin' ? [reg ? `From plugin ${reg.name}${via?.target ? `: ${via.target}` : ''}` : 'From a plugin the cockpit didn\'t hear load'] : scope === 'user' ? ["Defined at user scope; the cockpit doesn't read that file."] : []),
          state === 'auth' ? (hasMcpCommand ? 'Sign in from /mcp.' : 'It waits on a sign-in.') : '',
          deferred ? `${deferred} of its tools load only when Claude searches for them.` : '',
        ],
      }),
    )
  }
  // Defined in the project but listed at another scope: that one counts.
  for (const def of defs) {
    const winner = raw.servers?.find(s => s.name === def.name)
    if (!winner || scopeOf(winner.scope) === 'project') continue
    const by = scopeOf(winner.scope)
    out.push(
      item({
        kind: 'servers',
        name: def.name,
        state: 'shadowed',
        stateText: `shadowed by ${by}`,
        scope: 'project',
        detail: `the ${by} one counts`,
        more: [...serverLines(def), `Shadowed by: the ${by} ${plain(def.name, 80)}`],
      }),
    )
  }
  // Defined in the project but not listed: not approved, or not loaded.
  for (const def of defs) {
    if (listed.has(def.name) || !raw.servers) continue
    out.push(
      item({
        kind: 'servers',
        name: def.name,
        state: 'unknown',
        stateText: 'not loaded',
        scope: 'project',
        detail: 'in .mcp.json, but the engine lists no such server',
        more: serverLines(def),
      }),
    )
  }
  return out
}

function serverLines(def: ServerDef): string[] {
  const names = (label: string, list: readonly string[], all: number) =>
    list.length ? `${label}: ${plain(list.join(', '), 160)}${all > list.length ? `, and ${all - list.length} more` : ''} (values hidden)` : ''
  return [
    'Defined in: .mcp.json',
    def.command ? `Runs: ${commandText(def.command, def.args, 200)}` : def.url ? `Dials: ${hostOf(def.url) || "an address that can't be read"}` : '',
    names('Environment', def.envNames, def.envCount),
    names('Headers', def.headerNames, def.headerCount),
  ]
}

/** Engine entries with what disk says beside them: shadowed copies, and files the engine left out. */
function withDisk(
  kind: StackKind,
  live: { name: string; scope: string; plugin?: string; detail: string; tokens?: number; more: string[] }[],
  disk: readonly DiskDef[],
  raw: StackRaw,
  missing: { stateText: string; detail: string; more: string },
): StackItem[] {
  const out: StackItem[] = []
  const short = (p: string) => shortPath(p, raw.home, raw.root)
  for (const l of live) {
    const mine = disk.find(d => d.name === l.name && d.scope === l.scope)
    const others = disk.filter(d => d.name === l.name && d.scope !== l.scope)
    out.push(
      item({
        kind,
        name: l.name,
        state: 'active',
        scope: l.scope,
        plugin: l.plugin,
        detail: l.detail || (mine ? safe(mine.description) : ''),
        tokens: l.tokens,
        more: [
          mine ? `Defined in: ${short(mine.path)}` : '',
          ...l.more,
          ...others.map(o => `Shadows: ${o.scope} (${short(o.path)})`),
          mine?.description ? `Description: ${safe(mine.description, 220)}` : '',
        ],
      }),
    )
  }
  for (const d of disk) {
    if (live.some(l => l.name === d.name && l.scope === d.scope)) continue
    const winner = live.find(l => l.name === d.name)
    out.push(
      item({
        kind,
        name: d.name,
        state: winner ? 'shadowed' : 'unknown',
        stateText: winner ? `shadowed by ${winner.scope}` : missing.stateText,
        scope: d.scope,
        detail: winner ? `the ${winner.scope} one counts` : missing.detail,
        more: [
          `Defined in: ${short(d.path)}`,
          winner ? `Shadowed by: the ${winner.scope} ${d.name}` : missing.more,
          d.description ? `Description: ${safe(d.description, 220)}` : '',
        ],
      }),
    )
  }
  return out
}

function skillItems(raw: StackRaw, regs: readonly StackPlugin[], notes: StackNote[]): StackItem[] {
  if (!raw.breakdown.isOk) {
    notes.push({ kind: 'skills', text: `The context breakdown couldn't be read: ${raw.breakdown.why}`, isProblem: true })
    return []
  }
  const s = raw.breakdown.value.skills
  const live = capped(s?.skillFrontmatter ?? [], 'skills', notes, 'skills').map(f => {
    const reg = f.pluginName ? regs.find(r => r.name === f.pluginName) : undefined
    return {
      name: f.name,
      scope: scopeOf(f.source),
      plugin: f.pluginName,
      detail: f.pluginName ? `from ${plain(f.pluginName, 40)}` : '',
      tokens: f.tokens,
      more: f.pluginName ? [`From plugin ${plain(f.pluginName, 60)}${reg ? ` (${shortPath(reg.root, raw.home, raw.root)})` : ''}`] : [],
    }
  })
  if (s && s.totalSkills > s.includedSkills) {
    const n = s.totalSkills - s.includedSkills
    notes.push({ kind: 'skills', text: `${count(n, 'skill')} left out of the listing Claude reads: its token budget ran out.`, isProblem: true })
  }
  return withDisk('skills', live, raw.files.skills, raw, {
    stateText: 'not listed',
    detail: 'on disk, not in the listing',
    more: "The engine's listing leaves it out: over its budget, or not loaded.",
  })
}

function agentItems(raw: StackRaw, notes: StackNote[]): StackItem[] {
  if (!raw.breakdown.isOk) {
    notes.push({ kind: 'agents', text: `The context breakdown couldn't be read: ${raw.breakdown.why}`, isProblem: true })
    return []
  }
  const live = capped(raw.breakdown.value.agents, 'agents', notes, 'agents').map(a => ({ name: a.agentType, scope: scopeOf(a.source), detail: '', tokens: a.tokens, more: [] }))
  return withDisk('agents', live, raw.files.agents, raw, {
    stateText: 'not listed',
    detail: "on disk, not among the engine's agents",
    more: "The engine doesn't list it: its file may not parse.",
  })
}

function commandItems(raw: StackRaw, notes: StackNote[]): StackItem[] {
  if (!raw.commands.isOk) {
    notes.push({ kind: 'commands', text: `The commands couldn't be listed: ${raw.commands.why}`, isProblem: true })
    return []
  }
  const disk = raw.files.commands
  const short = (p: string) => shortPath(p, raw.home, raw.root)
  const out: StackItem[] = []
  const counted: DiskDef[] = []
  for (const c of capped(raw.commands.value, 'commands', notes, 'commands')) {
    const description = safe(c.description, 160)
    let scope = scopeOf(c.source)
    const more: string[] = []
    if (c.source === 'plugin') more.push(c.plugin ? `From plugin ${plain(c.plugin, 60)}` : 'From a plugin')
    if (c.source === 'user') {
      // The engine says `user` for a command of the person's own, at either scope.
      const files = disk.filter(d => d.name === c.name)
      const live = files.length === 1 ? files[0] : files.find(f => safe(f.description, 160) === description)
      if (live) {
        scope = live.scope
        more.push(`Defined in: ${short(live.path)}`)
        for (const o of files.filter(f => f !== live)) more.push(`Shadows: ${o.scope} (${short(o.path)})`)
        counted.push(...files)
        for (const o of files.filter(f => f !== live)) {
          out.push(
            item({
              kind: 'commands',
              name: `/${c.name}`,
              state: 'shadowed',
              stateText: `shadowed by ${live.scope}`,
              scope: o.scope,
              detail: `the ${live.scope} one counts`,
              more: [`Defined in: ${short(o.path)}`, o.description ? `Description: ${safe(o.description, 220)}` : ''],
            }),
          )
        }
      } else if (files.length > 1) {
        scope = 'user or project'
        more.push(`Files of this name at ${files.map(f => f.scope).join(' and ')}; the engine doesn't say which it read.`)
        counted.push(...files)
      } else {
        const skill = raw.files.skills.find(s => s.name === c.name)
        if (skill) {
          scope = skill.scope
          more.push(`A skill: ${short(skill.path)}`)
        } else {
          // The engine's `user` covers both scopes, and no file says which.
          scope = 'user or project'
          more.push("Its file wasn't found: the engine's word covers both user and project.")
        }
      }
    }
    out.push(item({ kind: 'commands', name: `/${c.name}`, state: 'active', scope, plugin: c.source === 'plugin' ? c.plugin : undefined, detail: description, more: [...more, description ? `Description: ${description}` : ''] }))
  }
  const listed = new Set(raw.commands.value.map(c => c.name))
  for (const d of disk) {
    if (listed.has(d.name) || counted.includes(d)) continue
    out.push(
      item({
        kind: 'commands',
        name: `/${d.name}`,
        state: 'unknown',
        stateText: 'not listed',
        scope: d.scope,
        detail: "on disk, not among the engine's commands",
        more: [`Defined in: ${short(d.path)}`, d.description ? `Description: ${safe(d.description, 220)}` : ''],
      }),
    )
  }
  const sc = raw.breakdown.isOk ? raw.breakdown.value.slashCommands : undefined
  if (sc && sc.totalCommands > sc.includedCommands) {
    notes.push({ kind: 'commands', text: `${count(sc.totalCommands - sc.includedCommands, 'command')} left out of the listing Claude reads.`, isProblem: false })
  }
  return out
}

type HookEntry = { matcher?: unknown; hooks?: unknown }

function hookText(h: Record<string, unknown>): string {
  if (typeof h.command === 'string') return commandText(h.command, [], 120)
  if (typeof h.url === 'string') return `calls ${hostOf(h.url) || "an address that can't be read"}`
  if (h.type === 'prompt') return 'asks a model'
  if (h.type === 'agent') return 'runs an agent'
  return plain(String(h.type ?? 'hook'), 20)
}

function hookItems(raw: StackRaw, regs: readonly StackPlugin[], notes: StackNote[]): StackItem[] {
  const out: StackItem[] = []
  const merged = raw.merged.isOk ? raw.merged.value : {}
  const policy = raw.layers.find(l => l.source === 'policy')
  const isAllOff = merged.disableAllHooks === true
  const isManagedOnly = policy?.settings.isOk === true && policy.settings.value.allowManagedHooksOnly === true
  // Every hook is counted; past MAX_PER_KIND, the rest only counted, and said.
  let left = 0
  for (const layer of raw.layers) {
    if (!layer.settings.isOk) continue
    const hooks = layer.settings.value.hooks
    if (!hooks || typeof hooks !== 'object') continue
    const scope = scopeOf(layer.source)
    for (const [event, groups] of Object.entries(hooks as Record<string, unknown>)) {
      for (const [gi, group] of (Array.isArray(groups) ? (groups as HookEntry[]) : []).entries()) {
        const list = Array.isArray(group?.hooks) ? (group.hooks as Record<string, unknown>[]) : []
        const room = Math.max(0, MAX_PER_KIND - out.length)
        left += Math.max(0, list.length - room)
        if (!room) continue
        const matcher = typeof group?.matcher === 'string' && group.matcher ? plainWords(group.matcher, 40) : ''
        for (const [hi, h] of list.slice(0, room).entries()) {
          const isOff = isAllOff || (isManagedOnly && scope !== 'managed')
          out.push({
            ...item({
              kind: 'hooks',
              name: `${plain(event, 40)}${matcher ? ` · ${matcher}` : ''}`,
              state: isOff ? 'off' : 'active',
              stateText: isAllOff ? 'off: disableAllHooks' : isOff ? 'off: managed hooks only' : undefined,
              scope,
              detail: hookText(h ?? {}),
              more: [
                `Defined in: ${scope} settings`,
                typeof h?.timeout === 'number' ? `Times out after ${h.timeout}s` : '',
              ],
            }),
            id: `hooks:${scope}:${event}:${gi}:${hi}`,
          })
        }
      }
    }
  }
  if (left) notes.push({ kind: 'hooks', text: `${left.toLocaleString('en-US')} more ${left === 1 ? 'hook' : 'hooks'} of the settings not listed: the tab keeps the first ${MAX_PER_KIND}.`, isProblem: false })
  const plugins = raw.plugins ?? []
  for (const reg of regs) {
    const p = plugins.find(x => x.name === reg.name)
    // A plugin that failed is on with an error: whether its hooks run can't be told.
    const state: StackState = !p || p.state === 'failed' ? 'unknown' : p.state === 'enabled' ? 'active' : 'off'
    const why = !p ? 'plugin not listed' : p.state === 'failed' ? 'plugin failed to load' : state === 'off' ? 'plugin off' : undefined
    for (const [i, h] of reg.hooks.entries()) {
      out.push({
        ...item({
          kind: 'hooks',
          name: h.name,
          state: state === 'active' && isAllOff ? 'off' : state,
          stateText: why ?? (isAllOff ? 'off: disableAllHooks' : undefined),
          scope: 'plugin',
          plugin: reg.name,
          detail: h.detail || `from ${reg.name}`,
          more: [`From plugin ${reg.name}`, `Defined in: ${shortPath(reg.root, raw.home, raw.root)}`],
        }),
        id: `hooks:plugin:${reg.name}:${i}`,
      })
    }
    for (const path of reg.modules) {
      out.push({
        ...item({
          kind: 'hooks',
          name: reg.name,
          state,
          stateText: why,
          scope: 'plugin',
          plugin: reg.name,
          detail: `hooks module ${plain(path, 80)}`,
          more: [`Defined in: ${shortPath(`${reg.root}/${path}`, raw.home, raw.root)}`, 'Function hooks: what they hook is the plugin\'s own to say (claude plugin validate lists it).'],
        }),
        // One row for each module: a plugin may have several.
        id: `hooks:plugin:${reg.name}:module:${path}`,
      })
    }
    const unkept = [howMany(reg, 'hooks') - reg.hooks.length, howMany(reg, 'modules') - reg.modules.length]
    const more = (n: number, one: string) => (n > 0 ? `${n} more ${n === 1 ? one : `${one}s`}` : '')
    const parts = [more(unkept[0]!, 'hook'), more(unkept[1]!, 'hooks module')].filter(Boolean)
    if (parts.length) notes.push({ kind: 'hooks', text: `${parts.join(' and ')} of ${reg.name} not listed: the tab keeps the first ${PLUGIN_HOOKS} hooks and ${PLUGIN_MODULES} modules of a plugin.`, isProblem: false })
  }
  const unheard = plugins.filter(p => !regs.some(r => r.name === p.name)).length
  if (unheard) notes.push({ kind: 'hooks', text: `Hooks of ${count(unheard, 'plugin')} aren't listed: the cockpit didn't hear them load.`, isProblem: false })
  return out
}

function memoryItems(raw: StackRaw, notes: StackNote[]): StackItem[] {
  if (!raw.breakdown.isOk) {
    notes.push({ kind: 'memory', text: `The context breakdown couldn't be read: ${raw.breakdown.why}`, isProblem: true })
    return []
  }
  return capped(raw.breakdown.value.memoryFiles, 'memory', notes, 'memory files').map(f =>
    item({
      kind: 'memory',
      name: shortPath(f.path, raw.home, raw.root),
      state: 'active',
      scope: scopeOf(f.type),
      // The scope already says a type the cockpit knows; another is given as the engine spelt it.
      detail: f.type in SCOPES ? '' : plain(f.type, 20),
      tokens: f.tokens,
      more: [`Path: ${plain(f.path, 220)}`],
    }),
  )
}

function styleItems(raw: StackRaw, regs: readonly StackPlugin[], notes: StackNote[]): StackItem[] {
  const layers = okLayers(raw)
  const set = layers.filter(l => typeof l.settings.outputStyle === 'string' && l.settings.outputStyle)
  const row = raw.styleRow && typeof raw.styleRow.value === 'string' ? raw.styleRow.value : undefined
  const merged = raw.merged.isOk && typeof raw.merged.value.outputStyle === 'string' ? raw.merged.value.outputStyle : undefined
  const value = row ?? merged
  const out: StackItem[] = []
  const short = (p: string) => shortPath(p, raw.home, raw.root)
  const findDef = (name: string) => raw.files.styles.find(d => d.name.toLowerCase() === name.toLowerCase())
  const winner = value ? [...set].reverse().find(l => l.settings.outputStyle === value) : undefined
  const scope = winner ? scopeOf(winner.source) : value ? (row !== undefined ? 'config' : 'plugin') : 'built in'
  const def = value ? findDef(value) : undefined
  out.push(
    item({
      kind: 'styles',
      name: value ? safe(value, 60) : 'default',
      state: 'active',
      scope,
      detail: value ? (def ? safe(def.description) : 'chosen in place of the default') : 'no output style chosen: the default way of answering',
      more: [
        def ? `Defined in: ${short(def.path)}` : '',
        raw.styleRow?.isLocked ? 'Locked by a managed setting.' : '',
        ...set.filter(l => l !== winner).map(l => `Overrides: ${scopeOf(l.source)} (${safe(l.settings.outputStyle, 40)})`),
      ],
    }),
  )
  for (const l of set) {
    if (l === winner || l.settings.outputStyle === value) continue
    out.push(
      item({
        kind: 'styles',
        name: safe(l.settings.outputStyle, 60),
        state: 'shadowed',
        stateText: `shadowed by ${scope}`,
        scope: scopeOf(l.source),
        detail: `the ${scope} choice counts`,
        more: [`Set in: ${scopeOf(l.source)} settings`],
      }),
    )
  }
  const offered = [
    ...raw.files.styles.map(d => ({ name: d.name, scope: d.scope as string, plugin: undefined as string | undefined, detail: safe(d.description), path: d.path as string | undefined })),
    ...regs.flatMap(r => r.styles.map(s => ({ name: s, scope: 'plugin', plugin: r.name as string | undefined, detail: `from ${r.name}`, path: undefined as string | undefined }))),
  ]
  for (const o of capped(offered, 'styles', notes, 'output styles')) {
    if (value && (o.name.toLowerCase() === value.toLowerCase() || o.name.toLowerCase().endsWith(`:${value.toLowerCase()}`))) continue
    out.push(item({ kind: 'styles', name: o.name, state: 'off', stateText: 'not in use', scope: o.scope, plugin: o.plugin, detail: o.detail, more: o.path ? [`Defined in: ${short(o.path)}`] : [] }))
  }
  return out
}

// Shown in sections of their own.
const OWN_SECTION = new Set(['hooks', 'outputStyle'])

// The engine's own word on permissions: the mode, and each rule in force with
// where it came from. Where it serves them, the files' `permissions` give way.
function permissionItems(raw: StackRaw, notes: StackNote[]): StackItem[] {
  const out: StackItem[] = []
  if (raw.mode) {
    out.push(item({ kind: 'settings', name: 'permission mode', state: 'active', scope: 'session', detail: plain(raw.mode, 30), pin: 0, more: ['The mode the session runs in now, as the engine says.'] }))
  }
  if (!raw.rules) {
    notes.push({ kind: 'settings', text: "The engine serves no permission rules here; the settings files' own are shown.", isProblem: false })
    return out
  }
  const sourcesOf = (list: readonly { source: string }[]) => {
    const counts = new Map<string, number>()
    for (const r of list) counts.set(scopeOf(r.source), (counts.get(scopeOf(r.source)) ?? 0) + 1)
    return counts
  }
  const scopeText = (counts: Map<string, number>) => (counts.size === 1 ? [...counts.keys()][0] ?? 'several' : 'several')
  for (const [pin, behavior] of (['deny', 'ask', 'allow'] as const).entries()) {
    const mine = raw.rules.rules.filter(r => r.behavior === behavior)
    if (!mine.length) continue
    const counts = sourcesOf(mine)
    const names = mine.map(r => ruleText(r.rule, 80))
    out.push(
      item({
        kind: 'settings',
        name: `${behavior} rules`,
        state: 'active',
        scope: scopeText(counts),
        pin: pin + 1,
        detail: `${mine.length}: ${names.join(', ')}`,
        more: [
          `From: ${[...counts].map(([s, n]) => `${s} ${n}`).join(' · ')}`,
          ...mine.slice(0, 12).map((r, i) => `${names[i]} (${scopeOf(r.source)})`),
          mine.length > 12 ? `and ${mine.length - 12} more` : '',
        ],
      }),
    )
  }
  const dirs = raw.rules.directories
  if (dirs.length) {
    const counts = sourcesOf(dirs)
    const names = dirs.map(d => shortPath(d.path, raw.home, raw.root))
    out.push(
      item({
        kind: 'settings',
        name: 'added folders',
        state: 'active',
        scope: scopeText(counts),
        pin: 4,
        detail: `${dirs.length}: ${names.join(', ')}`,
        more: dirs.slice(0, 12).map((d, i) => `${names[i]} (${scopeOf(d.source)})`),
      }),
    )
  }
  return out
}

function settingItems(raw: StackRaw, notes: StackNote[]): StackItem[] {
  for (const l of raw.layers) if (!l.settings.isOk) notes.push({ kind: 'settings', text: `${scopeOf(l.source)} settings couldn't be read: ${l.settings.why}`, isProblem: true })
  const engine = permissionItems(raw, notes)
  if (!raw.merged.isOk) {
    notes.push({ kind: 'settings', text: `The merged settings couldn't be read: ${raw.merged.why}`, isProblem: true })
    return engine
  }
  const layers = okLayers(raw)
  const keys = Object.entries(raw.merged.value).filter(([key]) => !OWN_SECTION.has(key) && !(key === 'permissions' && raw.rules))
  const files = capped(keys, 'settings', notes, 'settings')
    .map(([key, value]) => {
      const w = winnerOf(key, value, layers)
      const others = w.others.map(source => {
        const layer = layers.find(l => l.source === source)
        return `${scopeOf(source)} (${valueText(key, layer?.settings[key])})`
      })
      return item({
        kind: 'settings',
        name: key,
        state: 'active',
        scope: w.scope,
        detail: valueText(key, value),
        more: [
          `Value: ${valueText(key, value)}`,
          w.scope === 'plugin' ? 'From: the plugins\' own settings, beneath user' : w.isJoined ? `Joined from: ${others.join(', ')}` : w.scope === 'unknown' ? 'From: no settings file holds this value' : `From: ${w.scope} settings`,
          w.scope === 'unknown' && others.length ? `Files hold: ${others.join(', ')}` : !w.isJoined && others.length ? `Overrides: ${others.join(', ')}` : '',
        ],
      })
    })
  return [...engine, ...files]
}

/** The most entries of a definitions folder that are read; the rest are counted. */
export const MAX_FILES = 120

// Where each kind's files are read, for a note on what was left unread.
const FOLDERS: Record<'agents' | 'skills' | 'commands' | 'styles', string> = { agents: 'agents', skills: 'skills', commands: 'commands', styles: 'output-styles' }

/** Everything the engine and the disk said, as the tab lists it. */
export function buildStack(raw: StackRaw, regs: readonly StackPlugin[], now: number): StackSnapshot {
  const notes: StackNote[] = []
  for (const kind of ['agents', 'skills', 'commands', 'styles'] as const) {
    const n = raw.unread?.[kind] ?? 0
    if (n) notes.push({ kind, text: `${n.toLocaleString('en-US')} more ${n === 1 ? 'entry' : 'entries'} of the ${FOLDERS[kind]} folders not read: the tab reads the first ${MAX_FILES} of a folder.`, isProblem: false })
  }
  const hasMcpCommand = raw.commands.isOk && raw.commands.value.some(c => c.name === 'mcp')
  const items = [
    ...pluginItems(raw, regs, notes),
    ...serverItems(raw, regs, hasMcpCommand, notes),
    ...skillItems(raw, regs, notes),
    ...agentItems(raw, notes),
    ...commandItems(raw, notes),
    ...hookItems(raw, regs, notes),
    ...memoryItems(raw, notes),
    ...styleItems(raw, regs, notes),
    ...settingItems(raw, notes),
  ]
  // One id, one row: the first word stands.
  const seen = new Set<string>()
  const unique = items.filter(i => (seen.has(i.id) ? false : (seen.add(i.id), true)))
  return { at: now, items: unique, notes: notes.map(n => ({ ...n, text: safe(n.text, 240) })) }
}

// ── what the tab draws ───────────────────────────────────────────────────────

export type Section = {
  kind: StackKind
  title: string
  items: StackItem[]
  /** Every item of the kind, before the filter. */
  all: StackItem[]
  total: number
  problems: number
  tokens: number
  notes: StackNote[]
}

export type Where = { text: string; isRepo: boolean }

const WHERE: Readonly<Record<string, Where>> = {
  project: { text: 'this repo', isRepo: true },
  // Set in the repository's folder, in a file that git leaves out.
  local: { text: 'this repo (you)', isRepo: true },
  user: { text: 'global', isRepo: false },
  'user or project': { text: 'repo or global', isRepo: false },
}

/**
 * Where each thing comes from, in a person's words: this repository or the whole
 * computer. What a plugin brings comes from where the plugin is set on.
 */
export function whereOf(snapshot: StackSnapshot): (i: StackItem) => Where {
  const plugins = new Map(snapshot.items.filter(i => i.kind === 'plugins').map(i => [i.name, WHERE[i.scope]]))
  return i => {
    if (i.scope !== 'plugin') return WHERE[i.scope] ?? { text: i.scope, isRepo: false }
    const from = i.plugin === undefined ? undefined : plugins.get(plain(i.plugin, 120))
    return from ? { text: from.isRepo ? 'repo plugin' : 'global plugin', isRepo: from.isRepo } : { text: 'plugin', isRepo: false }
  }
}

/** The snapshot as sections, each filtered and in order. */
export function sectionsOf(snapshot: StackSnapshot, filter: StackFilter): Section[] {
  return KINDS.map(({ kind, title }) => {
    const all = snapshot.items.filter(i => i.kind === kind)
    const shown = all.filter(i => filter === 'all' || (filter === 'active' ? i.state === 'active' : isProblem(i.state)))
    return {
      kind,
      title,
      items: ordered(shown),
      all,
      total: all.length,
      problems: all.filter(i => isProblem(i.state)).length,
      tokens: all.filter(i => i.state === 'active').reduce((s, i) => s + (i.tokens ?? 0), 0),
      notes: snapshot.notes.filter(n => n.kind === kind && (filter !== 'problems' || n.isProblem)),
    }
  })
}

/** How many rows need a look, notes that are problems included. */
export const problemCount = (snapshot: StackSnapshot) => snapshot.items.filter(i => isProblem(i.state)).length + snapshot.notes.filter(n => n.isProblem).length

/** A short count of a section's problems by kind of state: `1 failed · 2 shadowed`. */
export function problemWords(items: readonly StackItem[]): string {
  const fallback: Record<'failed' | 'auth' | 'unknown' | 'shadowed', [string, string]> = {
    failed: ['failed', 'failed'],
    auth: ['needs sign-in', 'need sign-in'],
    unknown: ['state unknown', 'state unknown'],
    shadowed: ['shadowed', 'shadowed'],
  }
  return (['failed', 'auth', 'unknown', 'shadowed'] as const)
    .map(s => ({ s, of: items.filter(i => i.state === s) }))
    .filter(x => x.of.length)
    .map(({ s, of }) => {
      // Where every row says the same of an unclear state ("not listed"), say that.
      const said = new Set(of.map(i => i.stateText ?? ''))
      const only = s === 'unknown' && said.size === 1 ? [...said][0] : ''
      const [one, many] = fallback[s]
      return `${of.length} ${only || (of.length === 1 ? one : many)}`
    })
    .join(' · ')
}

export const tokensText = (n: number | undefined) => (n ? tokens(n) : '')

// ── what a plugin brought ────────────────────────────────────────────────────

/** The part of `plugin.register`'s input the tab keeps. */
export type Registration = {
  name: string
  root: string
  provenance: string
  version?: string
  provides: {
    modules: readonly { path: string }[]
    hooks: readonly { event: string; matcher?: string; type: string; command?: string; args?: readonly string[]; url?: string; server?: string; tool?: string }[]
    mcpServers: readonly { name: string; type: string; target: string; args?: readonly string[] }[]
    skills: readonly string[]
    commands: readonly string[]
    agents: readonly string[]
    outputStyles: readonly string[]
  }
}

const names = (list: readonly string[]) => list.slice(0, 200).map(n => plain(n, 80)).filter(Boolean)

// What a plugin's registration keeps of its hooks; the rest are counted.
const PLUGIN_HOOKS = 100
const PLUGIN_MODULES = 20

/** A registration as the tab keeps it: names cleaned, commands and targets masked. */
export function pluginOf(r: Registration): StackPlugin {
  const p = r.provides
  return {
    name: plain(r.name, 80),
    root: plain(r.root, 300),
    provenance: plain(r.provenance, 120),
    version: r.version ? plain(r.version, 30) : undefined,
    skills: names(p.skills),
    commands: names(p.commands),
    agents: names(p.agents),
    styles: names(p.outputStyles),
    hooks: p.hooks.slice(0, PLUGIN_HOOKS).map(h => ({
      // A matcher is read as the settings' own are: only what is plain.
      name: `${plain(h.event, 40)}${h.matcher ? ` · ${plainWords(h.matcher, 40)}` : ''}`,
      detail:
        h.type === 'command' && h.command ? commandText(h.command, h.args ?? [], 120)
        : h.type === 'http' && h.url ? `calls ${hostOf(h.url) || "an address that can't be read"}`
        : h.type === 'mcp_tool' ? plain(`calls ${h.server ?? ''} ${h.tool ?? ''}`, 80)
        : h.type === 'prompt' ? 'asks a model'
        : h.type === 'agent' ? 'runs an agent'
        : '',
    })),
    modules: p.modules.slice(0, PLUGIN_MODULES).map(m => plain(m.path, 160)),
    servers: p.mcpServers.slice(0, 50).map(s => ({
      name: plain(s.name, 80),
      target: s.type === 'stdio' ? commandText(s.target, s.args ?? [], 160) : hostOf(s.target) || plain(s.type, 20),
    })),
    counts: {
      skills: p.skills.length,
      commands: p.commands.length,
      agents: p.agents.length,
      styles: p.outputStyles.length,
      hooks: p.hooks.length,
      modules: p.modules.length,
      servers: p.mcpServers.length,
    },
  }
}

/** The list of what plugins brought, with this one's latest word in place of an earlier one. */
export const withPlugin = (list: readonly StackPlugin[], p: StackPlugin): StackPlugin[] => [...list.filter(x => x.name !== p.name), p].slice(-80)

// ── width ────────────────────────────────────────────────────────────────────

// East Asian wide characters take two cells; so does an emoji drawn as one
// (`⚡`, `✅`, `🚀`, or a symbol made emoji by U+FE0F), as Ghostty and tmux draw them.
const isWide = (c: number) =>
  (c >= 0x1100 && c <= 0x115f) || (c >= 0x2e80 && c <= 0xa4cf) || (c >= 0xac00 && c <= 0xd7a3) || (c >= 0xf900 && c <= 0xfaff) || (c >= 0xfe30 && c <= 0xfe6f) || (c >= 0xff00 && c <= 0xff60) || (c >= 0xffe0 && c <= 0xffe6) || (c >= 0x1f300 && c <= 0x1faff) || (c >= 0x20000 && c <= 0x3fffd)
const EMOJI = /\p{Emoji_Presentation}|\p{Extended_Pictographic}\uFE0F/u
const ZERO = /^[\u0300-\u036f\u200d\ufe00-\ufe0f\u20d0-\u20ff]+$/u

// One character as the eye sees it: an emoji with its joiners and selectors is one.
const segmenter = typeof Intl !== 'undefined' && 'Segmenter' in Intl ? new Intl.Segmenter('en', { granularity: 'grapheme' }) : undefined
const graphemes = (text: string): string[] => (segmenter ? Array.from(segmenter.segment(text), s => s.segment) : [...text])

const widthOf = (g: string) => (ZERO.test(g) ? 0 : EMOJI.test(g) || isWide(g.codePointAt(0) ?? 0) ? 2 : 1)

/** How many terminal cells a text takes. */
export const cellsOf = (text: string) => graphemes(text).reduce((n, g) => n + widthOf(g), 0)

/** A text cut to `cells`, an ellipsis where it was cut; never a wide character split. */
export function fit(text: string, cells: number): string {
  if (cells <= 0) return ''
  if (cellsOf(text) <= cells) return text
  let out = ''
  let n = 0
  for (const g of graphemes(text)) {
    const w = widthOf(g)
    if (n + w > cells - 1) break
    out += g
    n += w
  }
  return `${out}…`
}

/** A path cut in the middle so its file name stays: `~/.claude/…/memory/MEMORY.md`. */
export function fitPath(path: string, cells: number): string {
  if (cellsOf(path) <= cells) return path
  const parts = path.split('/')
  const name = parts.pop() ?? ''
  if (cellsOf(name) + 2 > cells) return fit(name, cells)
  let tail = name
  // Folders nearest the file first, then the head, as room allows.
  for (let i = parts.length - 1; i > 0; i--) {
    const next = `${parts[i]}/${tail}`
    if (cellsOf(`${parts[0]}/…/${next}`) > cells) break
    tail = next
  }
  const head = `${parts[0] ?? ''}/…/`
  return cellsOf(head + tail) <= cells ? head + tail : `…/${tail}`
}
